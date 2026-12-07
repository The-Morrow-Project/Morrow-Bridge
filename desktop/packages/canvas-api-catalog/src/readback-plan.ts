export interface CanvasReadbackParameter {
  readonly inputName: string;
  readonly wireName: string;
  readonly location: string;
  readonly required?: boolean;
}

export interface CanvasReadbackOperation {
  readonly toolName: string;
  readonly key?: string;
  readonly nickname: string;
  readonly service: string;
  readonly method: string;
  readonly path: string;
  readonly readOnly: boolean;
  readonly parameters?: readonly CanvasReadbackParameter[];
}

import { stableText, stableValue } from "./readback-stable.js";

/**
 * Where a module item (or a module) belongs, stated as a relationship to its
 * neighbours rather than as a raw Canvas position. Canvas keeps gaps after a
 * deletion and shifts neighbours on insert, so a position computed from an
 * earlier read lands beside the wrong item. A planner resolves the intent to an
 * absolute position from a fresh full-module read at send; the readback proves
 * the intent held by comparing the whole saved order.
 */
export type ModulePlacementIntent =
  | { readonly after_item_id: string | number }
  | { readonly before_item_id: string | number }
  | { readonly at: "start" | "end" };

/** One saved module item or module, ordered as Canvas returned it. */
export interface ModuleOrderEntry {
  readonly id: string;
  readonly position: number;
}

/** The verifier's refusal name, kept as one exact sentence for the readback and its tests. */
export const MODULE_ITEMS_MOVED_REASON = "Other items in this module moved.";
const MODULE_MEMBERSHIP_REASON = "The module's items changed while the move was saved.";
const MODULE_NEIGHBOUR_REASON = "The moved item did not land next to its intended neighbour.";

export type ModulePlacementVerification =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string };

function moduleId(value: unknown): string {
  if (typeof value === "string" && /^[1-9][0-9]{0,18}$/.test(value)) return value;
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? String(value) : "";
}

/**
 * The saved order of one module, read from a full `list_module_items` or
 * `list_modules` answer. A record Canvas returns without a numeric position
 * keeps its returned place, because that listing is already in Canvas order.
 */
export function moduleOrder(value: unknown): ModuleOrderEntry[] {
  if (!Array.isArray(value)) return [];
  const entries: ModuleOrderEntry[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const record = value[index];
    if (!record || typeof record !== "object" || Array.isArray(record)) return [];
    const row = record as Record<string, unknown>;
    const id = moduleId(row.id);
    if (!id) return [];
    const saved = typeof row.position === "number" && Number.isFinite(row.position) && row.position > 0
      ? row.position
      : index + 1;
    entries.push({ id, position: saved });
  }
  return entries.sort((left, right) => left.position - right.position);
}

function placementNeighbour(intent: ModulePlacementIntent): string | undefined {
  if ("after_item_id" in intent) return moduleId(intent.after_item_id);
  if ("before_item_id" in intent) return moduleId(intent.before_item_id);
  return undefined;
}

/**
 * The absolute Canvas position to send for one intent, computed from the fresh
 * full-module read taken at send. For a newly added item (`movingItemId` unset),
 * Canvas inserts at the position and shifts every item at or after it. For a
 * moved item (`movingItemId` set), Canvas `acts_as_list` shifts only the items
 * between its old and new position, so moving down uses `nextPosition - 1`.
 * A missing anchor or missing moving item gives no position, so the move is
 * refused rather than guessed.
 */
export function resolvePlacement(
  order: unknown,
  intent: ModulePlacementIntent,
  movingItemId?: string | number,
): number | null {
  const items = moduleOrder(order);
  if (movingItemId === undefined || movingItemId === null) {
    if ("at" in intent) {
      if (intent.at === "start") return items.length > 0 ? items[0]!.position : 1;
      return items.length > 0 ? items[items.length - 1]!.position + 1 : 1;
    }
    const neighbour = placementNeighbour(intent);
    if (!neighbour) return null;
    const index = items.findIndex((entry) => entry.id === neighbour);
    if (index < 0) return null;
    return "after_item_id" in intent ? items[index]!.position + 1 : items[index]!.position;
  }
  const moving = moduleId(movingItemId);
  const movingEntry = moving ? items.find((entry) => entry.id === moving) : undefined;
  if (!moving || !movingEntry) return null;
  const current = movingEntry.position;
  const others = items.filter((entry) => entry.id !== moving);
  let targetIndex: number;
  if ("at" in intent) {
    targetIndex = intent.at === "start" ? 0 : others.length;
  } else {
    const neighbour = placementNeighbour(intent);
    if (!neighbour) return null;
    const anchorIndex = others.findIndex((entry) => entry.id === neighbour);
    if (anchorIndex < 0) return null;
    targetIndex = "after_item_id" in intent ? anchorIndex + 1 : anchorIndex;
  }
  if (targetIndex < others.length) {
    const nextPosition = others[targetIndex]!.position;
    return nextPosition > current ? nextPosition - 1 : nextPosition;
  }
  return items[items.length - 1]!.position;
}

/**
 * Rebuilds the intent that a raw absolute position expresses against the saved
 * order before the write. Canvas `acts_as_list` shifts only the items between
 * the moved item's current position and the target position, so upward moves
 * increment `[position, current)` and downward moves decrement `(current, position]`.
 */
export function derivePlacementIntent(
  before: unknown,
  itemId: string | number,
  position: number,
): ModulePlacementIntent | null {
  const movedId = moduleId(itemId);
  if (!movedId || !Number.isInteger(position) || position < 1) return null;
  const moved = moduleOrder(before);
  const movedEntry = moved.find((entry) => entry.id === movedId);
  if (!movedEntry) return null;
  const current = movedEntry.position;
  const expected = moved
    .filter((entry) => entry.id !== movedId)
    .map((entry, orderIndex) => {
      let shifted = entry.position;
      if (position < current && entry.position >= position && entry.position < current) {
        shifted = entry.position + 1;
      } else if (position > current && entry.position > current && entry.position <= position) {
        shifted = entry.position - 1;
      }
      return { id: entry.id, position: shifted, orderIndex };
    });
  expected.push({ id: movedId, position, orderIndex: expected.length });
  expected.sort((left, right) => left.position - right.position || left.orderIndex - right.orderIndex);
  const index = expected.findIndex((entry) => entry.id === movedId);
  if (index < 0) return null;
  if (index === 0) return { at: "start" };
  if (index === expected.length - 1) return { at: "end" };
  return { after_item_id: expected[index - 1]!.id };
}

/**
 * Accepts a move only when the moved item holds its intended neighbour, the
 * module still holds exactly the same items, and every other item kept its
 * relative order. A neighbour shift is reported with the one exact sentence the
 * audit names, so a saved move that displaced a bystander never verifies.
 */
export function verifyPlacement(
  before: unknown,
  after: unknown,
  itemId: string | number,
  intent: ModulePlacementIntent,
): ModulePlacementVerification {
  const movedId = moduleId(itemId);
  const beforeItems = moduleOrder(before);
  const afterItems = moduleOrder(after);
  if (!movedId || beforeItems.length === 0 || afterItems.length === 0) {
    return { ok: false, reason: MODULE_MEMBERSHIP_REASON };
  }
  const beforeIds = beforeItems.map((entry) => entry.id);
  const afterIds = afterItems.map((entry) => entry.id);
  const afterSet = new Set(afterIds);
  if (beforeIds.length !== afterIds.length || new Set(afterIds).size !== afterIds.length
    || beforeIds.some((id) => !afterSet.has(id)) || !afterSet.has(movedId)) {
    return { ok: false, reason: MODULE_MEMBERSHIP_REASON };
  }
  const otherBefore = beforeIds.filter((id) => id !== movedId);
  const otherAfter = afterIds.filter((id) => id !== movedId);
  if (otherBefore.length !== otherAfter.length || otherBefore.some((id, index) => id !== otherAfter[index])) {
    return { ok: false, reason: MODULE_ITEMS_MOVED_REASON };
  }
  if ("at" in intent) {
    const held = intent.at === "start" ? afterIds[0] === movedId : afterIds[afterIds.length - 1] === movedId;
    return held ? { ok: true } : { ok: false, reason: MODULE_NEIGHBOUR_REASON };
  }
  const neighbour = placementNeighbour(intent);
  if (!neighbour || neighbour === movedId) return { ok: false, reason: MODULE_NEIGHBOUR_REASON };
  const index = afterIds.indexOf(neighbour);
  const held = "after_item_id" in intent
    ? index >= 0 && afterIds[index + 1] === movedId
    : index > 0 && afterIds[index - 1] === movedId;
  return held ? { ok: true } : { ok: false, reason: MODULE_NEIGHBOUR_REASON };
}

export type CanvasReadbackBlocker =
  | "student_grade_or_submission_state"
  | "discussion_or_conversation_content"
  | "summary_state_has_no_narrow_reader"
  | "external_tool_update_has_no_cataloged_fields"
  | "module_item_reader_mutates_progress"
  | "module_progression_state_has_no_current_user_reader"
  | "content_migration_update_has_no_cataloged_fields"
  | "favorite_list_is_effective_not_explicit_state"
  | "course_delete_or_conclude_is_ambiguous"
  | "outcome_link_identity_is_nested";

const BLOCKED_READBACKS: Readonly<Record<string, CanvasReadbackBlocker>> = Object.freeze({
  bulk_select_provisional_grades: "student_grade_or_submission_state",
  clear_unread_status_for_all_submissions_courses: "student_grade_or_submission_state",
  delete_feedback_on_conversation_message: "discussion_or_conversation_content",
  delete_single_rubric_assessment: "student_grade_or_submission_state",
  delete_submission_comment: "student_grade_or_submission_state",
  disable_summary_courses: "summary_state_has_no_narrow_reader",
  edit_external_tool_courses: "external_tool_update_has_no_cataloged_fields",
  add_course_to_favorites: "favorite_list_is_effective_not_explicit_state",
  mark_module_item_as_done_not_done: "module_item_reader_mutates_progress",
  mark_submission_as_read_courses: "student_grade_or_submission_state",
  mark_submission_as_unread_courses: "student_grade_or_submission_state",
  mark_submission_item_as_read_courses: "student_grade_or_submission_state",
  re_lock_module_progressions: "module_progression_state_has_no_current_user_reader",
  remove_course_from_favorites: "favorite_list_is_effective_not_explicit_state",
  reset_what_if_scores_for_current_user_for_entire_course_and_recalculate_grades: "student_grade_or_submission_state",
  select_provisional_grade: "student_grade_or_submission_state",
  update_content_migration_courses: "content_migration_update_has_no_cataloged_fields",
  // One route deletes or concludes the whole course by its event field, and the course read cannot
  // tell a concluded course from the saved state a deleted one leaves.
  delete_conclude_course: "course_delete_or_conclude_is_ambiguous",
  // A group's link list is keyed by the linked outcome, not by the group id the route names, so the
  // generic collection reading would match the wrong record (ledger row 412).
  create_link_outcome_accounts: "outcome_link_identity_is_nested",
  create_link_outcome_accounts_outcome_id: "outcome_link_identity_is_nested",
  create_link_outcome_courses: "outcome_link_identity_is_nested",
  create_link_outcome_courses_outcome_id: "outcome_link_identity_is_nested",
  create_link_outcome_global: "outcome_link_identity_is_nested",
  create_link_outcome_global_outcome_id: "outcome_link_identity_is_nested",
});

export function canvasReadbackBlocker(operation: Pick<CanvasReadbackOperation, "nickname"> | null | undefined): CanvasReadbackBlocker | undefined {
  return operation?.nickname ? BLOCKED_READBACKS[operation.nickname] : undefined;
}

const NAMED_CANVAS_READBACKS = Object.freeze([
  {
    toolName: "canvas_bulk_update_assignment_dates",
    key: "PUT /v1/courses/{course_id}/assignments/bulk_update#bulk_update_assignment_dates",
  },
  {
    toolName: "canvas_re_activate_enrollment",
    key: "PUT /v1/courses/{course_id}/enrollments/{id}/reactivate#re_activate_enrollment",
  },
  {
    toolName: "canvas_duplicate_assignment",
    key: "POST /v1/courses/{course_id}/assignments/{assignment_id}/duplicate#duplicate_assignment",
  },
]);

/** True when a reviewed entry in the exact readback table names this write's read and comparator. */
export function hasDeclaredCanvasReadback(operation: Pick<CanvasReadbackOperation, "nickname"> | null | undefined): boolean {
  return Boolean(operation?.nickname && Object.hasOwn(EXACT_READBACKS, operation.nickname));
}

export function hasNamedCanvasReadback(operation: Pick<CanvasReadbackOperation, "toolName" | "key"> | null | undefined): boolean {
  return NAMED_CANVAS_READBACKS.some((candidate) => candidate.toolName === operation?.toolName && candidate.key === operation?.key);
}

export interface BrowserReadbackAssertion {
  readonly inputName: string;
  readonly paths: readonly (readonly string[])[];
  readonly expected: unknown;
}

export interface BrowserReadbackPlan {
  readonly schema: "morrow.browser-readback-plan.v1";
  readonly strategy: string;
  readonly readOperation: CanvasReadbackOperation;
  readonly arguments: Readonly<Record<string, string | number | readonly string[]>>;
  readonly assertions: readonly BrowserReadbackAssertion[];
  readonly targetId?: string;
  readonly targetField?: string;
  readonly targetPath?: readonly string[];
  /** For a reorder: the requested ids, in the order the listing must return them. */
  readonly orderedTargets?: readonly string[];
  /**
   * For a module placement: the item that moved and the absolute position that
   * was sent. The readback derives the neighbour relationship from the saved
   * order before the write and checks the whole saved order after it.
   */
  readonly placement?: { readonly itemId: string; readonly position: number };
  /**
   * A second reviewed read for a deletion Canvas answers by still returning the
   * object. Canvas keeps some deleted records readable by id and shows the
   * deletion only by leaving them out of their listing, so the listing settles
   * what the record alone cannot.
   */
  readonly fallback?: BrowserReadbackPlan;
}

interface ExactReadback {
  readonly read: string;
  readonly dynamic?: Readonly<Record<string, string>>;
  readonly fixedArguments?: Readonly<Record<string, string | readonly string[]>>;
  // Read inputs filled from the write's own inputs: a string names one write input, and a one-element
  // list names one write input sent as a one-element list, such as `ids[]` naming the written entry.
  readonly argumentsFromWrite?: Readonly<Record<string, string | readonly [string]>>;
  // A reorder names every id it moves in one write input. The listing must return exactly those ids
  // in that order, whatever other records it holds between them.
  readonly orderArgument?: string;
  readonly targetArgument?: string;
  readonly targetResponse?: string;
  readonly targetField?: string;
  readonly targetPath?: readonly string[];
  readonly strategy?: string;
  readonly ignoredAssertions?: readonly string[];
  // Input names whose value is the whole written resource. The request wraps that value under the
  // parameter name, while the readback returns the resource itself, so the saved record is compared
  // at its own root as well as under that name.
  readonly bodyAssertions?: readonly string[];
  readonly responseAssertions?: readonly string[];
  readonly fixedAssertions?: Readonly<Record<string, unknown>>;
}

const EXACT_READBACKS: Readonly<Record<string, ExactReadback>> = Object.freeze({
  create_page_courses: { read: "show_page_courses", dynamic: { url_or_id: "url" }, targetResponse: "page_id", targetField: "page_id", strategy: "created-resource", ignoredAssertions: ["wiki_page_notify_of_update"] },
  create_page_groups: { read: "show_page_groups", dynamic: { url_or_id: "url" }, targetResponse: "page_id", targetField: "page_id", strategy: "created-resource", ignoredAssertions: ["wiki_page_notify_of_update"] },
  create_assignment_group: { read: "get_assignment_group", dynamic: { assignment_group_id: "id" }, targetField: "id", strategy: "created-resource" },
  create_new_discussion_topic_courses: { read: "get_single_topic_courses", dynamic: { topic_id: "id" }, targetField: "id", strategy: "created-resource" },
  create_new_discussion_topic_groups: { read: "get_single_topic_groups", dynamic: { topic_id: "id" }, targetField: "id", strategy: "created-resource" },
  create_single_rubric: {
    read: "get_single_rubric_courses",
    dynamic: { id: "id" },
    fixedArguments: { include: ["associations"] },
    targetField: "id",
    strategy: "created-resource",
    // An existing rubric is a source for this create; Canvas may clone it.
    ignoredAssertions: ["id"],
  },
  create_new_grading_standard_courses: {
    read: "get_single_grading_standard_in_context_courses",
    dynamic: { grading_standard_id: "id" },
    targetField: "id",
    strategy: "created-resource",
  },
  create_external_tool_courses: { read: "get_single_external_tool_courses", dynamic: { external_tool_id: "id" }, targetField: "id", strategy: "created-resource" },
  // Both the write and the folder list read carry one folder id, and they mean different folders:
  // the write names the folder the new one goes inside, and the list would name the new folder's own
  // contents. The new folder's own reading is the comparator, and it names its parent again.
  create_folder_folders: { read: "get_folder_folders", dynamic: { id: "id" }, targetField: "id", strategy: "created-resource" },
  create_new_quiz: { read: "get_new_quiz", dynamic: { assignment_id: "id" }, targetField: "id", strategy: "created-resource" },
  update_single_quiz: { read: "get_new_quiz", strategy: "updated-resource" },
  delete_new_quiz: { read: "get_new_quiz", strategy: "deleted-resource" },
  create_quiz_item: { read: "get_quiz_item", dynamic: { item_id: "id" }, targetField: "id", strategy: "created-resource" },
  update_quiz_item: { read: "get_quiz_item", strategy: "updated-resource" },
  delete_quiz_item: { read: "get_quiz_item", strategy: "deleted-resource" },
  update_custom_gradebook_column: {
    read: "list_custom_gradebook_columns",
    fixedArguments: { include_hidden: "true" },
    targetArgument: "id",
    targetField: "id",
    strategy: "collection-contains-target",
    responseAssertions: ["title", "position", "hidden", "teacher_notes", "read_only"],
  },
  delete_custom_gradebook_column: {
    read: "list_custom_gradebook_columns",
    fixedArguments: { include_hidden: "true" },
    targetArgument: "id",
    targetField: "id",
    strategy: "collection-omits-target",
  },
  delete_external_feed_courses: {
    read: "list_external_feeds_courses",
    targetArgument: "external_feed_id",
    targetField: "id",
    strategy: "collection-omits-target",
  },
  mark_document_annotations_as_read_courses: {
    read: "get_document_annotations_read_state_courses",
    fixedAssertions: { read: true },
    strategy: "updated-resource",
  },
  mark_rubric_assessments_as_read_courses_rubric_assessments: {
    read: "get_rubric_assessments_read_state_courses_rubric_assessments",
    fixedAssertions: { read: true },
    strategy: "updated-resource",
  },
  mark_rubric_assessments_as_read_courses_rubric_comments: {
    read: "get_rubric_assessments_read_state_courses_rubric_comments",
    fixedAssertions: { read: true },
    strategy: "updated-resource",
  },
  unlink_outcome_courses: {
    read: "list_linked_outcomes_courses",
    targetArgument: "outcome_id",
    targetField: "outcome.id",
    strategy: "collection-omits-target",
  },
  // A copy is a new object Canvas answers with, read back through its own route.
  duplicate_page: { read: "show_page_courses", dynamic: { url_or_id: "url" }, targetResponse: "page_id", targetField: "page_id", strategy: "created-resource" },
  duplicate_discussion_topic_courses: { read: "get_single_topic_courses", dynamic: { topic_id: "id" }, targetField: "id", strategy: "created-resource" },
  duplicate_discussion_topic_groups: { read: "get_single_topic_groups", dynamic: { topic_id: "id" }, targetField: "id", strategy: "created-resource" },
  // A reorder is proved by the complete listing returning the requested ids in the requested order.
  // Marking every conversation read has an exact postcondition of its own: the
  // person's unread conversations are then none. Canvas answers that listing
  // directly, so this change is proved instead of being sent unchecked.
  mark_all_as_read: { read: "list_conversations", fixedArguments: { scope: "unread" }, strategy: "collection-empty" },
  reorder_custom_columns: { read: "list_custom_gradebook_columns", fixedArguments: { include_hidden: "true" }, orderArgument: "order", targetField: "id", strategy: "collection-order" },
  reorder_pinned_topics_courses: { read: "list_discussion_topics_courses", fixedArguments: { order_by: "position" }, orderArgument: "order", targetField: "id", strategy: "collection-order" },
  reorder_pinned_topics_groups: { read: "list_discussion_topics_groups", fixedArguments: { order_by: "position" }, orderArgument: "order", targetField: "id", strategy: "collection-order" },
  // Discussion state that belongs to the signed-in person: a topic's read state and subscription, and
  // one entry's read state. Each is read back from the same topic or entry for the same person.
  ...Object.fromEntries((["courses", "groups"] as const).flatMap((context) => [
    [`mark_topic_as_read_${context}`, { read: `get_single_topic_${context}`, fixedAssertions: { read_state: "read" }, strategy: "updated-resource" }],
    [`mark_topic_as_unread_${context}`, { read: `get_single_topic_${context}`, fixedAssertions: { read_state: "unread" }, strategy: "updated-resource" }],
    [`subscribe_to_topic_${context}`, { read: `get_single_topic_${context}`, fixedAssertions: { subscribed: true }, strategy: "updated-resource" }],
    [`unsubscribe_from_topic_${context}`, { read: `get_single_topic_${context}`, fixedAssertions: { subscribed: false }, strategy: "updated-resource" }],
    [`mark_all_entries_as_read_${context}`, {
      read: `get_single_topic_${context}`, fixedAssertions: { read_state: "read", unread_count: 0 },
      ignoredAssertions: ["forced_read_state"], strategy: "updated-resource",
    }],
    [`mark_all_entries_as_unread_${context}`, {
      read: `get_single_topic_${context}`, fixedAssertions: { read_state: "unread" },
      ignoredAssertions: ["forced_read_state"], strategy: "updated-resource",
    }],
    [`mark_entry_as_read_${context}`, {
      read: `list_entries_${context}`, argumentsFromWrite: { ids: ["entry_id"] }, targetArgument: "entry_id", targetField: "id",
      fixedAssertions: { read_state: "read" }, ignoredAssertions: ["forced_read_state"], strategy: "collection-contains-target",
    }],
    [`mark_entry_as_unread_${context}`, {
      read: `list_entries_${context}`, argumentsFromWrite: { ids: ["entry_id"] }, targetArgument: "entry_id", targetField: "id",
      fixedAssertions: { read_state: "unread" }, ignoredAssertions: ["forced_read_state"], strategy: "collection-contains-target",
    }],
    // Canvas keeps a deleted entry in the entry list and marks it deleted.
    [`delete_entry_${context}`, {
      read: `list_entries_${context}`, argumentsFromWrite: { ids: ["id"] }, targetArgument: "id", targetField: "id",
      fixedAssertions: { deleted: true }, strategy: "collection-contains-target",
    }],
    // Every topic in the context is read once all of them are marked read.
    [`mark_all_topic_as_read_${context}`, {
      read: `list_discussion_topics_${context}`, fixedAssertions: { read_state: "read" }, strategy: "collection-every-record",
    }],
  ])) as Record<string, ExactReadback>,
});

function normalizedPath(value: unknown): string {
  return String(value || "").replace(/\{[^}]+\}/g, "{}");
}

function wirePath(value: unknown): string[] {
  return String(value || "").match(/[^\[\].]+/g) || [];
}

function normalizeKey(value: unknown): string {
  return String(value || "").replace(/[^a-z0-9]/gi, "").toLowerCase();
}

function valueByKey(value: unknown, key: string, depth = 0): unknown {
  if (depth > 12 || value === null || value === undefined) return undefined;
  if (Array.isArray(value)) {
    for (const entry of value) {
      const found = valueByKey(entry, key, depth + 1);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (typeof value !== "object") return undefined;
  const wanted = normalizeKey(key);
  for (const [name, child] of Object.entries(value)) {
    if (normalizeKey(name) === wanted && child !== undefined) return child;
  }
  for (const child of Object.values(value)) {
    const found = valueByKey(child, key, depth + 1);
    if (found !== undefined) return found;
  }
  return undefined;
}

function readArguments(
  read: CanvasReadbackOperation,
  writeArguments: Readonly<Record<string, unknown>> | undefined,
  dynamic: Readonly<Record<string, string>> = {},
  fixedArguments: Readonly<Record<string, string | readonly string[]>> = {},
  writeData: unknown,
  argumentsFromWrite: Readonly<Record<string, string | readonly [string]>> = {},
): Readonly<Record<string, string | readonly string[]>> | null {
  const output: Record<string, string | readonly string[]> = {};
  for (const [inputName, source] of Object.entries(argumentsFromWrite)) {
    if (!(read.parameters || []).some((parameter) => parameter.inputName === inputName)) return null;
    const writeName = typeof source === "string" ? source : source[0];
    const value = writeArguments?.[writeName];
    if (value === undefined || value === null || value === "" || typeof value === "object") return null;
    output[inputName] = typeof source === "string" ? String(value) : [String(value)];
  }
  for (const parameter of read.parameters || []) {
    if (parameter.location !== "path" || Object.hasOwn(output, parameter.inputName)) continue;
    const responseKey = dynamic[parameter.inputName];
    const wireResponseKey = dynamic[parameter.wireName];
    const dynamicResponseKey = responseKey ?? wireResponseKey;
    let value = dynamicResponseKey === undefined
      ? writeArguments?.[parameter.inputName]
      : valueByKey(writeData, dynamicResponseKey);
    if (value === undefined && dynamicResponseKey === undefined
      && !Object.prototype.hasOwnProperty.call(writeArguments || {}, parameter.inputName)) {
      value = valueByKey(writeData, parameter.inputName);
    }
    if (value === undefined || value === null || value === "") return null;
    output[parameter.inputName] = String(value);
  }
  for (const [inputName, value] of Object.entries(fixedArguments)) {
    if (!(read.parameters || []).some((parameter) => parameter.inputName === inputName)) return null;
    output[inputName] = value;
  }
  // `operationArguments` refuses to send a request that leaves out an input the catalog marks
  // required, so a plan missing one names a read that can never be issued. The write's own value for
  // that input is the only source the planner can take it from.
  for (const parameter of read.parameters || []) {
    if (parameter.location === "path" || !parameter.required || Object.hasOwn(output, parameter.inputName)) continue;
    const value = writeArguments?.[parameter.inputName];
    if (value === undefined || value === null || value === "" || typeof value === "object") return null;
    output[parameter.inputName] = String(value);
  }
  return output;
}

function exactRead(operations: readonly CanvasReadbackOperation[], write: CanvasReadbackOperation): CanvasReadbackOperation | undefined {
  return operations.find((candidate) => candidate.readOnly && candidate.service === write.service && normalizedPath(candidate.path) === normalizedPath(write.path));
}

function childRead(operations: readonly CanvasReadbackOperation[], write: CanvasReadbackOperation): CanvasReadbackOperation | undefined {
  const prefix = `${normalizedPath(write.path).replace(/\/$/, "")}/{}`;
  return operations.find((candidate) => candidate.readOnly && candidate.service === write.service && normalizedPath(candidate.path) === prefix);
}

function collectionRead(operations: readonly CanvasReadbackOperation[], write: CanvasReadbackOperation): CanvasReadbackOperation | undefined {
  const segments = write.path.split("/").filter(Boolean);
  for (let count = segments.length; count >= 2; count -= 1) {
    const path = normalizedPath(`/${segments.slice(0, count).join("/")}`);
    const read = operations.find((candidate) => candidate.readOnly && candidate.service === write.service && normalizedPath(candidate.path) === path);
    if (read) return read;
  }
  return undefined;
}

function normalizedRoute(value: unknown): string {
  return normalizedPath(value).replace(/\/$/, "");
}

function readsWriteTargetResource(write: CanvasReadbackOperation, read: CanvasReadbackOperation): boolean {
  const target = normalizedRoute(write.path);
  const candidate = normalizedRoute(read.path);
  return candidate === target || candidate === `${target}/{}` || `${candidate}/{}` === target;
}

function collectionTargetArgument(
  write: CanvasReadbackOperation,
  read: CanvasReadbackOperation,
): string | undefined {
  const writeSegments = write.path.split("/").filter(Boolean);
  const readSegments = read.path.split("/").filter(Boolean);
  if (writeSegments.length !== readSegments.length + 1) return undefined;
  if (normalizedPath(`/${writeSegments.slice(0, -1).join("/")}`) !== normalizedPath(`/${readSegments.join("/")}`)) return undefined;
  const match = /^\{([^{}]+)\}$/.exec(writeSegments.at(-1) || "");
  if (!match) return undefined;
  const parameters = (write.parameters || []).filter((parameter) => parameter.location === "path"
    && (parameter.wireName === match[1] || parameter.inputName === match[1]));
  return parameters.length === 1 ? parameters[0]!.inputName : undefined;
}

/**
 * Canvas takes these collections as a list of records, written one field at a
 * time as `polls[][question]`. The same parents are named in the Bridge's own
 * request writer, so a request that carries one record saves one record, and the
 * saved record holds that record's field value rather than the list it was
 * written in. A request carrying more than one record creates more than one, and
 * a single saved record cannot stand for all of them, so the list is kept.
 */
const RECORD_LIST_PARENTS = new Set([
  "assignment_extensions", "events", "grading_periods", "grading_scheme_entry", "order",
  "poll_choices", "poll_sessions", "poll_submissions", "polls", "quiz_extensions",
  "quiz_groups", "quiz_submissions", "ratings",
]);

function singleRecordValue(wireName: string, expected: unknown): unknown {
  if (!Array.isArray(expected) || expected.length !== 1) return expected;
  const member = /^([a-z][a-z0-9_]*)\[[A-Za-z0-9_]+\]$/.exec(String(wireName || ""));
  return member && RECORD_LIST_PARENTS.has(member[1]!) ? expected[0] : expected;
}

function requestedAssertions(
  write: CanvasReadbackOperation,
  args: Readonly<Record<string, unknown>> | undefined,
  ignored: readonly string[] = [],
  bodies: readonly string[] = [],
): readonly BrowserReadbackAssertion[] {
  return (write.parameters || []).flatMap((parameter) => {
    if (parameter.location === "path" || ignored.includes(parameter.inputName)) return [];
    const requested = args?.[parameter.inputName];
    if (requested === undefined) return [];
    const expected = singleRecordValue(parameter.wireName, requested);
    const full = wirePath(parameter.wireName);
    const wrapped = full.length > 1 ? [full, full.slice(1)] : [full];
    const paths = bodies.includes(parameter.inputName) ? [...wrapped, []] : wrapped;
    return [{ inputName: parameter.inputName, paths, expected }];
  });
}

function assertionRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function returnedRubricId(value: unknown): string | undefined {
  const id = assertionRecord(assertionRecord(value)?.rubric)?.id;
  if (typeof id !== "string" && !(typeof id === "number" && Number.isSafeInteger(id))) return undefined;
  return /^[1-9][0-9]{0,18}$/.test(String(id)) ? String(id) : undefined;
}

function normalizedRubricRating(value: unknown): Record<string, unknown> | null {
  const record = assertionRecord(value);
  if (!record) return null;
  const points = record.points === undefined ? 0 : numericValue(record.points);
  if (points === undefined) return null;
  const result: Record<string, unknown> = { ...record, points };
  for (const key of ["description", "long_description", "id"]) {
    if (typeof result[key] === "string") result[key] = result[key].trim();
  }
  if (result.id === "") delete result.id;
  return result;
}

/** Canvas Rubric.generate_criteria orders the indexed hash and derives points from its ratings. */
function normalizedRubricCriteria(value: unknown): readonly Record<string, unknown>[] | null {
  const indexed = assertionRecord(value);
  if (!indexed) return null;
  const result: Record<string, unknown>[] = [];
  const entries = Object.entries(indexed).sort(([left], [right]) => (parseInt(left, 10) || 0) - (parseInt(right, 10) || 0));
  for (const [, value] of entries) {
    const record = assertionRecord(value);
    if (!record) return null;
    const indexedRatings = record.ratings === undefined ? {} : assertionRecord(record.ratings);
    if (!indexedRatings) return null;
    const ratings = Object.values(indexedRatings).map(normalizedRubricRating);
    if (ratings.some((rating) => rating === null)) return null;
    const ordered = (ratings as Record<string, unknown>[]).sort((left, right) => {
      const points = Number(right.points) - Number(left.points);
      const leftDescription = String(left.description || "");
      const rightDescription = String(right.description || "");
      return points || (leftDescription < rightDescription ? -1 : leftDescription > rightDescription ? 1 : 0);
    });
    const criterion: Record<string, unknown> = {
      ...record,
      ratings: ordered,
      points: ordered.length ? Math.max(...ordered.map((rating) => Number(rating.points))) : 0,
    };
    for (const key of ["description", "long_description", "id"]) {
      if (typeof criterion[key] === "string") criterion[key] = criterion[key].trim();
    }
    if (criterion.id === "") delete criterion.id;
    if (record.criterion_use_range !== undefined) criterion.criterion_use_range = record.criterion_use_range === true || record.criterion_use_range === "true";
    for (const key of ["ignore_for_scoring", "generated"]) {
      if (record[key] !== undefined) criterion[key] = [true, "true", "1"].includes(record[key] as string | boolean);
    }
    result.push(criterion);
  }
  return result;
}

/** GradingStandard.standard_data= scales, orders and rounds thresholds; names are trimmed on save. */
function normalizedGradingScheme(args: Readonly<Record<string, unknown>> | undefined): readonly Record<string, unknown>[] | null {
  const names = args?.grading_scheme_entry_name;
  const values = args?.grading_scheme_entry_value;
  if (!Array.isArray(names) || !Array.isArray(values) || names.length === 0 || names.length !== values.length
    || names.some((name) => typeof name !== "string")) return null;
  const pointsBased = [true, "true", "1"].includes(args?.points_based as string | boolean);
  const scale = pointsBased ? numericValue(args?.scaling_factor ?? 1) : 100;
  if (scale === undefined || scale <= 0) return null;
  const scheme = names.map((name: string, index) => {
    const value = numericValue(values[index]);
    return value === undefined ? null : { name: name.trim(), value: Math.round(value / scale * 10_000) / 10_000 };
  });
  if (scheme.some((entry) => entry === null) || new Set(names.map((name: string) => name.trim())).size !== names.length) return null;
  return (scheme as { name: string; value: number }[]).sort((left, right) => right.value - left.value);
}

function normalizedRequestedAssertions(
  write: CanvasReadbackOperation,
  args: Readonly<Record<string, unknown>> | undefined,
  writeData: unknown,
  assertions: readonly BrowserReadbackAssertion[],
): readonly BrowserReadbackAssertion[] {
  if (write.nickname === "create_new_grading_standard_courses") {
    const scheme = normalizedGradingScheme(args);
    if (!scheme) return assertions;
    return [
      ...assertions.filter((assertion) => !["grading_scheme_entry_name", "grading_scheme_entry_value"].includes(assertion.inputName)),
      { inputName: "grading_scheme_entry", paths: [["grading_scheme"]], expected: scheme },
    ];
  }
  if (write.nickname !== "create_single_rubric") return assertions;
  const associationInputs = assertions.filter((assertion) => assertion.inputName.startsWith("rubric_association"));
  const association: Record<string, unknown> = {};
  for (const assertion of associationInputs) {
    const key = assertion.inputName === "rubric_association_id" ? "id" : assertion.paths[0]?.[1];
    if (key) association[key] = assertion.expected;
  }
  // Response values locate generated records only; the requested fields remain the comparator.
  const returnedAssociation = assertionRecord(assertionRecord(writeData)?.rubric_association);
  if (associationInputs.length && association.id === undefined && returnedAssociation?.id !== undefined) association.id = returnedAssociation.id;
  const hasAssociationTarget = association.id !== undefined
    || (association.association_id !== undefined && association.association_type !== undefined);
  if (associationInputs.length && hasAssociationTarget) association.rubric_id = returnedRubricId(writeData);
  return [
    ...assertions.flatMap((assertion): BrowserReadbackAssertion[] => {
      if (associationInputs.includes(assertion) && hasAssociationTarget) return [];
      if (assertion.inputName !== "rubric_criteria") return [assertion];
      const criteria = normalizedRubricCriteria(assertion.expected);
      return criteria ? [{ ...assertion, paths: [["data"]], expected: criteria }] : [assertion];
    }),
    ...(associationInputs.length && hasAssociationTarget
      ? [{ inputName: "rubric_association", paths: [["associations"]], expected: association }]
      : []),
  ];
}

function responseAssertions(
  names: readonly string[] | undefined,
  writeData: unknown,
): readonly BrowserReadbackAssertion[] {
  return (names || []).flatMap((inputName) => {
    const expected = valueByKey(writeData, inputName);
    if (expected === undefined) return [];
    const full = wirePath(inputName);
    return [{ inputName, paths: [full], expected }];
  });
}

function fixedAssertions(
  values: Readonly<Record<string, unknown>> | undefined,
): readonly BrowserReadbackAssertion[] {
  return Object.entries(values || {}).map(([inputName, expected]) => ({
    inputName,
    paths: [wirePath(inputName)],
    expected,
  }));
}

/**
 * The listing that proves one deletion when Canvas still answers for the deleted
 * record by id. It reads the collection the written route belongs to and requires
 * the target to be gone from it.
 */
function deletionListingFallback(
  operations: readonly CanvasReadbackOperation[],
  write: CanvasReadbackOperation,
  args: Readonly<Record<string, unknown>> | undefined,
): BrowserReadbackPlan | null {
  const segments = write.path.split("/").filter(Boolean);
  const parent = normalizedPath(`/${segments.slice(0, -1).join("/")}`);
  const candidates = operations.filter((candidate) => candidate.readOnly
    && candidate.service === write.service
    && normalizedPath(candidate.path) === parent);
  const listing = candidates.length === 1 ? candidates[0] : undefined;
  if (!listing) return null;
  const targetArgument = collectionTargetArgument(write, listing);
  const target = targetArgument ? args?.[targetArgument] : undefined;
  // The listing is matched on the record id, so a route addressed by anything
  // else, such as a page by its URL, is left to its own read.
  if (!/^[1-9][0-9]{0,18}$/.test(String(target ?? ""))) return null;
  const argumentsValue = readArguments(listing, args, undefined, undefined, undefined, undefined);
  if (!argumentsValue) return null;
  return {
    schema: "morrow.browser-readback-plan.v1",
    strategy: "collection-omits-target",
    readOperation: listing,
    arguments: argumentsValue,
    assertions: [],
    targetId: String(target),
    targetField: "id",
  };
}

/**
 * A module or module item move is proved by the whole saved order, not by the
 * moved record alone. The raw position is internal to the planner, so this plan
 * reads the full listing and keeps the position only to rebuild the neighbour
 * relationship against the order read before the write.
 */
function placementReadbackPlan(
  operations: readonly CanvasReadbackOperation[],
  write: CanvasReadbackOperation,
  args: Readonly<Record<string, unknown>> | undefined,
): BrowserReadbackPlan | null {
  const kind = write.nickname === "update_module_item"
    ? "module_item"
    : write.nickname === "update_module"
      ? "module"
      : null;
  if (!kind) return null;
  const requested = kind === "module_item" ? args?.module_item_position : args?.module_position;
  if (requested === undefined || requested === null || requested === "") return null;
  const position = typeof requested === "number" ? requested : Number(requested);
  if (!Number.isInteger(position) || position < 1) return null;
  const itemId = moduleId(args?.id);
  if (!itemId) return null;
  // A cross-module move names a different listing and a membership that changed
  // by design, so it is not a placement within one module.
  if (kind === "module_item" && args?.module_item_module_id !== undefined
    && String(args.module_item_module_id) !== String(args.module_id)) return null;
  const read = operations.find((candidate) => candidate.readOnly
    && candidate.service === write.service
    && candidate.nickname === (kind === "module_item" ? "list_module_items" : "list_modules"));
  if (!read) return null;
  const argumentsValue = readArguments(read, args, {}, {}, undefined);
  if (!argumentsValue) return null;
  return {
    schema: "morrow.browser-readback-plan.v1",
    strategy: "collection-order-neighbour",
    readOperation: read,
    arguments: argumentsValue,
    assertions: [],
    targetId: itemId,
    targetField: "id",
    placement: { itemId, position },
  };
}

export function planBrowserReadback(
  operations: readonly CanvasReadbackOperation[],
  write: CanvasReadbackOperation | null | undefined,
  args: Readonly<Record<string, unknown>> | undefined,
  writeData: unknown,
): BrowserReadbackPlan | null {
  if (!write || write.readOnly) return null;
  if (canvasReadbackBlocker(write)) return null;
  const placementPlan = placementReadbackPlan(operations, write, args);
  if (placementPlan) return placementPlan;
  const override = EXACT_READBACKS[write.nickname];
  let read = override
    ? operations.find((candidate) => candidate.readOnly && candidate.service === write.service && candidate.nickname === override.read)
    : undefined;
  let strategy = override?.strategy;
  if (!read && write.method === "POST") {
    read = childRead(operations, write) || exactRead(operations, write) || collectionRead(operations, write);
    strategy = read && normalizedPath(read.path) === normalizedPath(write.path) ? "collection-contains-target" : "created-resource";
  }
  if (!read) {
    read = exactRead(operations, write) || collectionRead(operations, write);
    strategy = write.method === "DELETE"
      ? (read && normalizedPath(read.path) === normalizedPath(write.path) ? "deleted-resource" : "collection-omits-target")
      : "updated-resource";
  }
  if (!read) return null;
  // A generic read only proves this write when it addresses the written resource itself, the child
  // route the write creates, or the collection that holds the written item. Any other route reports
  // the state of a different object. Hand-written EXACT_READBACKS entries and the named Canvas
  // readbacks carry their own reviewed route and evaluator.
  if (!override && !hasNamedCanvasReadback(write) && !readsWriteTargetResource(write, read)) return null;
  const rubricId = write.nickname === "create_single_rubric" ? returnedRubricId(writeData) : undefined;
  if (write.nickname === "create_single_rubric" && !rubricId) return null;
  const locatorData = rubricId ? { id: rubricId } : writeData;
  const argumentsValue = readArguments(read, args, override?.dynamic, override?.fixedArguments, locatorData, override?.argumentsFromWrite);
  if (!argumentsValue) return null;
  const collectionArgument = !override && !hasNamedCanvasReadback(write) ? collectionTargetArgument(write, read) : undefined;
  if (collectionArgument && write.method !== "POST") {
    strategy = write.method === "DELETE" ? "collection-omits-target" : "collection-contains-target";
  }
  const targetId = override?.targetArgument
    ? args?.[override.targetArgument]
    : override?.targetResponse
      ? valueByKey(locatorData, override.targetResponse)
      : write.method === "POST"
        ? valueByKey(locatorData, "id")
        : collectionArgument
          ? args?.[collectionArgument]
          : undefined;
  const targetField = targetId === undefined || targetId === null ? undefined : override?.targetField || "id";
  const orderValue = override?.orderArgument ? args?.[override.orderArgument] : undefined;
  const orderList = typeof orderValue === "string" ? orderValue.split(",").map((entry) => entry.trim()) : orderValue;
  const orderedTargets = Array.isArray(orderList) && orderList.length > 0
    && orderList.every((entry) => /^[1-9][0-9]{0,18}$/.test(String(entry)))
    ? orderList.map((entry) => String(entry))
    : undefined;
  if (override?.orderArgument && !orderedTargets) return null;
  return {
    schema: "morrow.browser-readback-plan.v1",
    strategy: strategy || "updated-resource",
    readOperation: read,
    arguments: argumentsValue,
    ...(strategy === "deleted-resource"
      ? (() => {
        const listing = deletionListingFallback(operations, write, args);
        return listing ? { fallback: listing } : {};
      })()
      : {}),
    assertions: [
      ...normalizedRequestedAssertions(write, args, writeData, requestedAssertions(write, args, [...(override?.ignoredAssertions || []), ...(override?.orderArgument ? [override.orderArgument] : [])], override?.bodyAssertions)),
      ...responseAssertions(override?.responseAssertions, writeData),
      ...fixedAssertions(override?.fixedAssertions),
    ],
    ...(targetId === undefined || targetId === null ? {} : { targetId: String(targetId) }),
    ...(targetField ? { targetField } : {}),
    ...(override?.targetPath?.length ? { targetPath: override.targetPath } : {}),
    ...(orderedTargets ? { orderedTargets } : {}),
  };
}

export interface BrowserReadbackResult {
  readonly ok?: boolean;
  readonly status?: number;
  readonly truncated?: boolean;
  readonly data?: unknown;
}

/**
 * What the write itself did, when a pre-image was taken. `changed` and
 * `already_matched` accompany a verified readback; `not_applied` and
 * `diverged` accompany a mismatch.
 */
export type BrowserVerificationEffect = "changed" | "already_matched" | "not_applied" | "diverged";

export interface BrowserVerification {
  readonly schema: "morrow.browser-verification.v1";
  readonly status: "verified" | "mismatch" | "unconfirmed";
  readonly strategy?: string;
  readonly readTool?: string;
  readonly evidence?: string;
  readonly reason?: string;
  readonly effect?: BrowserVerificationEffect;
}

/**
 * The asserted fields read from the target before the write, keyed by the
 * input name each assertion was built from. Only the asserted values are kept,
 * never the whole provider record.
 */
export type BrowserReadbackPreImage = Readonly<Record<string, readonly unknown[]>>;

function pathValue(value: unknown, path: readonly string[]): unknown {
  let current: unknown = value;
  for (const part of path) {
    if (!current || typeof current !== "object") return undefined;
    const record = current as Record<string, unknown>;
    const match = Object.keys(record).find((key) => normalizeKey(key) === normalizeKey(part));
    if (!match) return undefined;
    current = record[match];
  }
  return current;
}

function assertedValues(record: unknown, paths: readonly (readonly string[])[] | undefined): unknown[] {
  return (paths || []).map((path) => pathValue(record, path)).filter((value) => value !== undefined);
}

const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const NUMBER_LITERAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

// Canvas timestamp fields hold instants. Date-only fields and text keep their literal values.
const CANVAS_TIMESTAMP_PATHS = new Set([
  ...[
    "", "assignment", "assignment.peer_review", "assignment_override", "assignment.assignment_overrides",
    "assignment.peer_review.peer_review_overrides", "assignment_overrides", "peer_review", "peer_review.peer_review_overrides", "quiz",
  ].flatMap((parent) => ["due_at", "lock_at", "unlock_at"].map((field) => parent ? `${parent}.${field}` : field)),
  ...[
    "", "calendar_event", "calendar_event.child_event_data.X", "course", "course_section", "enrollment",
    "enrollment_term", "enrollment_term.overrides.enrollment_type", "account_notification", "events",
  ].flatMap((parent) => ["start_at", "end_at"].map((field) => parent ? `${parent}.${field}` : field)),
  "delayed_post_at", "module.unlock_at", "wiki_page.publish_at", "token.expires_at", "submission.submitted_at",
  "quiz.hide_correct_answers_at", "quiz.show_correct_answers_at",
  ...["hide_item_response_correctness_at", "hide_item_responses_at", "show_item_response_correctness_at", "show_item_responses_at"]
    .map((field) => `quiz.quiz_settings.result_view_settings.${field}`),
  ...["start_date", "end_date", "close_date"].map((field) => `grading_periods.${field}`),
].map((path) => wirePath(path).map(normalizeKey).join(".")));

function numericValue(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (!NUMBER_LITERAL.test(text)) return undefined;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function equivalent(actual: unknown, expected: unknown, fieldPath: readonly string[] = []): boolean {
  if (Object.is(actual, expected)) return true;
  if (actual === null || expected === null || actual === undefined || expected === undefined) return false;
  if (Array.isArray(expected)) return Array.isArray(actual)
    && actual.length === expected.length
    && expected.every((entry, index) => equivalent(actual[index], entry, fieldPath));
  if (typeof expected === "object") {
    if (!actual || typeof actual !== "object" || Array.isArray(actual)) return false;
    const record = actual as Record<string, unknown>;
    return Object.entries(expected as Record<string, unknown>).every(([key, child]) => {
      const match = Object.keys(record).find((candidate) => normalizeKey(candidate) === normalizeKey(key));
      return Boolean(match) && equivalent(record[match!], child, [...fieldPath, key]);
    });
  }
  if (typeof actual === "number" || typeof expected === "number") {
    const actualNumber = numericValue(actual);
    const expectedNumber = numericValue(expected);
    return actualNumber !== undefined && expectedNumber !== undefined && actualNumber === expectedNumber;
  }
  if (typeof actual === "boolean" || typeof expected === "boolean") return String(actual) === String(expected);
  const left = String(actual);
  const right = String(expected);
  if (left === right) return true;
  if (!CANVAS_TIMESTAMP_PATHS.has(fieldPath.map(normalizeKey).join("."))
    || !ISO_DATE_TIME.test(left.trim()) || !ISO_DATE_TIME.test(right.trim())) return false;
  const leftDate = Date.parse(left);
  const rightDate = Date.parse(right);
  return Number.isFinite(leftDate) && Number.isFinite(rightDate) && leftDate === rightDate;
}

const HTML_ASSERTION_INPUTS = new Set([
  "wiki_page_body",
]);

function normalizeCanvasHtmlSerialization(value: string): string {
  return value.replace(
    /<(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)\b([^<>]*?)\s*\/>/gi,
    (_match, tag: string, attributes: string) => `<${tag}${attributes.trimEnd()}>`,
  );
}

function equivalentAssertion(actual: unknown, assertion: BrowserReadbackAssertion): boolean {
  if (assertion.inputName === "rubric_association") {
    const expected = assertionRecord(assertion.expected);
    if (!Array.isArray(actual) || !expected) return false;
    const identity = expected.id !== undefined
      ? { id: expected.id }
      : { association_id: expected.association_id, association_type: expected.association_type };
    const matches = actual.filter((association) => equivalent(association, identity));
    return matches.length === 1 && equivalent(matches[0], expected);
  }
  if (typeof actual === "string" && typeof assertion.expected === "string") {
    const stableActual = stableText(actual);
    const stableExpected = stableText(assertion.expected);
    if (HTML_ASSERTION_INPUTS.has(assertion.inputName)
      ? normalizeCanvasHtmlSerialization(stableActual) === normalizeCanvasHtmlSerialization(stableExpected)
      : stableActual === stableExpected) return true;
  }
  if (equivalent(actual, assertion.expected, assertion.paths[0])) return true;
  if (!HTML_ASSERTION_INPUTS.has(assertion.inputName)
    || typeof actual !== "string" || typeof assertion.expected !== "string") return false;
  return normalizeCanvasHtmlSerialization(actual) === normalizeCanvasHtmlSerialization(assertion.expected);
}

function recordsAtPath(value: unknown, path: readonly string[]): unknown[] {
  if (!path?.length) return [];
  if (Array.isArray(value)) return value.flatMap((entry) => recordsAtPath(entry, path));
  if (!value || typeof value !== "object") return [];
  const record = value as Record<string, unknown>;
  const match = Object.keys(record).find((key) => normalizeKey(key) === normalizeKey(path[0]!));
  if (!match) return [];
  const child = record[match];
  if (path.length === 1) return Array.isArray(child) ? child : [child];
  return recordsAtPath(child, path.slice(1));
}

/**
 * Canvas returns some collections inside an envelope named after the route's own
 * collection, such as `{ "polls": [...] }` from `/v1/polls`. Those records are
 * the collection itself, so a readback that looks for its target among them must
 * open the envelope. Every other route still answers with the bare array.
 */
/**
 * The names Canvas gives that envelope. A collection route carries the plural it
 * is named by, and the same route reading one record carries the singular, as
 * `{ "blackout_date": { ... } }` from `/v1/courses/{course_id}/blackout_dates/{id}`.
 */
function envelopeNames(envelope: string): readonly string[] {
  return envelope.endsWith("s") ? [envelope, envelope.slice(0, -1)] : [envelope];
}

function envelopeRecords(value: unknown, envelope: string): unknown[] | null {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const name of envelopeNames(envelope)) {
      const held = (value as Record<string, unknown>)[name];
      if (Array.isArray(held)) return held;
      if (held && typeof held === "object") return [held];
    }
    return null;
  }
  // A collection read over several pages returns one envelope per page, so the
  // records are every page's records in the order Canvas returned them.
  if (Array.isArray(value) && value.length > 0
    && value.every((page) => page && typeof page === "object" && !Array.isArray(page)
      && Array.isArray((page as Record<string, unknown>)[envelope]))) {
    return value.flatMap((page) => (page as Record<string, unknown>)[envelope] as unknown[]);
  }
  return null;
}

function isEnvelopedCollection(value: unknown, envelope: string): boolean {
  return envelopeRecords(value, envelope) !== null;
}

function collectionEnvelopeKey(path: string | undefined): string | null {
  // A single-record route is named by the collection it reads from, so
  // `/v1/polls/{id}` carries the same `polls` envelope as `/v1/polls`.
  const segments = String(path || "").split("?")[0]!.split("/").filter(Boolean);
  while (segments.length && segments.at(-1)!.startsWith("{")) segments.pop();
  const segment = segments.at(-1);
  return segment && /^[a-z][a-z0-9_]*$/.test(segment) ? segment : null;
}

function targetScope(
  value: unknown,
  targetPath: readonly string[] | undefined,
  envelope?: string | null,
): unknown[] {
  if (targetPath?.length) return recordsAtPath(value, targetPath);
  const held = envelope ? envelopeRecords(value, envelope) : null;
  if (held) return held;
  if (Array.isArray(value)) return value;
  return [value];
}

function fieldValue(record: unknown, field: string): unknown {
  if (!record || typeof record !== "object" || Array.isArray(record)) return undefined;
  const path = wirePath(field);
  return path.length > 0 ? pathValue(record, path) : undefined;
}

function targetRecords(
  value: unknown,
  target: unknown,
  targetField: string,
  targetPath: readonly string[] | undefined,
  envelope?: string | null,
): unknown[] {
  return targetScope(value, targetPath, envelope).filter((record) => {
    const identity = fieldValue(record, targetField);
    return identity !== undefined && identity !== null && String(identity) === String(target);
  });
}

/** Canvas's own record of a deletion, as the read returns it. */
function deletedStateValue(data: unknown): boolean {
  return String(valueByKey(data, "workflow_state") ?? "") === "deleted"
    || valueByKey(data, "deleted") === true
    || valueByKey(data, "archived") === true;
}

function verification(
  status: BrowserVerification["status"],
  plan: BrowserReadbackPlan,
  evidence: string,
): BrowserVerification {
  return {
    schema: "morrow.browser-verification.v1",
    status,
    strategy: plan.strategy,
    readTool: plan.readOperation.toolName,
    evidence,
  };
}

/** True when a pre-image read can judge this plan: one target, and requested fields to compare. */
export function supportsReadbackPreImage(plan: BrowserReadbackPlan | null | undefined): boolean {
  if (!plan) return false;
  if (plan.strategy === "collection-order-neighbour") return Boolean(plan.placement);
  if (!plan.targetId || (plan.assertions || []).length === 0) return false;
  return ["updated-resource", "created-resource", "collection-contains-target", "observed-collection-contains-target"]
    .includes(plan.strategy);
}

/**
 * Reads the asserted fields from a pre-write read of the plan's single target.
 * A read that is not one record, or that lacks every requested field, gives no
 * pre-image, so the write keeps today's result. A module placement keeps the
 * whole saved order, because the neighbour relationship is what it must prove.
 */
export function readbackPreImage(
  plan: BrowserReadbackPlan | null | undefined,
  readResult: BrowserReadbackResult | null | undefined,
): BrowserReadbackPreImage | undefined {
  if (!supportsReadbackPreImage(plan) || !plan || !readResult || readResult.ok !== true || readResult.truncated === true) {
    return undefined;
  }
  if (plan.strategy === "collection-order-neighbour") {
    const order = moduleOrder(readResult.data);
    return order.length > 0 ? { module_order: [order.map((entry) => [entry.id, entry.position])] } : undefined;
  }
  const envelope = collectionEnvelopeKey(plan.readOperation?.path);
  const records = plan.targetId
    ? targetRecords(readResult.data, plan.targetId, plan.targetField || "id", plan.targetPath, envelope)
    : targetScope(readResult.data, plan.targetPath, envelope);
  if (records.length !== 1) return undefined;
  const record = records[0];
  const preImage: Record<string, readonly unknown[]> = {};
  for (const assertion of plan.assertions || []) {
    const values = assertedValues(record, assertion.paths);
    if (values.length > 0) preImage[assertion.inputName] = values;
  }
  return Object.keys(preImage).length > 0 ? preImage : undefined;
}

function preImageCarried(plan: BrowserReadbackPlan, preImage: BrowserReadbackPreImage): boolean {
  return (plan.assertions || []).some((assertion) => (preImage[assertion.inputName] || []).length > 0);
}

/** Every asserted field the pre-image carries still equals the request. */
function preImageAlreadyMatched(plan: BrowserReadbackPlan, preImage: BrowserReadbackPreImage): boolean {
  const assertions = (plan.assertions || []).filter((assertion) => (preImage[assertion.inputName] || []).length > 0);
  return assertions.length > 0 && assertions.every((assertion) => (
    (preImage[assertion.inputName] || []).some((value) => equivalentAssertion(value, assertion))
  ));
}

/**
 * The fresh read still holds every asserted field exactly as the pre-image did.
 * That is what proves the write was not applied.
 */
function readbackEqualsPreImage(
  plan: BrowserReadbackPlan,
  readResult: BrowserReadbackResult,
  preImage: BrowserReadbackPreImage,
): boolean {
  const envelope = collectionEnvelopeKey(plan.readOperation?.path);
  const records = plan.targetId
    ? targetRecords(readResult.data, plan.targetId, plan.targetField || "id", plan.targetPath, envelope)
    : targetScope(readResult.data, plan.targetPath, envelope);
  if (records.length !== 1) return false;
  const record = records[0];
  let compared = 0;
  for (const assertion of plan.assertions || []) {
    const before = preImage[assertion.inputName] || [];
    if (before.length === 0) continue;
    const now = assertedValues(record, assertion.paths);
    if (now.length === 0) return false;
    // Compare the stable projection: a rotated file token is not a change.
    if (!now.some((value) => before.some((earlier) => (
      equivalent(stableValue(value), stableValue(earlier), assertion.paths[0])
    )))) return false;
    compared += 1;
  }
  return compared > 0;
}

/**
 * Judges a fresh read against the plan. When the caller also supplies the
 * asserted fields read before the write, the verdict names what the write did:
 * a verified read is `changed` or `already_matched`, and a mismatch is
 * `not_applied` or `diverged`.
 */
export function evaluateBrowserReadback(
  plan: BrowserReadbackPlan | null | undefined,
  readResult: BrowserReadbackResult | null | undefined,
  preImage?: BrowserReadbackPreImage,
): BrowserVerification {
  if (plan?.strategy === "collection-order-neighbour") {
    return evaluateModulePlacementReadback(plan, readResult, preImage);
  }
  const verdict = evaluateReadbackVerdict(plan, readResult);
  if (!plan || !preImage || !preImageCarried(plan, preImage)) return verdict;
  if (verdict.status !== "verified" && verdict.status !== "mismatch") return verdict;
  const effect: BrowserVerificationEffect = verdict.status === "verified"
    ? (preImageAlreadyMatched(plan, preImage) ? "already_matched" : "changed")
    : (readResult && readbackEqualsPreImage(plan, readResult, preImage) ? "not_applied" : "diverged");
  return { ...verdict, effect };
}

function moduleOrderFromPreImage(preImage: BrowserReadbackPreImage | undefined): ModuleOrderEntry[] | undefined {
  const carried = preImage?.module_order;
  const saved = Array.isArray(carried) ? carried[0] : undefined;
  if (!Array.isArray(saved)) return undefined;
  return saved.map((entry) => {
    if (!Array.isArray(entry)) return { id: "", position: 0 };
    return { id: moduleId(entry[0]), position: Number(entry[1]) };
  }).filter((entry) => entry.id && Number.isFinite(entry.position));
}

/**
 * A module placement is verified only against the whole saved order. The item
 * must hold its intended neighbour, the membership must be unchanged, and every
 * other item must keep its relative order. Without the order read before the
 * write there is nothing to prove, so the change stays unconfirmed rather than
 * borrowing the moved record's own integer.
 */
function evaluateModulePlacementReadback(
  plan: BrowserReadbackPlan,
  readResult: BrowserReadbackResult | null | undefined,
  preImage: BrowserReadbackPreImage | undefined,
): BrowserVerification {
  if (!readResult) return { schema: "morrow.browser-verification.v1", status: "unconfirmed", reason: "readback_unavailable" };
  if (readResult.ok !== true) {
    return verification("unconfirmed", plan, `fresh_readback_http_${Number(readResult.status || 0)}`);
  }
  if (readResult.truncated === true) return verification("unconfirmed", plan, "collection_readback_incomplete");
  const after = moduleOrder(readResult.data);
  if (after.length === 0) return verification("unconfirmed", plan, "collection_readback_shape_invalid");
  const before = moduleOrderFromPreImage(preImage);
  if (!before || !plan.placement) return verification("unconfirmed", plan, "module_order_preimage_unavailable");
  const intent = derivePlacementIntent(before, plan.placement.itemId, plan.placement.position);
  if (!intent) return verification("unconfirmed", plan, "module_order_intent_unresolved");
  const outcome = verifyPlacement(before, after, plan.placement.itemId, intent);
  return outcome.ok
    ? verification("verified", plan, "fresh_module_order_matches_placement")
    : verification("mismatch", plan, outcome.reason);
}

function evaluateReadbackVerdict(
  plan: BrowserReadbackPlan | null | undefined,
  readResult: BrowserReadbackResult | null | undefined,
): BrowserVerification {
  if (!plan || !readResult) return { schema: "morrow.browser-verification.v1", status: "unconfirmed", reason: "readback_unavailable" };
  const absent = readResult.ok === false && [404, 410].includes(Number(readResult.status));
  if (["deleted-resource", "deleted-or-archived-resource"].includes(plan.strategy) && absent) {
    return verification("verified", plan, "fresh_readback_absent");
  }
  // Canvas deletes some records softly: the read still answers, and the record
  // carries the deleted state itself. A record that comes back without that
  // state proves nothing here, and the plan's listing settles it.
  if (plan.strategy === "deleted-resource" && readResult.ok === true) {
    return deletedStateValue(readResult.data)
      ? verification("verified", plan, "fresh_readback_deleted_state")
      : verification("unconfirmed", plan, "resource_still_returned");
  }
  if (readResult.ok !== true) {
    return verification("unconfirmed", plan, `fresh_readback_http_${Number(readResult.status || 0)}`);
  }
  if (plan.strategy === "collection-empty") {
    if (readResult.truncated === true) return verification("unconfirmed", plan, "collection_readback_incomplete");
    if (!Array.isArray(readResult.data)) return verification("unconfirmed", plan, "collection_readback_shape_invalid");
    return readResult.data.length === 0
      ? verification("verified", plan, "fresh_collection_empty")
      : verification("mismatch", plan, "collection_not_empty");
  }
  if (plan.strategy === "deleted-or-archived-resource") {
    const archived = valueByKey(readResult.data, "archived") ?? valueByKey(readResult.data, "deleted");
    return archived === true
      ? verification("verified", plan, "fresh_readback_archived")
      : verification("mismatch", plan, "resource_remains_active");
  }
  if (plan.strategy === "collection-order") {
    if (readResult.truncated === true) return verification("unconfirmed", plan, "collection_readback_incomplete");
    if (!Array.isArray(readResult.data) || !plan.orderedTargets?.length) return verification("unconfirmed", plan, "collection_readback_shape_invalid");
    const wanted = new Set(plan.orderedTargets);
    const listed = readResult.data.map((record) => String(fieldValue(record, plan.targetField || "id") ?? "")).filter((id) => wanted.has(id));
    return listed.length === plan.orderedTargets.length && listed.every((id, index) => id === plan.orderedTargets![index])
      ? verification("verified", plan, "fresh_listing_matches_requested_order")
      : verification("mismatch", plan, "listing_order_differs");
  }
  if (!plan.targetId && (plan.assertions || []).length === 0) {
    return verification("unconfirmed", plan, "no_exact_postcondition");
  }
  // A change that applies to every record in a listing is proved only by the complete listing, with
  // every record carrying the requested state.
  const envelope = collectionEnvelopeKey(plan.readOperation?.path);
  if (plan.strategy === "collection-every-record") {
    if (readResult.truncated === true) return verification("unconfirmed", plan, "collection_readback_incomplete");
    const records = targetScope(readResult.data, plan.targetPath, envelope);
    if (!Array.isArray(readResult.data) && !plan.targetPath?.length
      && !(envelope && isEnvelopedCollection(readResult.data, envelope))) {
      return verification("unconfirmed", plan, "collection_readback_shape_invalid");
    }
    for (const record of records) {
      for (const assertion of plan.assertions || []) {
        const values = assertedValues(record, assertion.paths);
        if (values.length === 0) return verification("unconfirmed", plan, "requested_fields_not_returned");
        if (!values.some((value) => equivalentAssertion(value, assertion))) {
          return verification("mismatch", plan, `requested_field_mismatch:${assertion.inputName}`);
        }
      }
    }
    return verification("verified", plan, "fresh_every_record_matches_requested_postcondition");
  }
  if (["collection-contains-target", "collection-omits-target"].includes(plan.strategy) && readResult.truncated === true) {
    return verification("unconfirmed", plan, "collection_readback_incomplete");
  }
  if (["collection-contains-target", "collection-omits-target"].includes(plan.strategy) && !plan.targetId) {
    return verification("unconfirmed", plan, "collection_target_unresolved");
  }
  const targetField = plan.targetField || "id";
  if (plan.strategy === "collection-omits-target") {
    const scope = targetScope(readResult.data, plan.targetPath, envelope);
    if (scope.length > 0 && !scope.some((record) => fieldValue(record, targetField) !== undefined)) {
      return verification("unconfirmed", plan, "readback_records_lack_target_field");
    }
    return targetRecords(readResult.data, plan.targetId, targetField, plan.targetPath, envelope).length === 0
      ? verification("verified", plan, "fresh_collection_omits_target")
      : verification("mismatch", plan, "target_still_present");
  }
  const records = plan.targetId
    ? targetRecords(readResult.data, plan.targetId, targetField, plan.targetPath, envelope)
    : targetScope(readResult.data, plan.targetPath, envelope);
  if (plan.targetId && records.length === 0) return verification("mismatch", plan, "target_missing_from_readback");
  // Two records with the target's id prove neither the change nor its absence.
  if (plan.targetId && records.length > 1) return verification("unconfirmed", plan, "target_ambiguous_in_readback");
  // Without a target id the read answers about one record only. Several records prove
  // nothing about the one that was written.
  if (!plan.targetId && records.length !== 1) return verification("unconfirmed", plan, "readback_target_unresolved");
  const record = records[0];
  for (const assertion of plan.assertions || []) {
    const values = assertedValues(record, assertion.paths);
    if (values.length === 0) return verification("unconfirmed", plan, "requested_fields_not_returned");
    if (!values.some((value) => equivalentAssertion(value, assertion))) {
      return verification("mismatch", plan, `requested_field_mismatch:${assertion.inputName}`);
    }
  }
  return verification("verified", plan, "fresh_readback_matches_requested_postcondition");
}

/** True when one record carries every requested field value the write asked for. */
export function matchesReadbackAssertions(
  record: unknown,
  assertions: readonly BrowserReadbackAssertion[],
): boolean {
  return assertions.every((assertion) => {
    const values = assertedValues(record, assertion.paths);
    return values.length > 0 && values.some((value) => equivalentAssertion(value, assertion));
  });
}

/** Reads one named field from one record using the readback name comparison. */
export function readbackFieldValue(record: unknown, field: string): unknown {
  return fieldValue(record, field);
}

export interface CanvasRecoveryRead {
  readonly readTool: string;
  readonly readOperationKey?: string;
  readonly arguments: Readonly<Record<string, string | number | readonly string[]>>;
}

export interface CanvasRecoveryDescriptor {
  readonly schema: "morrow.canvas-recovery-descriptor.v1";
  readonly strategy: string;
  readonly writeMethod: string;
  readonly assertions: readonly BrowserReadbackAssertion[];
  readonly preconditionSnapshotSha256?: string;
  readonly hashedAssertions?: readonly {
    readonly paths: readonly (readonly string[])[];
    readonly expectedSha256: string;
  }[];
  readonly read?: CanvasRecoveryRead & {
    readonly targetId?: string;
    readonly targetField?: string;
    readonly targetPath?: readonly string[];
  };
  readonly collection?: CanvasRecoveryRead;
  readonly newQuizLifecycle?: {
    readonly kind: "create" | "delete";
    readonly beforeIds: readonly string[];
    readonly targetId?: string;
    readonly requestedQuiz?: Readonly<Record<string, unknown>>;
    readonly getTool?: string;
  };
}

// A retained descriptor is a route plus its id arguments plus the exact field
// values the reviewer already approved. Anything larger than one short field,
// such as a page body, a discussion message, or a long free-text answer, is not retained,
// and the whole descriptor is dropped rather than silently weakened, because an
// unchecked assertion would let a later re-check report a postcondition it never
// proved.
const MAX_RETAINED_VALUE_LENGTH = 200;
const MAX_RETAINED_VALUE_COUNT = 50;

function retainableValue(value: unknown): boolean {
  if (value === null || typeof value === "boolean" || typeof value === "number") return true;
  if (typeof value === "string") return value.length <= MAX_RETAINED_VALUE_LENGTH;
  return Array.isArray(value)
    && value.length <= MAX_RETAINED_VALUE_COUNT
    && value.every((entry) => retainableValue(entry));
}

function retainableRead(read: CanvasRecoveryRead | undefined): boolean {
  return !read || Object.values(read.arguments).every((value) => retainableValue(value));
}

function recoveryRead(
  operation: CanvasReadbackOperation | undefined,
  argumentsValue: Readonly<Record<string, string | number | readonly string[]>> | null,
): CanvasRecoveryRead | undefined {
  if (!operation || !argumentsValue) return undefined;
  return {
    readTool: operation.toolName,
    ...(operation.key ? { readOperationKey: operation.key } : {}),
    arguments: argumentsValue,
  };
}

/**
 * Plans the read-only comparator Morrow keeps with an operation record so an
 * unresolved Canvas write can be checked later without ever resending it.
 * `writeData` is absent when the write outcome is unknown; the descriptor then
 * carries only the reads that can be addressed from the approved arguments.
 */
export function planCanvasRecoveryDescriptor(
  operations: readonly CanvasReadbackOperation[],
  write: CanvasReadbackOperation | null | undefined,
  args: Readonly<Record<string, unknown>> | undefined,
  writeData: unknown,
): CanvasRecoveryDescriptor | null {
  if (!write || write.readOnly) return null;
  if (canvasReadbackBlocker(write)) return null;
  const plan = planBrowserReadback(operations, write, args, writeData);
  const override = EXACT_READBACKS[write.nickname];
  // A POST can land more than once through the browser transport, so the parent
  // collection is retained as well. It is the only read that can show a second
  // created record.
  const collectionOperation = write.method === "POST" ? exactRead(operations, write) : undefined;
  const collection = recoveryRead(
    collectionOperation,
    collectionOperation ? readArguments(collectionOperation, args, undefined, undefined, writeData) : null,
  );
  const assertions = plan ? plan.assertions : requestedAssertions(write, args, override?.ignoredAssertions, override?.bodyAssertions);
  if (!plan && !collection) return null;
  if (assertions.length === 0 && !plan?.targetId) return null;
  if (!assertions.every((assertion) => retainableValue(assertion.expected))) return null;
  const read = plan
    ? {
        ...recoveryRead(plan.readOperation, plan.arguments)!,
        ...(plan.targetId === undefined ? {} : { targetId: plan.targetId }),
        ...(plan.targetField === undefined ? {} : { targetField: plan.targetField }),
        ...(plan.targetPath === undefined ? {} : { targetPath: plan.targetPath }),
      }
    : undefined;
  if (!retainableRead(read) || !retainableRead(collection)) return null;
  if (read?.targetId !== undefined && !retainableValue(read.targetId)) return null;
  return {
    schema: "morrow.canvas-recovery-descriptor.v1",
    strategy: plan?.strategy || (write.method === "POST" ? "created-resource" : "updated-resource"),
    writeMethod: write.method,
    assertions,
    ...(read ? { read } : {}),
    ...(collection ? { collection } : {}),
  };
}

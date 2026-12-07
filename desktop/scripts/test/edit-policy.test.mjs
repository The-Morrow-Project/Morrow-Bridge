import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as editPolicy from "../../connector/extension/src/edit-policy.js";
import { STRUCTURAL_EDIT_FIELDS, categoriesForBinding, changedFields, createEditPermission, validEditPermission } from "../../connector/extension/src/edit-policy.js";
import { STRUCTURAL_EDIT_FIELDS as bridgeStructuralEditFields, matchesBridgeEditPermission } from "../../packages/bridge-protocol/dist/index.js";

const root = new URL("../../", import.meta.url);
const moodleOperations = JSON.parse(readFileSync(new URL("connector/extension/generated/moodle-browser-catalog.json", root), "utf8")).operations;
const options = categoriesForBinding({ provider: "moodle" }, moodleOperations);
const option = (toolName) => options.find((entry) => entry.id === `action:moodle:${toolName}`);

const LIFECYCLE_GROUP = "Moodle · Course lifecycle";
const WHOLE_COURSE_TOOLS = ["moodle_hide_course", "moodle_show_course"];
// A course format change removes nothing, so it is not destructive, but it moves every section and
// activity in the course. It belongs with the other whole-course actions and carries its own note.
const COURSE_FORMAT_TOOL = "moodle_change_course_format";
const IDENTITY_ARGUMENTS = ["after_chapter_id", "category_id", "chapter_id", "grade_item_id", "section_name", "section_number", "slot_id", "user_id"];
// An enrolment or role write changes what one person can reach in the course rather than the
// course's content, so the whole family has its own group. Unenrolling is destructive and still
// belongs there, with the rest of the family, instead of with the content lifecycle actions.
const ENROLMENT_TOOLS = ["moodle_enrol_participant", "moodle_suspend_participant", "moodle_unenrol_participant", "moodle_assign_role", "moodle_remove_role"];
// Restoring a course copies a whole course into this one, so it carries the backup and reuse group
// rather than the per-content lifecycle group. It is destructive and stays with its own family.
const OWN_GROUP_TOOLS = [...ENROLMENT_TOOLS, "moodle_start_course_restore"];
const CATALOG_DIGEST = "b".repeat(64);
const binding = {
  sourceBindingId: "moodle:course-2",
  provider: "moodle",
  origin: "https://moodle.example.edu",
  siteUrl: "https://moodle.example.edu",
  principalFingerprint: "a".repeat(64),
  courseId: "2",
  sessionGeneration: 1,
};

function bridgeBinding(permission) {
  return { sourceBindingId: binding.sourceBindingId, provider: "moodle", courseId: binding.courseId, runtimeVerified: true, editPermission: permission };
}

test("a Moodle write that removes content or changes whole-course visibility states its wider effect", () => {
  const deleteChapter = option("moodle_delete_book_chapter");
  assert.equal(deleteChapter.availability, "edit");
  assert.equal(deleteChapter.group, LIFECYCLE_GROUP);
  assert.equal(deleteChapter.tier, "destructive");
  assert.match(deleteChapter.description, /It removes or replaces saved course content for everyone in the course, and Morrow cannot undo it\.$/);

  const replacePackage = option("moodle_replace_scorm_package");
  assert.equal(replacePackage.group, LIFECYCLE_GROUP);
  assert.match(replacePackage.description, /It removes or replaces saved course content for everyone in the course, and Morrow cannot undo it\.$/);
  assert.ok(replacePackage.description.length <= 1_000);

  for (const toolName of WHOLE_COURSE_TOOLS) {
    const wholeCourse = option(toolName);
    assert.equal(wholeCourse.availability, "edit", toolName);
    assert.equal(wholeCourse.group, LIFECYCLE_GROUP, toolName);
    assert.match(wholeCourse.description, /It changes whether the whole course is visible to every enrolled learner, not one activity in it\.$/, toolName);
  }

  const changeFormat = option(COURSE_FORMAT_TOOL);
  assert.equal(changeFormat.availability, "edit");
  assert.equal(changeFormat.group, LIFECYCLE_GROUP);
  assert.equal(changeFormat.tier, "standard");
  assert.match(changeFormat.description, /It changes where every section and every activity in the course appears for everyone in it, not one activity, and Morrow cannot put the previous layout back\.$/);
  assert.ok(changeFormat.description.length <= 1_000);
});

test("the course lifecycle group holds exactly those actions and keeps them out of the per-noun groups", () => {
  const expected = moodleOperations
    .filter((operation) => operation.readOnly === false && !OWN_GROUP_TOOLS.includes(operation.toolName)
      && (operation.destructive === true || WHOLE_COURSE_TOOLS.includes(operation.toolName) || operation.toolName === COURSE_FORMAT_TOOL))
    .map((operation) => `action:moodle:${operation.toolName}`)
    .sort();
  assert.ok(expected.length > 0);
  assert.deepEqual(options.filter((entry) => entry.group === LIFECYCLE_GROUP).map((entry) => entry.id).sort(), expected);

  const bookChapterGroup = options.filter((entry) => entry.group === "Moodle · Book Chapter").map((entry) => entry.id);
  assert.ok(bookChapterGroup.includes("action:moodle:moodle_update_book_chapter"));
  assert.equal(bookChapterGroup.includes("action:moodle:moodle_delete_book_chapter"), false);

  const updateAssignment = option("moodle_update_assignment");
  assert.equal(updateAssignment.group, "Moodle · Assignment");
  assert.equal(updateAssignment.tier, "standard");
  assert.doesNotMatch(updateAssignment.description, /whole course|cannot undo it/);
});

test("no Moodle Edit action grants an identity argument as a changed field", async () => {
  const enabledCategories = options.filter((entry) => entry.availability === "edit").map((entry) => entry.id);
  assert.ok(enabledCategories.length > 0);
  const permission = await createEditPermission({ binding, catalogDigest: CATALOG_DIGEST, revision: 1, enabledCategories, operations: moodleOperations });
  const granted = new Set(permission.rules.flatMap((rule) => rule.allowedChangedFields));
  for (const field of IDENTITY_ARGUMENTS) assert.equal(granted.has(field), false, field);
  assert.ok(granted.has("title") && granted.has("content"), "the derived Moodle grants no longer name any editable field");
});

test("a granted Moodle Book chapter edit still authorizes the exact write it named", async () => {
  const permission = await createEditPermission({
    binding, catalogDigest: CATALOG_DIGEST, revision: 1, operations: moodleOperations,
    enabledCategories: ["action:moodle:moodle_update_book_chapter"],
  });
  assert.deepEqual(permission.rules, [{
    operationKey: "moodle.form.mod.book.chapter.write.v1",
    toolName: "moodle_update_book_chapter",
    allowedChangedFields: ["content", "title"],
  }]);
  const args = { course_id: 2, module_id: 7, chapter_id: 31, title: "Evidence", content: "<p>Cells move water.</p>", expected_digest: "d".repeat(64) };
  assert.deepEqual(changedFields(args), ["content", "title"]);
  assert.equal(matchesBridgeEditPermission(bridgeBinding(permission), {
    provider: "moodle",
    catalogDigest: CATALOG_DIGEST,
    operationKey: "moodle.form.mod.book.chapter.write.v1",
    toolName: "moodle_update_book_chapter",
    arguments: args,
  }), true);
});

test("a granted Moodle Book chapter deletion carries no field grant and still authorizes its own write", async () => {
  const permission = await createEditPermission({
    binding, catalogDigest: CATALOG_DIGEST, revision: 1, operations: moodleOperations,
    enabledCategories: ["action:moodle:moodle_delete_book_chapter"],
  });
  assert.deepEqual(permission.rules, [{
    operationKey: "moodle.form.mod.book.chapter.delete.write.v1",
    toolName: "moodle_delete_book_chapter",
    allowedChangedFields: [],
  }]);
  const args = { course_id: 2, module_id: 7, chapter_id: 31, expected_digest: "d".repeat(64) };
  assert.deepEqual(changedFields(args), []);
  assert.equal(matchesBridgeEditPermission(bridgeBinding(permission), {
    provider: "moodle",
    catalogDigest: CATALOG_DIGEST,
    operationKey: "moodle.form.mod.book.chapter.delete.write.v1",
    toolName: "moodle_delete_book_chapter",
    arguments: args,
  }), true);
  assert.equal(matchesBridgeEditPermission(bridgeBinding(permission), {
    provider: "moodle",
    catalogDigest: CATALOG_DIGEST,
    operationKey: "moodle.form.mod.book.chapter.delete.write.v1",
    toolName: "moodle_delete_book_chapter",
    arguments: { ...args, title: "Renamed" },
  }), false);
});

test("the extension and the bridge hold the same structural field list", () => {
  assert.deepEqual([...bridgeStructuralEditFields].sort(), [...STRUCTURAL_EDIT_FIELDS].sort());
});

test("a granted Moodle enrolment authorizes its own write, whose only argument names the person", async () => {
  const permission = await createEditPermission({
    binding, catalogDigest: CATALOG_DIGEST, revision: 1, operations: moodleOperations,
    enabledCategories: ["action:moodle:moodle_enrol_participant"],
  });
  assert.deepEqual(permission.rules, [{
    operationKey: "moodle.form.enrol.participant.enrol.write.v1",
    toolName: "moodle_enrol_participant",
    allowedChangedFields: [],
  }]);
  const args = { course_id: 2, user_id: 14, expected_digest: "d".repeat(64) };
  assert.deepEqual(changedFields(args), []);
  assert.equal(matchesBridgeEditPermission(bridgeBinding(permission), {
    provider: "moodle",
    catalogDigest: CATALOG_DIGEST,
    operationKey: "moodle.form.enrol.participant.enrol.write.v1",
    toolName: "moodle_enrol_participant",
    arguments: args,
  }), true);
});

// Edit is not timed: it stays on until the educator returns the course to Plan. A grant saved
// before this rule kept its own end time, and it lapses to Plan at that time; it never becomes a
// grant with no end.
test("new Edit access has no end time and stays valid until it is removed", async () => {
  const enabledCategories = ["action:moodle:moodle_update_book_chapter"];
  const permission = await createEditPermission({ binding, catalogDigest: CATALOG_DIGEST, revision: 1, enabledCategories, operations: moodleOperations });
  assert.equal(Object.hasOwn(permission, "expiresAt"), false);
  assert.deepEqual(await validEditPermission({ permission, binding, catalogDigest: CATALOG_DIGEST, operations: moodleOperations }), permission);
  for (const name of ["SETTINGS_EDIT_DURATIONS", "CONVERSATIONAL_EDIT_DURATION_MS", "validEditDuration"]) {
    assert.equal(Object.hasOwn(editPolicy, name), false, `${name} still offers a timed Edit grant`);
  }
});

test("a saved grant that still carries an end time is honored until then, then lapses to Plan", async () => {
  const enabledCategories = ["action:moodle:moodle_update_book_chapter"];
  const expiresAt = Date.now() + 60_000;
  const legacy = await createEditPermission({ binding, catalogDigest: CATALOG_DIGEST, revision: 1, enabledCategories, operations: moodleOperations, expiresAt });
  assert.equal(legacy.expiresAt, expiresAt);
  assert.deepEqual(await validEditPermission({ permission: legacy, binding, catalogDigest: CATALOG_DIGEST, operations: moodleOperations }), legacy);
  const lapsed = { ...legacy, expiresAt: Date.now() - 1 };
  assert.equal(await validEditPermission({ permission: lapsed, binding, catalogDigest: CATALOG_DIGEST, operations: moodleOperations }), null);
  const extended = { ...legacy };
  delete extended.expiresAt;
  assert.equal(await validEditPermission({ permission: extended, binding, catalogDigest: CATALOG_DIGEST, operations: moodleOperations }), null, "removing the end time must not validate as a grant with no end");
});

test("the default Edit for a new course leaves out removal, beyond-course, unchecked, and field-choice actions", () => {
  const ids = editPolicy.defaultEditCategoryIds([
    { id: "b", availability: "edit", destructive: false, reach: "course", verification: "checked" },
    { id: "a", availability: "edit", destructive: false },
    { id: "remove", availability: "edit", destructive: true },
    { id: "site", availability: "edit", destructive: false, reach: "beyond" },
    { id: "unchecked", availability: "edit", destructive: false, verification: "unchecked" },
    { id: "fields", availability: "edit", destructive: false, requiresFieldSelection: true },
    { id: "review", availability: "review", destructive: false },
  ]);
  assert.deepEqual(ids, ["a", "b"]);

  const defaults = editPolicy.defaultEditCategoryIds(options);
  assert.ok(defaults.length > 0);
  assert.ok(defaults.includes("action:moodle:moodle_update_page"));
  assert.ok(!defaults.includes("action:moodle:moodle_delete_book_chapter"));
  assert.ok(!defaults.includes("action:moodle:moodle_delete_activity"));
  assert.equal(option("moodle_copy_course").availability, "edit");
  assert.ok(!defaults.includes("action:moodle:moodle_copy_course"), "copying a course creates a course outside the connected one");
});

test("the default Edit for a new course is a valid grant", async () => {
  const permission = await createEditPermission({
    binding,
    catalogDigest: CATALOG_DIGEST,
    revision: 1,
    enabledCategories: editPolicy.defaultEditCategoryIds(options),
    operations: moodleOperations,
  });
  assert.equal(permission.expiresAt, undefined);
  assert.ok(await validEditPermission({ permission, binding, catalogDigest: CATALOG_DIGEST, operations: moodleOperations }));
  const write = (operationKey, toolName, args) => matchesBridgeEditPermission(bridgeBinding(permission), {
    provider: "moodle", catalogDigest: CATALOG_DIGEST, operationKey, toolName, arguments: args,
  });
  assert.equal(write("moodle.form.course.modedit.page.write.v1", "moodle_update_page", { course_id: 2, module_id: 7, name: "Cells", expected_digest: "d".repeat(64) }), true);
  assert.equal(write("moodle.form.mod.book.chapter.delete.write.v1", "moodle_delete_book_chapter", { course_id: 2, module_id: 7, chapter_id: 31, expected_digest: "d".repeat(64) }), false);
  const copy = moodleOperations.find((entry) => entry.toolName === "moodle_copy_course");
  const copyArgs = { course_id: 2, new_full_name: "Copy", new_short_name: "COPY", category_id: 1, acknowledge_new_course: true, expected_digest: "d".repeat(64) };
  assert.equal(write(copy.key, copy.toolName, copyArgs), false, "the default grant does not authorize copying the course");
  const withCopy = await createEditPermission({ binding, catalogDigest: CATALOG_DIGEST, revision: 1, enabledCategories: ["action:moodle:moodle_copy_course"], operations: moodleOperations });
  assert.equal(matchesBridgeEditPermission(bridgeBinding(withCopy), { provider: "moodle", catalogDigest: CATALOG_DIGEST, operationKey: copy.key, toolName: copy.toolName, arguments: copyArgs }), true, "a grant that names the copy authorizes it, so the refusal above is the default's own");
});

test("the default Edit for a new Canvas course leaves out Item Bank changes that can reach other courses", () => {
  const read = (name) => JSON.parse(readFileSync(new URL(`connector/extension/generated/${name}`, root), "utf8")).operations;
  const canvasOperations = [...read("canvas-api-catalog.json").map((operation) => ({ ...operation, provider: "canvas" })), ...read("canvas-browser-catalog.json")];
  const canvasOptions = categoriesForBinding({ provider: "canvas" }, canvasOperations);
  const defaults = editPolicy.defaultEditCategoryIds(canvasOptions);
  const bankOptions = canvasOptions.filter((entry) => entry.id.startsWith("action:canvas:canvas_item_bank_") && entry.availability === "edit" && !entry.destructive);
  assert.ok(bankOptions.length > 1);
  for (const entry of bankOptions) {
    const toolName = entry.id.replace("action:canvas:", "");
    const reachesOthers = Object.hasOwn(canvasOperations.find((operation) => operation.toolName === toolName)?.inputSchema?.properties || {}, "acknowledged_course_ids");
    assert.equal(defaults.includes(entry.id), !reachesOthers, `${toolName} ${reachesOthers ? "can reach other courses" : "reaches only this course"}`);
  }
  assert.ok(defaults.includes("action:canvas:canvas_item_bank_create_bank"));
  assert.ok(!defaults.includes("action:canvas:canvas_item_bank_share_bank"));
});

test("a raw module or item position is refused in Edit without pointing to an unregistered tool", () => {
  const updateModule = "PUT /v1/courses/{course_id}/modules/{id}#update_module";
  const updateItem = "PUT /v1/courses/{course_id}/modules/{module_id}/items/{id}#update_module_item";
  const moduleReason = editPolicy.modulePositionEditRefusal({ key: updateModule }, { course_id: "42", id: "7", module_position: 2 });
  assert.match(moduleReason, /through review/i);
  assert.doesNotMatch(moduleReason, /morrow_plan_module_item_move/);
  assert.match(moduleReason, /module_position/);
  const itemReason = editPolicy.modulePositionEditRefusal({ key: updateItem }, { course_id: "42", module_id: "7", id: "104", module_item_position: 3 });
  assert.match(itemReason, /through review/i);
  assert.doesNotMatch(itemReason, /morrow_plan_module_item_move/);
  assert.match(itemReason, /module_item_position/);
  assert.equal(editPolicy.wholeBodyEditRefusal({ key: updateItem }, { course_id: "42", module_id: "7", id: "104", module_item_position: 3 }), itemReason);
  assert.equal(editPolicy.modulePositionEditRefusal({ key: updateItem }, { course_id: "42", module_id: "7", id: "104", module_item_title: "Renamed" }), null);
});

test("the module structure bundle no longer grants a raw position", () => {
  const spec = editPolicy.CURATED_CATEGORY_SPECS.find((entry) => entry.id === "canvas_modules_structure");
  assert.ok(spec);
  const fields = spec.rules.flatMap((rule) => rule.allowedChangedFields);
  assert.ok(!fields.includes("module_position"), "module_position must stay out of Edit");
  assert.ok(!fields.includes("module_item_position"), "module_item_position must stay out of Edit");
  assert.ok(fields.includes("module_name"), "renaming a module stays grantable");
  assert.ok(fields.includes("module_item_title"), "retitling an item stays grantable");
});

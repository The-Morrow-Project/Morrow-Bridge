import assert from "node:assert/strict";
import test from "node:test";
import { CURATED_CATEGORY_SPECS } from "../../connector/extension/src/edit-policy.js";

/**
 * NO-ROUTINE-WHOLE-BODY (Wave W, from DEPUTY-VISION G-1/V-8): a routine Edit bundle must never
 * carry a raw rich HTML body field. Edit sends a guarded find and replace against the live body;
 * a whole body typed from a sanitized read silently drops styles, embeds and hidden blocks.
 */
const RICH_WHOLE_BODY_FIELDS = new Set([
  "wiki_page_body",
  "assignment_description",
  "message",
  "quiz_description",
  "calendar_event_description",
  "course_syllabus_body",
]);

function violations(specs) {
  const found = [];
  for (const spec of specs) {
    if (spec?.routine !== true) continue;
    for (const rule of spec.rules ?? []) {
      for (const field of rule.allowedChangedFields ?? []) {
        if (RICH_WHOLE_BODY_FIELDS.has(field)) found.push(`${spec.id}: ${rule.toolName} allows ${field}`);
      }
    }
  }
  return found;
}

test("no routine Edit bundle carries a raw whole-body rich HTML field", () => {
  assert.deepEqual(violations(CURATED_CATEGORY_SPECS), []);
});

test("the rule bites on a seeded failing bundle", () => {
  const seeded = [{
    id: "seeded_pages_text",
    routine: true,
    rules: [{ operationKey: "PUT /v1/courses/{course_id}/pages/{url_or_id}#update_create_page_courses", toolName: "canvas_update_create_page_courses", allowedChangedFields: ["wiki_page_body", "wiki_page_title"] }],
  }];
  assert.deepEqual(violations(seeded), ["seeded_pages_text: canvas_update_create_page_courses allows wiki_page_body"]);
});

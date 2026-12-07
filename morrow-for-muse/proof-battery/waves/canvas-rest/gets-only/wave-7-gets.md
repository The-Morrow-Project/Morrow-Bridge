# WAVE 7 GETS: grading_standards + grading_periods + late_policy + assignment_groups (course 1001)

GET-only live-proof battery through the browser task. Every step is a plain
GET navigation inside this browser's authenticated Canvas session. There are
NO writes in this brief: no relay page, no forms, no CSRF token, nothing is
created, modified, or deleted, so no cleanup is needed.

ID CAPTURE (do this as you go; later steps use these placeholders):
- After list assignment groups: record the first group's "id" as {AG}.
- After list grading periods: record the first period's "id" as {GP} (may be none).
- After list grading standards: record the first standard's "id" as {GS} (may be none).

HARD RULES:
- Do not sign in. Do not enter any credentials. Do not fill any login form.
- Visit no site other than https://example.instructure.com.
- NEVER report cookie values, the CSRF token value, or any credential material.
- Work only with the API URLs below. Never click through the Canvas web UI;
  this is API work, not UI automation.
- Execute the operations in the exact order listed.
- Steps marked ANCHOR use an already-proven endpoint only to capture an ID
  for later steps. They are not proof claims; run them exactly as written.

STEP 1, SESSION CHECK (always first):
Navigate to https://example.instructure.com/api/v1/users/self and read the JSON body.
Session is alive only if the JSON shows id 5001 and name "Braden Riggins".
If you see a login page, a login redirect, or an error instead: STOP the whole
brief immediately and report session_dead. Attempt nothing further.

STEPS 2..N, THE OPERATIONS (in order):
Pace yourself: about one op every few seconds. On HTTP 429, wait the
Retry-After seconds and retry that op once. If an op returns 4xx/5xx, record
the status and body verbatim and continue with the next op; a 4xx on a step
marked PROBE is a valid result, not a failure.
STEP 2:
  op_id: g7-1
  catalog: C-33
  method: GET
  url: https://example.instructure.com/api/v1/courses/1001/assignment_groups
  action: navigate (GET), report the body
  capture: first element's "id" as {AG}
STEP 3:
  op_id: g7-2
  catalog: C-32
  method: GET
  url: https://example.instructure.com/api/v1/courses/1001/assignment_groups/{AG}
  action: navigate (GET), report the body
  only if: {AG} captured; otherwise report "skipped" with the reason and continue
STEP 4:
  op_id: g7-3
  catalog: C-213
  method: GET
  url: https://example.instructure.com/api/v1/courses/1001/grading_periods
  action: navigate (GET), report the body
  capture: first element's "id" as {GP} if any exist
STEP 5:
  op_id: g7-4
  catalog: C-212
  method: GET
  url: https://example.instructure.com/api/v1/courses/1001/grading_periods/{GP}
  action: navigate (GET), report the body
  only if: {GP} captured; otherwise report "skipped" with the reason and continue
STEP 6:
  op_id: g7-5
  catalog: C-218
  method: GET
  url: https://example.instructure.com/api/v1/courses/1001/grading_standards
  action: navigate (GET), report the body
  capture: first element's "id" as {GS} if any exist
STEP 7:
  op_id: g7-6
  catalog: C-217
  method: GET
  url: https://example.instructure.com/api/v1/courses/1001/grading_standards/{GS}
  action: navigate (GET), report the body
  only if: {GS} captured; otherwise report "skipped" with the reason and continue
STEP 8:
  op_id: g7-7
  catalog: C-229
  method: GET
  url: https://example.instructure.com/api/v1/courses/1001/late_policy
  action: navigate (GET), report the body
REPORT FORMAT (follow exactly):
First, one line per op in order:
  op_id | http_status | first_500_chars_of_body
(For skipped conditional steps: op_id | skipped | reason.)
Then a final section starting with the literal line RESULTS_JSON
followed by a JSON array, one object per op, in order:
  [{"op_id": "...", "status": 200, "body": "<JSON-escaped, max 2000 chars>"}, ...]
If the session check failed, the whole report is the single line: session_dead

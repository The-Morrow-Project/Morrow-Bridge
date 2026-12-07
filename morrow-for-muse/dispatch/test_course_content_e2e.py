#!/usr/bin/env python3
"""End to end: course content reaches the model with labels, and edits
of it reach Canvas with the real text.

Scenario (final sweep 2026-09-23, finding
muse/privacy/course-content-names-reach-model): a course page says
"Great work, Jane Doe (jane.doe@school.edu, login jdoe)". The educator
asks Muse to review the page, then to fix one word on it.

Failure modes this suite pins down (written before the code):
  1. The page body reached the model with Jane's name, email, and login:
     only [LEARNER-DATA] rows were projected, and only through the
     receipt's own records and what the vault already knew.
  2. The executor must read the course's whole student roster (every
     enrollment state, and students whose enrollment was deleted) before
     it reads or changes anything in the course, so a student the vault
     never saw is labeled too. Only students named in what the agent
     sees get a label in the vault.
  3. When that roster cannot be read, nothing in the course is read or
     changed (fail closed), and the educator hears why in plain words.
  4. Without the encrypted vault ('cryptography') there are no labels:
     the names are hidden one way ("[hidden: student name]"), and a
     write that still carries a hidden name is refused before anything
     is sent. Other reads and writes work.
  5. Saving an edited page back must put back exactly what the page
     said: "Jane" stays "Jane", the email stays the email, text that
     reads like a label stays as written. A label the course never
     issued is refused before anything is sent.
  6. In plan mode the prepared write stores labels, never the typed
     name, and approve sends the real name.
  7. A page write whose readback does not match reaches the agent and
     the journal with labels only.
  8. The roster read is now the first Canvas call of a course dispatch,
     so a sign-in that died there must arm the re-sign-in flow (write
     halt, quarantine, notice) exactly as a death on the first call
     did before, and a write refused by an active write halt must still
     reach Canvas not at all.
  9. --dry-run rendered the write after its labels were put back into
     the students' real text, so the dry-run report handed the agent
     every name, email, and login on the page. The report shows the
     request as the agent wrote it, with labels, and says the real text
     goes back only when the change is sent. (Added in the final sweep,
     2026-09-23, written before the fix.)
 10. A course given by its SIS code (course_id "sis_course_id:BIO101",
     which the path check accepts) skipped the roster read, because the
     roster read and the projection knew a course only by its number:
     the page reached the agent and the journal with every name, email,
     and login. Such a course is now refused before any Canvas call, and
     the projection refuses content from a course it cannot identify
     instead of passing it through. (Round-2 finding, 2026-09-23,
     written before the fix.)
 11. plan-write now names the object a change names by its title (the
     page "Week 1", not "week-1"). A title can name a student, so the
     title reaches the agent with labels, and the prepared write on
     disk keeps no name. (Round-2 finding, 2026-09-23, written before
     the fix.)
 12. A page's address is made from its title, so a page titled "Jane
     Doe IEP accommodations" has the address "jane-doe-iep-
     accommodations". The page list labeled the title but gave url and
     html_url as Canvas has them, to the agent and the journal, and a
     course file named "Jane_Doe_essay.pdf" kept the name in its
     display name and file name. The joined name is labeled now, and a
     page the agent names by its labeled address is read, prepared, and
     changed at its real address. (Muse engine audit, 2026-09-23,
     written before the fix.)
 13. A read on a learner-signal route (a page revision, C-331; the
     C-328 revert response behaves the same) carried course text with
     bare labels and no form markers, and a page write whose body says
     "students" took that route too. Saving that text back put a real
     student's name where the educator wrote "Student A7" and expanded
     a bare first name to the full name. Learner-path receipts now get
     the same reversible course-content projection the plain path
     gives, so every reference saves back as it was written. (Final
     sweep 2026-09-23, written before the fix.)
 14. A Canvas sign-in that died during a read's roster read (the
     educator asked to show a page) was quarantined as a paused change
     with op id None, and the helper page and `state_machine.py notify`
     told the educator a change was stopped and waited for their OK.
     Only a write that has an op id is parked as a paused change; a
     read records a session_death record, the notice says nothing was
     paused, and the agent is not asked to have the educator approve a
     read. (Final sweep 2026-09-23, written before the fix.)

The run writes a repeatable artifact of the flow to
.selftest-work/course-content-e2e-artifact.json (labels only).
"""

import json
import os
import sys
import urllib.parse

import pytest

TREE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
for _p in (TREE, os.path.join(TREE, "transport")):
    if _p not in sys.path:
        sys.path.insert(0, _p)

pytest.importorskip("cryptography")

from dispatch import executor as ex  # noqa: E402
from dispatch import admission as admission_mod  # noqa: E402
from dispatch.test_by_name_e2e import (  # noqa: E402,F401
    BASE, CONV, COURSE, OTHER_CONV, USER, _ctx, _edit_mode, _find,
    _journal_text, found_in, hermetic, world)
from dispatch.test_direct_lane_hardening import _pack  # noqa: E402
from learners.test_students_find import ROSTER  # noqa: E402

ARTIFACT = os.path.join(TREE, ".selftest-work",
                        "course-content-e2e-artifact.json")
SHOW = ("canvas_show_page_courses", "GET",
        "/api/v1/courses/{course_id}/pages/{url_or_id}")
UPDATE = ("canvas_update_create_page_courses", "PUT",
          "/api/v1/courses/{course_id}/pages/{url_or_id}")
PAGE_PARAMS = {"course_id": COURSE, "url_or_id": "week-1"}
DELETED = [{"id": 900, "course_id": 1, "type": "StudentEnrollment",
            "enrollment_state": "deleted", "user_id": 40001,
            "sis_user_id": "S-9001",
            "user": {"id": 40001, "name": "Priya Patel",
                     "sortable_name": "Patel, Priya",
                     "short_name": "Priya Patel", "login_id": "ppatel"}}]
BODY = ("<p>Great work this week, Jane Doe (jane.doe@school.edu, login "
        "jdoe). Mia Chen will lead Friday, and Priya Patel sends notes. "
        "Ask Robert or Ms. Smith. Student A7 is the rubric's example "
        "name.</p>")
# Everything no output may carry: every roster name part, email, login,
# SIS id, and Canvas user id.
SECRETS = ("Jane", "Doe", "jane.doe@", "jdoe", "Mia", "Chen", "Priya",
           "Patel", "ppatel", "S-9001", "40001", "Robert", "Smith", "98765",
           "70003", "@school.edu")


class Canvas:
    """Chromium-lane stand-in: browser-owned auth, one course with a
    roster, a deleted enrollment, and one page."""

    browser_owned_auth = True

    def __init__(self, roster_status=200, page_title="Week 1"):
        self.calls = []
        self.roster_status = roster_status
        self.page = {"url": "week-1", "page_id": 7, "title": page_title,
                     "body": BODY}
        self.readback_title = None

    def base_for(self, provider):
        return BASE

    def slot_secret(self, slot):
        raise AssertionError("the browser lane injects no credentials")

    def raw_request(self, method, url, headers, body, is_write=False,
                    max_bytes=None):
        data = json.loads(body) if body else None
        self.calls.append((method, url, data))
        parts = urllib.parse.urlsplit(url)
        path, query = parts.path, urllib.parse.parse_qs(parts.query)
        if method == "GET" and path == "/api/v1/courses":
            return self._ok([{"id": 1, "name": "Biology 101"}])
        if method == "GET" and path == "/api/v1/courses/1":
            return self._ok({"id": 1, "name": "Biology 101"})
        if method == "GET" and path == "/api/v1/courses/1/users":
            if self.roster_status != 200:
                raise ex.ProviderHttpError(self.roster_status, "fake",
                                           body=b'{"errors": []}')
            assert query.get("enrollment_type[]") == ["student"], query
            assert sorted(query.get("enrollment_state[]") or []) == [
                "active", "completed", "inactive", "invited",
                "rejected"], query
            return self._ok(ROSTER)
        if method == "GET" and path == "/api/v1/courses/1/enrollments":
            assert query.get("state[]") == ["deleted"], query
            assert query.get("type[]") == ["StudentEnrollment"], query
            return self._ok(DELETED)
        if path in ("/api/v1/courses/1/pages/week-1",
                    "/api/v1/courses/1/pages/page_id:7"):
            if method == "PUT":
                page = dict(self.page)
                page.update(data["wiki_page"])
                self.page = page
                if self.readback_title is not None:
                    self.page = dict(page, title=self.readback_title)
                return self._ok(self.page)
            return self._ok(self.page)
        raise ex.ProviderHttpError(404, "fake", body=b'{"errors": []}')

    @staticmethod
    def _ok(payload, status=200):
        return (status, {"Content-Type": "application/json"},
                json.dumps(payload).encode("utf-8"), 1)

    def paths(self):
        return [(m, urllib.parse.urlsplit(u).path) for m, u, _ in self.calls]


def _show(session):
    name, method, path = SHOW
    return ex.dispatch_catalog_op(name, method, path, "read",
                                  dict(PAGE_PARAMS), pack=_pack(),
                                  session=session)


def _update(session, wiki_page, conversation=CONV):
    name, method, path = UPDATE
    return ex.dispatch_catalog_op(
        name, method, path, "write", dict(PAGE_PARAMS), pack=_pack(),
        session=session, mode_ctx=_ctx(conversation),
        extra={"body": {"wiki_page": wiki_page}})


def _leaks(value):
    text = value if isinstance(value, str) else json.dumps(value)
    return found_in(text, SECRETS)


# -- 1 and 2 ------------------------------------------------------------------

def test_a_page_read_shows_labels_for_every_student_on_the_roster():
    session = Canvas()
    out = _show(session)
    body = out["receipt"]["body"] if "body" in out["receipt"] else \
        json.dumps(out["receipt"])
    assert _leaks(out) == [], json.dumps(out)[:2000]
    assert "Student A" in body
    assert "(email)" in body and "(login)" in body
    assert "Student A7 (as written)" in body
    assert _leaks(_journal_text()) == [], _journal_text()[-2000:]
    order = session.paths()
    page_read = order.index(("GET", "/api/v1/courses/1/pages/week-1"))
    assert order.index(("GET", "/api/v1/courses/1/users")) < page_read
    assert order.index(("GET", "/api/v1/courses/1/enrollments")) < page_read


def test_only_the_students_named_are_labeled_in_the_vault():
    from privacy import executor_wire as wire
    from privacy import core
    _show(Canvas())
    vault = core.LearnerVault(wire._source_vault_path())
    try:
        known = {i["id"] for i in vault.identities_for_scope(
            wire.learner_scope(BASE, COURSE))}
    finally:
        vault.close()
    # Jane, Mia, Robert, and Priya (deleted enrollment) are named on the
    # page; the two Casey Riveras are not, so they have no label.
    assert known == {"98765", "70003", "55123", "40001"}, known


# -- 3 ------------------------------------------------------------------------

def test_when_the_roster_cannot_be_read_a_page_read_is_not_withheld():
    # Wave P: a teaching-content read never withholds the whole result
    # because the roster failed. It returns the page through the Stage 1
    # deterministic scrub, says the names may not be masked, and still
    # reports the roster failure. The old behavior refused the course.
    session = Canvas(roster_status=500)
    out = _show(session)
    assert ("GET", "/api/v1/courses/1/pages/week-1") in session.paths()
    assert out["privacy_status"] == "names may not be masked"
    body = out["receipt"]["body"]
    # Stage 1 email removal ran even without a roster.
    assert "jane.doe@school.edu" not in body
    assert "[address removed]" in body
    # The names cannot be labeled without the roster; they are shown,
    # which is exactly what the status says.
    assert "Jane Doe" in body


def test_a_learner_record_read_is_still_withheld_when_the_roster_fails():
    # Wave P keeps learner-record reads fail-closed: a submissions read
    # on a failing roster raises instead of returning student data.
    session = Canvas(roster_status=500)
    entry = {"name": "list_submissions", "effects": "read",
             "provider": "canvas",
             "request": {"method": "GET",
                         "url": BASE + "/api/v1/courses/1/submissions"}}
    with pytest.raises(ex.CourseRosterUnavailable) as info:
        ex._read_course_roster_first(entry, {}, session, BASE, False)
    assert "nothing in the course was read or changed" in str(info.value)


def test_teaching_content_and_learner_routes_are_classified():
    def route(tool, path):
        return {"name": tool, "effects": "read", "provider": "canvas",
                "request": {"method": "GET", "url": BASE + path}}
    for tool, path in (
            ("canvas_list_pages_courses", "/api/v1/courses/1/pages"),
            ("canvas_show_page_courses",
             "/api/v1/courses/1/pages/week-1"),
            ("canvas_show_front_page_courses",
             "/api/v1/courses/1/front_page"),
            ("canvas_list_modules", "/api/v1/courses/1/modules"),
            ("canvas_list_module_items",
             "/api/v1/courses/1/modules/2/items"),
            ("canvas_list_assignments_assignments",
             "/api/v1/courses/1/assignments"),
            ("canvas_get_single_assignment",
             "/api/v1/courses/1/assignments/3"),
            ("canvas_list_discussion_topics_courses",
             "/api/v1/courses/1/discussion_topics"),
            ("canvas_list_quizzes_in_course",
             "/api/v1/courses/1/quizzes"),
            ("canvas_list_files_courses", "/api/v1/courses/1/files"),
            ("canvas_get_single_course_courses", "/api/v1/courses/1")):
        assert ex._is_teaching_content_read(route(tool, path)) is True, path
    # A listed tool on the wrong route fails closed.
    assert ex._is_teaching_content_read(route(
        "canvas_list_pages_courses",
        "/api/v1/courses/1/pages/week-1/revisions")) is False
    # The file-text tool is dropped from the fallback by both products.
    assert ex._is_teaching_content_read(route(
        "canvas_read_course_file_text",
        "/api/v1/courses/1/files/2/text")) is False
    for tool, path in (
            ("canvas_list_submissions", "/api/v1/courses/1/submissions"),
            ("canvas_list_submissions",
             "/api/v1/courses/1/assignments/3/submissions"),
            ("canvas_list_enrollments_in_a_course",
             "/api/v1/courses/1/enrollments"),
            ("canvas_list_users_in_course_users",
             "/api/v1/courses/1/users"),
            ("canvas_list_users_in_course_users",
             "/api/v1/courses/1/students"),
            ("canvas_list_topic_entries_courses",
             "/api/v1/courses/1/discussion_topics/7/entries"),
            ("canvas_get_full_topic_courses",
             "/api/v1/courses/1/discussion_topics/7/view"),
            ("canvas_get_peer_reviews",
             "/api/v1/courses/1/assignments/3/peer_reviews"),
            ("canvas_list_page_revisions",
             "/api/v1/courses/1/pages/week-1/revisions")):
        assert ex._is_teaching_content_read(route(tool, path)) is False, path


@pytest.mark.parametrize("tool,url", [
    # Full threaded student replies, not the topic body.
    ("canvas_get_full_topic_courses",
     "/api/v1/courses/1/discussion_topics/7/view"),
    # Peer reviews carry student identities.
    ("canvas_get_peer_reviews",
     "/api/v1/courses/1/assignments/3/peer_reviews"),
    # Revision history carries edited_by.
    ("canvas_list_page_revisions",
     "/api/v1/courses/1/pages/week-1/revisions"),
    # A learner include[] adds a submission to an assignment read.
    ("canvas_list_assignments_assignments",
     "/api/v1/courses/1/assignments?include[]=submission"),
    ("canvas_list_assignments_assignments",
     "/api/v1/courses/1/assignments?include[]=overrides"),
    # A bare learner id parameter scopes the answer to one student.
    ("canvas_list_assignments_assignments",
     "/api/v1/courses/1/assignments?student_id=42"),
    ("canvas_list_modules", "/api/v1/courses/1/modules?user_id=42"),
])
def test_a_roster_failed_learner_route_fails_closed(tool, url):
    session = Canvas(roster_status=500)
    entry = {"name": tool, "effects": "read", "provider": "canvas",
             "request": {"method": "GET", "url": BASE + url}}
    with pytest.raises(ex.CourseRosterUnavailable):
        ex._read_course_roster_first(entry, {}, session, BASE, False)


def test_a_roster_failed_teaching_route_falls_back_through_stage_1():
    # A plain teaching page read (no learner query) still returns through
    # the Stage 1 scrub when the roster is missing.
    from privacy import executor_wire as wire
    session = Canvas(roster_status=500)
    entry = {"name": "canvas_show_page_courses", "effects": "read",
             "provider": "canvas",
             "request": {"method": "GET",
                         "url": BASE + "/api/v1/courses/1/pages/week-1"}}
    token = wire.begin_roster_fallbacks()
    try:
        ex._read_course_roster_first(entry, {}, session, BASE, False)
        origin = wire._exact_origin(BASE, ValueError)
        assert wire.roster_fallback_reason(origin, "1") == \
            "ProviderHttpError"
    finally:
        wire.end_roster_fallbacks(token)


# -- F3 / F8: never withhold, never return raw ------------------------------

def _raise_oserror(*_args, **_kwargs):
    raise OSError("projection failed")


def test_a_projection_error_degrades_to_the_plain_scrub(monkeypatch):
    from privacy import executor_wire as wire
    monkeypatch.setattr(wire, "_project_with_course_roster", _raise_oserror)
    session = Canvas()
    session.page["body"] = ("<p>Great work, Jane Doe. SSN 123-45-6789, "
                            "cell 954-555-0142.</p>")
    out = _show(session)
    assert out["scrub_degraded"] is True
    assert out["privacy_status"] == "names may not be masked"
    body = out["receipt"]["body"]
    assert "123-45-6789" not in body
    assert "954-555-0142" not in body
    # No roster was applied, so no label was invented.
    assert "Student A" not in body


def test_a_projection_error_masks_a_structured_name_and_ssn(monkeypatch):
    from privacy import executor_wire as wire
    monkeypatch.setattr(wire, "_project_with_course_roster", _raise_oserror)
    entry = {"name": "canvas_show_page_courses",
             "request": {"method": "GET",
                         "url": BASE + "/api/v1/courses/1/pages/week-1"}}
    receipt = {"author_name": "Jane Doe",
               "body": "Jane Doe SSN 123-45-6789"}
    out = wire._project_course_content(
        entry, {"receipt": receipt}, BASE, {}, RuntimeError, stage1=True)
    assert out["scrub_degraded"] is True
    assert out["receipt"]["author_name"] == "[removed]"
    assert "123-45-6789" not in json.dumps(out["receipt"])


def test_a_course_list_projection_error_degrades_not_refuses(monkeypatch):
    from privacy import executor_wire as wire
    monkeypatch.setattr(wire, "project_course_text", _raise_oserror)
    session = Canvas()
    out = ex.dispatch_catalog_op(
        "canvas_list_courses", "GET", "/api/v1/courses", "read", {},
        pack=_pack(), session=session)
    assert out["scrub_degraded"] is True
    assert out["privacy_status"] == "names may not be masked"
    assert "Biology 101" in json.dumps(out["receipt"])


def test_a_course_less_result_labels_with_two_synced_rosters():
    from privacy import executor_wire as wire
    token = wire.begin_course_rosters()
    try:
        wire.remember_course_roster(
            BASE, "1", [{"id": "901", "name": "Alpha One"}])
        wire.remember_course_roster(
            BASE, "2", [{"id": "902", "name": "Beta Two"}])
        entry = {"name": "canvas_list_calendar_events",
                 "request": {"method": "GET",
                             "url": BASE + "/api/v1/calendar_events"}}
        receipt = [{"id": 1,
                    "title": "Office hours with Alpha One and Beta Two"}]
        out = wire._project_course_content(
            entry, {"receipt": receipt}, BASE, {}, RuntimeError, stage1=True)
    finally:
        wire.end_course_rosters(token)
    text = json.dumps(out["receipt"])
    assert "Alpha One" not in text and "Beta Two" not in text
    assert "Student A" in text
    assert out["roster_scope"] == "multiple"


def test_without_vault_and_no_roster_a_result_takes_the_plain_scrub(
        monkeypatch):
    from privacy import core
    from privacy import executor_wire as wire
    monkeypatch.setattr(core, "AESGCM", None)
    monkeypatch.setattr(wire, "_fresh_roster", lambda *a, **k: [])
    entry = {"name": "canvas_show_page_courses",
             "request": {"method": "GET",
                         "url": BASE + "/api/v1/courses/1/pages/week-1"}}
    receipt = {"body": "<p>Jane Doe SSN 123-45-6789</p>"}
    out = wire._project_course_content(
        entry, {"receipt": receipt}, BASE, {}, RuntimeError, stage1=True)
    assert "123-45-6789" not in json.dumps(out["receipt"])
    assert out["scrub_degraded"] is True


def test_an_applied_write_without_vault_or_roster_takes_the_plain_scrub(
        monkeypatch):
    # The write already reached Canvas: refusing now would report it as
    # failed. Its receipt is plain-scrubbed and marked, never raw.
    from privacy import core
    from privacy import executor_wire as wire
    monkeypatch.setattr(core, "AESGCM", None)
    monkeypatch.setattr(wire, "_fresh_roster", lambda *a, **k: [])
    entry = {"name": "canvas_create_assignment_assignments",
             "effects": "write", "provider": "canvas",
             "request": {"method": "POST",
                         "url": BASE + "/api/v1/courses/1/assignments"}}
    receipt = {"name": "Lab 1", "description": "SSN 123-45-6789",
               "user_name": "Jane Doe"}
    out = wire._project_course_content(
        entry, {"receipt": receipt}, BASE, {}, ex.ExecutorError, stage1=True)
    assert "123-45-6789" not in json.dumps(out["receipt"])
    assert "Jane Doe" not in json.dumps(out["receipt"])
    assert out["scrub_degraded"] is True
    assert out["privacy_status"] == "names may not be masked"


def test_a_degraded_write_that_touches_learner_data_still_refuses(
        monkeypatch):
    from privacy import executor_wire as wire
    entry = {"name": "canvas_update_submission", "effects": "write",
             "provider": "canvas",
             "request": {"method": "PUT",
                         "url": BASE + "/api/v1/courses/1/assignments/2"
                                       "/submissions/42?include[]=user"}}
    assert admission_mod.touches_learner_data(entry)
    with pytest.raises(ex.ExecutorError):
        wire._degraded_receipt({"receipt": {"body": "Jane Doe"}},
                               {"body": "Jane Doe"}, ex.ExecutorError, entry)


def test_shown_course_text_plain_scrubs_without_vault_for_write_or_undo_entry(
        monkeypatch):
    from privacy import core
    from privacy import executor_wire as wire
    monkeypatch.setattr(core, "AESGCM", None)
    monkeypatch.setattr(wire, "_fresh_roster", lambda *a, **k: [])
    shown = ex._shown_course_text(
        {"name": "w4-gw#undo", "effects": "write", "provider": "canvas"},
        "112", BASE, {"name": "Course SSN 123-45-6789", "term": "Fall 2026"})
    assert "123-45-6789" not in shown["name"]
    assert "[SSN removed]" in shown["name"]
    assert shown["term"] == "Fall 2026"


def test_a_failing_plain_scrub_refuses_explicitly(monkeypatch):
    from privacy import executor_wire as wire
    monkeypatch.setattr(wire, "_project_with_course_roster", _raise_oserror)
    monkeypatch.setattr(wire, "plain_scrub_teaching_receipt",
                        _raise_oserror)
    with pytest.raises(ex.ExecutorError) as info:
        _show(Canvas())
    assert "refusing" in str(info.value)


@pytest.mark.parametrize("tool,path", [
    ("canvas_list_assignments_assignments",
     "/api/v1/courses/1/assignments?include[]=submission"),
    ("canvas_list_modules", "/api/v1/courses/1/modules?student_id=42"),
    ("canvas_list_modules", "/api/v1/courses/1/modules?user_id=42"),
])
def test_a_no_roster_degrade_refuses_a_learner_query(monkeypatch, tool, path):
    # The degrade choke point re-checks the teaching allowlist: a learner
    # include[] or student/user id on a teaching route stays fail-closed.
    from privacy import core
    from privacy import executor_wire as wire
    monkeypatch.setattr(core, "AESGCM", None)
    monkeypatch.setattr(wire, "_fresh_roster", lambda *a, **k: [])
    entry = {"name": tool, "effects": "read", "provider": "canvas",
             "request": {"method": "GET", "url": BASE + path}}
    with pytest.raises(ex.ExecutorError):
        wire._project_course_content(
            entry, {"receipt": {"body": "Jane Doe 123-45-6789"}},
            BASE, {}, ex.ExecutorError, stage1=True)


@pytest.mark.parametrize("tool,path", [
    ("canvas_list_assignments_assignments",
     "/api/v1/courses/1/assignments?include[]=submission"),
    ("canvas_list_modules", "/api/v1/courses/1/modules?user_id=42"),
])
def test_an_exception_degrade_refuses_a_learner_query(monkeypatch, tool,
                                                      path):
    from privacy import executor_wire as wire
    monkeypatch.setattr(wire, "_project_with_course_roster", _raise_oserror)
    entry = {"name": tool, "effects": "read", "provider": "canvas",
             "request": {"method": "GET", "url": BASE + path}}
    with pytest.raises(ex.ExecutorError):
        wire._project_course_content(
            entry, {"receipt": {"body": "Jane Doe"}}, BASE, {},
            ex.ExecutorError, stage1=True)


def test_the_educator_profile_read_is_not_course_content(monkeypatch):
    # GET /users/self names no course and no student: it is not refused
    # for having no roster, and it is not marked degraded.
    from privacy import core
    from privacy import executor_wire as wire
    monkeypatch.setattr(core, "AESGCM", None)
    for url in (BASE + "/api/v1/users/self", "{canvas_base}/api/v1/users/self"):
        entry = {"name": "canvas_show_self", "effects": "read",
                 "provider": "canvas",
                 "request": {"method": "GET", "url": url}}
        result = {"receipt": {"id": 12345, "name": "T User"}}
        out = wire._project_course_content(
            entry, result, BASE, {}, ex.ExecutorError, stage1=True)
        assert out["receipt"] == {"id": 12345, "name": "T User"}
        assert "scrub_degraded" not in out


@pytest.mark.parametrize("url", [
    BASE + "/api/v1/users/self/todo",
    BASE + "/api/v1/users/self/activity_stream",
    BASE + "/x/api/v1/users/self",
    BASE + "/api/v1/courses/1/users/self",
])
def test_an_educator_scope_subpath_keeps_the_no_roster_refusal(monkeypatch,
                                                               url):
    # Only the exact profile record is exempt: a /users/self subpath can
    # carry student names, so with no roster it still fails closed.
    from privacy import core
    from privacy import executor_wire as wire
    monkeypatch.setattr(core, "AESGCM", None)
    monkeypatch.setattr(wire, "_fresh_roster", lambda *a, **k: [])
    entry = {"name": "canvas_list_todo", "effects": "read",
             "provider": "canvas", "request": {"method": "GET", "url": url}}
    with pytest.raises(ex.ExecutorError):
        wire._project_course_content(
            entry, {"receipt": [{"title": "Grade Jane Doe"}]}, BASE, {},
            ex.ExecutorError, stage1=True)


def test_without_vault_a_course_with_no_students_is_not_degraded(
        monkeypatch):
    # A roster read whole with no students has no name to hide. A roster
    # never read still degrades (the tests above).
    from privacy import core
    from privacy import executor_wire as wire
    monkeypatch.setattr(core, "AESGCM", None)
    entry = {"name": "canvas_show_course", "effects": "read",
             "provider": "canvas",
             "request": {"method": "GET", "url": BASE + "/api/v1/courses/1"}}
    result = {"receipt": {"id": 1, "name": "Biology 101"}}
    token = wire.begin_course_rosters()
    try:
        wire.remember_course_roster(BASE, "1", [])
        out = wire._project_course_content(
            entry, result, BASE, {}, ex.ExecutorError, stage1=True)
    finally:
        wire.end_course_rosters(token)
    assert out is result
    token = wire.begin_course_rosters()
    try:
        with pytest.raises(ex.ExecutorError):
            wire._project_course_content(
                entry, result, BASE, {}, ex.ExecutorError, stage1=True)
    finally:
        wire.end_course_rosters(token)


def test_a_union_degrade_refuses_a_learner_query(monkeypatch):
    from privacy import executor_wire as wire
    monkeypatch.setattr(wire, "_project_with_synced_rosters",
                        _raise_oserror)
    token = wire.begin_course_rosters()
    try:
        wire.remember_course_roster(
            BASE, "1", [{"id": "901", "name": "Alpha One"}])
        wire.remember_course_roster(
            BASE, "2", [{"id": "902", "name": "Beta Two"}])
        entry = {"name": "canvas_list_calendar_events",
                 "effects": "read", "provider": "canvas",
                 "request": {"method": "GET",
                             "url": BASE + "/api/v1/calendar_events"
                                   "?user_id=42"}}
        with pytest.raises(ex.ExecutorError):
            wire._project_course_content(
                entry, {"receipt": {"body": "x"}}, BASE, {},
                ex.ExecutorError, stage1=True)
    finally:
        wire.end_course_rosters(token)


# Round-2 finding muse-ux-r2-wrong-course-never-not-found (written before
# the fix): every roster failure, a 404 for a course number that does
# not exist included, became course-roster-unavailable ("I will try once
# more"), so the agent retried a course number that cannot work. Canvas's
# own answer for the course now reaches the educator: 404 is not found
# (the course number is wrong), 401 and 403 are not permitted.
@pytest.mark.parametrize("status,mode", [
    (404, "canvas-not-found"), (403, "canvas-not-permitted"),
    (401, "canvas-not-permitted")])
def test_canvas_refusing_the_course_itself_is_said_plainly(status, mode):
    session = Canvas(roster_status=status)
    with pytest.raises(ex.ProviderHttpError) as info:
        _show(session)
    assert ("GET", "/api/v1/courses/1/pages/week-1") not in session.paths()
    assert "student list of course 1" in str(info.value)
    from failures.translator import translate
    tr = translate("reading the page Week 1", info.value)
    assert tr.mode_id == mode, tr.mode_id
    assert "try once more" not in tr.agent_message
    if status == 404:
        assert "course number" in tr.agent_message


# -- 4 ------------------------------------------------------------------------

def test_without_the_vault_names_are_hidden_and_never_saved_back(
        monkeypatch):
    from privacy import core
    monkeypatch.setattr(core, "AESGCM", None)
    _edit_mode()
    session = Canvas()
    shown = _show(session)["receipt"]["body"]
    assert _leaks(shown) == [], shown
    assert "[hidden: student name]" in shown
    assert ("GET", "/api/v1/courses/1/users") in session.paths()
    with pytest.raises(ex.LearnerLabelUnresolved) as info:
        _update(session, {"body": shown.replace("Friday", "Monday")})
    assert not [c for c in session.calls if c[0] == "PUT"]
    assert "Nothing was sent" in str(info.value)
    _update(session, {"title": "Week 2"})
    puts = [b for m, _u, b in session.calls if m == "PUT"]
    assert puts == [{"wiki_page": {"title": "Week 2"}}]
    listed = ex.dispatch_catalog_op(
        "canvas_list_courses", "GET", "/api/v1/courses", "read", {},
        pack=_pack(), session=session)
    assert "Biology 101" in json.dumps(listed)


# -- 5 ------------------------------------------------------------------------

def test_an_edited_page_goes_back_with_the_real_text():
    _edit_mode()
    session = Canvas()
    shown = _show(session)["receipt"]["body"]
    edited = shown.replace("Friday", "Monday")
    out = _update(session, {"body": edited})
    puts = [b for m, _u, b in session.calls if m == "PUT"]
    assert puts[0]["wiki_page"]["body"] == BODY.replace("Friday", "Monday")
    assert _leaks(out) == [], json.dumps(out)[:2000]
    assert _leaks(_journal_text()) == [], _journal_text()[-2000:]
    _artifact({"read": shown, "edited": edited,
               "result": out.get("receipt")})


def test_a_page_shown_with_a_typed_name_goes_back_exact():
    # The educator named Jane in this conversation, so the page shows
    # her as "Jane Doe (Student An)"; saving it back must not double her
    # name or lose a form.
    _edit_mode()
    label = _find("Jane Doe")["student"]
    session = Canvas()
    name, method, path = SHOW
    shown = ex.dispatch_catalog_op(
        name, method, path, "read", dict(PAGE_PARAMS), pack=_pack(),
        session=session, mode_ctx=_ctx())["receipt"]["body"]
    assert "Jane Doe (%s)" % label in shown
    _update(session, {"body": shown.replace("Friday", "Monday")})
    puts = [b for m, _u, b in session.calls if m == "PUT"]
    assert puts[0]["wiki_page"]["body"] == BODY.replace("Friday", "Monday")


def test_a_label_the_model_writes_reaches_canvas_as_the_name():
    _edit_mode()
    session = Canvas()
    label = _find("Jane Doe")["student"]
    _update(session, {"body": "<p>Congratulations, %s!</p>" % label})
    puts = [b for m, _u, b in session.calls if m == "PUT"]
    assert puts[0]["wiki_page"]["body"] == "<p>Congratulations, Jane Doe!</p>"


def test_a_label_the_course_never_issued_is_refused_before_sending():
    _edit_mode()
    session = Canvas()
    _show(session)
    with pytest.raises(ex.LearnerLabelUnresolved) as info:
        _update(session, {"body": "<p>Thanks, Student A99!</p>"})
    assert not [c for c in session.calls if c[0] == "PUT"]
    assert "Student A99" in str(info.value)
    assert "Nothing was sent" in str(info.value)


# -- 6 ------------------------------------------------------------------------

def test_plan_mode_stores_labels_and_approve_sends_the_name():
    shown = _find("Jane Doe")["shown_as"]
    session = Canvas()
    name, method, path = UPDATE
    prepared = ex.prepare_plan_write(
        name, method, path, dict(PAGE_PARAMS),
        {"wiki_page": {"body": "<p>Well done, %s!</p>" % shown}},
        session, _pack(), conversation_id=CONV, require_page_plan=False)
    with open(ex.pending_write_path(prepared["op_id"]),
              encoding="utf-8") as fh:
        pending = fh.read()
    assert found_in(pending, ("Jane", "Doe")) == [], pending
    assert shown in prepared["approval_display"]
    ex.approve_plan_write(prepared["op_id"], "yes", session, _pack(),
                          mode_ctx={"user_id": USER,
                                    "conversation_id": CONV})
    puts = [b for m, _u, b in session.calls if m == "PUT"]
    assert puts[0]["wiki_page"]["body"] == "<p>Well done, Jane Doe!</p>"


# -- 7 ------------------------------------------------------------------------

def test_a_page_readback_mismatch_reaches_the_agent_with_labels():
    _edit_mode()
    session = Canvas()
    session.readback_title = "Week 1 by Jane Doe (jane.doe@school.edu)"
    from failures.funnel import agent_error_payload
    with pytest.raises(ex.WriteFieldMismatch) as info:
        _update(session, {"title": "Week 1"})
    payload = agent_error_payload("renaming the page Week 1", info.value)
    assert _leaks(payload) == [], json.dumps(payload)
    assert _leaks(_journal_text()) == [], _journal_text()[-2000:]


# -- 8 ------------------------------------------------------------------------

class ChromiumSessionDead(ex.ExecutorError):
    """Stands for the lane's attach-time session death (matched by name,
    as dispatch/executor.py _is_session_dead does)."""


class DeadAtAttach(Canvas):
    """A session that dies at attach/probe time: even base_for fails,
    so the death surfaces inside the dispatch's own try (post-claim)."""

    def base_for(self, provider):
        raise ChromiumSessionDead("Canvas session died")


def test_a_sign_in_that_died_at_the_roster_read_arms_the_resign_in_flow(
        monkeypatch):
    armed = []
    monkeypatch.setattr(ex, "_on_session_death",
                        lambda op_id, name, evidence, write_sent=False,
                        is_write=True: armed.append((name, write_sent)))

    class Dead(Canvas):
        def raw_request(self, method, url, headers, body, is_write=False,
                        max_bytes=None):
            self.calls.append((method, url, None))
            raise ChromiumSessionDead("Canvas session died")
    session = Dead()
    with pytest.raises(ChromiumSessionDead):
        _show(session)
    assert armed == [("canvas_show_page_courses", False)]
    assert ("GET", "/api/v1/courses/1/pages/week-1") not in session.paths()


def test_a_halted_write_reaches_canvas_not_at_all(monkeypatch):
    from reauth import state_machine as rsm
    monkeypatch.setattr(rsm, "check_write_allowed",
                        lambda: (False, "write halt active: sign in again"))
    _edit_mode()
    session = Canvas()
    with pytest.raises(ex.WriteHaltActive):
        _update(session, {"title": "Week 2"})
    assert session.calls == []


# -- 9 ------------------------------------------------------------------------

def test_a_dry_run_of_an_edited_page_shows_labels_never_the_names():
    _edit_mode()
    session = Canvas()
    shown = _show(session)["receipt"]["body"]
    edited = shown.replace("Friday", "Monday")
    before = _journal_text()
    name, method, path = UPDATE
    out = ex.dispatch_catalog_op(
        name, method, path, "write", dict(PAGE_PARAMS), pack=_pack(),
        session=session, mode_ctx=_ctx(), dry_run=True,
        extra={"body": {"wiki_page": {"body": edited}}})
    assert out["dry_run"] is True
    assert _leaks(out) == [], json.dumps(out)[:2000]
    assert out["requests"][0]["body"] == {"wiki_page": {"body": edited}}
    assert "real text" in out["note"]
    assert not [c for c in session.calls if c[0] == "PUT"]
    assert _journal_text() == before
    # The same edit, sent, still reaches Canvas with the real text.
    _update(session, {"body": edited})
    puts = [b for m, _u, b in session.calls if m == "PUT"]
    assert puts[0]["wiki_page"]["body"] == BODY.replace("Friday", "Monday")


def test_a_dry_run_of_a_label_the_model_wrote_shows_the_label():
    # Another conversation: no typed name is echoed next to the label.
    _edit_mode()
    session = Canvas()
    label = _find("Jane Doe")["student"]
    name, method, path = UPDATE
    out = ex.dispatch_catalog_op(
        name, method, path, "write", dict(PAGE_PARAMS), pack=_pack(),
        session=session, mode_ctx=_ctx(OTHER_CONV), dry_run=True,
        extra={"body": {"wiki_page": {
            "body": "<p>Congratulations, %s!</p>" % label}}})
    text = json.dumps(out)
    assert _leaks(text) == [], text[:2000]
    assert label in text


# -- 10 -----------------------------------------------------------------------

SIS = "sis_course_id:BIO101"


class SisCanvas(Canvas):
    """Canvas answers a course's SIS form as the course itself."""

    def raw_request(self, method, url, headers, body, is_write=False,
                    max_bytes=None):
        return super().raw_request(
            method, url.replace("/courses/" + SIS, "/courses/1"), headers,
            body, is_write, max_bytes)


@pytest.mark.parametrize("op, params", [
    (SHOW, {"course_id": SIS, "url_or_id": "week-1"}),
    (("canvas_get_single_course_courses", "GET", "/api/v1/courses/{id}"),
     {"id": SIS}),
    # A leading zero reaches course 1 in Canvas but scopes labels apart
    # from "1", as students find does not accept it.
    (SHOW, {"course_id": "01", "url_or_id": "week-1"}),
])
def test_a_course_given_by_its_sis_code_is_refused_before_any_call(op,
                                                                   params):
    from failures.translator import translate
    session = SisCanvas()
    name, method, path = op
    with pytest.raises(ex.InvalidCourseId) as info:
        ex.dispatch_catalog_op(name, method, path, "read", dict(params),
                               pack=_pack(), session=session)
    assert session.calls == []
    assert _leaks(_journal_text()) == [], _journal_text()[-2000:]
    assert "Nothing was sent" in str(info.value)
    tr = translate("reading a page", info.value)
    assert tr.mode_id == "query-course-id-invalid", tr.mode_id


def test_a_change_to_a_course_given_by_its_sis_code_is_refused():
    _edit_mode()
    session = SisCanvas()
    name, method, path = UPDATE
    with pytest.raises(ex.ExecutorError):
        ex.dispatch_catalog_op(
            name, method, path, "write",
            {"course_id": SIS, "url_or_id": "week-1"}, pack=_pack(),
            session=session, mode_ctx=_ctx(),
            extra={"body": {"wiki_page": {"title": "Week 2"}}})
    assert session.calls == []
    assert ex.journal_pending_ops() == []


def test_content_from_a_course_the_projection_cannot_identify_is_refused():
    from privacy import executor_wire as wire
    entry = {"name": "canvas_show_page_courses", "provider": "canvas",
             "request": {"method": "GET", "url": BASE
                         + "/api/v1/courses/%s/pages/week-1" % SIS}}
    with pytest.raises(ex.ExecutorError):
        wire._project_course_content(
            entry, {"receipt": {"body": BODY}}, BASE, {},
            error_cls=ex.ExecutorError)


# -- 11 -----------------------------------------------------------------------

def test_an_object_title_that_names_a_student_is_shown_with_a_label():
    session = Canvas(page_title="Make-up plan for Jane Doe")
    name, method, path = UPDATE
    prepared = ex.prepare_plan_write(
        name, method, path, dict(PAGE_PARAMS),
        {"wiki_page": {"published": True}}, session, _pack())
    text = prepared["approval_display"]
    assert _leaks(text) == [], text
    assert 'Change the page "Make-up plan for Student A' in text, text
    with open(ex.pending_write_path(prepared["op_id"]),
              encoding="utf-8") as fh:
        assert _leaks(fh.read()) == []
    order = session.paths()
    assert order.index(("GET", "/api/v1/courses/1/users")) \
        < order.index(("GET", "/api/v1/courses/1/pages/week-1"))


# -- 12 -----------------------------------------------------------------------

IEP_SLUG = "jane-doe-iep-accommodations"
IEP_PAGE = {"page_id": 11, "url": IEP_SLUG,
            "title": "Jane Doe IEP accommodations",
            "html_url": BASE + "/courses/1/pages/" + IEP_SLUG,
            "body": "<p>Accommodations for Jane Doe.</p>"}
FILES = [{"id": 5, "folder_id": 2, "display_name": "Jane_Doe_essay.pdf",
          "filename": "JaneDoe.pdf", "content-type": "application/pdf",
          "url": BASE + "/files/5/download?download_frd=1&verifier=abc",
          "size": 1200},
         {"id": 6, "folder_id": 2, "display_name": "doe_jane.docx",
          "filename": "doe_jane.docx", "size": 800,
          "url": BASE + "/files/6/download?download_frd=1&verifier=def"}]
JOINED_SECRETS = ("jane-doe", "Jane_Doe", "JaneDoe", "doe_jane")


class AddressCanvas(Canvas):
    """The course also has a page titled for Jane and two files named for
    her."""

    def __init__(self):
        super().__init__()
        self.iep = dict(IEP_PAGE)

    def raw_request(self, method, url, headers, body, is_write=False,
                    max_bytes=None):
        path = urllib.parse.urlsplit(url).path
        if path == "/api/v1/courses/1/pages" and method == "GET":
            self.calls.append((method, url, None))
            return self._ok([dict(self.page, page_id=7,
                                  html_url=BASE + "/courses/1/pages/week-1"),
                             {k: v for k, v in self.iep.items()
                              if k != "body"}])
        if path in ("/api/v1/courses/1/pages/" + IEP_SLUG,
                    "/api/v1/courses/1/pages/page_id:11"):
            data = json.loads(body) if body else None
            self.calls.append((method, url, data))
            if method == "PUT":
                self.iep.update(data["wiki_page"])
            return self._ok(self.iep)
        if path == "/api/v1/courses/1/files" and method == "GET":
            self.calls.append((method, url, None))
            return self._ok(FILES)
        return super().raw_request(method, url, headers, body, is_write,
                                   max_bytes)


def _joined_leaks(value):
    text = value if isinstance(value, str) else json.dumps(value)
    return _leaks(text) + [s for s in JOINED_SECRETS
                           if s.lower() in text.lower()]


def _list(session, name, path):
    return ex.dispatch_catalog_op(name, "GET", path, "read",
                                  {"course_id": COURSE}, pack=_pack(),
                                  session=session)


def test_a_page_address_made_from_a_name_is_labeled():
    session = AddressCanvas()
    out = _list(session, "canvas_list_pages_courses",
                "/api/v1/courses/{course_id}/pages")
    assert _joined_leaks(out) == [], json.dumps(out)[:2000]
    assert _joined_leaks(_journal_text()) == [], _journal_text()[-2000:]
    iep = [p for p in out["receipt"] if p["page_id"] == 11][0]
    assert "(joined name" in iep["url"], iep
    assert iep["html_url"].startswith(BASE + "/courses/1/pages/Student%20A")
    assert " " not in iep["html_url"]
    week = [p for p in out["receipt"] if p["page_id"] == 7][0]
    assert week["url"] == "week-1"


def test_a_page_named_by_its_labeled_address_is_read_and_changed():
    _edit_mode()
    session = AddressCanvas()
    listed = _list(session, "canvas_list_pages_courses",
                   "/api/v1/courses/{course_id}/pages")
    labeled = [p for p in listed["receipt"] if p["page_id"] == 11][0]["url"]
    name, method, path = SHOW
    shown = ex.dispatch_catalog_op(
        name, method, path, "read",
        {"course_id": COURSE, "url_or_id": labeled}, pack=_pack(),
        session=session)
    assert ("GET", "/api/v1/courses/1/pages/" + IEP_SLUG) in session.paths()
    assert _joined_leaks(shown) == [], json.dumps(shown)[:2000]
    assert shown["receipt"]["url"] == labeled
    name, method, path = UPDATE
    ex.dispatch_catalog_op(
        name, method, path, "write",
        {"course_id": COURSE, "url_or_id": labeled}, pack=_pack(),
        session=session, mode_ctx=_ctx(),
        extra={"body": {"wiki_page": {"title": "IEP accommodations"}}})
    puts = [(u, b) for m, u, b in session.calls if m == "PUT"]
    assert urllib.parse.urlsplit(puts[0][0]).path \
        == "/api/v1/courses/1/pages/" + IEP_SLUG
    assert _joined_leaks(_journal_text()) == [], _journal_text()[-2000:]


def test_plan_write_prepares_a_page_named_by_its_labeled_address():
    session = AddressCanvas()
    listed = _list(session, "canvas_list_pages_courses",
                   "/api/v1/courses/{course_id}/pages")
    labeled = [p for p in listed["receipt"] if p["page_id"] == 11][0]["url"]
    name, method, path = UPDATE
    prepared = ex.prepare_plan_write(
        name, method, path, {"course_id": COURSE, "url_or_id": labeled},
        {"wiki_page": {"title": "IEP accommodations"}}, session, _pack(),
        conversation_id=CONV)
    assert _joined_leaks(prepared) == [], json.dumps(prepared)[:2000]
    with open(ex.pending_write_path(prepared["op_id"]),
              encoding="utf-8") as fh:
        assert _joined_leaks(fh.read()) == []
    ex.approve_plan_write(prepared["op_id"], "yes", session, _pack(),
                          mode_ctx={"user_id": USER,
                                    "conversation_id": CONV})
    puts = [u for m, u, _b in session.calls if m == "PUT"]
    assert urllib.parse.urlsplit(puts[0]).path \
        == "/api/v1/courses/1/pages/page_id:11"


def test_file_names_made_from_a_name_are_labeled():
    session = AddressCanvas()
    out = _list(session, "canvas_list_files_courses",
                "/api/v1/courses/{course_id}/files")
    assert _joined_leaks(out) == [], json.dumps(out)[:2000]
    assert _joined_leaks(_journal_text()) == [], _journal_text()[-2000:]
    names = [f.get("display_name") for f in out["receipt"]]
    assert all("(joined name" in n for n in names), names


def _artifact(record):
    os.makedirs(os.path.dirname(ARTIFACT), exist_ok=True)
    text = json.dumps(record, indent=2, sort_keys=True)
    assert _leaks(text) == [], text
    with open(ARTIFACT, "w", encoding="utf-8") as fh:
        fh.write(text + "\n")


# -- 13 -----------------------------------------------------------------------

# The revision's text: the same names as the page, the literal label
# spelled by the educator, and a bare first name. The page PUT case
# writes it back with one word changed.
REVISION_BODY = ("<p>Great work this week, Jane Doe. Mia Chen will lead "
                 "Friday, Priya Patel sends notes, ask Robert. Student A7 "
                 "is the rubric's example name.</p>")


class RevisionCanvas(Canvas):
    """The course also has a page revision history: the latest revision
    holds the revision body, and reverting to it returns that body."""

    def raw_request(self, method, url, headers, body, is_write=False,
                    max_bytes=None):
        path = urllib.parse.urlsplit(url).path
        if method == "GET" and path == \
                "/api/v1/courses/1/pages/week-1/revisions/latest":
            self.calls.append((method, url, None))
            return self._ok({"revision_id": 3, "latest": True,
                             "title": "Week 1", "body": REVISION_BODY})
        if method == "POST" and path == \
                "/api/v1/courses/1/pages/week-1/revisions/3":
            self.calls.append((method, url, None))
            return self._ok({"revision_id": 2, "latest": False,
                             "title": "Week 1", "body": REVISION_BODY})
        return super().raw_request(method, url, headers, body, is_write,
                                   max_bytes)


def _revision_read(session):
    return ex.dispatch_catalog_op(
        "canvas_show_revision_courses_latest", "GET",
        "/api/v1/courses/{course_id}/pages/{url_or_id}/revisions/latest",
        "read", dict(PAGE_PARAMS), pack=_pack(), session=session)


def _revert(session):
    return ex.dispatch_catalog_op(
        "canvas_revert_to_revision_courses", "POST",
        "/api/v1/courses/{course_id}/pages/{url_or_id}/revisions/"
        "{revision_id}", "write",
        {"course_id": COURSE, "url_or_id": "week-1", "revision_id": 3},
        pack=_pack(), session=session, mode_ctx=_ctx())


def test_a_revision_read_is_saved_back_as_it_was_written():
    _edit_mode()
    session = RevisionCanvas()
    rev = _revision_read(session)
    body = rev["receipt"]["body"]
    assert _leaks(rev) == [], json.dumps(rev)[:2000]
    assert _leaks(_journal_text()) == [], _journal_text()[-2000:]
    assert "Student A7 (as written)" in body, body
    assert "(first name)" in body, body
    _update(session, {"body": body.replace("Friday", "Monday")})
    puts = [b for m, _u, b in session.calls if m == "PUT"]
    assert puts[0]["wiki_page"]["body"] \
        == REVISION_BODY.replace("Friday", "Monday"), puts


def test_a_revert_receipt_is_saved_back_as_it_was_written():
    _edit_mode()
    session = RevisionCanvas()
    out = _revert(session)
    body = out["receipt"]["body"]
    assert _leaks(out) == [], json.dumps(out)[:2000]
    assert "Student A7 (as written)" in body, body
    assert "(first name)" in body, body
    _update(session, {"body": body.replace("Friday", "Monday")})
    puts = [b for m, _u, b in session.calls if m == "PUT"]
    assert puts[0]["wiki_page"]["body"] \
        == REVISION_BODY.replace("Friday", "Monday"), puts


def test_a_page_put_whose_body_says_students_shows_marked_text():
    _edit_mode()
    session = RevisionCanvas()
    shown = _show(session)["receipt"]["body"]
    out = _update(session, {"body": shown.replace("Friday",
                                                  "Monday, students")})
    assert _leaks(out) == [], json.dumps(out)[:2000]
    assert "Student A7 (as written)" in out["receipt"]["body"], \
        out["receipt"]["body"]
    assert "(first name)" in out["receipt"]["body"], \
        out["receipt"]["body"]


# -- 14 -----------------------------------------------------------------------

def test_a_read_that_dies_at_the_roster_read_is_not_a_paused_change():
    # The real _on_session_death runs (no stub): a read quarantined as a
    # paused change made the helper page and `state_machine.py notify`
    # say a change was stopped and waited for the educator's OK, and
    # SKILL.md step 5 would have the agent ask them to approve a read.
    from reauth import state_machine as rsm

    class Dead(Canvas):
        def raw_request(self, method, url, headers, body, is_write=False,
                        max_bytes=None):
            self.calls.append((method, url, None))
            raise ChromiumSessionDead("Canvas session died")

    before = len(rsm.paused_ops())
    with pytest.raises(ChromiumSessionDead):
        _show(Dead())
    assert len(rsm.paused_ops()) == before
    with open(rsm.NOTIFY_PATH, encoding="utf-8") as fh:
        notice = fh.read()
    assert "No change was in progress, so nothing was paused." in notice, \
        notice
    assert "waits for your OK" not in notice
    rsm.lift_halt()


def test_a_read_that_dies_at_attach_or_probe_time_is_not_a_paused_change():
    # Security-review finding 2 on lane/muse-s3-1 (2026-09-24, written
    # before the fix): the attach/probe-time death branch called
    # _on_session_death without is_write, so a READ that died there was
    # still parked as a paused change the educator is asked to approve.
    from reauth import state_machine as rsm

    before = len(rsm.paused_ops())
    with pytest.raises(ChromiumSessionDead):
        _show(DeadAtAttach())
    assert len(rsm.paused_ops()) == before
    with open(rsm.NOTIFY_PATH, encoding="utf-8") as fh:
        notice = fh.read()
    assert "No change was in progress, so nothing was paused." in notice, \
        notice
    assert "waits for your OK" not in notice
    rsm.lift_halt()


def test_a_write_that_dies_at_attach_or_probe_time_is_still_parked():
    # The write keeps the parking the lane relies on for recovery. The
    # death is at attach/probe time, after the roster read and the
    # target read, on the write's own provider call.
    from reauth import state_machine as rsm

    class DeadWrite(Canvas):
        def raw_request(self, method, url, headers, body, is_write=False,
                        max_bytes=None):
            self.calls.append((method, url, None))
            if is_write:
                raise ChromiumSessionDead("Canvas session died")
            return super().raw_request(method, url, headers, body,
                                       is_write, max_bytes)

    _edit_mode()
    session = DeadWrite()
    with pytest.raises(ChromiumSessionDead):
        _update(session, {"body": "<p>Signed, your users.</p>"})
    paused = rsm.paused_ops()
    assert any(p.get("op_id") for p in paused), paused
    rsm.lift_halt()

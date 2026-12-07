#!/usr/bin/env python3
"""A whole-body write is refused when the page moved since the read.

A6 F5: plan-write freezes sha256(body + updated_at) at preparation and
re-reads it just before the send. A co-teacher edit in between raises
StaleBeforeState and nothing is written. A rotating signed file URL token
is not an edit: the Wave R stable projection empties volatile parameter
values before hashing.
"""

import json
import os

import pytest

from dispatch import executor as ex
from dispatch.test_direct_lane_hardening import _pack, hermetic  # noqa: F401
from dispatch.test_chromium_presend_refusals import (  # noqa: F401
    _session, reauth_home)
from dispatch.test_resolved_request_guards import CanvasTab, PAGE_PATH


@pytest.fixture
def page(tmp_path, monkeypatch):
    monkeypatch.setattr(ex._chromium_session_mod(),
                        "verify_helper_tenant_binding", lambda _base: None)
    tab = CanvasTab()
    tab.page["body"] = "<p>Week one. Read the syllabus.</p>"
    tab.page["updated_at"] = "2026-12-01T10:00:00Z"
    return tab, _session(tab)


def _prepare(session, body=None):
    return ex.prepare_plan_write(
        "canvas_update_create_page_courses", "PUT", PAGE_PATH,
        {"course_id": "101", "url_or_id": "welcome"},
        body if body is not None else {"wiki_page": {"title": "New"}},
        session, _pack())


def test_page_body_changed_after_read_is_stale(page):
    tab, session = page
    prepared = _prepare(session)
    with open(ex.pending_write_path(prepared["op_id"]), encoding="utf-8") as f:
        pending = json.load(f)
    assert pending["plan"]["before_state_digest"].startswith("sha256:")
    tab.page["body"] = "<p>Week one. A co-teacher changed this.</p>"
    tab.page["updated_at"] = "2026-12-02T11:00:00Z"
    with pytest.raises(ex.StaleBeforeState) as info:
        ex.approve_plan_write(prepared["op_id"], "Yes", session, _pack())
    assert "changed after Morrow read it" in str(info.value)
    assert tab.writes() == []
    assert not ex.journal_pending_ops()


def test_page_title_changed_after_read_is_refused_by_identity(page):
    tab, session = page
    prepared = _prepare(session)
    tab.page["title"] = "Welcome (renamed)"
    with pytest.raises(ex.TargetIdentityMismatch):
        ex.approve_plan_write(prepared["op_id"], "Yes", session, _pack())
    assert tab.writes() == []


def test_page_unchanged_is_sent_and_read_back(page):
    tab, session = page
    prepared = _prepare(session)
    out = ex.approve_plan_write(prepared["op_id"], "Yes", session, _pack())
    assert out["outcome"] == "verified"
    assert [c[0] for c in tab.writes()] == ["PUT"]


def test_rotated_signed_url_token_is_not_a_stale_page(page):
    tab, session = page
    tab.page["body"] = (
        '<p>See the <a href="https://school.instructure.com/files/9/'
        'download?verifier=AAA&amp;expires=1">handout</a>.</p>')
    prepared = _prepare(session)
    # Canvas re-signs the stored URL on every read; only the token value
    # rotates. The visible page did not change.
    tab.page["body"] = (
        '<p>See the <a href="https://school.instructure.com/files/9/'
        'download?verifier=BBB&amp;expires=2">handout</a>.</p>')
    out = ex.approve_plan_write(prepared["op_id"], "Yes", session, _pack())
    assert out["outcome"] == "verified"


def test_volatile_projection_keeps_path_and_visible_text():
    from dispatch import page_plan
    a = 'https://x/files/9/download?verifier=AAA&expires=1'
    b = 'https://x/files/9/download?verifier=BBB&expires=2'
    assert page_plan.stable_text(a) == page_plan.stable_text(b)
    assert page_plan.stable_text(a) == \
        "https://x/files/9/download?verifier=&expires="
    assert page_plan.stable_text(
        'https://x/files/10/download?token=AAA') != \
        page_plan.stable_text('https://x/files/11/download?token=AAA')


class _ForbiddenTab(CanvasTab):
    """A PUT answered 403 by an edge, optionally after the origin saved."""

    def __init__(self, commit=False):
        super().__init__()
        self.page["body"] = "<p>Week one. Read the syllabus.</p>"
        self.page["updated_at"] = "2026-12-01T10:00:00Z"
        self.commit = commit

    def api(self, method, path, data=None, **kwargs):
        if method == "PUT" and "/pages/" in path:
            self.calls.append((method, path.split("?", 1)[0], data))
            if self.commit:
                self.page.update(data["wiki_page"])
                self.page["updated_at"] = "2026-12-02T10:00:00Z"
            return (403, {}, json.dumps({"error": "forbidden"}))
        return super().api(method, path, data, **kwargs)


def test_a_403_after_send_with_an_unchanged_page_is_refused(monkeypatch):
    monkeypatch.setattr(ex._chromium_session_mod(),
                        "verify_helper_tenant_binding", lambda _base: None)
    tab = _ForbiddenTab(commit=False)
    session = _session(tab)
    prepared = _prepare(session)
    with pytest.raises(ex.ProviderHttpError):
        ex.approve_plan_write(prepared["op_id"], "Yes", session, _pack())
    assert not ex.journal_pending_ops()


def test_a_403_after_send_with_the_change_applied_keeps_the_claim(monkeypatch):
    monkeypatch.setattr(ex._chromium_session_mod(),
                        "verify_helper_tenant_binding", lambda _base: None)
    tab = _ForbiddenTab(commit=True)
    session = _session(tab)
    prepared = _prepare(session)
    with pytest.raises(ex.ProviderHttpError):
        ex.approve_plan_write(prepared["op_id"], "Yes", session, _pack())
    record = ex.find_journal_op(prepared["op_id"])
    assert record is not None
    assert record.get("verification") == "applied_or_unknown"
    calls_before = len(tab.calls)
    with pytest.raises(ex.DuplicateOpId):
        ex.claim_op_id(prepared["op_id"], "dispatch",
                       "canvas_update_create_page_courses", "write",
                       "params-digest")
    assert len(tab.calls) == calls_before


# Wave R readback stability: one shared volatile-parameter list.

HERE = os.path.dirname(os.path.abspath(__file__))
DISPATCH_PARAMS = os.path.join(HERE, "readback-volatile-params.v1.json")
ROOT_PARAMS = os.path.join(os.path.dirname(os.path.dirname(HERE)),
                           "readback-volatile-params.v1.json")


def test_readback_param_files_are_byte_identical():
    with open(DISPATCH_PARAMS, "rb") as fh:
        dispatch_bytes = fh.read()
    with open(ROOT_PARAMS, "rb") as fh:
        root_bytes = fh.read()
    assert dispatch_bytes == root_bytes
    doc = json.loads(dispatch_bytes.decode("utf-8"))
    assert doc["schema"] == "morrow.readback-volatile-params.v1"
    assert "x-amz-expires" in doc["params"]
    assert "x-amz-signature" in doc["params"]
    assert "date" not in doc["params"]


def test_s3_presigned_link_rotation_is_not_a_content_change():
    from dispatch import page_plan
    old = ("https://s3.amazonaws.com/bucket/file?X-Amz-Algorithm=AWS4-HMAC-"
           "SHA256&X-Amz-Credential=OLD&X-Amz-Date=20260105T000000Z&"
           "X-Amz-Expires=3600&X-Amz-Security-Token=AAA&X-Amz-SignedHeaders="
           "host&X-Amz-Signature=OLD")
    new = old.replace("OLD", "NEW").replace("AAA", "BBB")
    assert page_plan.stable_text(old) == page_plan.stable_text(new)


def test_inst_fs_token_link_rotation_is_not_a_content_change():
    from dispatch import page_plan
    old = "https://school.instructure.com/files/9/download?download_frd=1&verifier=AAA"
    new = "https://school.instructure.com/files/9/download?download_frd=1&verifier=BBB"
    assert page_plan.stable_text(old) == page_plan.stable_text(new)


def test_a_calendar_date_query_is_kept():
    from dispatch import page_plan
    first = "/calendar?date=2026-01-05&view=week"
    second = "/calendar?date=2026-02-09&view=week"
    assert page_plan.stable_text(first) == first
    assert page_plan.stable_text(first) != page_plan.stable_text(second)


@pytest.mark.parametrize("left,right,equivalent", [
    ("https://x/files/9/download?verifier=A&X-Amz-Signature=B",
     "https://x/files/9/download?verifier=C&x-amz-signature=D", True),
    ("https://x/page?wrap=1&download_frd=1",
     "https://x/page?WRAP=1&DOWNLOAD_FRD=1", True),
    ("/calendar?date=2026-01-05", "/calendar?date=2026-02-09", False),
    ("https://x/files/9/download", "https://x/files/10/download", False),
])
def test_html_link_equivalence_ignores_only_volatile_tokens(left, right,
                                                            equivalent):
    assert ex._html_link_equivalent(left, right) is equivalent


def test_a_volatile_value_stops_at_the_fragment():
    from dispatch import page_plan
    assert page_plan.stable_text(
        "https://x/files/9/download?token=abc#frag") == \
        "https://x/files/9/download?token=#frag"
    # The fragment survives a token rotation, so it is still comparable.
    assert page_plan.stable_text(
        "https://x/files/9/download?token=abc#frag") == \
        page_plan.stable_text(
            "https://x/files/9/download?token=def#frag")


def test_a_different_fragment_is_still_a_difference():
    from dispatch import page_plan
    assert page_plan.stable_text("https://x/page#sec1") != \
        page_plan.stable_text("https://x/page#sec2")

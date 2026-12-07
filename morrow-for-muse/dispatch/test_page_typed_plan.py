#!/usr/bin/env python3
"""Typed page plans: no whole-body rewrite without a reviewed plan.

A6 F6: page-plan reads the page, applies typed ops locally, refuses a
count mismatch or two ops on one span, and keeps every visible sentence
no op removed on purpose. plan-write accepts only the returned plan_id
for an existing page body; a raw body is refused. After apply the page
readback compares the visible text.
"""

import json

import pytest

from dispatch import executor as ex
from dispatch import page_plan
from dispatch.test_direct_lane_hardening import _pack, hermetic  # noqa: F401
from dispatch.test_chromium_presend_refusals import (  # noqa: F401
    _session, reauth_home)
from dispatch.test_resolved_request_guards import CanvasTab, PAGE_PATH


BODY = ("<p>Week one. Read the syllabus.</p>"
        "<h2>Goals</h2><p>Explain the water cycle.</p>")


@pytest.fixture
def page(tmp_path, monkeypatch):
    monkeypatch.setattr(ex._chromium_session_mod(),
                        "verify_helper_tenant_binding", lambda _base: None)
    tab = CanvasTab()
    tab.page["body"] = BODY
    tab.page["updated_at"] = "2026-12-01T10:00:00Z"
    return tab, _session(tab)


def _replace_op():
    return [{"op": "replace_text", "find": "Read the syllabus.",
             "replace": "Read the whole syllabus.", "expected_count": 1}]


def test_plan_applies_ops_and_reports_a_sentence_diff():
    plan = page_plan.build_plan("101", "7", "content_edit",
                                _replace_op(), BODY)
    assert "Read the whole syllabus." in plan["new_body"]
    assert "Read the syllabus" in plan["sentence_diff"]["removed"]
    assert "Read the whole syllabus" in plan["sentence_diff"]["added"]
    ok, detail, _diff = page_plan.verify_applied(plan, plan["new_body"])
    assert ok, detail


def test_expected_count_mismatch_is_refused():
    with pytest.raises(page_plan.PagePlanError) as info:
        page_plan.build_plan(
            "101", "7", "content_edit",
            [{"op": "replace_text", "find": "Read the syllabus.",
              "replace": "x", "expected_count": 2}], BODY)
    assert "expected 2 match" in str(info.value)


def test_two_ops_on_one_span_are_refused():
    ops = [
        {"op": "replace_text", "find": "Read the syllabus.",
         "replace": "A", "expected_count": 1},
        {"op": "replace_text", "find": "Read the syllabus.",
         "replace": "B", "expected_count": 1},
    ]
    with pytest.raises(page_plan.PagePlanError) as info:
        page_plan.build_plan("101", "7", "content_edit", ops, BODY)
    assert "same span" in str(info.value)


def test_an_unrequested_sentence_drop_is_refused():
    with pytest.raises(page_plan.PagePlanError) as info:
        page_plan._conservation_refusal(
            BODY, "<p>Week one.</p><h2>Goals</h2>", [])
    assert "drops" in str(info.value)


def test_insert_block_and_heading_level_apply():
    ops = [
        {"op": "insert_block", "anchor": "<h2>Goals</h2>",
         "block": "<p>New intro.</p>", "before": True,
         "expected_count": 1},
        {"op": "set_heading_level", "find": "Goals", "level": 3,
         "expected_count": 1},
    ]
    plan = page_plan.build_plan("101", "7", "structure", ops, BODY)
    assert "<p>New intro.</p><h3>Goals</h3>" in plan["new_body"]


def test_raw_page_body_put_is_refused(page):
    tab, session = page
    with pytest.raises(ex.PagePlanRequired):
        ex.prepare_plan_write(
            "canvas_update_create_page_courses", "PUT", PAGE_PATH,
            {"course_id": "101", "url_or_id": "7"},
            {"wiki_page": {"body": "<p>Replacement.</p>"}}, session, _pack(),
            require_page_plan=True)
    assert tab.writes() == []


def test_page_plan_id_then_plan_write_applies_and_reads_back(page):
    tab, session = page
    planned = ex.prepare_page_plan("101", "7", "content_edit",
                                   _replace_op(), session, _pack())
    assert planned["plan_id"]
    assert "Read the whole syllabus." in planned["new_body"]

    prepared = ex.prepare_plan_write(
        "canvas_update_create_page_courses", "PUT", PAGE_PATH,
        {"course_id": "101", "url_or_id": "7"}, None, session, _pack(),
        page_plan_id=planned["plan_id"], require_page_plan=True)
    with open(ex.pending_write_path(prepared["op_id"]), encoding="utf-8") as f:
        pending = json.load(f)
    assert pending["descriptor"]["body"] == {
        "wiki_page": {"body": planned["new_body"]}}

    out = ex.approve_plan_write(prepared["op_id"], "Yes", session, _pack())
    assert out["outcome"] == "verified"
    assert tab.page["body"] == planned["new_body"]


def test_page_plan_id_for_another_page_is_refused(page):
    tab, session = page
    planned = ex.prepare_page_plan("101", "7", "content_edit",
                                   _replace_op(), session, _pack())
    tab.other_page = {"page_id": 8, "url": "other", "title": "Other",
                      "body": "<p>x</p>", "updated_at": "2026-12-01T10:00:00Z"}
    with pytest.raises(ex.CallerInputError) as info:
        ex.prepare_plan_write(
            "canvas_update_create_page_courses", "PUT", PAGE_PATH,
            {"course_id": "101", "url_or_id": "8"}, None, session, _pack(),
            page_plan_id=planned["plan_id"], require_page_plan=True)
    assert "different page" in str(info.value)
    assert tab.writes() == []


def test_page_plan_id_refused_when_the_page_moved_after_read(page):
    tab, session = page
    planned = ex.prepare_page_plan("101", "7", "content_edit",
                                   _replace_op(), session, _pack())
    tab.page["body"] = "<p>Someone else changed this page.</p>"
    with pytest.raises(ex.CallerInputError) as info:
        ex.prepare_plan_write(
            "canvas_update_create_page_courses", "PUT", PAGE_PATH,
            {"course_id": "101", "url_or_id": "7"}, None, session, _pack(),
            page_plan_id=planned["plan_id"], require_page_plan=True)
    assert "changed after Morrow read it" in str(info.value)
    assert tab.writes() == []

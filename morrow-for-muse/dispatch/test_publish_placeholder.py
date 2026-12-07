#!/usr/bin/env python3
"""Publish-time build-placeholder refusals (A6 F7, Desktop A-3).

A published title that still carries a build note is refused, naming only
the marker class, never the title. Drafts are free. The marker list is one
byte-identical JSON shared with Desktop A-3.
"""

import os

import pytest

from dispatch import executor as ex
from dispatch import publish_integrity


HERE = os.path.dirname(os.path.abspath(__file__))
DISPATCH_MARKERS = os.path.join(HERE, "publish-placeholder-markers.v1.json")
ROOT_MARKERS = os.path.join(os.path.dirname(os.path.dirname(HERE)),
                            "publish-placeholder-markers.v1.json")


@pytest.mark.parametrize("title,marker", [
    ("Week 3.# Reading", "number_hash"),
    ("Lab 2.x", "number_x"),
    ("TODO Weekly check", "todo_marker"),
    ("Todo: week 2", "todo_marker"),
    ("[INSERT DATE] Quiz", "bracketed_span"),
    ("[Insert title]", "bracketed_span"),
    ("[Course Name tbd]", "bracketed_span"),
    ("Lorem ipsum reading", "lorem"),
    ("Untitled assignment", "untitled"),
])
def test_each_marker_class_is_refused(title, marker):
    assert marker in publish_integrity.placeholder_refusals(title)


@pytest.mark.parametrize("title", [
    "Week 1. X-Ray Basics", "Assignment #3", "Chapter 2.5 Review",
    "Water Cycle Lab",
])
def test_real_titles_pass(title):
    assert publish_integrity.placeholder_refusals(title) == []


def test_marker_files_are_byte_identical():
    with open(DISPATCH_MARKERS, "rb") as fh:
        dispatch_bytes = fh.read()
    with open(ROOT_MARKERS, "rb") as fh:
        root_bytes = fh.read()
    assert dispatch_bytes == root_bytes


def test_refusal_names_only_the_marker_class():
    body = {"wiki_page": {"title": "Week 3.# Reading", "published": True}}
    with pytest.raises(ex.PublishPlaceholderRefused) as info:
        ex._check_publish_placeholder({}, {}, body, {})
    message = str(info.value)
    assert "number_hash" in message
    assert "Reading" not in message
    assert "Week 3" not in message


def test_a_draft_with_a_placeholder_is_allowed():
    body = {"wiki_page": {"title": "TODO Reading", "published": False}}
    ex._check_publish_placeholder({}, {}, body, {})
    assert publish_integrity.effective_published(body) is False


def test_updating_an_already_published_title_is_checked():
    body = {"assignment": {"name": "Lab 2.x"}}
    assert publish_integrity.effective_published(
        body, {"object_published": True}) is True
    with pytest.raises(ex.PublishPlaceholderRefused):
        ex._check_publish_placeholder({}, {}, body,
                                      {"object_published": True})


def test_a_corrected_retry_publishes_cleanly():
    first = {"assignment": {"name": "Week 3.# Reading", "published": True}}
    with pytest.raises(ex.PublishPlaceholderRefused):
        ex._check_publish_placeholder({}, {}, first, {})
    fixed = {"assignment": {"name": "Week 3 Reading", "published": True}}
    ex._check_publish_placeholder({}, {}, fixed, {})
    assert publish_integrity.placeholder_refusals("Week 3 Reading") == []

"""Publish-time build-placeholder refusal (A6 F7, Desktop A-3).

A published Canvas object whose title still carries a build note is
student-visible damage. This module checks the effective `published`
state of a write and refuses a placeholder title, naming only the marker
class, never the title itself (the model can fix and retry).

The marker list is one byte-identical JSON shared with Desktop A-3:
repo-root `publish-placeholder-markers.v1.json` and this package's copy.
A test pins the two files to the same bytes.
"""

import json
import os
import re

MARKERS_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                            "publish-placeholder-markers.v1.json")

MARKER_CLASSES = ("number_hash", "number_x", "todo_marker",
                  "bracketed_span", "lorem", "untitled")

_MARKERS = None


def _load_markers():
    global _MARKERS
    if _MARKERS is None:
        with open(MARKERS_PATH, "r", encoding="utf-8") as fh:
            doc = json.load(fh)
        markers = []
        for entry in doc.get("markers") or []:
            flags = 0
            if "i" in str(entry.get("flags") or ""):
                flags |= re.IGNORECASE
            markers.append((entry["class"],
                            re.compile(entry["pattern"], flags)))
        missing = [name for name in MARKER_CLASSES
                   if name not in {m[0] for m in markers}]
        if missing:
            raise RuntimeError("placeholder marker list is missing: %s"
                               % ", ".join(missing))
        _MARKERS = markers
    return _MARKERS


def placeholder_refusals(title):
    """The marker classes a published title still carries, in order."""
    if not isinstance(title, str) or not title:
        return []
    found = []
    for name, pattern in _load_markers():
        if pattern.search(title):
            found.append(name)
    return found


def _unwrap(body):
    if isinstance(body, dict) and len(body) == 1:
        inner = next(iter(body.values()))
        if isinstance(inner, dict):
            return inner
    return body if isinstance(body, dict) else {}


_PUBLISH_WRAPPERS = ("wiki_page", "assignment", "quiz", "module_item",
                     "discussion_topic", "page", "quiz_question")


def effective_published(body, target=None):
    """Whether the write's effective state after it is published.

    A body that sets `published` true (or `publish true`) is published.
    A body that sets it false is a draft. Otherwise, a name/title change
    to an object the target says is already published stays published.
    """
    fields = _unwrap(body)
    if not fields:
        return False
    for key in ("published", "publish"):
        if key in fields:
            return fields.get(key) is True
    if isinstance(target, dict) and target.get("object_published") is True:
        if any(key in fields for key in (
                "name", "title", "display_name")):
            return True
    return False


def effective_title(body):
    """The title a write sets, if it sets one."""
    fields = _unwrap(body)
    for key in ("name", "title", "display_name"):
        value = fields.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return None

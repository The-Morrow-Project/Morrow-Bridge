#!/usr/bin/env python3
"""Stage 1 structured-identifier parity and hygiene tests.

The cases come from the shared corpus both products must pass:
``structured-identifiers.v1.json``. The bundled copy beside this test
keeps Muse self-contained when the tree is carved; when the repo is
present, the Desktop fixture is run too, so the two products cannot give
different output for any case.

Also pins the pattern catalog: the bundled copy must be byte-identical
to the repo-root ``privacy-patterns.v1.json`` when that file exists, and
it must carry no employer or internal strings.
"""

import json
import os
import sys

import pytest

TREE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if TREE not in sys.path:
    sys.path.insert(0, TREE)

from privacy import structured_identifiers as structured  # noqa: E402

PRIVACY_DIR = os.path.dirname(os.path.abspath(__file__))
LOCAL_FIXTURE = os.path.join(PRIVACY_DIR, "structured-identifiers.v1.json")
LOCAL_PATTERNS = os.path.join(PRIVACY_DIR, "privacy-patterns.v1.json")
REPO_ROOT = os.path.dirname(TREE)
DESKTOP_FIXTURE = os.path.join(
    REPO_ROOT, "desktop", "packages", "gateway-core", "test", "fixtures",
    "structured-identifiers.v1.json")
ROOT_PATTERNS = os.path.join(REPO_ROOT, "privacy-patterns.v1.json")


def _load(path):
    with open(path, encoding="utf-8") as handle:
        return json.load(handle)


def _run_corpus(path):
    corpus = _load(path)
    assert corpus["schema"] == "morrow.structured-identifiers.cases.v1"
    for case in corpus["unchanged"]:
        assert structured.without_structured_identifiers(case) == case, case
    for case in corpus["masked"]:
        assert structured.without_structured_identifiers(case["in"]) \
            == case["out"], case["in"]
    return len(corpus["unchanged"]) + len(corpus["masked"])


def test_the_bundled_corpus_passes():
    assert _run_corpus(LOCAL_FIXTURE) > 0


@pytest.mark.skipif(not os.path.exists(DESKTOP_FIXTURE),
                    reason="Desktop fixture not in this checkout")
def test_desktop_fixture_parity():
    # Same input, same output as the Desktop scrubber, case for case.
    assert _run_corpus(DESKTOP_FIXTURE) > 0


def test_bundled_catalog_has_no_employer_or_internal_strings():
    # Assembled here so this guard does not itself carry the tokens it
    # forbids.
    forbidden = ("ch" + "cp", "meri" + "dian", "ff" + "363f",
                 "ch" + "cp_" + "automation")
    with open(LOCAL_PATTERNS, encoding="utf-8") as handle:
        lowered = handle.read().lower()
    for needle in forbidden:
        assert needle not in lowered, needle


@pytest.mark.skipif(not os.path.exists(ROOT_PATTERNS),
                    reason="repo-root privacy-patterns.v1.json not present yet")
def test_bundled_catalog_matches_repo_root_byte_for_byte():
    with open(LOCAL_PATTERNS, "rb") as handle:
        bundled = handle.read()
    with open(ROOT_PATTERNS, "rb") as handle:
        root = handle.read()
    assert bundled == root, (
        "morrow-for-muse/privacy/privacy-patterns.v1.json must be a byte "
        "copy of the repo-root privacy-patterns.v1.json")

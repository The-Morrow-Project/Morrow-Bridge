#!/usr/bin/env python3
"""F13: one support address in every shipped educator-facing string.

The failure catalog said hello@meetmorrow.app while every educator page,
SKILL.md and test pinned info@morrowproject.org. A teacher who hit the
one unknown-failure path was given an address no other surface treated
as canonical. One constant (failures.catalog.SUPPORT_EMAIL) now names
the address, and this test proves every shipped page, the agent help
section, the failure catalog and the helper page agree.
"""

import json
import os
import re

HERE = os.path.dirname(os.path.abspath(__file__))

import sys
if HERE not in sys.path:
    sys.path.insert(0, HERE)

from failures.catalog import SUPPORT_EMAIL  # noqa: E402

ADDRESS = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
CONTENT_DIR = os.path.join(HERE, "content")
FILES = (
    os.path.join(HERE, "SKILL.md"),
    os.path.join(HERE, "failures", "catalog.json"),
    os.path.join(HERE, "helper", "index.html"),
)
CONTENT_FILES = tuple(
    os.path.join(CONTENT_DIR, name)
    for name in sorted(os.listdir(CONTENT_DIR)) if name.endswith(".md"))


def _addresses_in(path):
    with open(path, encoding="utf-8") as fh:
        text = fh.read()
    return set(ADDRESS.findall(text))


def _one_address(addresses):
    """Return the single address, or raise for zero or several."""
    if len(addresses) != 1:
        return None
    return next(iter(addresses))


def test_the_constant_is_the_canonical_address():
    assert SUPPORT_EMAIL == "info@morrowproject.org"


def test_every_shipped_educator_string_uses_the_one_address():
    for path in CONTENT_FILES + FILES:
        found = _addresses_in(path)
        assert found, "no support address in %s" % path
        assert found == {SUPPORT_EMAIL}, "%s ships %r" % (path, sorted(found))


def test_the_retired_address_is_gone_everywhere():
    for path in CONTENT_FILES + FILES:
        assert "hello@meetmorrow.app" not in _addresses_in(path), path


def test_the_two_unknown_failure_messages_carry_the_address():
    with open(os.path.join(HERE, "failures", "catalog.json"),
              encoding="utf-8") as fh:
        catalog = json.load(fh)
    by_id = {entry["id"]: entry["agent_message"]
             for entry in catalog["entries"]}
    for mode_id in ("unknown", "unknown-nothing-sent"):
        assert SUPPORT_EMAIL in by_id[mode_id], mode_id


def test_two_addresses_in_one_tree_are_rejected(tmp_path):
    # A negative fixture: the same collector that passes the real tree
    # must fail when a page ships a second address.
    first = tmp_path / "consent.md"
    second = tmp_path / "setup.md"
    first.write_text("Email %s for help.\n" % SUPPORT_EMAIL, encoding="utf-8")
    second.write_text("Email hello@example.invalid for help.\n",
                      encoding="utf-8")
    combined = _addresses_in(str(first)) | _addresses_in(str(second))
    assert _one_address(combined) is None

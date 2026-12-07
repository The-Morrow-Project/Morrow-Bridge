#!/usr/bin/env python3
"""F12: the installer prereq gate names every tool it depends on.

Before this change the gate named only python3, curl, ss, pgrep and
flock, while the script itself called crontab, sed, find, tar, stat,
readlink, mktemp, the basic file tools and more. A stripped image then
failed halfway through an upgrade instead of at step 1 with the missing
tool's name. The gate is a single explicit list; this test keeps the
list honest as the script changes.
"""

import os
import re

HERE = os.path.dirname(os.path.abspath(__file__))
TREE = os.path.dirname(HERE)
INSTALL = os.path.join(TREE, "install.sh")

# Tools the installer and the keepalive path invoke by name. Every one
# must be checked before any install step runs.
EXPECTED = {
    "bash", "python3", "curl", "ss", "pgrep", "flock",
    "cat", "sed", "find", "grep", "sort", "head", "tail", "tr", "wc",
    "tar", "stat", "readlink", "mktemp", "dirname", "basename", "date",
    "mkdir", "rm", "mv", "cp", "chmod", "touch", "sleep",
}


def _gate_tools(text):
    match = re.search(r"for _tool in (.*?); do", text, re.S)
    assert match, "install.sh has no prereq tool gate"
    return set(match.group(1).replace("\\", " ").split())


def test_prereq_gate_names_every_installer_tool():
    with open(INSTALL, encoding="utf-8") as fh:
        text = fh.read()
    gate = _gate_tools(text)
    missing = EXPECTED - gate
    assert not missing, "prereq gate is missing %r" % sorted(missing)


def test_crontab_stays_optional_for_no_cron_machines():
    with open(INSTALL, encoding="utf-8") as fh:
        text = fh.read()
    assert "crontab" not in _gate_tools(text)
    assert "command -v crontab" in text


def test_prereq_gate_is_declared_in_one_place():
    with open(INSTALL, encoding="utf-8") as fh:
        text = fh.read()
    assert text.count("for _tool in ") == 1
    gate = _gate_tools(text)
    assert len(gate) == len(text.split("for _tool in ", 1)[1]
                             .split("; do", 1)[0]
                             .replace("\\", " ").split()), \
        "the prereq tool list has duplicates"

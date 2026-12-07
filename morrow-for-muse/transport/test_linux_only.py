#!/usr/bin/env python3
"""F12: Morrow Bridge for Muse is Linux only.

The tree carried unreachable macOS branches (a darwin process-argument
reader, an lsof ancestry proof, a launchd cron assumption) while the
installer hard-requires Linux tools. One story now: every platform
entry point refuses a non-Linux host in one sentence, before it touches
a profile, and the /proc readers fail closed instead of guessing.
"""

import importlib.util
import os
import sys

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
TREE = os.path.dirname(HERE)
for _path in (TREE, os.path.join(TREE, "transport"), HERE):
    if _path not in sys.path:
        sys.path.insert(0, _path)


def _local_chromium():
    spec = importlib.util.spec_from_file_location(
        "local_chromium_linux_only_test",
        os.path.join(TREE, "transport", "local_chromium.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_linux_is_accepted():
    assert _local_chromium().require_linux() is None


def test_a_non_linux_platform_is_refused_in_one_sentence(monkeypatch):
    module = _local_chromium()
    monkeypatch.setattr(module.sys, "platform", "darwin")
    with pytest.raises(RuntimeError) as excinfo:
        module.require_linux()
    message = str(excinfo.value)
    assert "runs only on Linux" in message
    assert "darwin" in message
    assert message.count(".") == 1, message
    assert message.endswith(".")


def test_the_launcher_refuses_before_it_touches_a_profile(monkeypatch,
                                                         tmp_path):
    module = _local_chromium()
    monkeypatch.setattr(module.sys, "platform", "darwin")
    profile = tmp_path / "profile"
    with pytest.raises(RuntimeError) as excinfo:
        module.ChromiumLauncher("/missing/chromium", str(profile))
    assert "runs only on Linux" in str(excinfo.value)
    assert not profile.exists(), "the refusal must come before profile work"


def test_the_darwin_argument_reader_is_gone():
    module = _local_chromium()
    assert not hasattr(module, "_darwin_browser_arguments")


def test_the_proc_scan_fails_closed_without_proc(tmp_path):
    module = _local_chromium()
    assert module._pipe_chromium_holders(proc_root=str(tmp_path)) == []


def test_the_forwarder_refuses_without_proc():
    # proxy_forwarder is also an executable and reads its port, egress
    # probe and launcher pid at import time, so inspect the source
    # rather than import it: the macOS lsof/ps ancestry proof is gone and
    # a missing /proc fails closed.
    path = os.path.join(TREE, "transport", "proxy_forwarder.py")
    with open(path, encoding="utf-8") as fh:
        source = fh.read()
    for removed in ("_client_authorized_no_proc", "_lsof_client_pid",
                    "_ps_value"):
        assert "def %s(" % removed not in source, removed
    branch = source.split('if not os.path.exists("/proc/net/tcp"):', 1)[1]
    assert branch.lstrip().startswith("# Linux only (F12)") or \
        "return False" in branch.split("\n", 3)[1], branch[:200]
    assert "return _client_authorized_no_proc" not in source


def test_cron_detection_never_assumes_a_daemon(monkeypatch):
    spec = importlib.util.spec_from_file_location(
        "helper_supervisor_linux_only_test",
        os.path.join(TREE, "helper", "supervisor.py"))
    supervisor = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(supervisor)
    monkeypatch.setattr(supervisor.os.path, "isdir",
                        lambda _path: False)
    assert supervisor.cron_daemon_running() is False

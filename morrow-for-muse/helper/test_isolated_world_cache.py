#!/usr/bin/env python3
"""F11: one isolated execution world per (tab, href).

The helper's /status probe used to create a fresh Page.createIsolatedWorld
on every Canvas (10 s) and Moodle (10 s) probe, so an always-on helper
accumulated one JS realm per probe for the life of the page. The cache
reuses one world while Runtime.evaluate succeeds and pays for exactly one
new world on navigation or a destroyed context.

Hermetic: a stub CDP counts worlds and evaluations; no Chromium starts.
"""

import importlib.util
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
TREE = os.path.dirname(HERE)
for _path in (TREE, os.path.join(TREE, "transport"), HERE):
    if _path not in sys.path:
        sys.path.insert(0, _path)


def _server():
    import config.selftest_home  # noqa: F401  (scratch HOME and profile)
    spec = importlib.util.spec_from_file_location(
        "helper_isolated_world_test", os.path.join(HERE, "server.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class _StubCDP:
    def __init__(self, fail=None):
        self.worlds = 0
        self.names = []
        self.evaluations = 0
        self.contexts = []
        # fail(call_index) -> exception instance or None.
        self._fail = fail or (lambda _index: None)

    def create_isolated_world(self, tab, world_name):
        self.worlds += 1
        self.names.append(world_name)
        context = 100 + self.worlds
        self.contexts.append(context)
        return context

    def evaluate(self, tab, expression, await_promise=False, timeout=None,
                 context_id=None):
        error = self._fail(self.evaluations)
        self.evaluations += 1
        if error is not None:
            raise error
        return json.dumps({"status": 200, "id": 7})


def _browser(module, cdp, provider="canvas"):
    browser = module.HelperBrowser.__new__(module.HelperBrowser)
    browser.cdp = cdp
    browser.tab = {"id": "TAB-1", "type": "page"}
    browser.base_url = "https://tenant.instructure.com/"
    browser.provider = provider
    return browser


def test_twenty_probes_create_one_isolated_world():
    module = _server()
    cdp = _StubCDP()
    browser = _browser(module, cdp)
    href = "https://tenant.instructure.com/courses/1"
    states = [browser._canvas_probe_now(href) for _ in range(20)]
    assert states == ["signed_in"] * 20
    assert cdp.worlds == 1, "20 probes must create exactly 1 isolated world"
    assert cdp.evaluations == 20
    assert len(browser._isolated_worlds) == 1


def test_navigation_recreates_the_world_and_drops_the_old_entry():
    module = _server()
    cdp = _StubCDP()
    browser = _browser(module, cdp)
    first = "https://tenant.instructure.com/courses/1"
    second = "https://tenant.instructure.com/courses/2"
    assert browser._canvas_probe_now(first) == "signed_in"
    assert browser._canvas_probe_now(first) == "signed_in"
    assert browser._canvas_probe_now(second) == "signed_in"
    assert cdp.worlds == 2
    assert len(browser._isolated_worlds) == 1


def test_destroyed_context_is_retried_once_then_reused():
    module = _server()

    def destroy_first(index):
        if index == 0:
            return RuntimeError("Execution context was destroyed.")
        return None

    cdp = _StubCDP(fail=destroy_first)
    browser = _browser(module, cdp)
    href = "https://tenant.instructure.com/courses/1"
    assert browser._canvas_probe_now(href) == "signed_in"
    assert cdp.worlds == 2, "one destroyed context costs one recreate"
    # The replacement world is cached: the next probe creates nothing.
    assert browser._canvas_probe_now(href) == "signed_in"
    assert cdp.worlds == 2


def test_a_real_failure_does_not_recreate_the_world():
    module = _server()
    cdp = _StubCDP(fail=lambda _index: RuntimeError("page JS exception"))
    browser = _browser(module, cdp)
    href = "https://tenant.instructure.com/courses/1"
    assert browser._canvas_probe_now(href) == "unavailable"
    assert cdp.worlds == 1
    assert cdp.evaluations == 1


def test_persistent_destruction_stays_bounded():
    module = _server()
    cdp = _StubCDP(fail=lambda _index: RuntimeError(
        "Cannot find context with specified id"))
    browser = _browser(module, cdp)
    href = "https://tenant.instructure.com/courses/1"
    assert browser._canvas_probe_now(href) == "unavailable"
    assert cdp.worlds == 2
    assert browser._canvas_probe_now(href) == "unavailable"
    # At most one fresh world per probe, never an accumulating pile.
    assert cdp.worlds == 3


def test_the_moodle_probe_uses_its_own_world_name():
    module = _server()
    cdp = _StubCDP()
    browser = _browser(module, cdp, provider="moodle")
    browser._isolated_world("https://school.moodle.example/course/view.php?id=1")
    assert cdp.names == ["morrow_moodle_helper_status"]

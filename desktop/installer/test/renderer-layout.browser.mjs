#!/usr/bin/env node
/**
 * Reads the installer window's real layout in Chromium: the Home view's
 * action panel and progress rail, where the Updates and Blackboard panels
 * sit against each other on the Settings view, from 1180px down to the 320px
 * window minimum, how large the step labels stay, whether each Home status
 * line keeps its label, state word, and button text apart, which managed-device note
 * renders, and what the busy treatment draws. It needs Playwright's Chromium, so `pnpm --dir installer
 * test` leaves it out; run it with `pnpm --dir installer test:layout`.
 *
 * Chromium is not Electron. This proves the stylesheet and the renderer, not
 * the packaged Morrow window on macOS or Windows. It serves the installer over
 * a loopback address because Chromium refuses module scripts on file://, which
 * Electron's file:// protocol allows.
 */

import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { chromium } from "playwright";

const require = createRequire(import.meta.url);
const { installerState } = require("../shared/contract.cjs");

const ROOT = path.resolve(import.meta.dirname, "..");
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf"
};
const WIDTHS = [1180, 1000, 940, 900, 760, 700, 440, 320];
const BASE = {
  lifecycle: "assistant_ready",
  assistants: [{ id: "codex", title: "ChatGPT", tier: "primary", supported: true, detected: true, configured: true, connected: true, selected: true }],
  selectedAssistantId: "codex",
  workspaceSelected: true,
  runtimeStatus: "ready",
  bridgeDelivery: "developer_temporary",
  bridgeLoadedInChrome: true,
  bridgeFolderReady: true,
  bridgePaired: "unknown",
  courseSite: "unknown",
  runtimeVerifiedCourseCount: 0,
  selectedCourseName: null,
  updates: { status: "idle", automatic: true, currentVersion: "1.0.0" }
};
// Both panels are visible once an assistant is configured; the intro with its
// managed-device notes is visible before that.
const CONFIGURED = installerState(BASE);
const WELCOME = installerState({
  ...BASE,
  lifecycle: "ready_for_assistant",
  assistants: [{ id: "codex", title: "ChatGPT", tier: "primary", supported: true, detected: true }],
  selectedAssistantId: null
});
const DISCLOSURES = installerState({
  ...BASE,
  lifecycle: "ready_for_assistant",
  assistants: [
    { id: "codex", title: "ChatGPT", tier: "primary", supported: true, detected: true },
    { id: "claude-code", title: "Claude Code", tier: "advanced", supported: true, detected: true, needsWorkspace: true }
  ],
  selectedAssistantId: null,
  materialsFolder: null
});

// One unbroken folder name longer than the 320px window, the way a synced or managed folder can be.
const LONG_FOLDER = `/Users/teacher/Library/Application Support/Morrow/${"ExtremelyLongSyncedFolderNameWithoutSpaces".repeat(3)}/Bridge`;
const ADD_BRIDGE = installerState({
  ...BASE,
  bridgeLoadedInChrome: false,
  bridgePaired: false,
  bridgeFolderPath: LONG_FOLDER
});
const LONG_MATERIALS = installerState({ ...BASE, materialsFolder: LONG_FOLDER.replace(/Bridge$/, "Materials") });
const COURSE_CONNECTED = installerState({
  ...BASE,
  lifecycle: "ready",
  bridgePaired: true,
  courseSite: true,
  runtimeVerifiedCourseCount: 1,
  selectedCourseName: "BIO 101",
  firstPreviewCourseName: "BIO 101",
  firstPreview: { available: true, completed: true }
});
// Neither configured assistant has confirmed its current route yet.
const TWO_UNCONFIRMED = installerState({
  ...BASE,
  lifecycle: "ready",
  assistants: [
    { ...BASE.assistants[0], connected: false },
    { id: "claude-code", title: "Claude Code", tier: "advanced", supported: true, detected: true, configured: true, connected: false, needsWorkspace: true, projectFolder: LONG_FOLDER.replace(/Bridge$/, "Course project") }
  ],
  bridgePaired: true,
  courseSite: true,
  runtimeVerifiedCourseCount: 1,
  selectedCourseName: "BIO 101",
  firstPreviewCourseName: "BIO 101",
  firstPreview: { available: true, completed: true }
});

function serveInstaller() {
  const server = createServer((request, response) => {
    const file = path.join(ROOT, path.normalize(new URL(request.url, "http://127.0.0.1").pathname));
    if (file !== ROOT && !file.startsWith(`${ROOT}${path.sep}`)) {
      response.writeHead(403).end();
      return;
    }
    readFile(file).then((bytes) => {
      // The Blackboard panel is off in release builds. The layout run opts the
      // page in through the same build flag production sets, so the hidden
      // panel's spacing is still measured.
      const body = file.endsWith(path.join("renderer", "index.html"))
        ? Buffer.from(bytes.toString("utf8").replace('data-blackboard-ui="off"', 'data-blackboard-ui="on"'))
        : bytes;
      response.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream" });
      response.end(body);
    }, () => response.writeHead(404).end());
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

async function openSetup(browser, platform, state, failures = {}) {
  const page = await browser.newPage();
  page.on("pageerror", (error) => assert.fail(`the renderer failed: ${error.message}`));
  await page.addInitScript(([snapshot, reported, refused]) => {
    window.__morrowTestClock = 100_000;
    window.__morrowInvocations = [];
    Date.now = () => window.__morrowTestClock;
    let updateListener = null;
    window.morrowInstaller = {
      platform: reported,
      invoke: async (...input) => {
        window.__morrowInvocations.push(input);
        const error = refused[input[0]];
        return error
          ? { schema: "morrow.installer-result.v1", ok: false, state: snapshot, error }
          : { schema: "morrow.installer-result.v1", ok: true, state: snapshot };
      },
      subscribeUpdates(listener) {
        updateListener = listener;
        window.__morrowPublishUpdate = (value) => updateListener?.(value);
        return () => { if (updateListener === listener) updateListener = null; };
      }
    };
  }, [state, platform, failures]);
  await page.goto(INDEX);
  await page.waitForSelector("#action-content:not([hidden])");
  return page;
}

function measure(page) {
  return page.evaluate(() => {
    const box = (selector) => {
      const rect = document.querySelector(selector).getBoundingClientRect();
      return { left: rect.left, right: rect.right, width: rect.width };
    };
    return {
      action: box(".action-panel"),
      updates: box("#updates-panel"),
      blackboard: box("#blackboard-panel"),
      labels: [...document.querySelectorAll(".step-label")].map((label) => Number.parseFloat(getComputedStyle(label).fontSize)),
      steps: [...document.querySelectorAll(".progress-step")].map((step) => ({
        current: step.getAttribute("aria-current") === "step",
        detail: getComputedStyle(step.querySelector(".step-detail")).display !== "none"
      })),
      fits: document.documentElement.scrollWidth <= window.innerWidth
    };
  });
}

function aligned(panel, action, width, name) {
  for (const edge of ["left", "right", "width"]) {
    const drift = Math.abs(panel[edge] - action[edge]);
    assert.ok(drift <= 0.5, `${name} ${edge} is ${drift.toFixed(2)}px from the action panel at ${width}px`);
  }
}

// The active view uses `display: contents` so its own children keep their
// place in `.setup`'s grid (see renderer.js); the inactive one is
// `display: none`. A `display: contents` element has no box of its own, so
// Playwright's isHidden()/isVisible() are not reliable here: read the
// computed style directly instead.
function viewDisplay(page, selector) {
  return page.locator(selector).evaluate((element) => getComputedStyle(element).display);
}

const server = await serveInstaller();
const INDEX = `http://127.0.0.1:${server.address().port}/renderer/index.html`;
const browser = await chromium.launch();
try {
  // Home carries the wizard's progress rail and action panel. Updates, the
  // Blackboard connection and the setup a person can change moved to
  // Settings, a second view reached through the app nav (D8, D9), so the two
  // are never on screen together.
  const page = await openSetup(browser, "darwin", CONFIGURED);
  assert.equal(await viewDisplay(page, "#settings-view"), "none", "Settings starts hidden; Home is the default view");
  assert.equal(await viewDisplay(page, "#home-view"), "contents", "Home keeps its children in the grid");

  const markLoaded = await page.locator(".brand-mark").evaluate((image) => image.complete && image.naturalWidth > 0);
  assert.equal(markLoaded, true, "the knot mark must load in the renderer");

  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    const measured = await measure(page);
    assert.equal(measured.steps.length, 3, `three stages must render at ${width}px`);
    for (const size of measured.labels) assert.ok(size >= 12, `a step label is ${size}px at ${width}px`);
    // Narrow widths keep the detail of the step the person is on; wider widths keep every detail.
    for (const step of measured.steps) assert.equal(step.detail, width > 720 || step.current, `step detail at ${width}px`);
    assert.equal(measured.steps.filter((step) => step.current).length, 1, `one current step at ${width}px`);
    assert.equal(measured.fits, true, `Home must not scroll sideways at ${width}px`);
    console.log(`${String(width).padStart(4)}px  home    action ${measured.action.left.toFixed(1)} to ${measured.action.right.toFixed(1)}  label ${Math.min(...measured.labels)}px`);
  }

  await page.click("#nav-settings");
  await page.waitForSelector("#updates-panel:not([hidden])");
  await page.waitForSelector("#blackboard-panel:not([hidden])");
  assert.equal(await viewDisplay(page, "#home-view"), "none", "Home is hidden while Settings is the active view");
  assert.equal(await viewDisplay(page, "#settings-view"), "contents", "Settings keeps its children in the grid");

  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    const measured = await measure(page);
    aligned(measured.updates, measured.blackboard, width, "the Updates panel against the Blackboard panel");
    assert.equal(measured.fits, true, `Settings must not scroll sideways at ${width}px`);
    console.log(`${String(width).padStart(4)}px  settings updates ${measured.updates.left.toFixed(1)} to ${measured.updates.right.toFixed(1)}  blackboard ${measured.blackboard.left.toFixed(1)} to ${measured.blackboard.right.toFixed(1)}`);
  }

  // #updates-actions lives on Settings, still the active view here.
  const updateAction = page.locator("#updates-actions [data-action]");
  await updateAction.focus();
  await page.evaluate(() => window.__morrowPublishUpdate({
    schema: "morrow.desktop-update.v1",
    revision: 1,
    status: "checking",
    currentVersion: "1.0.0",
    availableVersion: null,
    automatic: true,
    reason: null
  }));
  await page.waitForFunction(() => document.activeElement === document.querySelector("#updates-title"));
  assert.equal(await page.locator("#updates-actions [data-action]").count(), 0);
  console.log("focus   removed update action moves to the Updates heading");

  await page.click("#nav-home");
  await page.waitForSelector("#action-content:not([hidden])");

  const busy = await page.evaluate(() => {
    const setup = document.querySelector("#setup");
    const before = setup.getAttribute("aria-busy");
    setup.setAttribute("aria-busy", "true");
    const bar = getComputedStyle(document.querySelector(".action-panel"), "::after");
    const drawn = { content: bar.content, height: bar.height, animation: bar.animationName, cursor: getComputedStyle(setup).cursor };
    setup.setAttribute("aria-busy", before ?? "false");
    return drawn;
  });
  assert.equal(busy.content, '""', "the busy bar must render");
  assert.equal(busy.height, "3px");
  assert.equal(busy.animation, "working");
  assert.equal(busy.cursor, "progress");
  console.log(`busy    bar ${busy.height} ${busy.animation}, cursor ${busy.cursor}`);

  const disclosures = await openSetup(browser, "darwin", DISCLOSURES);
  for (const selector of [".advanced-assistants > summary", ".optional-setup > summary"]) {
    const summary = disclosures.locator(selector);
    await summary.focus();
    await disclosures.evaluate(() => {
      window.__morrowTestClock += 5_000;
      window.dispatchEvent(new Event("focus"));
    });
    await disclosures.waitForFunction((expected) => document.activeElement === document.querySelector(expected), selector);
  }
  console.log("focus   passive refresh restores both disclosure summaries");

  for (const [platform, shown, hidden] of [["darwin", "#macos-note", "#windows-note"], ["win32", "#windows-note", "#macos-note"]]) {
    const welcome = await openSetup(browser, platform, WELCOME);
    // The managed-device notes explain one problem, so the first view carries neither.
    assert.equal(await welcome.locator(shown).isVisible(), false, `${shown} must not render before its problem on ${platform}`);
    assert.equal(await welcome.locator(hidden).isVisible(), false, `${hidden} must not render on ${platform}`);
  }

  const actions = await openSetup(browser, "darwin", WELCOME);
  await actions.getByRole("button", { name: /ChatGPT/ }).click();
  await actions.getByRole("button", { name: "Set up ChatGPT" }).click();
  await actions.waitForFunction(() => window.__morrowInvocations.some(([method]) => method === "installer:install-assistant"));
  assert.deepEqual(
    await actions.evaluate(() => window.__morrowInvocations.find(([method]) => method === "installer:install-assistant")),
    ["installer:install-assistant", { assistantId: "codex" }]
  );
  console.log("actions delegated setup controls invoke their installer action");

  // The default Morrow window is 940px wide and can be dragged down to 320px.
  for (const width of [940, 320]) {
    const welcome = await openSetup(browser, "darwin", WELCOME);
    await welcome.setViewportSize({ width, height: 720 });
    const heading = await welcome.evaluate(() => {
      const title = document.querySelector("#page-title");
      const intro = document.querySelector(".page-heading");
      const copy = document.querySelector(".page-copy");
      const lineCount = (element) => Math.round(element.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(element).lineHeight));
      return {
        text: title.textContent,
        fits: title.scrollWidth <= title.clientWidth,
        lines: lineCount(title),
        introWidth: intro.getBoundingClientRect().width,
        copyWidth: copy.getBoundingClientRect().width,
        copyLines: lineCount(copy),
        copyWrap: getComputedStyle(copy).overflowWrap,
        sideways: document.documentElement.scrollWidth <= window.innerWidth
      };
    });
    assert.equal(heading.fits, true, `the setup heading must fit its box at ${width}px`);
    // Supporting text fills its box at every width, aligned with the heading
    // above it: no per-paragraph cap wraps it early (docs/brand/MORROW-BRAND.md).
    assert.ok(Math.abs(heading.copyWidth - heading.introWidth) <= 0.5, `the intro copy must fill its box at ${width}px, not stop at ${heading.copyWidth}px of ${heading.introWidth}px`);
    assert.equal(heading.copyWrap, "break-word", `ordinary intro prose must wrap at word boundaries at ${width}px`);
    assert.ok(heading.copyLines >= 1, `the intro copy must render at least one line at ${width}px`);
    assert.equal(heading.sideways, true, `the welcome screen must not scroll sideways at ${width}px`);
    console.log(`${String(width).padStart(4)}px  heading "${heading.text}" on ${heading.lines} line(s), intro on ${heading.copyLines} line(s)`);
  }

  // A long folder path wraps inside its row at the narrowest window instead of pushing it sideways.
  for (const [name, snapshot, view] of [["Bridge folder", ADD_BRIDGE, "home"], ["Materials folder", LONG_MATERIALS, "settings"]]) {
    const paths = await openSetup(browser, "darwin", snapshot);
    if (view === "settings") await paths.click("#nav-settings");
    for (const width of [940, 320]) {
      await paths.setViewportSize({ width, height: 900 });
      const row = await paths.evaluate((heading) => {
        const title = [...document.querySelectorAll(".materials-row h3")].find((element) => element.textContent === heading);
        const box = title.closest(".materials-row");
        const path = box.querySelector("p");
        const rowRect = box.getBoundingClientRect();
        const pathRect = path.getBoundingClientRect();
        return {
          text: path.textContent,
          wrap: getComputedStyle(path).overflowWrap,
          inside: pathRect.right <= rowRect.right + 0.5 && pathRect.width <= rowRect.width,
          rowInside: rowRect.right <= window.innerWidth + 0.5,
          sideways: document.documentElement.scrollWidth <= window.innerWidth
        };
      }, name);
      assert.match(row.text, /ExtremelyLongSyncedFolderName/, `${name} shows its path`);
      assert.equal(row.wrap, "anywhere", `the ${name} path may break anywhere at ${width}px`);
      assert.equal(row.inside, true, `the ${name} path stays inside its row at ${width}px`);
      assert.equal(row.rowInside, true, `the ${name} row stays inside the window at ${width}px`);
      assert.equal(row.sideways, true, `a long ${name} path must not scroll the window sideways at ${width}px`);
    }
  }
  console.log("paths   a long Bridge or Materials folder path wraps inside its row at 320px");

  // The three example requests share one layout at every width: the Copy
  // button sits at the right edge of each row beside its text, and only the
  // narrowest windows put every button under its text together.
  const examples = await openSetup(browser, "darwin", COURSE_CONNECTED);
  for (const width of WIDTHS) {
    await examples.setViewportSize({ width, height: 900 });
    const rows = await examples.evaluate(() => [...document.querySelectorAll(".prompt")].map((row) => {
      const box = row.getBoundingClientRect();
      const text = row.querySelector(".prompt-text").getBoundingClientRect();
      const button = row.querySelector("button").getBoundingClientRect();
      return { below: button.top >= text.bottom - 0.5, rightGap: box.right - button.right, textInside: text.right <= box.right + 0.5 };
    }));
    assert.equal(rows.length, 3, `three example requests at ${width}px`);
    const below = rows.map((row) => row.below);
    assert.ok(below.every((value) => value === below[0]), `the Copy buttons must share one placement at ${width}px, not ${JSON.stringify(below)}`);
    assert.equal(below[0], width <= 440, `the Copy buttons sit ${width <= 440 ? "under" : "beside"} their text at ${width}px`);
    if (!below[0]) {
      const gaps = rows.map((row) => row.rightGap);
      assert.ok(Math.max(...gaps) - Math.min(...gaps) <= 0.5, `the Copy buttons must share one right edge at ${width}px, not ${JSON.stringify(gaps)}`);
    }
    for (const row of rows) assert.equal(row.textInside, true, `an example request stays inside its row at ${width}px`);
    console.log(`${String(width).padStart(4)}px  examples Copy ${below[0] ? "under" : "beside"} every request`);
  }

  // Each status line keeps its label, its state word, and its button text
  // apart and inside the row, down to the 320px window minimum. This reads
  // the rendered text itself, not the boxes around it: a grid cell can shrink
  // to nothing while its text paints over the next cell.
  const unconfirmed = await openSetup(browser, "darwin", TWO_UNCONFIRMED);
  const evidence = path.resolve(ROOT, "../output/installer-layout");
  await mkdir(evidence, { recursive: true });
  for (const width of WIDTHS) {
    await unconfirmed.setViewportSize({ width, height: 900 });
    assert.equal(await unconfirmed.getByRole("heading", { name: "Quit and reopen your assistant.", exact: true }).isVisible(), true);
    assert.equal(await unconfirmed.getByRole("button", { name: "Check ChatGPT", exact: true }).isVisible(), true);
    assert.equal(await unconfirmed.locator(".home-status-row").count(), 0, "an unconfirmed assistant cannot show the ready status panel");
    assert.equal(await unconfirmed.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `unconfirmed setup fits at ${width}px`);
    if (width === 320) await unconfirmed.screenshot({ path: path.join(evidence, "unconfirmed-assistants-320.png"), fullPage: true });
  }
  console.log("restart two unconfirmed assistants require the current assistant's connection check");

  for (const [name, snapshot, word] of [["all confirmed", COURSE_CONNECTED, "Ready"]]) {
    const statusPage = await openSetup(browser, "darwin", snapshot);
    for (const width of [...WIDTHS, 390]) {
      await statusPage.setViewportSize({ width, height: 900 });
      const rows = await statusPage.evaluate(() => {
        const textRects = (element) => {
          const range = document.createRange();
          range.selectNodeContents(element);
          return [...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0)
            .map(({ left, right, top, bottom, width }) => ({ left, right, top, bottom, width }));
        };
        return [...document.querySelectorAll(".home-status-row")].map((row) => {
          const label = row.querySelector(".home-status-label");
          const stateWord = row.querySelector(".home-status-word");
          const button = row.querySelector("button");
          const box = row.getBoundingClientRect();
          return {
            label: label.textContent,
            word: stateWord.textContent,
            row: { left: box.left, right: box.right, top: box.top, bottom: box.bottom },
            texts: { label: textRects(label), word: textRects(stateWord), button: textRects(button) },
            labelFits: label.scrollWidth <= label.clientWidth + 0.5,
            wordFits: stateWord.scrollWidth <= stateWord.clientWidth + 0.5
          };
        });
      });
      const overlaps = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
      assert.deepEqual(rows.map((row) => row.label), ["Assistant", "Chrome", "Courses"], `${name}: three status lines at ${width}px`);
      assert.equal(rows[0].word, word, `${name}: the Assistant line says ${word} at ${width}px`);
      for (const row of rows) {
        const where = `${name}: the ${row.label} line at ${width}px`;
        for (const [part, rects] of Object.entries(row.texts)) {
          assert.ok(rects.length > 0, `${where} paints its ${part} text`);
          for (const rect of rects) {
            assert.ok(rect.left >= row.row.left - 0.5 && rect.right <= row.row.right + 0.5, `${where} keeps its ${part} text inside the row`);
            assert.ok(rect.top >= row.row.top - 0.5 && rect.bottom <= row.row.bottom + 0.5, `${where} keeps its ${part} text inside the row height`);
          }
        }
        for (const [first, second] of [["label", "word"], ["label", "button"], ["word", "button"]]) {
          for (const a of row.texts[first]) {
            for (const b of row.texts[second]) assert.equal(overlaps(a, b), false, `${where}: the ${first} and ${second} text overlap`);
          }
        }
        assert.equal(row.labelFits, true, `${where}: the label is wider than its box`);
        assert.equal(row.wordFits, true, `${where}: the state word is wider than its box`);
      }
      assert.equal(await statusPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, `${name}: status lines must not scroll sideways at ${width}px`);
      const narrowest = Math.min(...rows.flatMap((row) => row.texts.label.map((rect) => rect.width)));
      console.log(`${String(width).padStart(4)}px  status   ${name}: label, word, and button text apart; narrowest label text ${narrowest.toFixed(1)}px`);
    }
  }

  // A Copy button says Copied for about 2 seconds, and a screen reader hears it once.
  const copying = await openSetup(browser, "darwin", COURSE_CONNECTED);
  const copyButton = copying.locator('[data-action="copy-example-prompt"]').first();
  const prompt = await copyButton.getAttribute("data-prompt");
  await copyButton.click();
  await copying.waitForFunction((text) => [...document.querySelectorAll('[data-action="copy-example-prompt"]')]
    .find((button) => button.dataset.prompt === text)?.textContent === "Copied", prompt);
  assert.deepEqual(
    await copying.evaluate(() => window.__morrowInvocations.find(([method]) => method === "installer:copy-to-clipboard")),
    ["installer:copy-to-clipboard", { text: prompt }]
  );
  const live = await copying.locator("#copy-status").evaluate((element) => ({ text: element.textContent, live: element.getAttribute("aria-live"), role: element.getAttribute("role") }));
  assert.deepEqual(live, { text: "Copied to the clipboard.", live: "polite", role: "status" });
  assert.equal(await copying.locator('[data-action="copy-example-prompt"]').nth(1).textContent(), "Copy", "only the chosen button says Copied");
  const copiedAt = Date.now();
  await copying.waitForFunction((text) => [...document.querySelectorAll('[data-action="copy-example-prompt"]')]
    .find((button) => button.dataset.prompt === text)?.textContent === "Copy", prompt, { timeout: 5_000 });
  const shownFor = Date.now() - copiedAt;
  assert.ok(shownFor >= 1_500 && shownFor <= 3_500, `Copied showed for ${shownFor}ms`);
  assert.equal(await copying.locator("#copy-status").textContent(), "");
  console.log(`copy    the chosen Copy button said Copied for ${shownFor}ms and announced it once`);

  // A step started on Settings that fails shows its problem on Settings, in
  // the same column as the Settings panels, at the default and narrowest window.
  const refusal = { code: "assistant_config_busy", message: "The assistant is using its settings file.", recovery: "Quit the assistant, then try again. Morrow changed nothing." };
  for (const width of [940, 320]) {
    const settings = await openSetup(browser, "darwin", COURSE_CONNECTED, { "installer:remove-assistant": refusal });
    await settings.setViewportSize({ width, height: 720 });
    await settings.click("#nav-settings");
    await settings.click('[data-action="remove-assistant"]');
    await settings.click('[data-action="remove-assistant"][data-confirm="true"]');
    await settings.waitForSelector("#problem:not([hidden])");
    const shown = await settings.evaluate(() => {
      const problem = document.querySelector("#problem").getBoundingClientRect();
      const panel = document.querySelector("#updates-panel").getBoundingClientRect();
      return {
        text: document.querySelector("#problem").textContent,
        width: problem.width,
        height: problem.height,
        inView: problem.top >= 0 && problem.bottom <= window.innerHeight,
        left: Math.abs(problem.left - panel.left),
        right: Math.abs(problem.right - panel.right),
        sideways: document.documentElement.scrollWidth <= window.innerWidth
      };
    });
    assert.match(shown.text, /The assistant is using its settings file\./);
    assert.ok(shown.width > 0 && shown.height > 0, `the Settings problem must render at ${width}px, not in a ${shown.width}x${shown.height} box`);
    assert.equal(shown.inView, true, `the Settings problem must be in view at ${width}px`);
    assert.ok(shown.left <= 0.5 && shown.right <= 0.5, `the Settings problem must share the Settings panels' edges at ${width}px`);
    assert.equal(shown.sideways, true, `the Settings problem must not scroll the window sideways at ${width}px`);
    await settings.click("#nav-home");
    const onHome = await settings.evaluate(() => document.querySelector("#problem").getBoundingClientRect().height);
    assert.ok(onHome > 0, `the problem stays in view after returning Home at ${width}px`);
    console.log(`${String(width).padStart(4)}px  problem  a failed Settings step shows its problem on Settings (${shown.width.toFixed(0)}x${shown.height.toFixed(0)})`);
  }

  const unknown = await openSetup(browser, undefined, WELCOME);
  assert.equal(await unknown.locator("#windows-note").isVisible(), false);
  assert.equal(await unknown.locator("#macos-note").isVisible(), false);
  console.log("notes   macOS on darwin, Windows on win32, neither when the platform is unknown");
} finally {
  await browser.close();
  server.close();
}

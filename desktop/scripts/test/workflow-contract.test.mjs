import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const desktopRoot = fileURLToPath(new URL("../../", import.meta.url));
const repositoryRoot = join(desktopRoot, "..");
const workflowsRoot = join(repositoryRoot, ".github", "workflows");
const ciPath = join(workflowsRoot, "ci.yml");
const releasePath = join(workflowsRoot, "desktop-release.yml");
const ci = readFileSync(ciPath, "utf8");
const release = readFileSync(releasePath, "utf8");

/** The `jobs:` mapping, keyed by job id. Job ids are the only keys at two spaces of indentation. */
function jobs(workflow) {
  const lines = workflow.split("\n");
  const found = new Map();
  let current = null;
  for (let index = lines.indexOf("jobs:") + 1; index > 0 && index < lines.length; index += 1) {
    const line = lines[index];
    if (/^\S/.test(line)) break;
    const header = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (header) {
      current = header[1];
      found.set(current, []);
    } else if (current) found.get(current).push(line);
  }
  return new Map([...found].map(([id, body]) => [id, body.join("\n")]));
}

/** The steps of one job, each from its six-space list marker to the next one. */
function steps(job) {
  const blocks = [];
  let current = null;
  for (const line of job.split("\n")) {
    if (/^ {6}- \S/.test(line)) {
      if (current) blocks.push(current.join("\n"));
      current = [line];
    } else if (current) current.push(line);
  }
  if (current) blocks.push(current.join("\n"));
  return blocks;
}

const ciJobs = jobs(ci);
const windows = ciJobs.get("check-desktop-windows");
const windowsBoot = ciJobs.get("check-desktop-windows-boot");
const HYGIENE_KEY = "MORROW_HYGIENE_HMAC_KEY: ${{ secrets.MORROW_HYGIENE_HMAC_KEY }}";
const HYGIENE_EXPECTED = "MORROW_HYGIENE_KEY_EXPECTED: ${{ github.event_name != 'pull_request' || (github.event.pull_request.head.repo.full_name == github.repository && github.actor != 'dependabot[bot]') }}";

/**
 * The real Electron boot must run on every platform the desktop suite claims,
 * so a stub-only test cannot stay green while the real main, preload, and
 * renderer fail to open a window.
 */
test("Linux, Windows, and macOS each boot the built Electron app", () => {
  const bootJobs = [
    {
      name: "Linux",
      runner: /^ {4}runs-on: ubuntu-latest$/m,
      command: /^ {8}run: xvfb-run -a node installer\/test\/electron-boot\.e2e\.mjs$/m
    },
    {
      name: "Windows",
      runner: /^ {4}runs-on: windows-2022$/m,
      command: /^ {8}run: node installer\/test\/electron-boot\.e2e\.mjs$/m
    },
    {
      name: "macOS",
      runner: /^ {4}runs-on: macos-15$/m,
      command: /^ {8}run: node installer\/test\/electron-boot\.e2e\.mjs$/m
    }
  ];
  for (const { name, runner, command } of bootJobs) {
    const matching = [...ciJobs].filter(([, body]) => runner.test(body) && command.test(body));
    assert.equal(matching.length, 1, `ci.yml must run the Electron boot on exactly one ${name} job`);
    const [, body] = matching[0];
    assert.match(body, /MORROW_ELECTRON_BOOT_ARTIFACTS:/, `${name} must write the boot screenshots to a known directory`);
    assert.ok(body.includes("desktop/output/electron-boot"), `${name} must upload the boot screenshots`);
    assert.match(body, /uses: actions\/upload-artifact@/, `${name} must retain the boot screenshots`);
  }
});

/**
 * The tests that read Windows paths and ACLs only prove anything on Windows,
 * so the Windows job must run the updater harness and the client-config suite
 * that own those branches.
 */
test("the Windows boot job runs the updater harness, client-config, and private access tests", () => {
  assert.ok(windows, "ci.yml must declare the check-desktop-windows job");
  assert.ok(windowsBoot, "ci.yml must declare the check-desktop-windows-boot job");
  for (const [label, fragment] of [
    ["the updater harness", "pnpm test:desktop:update"],
    ["the client-config suite", "pnpm --dir packages/client-config exec vitest run test/client-config.test.ts"],
    ["the Windows private access test", "node --test installer/test/private-access-windows.test.mjs"]
  ]) {
    assert.ok(windowsBoot.includes(fragment), `check-desktop-windows-boot must run ${label}`);
    assert.ok(!windows.includes(fragment), `check-desktop-windows must not also run ${label}`);
  }
  assert.ok(windowsBoot.indexOf("pnpm build") < windowsBoot.indexOf("pnpm test:desktop:update"),
    "the updater harness must run after the workspace builds");
  assert.match(windows, /^ {4}timeout-minutes: 45$/m);
  assert.match(windowsBoot, /^ {4}timeout-minutes: 30$/m);
  assert.ok((ciJobs.get("check") || "").includes("check-desktop-windows-boot"),
    "the required check must aggregate check-desktop-windows-boot");
});

/**
 * The keyed HMAC hygiene gate needs the repository secret and the expected
 * flag on the three steps that run the gate. A fork or Dependabot pull request
 * has no secret, so the expected flag is false and the gate skips instead of
 * failing on an unkeyed run.
 */
test("exactly the three hygiene gate steps bind the key and its expected flag", () => {
  const expected = [
    ["check-repository", "node --test desktop/scripts/test/"],
    ["check-desktop", "pnpm check"],
    ["check-muse", "python -m pytest -q"]
  ];
  let bound = 0;
  for (const [id, job] of ciJobs) {
    for (const step of steps(job)) {
      if (!step.includes("MORROW_HYGIENE_HMAC_KEY")) continue;
      bound += 1;
      const gate = expected.find(([gateJob, command]) => gateJob === id && step.includes(command));
      assert.ok(gate, `ci.yml ${id} must not bind MORROW_HYGIENE_HMAC_KEY outside the hygiene gates`);
      assert.ok(step.includes(HYGIENE_EXPECTED), `ci.yml ${id} step "${gate[1]}" must bind MORROW_HYGIENE_KEY_EXPECTED`);
    }
  }
  assert.equal(bound, expected.length, "ci.yml must bind the hygiene key on exactly the three gate steps");
});

/**
 * The boot job must never take the installer smoke shortcut. Test mode forces
 * a throwaway root and hides the real profile path, so no workflow may set it.
 */
test("no workflow sets MORROW_INSTALLER_TEST_MODE", () => {
  for (const file of readdirSync(workflowsRoot).filter((name) => /\.ya?ml$/.test(name)).sort()) {
    const workflow = readFileSync(join(workflowsRoot, file), "utf8");
    assert.doesNotMatch(workflow, /MORROW_INSTALLER_TEST_MODE/, `${file} must not set MORROW_INSTALLER_TEST_MODE`);
  }
});

/**
 * The unsigned packaged smoke has to run without a person dispatching it, or a
 * packaging regression waits for a maintainer to notice.
 */
test("the packaged installer smoke runs nightly and on v tags while signing stays manual", () => {
  const header = release.slice(0, release.search(/^permissions:/m));
  assert.match(header, /^ {2}push:$/m, "desktop-release.yml must run on a tag push");
  assert.match(header, /^ {4}tags: \["v\*"\]$/m, "desktop-release.yml must run on v* tags");
  assert.match(header, /^ {2}schedule:$/m, "desktop-release.yml must run on a schedule");
  assert.match(header, /^ {4}- cron: "[^"]+"$/m, "desktop-release.yml must name its nightly cron");
  assert.match(release, /^ {2}workflow_dispatch:$/m, "signing must stay a manual dispatch");
  assert.match(release, /if: \$\{\{ inputs\.signed_windows \}\}/);
  assert.match(release, /if: \$\{\{ inputs\.signed_mac \}\}/);
  assert.match(release, /^concurrency:\n {2}group: \S+\n {2}cancel-in-progress: false$/m,
    "desktop-release.yml must serialize tag and nightly package runs");
  assert.equal((release.match(/if: github\.event_name != 'schedule'/g) || []).length, 2,
    "both signing preflights must skip the nightly schedule");
});

import assert from "node:assert/strict";
import { copyFile, mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { fileURLToPath } from "node:url";
import { INSTALLER_RUNTIME_FILES } from "../../scripts/package-mcp-bundle.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHARED = path.join(HERE, "..", "shared");

test("the staged installer runtime lists every file the monitor loads", () => {
  assert.deepEqual(
    [...INSTALLER_RUNTIME_FILES].sort(),
    ["atomic-file.cjs", "process-lifetime.cjs", "runtime-monitor.mjs"]
  );
});

test("the monitor loads from a standalone payload with only the staged installer files", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "morrow-installer-payload-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const file of INSTALLER_RUNTIME_FILES) {
    await copyFile(path.join(SHARED, file), path.join(directory, file));
  }
  // Prove the copy is isolated: nothing else is in the folder.
  assert.deepEqual((await readdir(directory)).sort(), [...INSTALLER_RUNTIME_FILES].sort());
  const monitor = await import(pathToFileURL(path.join(directory, "runtime-monitor.mjs")).href);
  assert.equal(typeof monitor.createRuntimeMonitor, "function");
});

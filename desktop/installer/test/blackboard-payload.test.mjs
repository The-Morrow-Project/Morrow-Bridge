import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { BLACKBOARD_ENABLED } from "../shared/contract.cjs";
import { PAYLOAD_PACKAGE_DIRECTORIES } from "../../scripts/package-mcp-bundle.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BLACKBOARD = "blackboard-learn-api";

test("Blackboard stays off in the UI and IPC until the shared flag is on", () => {
  assert.equal(BLACKBOARD_ENABLED, false);
});

test("the signed payload always carries the package the gateway imports at load time", () => {
  // The gateway statically imports @morrow/blackboard-learn-api. Removing the
  // package from the payload would fail startup, so the feature stays off
  // through the IPC and UI flags instead.
  assert.equal(PAYLOAD_PACKAGE_DIRECTORIES.includes(BLACKBOARD), true);
  const runtime = readFileSync(path.join(HERE, "..", "..", "packages", "mcp-server", "src", "runtime.ts"), "utf8");
  assert.match(runtime, /from "@morrow\/blackboard-learn-api"/, "the gateway still imports the Blackboard package");
});

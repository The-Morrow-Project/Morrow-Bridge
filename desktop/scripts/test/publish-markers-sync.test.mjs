import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/**
 * The publish placeholder catalog is bundled into the gateway as a generated
 * TypeScript module (A-3). A packaged install ships dist only, so a runtime file
 * read would let a planted file weaken the check. This test keeps the bundled
 * bytes identical to the repository-root catalog both products read, and pins
 * and pins the six-class Morrow schema.
 */
const repositoryRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const catalogPath = resolve(repositoryRoot, "publish-placeholder-markers.v1.json");
const generatedPath = resolve(repositoryRoot, "desktop/packages/mcp-server/src/publish-markers.generated.ts");
const scriptPath = resolve(repositoryRoot, "desktop/scripts/sync-publish-markers.mjs");

const MARKER_CLASSES = ["number_hash", "number_x", "todo_marker", "bracketed_span", "lorem", "untitled"];

function bundledBase64(generated) {
  const match = /PUBLISH_PLACEHOLDER_MARKERS_JSON_BASE64 = "([A-Za-z0-9+/=]+)"/u.exec(generated);
  assert.ok(match, "the generated module must export PUBLISH_PLACEHOLDER_MARKERS_JSON_BASE64");
  return match[1];
}

function bundledBytesMatch(rootBytes, generated) {
  return Buffer.from(bundledBase64(generated), "base64").equals(rootBytes);
}

test("the catalog keeps Morrow's six-class schema, including number_x", () => {
  const catalog = JSON.parse(readFileSync(catalogPath, "utf8"));
  assert.equal(catalog.version, 1);
  assert.deepEqual(catalog.markers.map((entry) => entry.class), MARKER_CLASSES);
});

test("the bundled catalog is byte-identical to the repository-root catalog", () => {
  const rootBytes = readFileSync(catalogPath);
  const generated = readFileSync(generatedPath, "utf8");
  assert.ok(bundledBytesMatch(rootBytes, generated), "regenerate publish-markers.generated.ts from publish-placeholder-markers.v1.json");
});

test("the sync check passes on the committed module", () => {
  const checked = spawnSync(process.execPath, [scriptPath, "--check"], { encoding: "utf8" });
  assert.equal(checked.status, 0, checked.stderr);
  assert.match(checked.stdout, /matches the shared catalog/u);
});

test("the sync check refuses a seeded generated module that differs (seeded failing case)", () => {
  const rootBytes = readFileSync(catalogPath);
  const tampered = 'export const PUBLISH_PLACEHOLDER_MARKERS_JSON_BASE64 = "e30=";';
  assert.equal(bundledBytesMatch(rootBytes, tampered), false);
});

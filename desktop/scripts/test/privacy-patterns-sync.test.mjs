import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

/**
 * The structured-identifier catalog is bundled into gateway-core as a generated
 * TypeScript module. A packaged install ships dist only, so a runtime file read
 * would either fail egress or let a planted file weaken masking. This test keeps
 * the bundled bytes identical to the repository-root catalog both products read.
 */
const repositoryRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const catalogPath = resolve(repositoryRoot, "privacy-patterns.v1.json");
const generatedPath = resolve(repositoryRoot, "desktop/packages/gateway-core/src/privacy-patterns.generated.ts");
const loaderPath = resolve(repositoryRoot, "desktop/packages/gateway-core/src/privacy-patterns.ts");

function bundledBase64(generated) {
  const match = /PRIVACY_PATTERNS_JSON_BASE64 = "([A-Za-z0-9+/=]+)"/u.exec(generated);
  assert.ok(match, "the generated module must export PRIVACY_PATTERNS_JSON_BASE64");
  return match[1];
}

function catalogBytesMatch(rootBytes, generated) {
  return Buffer.from(bundledBase64(generated), "base64").equals(rootBytes);
}

test("the bundled catalog is byte-identical to the repository-root catalog", () => {
  const rootBytes = readFileSync(catalogPath);
  const generated = readFileSync(generatedPath, "utf8");
  assert.equal(Buffer.from(bundledBase64(generated), "base64").toString("base64"), rootBytes.toString("base64"),
    "regenerate privacy-patterns.generated.ts from privacy-patterns.v1.json");
  assert.ok(catalogBytesMatch(rootBytes, generated));
});

test("the loader reads only the bundled module, never the filesystem or an environment override", () => {
  const loader = readFileSync(loaderPath, "utf8");
  assert.doesNotMatch(loader, /process\.env/u);
  assert.doesNotMatch(loader, /\breadFileSync\b|\bexistsSync\b/u);
  assert.doesNotMatch(loader, /privacyPatternsPath|searchDirectories/u);
  assert.match(loader, /privacy-patterns\.generated\.js/u);
});

test("the sync check refuses a seeded generated module that differs", () => {
  const rootBytes = readFileSync(catalogPath);
  const tampered = 'export const PRIVACY_PATTERNS_JSON_BASE64 = "e30=";';
  assert.equal(catalogBytesMatch(rootBytes, tampered), false);
});

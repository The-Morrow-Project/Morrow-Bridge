import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ts from "@typescript/typescript6";

/**
 * Two static rules close the classes this campaign fixes on the desktop side.
 *
 * NO-WHOLE-WITHHOLD refuses an egress catch that returns a whole-result failure
 * without a plain-scrub fallback for teaching-content reads. NO-RESULT-CAP
 * refuses a text bound that throws instead of splitting the reading. Each rule
 * is proven by a seeded failing case.
 */
const repositoryRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const runtimePath = resolve(repositoryRoot, "desktop/packages/mcp-server/src/runtime.ts");
const sourcePrivacyPath = resolve(repositoryRoot, "desktop/packages/gateway-core/src/source-mcp-privacy.ts");
const privacyPath = resolve(repositoryRoot, "desktop/packages/gateway-core/src/privacy.ts");

const WHOLE_RESULT_RETURN = /return\s+(?:failure\(\)|this\.privacyFailure\(|privacyError\(|sourceOperationFailure\()/u;
const FALLBACK_MARKER = /(?:stagedEgressPrivacy|plainScrubEgress|plainScrubEgressResult|annotateNamesMayNotBeMasked|isTeachingContentRead|scopedNativeEgress)/u;

function parse(source, label) {
  return ts.createSourceFile(label, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

function namedFunctions(sourceFile, names) {
  const found = [];
  const visit = (node) => {
    const named = ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isFunctionExpression(node);
    if (named && node.name && ts.isIdentifier(node.name) && names.has(node.name.text)) {
      found.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

function catchClauses(node) {
  const found = [];
  const visit = (child) => {
    if (ts.isCatchClause(child)) found.push(child);
    ts.forEachChild(child, visit);
  };
  visit(node);
  return found;
}

function wholeWithholdFindings(source, label, names) {
  const sourceFile = parse(source, label);
  const findings = [];
  for (const fn of namedFunctions(sourceFile, names)) {
    const body = fn.getText(sourceFile);
    if (FALLBACK_MARKER.test(body)) continue;
    for (const clause of catchClauses(fn)) {
      const text = clause.getText(sourceFile);
      if (WHOLE_RESULT_RETURN.test(text)) {
        const position = sourceFile.getLineAndCharacterOfPosition(clause.getStart(sourceFile));
        findings.push(`${label}:${position.line + 1} ${fn.name.text} catch withholds without a plain-scrub fallback`);
      }
    }
  }
  return findings;
}

function resultCapFindings(source, label) {
  const sourceFile = parse(source, label);
  const findings = [];
  for (const name of ["projectContent", "projectOutput"]) {
    const matches = namedFunctions(sourceFile, new Set([name]));
    if (matches.length === 0) continue;
    for (const fn of matches) {
      const body = fn.getText(sourceFile);
      if (name === "projectContent" && /privacy_byte_limit_exceeded/u.test(body) && !/splitTextByBytes/u.test(body)) {
        findings.push(`${label} ${name} refuses a text block instead of splitting it`);
      }
      if (name === "projectOutput" && /privacy_byte_limit_exceeded/u.test(body)) {
        findings.push(`${label} ${name} refuses the whole result on a byte bound`);
      }
    }
  }
  return findings;
}

test("NO-WHOLE-WITHHOLD passes the real egress functions", () => {
  const findings = [
    ...wholeWithholdFindings(readFileSync(sourcePrivacyPath, "utf8"), "source-mcp-privacy.ts", new Set(["invoke"])),
    ...wholeWithholdFindings(readFileSync(runtimePath, "utf8"), "runtime.ts", new Set(["publicSourceResult", "scopedNativeEgress", "redactMcpEgress"])),
  ];
  assert.deepEqual(findings, [], findings.join("\n"));
});

test("NO-WHOLE-WITHHOLD refuses a seeded catch with no fallback", () => {
  const seeded = [
    "class Probe {",
    "  async invoke(handler) {",
    "    try { return await handler(); }",
    "    catch { return failure(); }",
    "  }",
    "}",
  ].join("\n");
  assert.deepEqual(wholeWithholdFindings(seeded, "seeded.ts", new Set(["invoke"])), [
    "seeded.ts:4 invoke catch withholds without a plain-scrub fallback",
  ]);
});

test("NO-RESULT-CAP passes the real projection functions", () => {
  const privacy = readFileSync(privacyPath, "utf8");
  assert.match(privacy, /MAX_SERIALIZED_RESULT_BYTES/u);
  assert.deepEqual(resultCapFindings(privacy, "privacy.ts"), []);
});

test("NO-RESULT-CAP refuses a seeded text block throw", () => {
  const seeded = [
    "function projectContent(text, descriptor) {",
    "  if (Buffer.byteLength(text, 'utf8') > descriptor.maxBytes) {",
    "    throw new Error('privacy_byte_limit_exceeded');",
    "  }",
    "}",
  ].join("\n");
  assert.deepEqual(resultCapFindings(seeded, "seeded.ts"), [
    "seeded.ts projectContent refuses a text block instead of splitting it",
  ]);
});

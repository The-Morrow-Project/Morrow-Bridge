"use strict";

/**
 * The source contract for file publication. Every whole-file write, rename, or
 * copy in the installer and its shared modules goes through atomic-file.cjs,
 * so a new raw publication cannot quietly reintroduce the Windows failures the
 * one writer removes. There is no call-site allowlist: the only exemption is
 * the owner module itself.
 */

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const INSTALLER = path.resolve(__dirname, "..");
const SHARED = path.join(INSTALLER, "shared");
const OWNER = path.join(SHARED, "atomic-file.cjs");

const FORBIDDEN = [
  /\bfs\s*(?:\.\s*promises\s*)?\.\s*(?:renameSync|rename|copyFileSync|copyFile)\s*\(/g,
  /\bfs\s*(?:\.\s*promises\s*)?\.\s*writeFile\s*\(/g,
  /(?<!\.)\b(?:renameSync|rename|copyFile)\s*\(/g,
  /(?<!\.)\bwriteFile\s*\(/g
];

// A raw `fs.writeFile` is allowed only when its first argument names a
// temporary path the module publishes from later. Anything else is a write to
// a final path and belongs to atomic-file.cjs.
const TEMPORARY_ARGUMENT = /(?:^|[^\w])(?:temporary|temp|incoming|staging|stage)\b|\.tmp\b|\.tmp[-.]/i;

function sourceFiles() {
  const files = [path.join(INSTALLER, "main.cjs")];
  const walk = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(?:cjs|mjs)$/.test(entry.name)) files.push(full);
    }
  };
  walk(SHARED);
  return files.filter((file) => file !== OWNER);
}

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ""))
    .replace(/\/\/[^\n]*/g, "");
}

function lineAt(source, index) {
  return source.slice(0, index).split("\n").length;
}

function violationsIn(file) {
  const source = stripComments(fs.readFileSync(file, "utf8"));
  const found = [];
  const seen = new Set();
  for (const pattern of FORBIDDEN) {
    pattern.lastIndex = 0;
    for (const match of source.matchAll(pattern)) {
      const index = match.index;
      if (seen.has(index)) continue;
      if (/\bwriteFile\s*\($/.test(match[0])) {
        const rest = source.slice(index + match[0].length);
        const comma = rest.indexOf(",");
        const firstArgument = (comma === -1 ? rest.slice(0, 160) : rest.slice(0, comma));
        if (TEMPORARY_ARGUMENT.test(firstArgument)) { seen.add(index); continue; }
      }
      seen.add(index);
      found.push(`${path.relative(INSTALLER, file)}:${lineAt(source, index)}: ${match[0].trim()}`);
    }
  }
  return found;
}

test("every installer publication goes through atomic-file.cjs", () => {
  const found = sourceFiles().flatMap(violationsIn);
  assert.deepEqual(found, [], "raw file publication outside atomic-file.cjs");
});

test("no production module imports the removed restoreConfiguration", () => {
  const found = sourceFiles().filter((file) => {
    const source = fs.readFileSync(file, "utf8");
    return /\brestoreConfiguration\b/.test(source);
  }).map((file) => path.relative(INSTALLER, file));
  assert.deepEqual(found, [], "a removed non-atomic restore path is still referenced");
});

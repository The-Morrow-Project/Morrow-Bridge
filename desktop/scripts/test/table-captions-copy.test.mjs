import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext, runInThisContext } from "node:vm";

/**
 * A-1 runs the table caption rule twice: in the gateway module and inline in the
 * extension, because a guarded patch builds its whole body at send time. The two
 * copies must agree on every case, or a preview and a send would differ. This
 * test slices the inline copy out of the shipped classic script and compares it
 * with the built gateway module.
 */
const SOURCE = readFileSync(new URL("../../connector/extension/src/canvas-content.js", import.meta.url), "utf8");
const ENTITIES_SOURCE = readFileSync(new URL("../../packages/mcp-server/src/html5-entities.ts", import.meta.url), "utf8");
const built = await import("../../packages/mcp-server/dist/table-captions.js");

function packedEntityString(text, constName) {
  const start = text.indexOf(`const ${constName} = [`);
  assert.ok(start >= 0, `${constName} present`);
  const end = text.indexOf("].join(\"\");", start);
  assert.ok(end > start, `${constName} terminator present`);
  return runInNewContext(`[${text.slice(text.indexOf("[", start) + 1, end)}].join("")`, {}, { filename: `${constName}.js` });
}

const START = "  /* BEGIN TABLE CAPTIONS */";
const END = "  /* END TABLE CAPTIONS */";

function inlineCaptions() {
  const start = SOURCE.indexOf(START);
  const end = SOURCE.indexOf(END, start);
  assert.ok(start >= 0 && end > start, "canvas-content.js still carries the table caption block");
  assert.equal(SOURCE.indexOf(START, start + START.length), -1, "exactly one inline table caption block");
  runInThisContext(`${SOURCE.slice(start, end + END.length)}\nglobalThis.__tableCaptions = tableCaptions;`, { filename: "canvas-table-captions.js" });
  return globalThis.__tableCaptions;
}

const inline = inlineCaptions();

const headerTable = (headers) => `<table><thead><tr>${headers.map((header) => `<th>${header}</th>`).join("")}</tr></thead><tbody><tr><td>one</td></tr></tbody></table>`;
const schedule = headerTable(["Week", "Topic", "Due"]);
const nested = "<table><tr><th>Outer</th></tr><tr><td><table><tr><th>Inner</th></tr></table></td></tr></table>";

const cases = [
  [schedule],
  [schedule, schedule],
  [`${schedule}${schedule}`, schedule],
  [`<h3>Cell Transport</h3><table><tr><td>one</td></tr></table>`],
  [`<h2>Old</h2><h2>New</h2><table><tr><td>one</td></tr></table>`],
  [`<table role="presentation"><tr><th>Week</th></tr></table>`],
  [`<table role="none"><tr><th>Week</th></tr></table>`],
  [`<table aria-label="Grid"><tr><th>Week</th></tr></table>`],
  [`<table aria-label=""><tr><th>Week</th></tr></table>`],
  [`<table><caption>Already named</caption><tr><th>Week</th></tr></table>`],
  [nested],
  [`<table><tr><th scope="row">Monday</th><th>Topic</th></tr></table>`],
  [`<h4>Schedule</h4><table><tr><th scope="rowgroup">Monday</th></tr></table>`],
  [`<table summary="Enrollment by week"><tr><td>one</td></tr></table>`],
  [headerTable(["Cells &amp; Tissues"])],
  [headerTable(["One", "Two", "Three", "Four", "Five"])],
  [`<table class="grid" data-school="north"><tr><th>Week</th></tr></table>`],
  [`<table><tr><td>one</td></tr></table>`],
  [`<p>No tables here.</p>`],
  [`${schedule}<p>Middle</p>${nested}`],
  [headerTable(["Ana Ruiz"])],
  [`<table><tr><th>Week</th><th>Week</th><th>Topic</th></tr></table>`],
  [`<table><tr><th></th><th>Topic</th></tr></table>`],
  [`<table><tr><th><strong>Week</strong></th></tr></table>`],
  [`<table><tr><td><table><tr><td>Nested only</td></tr></table></td></tr></table>`],
  [`<table><tr><th>\nWeek\n</th><th>Topic</th></tr></table>`],
  [`<table><tr><th>\nSummary\n</th></tr></table>`],
  [`<h3>\nCell\nTransport\n</h3><table><tr><td>one</td></tr></table>`],
  [headerTable(["Caf&eacute;", "&Eacute;tat", "A&hellip;B", "x &notin; S"])],
  [headerTable(["A&nbsp;B", "A &gt; B"])],
  [headerTable(["&Afr; space", "&#x1D504; hex", "&notin member", "&copy2024"])],
  [headerTable(["Gar&scirc;on"])],
  [`<table summary='Enrollment by week'><tr><td>one</td></tr></table>`],
  [`<h4>Schedule</h4><table><tr><th scope=rowgroup>Monday</th></tr></table>`],
];

function evalInlineSource(inlineBlock) {
  const sandbox = {};
  runInNewContext(`${inlineBlock}\nthis.tableCaptions = tableCaptions;`, sandbox, { filename: "canvas-table-captions-mutated.js" });
  return sandbox.tableCaptions;
}

test("the inline copy and the built module agree on every case", () => {
  for (const [body, previous] of cases) {
    assert.deepEqual(inline(body, previous), built.ensureTableCaptions(body, previous), `${JSON.stringify(body)} previous=${JSON.stringify(previous)}`);
  }
});

test("the inline copy and the built module agree on the learner label skip", () => {
  const body = headerTable(["Ana Ruiz"]);
  const options = { skipCaption: (text) => text === "Ana Ruiz" };
  assert.deepEqual(inline(body, undefined, options), built.ensureTableCaptions(body, undefined, options));
});

test("the inline copy matches the built module byte for byte on caption text", () => {
  const body = headerTable(["Week", "Topic", "Due"]);
  assert.equal(inline(body).body, built.ensureTableCaptions(body).body);
});

test("both copies carry byte-identical HTML5 entity tables and decode all 2,231 entities alike", () => {
  const gatewayPacked = packedEntityString(ENTITIES_SOURCE, "PACKED_HTML5_ENTITIES");
  const extensionPacked = packedEntityString(SOURCE, "TABLE_CAPTION_PACKED_ENTITIES");
  assert.equal(extensionPacked, gatewayPacked);
  const entries = gatewayPacked.split(";");
  assert.equal(entries.length, 2125);
  let legacyCount = 0;
  for (const entry of entries) {
    const sep = entry.indexOf(":");
    const isLegacy = entry.charCodeAt(0) === 42;
    const name = isLegacy ? entry.slice(1, sep) : entry.slice(0, sep);
    const strictBody = headerTable([`x &${name}; y`]);
    assert.deepEqual(inline(strictBody), built.ensureTableCaptions(strictBody), `strict entity &${name};`);
    if (isLegacy) {
      legacyCount += 1;
      const legacyBody = headerTable([`x &${name} y`]);
      assert.deepEqual(inline(legacyBody), built.ensureTableCaptions(legacyBody), `legacy entity &${name}`);
    }
  }
  assert.equal(legacyCount, 106);
  assert.equal(entries.length + legacyCount, 2231);
});

test("the parity guard bites when the sliced inline source is mutated (seeded failing case)", () => {
  const start = SOURCE.indexOf(START);
  const end = SOURCE.indexOf(END, start);
  const block = SOURCE.slice(start, end + END.length);

  const withoutDotall = block.replace("/<th\\b([^>]*)>(.*?)<\\/th\\s*>/gis", "/<th\\b([^>]*)>(.*?)<\\/th\\s*>/gi");
  assert.notEqual(withoutDotall, block, "seeded mutation dropped DOTALL on th regex");
  const mutDotall = evalInlineSource(withoutDotall);
  const multiline = "<table><tr><th>\nWeek\n</th><th>Topic</th></tr></table>";
  assert.notDeepEqual(mutDotall(multiline), built.ensureTableCaptions(multiline));

  const withoutGtEscape = block.replace('.replaceAll(">", "&gt;")', "");
  assert.notEqual(withoutGtEscape, block, "seeded mutation dropped > escape");
  const mutGt = evalInlineSource(withoutGtEscape);
  const gtCase = headerTable(["A &gt; B"]);
  assert.notDeepEqual(mutGt(gtCase), built.ensureTableCaptions(gtCase));

  const withoutEacute = block.replace("*eacute:e9", "*eacute_disabled:e9");
  assert.notEqual(withoutEacute, block, "seeded mutation broke &eacute; lookup");
  const mutEntity = evalInlineSource(withoutEacute);
  const entityCase = headerTable(["Caf&eacute;"]);
  assert.notDeepEqual(mutEntity(entityCase), built.ensureTableCaptions(entityCase));

  const withoutNbsp = block.replace("*nbsp:a0", "*nbsp_disabled:a0");
  assert.notEqual(withoutNbsp, block, "seeded mutation broke &nbsp; lookup");
  const mutNbsp = evalInlineSource(withoutNbsp);
  const nbspCase = headerTable(["A&nbsp;B"]);
  assert.notDeepEqual(mutNbsp(nbspCase), built.ensureTableCaptions(nbspCase));
});

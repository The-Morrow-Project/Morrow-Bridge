/**
 * Regenerate the bundled publish marker module from the shared catalog.
 *
 * The gateway refuses a published Canvas title that still carries a build
 * placeholder (A-3). The marker list is one JSON at the repository root, read by
 * both the desktop gateway and the Muse dispatch. A packaged install ships dist
 * only, so the bytes are bundled into `publish-markers.generated.ts` rather than
 * read from disk at runtime. This script regenerates that module and, with
 * `--check`, fails when it is stale.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const rootUrl = new URL("../../publish-placeholder-markers.v1.json", import.meta.url);
const targetUrl = new URL("../packages/mcp-server/src/publish-markers.generated.ts", import.meta.url);
const targetPath = fileURLToPath(targetUrl);

export function generatedPublishMarkers() {
  const bytes = readFileSync(rootUrl);
  const digest = createHash("sha256").update(bytes).digest("hex");
  return [
    "/* Generated from publish-placeholder-markers.v1.json sha256:" + digest + ".",
    " * Do not edit by hand. Run `pnpm publish:markers:sync` from desktop/ to regenerate. */",
    "export const PUBLISH_PLACEHOLDER_MARKERS_JSON_BASE64 = \"" + bytes.toString("base64") + "\";",
    "",
  ].join("\n");
}

function main(argv) {
  const generated = generatedPublishMarkers();
  if (argv.includes("--check")) {
    let current;
    try {
      current = readFileSync(targetPath, "utf8");
    } catch {
      process.stderr.write("publish markers: the generated module is missing. Run pnpm publish:markers:sync.\n");
      process.exit(1);
    }
    if (current !== generated) {
      process.stderr.write("publish markers: the generated module is stale. Run pnpm publish:markers:sync.\n");
      process.exit(1);
    }
    process.stdout.write("publish markers: the generated module matches the shared catalog.\n");
    return;
  }
  writeFileSync(targetPath, generated);
  process.stdout.write("publish markers: wrote the generated module.\n");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2));
}

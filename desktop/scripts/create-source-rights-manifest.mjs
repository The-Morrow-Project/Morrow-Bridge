#!/usr/bin/env node

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const maxBuffer = 64 * 1024 * 1024;
const gitRoot = execFileSync("git", ["-C", root, "rev-parse", "--show-toplevel"], {
  encoding: "utf8",
}).trim();
const sourcePrefix = execFileSync("git", ["-C", root, "rev-parse", "--show-prefix"], {
  encoding: "utf8",
}).trim().replace(/\/$/, "");
const gitPath = (path) => sourcePrefix ? `${sourcePrefix}/${path}` : path;

function sourcePaths() {
  return git(["ls-tree", "-r", "--name-only", "HEAD"])
    .split("\n")
    .filter((path) => path && (!sourcePrefix || path.startsWith(`${sourcePrefix}/`)))
    .map((path) => sourcePrefix ? path.slice(sourcePrefix.length + 1) : path);
}

function git(args, encoding = "utf8") {
  return execFileSync("git", ["-C", gitRoot, ...args], {
    encoding,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function tracked(path) {
  return execFileSync("git", ["-C", gitRoot, "show", `HEAD:${gitPath(path)}`], {
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer,
  });
}

function matches(path, rule) {
  if (rule === "*") return true;
  if (rule.endsWith("*/test/")) {
    const prefix = rule.slice(0, -7);
    return path.startsWith(prefix) && /\/test\//.test(path.slice(prefix.length));
  }
  return rule === path || (rule.endsWith("/") && path.startsWith(rule));
}

function option(name) {
  const index = process.argv.indexOf(name);
  const value = index >= 0 ? process.argv[index + 1] : "";
  if (!value || value.startsWith("--")) throw new Error(`${name} requires a value`);
  return value.trim();
}

const adaptedPrefixes = [
  "packages/batch-engine/",
  "packages/bridge-loopback/",
  "packages/bridge-protocol/",
  "packages/contracts/",
  "packages/gateway-core/",
  "packages/mcp-server/",
  "packages/operation-journal/",
  "packages/upstream-mcp/",
];

const thirdPartyFiles = new Map([
  ["connector/extension/brand/Manrope-variable.ttf", {
    assetSha256: "d0639be45d0af36e798172419d7bd173c4bd4f29e2b76cbb69db1d11bf8b0a40",
    copyright: "Copyright 2018 The Manrope Project Authors (https://github.com/sharanda/manrope)",
    license: "SIL-OFL-1.1",
    licensePath: "connector/extension/brand/Manrope-OFL.txt",
    licenseSha256: "e01b637272e0cbdfb240184dd98ea5cc671556d9894dae2668d92ab2c906787c",
    sourceUrl: "https://github.com/google/fonts/tree/main/ofl/manrope",
  }],
  ["connector/extension/brand/Manrope-OFL.txt", {
    assetSha256: "e01b637272e0cbdfb240184dd98ea5cc671556d9894dae2668d92ab2c906787c",
    copyright: "Copyright 2018 The Manrope Project Authors (https://github.com/sharanda/manrope)",
    license: "SIL-OFL-1.1",
    licensePath: "connector/extension/brand/Manrope-OFL.txt",
    licenseSha256: "e01b637272e0cbdfb240184dd98ea5cc671556d9894dae2668d92ab2c906787c",
    sourceUrl: "https://openfontlicense.org",
  }],
  ["connector/extension/vendor/axe/axe.min.js", {
    assetSha256: "29348999450cdf2849a8e70b7912fc2da85a849da39c0d0d5394f51d4a9ed95c",
    copyright: "Copyright (c) 2015 - 2026 Deque Systems, Inc.",
    license: "MPL-2.0",
    licensePath: "connector/extension/vendor/axe/LICENSE",
    licenseSha256: "af175b9d96ee93c21a036152e1b905b0b95304d4ae8c2c921c7609100ba8df7e",
    sourceUrl: "https://github.com/dequelabs/axe-core",
  }],
  ["connector/extension/vendor/axe/LICENSE", {
    assetSha256: "af175b9d96ee93c21a036152e1b905b0b95304d4ae8c2c921c7609100ba8df7e",
    copyright: "Copyright (c) 2015 - 2026 Deque Systems, Inc.",
    license: "MPL-2.0",
    licensePath: "connector/extension/vendor/axe/LICENSE",
    licenseSha256: "af175b9d96ee93c21a036152e1b905b0b95304d4ae8c2c921c7609100ba8df7e",
    sourceUrl: "https://www.mozilla.org/en-US/MPL/2.0/",
  }],
  ["connector/extension/vendor/tesseract/tesseract.min.js", {
    assetSha256: "000c27d9cd0def655f77b36c72a389c0ab13793aa31cb4d7aab56d09c0afbc7e",
    copyright: "Copyright 2015-2026 Tesseract.js Authors",
    license: "Apache-2.0",
    licensePath: "connector/extension/vendor/tesseract/tesseract.js.LICENSE.md",
    licenseSha256: "b40930bbcf80744c86c46a12bc9da056641d722716c378f5659b9e555ef833e1",
    sourceUrl: "https://github.com/naptha/tesseract.js",
  }],
  ["connector/extension/vendor/tesseract/worker.min.js", {
    assetSha256: "576b7df7e3393e137e51849357c9adb53fe7ac1bb69bfa06cf3d61520f182c6d",
    copyright: "Copyright 2015-2026 Tesseract.js Authors",
    license: "Apache-2.0",
    licensePath: "connector/extension/vendor/tesseract/tesseract.js.LICENSE.md",
    licenseSha256: "b40930bbcf80744c86c46a12bc9da056641d722716c378f5659b9e555ef833e1",
    sourceUrl: "https://github.com/naptha/tesseract.js",
  }],
  ["connector/extension/vendor/tesseract/tesseract.js.LICENSE.md", {
    assetSha256: "b40930bbcf80744c86c46a12bc9da056641d722716c378f5659b9e555ef833e1",
    copyright: "Copyright 2015-2026 Tesseract.js Authors",
    license: "Apache-2.0",
    licensePath: "connector/extension/vendor/tesseract/tesseract.js.LICENSE.md",
    licenseSha256: "b40930bbcf80744c86c46a12bc9da056641d722716c378f5659b9e555ef833e1",
    sourceUrl: "https://www.apache.org/licenses/LICENSE-2.0",
  }],
  ["connector/extension/vendor/tesseract/tesseract-core-simd-lstm.js", {
    assetSha256: "be3504705d7111d1d1f3f7f9dff326c26d334031ede36e31c4d3cf883027e982",
    copyright: "Copyright Tesseract.js-core and Tesseract OCR Authors",
    license: "Apache-2.0",
    licensePath: "connector/extension/vendor/tesseract/tesseract-core.LICENSE",
    licenseSha256: "c6596eb7be8581c18be736c846fb9173b69eccf6ef94c5135893ec56bd92ba08",
    sourceUrl: "https://github.com/naptha/tesseract.js-core",
  }],
  ["connector/extension/vendor/tesseract/tesseract-core-simd-lstm.wasm", {
    assetSha256: "187d76742dfc0d8929f0b49a619f145bb6370730776c7bd0d3e20c6b2098808d",
    copyright: "Copyright Tesseract.js-core and Tesseract OCR Authors",
    license: "Apache-2.0",
    licensePath: "connector/extension/vendor/tesseract/tesseract-core.LICENSE",
    licenseSha256: "c6596eb7be8581c18be736c846fb9173b69eccf6ef94c5135893ec56bd92ba08",
    sourceUrl: "https://github.com/naptha/tesseract.js-core",
  }],
  ["connector/extension/vendor/tesseract/tesseract-core.LICENSE", {
    assetSha256: "c6596eb7be8581c18be736c846fb9173b69eccf6ef94c5135893ec56bd92ba08",
    copyright: "Copyright Tesseract.js-core and Tesseract OCR Authors",
    license: "Apache-2.0",
    licensePath: "connector/extension/vendor/tesseract/tesseract-core.LICENSE",
    licenseSha256: "c6596eb7be8581c18be736c846fb9173b69eccf6ef94c5135893ec56bd92ba08",
    sourceUrl: "https://www.apache.org/licenses/LICENSE-2.0",
  }],
  ["connector/extension/vendor/tesseract/eng.traineddata.gz", {
    assetSha256: "fcbb43be1c6da07155b35b9aec2db9a4070540d0e9dc133b93346b46b4611741",
    copyright: "Copyright 1988-1995 Hewlett Packard Company; 2006-2022 Google Inc.",
    license: "Apache-2.0",
    licensePath: "connector/extension/vendor/tesseract/eng.traineddata.LICENSE",
    licenseSha256: "33fb8161898e34fcf5c6b8585d6be97642d7e8f34a922e783c6c5c970d0b09ad",
    sourceUrl: "https://github.com/tesseract-ocr/tessdata_fast",
  }],
  ["connector/extension/vendor/tesseract/eng.traineddata.LICENSE", {
    assetSha256: "33fb8161898e34fcf5c6b8585d6be97642d7e8f34a922e783c6c5c970d0b09ad",
    copyright: "Copyright 1988-1995 Hewlett Packard Company; 2006-2022 Google Inc.",
    license: "Apache-2.0",
    licensePath: "connector/extension/vendor/tesseract/eng.traineddata.LICENSE",
    licenseSha256: "33fb8161898e34fcf5c6b8585d6be97642d7e8f34a922e783c6c5c970d0b09ad",
    sourceUrl: "https://www.apache.org/licenses/LICENSE-2.0",
  }],
]);

const reviewer = option("--reviewer");
const authorization = option("--authorization");
const profiles = JSON.parse(readFileSync(resolve(root, "config/release-profiles.json"), "utf8"));
const profile = profiles.profiles?.["public-canvas"];
if (!profile || profile.visibility !== "public") throw new Error("public-canvas release profile is invalid");

const files = sourcePaths()
  .filter((path) => profile.include.some((rule) => matches(path, rule)))
  .filter((path) => !(profile.exclude || []).some((rule) => matches(path, rule)))
  .sort()
  .map((path) => {
    const thirdParty = thirdPartyFiles.get(path);
    const bytes = tracked(path);
    const digest = sha256(bytes);
    if (thirdParty && thirdParty.assetSha256 !== digest) {
      throw new Error(`third-party asset digest drift: ${path}`);
    }
    const disposition = thirdParty
      ? "third_party_redistributable"
      : adaptedPrefixes.some((prefix) => path.startsWith(prefix))
      ? "adapted_owned"
      : "direct_owned";
    return {
      path,
      sha256: digest,
      disposition,
      review: `${authorization}; reviewer=${reviewer}; source=HEAD`,
      ...(thirdParty ? { thirdParty } : {}),
    };
  });

const manifest = {
  schema: "morrow.source-rights.v1",
  files,
};
writeFileSync(
  resolve(root, "config/source-rights.manifest.json"),
  `${JSON.stringify(manifest, null, 2)}\n`,
  { mode: 0o600 },
);
process.stdout.write(`${JSON.stringify({ schema: manifest.schema, files: files.length, reviewer })}\n`);

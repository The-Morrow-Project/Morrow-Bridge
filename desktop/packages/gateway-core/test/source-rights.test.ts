import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { validatePublicAssemblyInputs } from "../src/index.js";

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

describe("public source-rights validation", () => {
  it("PRIV-06 requires an exact cleared record and rejects digest drift and blocked dispositions", () => {
    const bytes = Buffer.from("export const canvasTool = true;\n");
    const manifest = {
      schema: "morrow.source-rights.v1",
      files: [{
        path: "packages/public/canvas-tool.ts",
        sha256: sha256(bytes),
        disposition: "clean_reimplementation",
        review: "rights-review: public contract implementation",
      }],
    };
    expect(() => validatePublicAssemblyInputs(manifest, [{ path: "packages/public/canvas-tool.ts", bytes }])).not.toThrow();
    const otherBytes = Buffer.from("export const canvasTool = false;\n");
    expect(() => validatePublicAssemblyInputs({
      ...manifest,
      files: [{ ...manifest.files[0], sha256: sha256(otherBytes) }],
    }, [{
      path: "packages/public/canvas-tool.ts",
      bytes,
    }])).toThrow(/digest drift/);
    expect(() => validatePublicAssemblyInputs({
      ...manifest,
      files: [{ ...manifest.files[0], disposition: "rights_hold" }],
    }, [{ path: "packages/public/canvas-tool.ts", bytes }])).toThrow(/blocked disposition/);
  });

  it("requires pinned OFL evidence for redistributable third-party source", () => {
    const font = Buffer.from("font-bytes");
    const license = Buffer.from("SIL Open Font License 1.1\n");
    const manifest = {
      schema: "morrow.source-rights.v1",
      files: [{
        path: "connector/brand/FONT-LICENSE.txt",
        sha256: sha256(license),
        disposition: "third_party_redistributable",
        review: "rights-review: retained OFL notice",
        thirdParty: {
          assetSha256: sha256(license),
          copyright: "Copyright holder",
          license: "SIL-OFL-1.1",
          licensePath: "connector/brand/FONT-LICENSE.txt",
          licenseSha256: sha256(license),
          sourceUrl: "https://openfontlicense.org",
        },
      }, {
        path: "connector/brand/font.woff2",
        sha256: sha256(font),
        disposition: "third_party_redistributable",
        review: "rights-review: retained OFL notice",
        thirdParty: {
          assetSha256: sha256(font),
          copyright: "Copyright holder",
          license: "SIL-OFL-1.1",
          licensePath: "connector/brand/FONT-LICENSE.txt",
          licenseSha256: sha256(license),
          sourceUrl: "https://fonts.example.invalid/font",
        },
      }],
    };
    expect(() => validatePublicAssemblyInputs(manifest, [
      { path: "connector/brand/FONT-LICENSE.txt", bytes: license },
      { path: "connector/brand/font.woff2", bytes: font },
    ])).not.toThrow();
    expect(() => validatePublicAssemblyInputs({
      ...manifest,
      files: [{ ...manifest.files[0] }, {
        ...manifest.files[1],
        thirdParty: { ...manifest.files[1].thirdParty, assetSha256: sha256(license) },
      }],
    }, [{ path: "connector/brand/font.woff2", bytes: font }])).toThrow(/asset digest/);
  });

  it("admits pinned Apache-2.0 and MPL-2.0 vendored assets and rejects unsupported licenses", () => {
    const axe = Buffer.from("/* axe-core */");
    const mpl = Buffer.from("Mozilla Public License 2.0");
    const tess = Buffer.from("/* tesseract */");
    const apache = Buffer.from("Apache License 2.0");
    const manifest = {
      schema: "morrow.source-rights.v1",
      files: [
        {
          path: "connector/extension/vendor/axe/LICENSE",
          sha256: sha256(mpl),
          disposition: "third_party_redistributable",
          review: "rights-review: MPL-2.0 license",
          thirdParty: {
            assetSha256: sha256(mpl),
            copyright: "Copyright (c) 2015 - 2026 Deque Systems, Inc.",
            license: "MPL-2.0",
            licensePath: "connector/extension/vendor/axe/LICENSE",
            licenseSha256: sha256(mpl),
            sourceUrl: "https://www.mozilla.org/en-US/MPL/2.0/",
          },
        },
        {
          path: "connector/extension/vendor/axe/axe.min.js",
          sha256: sha256(axe),
          disposition: "third_party_redistributable",
          review: "rights-review: MPL-2.0 asset",
          thirdParty: {
            assetSha256: sha256(axe),
            copyright: "Copyright (c) 2015 - 2026 Deque Systems, Inc.",
            license: "MPL-2.0",
            licensePath: "connector/extension/vendor/axe/LICENSE",
            licenseSha256: sha256(mpl),
            sourceUrl: "https://github.com/dequelabs/axe-core",
          },
        },
        {
          path: "connector/extension/vendor/tesseract/tesseract.js.LICENSE.md",
          sha256: sha256(apache),
          disposition: "third_party_redistributable",
          review: "rights-review: Apache-2.0 license",
          thirdParty: {
            assetSha256: sha256(apache),
            copyright: "Copyright 2015-2026 Tesseract.js Authors",
            license: "Apache-2.0",
            licensePath: "connector/extension/vendor/tesseract/tesseract.js.LICENSE.md",
            licenseSha256: sha256(apache),
            sourceUrl: "https://www.apache.org/licenses/LICENSE-2.0",
          },
        },
        {
          path: "connector/extension/vendor/tesseract/tesseract.min.js",
          sha256: sha256(tess),
          disposition: "third_party_redistributable",
          review: "rights-review: Apache-2.0 asset",
          thirdParty: {
            assetSha256: sha256(tess),
            copyright: "Copyright 2015-2026 Tesseract.js Authors",
            license: "Apache-2.0",
            licensePath: "connector/extension/vendor/tesseract/tesseract.js.LICENSE.md",
            licenseSha256: sha256(apache),
            sourceUrl: "https://github.com/naptha/tesseract.js",
          },
        },
      ],
    };
    expect(() => validatePublicAssemblyInputs(manifest, [
      { path: "connector/extension/vendor/axe/LICENSE", bytes: mpl },
      { path: "connector/extension/vendor/axe/axe.min.js", bytes: axe },
      { path: "connector/extension/vendor/tesseract/tesseract.js.LICENSE.md", bytes: apache },
      { path: "connector/extension/vendor/tesseract/tesseract.min.js", bytes: tess },
    ])).not.toThrow();
    expect(() => validatePublicAssemblyInputs({
      ...manifest,
      files: [{ ...manifest.files[0]! }, {
        ...manifest.files[1]!,
        thirdParty: { ...manifest.files[1]!.thirdParty!, license: "Proprietary" },
      }],
    }, [
      { path: "connector/extension/vendor/axe/axe.min.js", bytes: axe },
    ])).toThrow(/third-party license is invalid/);
  });
});

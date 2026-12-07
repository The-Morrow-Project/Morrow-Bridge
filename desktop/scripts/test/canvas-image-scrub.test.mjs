import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import test from "node:test";
import { launchTestChromium } from "./lib/chromium-launch.mjs";
import { LearnerRoster, LearnerVault, maskImageWords } from "../../packages/gateway-core/dist/index.js";

const EXTENSION_ROOT = new URL("../../connector/extension/", import.meta.url);
const EXTENSION_PAGES_CSP = "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'";

const PROBE_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Morrow image scrub probe</title></head>
<body>
<script src="/vendor/tesseract/tesseract.min.js"></script>
<script type="module" src="/probe-init.js"></script>
</body>
</html>`;

const PROBE_INIT = `import { clearImageHandle, hasActiveImageHandles, paintImageMask, processImageOcr } from "/image-check/image-check.js";
window.imageCheck = { clearImageHandle, hasActiveImageHandles, paintImageMask, processImageOcr };
window.probeReady = true;`;

const CONTENT_TYPES = new Map([
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".wasm", "application/wasm"],
  [".gz", "application/gzip"],
  [".md", "text/plain; charset=utf-8"],
  [".LICENSE", "text/plain; charset=utf-8"],
]);

function contentTypeFor(pathname) {
  for (const [suffix, type] of CONTENT_TYPES) {
    if (pathname.endsWith(suffix)) return type;
  }
  return "application/octet-stream";
}

function extensionFile(pathname) {
  if (pathname === "/image-check/image-check.js") return new URL("image-check/image-check.js", EXTENSION_ROOT);
  const vendor = /^\/vendor\/tesseract\/([A-Za-z0-9._-]+)$/.exec(pathname);
  if (vendor) return new URL(`vendor/tesseract/${vendor[1]}`, EXTENSION_ROOT);
  return null;
}

async function startProbeServer() {
  const requests = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    requests.push(url.pathname);
    if (url.pathname === "/probe.html") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": EXTENSION_PAGES_CSP });
      response.end(PROBE_HTML);
      return;
    }
    if (url.pathname === "/probe-init.js") {
      response.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "content-security-policy": EXTENSION_PAGES_CSP });
      response.end(PROBE_INIT);
      return;
    }
    const file = extensionFile(url.pathname);
    if (!file) {
      response.writeHead(404, { "content-type": "text/plain" });
      response.end("not found");
      return;
    }
    let body;
    try {
      body = readFileSync(file);
    } catch {
      response.writeHead(404, { "content-type": "text/plain" });
      response.end("not found");
      return;
    }
    response.writeHead(200, { "content-type": contentTypeFor(url.pathname), "content-security-policy": EXTENSION_PAGES_CSP });
    response.end(body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return { server, requests, origin: `http://127.0.0.1:${address.port}` };
}

test("the offscreen OCR and paint strip JPEG EXIF, mask a labelled student id, and fail closed", async () => {
  const { server, requests, origin } = await startProbeServer();
  const externalAttempts = [];
  let browser;
  try {
    browser = await launchTestChromium({ args: ["--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1"] });
    const page = await browser.newPage();
    await page.route("**/*", (route) => {
      const target = new URL(route.request().url());
      if (target.hostname === "127.0.0.1" || target.hostname === "localhost") return route.continue();
      externalAttempts.push(target.href);
      return route.abort();
    });
    await page.goto(`${origin}/probe.html`, { waitUntil: "load" });
    await page.waitForFunction(() => window.probeReady === true);

    // 1. A JPEG with a GPS EXIF segment becomes a PNG with no EXIF or GPS text.
    const exif = await page.evaluate(async (baseUrl) => {
      const canvas = new OffscreenCanvas(640, 240);
      const context = canvas.getContext("2d");
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, 640, 240);
      context.fillStyle = "#000000";
      context.font = "48px sans-serif";
      context.fillText("GPS sample", 20, 120);
      const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.92 });
      const jpeg = new Uint8Array(await blob.arrayBuffer());

      // A minimal little-endian TIFF with a GPS IFD and a UserComment that
      // spells GPSLatitude, wrapped in a real APP1 Exif segment.
      const tiff = new Uint8Array(90);
      const view = new DataView(tiff.buffer);
      tiff[0] = 0x49; tiff[1] = 0x49;
      view.setUint16(2, 42, true);
      view.setUint32(4, 8, true);
      view.setUint16(8, 1, true);
      view.setUint16(10, 0x8825, true);
      view.setUint16(12, 4, true);
      view.setUint32(14, 1, true);
      view.setUint32(18, 26, true);
      view.setUint32(22, 0, true);
      view.setUint16(26, 3, true);
      view.setUint16(28, 0x0001, true);
      view.setUint16(30, 2, true);
      view.setUint32(32, 2, true);
      tiff.set([0x4e, 0, 0, 0], 36);
      view.setUint16(40, 0x001d, true);
      view.setUint16(42, 2, true);
      view.setUint32(44, 11, true);
      view.setUint32(48, 68, true);
      view.setUint16(52, 0x9286, true);
      view.setUint16(54, 7, true);
      view.setUint32(56, 11, true);
      view.setUint32(60, 79, true);
      view.setUint32(64, 0, true);
      tiff.set(new TextEncoder().encode("2026:12:06\0"), 68);
      tiff.set(new TextEncoder().encode("GPSLatitude"), 79);

      const payload = new Uint8Array(6 + tiff.length);
      payload.set([0x45, 0x78, 0x69, 0x66, 0, 0], 0);
      payload.set(tiff, 6);
      const app1 = new Uint8Array(4 + payload.length);
      app1[0] = 0xff; app1[1] = 0xe1;
      app1[2] = ((payload.length + 2) >> 8) & 0xff;
      app1[3] = (payload.length + 2) & 0xff;
      app1.set(payload, 4);
      const withExif = new Uint8Array(jpeg.length + app1.length);
      withExif.set(jpeg.subarray(0, 2), 0);
      withExif.set(app1, 2);
      withExif.set(jpeg.subarray(2), 2 + app1.length);

      const ocr = await window.imageCheck.processImageOcr(withExif, { baseUrl });
      if (!ocr.ok) return { ocr };
      const paint = await window.imageCheck.paintImageMask(ocr.handle, []);
      return { ocr, paint };
    }, `${origin}/`);
    assert.equal(exif.ocr.ok, true, JSON.stringify(exif.ocr));
    assert.equal(exif.paint.ok, true, JSON.stringify(exif.paint));
    const png = Buffer.from(exif.paint.image, "base64");
    assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    assert.equal(png.includes(Buffer.from("Exif")), false);
    assert.equal(png.includes(Buffer.from("GPSLatitude")), false);

    // 2. A PNG with a labelled student id and an ordinary course title masks only the id.
    const recognized = await page.evaluate(async (baseUrl) => {
      const canvas = new OffscreenCanvas(900, 320);
      const context = canvas.getContext("2d");
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, 900, 320);
      context.fillStyle = "#000000";
      context.font = "64px sans-serif";
      context.fillText("Student ID 1234567", 20, 120);
      context.fillText("Biology 101", 20, 240);
      const blob = await canvas.convertToBlob({ type: "image/png" });
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const ocr = await window.imageCheck.processImageOcr(bytes, { baseUrl });
      return { ocr };
    }, `${origin}/`);
    assert.equal(recognized.ocr.ok, true, JSON.stringify(recognized.ocr));
    const roster = new LearnerRoster();
    roster.register({
      canvasOrigin: origin,
      account: "canvas:instructor",
      course: "42",
      principal: "instructor:7",
      profile: "private-full",
    }, [{ id: "2", name: "Ana Ruiz" }]);
    const maskIndexes = maskImageWords(recognized.ocr.words, {
      learnerRoster: roster,
      learnerVault: new LearnerVault(":memory:"),
      learnerScope: {
        canvasOrigin: origin,
        account: "canvas:instructor",
        course: "42",
        principal: "instructor:7",
        profile: "private-full",
      },
    });
    const idIndexes = recognized.ocr.words
      .map((word, index) => (word.text === "1234567" ? index : -1))
      .filter((index) => index >= 0);
    const biologyIndexes = recognized.ocr.words
      .map((word, index) => (["Biology", "101"].includes(word.text) ? index : -1))
      .filter((index) => index >= 0);
    assert.ok(idIndexes.length >= 1);
    for (const index of idIndexes) assert.ok(maskIndexes.includes(index), "the student id word must be masked");
    for (const index of biologyIndexes) assert.equal(maskIndexes.includes(index), false, "Biology 101 must not be masked");

    const painted = await page.evaluate(async ({ handle, maskIndexes: indexes, baseUrl }) => {
      const paint = await window.imageCheck.paintImageMask(handle, indexes);
      if (!paint.ok) return { paint };
      const bytes = Uint8Array.from(atob(paint.image), (character) => character.charCodeAt(0));
      const again = await window.imageCheck.processImageOcr(bytes, { baseUrl });
      if (again.ok) window.imageCheck.clearImageHandle(again.handle);
      return { paint, again };
    }, { handle: recognized.ocr.handle, maskIndexes, baseUrl: `${origin}/` });
    assert.equal(painted.paint.ok, true, JSON.stringify(painted.paint));
    assert.ok(painted.paint.masked_word_count >= 1);
    assert.equal(
      createHash("sha256").update(Buffer.from(painted.paint.image, "base64")).digest("hex"),
      painted.paint.digest,
    );
    if (painted.again?.ok) {
      const text = painted.again.words.map((word) => word.text).join(" ");
      assert.match(text, /Biology/);
      assert.doesNotMatch(text, /1234567/);
    }
    assert.equal(await page.evaluate(() => window.imageCheck.hasActiveImageHandles()), false);

    // 3. A missing or throwing OCR engine withholds the image and keeps no handle.
    const withheld = await page.evaluate(async (baseUrl) => {
      const canvas = new OffscreenCanvas(200, 80);
      const context = canvas.getContext("2d");
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, 200, 80);
      const blob = await canvas.convertToBlob({ type: "image/png" });
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const ocr = await window.imageCheck.processImageOcr(bytes, {
        baseUrl,
        Tesseract: { createWorker: async () => { throw new Error("forced failure"); } },
      });
      return { ocr, active: window.imageCheck.hasActiveImageHandles() };
    }, `${origin}/`);
    assert.equal(withheld.ocr.ok, false);
    assert.equal(withheld.ocr.status, "image_withheld_ocr_unavailable");
    assert.equal(withheld.active, false);

    assert.equal(externalAttempts.length, 0);
    assert.ok(requests.includes("/image-check/image-check.js"));
    assert.ok(requests.includes("/vendor/tesseract/worker.min.js"));
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
});

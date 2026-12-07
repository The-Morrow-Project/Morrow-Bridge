/**
 * Relays one render-check request between the service worker and the sandboxed
 * render-check page, and hosts offscreen OCR and paint for course images.
 *
 * A service worker has no document, so it cannot hold the sandboxed frame or
 * run the vendored Tesseract worker. This offscreen document holds both and
 * passes exactly what the service worker asks for. The OCR engine runs here,
 * not in a manifest sandbox page: a sandboxed page has an opaque origin and
 * cannot construct the worker (VENDOR-PROBE-REPORT section 7.1).
 *
 * Nothing else happens here: no storage, no network, no Canvas access.
 */

import { RENDER_CHECK_MESSAGE_TYPE, RENDER_CHECK_REPLY_SCHEMA, RENDER_CHECK_REQUEST_SCHEMA } from "./render-check.js";
import { clearImageHandle, paintImageMask, processImageOcr } from "../image-check/image-check.js";

const REQUEST_TIMEOUT_MS = 10_000;
const REQUEST_RETRY_MS = 200;
export const IMAGE_OCR_MESSAGE_TYPE = "morrow_image_ocr";
export const IMAGE_SCRUB_MESSAGE_TYPE = "morrow_image_scrub";

const frame = document.getElementById("render-check-sandbox");
const sandboxUrl = chrome.runtime.getURL("render-check/render-check.html");
const pending = new Map();

globalThis.addEventListener("message", (event) => {
  // The sandbox has an opaque origin, so the frame identity is the check that
  // this reply came from the page this document created.
  if (event.source !== frame.contentWindow) return;
  const reply = event.data;
  if (reply?.schema !== RENDER_CHECK_REPLY_SCHEMA || typeof reply.requestId !== "string") return;
  const settle = pending.get(reply.requestId);
  if (!settle) return;
  pending.delete(reply.requestId);
  settle(reply.record);
});

async function renderCheck(field, html) {
  if (frame.src !== sandboxUrl) return null;
  const requestId = crypto.randomUUID();
  const request = { schema: RENDER_CHECK_REQUEST_SCHEMA, requestId, field, html };
  return await new Promise((resolve) => {
    // The sandbox may still be loading when this document is created, and a
    // message sent before it is loaded reaches nothing. Repeating the request
    // until the record arrives keeps that ordering out of the result. The
    // sandbox answers each request it receives, and only the first answer for
    // this id is kept.
    const post = () => { if (pending.has(requestId)) frame.contentWindow?.postMessage(request, "*"); };
    const retry = setInterval(post, REQUEST_RETRY_MS);
    const timer = setTimeout(() => {
      clearInterval(retry);
      pending.delete(requestId);
      resolve(null);
    }, REQUEST_TIMEOUT_MS);
    pending.set(requestId, (record) => { clearInterval(retry); clearTimeout(timer); resolve(record); });
    post();
  });
}

function decodeBase64(value) {
  if (typeof value !== "string" || !value) return null;
  try {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
  } catch {
    return null;
  }
}

async function imageOcr(message) {
  const bytes = decodeBase64(message.bytesBase64);
  if (!bytes) return { ok: false, status: "image_unavailable" };
  return await processImageOcr(bytes);
}

async function imageScrub(message) {
  if (message.clear === true) {
    clearImageHandle(message.handle);
    return { ok: true };
  }
  return await paintImageMask(message.handle, message.maskIndexes);
}

function trustedServiceWorker(sender, message) {
  return sender.id === chrome.runtime.id && !sender.tab
    && sender.url === chrome.runtime.getURL("src/service-worker.js")
    && typeof message?.type === "string";
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === RENDER_CHECK_MESSAGE_TYPE) {
    // Only this extension's own service worker may ask for a render check.
    if (sender.id !== chrome.runtime.id || sender.tab || sender.url !== chrome.runtime.getURL("src/service-worker.js")) {
      sendResponse({ ok: false });
      return false;
    }
    renderCheck(message.field, message.html).then(
      (record) => sendResponse(record ? { ok: true, record } : { ok: false }),
      () => sendResponse({ ok: false }),
    );
    return true;
  }
  if (message?.type !== IMAGE_OCR_MESSAGE_TYPE && message?.type !== IMAGE_SCRUB_MESSAGE_TYPE) return false;
  if (!trustedServiceWorker(sender, message)) {
    sendResponse({ ok: false, status: "image_withheld" });
    return false;
  }
  const work = message.type === IMAGE_OCR_MESSAGE_TYPE ? imageOcr(message) : imageScrub(message);
  work.then(
    (result) => sendResponse(result ?? { ok: false, status: "image_withheld" }),
    () => sendResponse({ ok: false, status: "image_withheld" }),
  );
  return true;
});

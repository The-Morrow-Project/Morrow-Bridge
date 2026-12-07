import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../../", import.meta.url);
const extensionId = "a".repeat(32);
const extensionPrefix = `chrome-extension://${extensionId}/`;
const consentKey = "morrowCourseDataConsent";
const consentValue = "morrow.course-data-consent.v1";
const token = "t".repeat(32);
const courseOrigin = "https://school.instructure.com";
const coursePermission = `${courseOrigin}/*`;
const bindingId = "canvas:account:g1:c42";
const anchorId = "canvas:account:g1";

function event() {
  const listeners = [];
  return {
    listeners,
    addListener(listener) { listeners.push(listener); },
    removeListener(listener) {
      const index = listeners.indexOf(listener);
      if (index >= 0) listeners.splice(index, 1);
    },
  };
}

function storageArea(initial = {}) {
  const values = structuredClone(initial);
  return {
    values,
    async get(keys) {
      const names = keys === undefined || keys === null
        ? Object.keys(values)
        : Array.isArray(keys) ? keys : typeof keys === "string" ? [keys] : Object.keys(keys);
      const result = {};
      for (const name of names) {
        if (Object.hasOwn(values, name)) result[name] = structuredClone(values[name]);
        else if (keys && typeof keys === "object" && !Array.isArray(keys) && Object.hasOwn(keys, name)) result[name] = structuredClone(keys[name]);
      }
      return result;
    },
    async set(update) { for (const [name, value] of Object.entries(update)) values[name] = structuredClone(value); },
    async remove(keys) { for (const name of Array.isArray(keys) ? keys : [keys]) delete values[name]; },
  };
}

function connectedState() {
  return {
    [consentKey]: consentValue,
    token,
    bindings: [{
      sourceBindingId: bindingId,
      siteAnchorId: anchorId,
      provider: "canvas",
      origin: courseOrigin,
      principalFingerprint: "f".repeat(64),
      principalId: "7",
      sessionGeneration: 1,
      courseId: "42",
      courseName: "Biology",
      runtimeVerified: true,
      lastSeenAt: 1,
    }],
    siteAnchors: [{
      siteAnchorId: anchorId,
      provider: "canvas",
      origin: courseOrigin,
      principalFingerprint: "f".repeat(64),
      principalId: "7",
      sessionGeneration: 1,
      runtimeVerified: true,
      lastSeenAt: 1,
      tabId: 9,
    }],
    editPolicies: {},
    editPolicyRevisions: {},
  };
}

function fixture({ tabMessage } = {}) {
  const local = storageArea(connectedState());
  const session = storageArea({});
  const runtimeMessages = event();
  const noOpEvent = () => event();
  const opened = [];
  const granted = new Set([coursePermission]);

  class FakeWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSED = 3;
    static instances = [];

    constructor() {
      this.readyState = FakeWebSocket.CONNECTING;
      this.sent = [];
      this.closeRecord = null;
      FakeWebSocket.instances.push(this);
    }

    open() { this.readyState = FakeWebSocket.OPEN; this.onopen?.(); }
    receive(message) { this.onmessage?.({ data: JSON.stringify(message) }); }
    send(value) { this.sent.push(JSON.parse(value)); }
    close(code, reason) {
      if (this.readyState === FakeWebSocket.CLOSED) return;
      this.readyState = FakeWebSocket.CLOSED;
      this.closeRecord = { code, reason };
      this.onclose?.({ code, reason });
    }
  }

  globalThis.WebSocket = FakeWebSocket;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (!url.startsWith(extensionPrefix)) throw new Error(`unexpected network request: ${url}`);
    const text = await readFile(new URL(`connector/extension/${url.slice(extensionPrefix.length)}`, root), "utf8");
    return new Response(text, { headers: { "content-type": "application/json" } });
  };
  globalThis.chrome = {
    runtime: {
      id: extensionId,
      getManifest: () => ({ version: "1.0.4" }),
      getURL: (path) => `${extensionPrefix}${path}`,
      sendMessage: async () => undefined,
      openOptionsPage: async () => { opened.push(Date.now()); },
      onMessage: runtimeMessages,
      onStartup: noOpEvent(),
      onInstalled: noOpEvent(),
    },
    management: { getSelf: async () => ({ id: extensionId, version: "1.0.4", installType: "development" }) },
    storage: { local, session, onChanged: event() },
    permissions: {
      contains: async ({ origins }) => origins.every((origin) => granted.has(origin)),
      getAll: async () => ({ origins: [...granted] }),
      remove: async ({ origins }) => { for (const origin of origins) granted.delete(origin); return true; },
      onAdded: noOpEvent(),
      onRemoved: noOpEvent(),
    },
    alarms: { create: async () => undefined, clear: async () => true, onAlarm: noOpEvent() },
    tabs: {
      get: async (id) => id === 9 ? { id: 9, windowId: 4, url: `${courseOrigin}/courses/42` } : null,
      query: async () => [{ id: 9, windowId: 4, url: `${courseOrigin}/courses/42` }],
      create: async () => ({ id: 70 }),
      remove: async () => undefined,
      update: async () => null,
      sendMessage: async (tabId, message) => tabMessage ? await tabMessage({ tabId, message }) : null,
      onRemoved: noOpEvent(),
      onUpdated: noOpEvent(),
    },
    scripting: { executeScript: async (injection) => injection.func ? [{ result: { ok: false } }] : [{ result: null }] },
    webNavigation: { getAllFrames: async () => [], onCommitted: noOpEvent() },
    webRequest: { onBeforeSendHeaders: noOpEvent(), onBeforeRequest: noOpEvent(), onHeadersReceived: noOpEvent() },
  };
  return { FakeWebSocket, local, opened, runtimeMessages };
}

async function eventually(predicate) {
  for (let attempt = 0; attempt < 600; attempt += 1) {
    const value = await predicate();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  throw new Error("condition did not become true");
}

function serverProof(authentication, serverNonce) {
  const payload = JSON.stringify([
    "morrow.bridge.server-proof.v1",
    1,
    "/morrow-bridge/v1",
    authentication.clientNonce,
    serverNonce,
    authentication.extensionId,
    authentication.runtimeRevision,
    authentication.catalogDigest,
  ]);
  return createHmac("sha256", token).update(payload).digest("hex");
}

async function authenticate(value) {
  const socket = await eventually(() => value.FakeWebSocket.instances[0]);
  socket.open();
  const authentication = await eventually(() => socket.sent.find((message) => message.schema === "morrow.bridge.authenticate.v1"));
  const serverNonce = "b".repeat(64);
  socket.receive({
    schema: "morrow.bridge.challenge.v1",
    protocolVersion: 1,
    clientNonce: authentication.clientNonce,
    serverNonce,
    serverProof: serverProof(authentication, serverNonce),
    issuedAt: Date.now(),
  });
  const hello = await eventually(() => socket.sent.find((message) => message.schema === "morrow.bridge.hello.v1"));
  socket.receive({
    schema: "morrow.bridge.ready.v1",
    protocolVersion: 1,
    generation: 9,
    acceptedExtensionId: extensionId,
    catalogDigest: hello.catalogDigest,
    connectedAt: Date.now(),
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  return socket;
}

function settingsSender() {
  return { id: extensionId, url: `${extensionPrefix}settings/settings.html` };
}

function popupSender() {
  return { id: extensionId, url: `${extensionPrefix}popup/popup.html` };
}

async function sendRuntime(value, message, sender = settingsSender()) {
  const handler = value.runtimeMessages.listeners[0];
  return await new Promise((resolve, reject) => {
    if (handler(message, sender, resolve) !== true) reject(new Error(`message refused: ${message.type}`));
  });
}

function listenCommand(requestId, sessionId) {
  return {
    schema: "morrow.bridge.command.v1",
    protocolVersion: 1,
    requestId,
    operationId: `private-chat:${requestId}`,
    kind: "private_chat_exchange",
    arguments: { schema: "morrow.private-chat.exchange.v1", sessionId, assistantName: "Claude", action: "listen" },
    generation: 9,
    createdAt: Date.now(),
    expiresAt: Date.now() + 60_000,
  };
}

function labelsCommand(requestId, sessionId, sourceBindingId, courseId, labelsById) {
  return {
    schema: "morrow.bridge.command.v1",
    protocolVersion: 1,
    requestId,
    operationId: `private-chat:${requestId}`,
    kind: "private_chat_exchange",
    arguments: {
      schema: "morrow.private-chat.exchange.v1",
      sessionId,
      assistantName: "Claude",
      action: "labels",
      sourceBindingId,
      courseId,
      labelsById,
    },
    generation: 9,
    createdAt: Date.now(),
    expiresAt: Date.now() + 60_000,
  };
}

async function statusOf(value) {
  return (await sendRuntime(value, { type: "morrow_edit_policy_status" })).result;
}

test("opens Settings once per new Private Chat session and reports its id", async () => {
  const value = fixture();
  await import(new URL(`connector/extension/src/service-worker.js?preview-open=${Date.now()}`, root));
  const socket = await authenticate(value);

  socket.receive(listenCommand("bridge:preview-open-a", "session-aaaaaaaa"));
  const first = await eventually(async () => {
    const status = await statusOf(value);
    return status?.privateChat?.waitingForMessage === true ? status : null;
  });
  assert.equal(first.privateChat.sessionId, "session-aaaaaaaa");
  assert.equal(value.opened.length, 1, "a new session opens Settings once");

  await sendRuntime(value, { type: "morrow_private_chat_close" });
  assert.equal(value.opened.length, 1, "closing the drawer does not reopen it");

  socket.receive(listenCommand("bridge:preview-open-b", "session-bbbbbbbb"));
  const second = await eventually(async () => {
    const status = await statusOf(value);
    return status?.privateChat?.sessionId === "session-bbbbbbbb" && status.privateChat.waitingForMessage === true ? status : null;
  });
  assert.equal(second.privateChat.sessionId, "session-bbbbbbbb");
  assert.equal(value.opened.length, 2, "a new session opens Settings once more");
  await sendRuntime(value, { type: "morrow_private_chat_close" });
});

test("preview matches roster names, reports unmatched words, and reuses a cached roster", async () => {
  const rosterReads = [];
  let rosterReadable = true;
  const value = fixture({
    tabMessage: async ({ message }) => {
      if (message?.type === "morrow_canvas_probe") return { ok: true, profile: { origin: courseOrigin, id: "7" } };
      if (message?.type !== "morrow_canvas_execute") return null;
      if (!rosterReadable) throw new Error("roster_unavailable");
      if (message.operation?.toolName === "canvas_list_users_in_course_users") {
        rosterReads.push("users");
        return {
          ok: true, sent: true, status: 200, truncated: false,
          data: [{ id: "7", name: "Michaela Brook", sortable_name: "Brook, Michaela", short_name: "Michaela", login_id: "mbrook" }],
        };
      }
      if (message.operation?.toolName === "canvas_list_enrollments_courses") {
        rosterReads.push("enrollments");
        return { ok: true, sent: true, status: 200, truncated: false, data: [] };
      }
      throw new Error(`unexpected Canvas operation ${message.operation?.toolName}`);
    },
  });
  await import(new URL(`connector/extension/src/service-worker.js?preview-roster=${Date.now()}`, root));
  const socket = await authenticate(value);
  socket.receive(listenCommand("bridge:preview-roster", "session-cccccccc"));
  await eventually(async () => (await statusOf(value))?.privateChat?.waitingForMessage === true);

  const request = {
    type: "morrow_private_chat_preview",
    sourceBindingId: bindingId,
    text: "Review Michaela Brook and ask Bobby Smith to resubmit.",
    assertedIdentifiers: ["Michaela Brook"],
  };
  const preview = await sendRuntime(value, request);
  assert.equal(preview.ok, true, JSON.stringify(preview));
  assert.deepEqual(preview.result.matched, [{ name: "Michaela Brook", label: null }]);
  assert.deepEqual(preview.result.unmatched, ["Bobby Smith"]);
  assert.deepEqual(rosterReads, ["users", "enrollments"], "the preview read the roster once");

  rosterReadable = false;
  const cached = await sendRuntime(value, request);
  assert.equal(cached.ok, true, JSON.stringify(cached));
  assert.deepEqual(cached.result.matched, [{ name: "Michaela Brook", label: null }]);
  assert.deepEqual(rosterReads, ["users", "enrollments"], "a second preview inside 30 s reused the cached roster");

  const refused = await sendRuntime(value, request, popupSender());
  assert.equal(refused.ok, false, "only the Settings page may ask for a preview");
  await sendRuntime(value, { type: "morrow_private_chat_close" });
});

test("preview shows the course label only after a send assigns it", async () => {
  const value = fixture({
    tabMessage: async ({ message }) => {
      if (message?.type === "morrow_canvas_probe") return { ok: true, profile: { origin: courseOrigin, id: "7" } };
      if (message?.type !== "morrow_canvas_execute") return null;
      if (message.operation?.toolName === "canvas_list_users_in_course_users") {
        return {
          ok: true, sent: true, status: 200, truncated: false,
          data: [{ id: "7", name: "Michaela Brook", sortable_name: "Brook, Michaela", short_name: "Michaela", login_id: "mbrook" }],
        };
      }
      if (message.operation?.toolName === "canvas_list_enrollments_courses") {
        return { ok: true, sent: true, status: 200, truncated: false, data: [] };
      }
      throw new Error(`unexpected Canvas operation ${message.operation?.toolName}`);
    },
  });
  await import(new URL(`connector/extension/src/service-worker.js?preview-send=${Date.now()}`, root));
  const socket = await authenticate(value);
  socket.receive(listenCommand("bridge:preview-send", "session-eeeeeeee"));
  await eventually(async () => (await statusOf(value))?.privateChat?.waitingForMessage === true);

  const sendPromise = sendRuntime(value, {
    type: "morrow_private_chat_send",
    sourceBindingId: bindingId,
    text: "Review Michaela Brook's missing lab.",
    assertedIdentifiers: ["Michaela Brook"],
  });
  const labelsRequired = await eventually(() => socket.sent.find((message) => message.schema === "morrow.bridge.result.v1"
    && message.result?.status === "labels_required"));
  assert.deepEqual(labelsRequired.result.learnerIds, ["7"]);
  socket.receive(labelsCommand("bridge:preview-send-labels", "session-eeeeeeee", bindingId, "42", { 7: "Student A1" }));
  const sent = await sendPromise;
  assert.equal(sent.ok, true, JSON.stringify(sent));
  assert.equal(sent.result.status, "sent");

  const preview = await sendRuntime(value, {
    type: "morrow_private_chat_preview",
    sourceBindingId: bindingId,
    text: "Ask Michaela Brook to resubmit.",
    assertedIdentifiers: ["Michaela Brook"],
  });
  assert.equal(preview.ok, true, JSON.stringify(preview));
  assert.deepEqual(preview.result.matched, [{ name: "Michaela Brook", label: "Student A1" }]);
  await sendRuntime(value, { type: "morrow_private_chat_close" });
});

test("preview fails closed when the roster cannot be read", async () => {
  const rosterReads = [];
  const value = fixture({
    tabMessage: async ({ message }) => {
      if (message?.type === "morrow_canvas_probe") return { ok: true, profile: { origin: courseOrigin, id: "7" } };
      if (message?.type !== "morrow_canvas_execute") return null;
      if (message.operation?.toolName === "canvas_list_users_in_course_users") {
        rosterReads.push("users");
        return { ok: false, sent: true, status: 500 };
      }
      if (message.operation?.toolName === "canvas_list_enrollments_courses") {
        rosterReads.push("enrollments");
        return { ok: true, sent: true, status: 200, truncated: false, data: [] };
      }
      throw new Error(`unexpected Canvas operation ${message.operation?.toolName}`);
    },
  });
  await import(new URL(`connector/extension/src/service-worker.js?preview-roster-fail=${Date.now()}`, root));
  const socket = await authenticate(value);
  socket.receive(listenCommand("bridge:preview-roster-fail", "session-ffffffff"));
  await eventually(async () => (await statusOf(value))?.privateChat?.waitingForMessage === true);

  const preview = await sendRuntime(value, {
    type: "morrow_private_chat_preview",
    sourceBindingId: bindingId,
    text: "Review Michaela Brook's missing lab.",
    assertedIdentifiers: ["Michaela Brook"],
  });
  assert.equal(preview.ok, false, JSON.stringify(preview));
  assert.equal(preview.code, "private_chat_roster_incomplete");
  assert.equal(preview.result, undefined, "an unreadable roster never reports matched names");
  assert.deepEqual(rosterReads, ["users", "enrollments"]);
  await sendRuntime(value, { type: "morrow_private_chat_close" });
});

test("closing Private Chat wipes the cached preview roster and rejects an outliving preview", async () => {
  const source = await readFile(new URL("connector/extension/src/service-worker.js", root), "utf8");
  const clearStart = source.indexOf("function clearPrivateChat(");
  const clearEnd = source.indexOf("\nfunction privateChatCommandInput", clearStart);
  assert.ok(clearStart >= 0 && clearEnd > clearStart);
  const clearBody = source.slice(clearStart, clearEnd);
  assert.match(clearBody, /chat\.messages\.splice\(0, chat\.messages\.length\);/);
  assert.match(clearBody, /chat\.previewRoster = null;/);
  assert.match(clearBody, /delete chat\.labelsById\[id\]/);
  assert.match(clearBody, /delete chat\.namesByLabel\[label\]/);

  let releaseRoster;
  const rosterGate = new Promise((resolve) => { releaseRoster = resolve; });
  let rosterStarted;
  const rosterStartedPromise = new Promise((resolve) => { rosterStarted = resolve; });
  const value = fixture({
    tabMessage: async ({ message }) => {
      if (message?.type === "morrow_canvas_probe") return { ok: true, profile: { origin: courseOrigin, id: "7" } };
      if (message?.type !== "morrow_canvas_execute") return null;
      if (message.operation?.toolName === "canvas_list_users_in_course_users") {
        rosterStarted();
        await rosterGate;
        return {
          ok: true, sent: true, status: 200, truncated: false,
          data: [{ id: "7", name: "Michaela Brook", sortable_name: "Brook, Michaela", short_name: "Michaela", login_id: "mbrook" }],
        };
      }
      if (message.operation?.toolName === "canvas_list_enrollments_courses") {
        return { ok: true, sent: true, status: 200, truncated: false, data: [] };
      }
      throw new Error(`unexpected Canvas operation ${message.operation?.toolName}`);
    },
  });
  await import(new URL(`connector/extension/src/service-worker.js?preview-close=${Date.now()}`, root));
  const socket = await authenticate(value);
  socket.receive(listenCommand("bridge:preview-close", "session-gggggggg"));
  await eventually(async () => (await statusOf(value))?.privateChat?.waitingForMessage === true);

  const previewPromise = sendRuntime(value, {
    type: "morrow_private_chat_preview",
    sourceBindingId: bindingId,
    text: "Review Michaela Brook's missing lab.",
    assertedIdentifiers: ["Michaela Brook"],
  });
  await rosterStartedPromise;
  await sendRuntime(value, { type: "morrow_private_chat_close" });
  releaseRoster();
  const preview = await previewPromise;
  assert.equal(preview.ok, false, JSON.stringify(preview));
  assert.equal(preview.code, "private_chat_exchange_changed");
});

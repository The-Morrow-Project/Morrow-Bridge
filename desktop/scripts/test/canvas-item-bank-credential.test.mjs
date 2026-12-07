import assert from "node:assert/strict";
import test from "node:test";
import {
  ITEM_BANK_CREDENTIAL_MAX_AGE_MS,
  itemBankApiOriginForFrameUrl,
  itemBankCredentialFromRequest,
  itemBankLaunchFromCourseTabs,
  itemBankLaunchUrl,
  itemBankPermissionOrigins,
  usableItemBankCredential,
} from "../../connector/extension/src/item-bank-credential.js";

const NOW = Date.parse("2026-09-08T20:00:00.000Z");
const NONCE = "b28f3aae-8888-4c5b-9a17-458f2e1fe309";
const TOKEN = `Signature ${"launch-bound-secret-".repeat(8)}`;
const EXTERNAL_TOOL_ID = "71234";
const LAUNCH_URL = `https://school.instructure.com/courses/42/external_tools/${EXTERNAL_TOOL_ID}`;
const LTI_URL = "https://school.quiz-lti-iad-prod.instructure.com/lti/launch";
const API_ORIGIN = "https://school.quiz-api-iad-prod.instructure.com";

const launch = (overrides = {}) => ({
  tabId: 19,
  canvasLocalContextId: "42",
  externalToolId: EXTERNAL_TOOL_ID,
  launchUrl: LAUNCH_URL,
  launchNonce: NONCE,
  launchedAt: NOW - 1_000,
  ...overrides,
});

const request = (overrides = {}) => ({
  method: "GET",
  tabId: 19,
  frameId: 7,
  url: `${API_ORIGIN}/api/banks?course_id=course-context-uuid`,
  documentUrl: LTI_URL,
  initiator: new URL(LTI_URL).origin,
  requestHeaders: [
    { name: "Authorization", value: TOKEN },
    { name: "AuthType", value: "Signature" },
  ],
  ...overrides,
});

test("a normal bound course path derives only the supplied external-tool deployment", () => {
  for (const path of ["/courses/42", "/courses/42/quizzes", "/courses/42/pages/week-1", "/courses/42/external_tools/99"]) {
    assert.equal(itemBankLaunchUrl(`https://school.instructure.com${path}`, "https://school.instructure.com", "42", EXTERNAL_TOOL_ID), LAUNCH_URL, path);
  }
  assert.equal(itemBankLaunchUrl(LAUNCH_URL, "https://school.instructure.com"), LAUNCH_URL);
  for (const [tabUrl, origin, course] of [
    ["https://other.instructure.com/courses/42", "https://school.instructure.com", "42"],
    ["http://school.instructure.com/courses/42", "http://school.instructure.com", "42"],
    ["https://school.instructure.com/courses/43", "https://school.instructure.com", "42"],
    ["https://school.instructure.com/courses/42", "https://school.instructure.com/path", "42"],
    ["https://school.instructure.com/accounts/42", "https://school.instructure.com", "42"],
  ]) assert.equal(itemBankLaunchUrl(tabUrl, origin, course, EXTERNAL_TOOL_ID), "");
  assert.equal(itemBankLaunchUrl("https://school.instructure.com/courses/42", "https://school.instructure.com", "42"), "");
});

test("Canvas course Tabs resolves one exact Item Banks deployment without a global id", () => {
  assert.deepEqual(itemBankLaunchFromCourseTabs([
    { id: "home", type: "internal", label: "Home", html_url: "https://school.instructure.com/courses/42" },
    { id: `context_external_tool_${EXTERNAL_TOOL_ID}`, type: "external", label: "Item Banks", html_url: LAUNCH_URL },
  ], "https://school.instructure.com", "42"), { externalToolId: EXTERNAL_TOOL_ID, launchUrl: LAUNCH_URL });

  for (const tabs of [
    [],
    [{ id: "context_external_tool_54065", type: "external", label: "Publisher tool", html_url: "https://school.instructure.com/courses/42/external_tools/54065" }],
    [{ id: `context_external_tool_${EXTERNAL_TOOL_ID}`, type: "external", label: "Item Banks", html_url: `https://other.instructure.com/courses/42/external_tools/${EXTERNAL_TOOL_ID}` }],
    [{ id: `context_external_tool_${EXTERNAL_TOOL_ID}`, type: "external", label: "Item Banks", html_url: `https://school.instructure.com/courses/43/external_tools/${EXTERNAL_TOOL_ID}` }],
    [
      { id: `context_external_tool_${EXTERNAL_TOOL_ID}`, type: "external", label: "Item Banks", html_url: LAUNCH_URL },
      { id: "context_external_tool_71235", type: "external", label: "Item Banks", html_url: "https://school.instructure.com/courses/42/external_tools/71235" },
    ],
  ]) assert.equal(itemBankLaunchFromCourseTabs(tabs, "https://school.instructure.com", "42"), null);
});

test("Canvas course Tabs resolves the exact native Item Banks route", () => {
  assert.deepEqual(itemBankLaunchFromCourseTabs([{
    id: `context_external_tool_${EXTERNAL_TOOL_ID}`,
    type: "internal",
    label: "Item Banks",
    html_url: "https://school.instructure.com/courses/42/banks",
  }], "https://school.instructure.com", "42"), {
    externalToolId: EXTERNAL_TOOL_ID,
    launchUrl: "https://school.instructure.com/courses/42/banks",
    native: true,
  });
  for (const tab of [
    { id: `context_external_tool_${EXTERNAL_TOOL_ID}`, type: "internal", label: "Item Banks", html_url: "https://school.instructure.com/courses/43/banks" },
    { id: `context_external_tool_${EXTERNAL_TOOL_ID}`, type: "internal", label: "Item Banks", html_url: "https://other.instructure.com/courses/42/banks" },
    { id: `context_external_tool_${EXTERNAL_TOOL_ID}`, type: "external", label: "Item Banks", html_url: "https://school.instructure.com/courses/42/banks" },
    { id: "context_external_tool_bad", type: "internal", label: "Item Banks", html_url: "https://school.instructure.com/courses/42/banks" },
  ]) assert.equal(itemBankLaunchFromCourseTabs([tab], "https://school.instructure.com", "42"), null);
});

test("origin discovery accepts one exact same-tenant quiz-lti frame", () => {
  const frames = [
    { frameId: 0, url: LAUNCH_URL },
    { frameId: 7, url: LTI_URL },
  ];
  assert.deepEqual(itemBankPermissionOrigins(frames, "https://school.instructure.com"), [
    "https://school.quiz-lti-iad-prod.instructure.com/*",
    "https://school.quiz-api-iad-prod.instructure.com/*",
  ]);
  assert.equal(itemBankApiOriginForFrameUrl(LTI_URL), API_ORIGIN);
  assert.equal(itemBankApiOriginForFrameUrl(`${API_ORIGIN}/api/banks`), API_ORIGIN);
});

test("origin discovery refuses unsafe, cross-tenant, custom-domain, and ambiguous frames", () => {
  assert.deepEqual(itemBankPermissionOrigins([{ frameId: 7, url: "https://other.quiz-lti-iad-prod.instructure.com/lti/launch" }], "https://school.instructure.com"), []);
  assert.deepEqual(itemBankPermissionOrigins([{ frameId: 7, url: LTI_URL }], "https://canvas.school.edu"), []);
  assert.deepEqual(itemBankPermissionOrigins([
    { frameId: 7, url: LTI_URL },
    { frameId: 8, url: "https://school.quiz-lti-pdx-prod.instructure.com/lti/launch" },
  ], "https://school.instructure.com"), []);
  assert.deepEqual(itemBankPermissionOrigins([{ frameId: 7, url: "https://school.quiz-api-iad-prod.instructure.com/api/banks" }], "https://school.instructure.com"), []);
  assert.deepEqual(itemBankPermissionOrigins([{ frameId: 0, url: LTI_URL }], "https://school.instructure.com"), []);
});

test("the first exact authenticated bank list request yields one launch-bound credential", () => {
  const credential = itemBankCredentialFromRequest(request(), launch(), NOW);
  assert.deepEqual(credential, {
    tabId: 19,
    frameId: 7,
    apiOrigin: API_ORIGIN,
    token: TOKEN,
    authType: "Signature",
    contextUuid: "course-context-uuid",
    canvasLocalContextId: "42",
    externalToolId: EXTERNAL_TOOL_ID,
    launchUrl: LAUNCH_URL,
    launchNonce: NONCE,
    launchedAt: NOW - 1_000,
    capturedAt: NOW,
  });
  assert.equal(Object.isFrozen(credential), true);
});

test("credential capture rejects every request outside the pending launch", () => {
  const cases = [
    ["no pending launch", request(), null],
    ["wrong method", request({ method: "POST" }), launch()],
    ["wrong tab", request({ tabId: 20 }), launch()],
    ["top frame", request({ frameId: 0 }), launch()],
    ["wrong path", request({ url: `${API_ORIGIN}/api/banks/91?course_id=course-context-uuid` }), launch()],
    ["wrong API host", request({ url: "https://other.quiz-api-iad-prod.instructure.com/api/banks?course_id=course-context-uuid" }), launch()],
    ["wrong frame host", request({ documentUrl: "https://other.quiz-lti-iad-prod.instructure.com/lti/launch" }), launch()],
    // A launch that re-validates through Microsoft Entra leaves its frames on the identity
    // provider. No bank token may be captured from an identity-provider document.
    ["Entra sign-in document", request({ documentUrl: "https://login.microsoftonline.com/school/saml2", initiator: "https://login.microsoftonline.com" }), launch()],
    ["missing context UUID", request({ url: `${API_ORIGIN}/api/banks` }), launch()],
    ["duplicate context UUID", request({ url: `${API_ORIGIN}/api/banks?course_id=a&course_id=b` }), launch()],
    ["missing Authorization", request({ requestHeaders: [{ name: "AuthType", value: "Signature" }] }), launch()],
    ["duplicate Authorization", request({ requestHeaders: [{ name: "Authorization", value: TOKEN }, { name: "authorization", value: TOKEN }, { name: "AuthType", value: "Signature" }] }), launch()],
    ["wrong AuthType", request({ requestHeaders: [{ name: "Authorization", value: TOKEN }, { name: "AuthType", value: "Bearer" }] }), launch()],
    ["stale launch", request(), launch({ launchedAt: NOW - 45_001 })],
    ["future launch", request(), launch({ launchedAt: NOW + 1 })],
    ["wrong tool", request(), launch({ launchUrl: "https://school.instructure.com/courses/42/external_tools/9" })],
    ["missing deployment", request(), launch({ externalToolId: undefined })],
    ["wrong numeric context", request(), launch({ canvasLocalContextId: "43" })],
    ["invalid nonce", request(), launch({ launchNonce: "nonce" })],
  ];
  for (const [label, details, pending] of cases) {
    assert.equal(itemBankCredentialFromRequest(details, pending, NOW), null, label);
  }
});

test("credential use requires an exact fresh tab, frame, host, course, launch, and nonce match", () => {
  const credential = itemBankCredentialFromRequest(request(), launch(), NOW);
  const expected = {
    tabId: 19,
    frameId: 7,
    apiOrigin: API_ORIGIN,
    canvasLocalContextId: "42",
    externalToolId: EXTERNAL_TOOL_ID,
    launchUrl: LAUNCH_URL,
    launchNonce: NONCE,
    launchedAt: NOW - 1_000,
  };
  assert.equal(usableItemBankCredential(credential, expected, NOW), credential);
  for (const [label, changed] of [
    ["tab", { tabId: 20 }],
    ["frame", { frameId: 8 }],
    ["host", { apiOrigin: "https://other.quiz-api-iad-prod.instructure.com" }],
    ["course", { canvasLocalContextId: "43" }],
    ["deployment", { externalToolId: "71235" }],
    ["launch", { launchUrl: "https://school.instructure.com/courses/42/external_tools/9" }],
    ["nonce", { launchNonce: "a28f3aae-8888-4c5b-9a17-458f2e1fe309" }],
    ["time", { launchedAt: NOW - 2_000 }],
  ]) assert.equal(usableItemBankCredential(credential, { ...expected, ...changed }, NOW), null, label);
  assert.equal(usableItemBankCredential(credential, expected, NOW + ITEM_BANK_CREDENTIAL_MAX_AGE_MS + 1), null, "stale credential");
});

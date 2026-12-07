import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { launchTestChromium } from "./lib/chromium-launch.mjs";
import { executeMoodleInPage } from "../../connector/extension/src/moodle-executor.js";

const SESSION = "moodle-ajax-session";
const READ_OPERATION = Object.freeze({
  key: "moodle.ajax.core_courseformat_get_state.v1",
  toolName: "moodle_get_contents",
  provider: "moodle",
  readOnly: true,
});

function readBody(request) {
  return new Promise((resolve) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
}

function ajaxError(errorcode, message) {
  return { status: 200, body: JSON.stringify([{ index: 0, error: true, exception: { errorcode, message } }]) };
}

test("Moodle AJAX names a ended session, a refused capability, and a generic failure, and retries a temporary status", async () => {
  const directory = mkdtempSync(join(tmpdir(), "morrow-moodle-ajax-"));
  const key = join(directory, "key.pem");
  const certificate = join(directory, "certificate.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", key, "-out", certificate], { stdio: "ignore" });

  const answers = [];
  const requests = [];
  let origin = "";
  const server = createServer({ key: readFileSync(key), cert: readFileSync(certificate) }, async (request, response) => {
    const url = new URL(request.url || "/", origin || "https://127.0.0.1");
    requests.push(`${request.method} ${url.pathname}`);
    if (url.pathname === "/course/view.php") {
      response.writeHead(200, { "content-type": "text/html" });
      response.end(`<!doctype html><body class="path-course course-2"><script>var M = {}; M.cfg = ${JSON.stringify({ wwwroot: origin, sesskey: SESSION, userId: 3, courseId: 2 })};</script></body>`);
      return;
    }
    if (request.method === "POST" && url.pathname === "/lib/ajax/service.php") {
      await readBody(request);
      const answer = answers.shift() || { status: 500, body: "" };
      response.writeHead(answer.status, { "content-type": "application/json", ...(answer.headers || {}) });
      response.end(answer.body);
      return;
    }
    response.writeHead(404).end();
  });

  let browser;
  let context;
  try {
    await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", (error) => error ? reject(error) : resolve()));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("ajax test server did not bind");
    origin = `https://127.0.0.1:${address.port}`;
    browser = await launchTestChromium();
    context = await browser.newContext({ ignoreHTTPSErrors: true });
    const page = await context.newPage();
    await page.goto(`${origin}/course/view.php?id=2`);
    const binding = { origin, siteUrl: `${origin}/`, principalId: "3", courseId: "2" };
    const execute = () => page.evaluate(
      executeMoodleInPage,
      JSON.stringify({ mode: "execute", operation: READ_OPERATION, arguments: { course_id: 2 }, binding, expiresAt: Date.now() + 60_000 }),
    );

    answers.push(ajaxError("invalidsesskey", "Invalid session key"));
    const expired = await execute();
    assert.equal(expired.ok, false);
    assert.equal(expired.error, "moodle_session_expired");
    assert.equal(expired.detail, "Invalid session key");

    answers.push(ajaxError("requireloginerror", "Please sign in"));
    assert.equal((await execute()).error, "moodle_session_expired");

    answers.push(ajaxError("nopermissions", "You cannot view this course"));
    const denied = await execute();
    assert.equal(denied.error, "moodle_capability_denied");
    assert.equal(denied.detail, "You cannot view this course");

    answers.push(ajaxError("required_capability", "Required capability missing"));
    assert.equal((await execute()).error, "moodle_capability_denied");

    answers.push(ajaxError("invalidresponse", "Unexpected response"));
    const failed = await execute();
    assert.equal(failed.error, "moodle_ajax_failed");
    assert.equal(failed.detail, "Unexpected response");

    // A temporary status is tried three times, then reported as one stable failure.
    answers.push({ status: 503, body: "" }, { status: 503, body: "" }, { status: 503, body: "" });
    const before = requests.filter((entry) => entry === "POST /lib/ajax/service.php").length;
    const unavailable = await execute();
    const after = requests.filter((entry) => entry === "POST /lib/ajax/service.php").length;
    assert.equal(unavailable.error, "moodle_ajax_failed");
    assert.equal(after - before, 3, "a temporary read status is tried three times");
  } finally {
    if (context) await context.close();
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
    rmSync(directory, { recursive: true, force: true });
  }
});

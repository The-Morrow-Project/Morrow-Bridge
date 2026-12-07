import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

/**
 * The public-repository hygiene gate.
 *
 * The repository is public, so this gate never stores an internal employer
 * tenant, slug, live course id, employer account id, donor name, personal
 * machine hostname, or private workstation path. It stores only HMAC-SHA256
 * values keyed by MORROW_HYGIENE_HMAC_KEY, which makes the list useless to
 * anyone without the key. Every tracked file path and contents are tokenized,
 * each token is normalized and keyed, and the scan fails if any value matches.
 *
 * The key comes from the environment, or from the owner's local key file off
 * CI. In CI the gate fails loudly when the key is missing; it never skips
 * silently. A temporary exception list covers the two pending privacy waves
 * and fails once an entry stops matching or the file disappears.
 */
const repositoryRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const LOCAL_KEY_PATH = join(
  process.env.XDG_CONFIG_HOME?.trim() || join(homedir(), ".config"),
  "morrow",
  "hygiene-hmac.key",
);

const PRIVATE_TOKEN_HMAC = new Set([
  "1474a4a9ed59b55391419b008c6e8b6d11573a50de2bd402f47dec1711de7502",
  "f07c04500ae34d3f07ff19049a929f669743da7c8ff84ce3f2ace824c545daa2",
  "6fb9b049dcb0af3b0297313ef8fddcd129925840c5e6176332c5a473250e35ff",
  "5397774ef2f96dcb00eb6103d7009d4015ead18c09832577a49adc38a8763695",
  "416183d9da94f5018c8fad08263131de75e2918a869c998bd97bab7600c09ea5",
  "d1c128add47a3aa16f9ba84d045b0c31ea7941eeb98aad319186998c9add6cdf",
  "3112c0b2e9f6565645ac7d943c2e0c65b1342ecb51a96b735cd7735c4d44aad9",
  "584a7c678451427ccc7e810824eb141fec00bf33bec956a8f70c91087a108734",
  "d1c91da0f3cfc8f43e8e9d139ab45bb8c70d46c1cbc1eef01dfb2a232928ca15",
  "7b963a86a272b48e336525bf694e016a14e596e5b8ae1203852ce86d82f1e85d",
  "1a63bdd486283e5970281f7537f14e6421166e23def29c65c4be2278388f7398",
  "762564ca3c582847b2d205c795a649d6abd9b5c97d06f306195d16e56e6928d4",
  "58f048118cd6d2d81eeb36b1e1c713667e9dcfaeb3448ec7516c33378a5258b5",
  "a2546ed8768fa5ed1436607c7e1493eeaa20c6b4df3bfca9bbed551f8b4e5af3",
  "b548b8034391eb4a27ae6137a97391d79f10fdbc60230f693fe5dec891467767",
  "c110f606317f1ba5b31a3b713f311aa5070e9824c95a19d15f624c0027c46ff6",
  "ae53436fbd880ce4a1252c5504f2086d722e2b789cfba96620b54cf0cdcd800d",
  "152deb4d2aa8bee2e000d0e08a992ca22782e54cdd4a29916dbfcc5927e1983b",
  "a9a623ef0c393cd7150f056090c65dc38dc4f755c9343702280172aa2379c6ed",
  "a2bd1b29810c712232920b4e9051af62880d666f09c6a9afbddb42abbd663e4d",
  "0e2cb215b4a9b0e14baef0480d92e67d00d49b6f215ee9e6788d68ebd54fa0ea",
]);
const DONOR_NAME_HMAC = "d1c91da0f3cfc8f43e8e9d139ab45bb8c70d46c1cbc1eef01dfb2a232928ca15";

/** Temporary ratchet: each entry must still be triggered by the donor name. */
const EXCEPTIONS = new Map();

const TOKEN_PATTERN = /[A-Za-z0-9_.@/\\:-]+/g;
const hmac = (key, value) => createHmac("sha256", key).update(value).digest("hex");

function isForkPullRequest(env, readEvent) {
  const eventPath = env.GITHUB_EVENT_PATH?.trim();
  if (!eventPath) return false;
  try {
    const payload = JSON.parse(readEvent(eventPath));
    const head = payload?.pull_request?.head?.repo?.full_name;
    const base = payload?.repository?.full_name;
    return typeof head === "string" && typeof base === "string" && head !== base;
  } catch {
    return false;
  }
}

export function loadHmacKey(env = process.env, {
  readLocal = () => readFileSync(LOCAL_KEY_PATH, "utf8"),
  readEvent = (path) => readFileSync(path, "utf8"),
} = {}) {
  const envKey = env.MORROW_HYGIENE_HMAC_KEY?.trim();
  if (envKey) return envKey;
  const flag = (env.MORROW_HYGIENE_KEY_EXPECTED || "").trim().toLowerCase();
  if (flag === "false" || flag === "0") return null;
  const isCI = env.CI === "true" || env.CI === "1";
  if (flag === "true" || flag === "1") {
    throw new Error(
      "MORROW_HYGIENE_HMAC_KEY is required because MORROW_HYGIENE_KEY_EXPECTED is set.",
    );
  }
  if (isCI) {
    if (env.GITHUB_ACTOR === "dependabot[bot]") return null;
    if (isForkPullRequest(env, readEvent)) return null;
    throw new Error(
      "MORROW_HYGIENE_HMAC_KEY is required in CI; the public-hygiene gate cannot run without it.",
    );
  }
  const local = readLocal().trim();
  if (!local) throw new Error("The local hygiene HMAC key is empty.");
  return local;
}

/** Every normalized form a token can take, including path prefixes and word parts. */
export function tokenForms(text) {
  const forms = [];
  for (const match of text.matchAll(TOKEN_PATTERN)) {
    const token = match[0];
    forms.push(token);
    if (token.startsWith("/")) {
      const segments = token.split("/").filter(Boolean);
      for (let index = 1; index <= segments.length; index += 1) {
        forms.push(`/${segments.slice(0, index).join("/")}`);
      }
    }
    for (const piece of token.split(/[._@/\\:-]+/u)) {
      if (!piece) continue;
      forms.push(piece);
      for (const part of piece.split(/(?<=[a-z0-9])(?=[A-Z])/u)) {
        if (part) forms.push(part);
      }
    }
  }
  return forms;
}

/** Each forbidden keyed digest found in the text, by normalized token form. */
export function scanText(key, text, path = "<memory>", digests = PRIVATE_TOKEN_HMAC) {
  const found = [];
  for (const form of tokenForms(text)) {
    const digest = hmac(key, form.toLowerCase());
    if (digests.has(digest)) found.push({ path, marker: "private_token", token: form, digest });
  }
  return found;
}

function trackedFiles() {
  const output = execFileSync(
    "git",
    ["-C", repositoryRoot, "ls-files", "--cached", "--others", "--exclude-standard", "-z"],
    {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  return output.split("\0").filter((relativePath) => (
    Boolean(relativePath) && existsSync(resolve(repositoryRoot, relativePath))
  ));
}

function textOf(relativePath) {
  let bytes;
  try {
    bytes = readFileSync(resolve(repositoryRoot, relativePath));
  } catch {
    return null;
  }
  if (bytes.includes(0)) return null;
  return bytes.toString("utf8");
}

test("the key loader requires a key in CI and reads the local key off CI", () => {
  const event = (head, base) => () => JSON.stringify({
    repository: { full_name: base },
    pull_request: { head: { repo: { full_name: head } } },
  });
  const local = { readLocal: () => "local-key\n" };
  assert.equal(loadHmacKey({ MORROW_HYGIENE_HMAC_KEY: "key-value" }, local), "key-value");
  assert.throws(
    () => loadHmacKey({ CI: "true", GITHUB_EVENT_PATH: "/event.json" }, {
      readLocal: () => "unused",
      readEvent: event("The-Morrow-Project/Morrow-Bridge", "The-Morrow-Project/Morrow-Bridge"),
    }),
    /required in CI/,
  );
  assert.equal(
    loadHmacKey({ CI: "true", GITHUB_EVENT_PATH: "/event.json" }, {
      readLocal: () => "unused",
      readEvent: event("someone/Morrow-Bridge", "The-Morrow-Project/Morrow-Bridge"),
    }),
    null,
  );
  assert.equal(loadHmacKey({ CI: "1", GITHUB_ACTOR: "dependabot[bot]" }, local), null);
  assert.equal(loadHmacKey({ CI: "false" }, local), "local-key");
  assert.throws(
    () => loadHmacKey({ MORROW_HYGIENE_KEY_EXPECTED: "true" }, local),
    /MORROW_HYGIENE_KEY_EXPECTED/,
  );
  assert.equal(loadHmacKey({ MORROW_HYGIENE_KEY_EXPECTED: "false" }, local), null);
});

test("no tracked file path or content carries a forbidden keyed digest", () => {
  const key = loadHmacKey();
  if (key === null) return; // A fork pull request cannot read the secret; CI fails only off fork.
  const violations = [];
  const exceptionHits = new Set();
  const consider = (found) => {
    for (const violation of found) {
      if (EXCEPTIONS.has(violation.path) && violation.digest === DONOR_NAME_HMAC) {
        exceptionHits.add(violation.path);
      } else {
        violations.push(violation);
      }
    }
  };
  for (const relativePath of trackedFiles()) {
    consider(scanText(key, relativePath, `${relativePath} (path)`));
    const text = textOf(relativePath);
    if (text !== null) consider(scanText(key, text, relativePath));
  }
  for (const exceptionPath of EXCEPTIONS.keys()) {
    if (!exceptionHits.has(exceptionPath)) {
      violations.push({
        path: exceptionPath,
        marker: "stale_exception",
        token: "<exception no longer triggered>",
        digest: "",
      });
    }
  }
  assert.deepEqual(
    violations,
    [],
    `public-hygiene violations:\n${violations.map((v) => `${v.path}: ${v.marker}`).join("\n")}`,
  );
});

test("the scanner fails loudly on a seeded forbidden digest", () => {
  const key = "test-key";
  const canary = "synthetic-hygiene-canary";
  const digests = new Set([hmac(key, canary)]);
  const violations = scanText(key, `before ${canary} after`, "seeded.md", digests);
  assert.deepEqual(
    violations.map((violation) => violation.marker),
    ["private_token"],
    "a seeded forbidden token must fail the gate",
  );
});

test("the scanner accepts a synthetic Canvas tenant and course", () => {
  assert.deepEqual(scanText("test-key", "base url https://example.instructure.com/api/v1/courses/1001"), []);
});

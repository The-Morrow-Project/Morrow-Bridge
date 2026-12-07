/**
 * Stable readback projection for Canvas values. Canvas signs file URLs with short-lived tokens, so
 * the same image or attachment reads back with a different `verifier`, `expires`, `signature` or
 * `X-Amz-*` value after a write even though nothing a person sees changed. A readback compares the
 * stable projection, which empties only those volatile parameter values. The parameter name, the
 * path and every visible character stay, so a real change still differs.
 */

export const VOLATILE_URL_PARAMS: ReadonlySet<string> = new Set([
  "verifier",
  "signature",
  "expires",
  "expiry",
  "token",
  "access_token",
  "policy",
  "key-pair-id",
  "x-amz-algorithm",
  "x-amz-credential",
  "x-amz-date",
  "x-amz-expires",
  "x-amz-security-token",
  "x-amz-signedheaders",
  "x-amz-signature",
  "sf_download_token",
  "download_token",
  "auth_token",
]);

const VALUE_STOP = "[^&\\s\"'<>#\\\\)}\\],;]";
const PARAM_SEPARATOR = "(?:[?&]|&amp;|\\\\u0026|%26)";
const PATTERNS = [...VOLATILE_URL_PARAMS].map((name) => ({
  pattern: new RegExp(`(${PARAM_SEPARATOR})(${escapeRegExp(name)})=(${VALUE_STOP}*)`, "gi"),
  name,
}));

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/** Empty each volatile parameter value, keeping its separator, name and equals sign. */
export function stableText(text: string): string {
  let stable = text;
  for (const { pattern, name } of PATTERNS) {
    stable = stable.replace(pattern, (_match, separator: string, written: string) => `${separator}${written || name}=`);
  }
  return stable;
}

/** Apply the stable projection to every string at any depth. */
export function stableValue(value: unknown): unknown {
  if (typeof value === "string") return stableText(value);
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, stableValue(child)]));
  }
  return value;
}

// The readback planner, its evaluator and the retained recovery descriptor are
// generated from packages/canvas-api-catalog/src/readback-plan.ts, so the
// extension and Morrow's gateway judge one Canvas postcondition by one rule.
export {
  evaluateBrowserReadback,
  planBrowserReadback,
  planCanvasRecoveryDescriptor,
  readbackPreImage,
  supportsReadbackPreImage,
} from "../generated/canvas-readback-plan.js";

// Canvas page revert verification. A revert copies the prior revision body into
// the page and saves, so it creates a NEW revision id; the latest revision never
// reuses the prior id. The only stable proof is that the latest revision body,
// with signing query parameters removed, matches the prior revision body, while
// recording the pre-revert latest revision as priorRevisionId so a restore of
// that restore returns the page to the revision it replaced.
const REVERT_STABLE_URL_PARAMS = ["verifier", "signature", "expires", "expiry", "token", "access_token", "policy", "key-pair-id",
  "x-amz-algorithm", "x-amz-credential", "x-amz-date", "x-amz-expires", "x-amz-security-token", "x-amz-signedheaders", "x-amz-signature",
  "sf_download_token", "download_token", "auth_token"];
const REVERT_STABLE_PATTERNS = REVERT_STABLE_URL_PARAMS.map((name) => ({
  name,
  pattern: new RegExp(`(?:[?&]|&amp;|\\\\u0026|%26)(${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})=([^&\\s"'<>#\\)}\\],;]*)`, "gi"),
}));

export function stableRevisionBody(text) {
  if (typeof text !== "string") return "";
  let stable = text;
  for (const { pattern, name } of REVERT_STABLE_PATTERNS) {
    stable = stable.replace(pattern, (match, written) => `${match.slice(0, match.indexOf(written))}${written || name}=`);
  }
  return stable;
}

export function evaluatePageRevert({ latest, prior, revisionId, replacedRevisionId }) {
  if (!latest || !prior) {
    return { schema: "morrow.browser-verification.v1", status: "unconfirmed", reason: "page_revert_read_unavailable" };
  }
  const stableLatest = stableRevisionBody(String(latest.body ?? ""));
  const stablePrior = stableRevisionBody(String(prior.body ?? ""));
  if (!stableLatest || stableLatest !== stablePrior) {
    return { schema: "morrow.browser-verification.v1", status: "unconfirmed", strategy: "lossless-page-revision", reason: "page_revert_body_mismatch" };
  }
  if (latest.revision_id == null) {
    return { schema: "morrow.browser-verification.v1", status: "unconfirmed", strategy: "lossless-page-revision", reason: "page_revert_created_revision_missing" };
  }
  const createdRevisionId = String(latest.revision_id);
  const replaced = replacedRevisionId != null && String(replacedRevisionId) !== "" ? String(replacedRevisionId) : undefined;
  if (replaced && createdRevisionId === replaced) {
    return { schema: "morrow.browser-verification.v1", status: "unconfirmed", strategy: "lossless-page-revision", reason: "page_revert_revision_unchanged" };
  }
  return {
    schema: "morrow.browser-verification.v1",
    status: "verified",
    strategy: "lossless-page-revision",
    ...(replaced ? { priorRevisionId: replaced } : {}),
    createdRevisionId,
    evidence: "latest_revision_body_matches_prior_revision",
  };
}

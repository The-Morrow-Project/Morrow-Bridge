(() => {
  const remainingRequestTime = (expiresAt) => {
    const remaining = Number.isSafeInteger(expiresAt) ? expiresAt - Date.now() : 30_000;
    if (remaining <= 0) throw new Error("canvas_request_expired_before_send");
    return remaining;
  };
  const requestSignal = (expiresAt) => AbortSignal.timeout(Math.max(1, Math.min(2_147_483_647,
    remainingRequestTime(expiresAt))));
  const cancelResponseBody = (response) => {
    try {
      const cancellation = response?.body?.cancel?.();
      if (cancellation && typeof cancellation.catch === "function") void cancellation.catch(() => {});
    } catch {}
  };
  const waitForRetry = async (milliseconds, expiresAt) => {
    const remaining = Number.isSafeInteger(expiresAt) ? expiresAt - Date.now() : 0;
    if (remaining <= 0 || milliseconds >= remaining) throw new Error("canvas_request_expired_before_send");
    await new Promise((resolve) => setTimeout(resolve, Math.min(milliseconds, remaining)));
    if (Date.now() >= expiresAt) throw new Error("canvas_request_expired_before_send");
  };
  // Reads retry on a temporary answer; a write never does, because a second send could apply a
  // change twice. Retry-After wins over the backoff when Canvas sends it, within the command budget.
  const RETRYABLE_READ_STATUSES = new Set([408, 429, 500, 502, 503, 504]);
  const readRetryDelay = (response, attempt) => {
    const header = response?.headers?.get?.("Retry-After");
    if (typeof header === "string" && header.trim()) {
      const seconds = Number(header.trim());
      if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds * 1_000);
      const at = Date.parse(header);
      if (Number.isFinite(at)) return Math.max(0, at - Date.now());
    }
    const base = attempt === 0 ? 500 : 1_500;
    const jitter = attempt === 0 ? 250 : 750;
    return base + Math.floor(Math.random() * jitter);
  };
  const readFailureDetail = (payload) => {
    const text = typeof payload === "string"
      ? payload
      : Array.isArray(payload?.errors)
        ? payload.errors.map((entry) => String(entry?.message || "")).filter(Boolean).join(" ")
        : typeof payload?.message === "string" ? payload.message : "";
    return text
      .replace(/([?&](?:sesskey|token|access_token|authorization|csrf)=)[^&#\s]+/gi, "$1[redacted]")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 500);
  };
  if (globalThis.__morrowCanvasConnectorInstalled) return;
  globalThis.__morrowCanvasConnectorInstalled = true;

  const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
  const MAX_PAGES = 50;
  // Total Canvas pages one resumed list sequence may read across every bounded call.
  const MAX_RESUMED_PAGES = 500;
  const MAX_DISCOVERED_COURSES = 100;
  const MAX_DISCOVERY_NEXT_BYTES = 4 * 1024;
  // Every deliberate error this connector throws leads with a lowercase,
  // underscore-joined token (e.g. "canvas_x_y", optionally followed by free
  // text). A genuine unexpected exception (a browser TypeError, a network
  // failure, a JSON parse error) is an English sentence and never starts that
  // way, so it is safe to replace anything else with a fixed token.
  const MORROW_OWN_ERROR_TOKEN = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+/;
  const CANVAS_SESSION_ENDED = "canvas_session_expired";

  // Wave R: the stable readback projection, the same behavior as the generated
  // connector/extension/generated/canvas-readback-stable.js module. Canvas signs a file URL with a
  // short-lived verifier, expires, signature or X-Amz-* value, so the same image reads back with a
  // different token after a write. This empties only those parameter values, never a path, a
  // parameter name or a visible character, so a real change still differs.
  const STABLE_URL_PARAMS = ["verifier", "signature", "expires", "expiry", "token", "access_token", "policy", "key-pair-id",
    "x-amz-algorithm", "x-amz-credential", "x-amz-date", "x-amz-expires", "x-amz-security-token", "x-amz-signedheaders", "x-amz-signature",
    "sf_download_token", "download_token", "auth_token"];
  const STABLE_VALUE_STOP = "[^&\\s\"'<>#\\\\)}\\],;]";
  const STABLE_PATTERNS = STABLE_URL_PARAMS.map((name) => ({
    name,
    pattern: new RegExp(`(?:[?&]|&amp;|\\\\u0026|%26)(${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})=(${STABLE_VALUE_STOP}*)`, "gi"),
  }));
  const stableUrlText = (text) => {
    if (typeof text !== "string") return text;
    let stable = text;
    for (const { pattern, name } of STABLE_PATTERNS) {
      stable = stable.replace(pattern, (match, written) => `${match.slice(0, match.indexOf(written))}${written || name}=`);
    }
    return stable;
  };

  // A school that signs in through Microsoft Entra (or any SAML identity provider) answers an
  // expired Canvas session with a redirect to the provider. A request that refuses redirects
  // rejects as a generic TypeError, which reads the same as a dropped network connection. This
  // asks the session itself, with a manual redirect that is never followed, and reports the two
  // answers that mean the person must sign in again: a redirect the browser would have taken, and
  // an HTTP 401. It runs only after another request failed, so a healthy read pays nothing.
  function responseNeedsSignIn(response) {
    return response?.type === "opaqueredirect" || response?.status === 401;
  }

  async function canvasSessionEnded(expiresAt) {
    try {
      const response = await fetch(new URL("/api/v1/users/self/profile", location.origin), {
        credentials: "include",
        cache: "no-store",
        redirect: "manual",
        headers: { Accept: "application/json+canvas-string-ids" },
        signal: requestSignal(expiresAt),
      });
      const ended = responseNeedsSignIn(response);
      cancelResponseBody(response);
      return ended;
    } catch {
      return false;
    }
  }

  /**
   * The code for a failed Canvas read. A deliberate refusal keeps its own token. Canvas answers 401
   * for a missing permission on a live session as well as for an ended session, so only the profile
   * route proves a sign-out on its own. Every other 401 asks the session once: a live profile keeps
   * the original token, and only a refused probe names canvas_session_expired. Everything else is
   * asked the same way, so a sign-in redirect names canvas_session_expired rather than a misleading
   * network failure.
   */
  async function canvasFailureCode(error, fallback, expiresAt) {
    const text = String(error?.message || error);
    if (text === CANVAS_SESSION_ENDED) return text;
    if (MORROW_OWN_ERROR_TOKEN.test(text)) {
      if (text === "canvas_profile_http_401") return CANVAS_SESSION_ENDED;
      if (text.endsWith("_http_401")) return await canvasSessionEnded(expiresAt) ? CANVAS_SESSION_ENDED : text;
      return text;
    }
    return await canvasSessionEnded(expiresAt) ? CANVAS_SESSION_ENDED : fallback;
  }

  /* BEGIN GENERATED NEW QUIZ ITEM PAYLOAD CONTRACT */
  // Generated from packages/mcp-server/src/quiz-item-payload.ts sha256:f80b681d1f3adc5c62cdae8d3485d2e574e187752f4d5dd27eb34455abac001d
  const NEW_QUIZ_ITEM_PAYLOAD_CONTRACT = (() => {
    const MEDIA_ELEMENTS = ["img", "audio", "video"];
    const MEDIA_SRC_PREFIXES = ["https://", "/courses/", "/api/v1/files/"];
    const CHOICE_SLUGS = ["choice", "multiple_choice"];
    const CHOICE_INTERACTION_TYPE_ID = 1;
    const RICH_FILL_SLUGS = ["rich_fill_blank", "rich_fill", "rich_fill_in_the_blank"];
    const BLANK_KINDS = { openentry: "openEntry", dropdown: "TextInChoices", textinchoices: "TextInChoices", wordbank: "wordbank" };
    const INTERACTION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/;
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    const TAG = /<!--[\s\S]*?-->|<(?:"[^"]*"|'[^']*'|[^'">])*>/g;
    const TAG_NAME = /^<\s*(\/?)\s*([a-zA-Z][^\s/>]*)/;
    const ATTRIBUTE = /^\s+([A-Za-z_:][-A-Za-z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/;
    const RAW_TEXT = ["script", "style", "iframe", "object", "embed", "textarea", "title"];
    const MEDIA_TAG = /<\s*(?:img|audio|video)\b/i;
    const BLANK_MARKER = /id\s*=\s*(?:"blank_([^"]*)"|'blank_([^']*)')/g;
    const MAX_DEPTH = 32;
    function plainObject(value) {
        return Boolean(value) && typeof value === "object" && !Array.isArray(value);
    }
    function scalar(value) {
        return typeof value === "string" || (typeof value === "number" && Number.isFinite(value));
    }
    function asText(value) {
        return scalar(value) ? String(value) : "";
    }
    function normalizeSlug(value) {
        return typeof value === "string" ? value.trim().toLowerCase().replaceAll(/[\s-]+/g, "_") : "";
    }
    function mediaElements(value) {
        const elements = [];
        let rawText = "";
        for (const match of value.matchAll(TAG)) {
            const tag = match[0];
            if (tag.startsWith("<!--"))
                continue;
            const parsed = TAG_NAME.exec(tag);
            if (!parsed)
                continue;
            const closing = parsed[1] === "/";
            const name = (parsed[2] ?? "").toLowerCase();
            if (rawText) {
                if (closing && name === rawText)
                    rawText = "";
                continue;
            }
            if (RAW_TEXT.includes(name)) {
                if (!closing && !tag.endsWith("/>"))
                    rawText = name;
                continue;
            }
            if (closing || !MEDIA_ELEMENTS.includes(name))
                continue;
            elements.push({ name, tag });
        }
        return { elements, open: rawText !== "" };
    }
    function tagAttributes(tag) {
        const open = TAG_NAME.exec(tag);
        if (!open || open[1] === "/" || !tag.endsWith(">"))
            return null;
        let rest = tag.slice(open[0].length, tag.length - (tag.endsWith("/>") ? 2 : 1));
        const attributes = new Map();
        while (rest.trim().length > 0) {
            const match = ATTRIBUTE.exec(rest);
            if (!match)
                return null;
            const name = (match[1] ?? "").toLowerCase();
            if (attributes.has(name))
                return null;
            attributes.set(name, match[2] ?? match[3] ?? match[4] ?? "");
            rest = rest.slice(match[0].length);
        }
        return attributes;
    }
    function stringMediaReason(value) {
        if (!MEDIA_TAG.test(value))
            return null;
        const scan = mediaElements(value);
        if (scan.open)
            return "media_markup_unreadable";
        for (const element of scan.elements) {
            const attributes = tagAttributes(element.tag);
            if (!attributes)
                return "media_markup_unreadable";
            if (element.name === "img" && !attributes.has("alt"))
                return "media_image_alt_missing";
            const source = attributes.get("src");
            if (source !== undefined && !MEDIA_SRC_PREFIXES.some((prefix) => source.startsWith(prefix)))
                return "media_src_unsupported";
        }
        return null;
    }
    function mediaReason(value, depth) {
        if (depth > MAX_DEPTH)
            return "payload_too_deep";
        if (typeof value === "string")
            return stringMediaReason(value);
        if (Array.isArray(value)) {
            for (const member of value) {
                const reason = mediaReason(member, depth + 1);
                if (reason)
                    return reason;
            }
            return null;
        }
        if (plainObject(value)) {
            for (const child of Object.values(value)) {
                const reason = mediaReason(child, depth + 1);
                if (reason)
                    return reason;
            }
        }
        return null;
    }
    function interactionKind(entry, item) {
        const slug = normalizeSlug(entry.interaction_type_slug ?? item.interaction_type_slug);
        const typeId = entry.interaction_type_id ?? item.interaction_type_id;
        if (CHOICE_SLUGS.includes(slug))
            return "choice";
        if (slug === "matching")
            return "matching";
        if (slug === "numeric")
            return "numeric";
        if (RICH_FILL_SLUGS.includes(slug))
            return "rich_fill";
        if (!slug && Number(typeId) === CHOICE_INTERACTION_TYPE_ID)
            return "choice";
        return "";
    }
    function hasContent(value) {
        if (!scalar(value))
            return false;
        const text = String(value);
        return text.replaceAll(TAG, "").replaceAll("&nbsp;", " ").trim() !== "" || MEDIA_TAG.test(text);
    }
    function memberIds(rows, invalid, duplicate) {
        const ids = [];
        for (const row of rows) {
            if (!plainObject(row))
                return invalid;
            const memberId = asText(row.id);
            if (!INTERACTION_ID.test(memberId))
                return invalid;
            if (ids.includes(memberId))
                return duplicate;
            ids.push(memberId);
        }
        return ids;
    }
    function sameIdSet(left, right) {
        return left.length === right.length && left.every((value) => right.includes(value));
    }
    function choiceReason(interaction, scoring) {
        if (!plainObject(interaction) || !Array.isArray(interaction.choices))
            return "choice_list_missing";
        if (interaction.choices.length < 2)
            return "choice_too_few";
        const ids = memberIds(interaction.choices, "choice_id_invalid", "choice_id_duplicate");
        if (!Array.isArray(ids))
            return ids;
        for (const choice of interaction.choices) {
            const body = plainObject(choice) ? choice.item_body ?? choice.itemBody ?? choice.body : undefined;
            if (!hasContent(body))
                return "choice_body_blank";
        }
        const value = plainObject(scoring) ? scoring.value : undefined;
        if (value === undefined || value === null)
            return null;
        const members = Array.isArray(value) ? value : [value];
        if (members.length === 0)
            return "choice_scoring_value_not_a_choice_id";
        for (const member of members) {
            if (!ids.includes(asText(member)))
                return "choice_scoring_value_not_a_choice_id";
        }
        return null;
    }
    function matchingReason(interaction, scoring) {
        if (!plainObject(interaction) || !Array.isArray(interaction.questions) || interaction.questions.length === 0)
            return "matching_questions_missing";
        const ids = memberIds(interaction.questions, "matching_question_id_invalid", "matching_question_id_duplicate");
        if (!Array.isArray(ids))
            return ids;
        if (!plainObject(scoring))
            return null;
        if (!plainObject(scoring.value))
            return "matching_scoring_value_not_an_object";
        if (!sameIdSet(Object.keys(scoring.value), ids))
            return "matching_scoring_value_keys_mismatch";
        const editData = scoring.edit_data;
        if (!plainObject(editData) || !Array.isArray(editData.matches))
            return "matching_edit_data_matches_missing";
        const matched = [];
        for (const match of editData.matches) {
            if (!plainObject(match))
                return "matching_edit_data_matches_mismatch";
            const questionId = asText(match.question_id ?? match.id);
            if (!questionId || matched.includes(questionId))
                return "matching_edit_data_matches_mismatch";
            matched.push(questionId);
        }
        return sameIdSet(matched, ids) ? null : "matching_edit_data_matches_mismatch";
    }
    function numericReason(interaction, scoring) {
        const value = plainObject(scoring) ? scoring.value : undefined;
        if (Array.isArray(value)) {
            const ids = memberIds(value, "numeric_response_invalid", "numeric_response_invalid");
            if (!Array.isArray(ids) || ids.length === 0)
                return "numeric_response_invalid";
            const numeric = (number) => (typeof number === "number" || (typeof number === "string" && number.trim() !== ""))
                && Number.isFinite(Number(number));
            for (const response of value) {
                if (!plainObject(response))
                    return "numeric_response_invalid";
                if (response.type === "withinARange") {
                    if (!numeric(response.start) || !numeric(response.end) || Number(response.start) > Number(response.end))
                        return "numeric_response_invalid";
                }
                else {
                    if (!numeric(response.value))
                        return "numeric_response_invalid";
                    if (response.type === "marginOfError") {
                        if (!numeric(response.margin) || Number(response.margin) < 0 || !["percent", "absolute"].includes(asText(response.margin_type)))
                            return "numeric_response_invalid";
                    }
                    else if (response.type === "preciseResponse") {
                        if (!numeric(response.precision) || !Number.isInteger(Number(response.precision)) || Number(response.precision) < 0
                            || !["decimals", "significantDigits"].includes(asText(response.precision_type)))
                            return "numeric_response_invalid";
                    }
                    else if (response.type !== "exactResponse")
                        return "numeric_response_invalid";
                }
            }
        }
        else if (value !== undefined && value !== null && (typeof value !== "number" || !Number.isFinite(value)))
            return "numeric_scoring_value_not_a_number";
        if (!plainObject(interaction))
            return null;
        const units = interaction.units;
        if (units !== undefined && units !== null && !(typeof units === "string" && units.trim() !== ""))
            return "numeric_units_blank";
        const dimensions = interaction.dimensions;
        if (dimensions === undefined || dimensions === null)
            return null;
        if (!plainObject(dimensions) || Object.keys(dimensions).length === 0)
            return "numeric_dimensions_invalid";
        for (const bound of ["min", "max", "step"]) {
            const held = dimensions[bound];
            if (held === undefined || held === null)
                continue;
            if (typeof held !== "number" || !Number.isFinite(held))
                return "numeric_dimensions_invalid";
        }
        if (typeof dimensions.min === "number" && typeof dimensions.max === "number" && dimensions.min > dimensions.max)
            return "numeric_dimensions_min_above_max";
        return null;
    }
    function scoringRow(scoring, blankId) {
        const rows = plainObject(scoring) && Array.isArray(scoring.value) ? scoring.value : [];
        return rows.find((row) => plainObject(row) && asText(row.id) === blankId) ?? null;
    }
    function rowAnswer(row) {
        if (row && plainObject(row.scoring_data))
            return row.scoring_data;
        return plainObject(row) ? row : null;
    }
    function blankKind(blank, row) {
        const named = normalizeSlug(blank.answer_type ?? blank.blank_type ?? blank.type ?? row?.scoring_algorithm);
        return BLANK_KINDS[named.replaceAll("_", "")] ?? "";
    }
    function choiceTokens(choice) {
        if (scalar(choice))
            return [String(choice)];
        if (!plainObject(choice))
            return [];
        return [choice.id, choice.item_body ?? choice.body ?? choice.value ?? choice.text].filter(scalar).map(String);
    }
    function openEntryReason(blank, row) {
        const answer = blank.answers ?? rowAnswer(row)?.value;
        const answers = Array.isArray(answer) ? answer : answer === undefined || answer === null ? [] : [answer];
        if (answers.length === 0 || !answers.every((value) => scalar(value) && String(value).trim() !== ""))
            return "rich_fill_open_entry_answers_missing";
        return null;
    }
    function textInChoicesReason(blank, row) {
        const listed = blank.choices ?? rowAnswer(row)?.choices;
        if (!Array.isArray(listed) || listed.length < 2)
            return "rich_fill_text_in_choices_too_few";
        const tokens = listed.flatMap(choiceTokens);
        const correct = asText(blank.value ?? rowAnswer(row)?.value);
        return correct !== "" && tokens.includes(correct) ? null : "rich_fill_text_in_choices_value_not_listed";
    }
    function wordBankReason(interaction, scoring, itemBody, ids, wordBankIds) {
        if (!Array.isArray(interaction.word_bank_choices) || interaction.word_bank_choices.length < 2)
            return "rich_fill_word_bank_choices_too_few";
        const choiceIds = memberIds(interaction.word_bank_choices, "rich_fill_word_bank_choice_id_invalid", "rich_fill_word_bank_choice_id_duplicate");
        if (!Array.isArray(choiceIds))
            return choiceIds;
        if (!plainObject(scoring) || !Array.isArray(scoring.value))
            return "rich_fill_scoring_ids_mismatch";
        const scoredIds = memberIds(scoring.value, "rich_fill_scoring_ids_mismatch", "rich_fill_scoring_ids_mismatch");
        if (!Array.isArray(scoredIds) || !sameIdSet(scoredIds, ids))
            return "rich_fill_scoring_ids_mismatch";
        const answers = [];
        for (const blankId of ids) {
            const answer = rowAnswer(scoringRow(scoring, blankId));
            const value = asText(answer?.value);
            if (wordBankIds.includes(blankId)) {
                if (value.trim() === "")
                    return "rich_fill_blank_answer_missing";
                if (asText(answer?.blank_text) !== value)
                    return "rich_fill_blank_text_mismatch";
                if (!choiceIds.includes(asText(answer?.choice_id)))
                    return "rich_fill_choice_id_unknown";
            }
            answers.push(asText(answer?.blank_text) || value);
        }
        const markers = [...String(itemBody ?? "").matchAll(BLANK_MARKER)].map((match) => match[1] ?? match[2] ?? "");
        if (!sameIdSet([...new Set(markers)], ids))
            return "rich_fill_body_blank_markers_mismatch";
        const working = typeof scoring.working_item_body === "string" ? scoring.working_item_body : "";
        let cursor = 0;
        for (const answer of answers) {
            const found = working.indexOf(`\`${answer}\``, cursor);
            if (found < 0)
                return "rich_fill_working_item_body_answers_out_of_order";
            cursor = found + answer.length + 2;
        }
        return null;
    }
    function richFillReason(interaction, scoring, itemBody) {
        const blanks = plainObject(interaction)
            ? Array.isArray(interaction.blanks) ? interaction.blanks : Array.isArray(interaction.entries) ? interaction.entries : null
            : null;
        if (!blanks || blanks.length === 0 || !plainObject(interaction))
            return "rich_fill_blanks_missing";
        const ids = memberIds(blanks, "rich_fill_blank_id_invalid", "rich_fill_blank_id_duplicate");
        if (!Array.isArray(ids))
            return ids;
        const kinds = blanks.map((blank, index) => plainObject(blank) ? blankKind(blank, scoringRow(scoring, ids[index] ?? "")) : "");
        if (kinds.includes(""))
            return "rich_fill_blank_kind_unreadable";
        const wordBankIds = ids.filter((_, index) => kinds[index] === "wordbank");
        if (wordBankIds.length > 0) {
            const reason = wordBankReason(interaction, scoring, itemBody, ids, wordBankIds);
            if (reason)
                return reason;
        }
        for (const [index, blank] of blanks.entries()) {
            if (!plainObject(blank))
                return "rich_fill_blank_id_invalid";
            if (kinds[index] === "wordbank")
                continue;
            const row = scoringRow(scoring, ids[index] ?? "");
            const reason = kinds[index] === "openEntry" ? openEntryReason(blank, row) : textInChoicesReason(blank, row);
            if (reason)
                return reason;
        }
        return null;
    }
    function quizItemPayloadReason(item) {
        if (!plainObject(item))
            return "payload_not_an_object";
        const entry = plainObject(item.entry) ? item.entry : item;
        const media = mediaReason(item, 0);
        if (media)
            return media;
        const kind = interactionKind(entry, item);
        if (!kind)
            return null;
        const interaction = entry.interaction_data;
        const scoring = entry.scoring_data;
        if ((interaction === undefined || interaction === null) && (scoring === undefined || scoring === null))
            return null;
        if (kind === "choice")
            return choiceReason(interaction, scoring);
        if (kind === "matching")
            return matchingReason(interaction, scoring);
        if (kind === "numeric")
            return numericReason(interaction, scoring);
        return richFillReason(interaction, scoring, entry.item_body);
    }
    const CREATE_ALGORITHMS = Object.freeze({
        "true-false": ["Equivalence"],
        categorization: ["Categorization"],
        matching: ["DeepEquals", "PartialDeep"],
        "file-upload": ["None"],
        formula: ["Numeric"],
        ordering: ["DeepEquals"],
        "rich-fill-blank": ["MultipleMethods"],
        "hot-spot": ["HotSpot"],
        choice: ["Equivalence", "VaryPointsByAnswer"],
        "multi-answer": ["AllOrNothing", "PartialScore"],
        numeric: ["Numeric"],
        essay: ["None"],
    });
    function nonBlankString(value) {
        return typeof value === "string" && value.trim() !== "";
    }
    function finiteNumeric(value) {
        return (typeof value === "number" && Number.isFinite(value))
            || (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value)));
    }
    function keyedMembers(value, minimum, requireUuid = false) {
        if (!plainObject(value))
            return null;
        const entries = Object.entries(value);
        if (entries.length < minimum)
            return null;
        const rows = [];
        for (const [key, row] of entries) {
            if (!INTERACTION_ID.test(key) || (requireUuid && !UUID.test(key)) || !plainObject(row) || asText(row.id) !== key || !hasContent(row.item_body ?? row.itemBody))
                return null;
            rows.push(row);
        }
        return { ids: entries.map(([key]) => key), rows };
    }
    function exactScalarIds(value, allowed, requireAll) {
        if (!Array.isArray(value) || value.length === 0)
            return false;
        const ids = value.map(asText);
        if (ids.some((id) => !allowed.includes(id)) || new Set(ids).size !== ids.length)
            return false;
        return !requireAll || sameIdSet(ids, allowed);
    }
    function sequentialPositions(rows) {
        return rows.every((row, index) => plainObject(row) && row.position === index + 1);
    }
    function onlyKeys(value, keys) {
        return Object.keys(value).every((key) => keys.includes(key));
    }
    function shuffleGroup(properties, group) {
        const rules = properties.shuffle_rules ?? properties.shuffleRules;
        if (rules === undefined)
            return undefined;
        if (!plainObject(rules) || !onlyKeys(rules, [group]) || !plainObject(rules[group]))
            return null;
        return rules[group];
    }
    function choicePropertiesReason(properties, interaction, allowVaryPoints, algorithm) {
        if (!onlyKeys(properties, ["shuffle_rules", "shuffleRules", "vary_points_by_answer", "varyPointsByAnswer"]))
            return "create_properties_invalid";
        const group = shuffleGroup(properties, "choices");
        if (group === null)
            return "create_properties_invalid";
        if (group) {
            if (!onlyKeys(group, ["to_lock", "toLock", "shuffled"]) || typeof group.shuffled !== "boolean")
                return "create_properties_invalid";
            const locks = group.to_lock ?? group.toLock;
            const count = Array.isArray(interaction.choices) ? interaction.choices.length : 0;
            if (locks !== undefined && (!Array.isArray(locks) || new Set(locks).size !== locks.length
                || locks.some((index) => !Number.isSafeInteger(index) || Number(index) < 0 || Number(index) >= count)))
                return "create_properties_invalid";
        }
        const vary = properties.vary_points_by_answer ?? properties.varyPointsByAnswer;
        if (!allowVaryPoints && vary !== undefined)
            return "create_properties_invalid";
        if (vary !== undefined && typeof vary !== "boolean")
            return "create_properties_invalid";
        if (allowVaryPoints && vary !== undefined && (vary !== (algorithm === "VaryPointsByAnswer")))
            return "create_properties_invalid";
        return null;
    }
    function questionShufflePropertiesReason(properties) {
        if (!onlyKeys(properties, ["shuffle_rules", "shuffleRules"]))
            return "create_properties_invalid";
        const group = shuffleGroup(properties, "questions");
        if (group === null)
            return "create_properties_invalid";
        return group && (!onlyKeys(group, ["shuffled"]) || typeof group.shuffled !== "boolean") ? "create_properties_invalid" : null;
    }
    function orderingPropertiesReason(properties) {
        if (!onlyKeys(properties, ["top_label", "bottom_label", "shuffle_rules", "include_labels", "display_answers_paragraph"]))
            return "create_properties_invalid";
        if (properties.shuffle_rules !== undefined && properties.shuffle_rules !== null)
            return "create_properties_invalid";
        for (const field of ["include_labels", "display_answers_paragraph"]) {
            if (properties[field] !== undefined && typeof properties[field] !== "boolean")
                return "create_properties_invalid";
        }
        for (const field of ["top_label", "bottom_label"]) {
            if (properties[field] !== undefined && typeof properties[field] !== "string")
                return "create_properties_invalid";
        }
        if (properties.include_labels === true && (!nonBlankString(properties.top_label) || !nonBlankString(properties.bottom_label)))
            return "create_properties_invalid";
        return null;
    }
    function richFillPropertiesReason(properties) {
        if (!onlyKeys(properties, ["shuffle_rules", "shuffleRules"]))
            return "create_properties_invalid";
        const rules = properties.shuffle_rules ?? properties.shuffleRules;
        if (rules === undefined)
            return null;
        if (!plainObject(rules) || !onlyKeys(rules, ["blanks"]) || !plainObject(rules.blanks)
            || !onlyKeys(rules.blanks, ["children"]) || !plainObject(rules.blanks.children))
            return "create_properties_invalid";
        for (const [index, row] of Object.entries(rules.blanks.children)) {
            if (!/^(?:0|[1-9][0-9]*)$/.test(index) || !plainObject(row) || !onlyKeys(row, ["children"]))
                return "create_properties_invalid";
            if (row.children === null)
                continue;
            if (!plainObject(row.children) || !onlyKeys(row.children, ["choices"]) || !plainObject(row.children.choices)
                || !onlyKeys(row.children.choices, ["shuffled"]) || typeof row.children.choices.shuffled !== "boolean")
                return "create_properties_invalid";
        }
        return null;
    }
    const ESSAY_BOOLEAN_PROPERTIES = ["word_limit", "spell_check", "show_word_count", "rich_content_editor"];
    const ESSAY_COUNT_PROPERTIES = ["word_limit_max", "word_limit_min"];
    function questionPropertiesReason(slug, properties, interaction, algorithm) {
        if (slug === "essay") {
            return Object.entries(properties).every(([key, value]) => (ESSAY_BOOLEAN_PROPERTIES.includes(key) && typeof value === "boolean")
                || (ESSAY_COUNT_PROPERTIES.includes(key) && Number.isSafeInteger(value) && Number(value) >= 0))
                ? null : "create_properties_invalid";
        }
        if (["true-false", "formula", "hot-spot", "numeric"].includes(slug)) {
            return Object.keys(properties).length === 0 ? null : "create_properties_invalid";
        }
        if (slug === "categorization") {
            const reason = questionShufflePropertiesReason(properties);
            if (reason)
                return reason;
            const group = shuffleGroup(properties, "questions");
            return group?.shuffled === true ? "create_properties_invalid" : null;
        }
        if (slug === "matching")
            return questionShufflePropertiesReason(properties);
        if (slug === "choice")
            return choicePropertiesReason(properties, interaction, true, algorithm);
        if (slug === "multi-answer")
            return choicePropertiesReason(properties, interaction, false, algorithm);
        if (slug === "ordering")
            return orderingPropertiesReason(properties);
        if (slug === "rich-fill-blank")
            return richFillPropertiesReason(properties);
        return null;
    }
    const CATEGORIZATION_INTERACTION_KEYS = ["categories", "distractors", "category_order"];
    const CATEGORIZATION_SCORING_KEYS = ["score_method", "value"];
    const CATEGORIZATION_SCORING_ROW_KEYS = ["id", "scoring_algorithm", "scoring_data"];
    const MATCHING_INTERACTION_KEYS = ["questions", "answers"];
    const MATCHING_SCORING_KEYS = ["value", "edit_data"];
    const MATCHING_EDIT_DATA_KEYS = ["matches", "distractors"];
    const MATCHING_MATCH_KEYS = ["answer_body", "question_id", "question_body", "id"];
    function categorizationCreateReason(interaction, scoring) {
        if (!onlyKeys(interaction, CATEGORIZATION_INTERACTION_KEYS))
            return "categorization_structure_invalid";
        if (!onlyKeys(scoring, CATEGORIZATION_SCORING_KEYS))
            return "categorization_scoring_invalid";
        if ((plainObject(interaction.categories) && Object.keys(interaction.categories).some((id) => !UUID.test(id)))
            || (plainObject(interaction.distractors) && Object.keys(interaction.distractors).some((id) => !UUID.test(id))))
            return "create_uuid_invalid";
        const categories = keyedMembers(interaction.categories, 2, true);
        const distractors = keyedMembers(interaction.distractors, 1, true);
        if (!categories || !distractors)
            return "categorization_structure_invalid";
        if (!exactScalarIds(interaction.category_order, categories.ids, true))
            return "categorization_structure_invalid";
        if (scoring.score_method !== "all_or_nothing" || !Array.isArray(scoring.value) || scoring.value.length !== categories.ids.length)
            return "categorization_scoring_invalid";
        const seenCategories = [];
        const assigned = new Set();
        for (const row of scoring.value) {
            if (!plainObject(row) || !onlyKeys(row, CATEGORIZATION_SCORING_ROW_KEYS)
                || !categories.ids.includes(asText(row.id)) || seenCategories.includes(asText(row.id))
                || row.scoring_algorithm !== "AllOrNothing" || !plainObject(row.scoring_data)
                || !onlyKeys(row.scoring_data, ["value"])
                || !Array.isArray(row.scoring_data.value))
                return "categorization_scoring_invalid";
            seenCategories.push(asText(row.id));
            for (const answer of row.scoring_data.value) {
                const id = asText(answer);
                if (!distractors.ids.includes(id) || assigned.has(id))
                    return "categorization_scoring_invalid";
                assigned.add(id);
            }
        }
        return sameIdSet(seenCategories, categories.ids) ? null : "categorization_scoring_invalid";
    }
    function matchingCreateReason(interaction, scoring) {
        const baseReason = matchingReason(interaction, scoring);
        if (baseReason)
            return baseReason;
        if (!onlyKeys(interaction, MATCHING_INTERACTION_KEYS) || !onlyKeys(scoring, MATCHING_SCORING_KEYS)
            || (plainObject(scoring.edit_data) && !onlyKeys(scoring.edit_data, MATCHING_EDIT_DATA_KEYS))
            || (plainObject(scoring.edit_data) && Array.isArray(scoring.edit_data.matches)
                && scoring.edit_data.matches.some((match) => !plainObject(match) || !onlyKeys(match, MATCHING_MATCH_KEYS))))
            return "matching_structure_invalid";
        if (!Array.isArray(interaction.questions) || !Array.isArray(interaction.answers)
            || interaction.answers.length === 0 || interaction.answers.some((answer) => !nonBlankString(answer))
            || new Set(interaction.answers).size !== interaction.answers.length || !plainObject(scoring.value)
            || !plainObject(scoring.edit_data) || !Array.isArray(scoring.edit_data.matches))
            return "matching_structure_invalid";
        const answers = interaction.answers;
        const questionBodies = new Map();
        for (const question of interaction.questions) {
            if (!plainObject(question) || !hasContent(question.item_body))
                return "matching_structure_invalid";
            questionBodies.set(asText(question.id), asText(question.item_body));
        }
        const usedAnswers = new Set();
        for (const [questionId, answer] of Object.entries(scoring.value)) {
            if (!nonBlankString(answer) || !answers.includes(answer) || usedAnswers.has(answer))
                return "matching_scoring_value_invalid";
            usedAnswers.add(answer);
            const match = scoring.edit_data.matches.find((candidate) => plainObject(candidate) && asText(candidate.question_id) === questionId);
            if (!plainObject(match) || match.answer_body !== answer || match.question_body !== questionBodies.get(questionId))
                return "matching_edit_data_values_mismatch";
        }
        const distractors = scoring.edit_data.distractors ?? [];
        if (!Array.isArray(distractors) || distractors.some((answer) => !nonBlankString(answer))
            || new Set(distractors).size !== distractors.length || distractors.some((answer) => usedAnswers.has(answer)))
            return "matching_edit_data_values_mismatch";
        return sameIdSet([...usedAnswers, ...distractors], answers) ? null : "matching_edit_data_values_mismatch";
    }
    function orderingCreateReason(interaction, scoring) {
        if (plainObject(interaction.choices) && Object.keys(interaction.choices).some((id) => !UUID.test(id)))
            return "create_uuid_invalid";
        const choices = keyedMembers(interaction.choices, 2, true);
        return choices && exactScalarIds(scoring.value, choices.ids, true) ? null : "ordering_structure_invalid";
    }
    const RICH_FILL_ALGORITHMS = Object.freeze(["TextCloseEnough", "TextContainsAnswer", "TextInChoices", "Equivalence", "TextEquivalence", "TextRegex"]);
    function richFillCreateReason(interaction, scoring, itemBody) {
        const baseReason = richFillReason(interaction, scoring, itemBody);
        if (baseReason)
            return baseReason;
        if (!Array.isArray(interaction.blanks) || !Array.isArray(scoring.value) || !nonBlankString(scoring.working_item_body))
            return "rich_fill_structure_invalid";
        if (interaction.reuse_word_bank_choices !== undefined && typeof interaction.reuse_word_bank_choices !== "boolean")
            return "rich_fill_structure_invalid";
        const blankIds = interaction.blanks.map((blank) => plainObject(blank) ? asText(blank.id) : "");
        const markers = [...itemBody.matchAll(BLANK_MARKER)].map((match) => match[1] ?? match[2] ?? "");
        if (markers.length !== blankIds.length || !sameIdSet(markers, blankIds))
            return "rich_fill_body_blank_markers_mismatch";
        for (const blank of interaction.blanks) {
            if (!plainObject(blank))
                return "rich_fill_structure_invalid";
            const row = scoringRow(scoring, asText(blank.id));
            const data = rowAnswer(row);
            const kind = blankKind(blank, row);
            if (!row || !data || !RICH_FILL_ALGORITHMS.includes(asText(row.scoring_algorithm)) || !nonBlankString(data.blank_text))
                return "rich_fill_scoring_row_invalid";
            if (kind === "openEntry") {
                const value = data.value;
                if (row.scoring_algorithm === "TextInChoices") {
                    if (!Array.isArray(value) || value.length === 0 || value.some((answer) => !nonBlankString(answer)) || !value.includes(data.blank_text))
                        return "rich_fill_scoring_row_invalid";
                }
                else if (!nonBlankString(value))
                    return "rich_fill_scoring_row_invalid";
                if (row.scoring_algorithm === "TextCloseEnough"
                    && (typeof data.ignore_case !== "boolean" || !Number.isSafeInteger(data.edit_distance) || Number(data.edit_distance) < 0))
                    return "rich_fill_scoring_row_invalid";
            }
            else if (kind === "TextInChoices") {
                if (row.scoring_algorithm !== "Equivalence" || !Array.isArray(blank.choices) || !sequentialPositions(blank.choices))
                    return "rich_fill_scoring_row_invalid";
                const choiceIds = blank.choices.map((choice) => plainObject(choice) ? asText(choice.id) : "");
                if (!choiceIds.includes(asText(data.value)))
                    return "rich_fill_scoring_row_invalid";
            }
            else if (kind === "wordbank") {
                if (row.scoring_algorithm !== "TextEquivalence" || typeof interaction.reuse_word_bank_choices !== "boolean")
                    return "rich_fill_scoring_row_invalid";
            }
        }
        return null;
    }
    function trueFalseCreateReason(interaction, scoring) {
        return nonBlankString(interaction.true_choice) && nonBlankString(interaction.false_choice)
            && typeof scoring.value === "boolean" ? null : "true_false_structure_invalid";
    }
    function fileUploadCreateReason(interaction, scoring, properties) {
        const count = Number(interaction.files_count);
        if (!Number.isSafeInteger(count) || count < 1 || typeof interaction.restrict_count !== "boolean" || scoring.value !== "") {
            return "file_upload_structure_invalid";
        }
        if (!onlyKeys(properties, ["allowed_types", "restrict_types"]))
            return "create_properties_invalid";
        if (properties.allowed_types !== undefined && typeof properties.allowed_types !== "string")
            return "create_properties_invalid";
        if (properties.restrict_types !== undefined && typeof properties.restrict_types !== "boolean")
            return "create_properties_invalid";
        if (properties.restrict_types === true && !nonBlankString(properties.allowed_types))
            return "create_properties_invalid";
        return null;
    }
    function formulaCreateReason(interaction, scoring) {
        if (Object.keys(interaction).length !== 0 || !plainObject(scoring.value))
            return "formula_structure_invalid";
        const value = scoring.value;
        if (!nonBlankString(value.formula) || !plainObject(value.numeric) || !Array.isArray(value.variables)
            || value.variables.length === 0 || !Array.isArray(value.generated_solutions) || value.generated_solutions.length === 0) {
            return "formula_structure_invalid";
        }
        const numeric = value.numeric;
        if (numeric.type !== "marginOfError" || !finiteNumeric(numeric.margin)
            || Number(numeric.margin) < 0 || !["absolute", "percent"].includes(asText(numeric.margin_type)))
            return "formula_structure_invalid";
        const variableNames = new Set();
        for (const variable of value.variables) {
            if (!plainObject(variable) || !nonBlankString(variable.name) || variableNames.has(variable.name)
                || !finiteNumeric(variable.min) || !finiteNumeric(variable.max) || Number(variable.min) > Number(variable.max)
                || !finiteNumeric(variable.precision) || !Number.isInteger(Number(variable.precision)) || Number(variable.precision) < 0)
                return "formula_structure_invalid";
            variableNames.add(variable.name);
        }
        if (!Number.isSafeInteger(Number(value.answer_count)) || Number(value.answer_count) !== value.generated_solutions.length)
            return "formula_structure_invalid";
        for (const solution of value.generated_solutions) {
            if (!plainObject(solution) || !finiteNumeric(solution.output) || !Array.isArray(solution.inputs)
                || solution.inputs.length !== variableNames.size)
                return "formula_structure_invalid";
            const names = new Set();
            for (const input of solution.inputs) {
                if (!plainObject(input) || !variableNames.has(asText(input.name)) || names.has(asText(input.name)) || !finiteNumeric(input.value))
                    return "formula_structure_invalid";
                names.add(asText(input.name));
            }
        }
        return null;
    }
    function hotSpotCreateReason(interaction, scoring) {
        if (!nonBlankString(interaction.image_url) || !plainObject(scoring.value))
            return "hot_spot_structure_invalid";
        try {
            const url = new URL(interaction.image_url);
            if (!["http:", "https:"].includes(url.protocol) || url.search || url.hash)
                return "hot_spot_structure_invalid";
        }
        catch {
            return "hot_spot_structure_invalid";
        }
        const value = scoring.value;
        if (!["oval", "square", "polygon"].includes(asText(value.type)) || !Array.isArray(value.coordinates))
            return "hot_spot_structure_invalid";
        if (value.coordinates.length < (value.type === "polygon" ? 3 : 2))
            return "hot_spot_structure_invalid";
        return value.coordinates.every((point) => plainObject(point) && typeof point.x === "number" && Number.isFinite(point.x)
            && point.x >= 0 && point.x <= 1 && typeof point.y === "number" && Number.isFinite(point.y) && point.y >= 0 && point.y <= 1)
            ? null : "hot_spot_structure_invalid";
    }
    function essayCreateReason(interaction, scoring) {
        if (!onlyKeys(interaction, ["rce", "essay", "word_count", "file_upload", "spell_check", "word_limit_max", "word_limit_min", "word_limit_enabled"]))
            return "essay_structure_invalid";
        for (const field of ["rce", "word_count", "file_upload", "spell_check", "word_limit_enabled"]) {
            if (typeof interaction[field] !== "boolean")
                return "essay_structure_invalid";
        }
        if (interaction.essay !== null || interaction.file_upload !== false)
            return "essay_structure_invalid";
        if (interaction.word_limit_enabled === true) {
            if (!finiteNumeric(interaction.word_limit_min) || !finiteNumeric(interaction.word_limit_max)
                || Number(interaction.word_limit_min) < 0 || Number(interaction.word_limit_min) > Number(interaction.word_limit_max))
                return "essay_structure_invalid";
        }
        return typeof scoring.value === "string" ? null : "essay_structure_invalid";
    }
    function completeQuizItemPayloadReason(item) {
        if (!plainObject(item))
            return "payload_not_an_object";
        const media = mediaReason(item, 0);
        if (media)
            return media;
        if (item.entry_type !== "Item" || !plainObject(item.entry))
            return "create_entry_type_invalid";
        if (item.points_possible !== undefined && (typeof item.points_possible !== "number" || !Number.isFinite(item.points_possible) || item.points_possible <= 0)) {
            return "create_points_not_positive";
        }
        if (item.position !== undefined && (!Number.isSafeInteger(item.position) || Number(item.position) < 1))
            return "create_position_invalid";
        const entry = item.entry;
        if (!nonBlankString(entry.item_body))
            return "create_item_body_missing";
        if (entry.calculator_type !== undefined && !["none", "basic", "scientific"].includes(asText(entry.calculator_type)))
            return "create_calculator_type_invalid";
        const slug = entry.interaction_type_slug;
        if (typeof slug !== "string" || !(slug in CREATE_ALGORITHMS))
            return slug === "fill-blank" ? "create_deprecated_question_type" : "create_question_type_unsupported";
        if (!plainObject(entry.interaction_data) || !plainObject(entry.scoring_data))
            return "create_required_data_missing";
        if (!CREATE_ALGORITHMS[slug]?.includes(asText(entry.scoring_algorithm)))
            return "create_scoring_algorithm_invalid";
        if (entry.properties !== undefined && !plainObject(entry.properties))
            return "create_properties_invalid";
        if (entry.answer_feedback !== undefined
            && !(plainObject(entry.answer_feedback) && Object.keys(entry.answer_feedback).length === 0)) {
            if (slug !== "choice" || !plainObject(entry.answer_feedback))
                return "create_answer_feedback_invalid";
        }
        const interaction = entry.interaction_data;
        const scoring = entry.scoring_data;
        const properties = plainObject(entry.properties) ? entry.properties : {};
        const propertiesReason = questionPropertiesReason(slug, properties, interaction, entry.scoring_algorithm);
        if (propertiesReason)
            return propertiesReason;
        if (entry.feedback !== undefined) {
            if (!plainObject(entry.feedback) || !onlyKeys(entry.feedback, ["neutral", "correct", "incorrect"])
                || Object.values(entry.feedback).some((value) => typeof value !== "string"))
                return "create_feedback_invalid";
        }
        if (plainObject(entry.answer_feedback) && Object.values(entry.answer_feedback).some((value) => typeof value !== "string"))
            return "create_answer_feedback_invalid";
        if (slug === "choice" || slug === "multi-answer") {
            const reason = choiceReason(interaction, scoring);
            if (reason)
                return reason;
            const ids = memberIds(interaction.choices, "choice_id_invalid", "choice_id_duplicate");
            if (!Array.isArray(ids))
                return ids;
            if (ids.some((id) => !UUID.test(id)))
                return "create_uuid_invalid";
            if (!sequentialPositions(interaction.choices))
                return "create_choice_position_invalid";
            if (slug === "multi-answer" && !exactScalarIds(scoring.value, ids, false))
                return "multi_answer_scoring_invalid";
            if (slug === "choice" && (Array.isArray(scoring.value) || !ids.includes(asText(scoring.value))))
                return "choice_scoring_value_not_a_choice_id";
            if (slug === "choice" && entry.scoring_algorithm === "VaryPointsByAnswer") {
                if (!Array.isArray(scoring.values) || scoring.values.length !== ids.length)
                    return "choice_vary_points_invalid";
                const scored = new Set();
                for (const row of scoring.values) {
                    if (!plainObject(row) || !ids.includes(asText(row.value)) || scored.has(asText(row.value))
                        || typeof row.points !== "number" || !Number.isFinite(row.points))
                        return "choice_vary_points_invalid";
                    scored.add(asText(row.value));
                }
            }
            if (plainObject(entry.answer_feedback) && Object.keys(entry.answer_feedback).some((id) => !ids.includes(id)))
                return "create_answer_feedback_invalid";
            return null;
        }
        if (slug === "matching")
            return matchingCreateReason(interaction, scoring);
        if (slug === "numeric") {
            if (Object.keys(interaction).length !== 0)
                return "numeric_response_invalid";
            const reason = numericReason(interaction, scoring);
            return reason ?? (Array.isArray(scoring.value) && scoring.value.length > 0 ? null : "numeric_response_invalid");
        }
        if (slug === "rich-fill-blank") {
            const reason = richFillCreateReason(interaction, scoring, entry.item_body);
            if (reason)
                return reason;
            const blanks = Array.isArray(interaction.blanks) ? interaction.blanks : [];
            const blankIds = memberIds(blanks, "rich_fill_blank_id_invalid", "rich_fill_blank_id_duplicate");
            const scoringIds = Array.isArray(scoring.value) ? memberIds(scoring.value, "rich_fill_scoring_ids_mismatch", "rich_fill_scoring_ids_mismatch") : "";
            if (!Array.isArray(blankIds) || blankIds.some((id) => !UUID.test(id)))
                return "create_uuid_invalid";
            const nestedChoiceIds = blanks.flatMap((blank) => plainObject(blank) && Array.isArray(blank.choices)
                ? blank.choices.map((choice) => plainObject(choice) ? asText(choice.id) : "") : []);
            const wordBankIds = Array.isArray(interaction.word_bank_choices)
                ? interaction.word_bank_choices.map((choice) => plainObject(choice) ? asText(choice.id) : "") : [];
            if ([...nestedChoiceIds, ...wordBankIds].some((id) => !UUID.test(id)))
                return "create_uuid_invalid";
            return Array.isArray(scoringIds) && sameIdSet(blankIds, scoringIds) ? null : "rich_fill_scoring_ids_mismatch";
        }
        if (slug === "true-false")
            return trueFalseCreateReason(interaction, scoring);
        if (slug === "categorization")
            return categorizationCreateReason(interaction, scoring);
        if (slug === "file-upload")
            return fileUploadCreateReason(interaction, scoring, properties);
        if (slug === "formula")
            return formulaCreateReason(interaction, scoring);
        if (slug === "ordering")
            return orderingCreateReason(interaction, scoring);
        if (slug === "hot-spot")
            return hotSpotCreateReason(interaction, scoring);
        return essayCreateReason(interaction, scoring);
    }
    const MESSAGES = {
        payload_not_an_object: "The question has to be an object holding entry_type and entry.",
        payload_too_deep: "This question nests deeper than Morrow reads, so Morrow could not check every image in it.",
        media_markup_unreadable: "Morrow could not read the HTML of this question well enough to check its images. Look for an unclosed tag or an unclosed script block.",
        media_image_alt_missing: "One image in this question has no alt attribute. Add alternative text that says what the image shows, or alt=\"\" if the image is decorative.",
        media_src_unsupported: "One image, audio, or video in this question loads from an address Canvas does not serve. Use an https address, a /courses/ path, or an /api/v1/files/ path.",
        choice_list_missing: "A multiple-choice question needs its choices in entry.interaction_data.choices.",
        choice_too_few: "A multiple-choice question needs at least two choices.",
        choice_id_duplicate: "Two choices in this question share one id. New Quizzes matches choices by id, so each choice needs its own.",
        choice_id_invalid: "One choice in this question has no id Morrow can read.",
        choice_body_blank: "One choice in this question has no text and no image in it.",
        choice_scoring_value_not_a_choice_id: "The answer key names a choice this question does not have. Every value in entry.scoring_data has to be one of the choice ids.",
        matching_questions_missing: "A matching question needs its prompts in entry.interaction_data.questions.",
        matching_question_id_duplicate: "Two prompts in this matching question share one id.",
        matching_question_id_invalid: "One prompt in this matching question has no id Morrow can read.",
        matching_scoring_value_not_an_object: "The answer key of a matching question has to be an object keyed by prompt id.",
        matching_scoring_value_keys_mismatch: "The answer key does not name exactly the prompts this matching question holds.",
        matching_edit_data_matches_missing: "A matching question needs entry.scoring_data.edit_data.matches, covering every prompt.",
        matching_edit_data_matches_mismatch: "The match list does not cover exactly the prompts this matching question holds, once each.",
        numeric_scoring_value_not_a_number: "A numeric question needs a number as its answer.",
        numeric_response_invalid: "A numeric response needs a unique id, a supported response type and valid numeric values for that type.",
        numeric_units_blank: "The units on this numeric question are empty. Name the units or leave them out.",
        numeric_dimensions_invalid: "The accepted range on this numeric question needs numbers for the values it names.",
        numeric_dimensions_min_above_max: "The lowest accepted value on this numeric question is above the highest.",
        rich_fill_blanks_missing: "A fill-in-the-blank question needs at least one blank in entry.interaction_data.",
        rich_fill_blank_id_duplicate: "Two blanks in this question share one id.",
        rich_fill_blank_id_invalid: "One blank in this question has no id Morrow can read.",
        rich_fill_blank_kind_unreadable: "Morrow cannot tell what kind one blank is. Morrow reads a typed blank (openEntry), a listed-choice blank (dropdown or TextInChoices), and a word-bank blank.",
        rich_fill_open_entry_answers_missing: "A typed blank needs at least one answer, and no answer may be empty.",
        rich_fill_text_in_choices_too_few: "A listed-choice blank needs at least two choices.",
        rich_fill_text_in_choices_value_not_listed: "The correct value of a listed-choice blank is not one of the choices it lists.",
        rich_fill_word_bank_choices_too_few: "A word bank needs at least two choices.",
        rich_fill_word_bank_choice_id_duplicate: "Two word-bank choices share one id.",
        rich_fill_word_bank_choice_id_invalid: "One word-bank choice has no id Morrow can read.",
        rich_fill_scoring_ids_mismatch: "The word-bank scoring does not name exactly the blanks this question holds.",
        rich_fill_blank_answer_missing: "One word-bank blank has no answer.",
        rich_fill_blank_text_mismatch: "One word-bank blank shows text that is not its own answer.",
        rich_fill_choice_id_unknown: "One word-bank blank points at a choice that is not in the word bank.",
        rich_fill_body_blank_markers_mismatch: "The question body does not mark exactly the blanks this question holds. Each blank needs id=\"blank_<id>\" in the body.",
        rich_fill_working_item_body_answers_out_of_order: "The authoring copy of the body does not carry every answer in backticks in blank order.",
        create_entry_type_invalid: "Canvas can create only a QuestionItem here. Set entry_type to Item and supply the complete entry object.",
        create_points_not_positive: "When points_possible is present, it must be a positive number.",
        create_position_invalid: "When position is present, it must be a positive whole number.",
        create_item_body_missing: "A created question needs a non-empty entry.item_body.",
        create_calculator_type_invalid: "entry.calculator_type must be none, basic, or scientific.",
        create_deprecated_question_type: "Canvas marks fill-blank as deprecated. Create a rich-fill-blank question instead.",
        create_question_type_unsupported: "entry.interaction_type_slug must name one of the 12 question types Canvas supports for create.",
        create_required_data_missing: "A created question needs complete entry.interaction_data and entry.scoring_data objects.",
        create_scoring_algorithm_invalid: "entry.scoring_algorithm does not match this New Quizzes question type.",
        create_properties_invalid: "entry.properties must be an object when it is present.",
        create_answer_feedback_invalid: "Only a choice question may carry answer_feedback, and each feedback key must name one of its choices.",
        create_feedback_invalid: "entry.feedback may contain only text under neutral, correct, and incorrect.",
        create_uuid_invalid: "This question type requires canonical UUID values for its generated category, response, choice, or blank ids.",
        create_choice_position_invalid: "Each listed choice needs a one-based position that matches its order.",
        multi_answer_scoring_invalid: "A multiple-answer key needs a non-empty list of unique choice ids from this question.",
        choice_vary_points_invalid: "VaryPointsByAnswer scoring needs one finite point value for every choice id.",
        true_false_structure_invalid: "A true-false question needs named true and false choices and a boolean correct value.",
        categorization_structure_invalid: "A categorization question needs keyed categories and distractors with matching ids and a complete category order.",
        categorization_scoring_invalid: "Categorization scoring must name every category once and assign each correct distractor id at most once.",
        matching_structure_invalid: "A matching question needs unique answer text and a body for every prompt.",
        matching_scoring_value_invalid: "Each matching answer key value must name one unique answer from interaction_data.answers.",
        matching_edit_data_values_mismatch: "The matching edit data must reproduce each prompt and correct answer, and list every unused answer once as a distractor.",
        file_upload_structure_invalid: "A file-upload question needs a positive file count, restriction flags, and an empty scoring value.",
        formula_structure_invalid: "A formula question needs a formula, valid variables, numeric tolerance, and the declared number of generated solutions.",
        ordering_structure_invalid: "An ordering question needs keyed choices with matching ids and a scoring list that contains every choice once.",
        hot_spot_structure_invalid: "A hot-spot question needs an unsigned http or https image URL and valid normalized coordinates for its shape.",
        rich_fill_structure_invalid: "A rich fill-in-the-blank question needs its complete blank list, working body, and word-bank reuse setting when it uses a word bank.",
        rich_fill_scoring_row_invalid: "Each rich fill-in-the-blank scoring row must use a supported algorithm and complete data for its blank type.",
        essay_structure_invalid: "An essay question has invalid response settings, word limits, or grading notes.",
    };
    const QUIZ_ITEM_PAYLOAD_REASONS = Object.freeze(Object.keys(MESSAGES));
    function quizItemPayloadMessage(reason) {
        return MESSAGES[reason] ?? `Morrow refused this question payload: ${reason}.`;
    }
    return Object.freeze({ completeQuizItemPayloadReason, quizItemPayloadMessage });
  })();
  /* END GENERATED NEW QUIZ ITEM PAYLOAD CONTRACT */

  /**
   * The relative media rule.
   *
   * A create is judged on its own: every image in it must say what it shows. A
   * change to a question Canvas already holds is judged against that question
   * instead. Adding alternative text to one image must not be refused because a
   * different image in the same question still has none, which is exactly the
   * repair this rule exists to allow.
   *
   * It is relative per element, never per finding code. A change that keeps one
   * undescribed image and adds a second one carries the same code as the
   * question it started from, so a code comparison would let the new one
   * through. Findings are therefore matched by their exact element and counted:
   * a second copy of the same offending element is still refused. A finding
   * that names no element, which is unreadable markup or a payload deeper than
   * this rule reads, matches nothing and is always refused.
   *
   * connector/extension/src/item-bank-guard.js holds the one implementation.
   * Chrome evaluates this content script without module scope, so this copy
   * lives here, and scripts/test/canvas-new-quiz-media-rule.test.mjs runs both
   * over the same fixtures and fails if they disagree.
   */
  const NEW_QUIZ_MEDIA_RULE = (() => {
    const MEDIA_ELEMENTS = ["img", "audio", "video"];
    const MEDIA_SRC_PREFIXES = ["https://", "/courses/", "/api/v1/files/"];
    const MEDIA_TAG = /<\s*(?:img|audio|video)\b/i;
    const TAG = /<!--[\s\S]*?-->|<(?:"[^"]*"|'[^']*'|[^'">])*>/g;
    const TAG_NAME = /^<\s*(\/?)\s*([a-zA-Z][^\s/>]*)/;
    // The rule reads an unquoted attribute value as well, because it only
    // counts elements and never rewrites one.
    const MEDIA_ATTRIBUTE = /^\s+([A-Za-z_:][-A-Za-z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/;
    const RAW_TEXT = ["script", "style", "iframe", "object", "embed", "textarea", "title"];
    const MAX_DEPTH = 32;
    const plain = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);

    function mediaElements(value) {
      const elements = [];
      let rawText = "";
      for (const match of value.matchAll(TAG)) {
        const tag = match[0];
        if (tag.startsWith("<!--")) continue;
        const parsed = TAG_NAME.exec(tag);
        if (!parsed) continue;
        const closing = parsed[1] === "/";
        const name = parsed[2].toLowerCase();
        if (rawText) {
          if (closing && name === rawText) rawText = "";
          continue;
        }
        if (RAW_TEXT.includes(name)) {
          if (!closing && !tag.endsWith("/>")) rawText = name;
          continue;
        }
        if (closing || !MEDIA_ELEMENTS.includes(name)) continue;
        elements.push({ name, tag });
      }
      return { elements, open: rawText !== "" };
    }

    function mediaTagAttributes(tag) {
      const open = TAG_NAME.exec(tag);
      if (!open || open[1] === "/" || !tag.endsWith(">")) return null;
      let rest = tag.slice(open[0].length, tag.length - (tag.endsWith("/>") ? 2 : 1));
      const attributes = new Map();
      while (rest.trim().length > 0) {
        const match = MEDIA_ATTRIBUTE.exec(rest);
        if (!match) return null;
        const name = match[1].toLowerCase();
        if (attributes.has(name)) return null;
        attributes.set(name, match[2] ?? match[3] ?? match[4] ?? "");
        rest = rest.slice(match[0].length);
      }
      return attributes;
    }

    function stringMediaFindings(value, findings) {
      if (!MEDIA_TAG.test(value)) return;
      const scan = mediaElements(value);
      if (scan.open) {
        findings.push({ reason: "media_markup_unreadable", tag: "" });
        return;
      }
      for (const element of scan.elements) {
        const attributes = mediaTagAttributes(element.tag);
        if (!attributes) {
          findings.push({ reason: "media_markup_unreadable", tag: "" });
          continue;
        }
        // Presence, not content: alt="" is how a decorative image is marked, and
        // it is the author's answer rather than a missing one.
        if (element.name === "img" && !attributes.has("alt")) findings.push({ reason: "media_image_alt_missing", tag: element.tag });
        const source = attributes.get("src");
        if (source !== undefined && !MEDIA_SRC_PREFIXES.some((prefix) => source.startsWith(prefix))) {
          findings.push({ reason: "media_src_unsupported", tag: element.tag });
        }
      }
    }

    function mediaFindings(value, depth = 0, findings = []) {
      if (depth > MAX_DEPTH) {
        findings.push({ reason: "payload_too_deep", tag: "" });
        return findings;
      }
      if (typeof value === "string") stringMediaFindings(value, findings);
      else if (Array.isArray(value)) for (const member of value) mediaFindings(member, depth + 1, findings);
      else if (plain(value)) for (const child of Object.values(value)) mediaFindings(child, depth + 1, findings);
      return findings;
    }

    function newMediaReason(proposed, stored) {
      const held = new Map();
      for (const finding of mediaFindings(stored)) {
        if (!finding.tag) continue;
        const key = `${finding.reason} ${finding.tag}`;
        held.set(key, (held.get(key) || 0) + 1);
      }
      for (const finding of mediaFindings(proposed)) {
        const key = `${finding.reason} ${finding.tag}`;
        const count = finding.tag ? held.get(key) || 0 : 0;
        if (count === 0) return finding.reason;
        held.set(key, count - 1);
      }
      return null;
    }

    // The complete payload contract checks media before anything else and stops
    // at the first problem, so a media problem the stored question already
    // carries would hide every rule after it. Once newMediaReason has proved
    // this change adds no media problem, every media problem left in it is one
    // Canvas already holds. Replacing each of those elements with one that
    // carries no problem lets the rest of the contract run unchanged. This copy
    // is only ever validated; the payload sent to Canvas is never rewritten.
    const HELD_MEDIA = '<img alt="" src="https://morrow.invalid/held-media">';

    function withoutHeldMedia(value) {
      const tags = [...new Set(mediaFindings(value).map((finding) => finding.tag).filter(Boolean))];
      if (tags.length === 0) return value;
      const replace = (node, depth) => {
        if (depth > MAX_DEPTH) return node;
        if (typeof node === "string") {
          let text = node;
          for (const tag of tags) text = text.split(tag).join(HELD_MEDIA);
          return text;
        }
        if (Array.isArray(node)) return node.map((member) => replace(member, depth + 1));
        if (plain(node)) return Object.fromEntries(Object.entries(node).map(([key, child]) => [key, replace(child, depth + 1)]));
        return node;
      };
      return replace(value, 0);
    }

    return { mediaFindings, newMediaReason, withoutHeldMedia };
  })();

  function currentCanvasCourseId() {
    const match = location.pathname.match(/(?:^|\/)courses\/([1-9][0-9]*)(?:\/|$)/);
    if (!match) throw new Error("canvas_course_context_missing");
    return match[1];
  }

  function pageId(value) {
    if (typeof value !== "string" && !(typeof value === "number" && Number.isSafeInteger(value))) return null;
    return /^[1-9][0-9]{0,18}$/.test(String(value)) ? String(value) : null;
  }

  async function bodyDigest(body) {
    return [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body)))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  async function pageJson(url, expiresAt) {
    const response = await fetch(url, { credentials: "include", cache: "no-store", redirect: "error", headers: { Accept: "application/json+canvas-string-ids" }, signal: requestSignal(expiresAt) });
    if (!response.ok) { cancelResponseBody(response); throw new Error("page_check_unavailable"); }
    return JSON.parse(await readBounded(response));
  }

  function courseId(value) {
    return pageId(value);
  }

  function trimmedCourseField(value, max = 120) {
    if (typeof value !== "string") return undefined;
    const trimmed = value.trim().slice(0, max);
    return trimmed ? trimmed : undefined;
  }

  function courseSummary(value) {
    const id = courseId(value?.id);
    const name = typeof value?.name === "string" ? value.name.trim().slice(0, 300) : "";
    if (!id || !name) return null;
    const code = trimmedCourseField(value?.course_code);
    const term = trimmedCourseField(value?.term?.name);
    const role = trimmedCourseField(value?.enrollments?.[0]?.type);
    const favorite = typeof value?.is_favorite === "boolean" ? value.is_favorite : undefined;
    const published = typeof value?.workflow_state === "string" ? value.workflow_state === "available" : undefined;
    return {
      id,
      name,
      ...(code !== undefined ? { code } : {}),
      ...(term !== undefined ? { term } : {}),
      ...(role !== undefined ? { role } : {}),
      ...(favorite !== undefined ? { favorite } : {}),
      ...(published !== undefined ? { published } : {}),
    };
  }

  async function courseJson(id, expiresAt) {
    const exactId = courseId(id);
    if (!exactId) throw new Error("canvas_course_id_invalid");
    const response = await fetch(new URL(`/api/v1/courses/${exactId}`, location.origin), {
      credentials: "include",
      headers: { Accept: "application/json+canvas-string-ids" },
      cache: "no-store",
      redirect: "error",
      signal: requestSignal(expiresAt),
    });
    if (!response.ok) { cancelResponseBody(response); throw new Error(`canvas_course_http_${response.status}`); }
    const course = JSON.parse(await readBounded(response));
    if (courseId(course?.id) !== exactId) throw new Error("canvas_course_mismatch");
    return course;
  }

  function discoveryUrl(value) {
    if (!value) return null;
    if (typeof value !== "string" || new TextEncoder().encode(value).byteLength > MAX_DISCOVERY_NEXT_BYTES) {
      throw new Error("canvas_courses_next_invalid");
    }
    let url;
    try { url = new URL(value); } catch { throw new Error("canvas_courses_next_invalid"); }
    const authority = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i.exec(value)?.[1] || "";
    if (url.protocol !== "https:" || url.origin !== location.origin || url.pathname !== "/api/v1/courses"
      || authority.includes("@") || url.username || url.password || value.includes("#")) {
      throw new Error("canvas_courses_next_invalid");
    }
    return url;
  }

  async function listCourses(nextValue, expiresAt) {
    const url = nextValue === undefined
      ? new URL(`/api/v1/courses?enrollment_state=active&include[]=term&include[]=favorites&per_page=${MAX_DISCOVERED_COURSES}&page=1`, location.origin)
      : discoveryUrl(nextValue);
    if (!url) throw new Error("canvas_courses_next_invalid");
    const response = await fetch(url, {
      credentials: "include",
      headers: { Accept: "application/json+canvas-string-ids" },
      cache: "no-store",
      redirect: "error",
      signal: requestSignal(expiresAt),
    });
    if (!response.ok) { cancelResponseBody(response); throw new Error(`canvas_courses_http_${response.status}`); }
    const courses = JSON.parse(await readBounded(response));
    if (!Array.isArray(courses) || courses.length > MAX_DISCOVERED_COURSES) throw new Error("canvas_courses_invalid");
    const next = discoveryUrl(nextLink(response.headers.get("Link"), location.origin, url.pathname));
    if (next?.href === url.href) throw new Error("canvas_courses_next_invalid");
    return { courses: courses.map(courseSummary).filter(Boolean), complete: next === null, pageUrl: url.href, nextUrl: next?.href || null };
  }

  async function checkedCourse(id, expiresAt) {
    const [profile, course] = await Promise.all([canvasProfile(false, expiresAt), courseJson(id, expiresAt)]);
    const summary = courseSummary(course);
    if (!summary) throw new Error("canvas_course_invalid");
    return { profile, course: summary };
  }

  async function itemBankCourseTabs(id, expiresAt) {
    const exactId = courseId(id);
    if (!exactId) throw new Error("canvas_course_id_invalid");
    const [checked, response] = await Promise.all([
      checkedCourse(exactId, expiresAt),
      fetch(new URL(`/api/v1/courses/${exactId}/tabs`, location.origin), {
        credentials: "include",
        headers: { Accept: "application/json+canvas-string-ids" },
        cache: "no-store",
        redirect: "error",
        signal: requestSignal(expiresAt),
      }),
    ]);
    if (!response.ok) { cancelResponseBody(response); throw new Error(`canvas_item_bank_tabs_http_${response.status}`); }
    const tabs = JSON.parse(await readBounded(response));
    if (!Array.isArray(tabs) || tabs.length > 1_000) throw new Error("canvas_item_bank_tabs_invalid");
    return {
      ...checked,
      tabs: tabs.map((tab) => ({
        ...(typeof tab?.id === "string" ? { id: tab.id } : {}),
        ...(typeof tab?.type === "string" ? { type: tab.type } : {}),
        ...(typeof tab?.label === "string" ? { label: tab.label } : {}),
        ...(typeof tab?.html_url === "string" ? { html_url: tab.html_url } : {}),
      })),
    };
  }

  // Wave W, ported from a reference page-integrity check. A whole-body rich HTML write
  // re-types a document from a read the privacy scrubber and the HTML sanitizer may have
  // rewritten, so it can persist a placeholder, store markup as text, drop most of the page,
  // repeat the page on itself, or silently lose an embed. These checks compare the proposed body
  // with the live pre-image and refuse before send. Reasons carry counts only, never page text.
  const INTEGRITY_PLACEHOLDER = /\[\s*[^\]]*(?:removed|learner)[^\]]*\]|\bStudent_[A-Za-z0-9_-]+|\bStudent A[1-9][0-9]*\b|\blearner_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
  const INTEGRITY_ESCAPED_TAG = /&lt;\/?[a-zA-Z][a-zA-Z0-9]*(?:\s|&gt;|\/)/g;
  const INTEGRITY_REAL_TAG = /<[a-zA-Z][a-zA-Z0-9]*[\s/>]/g;
  const INTEGRITY_EMBEDS = ["iframe", "video", "audio", "object", "embed"];
  const INTEGRITY_LARGE_REMOVAL_MIN_CHARS = 400;
  const INTEGRITY_LARGE_REMOVAL_KEEP_RATIO = 0.5;
  const INTEGRITY_DUPLICATION_MIN_BEFORE_CHARS = 400;
  const INTEGRITY_DUPLICATION_MIN_GROWTH_RATIO = 1.5;
  const INTEGRITY_DUPLICATION_SPAN_CHARS = 200;
  const INTEGRITY_DUPLICATION_MIN_SPAN_CHARS = 120;
  const INTEGRITY_DUPLICATION_MIN_REPEATED_SPANS = 3;

  function integrityVisibleText(html) {
    const decoded = String(html || "")
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<(script|style|textarea|title)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
      .replace(/<[^>]*>/g, " ")
      .replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);?/g, (entity, body) => {
        if (body[0] === "#") {
          const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
          return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : " ";
        }
        const named = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ", ndash: "-", mdash: "-", hellip: "..." };
        return Object.hasOwn(named, body.toLowerCase()) ? named[body.toLowerCase()] : " ";
      });
    return decoded.replace(/\s+/g, " ").trim();
  }

  function integrityDuplicationSpans(beforeText) {
    const words = beforeText.split(" ");
    const spans = [];
    let current = [];
    let currentLength = 0;
    for (const word of words) {
      current.push(word);
      currentLength += word.length + 1;
      if (currentLength >= INTEGRITY_DUPLICATION_SPAN_CHARS) {
        spans.push(current.join(" "));
        current = [];
        currentLength = 0;
      }
    }
    if (current.length) {
      const tail = current.join(" ");
      if (spans.length && tail.length < INTEGRITY_DUPLICATION_MIN_SPAN_CHARS) spans[spans.length - 1] += ` ${tail}`;
      else spans.push(tail);
    }
    return spans.filter((span) => span.length >= INTEGRITY_DUPLICATION_MIN_SPAN_CHARS);
  }

  function integrityDuplicatedContent(beforeText, afterText) {
    if (beforeText.length < INTEGRITY_DUPLICATION_MIN_BEFORE_CHARS) return null;
    if (afterText.length < beforeText.length * INTEGRITY_DUPLICATION_MIN_GROWTH_RATIO) return null;
    const count = (text, needle) => needle ? text.split(needle).length - 1 : 0;
    if (count(afterText, beforeText) >= 2) {
      return { reason: "duplicated_content", repeated_spans: "all", before_chars: beforeText.length, after_chars: afterText.length };
    }
    const repeatedCount = [...new Set(integrityDuplicationSpans(beforeText))]
      .filter((span) => count(afterText, span) >= 2 && count(afterText, span) > count(beforeText, span)).length;
    if (repeatedCount >= INTEGRITY_DUPLICATION_MIN_REPEATED_SPANS) {
      return { reason: "duplicated_content", repeated_spans: repeatedCount, before_chars: beforeText.length, after_chars: afterText.length };
    }
    return null;
  }

  function embedCensus(html) {
    const counts = {};
    for (const tag of INTEGRITY_EMBEDS) counts[tag] = (String(html || "").match(new RegExp(`<${tag}\\b`, "gi")) || []).length;
    counts.lti = (String(html || "").match(/(?:href|src)\s*=\s*["'][^"']*(?:\/lti(?:\/|_launch)|\blti_launch\b|\btool_launch\b|\/external_tools\/[^"']*\/launch)|\bdata-lti\b/gi) || []).length;
    return counts;
  }

  function integritySentences(text) {
    return String(text || "").split(/(?<=[.!?])\s+/u).map((entry) => entry.trim()).filter((entry) => entry.length >= 20);
  }

  function sentenceConservationRefusals(beforeText, afterText, declaredRemovals = []) {
    const declared = new Set((Array.isArray(declaredRemovals) ? declaredRemovals : []).map((entry) => String(entry).trim()));
    const count = (text, needle) => needle ? text.split(needle).length - 1 : 0;
    const refusals = [];
    for (const sentence of integritySentences(beforeText)) {
      if (declared.has(sentence)) continue;
      if (count(afterText, sentence) < count(beforeText, sentence)) refusals.push({ reason: "sentence_removed", count: 1 });
    }
    for (const sentence of integritySentences(afterText)) {
      if (declared.has(sentence)) continue;
      if (count(afterText, sentence) > count(beforeText, sentence)) refusals.push({ reason: "sentence_duplicated", count: 1 });
    }
    return refusals;
  }

  function bodyIntegrityRefusals(before, after, declaredRemovals = []) {
    const beforeHtml = String(before || "");
    const afterHtml = String(after || "");
    const refusals = [];
    const beforePlaceholders = (beforeHtml.match(INTEGRITY_PLACEHOLDER) || []).length;
    const afterPlaceholders = (afterHtml.match(INTEGRITY_PLACEHOLDER) || []).length;
    if (afterPlaceholders > beforePlaceholders) refusals.push({ reason: "scrub_placeholder", count: afterPlaceholders - beforePlaceholders });
    const escaped = (afterHtml.match(INTEGRITY_ESCAPED_TAG) || []).length - (beforeHtml.match(INTEGRITY_ESCAPED_TAG) || []).length;
    if (escaped > 0 && escaped >= (afterHtml.match(INTEGRITY_REAL_TAG) || []).length) refusals.push({ reason: "escaped_markup", count: escaped });
    const beforeText = integrityVisibleText(beforeHtml);
    const afterText = integrityVisibleText(afterHtml);
    if (beforeText.length >= INTEGRITY_LARGE_REMOVAL_MIN_CHARS && afterText.length < beforeText.length * INTEGRITY_LARGE_REMOVAL_KEEP_RATIO) {
      refusals.push({ reason: "large_removal", before_chars: beforeText.length, after_chars: afterText.length });
    }
    const duplicated = integrityDuplicatedContent(beforeText, afterText);
    if (duplicated) refusals.push(duplicated);
    const beforeEmbeds = embedCensus(beforeHtml);
    const afterEmbeds = embedCensus(afterHtml);
    const lost = Object.keys(beforeEmbeds).filter((kind) => afterEmbeds[kind] < beforeEmbeds[kind]);
    if (lost.length) refusals.push({ reason: "lost_embeds", lost });
    refusals.push(...sentenceConservationRefusals(beforeText, afterText, declaredRemovals));
    return refusals;
  }

  function integrityRefusalMessage(refusals) {
    const reasons = new Set(refusals.map((refusal) => refusal.reason === "scrub_placeholder" ? "it would add a hidden privacy label"
      : refusal.reason === "escaped_markup" ? "it would store HTML as visible text"
      : refusal.reason === "large_removal" ? "it would remove most of the visible text"
      : refusal.reason === "duplicated_content" ? "it would repeat the current text"
      : refusal.reason === "lost_embeds" ? "it would remove embedded video or other media"
      : refusal.reason === "sentence_removed" ? "it would drop a sentence the plan did not name"
      : refusal.reason === "sentence_duplicated" ? "it would repeat a sentence"
      : "it would change the content in a way Morrow cannot verify"));
    return `This change would lose part of the content: ${[...reasons].join("; ")}. Morrow did not save it. Edit one phrase at a time with the text repair, or ask for the complete text to go through review.`;
  }

  // The operations that can still send a whole rich body on an update. Creates are not listed:
  // creating an object has no live pre-image to compare, and a create never removes content.
  const WHOLE_BODY_UPDATE_FIELDS = [
    { key: "PUT /v1/courses/{course_id}/pages/{url_or_id}#update_create_page_courses", field: "wiki_page_body", body: "body" },
    { key: "PUT /v1/courses/{course_id}/front_page#update_create_front_page_courses", field: "wiki_page_body", body: "body" },
    { key: "PUT /v1/courses/{course_id}/assignments/{id}#edit_assignment", field: "assignment_description", body: "description" },
    { key: "PUT /v1/courses/{course_id}/discussion_topics/{topic_id}#update_topic_courses", field: "message", body: "message" },
    { key: "PUT /v1/courses/{course_id}/quizzes/{id}#edit_quiz", field: "quiz_description", body: "description" },
    { key: "PUT /v1/calendar_events/{id}#update_calendar_event", field: "calendar_event_description", body: "description" },
    { key: "PUT /v1/courses/{id}#update_course", field: "course_syllabus_body", body: "syllabus_body" },
  ];

  async function readWholeBodyPreImage(url, expiresAt) {
    const response = await fetch(url, { credentials: "include", cache: "no-store", redirect: "error", headers: { Accept: "application/json+canvas-string-ids" }, signal: requestSignal(expiresAt) });
    if (response.status === 404) { cancelResponseBody(response); return null; }
    if (!response.ok) { cancelResponseBody(response); throw new Error("canvas_whole_body_source_unavailable: Morrow could not read the current content before changing it, so no change was sent."); }
    return JSON.parse(await readBounded(response));
  }

  async function checkWholeBodyIntegrity(operation, args, url, expiresAt) {
    const target = WHOLE_BODY_UPDATE_FIELDS.find((candidate) => candidate.key === operation.key);
    if (!target || typeof args[target.field] !== "string") return;
    const before = await readWholeBodyPreImage(url, expiresAt);
    if (!before || typeof before[target.body] !== "string") return;
    const expectedDigest = args.morrow_expected_body_sha256;
    if (typeof expectedDigest !== "string" || !/^[0-9a-f]{64}$/.test(expectedDigest)) {
      throw new Error("canvas_whole_body_unguarded: Morrow sent nothing. This change would replace the whole text. Use the text repair to change one phrase, so the rest of the content stays as it is.");
    }
    if (await bodyDigest(stableUrlText(before[target.body])) !== expectedDigest) {
      throw new Error("canvas_whole_body_stale: The content changed after this change was prepared. No change was sent. Prepare it again.");
    }
    const declared = args._morrow?.declared_removals ?? args.declared_removals;
    const refusals = bodyIntegrityRefusals(before[target.body], args[target.field], declared);
    if (refusals.length) throw new Error(`canvas_whole_body_refused: ${integrityRefusalMessage(refusals)}`);
  }

  function pageTextChange(body, find, replacement) {
    const escape = (text) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    if (typeof body !== "string" || typeof find !== "string" || !find || typeof replacement !== "string" || find === replacement) throw new Error("page_text_invalid");
    const anchor = escape(find);
    const start = body.indexOf(anchor);
    if (start < 0 || body.indexOf(anchor, start + 1) !== -1) throw new Error("page_text_not_unique");
    const end = start + anchor.length;
    // Wave W, from the reference truncated-quote rule: a quote sliced mid-word (for
    // example "objecti" replaced by "objectives") leaves "objectivesves". Refuse any replacement
    // that starts or ends inside a word, or that would repeat the words next to the match.
    const WORD = /[A-Za-z0-9]/;
    const matched = body.slice(start, end);
    const midStart = start > 0 && WORD.test(body[start - 1]) && WORD.test(matched[0] || "");
    const midEnd = end < body.length && WORD.test(body[end]) && WORD.test(matched[matched.length - 1] || "");
    const words = (value) => (String(value || "").toLowerCase().match(/[a-z0-9]+/g) || []);
    const boundaryError = () => new Error("page_text_word_boundary: This phrase starts or ends in the middle of a word, so replacing it would corrupt or duplicate the text. Select complete words and try again.");
    if (midStart || midEnd) {
      const suffixWord = midEnd ? (/^[A-Za-z0-9]+/.exec(body.slice(end)) || [""])[0].toLowerCase() : "";
      const prefixWord = midStart ? (/[A-Za-z0-9]+$/.exec(body.slice(0, start)) || [""])[0].toLowerCase() : "";
      const expandsToWords = /\s/.test(replacement.trim());
      const rightDuplicate = Boolean(midEnd && suffixWord && (replacement.toLowerCase().endsWith(suffixWord) || replacement.length > matched.length));
      const leftDuplicate = Boolean(midStart && prefixWord && (replacement.toLowerCase().startsWith(prefixWord) || replacement.length > matched.length));
      if (/\s/.test(matched.trim()) || expandsToWords || rightDuplicate || leftDuplicate) throw boundaryError();
    }
    const matchedWords = words(matched);
    const replaceWords = words(replacement);
    if (replaceWords.length) {
      const suffixWords = words(body.slice(end));
      let commonPrefix = 0;
      while (commonPrefix < Math.min(matchedWords.length, replaceWords.length) && matchedWords[commonPrefix] === replaceWords[commonPrefix]) commonPrefix += 1;
      if (replaceWords.length > commonPrefix && suffixWords.length) {
        for (let k = Math.min(replaceWords.length, suffixWords.length); k > 1; k -= 1) {
          if (replaceWords.slice(-k).join(" ") === suffixWords.slice(0, k).join(" ")) throw boundaryError();
        }
        if (suffixWords.length === 1 && suffixWords[0].length >= 3 && replaceWords[replaceWords.length - 1] === suffixWords[0]
          && (matchedWords.length === 0 || matchedWords[matchedWords.length - 1] !== suffixWords[0])) throw boundaryError();
      }
      const prefixWords = words(body.slice(0, start));
      let commonSuffix = 0;
      while (commonSuffix < Math.min(matchedWords.length, replaceWords.length) && matchedWords[matchedWords.length - 1 - commonSuffix] === replaceWords[replaceWords.length - 1 - commonSuffix]) commonSuffix += 1;
      if (replaceWords.length > commonSuffix && prefixWords.length) {
        for (let k = Math.min(replaceWords.length, prefixWords.length); k > 1; k -= 1) {
          if (replaceWords.slice(0, k).join(" ") === prefixWords.slice(-k).join(" ")) throw boundaryError();
        }
      }
    }
    for (const entity of body.matchAll(/&(?:#[0-9]+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);?/g)) {
      const entityStart = entity.index;
      const entityEnd = entityStart + entity[0].length;
      if ((entityStart < start && start < entityEnd) || (entityStart < end && end < entityEnd)) throw new Error("page_text_inside_entity");
    }
    const tags = /<!--[\s\S]*?-->|<(?:(?:"[^"]*"|'[^']*'|[^'">])*)>/g;
    let blocked = false;
    for (const match of body.matchAll(tags)) {
      const at = match.index;
      if (at >= end) break;
      if (at + match[0].length > start) throw new Error("page_text_inside_markup");
      if (/^<(script|style|iframe|object|embed|textarea|title)\b/i.test(match[0])) blocked = true;
      if (/^<\/(script|style|iframe|object|embed|textarea|title)\s*>/i.test(match[0])) blocked = false;
    }
    if (blocked) throw new Error("page_text_inside_embedded_content");
    return body.slice(0, start) + escape(replacement) + body.slice(end);
  }

  /* BEGIN TABLE CAPTIONS */
  // A-1: the same data-table caption rule the gateway runs, kept here because a guarded
  // patch builds its whole body at send time. Behavior parity is pinned by
  // scripts/test/table-captions-copy.test.mjs against packages/mcp-server/dist/table-captions.js.
  const TABLE_CAPTION_PACKED_ENTITIES = [
    "*AElig:c6;*AMP:26;*Aacute:c1;Abreve:102;*Acirc:c2;Acy:410;Afr:1d504;*Agrave:c0;Alpha:391;Amacr:100;And:2a53;",
    "Aogon:104;Aopf:1d538;ApplyFunction:2061;*Aring:c5;Ascr:1d49c;Assign:2254;*Atilde:c3;*Auml:c4;Backslash:2216;",
    "Barv:2ae7;Barwed:2306;Bcy:411;Because:2235;Bernoullis:212c;Beta:392;Bfr:1d505;Bopf:1d539;Breve:2d8;Bscr:212c",
    ";Bumpeq:224e;CHcy:427;*COPY:a9;Cacute:106;Cap:22d2;CapitalDifferentialD:2145;Cayleys:212d;Ccaron:10c;*Ccedil",
    ":c7;Ccirc:108;Cconint:2230;Cdot:10a;Cedilla:b8;CenterDot:b7;Cfr:212d;Chi:3a7;CircleDot:2299;CircleMinus:2296",
    ";CirclePlus:2295;CircleTimes:2297;ClockwiseContourIntegral:2232;CloseCurlyDoubleQuote:201d;CloseCurlyQuote:2",
    "019;Colon:2237;Colone:2a74;Congruent:2261;Conint:222f;ContourIntegral:222e;Copf:2102;Coproduct:2210;CounterC",
    "lockwiseContourIntegral:2233;Cross:2a2f;Cscr:1d49e;Cup:22d3;CupCap:224d;DD:2145;DDotrahd:2911;DJcy:402;DScy:",
    "405;DZcy:40f;Dagger:2021;Darr:21a1;Dashv:2ae4;Dcaron:10e;Dcy:414;Del:2207;Delta:394;Dfr:1d507;DiacriticalAcu",
    "te:b4;DiacriticalDot:2d9;DiacriticalDoubleAcute:2dd;DiacriticalGrave:60;DiacriticalTilde:2dc;Diamond:22c4;Di",
    "fferentialD:2146;Dopf:1d53b;Dot:a8;DotDot:20dc;DotEqual:2250;DoubleContourIntegral:222f;DoubleDot:a8;DoubleD",
    "ownArrow:21d3;DoubleLeftArrow:21d0;DoubleLeftRightArrow:21d4;DoubleLeftTee:2ae4;DoubleLongLeftArrow:27f8;Dou",
    "bleLongLeftRightArrow:27fa;DoubleLongRightArrow:27f9;DoubleRightArrow:21d2;DoubleRightTee:22a8;DoubleUpArrow",
    ":21d1;DoubleUpDownArrow:21d5;DoubleVerticalBar:2225;DownArrow:2193;DownArrowBar:2913;DownArrowUpArrow:21f5;D",
    "ownBreve:311;DownLeftRightVector:2950;DownLeftTeeVector:295e;DownLeftVector:21bd;DownLeftVectorBar:2956;Down",
    "RightTeeVector:295f;DownRightVector:21c1;DownRightVectorBar:2957;DownTee:22a4;DownTeeArrow:21a7;Downarrow:21",
    "d3;Dscr:1d49f;Dstrok:110;ENG:14a;*ETH:d0;*Eacute:c9;Ecaron:11a;*Ecirc:ca;Ecy:42d;Edot:116;Efr:1d508;*Egrave:",
    "c8;Element:2208;Emacr:112;EmptySmallSquare:25fb;EmptyVerySmallSquare:25ab;Eogon:118;Eopf:1d53c;Epsilon:395;E",
    "qual:2a75;EqualTilde:2242;Equilibrium:21cc;Escr:2130;Esim:2a73;Eta:397;*Euml:cb;Exists:2203;ExponentialE:214",
    "7;Fcy:424;Ffr:1d509;FilledSmallSquare:25fc;FilledVerySmallSquare:25aa;Fopf:1d53d;ForAll:2200;Fouriertrf:2131",
    ";Fscr:2131;GJcy:403;*GT:3e;Gamma:393;Gammad:3dc;Gbreve:11e;Gcedil:122;Gcirc:11c;Gcy:413;Gdot:120;Gfr:1d50a;G",
    "g:22d9;Gopf:1d53e;GreaterEqual:2265;GreaterEqualLess:22db;GreaterFullEqual:2267;GreaterGreater:2aa2;GreaterL",
    "ess:2277;GreaterSlantEqual:2a7e;GreaterTilde:2273;Gscr:1d4a2;Gt:226b;HARDcy:42a;Hacek:2c7;Hat:5e;Hcirc:124;H",
    "fr:210c;HilbertSpace:210b;Hopf:210d;HorizontalLine:2500;Hscr:210b;Hstrok:126;HumpDownHump:224e;HumpEqual:224",
    "f;IEcy:415;IJlig:132;IOcy:401;*Iacute:cd;*Icirc:ce;Icy:418;Idot:130;Ifr:2111;*Igrave:cc;Im:2111;Imacr:12a;Im",
    "aginaryI:2148;Implies:21d2;Int:222c;Integral:222b;Intersection:22c2;InvisibleComma:2063;InvisibleTimes:2062;",
    "Iogon:12e;Iopf:1d540;Iota:399;Iscr:2110;Itilde:128;Iukcy:406;*Iuml:cf;Jcirc:134;Jcy:419;Jfr:1d50d;Jopf:1d541",
    ";Jscr:1d4a5;Jsercy:408;Jukcy:404;KHcy:425;KJcy:40c;Kappa:39a;Kcedil:136;Kcy:41a;Kfr:1d50e;Kopf:1d542;Kscr:1d",
    "4a6;LJcy:409;*LT:3c;Lacute:139;Lambda:39b;Lang:27ea;Laplacetrf:2112;Larr:219e;Lcaron:13d;Lcedil:13b;Lcy:41b;",
    "LeftAngleBracket:27e8;LeftArrow:2190;LeftArrowBar:21e4;LeftArrowRightArrow:21c6;LeftCeiling:2308;LeftDoubleB",
    "racket:27e6;LeftDownTeeVector:2961;LeftDownVector:21c3;LeftDownVectorBar:2959;LeftFloor:230a;LeftRightArrow:",
    "2194;LeftRightVector:294e;LeftTee:22a3;LeftTeeArrow:21a4;LeftTeeVector:295a;LeftTriangle:22b2;LeftTriangleBa",
    "r:29cf;LeftTriangleEqual:22b4;LeftUpDownVector:2951;LeftUpTeeVector:2960;LeftUpVector:21bf;LeftUpVectorBar:2",
    "958;LeftVector:21bc;LeftVectorBar:2952;Leftarrow:21d0;Leftrightarrow:21d4;LessEqualGreater:22da;LessFullEqua",
    "l:2266;LessGreater:2276;LessLess:2aa1;LessSlantEqual:2a7d;LessTilde:2272;Lfr:1d50f;Ll:22d8;Lleftarrow:21da;L",
    "midot:13f;LongLeftArrow:27f5;LongLeftRightArrow:27f7;LongRightArrow:27f6;Longleftarrow:27f8;Longleftrightarr",
    "ow:27fa;Longrightarrow:27f9;Lopf:1d543;LowerLeftArrow:2199;LowerRightArrow:2198;Lscr:2112;Lsh:21b0;Lstrok:14",
    "1;Lt:226a;Map:2905;Mcy:41c;MediumSpace:205f;Mellintrf:2133;Mfr:1d510;MinusPlus:2213;Mopf:1d544;Mscr:2133;Mu:",
    "39c;NJcy:40a;Nacute:143;Ncaron:147;Ncedil:145;Ncy:41d;NegativeMediumSpace:200b;NegativeThickSpace:200b;Negat",
    "iveThinSpace:200b;NegativeVeryThinSpace:200b;NestedGreaterGreater:226b;NestedLessLess:226a;NewLine:a;Nfr:1d5",
    "11;NoBreak:2060;NonBreakingSpace:a0;Nopf:2115;Not:2aec;NotCongruent:2262;NotCupCap:226d;NotDoubleVerticalBar",
    ":2226;NotElement:2209;NotEqual:2260;NotEqualTilde:2242,338;NotExists:2204;NotGreater:226f;NotGreaterEqual:22",
    "71;NotGreaterFullEqual:2267,338;NotGreaterGreater:226b,338;NotGreaterLess:2279;NotGreaterSlantEqual:2a7e,338",
    ";NotGreaterTilde:2275;NotHumpDownHump:224e,338;NotHumpEqual:224f,338;NotLeftTriangle:22ea;NotLeftTriangleBar",
    ":29cf,338;NotLeftTriangleEqual:22ec;NotLess:226e;NotLessEqual:2270;NotLessGreater:2278;NotLessLess:226a,338;",
    "NotLessSlantEqual:2a7d,338;NotLessTilde:2274;NotNestedGreaterGreater:2aa2,338;NotNestedLessLess:2aa1,338;Not",
    "Precedes:2280;NotPrecedesEqual:2aaf,338;NotPrecedesSlantEqual:22e0;NotReverseElement:220c;NotRightTriangle:2",
    "2eb;NotRightTriangleBar:29d0,338;NotRightTriangleEqual:22ed;NotSquareSubset:228f,338;NotSquareSubsetEqual:22",
    "e2;NotSquareSuperset:2290,338;NotSquareSupersetEqual:22e3;NotSubset:2282,20d2;NotSubsetEqual:2288;NotSucceed",
    "s:2281;NotSucceedsEqual:2ab0,338;NotSucceedsSlantEqual:22e1;NotSucceedsTilde:227f,338;NotSuperset:2283,20d2;",
    "NotSupersetEqual:2289;NotTilde:2241;NotTildeEqual:2244;NotTildeFullEqual:2247;NotTildeTilde:2249;NotVertical",
    "Bar:2224;Nscr:1d4a9;*Ntilde:d1;Nu:39d;OElig:152;*Oacute:d3;*Ocirc:d4;Ocy:41e;Odblac:150;Ofr:1d512;*Ograve:d2",
    ";Omacr:14c;Omega:3a9;Omicron:39f;Oopf:1d546;OpenCurlyDoubleQuote:201c;OpenCurlyQuote:2018;Or:2a54;Oscr:1d4aa",
    ";*Oslash:d8;*Otilde:d5;Otimes:2a37;*Ouml:d6;OverBar:203e;OverBrace:23de;OverBracket:23b4;OverParenthesis:23d",
    "c;PartialD:2202;Pcy:41f;Pfr:1d513;Phi:3a6;Pi:3a0;PlusMinus:b1;Poincareplane:210c;Popf:2119;Pr:2abb;Precedes:",
    "227a;PrecedesEqual:2aaf;PrecedesSlantEqual:227c;PrecedesTilde:227e;Prime:2033;Product:220f;Proportion:2237;P",
    "roportional:221d;Pscr:1d4ab;Psi:3a8;*QUOT:22;Qfr:1d514;Qopf:211a;Qscr:1d4ac;RBarr:2910;*REG:ae;Racute:154;Ra",
    "ng:27eb;Rarr:21a0;Rarrtl:2916;Rcaron:158;Rcedil:156;Rcy:420;Re:211c;ReverseElement:220b;ReverseEquilibrium:2",
    "1cb;ReverseUpEquilibrium:296f;Rfr:211c;Rho:3a1;RightAngleBracket:27e9;RightArrow:2192;RightArrowBar:21e5;Rig",
    "htArrowLeftArrow:21c4;RightCeiling:2309;RightDoubleBracket:27e7;RightDownTeeVector:295d;RightDownVector:21c2",
    ";RightDownVectorBar:2955;RightFloor:230b;RightTee:22a2;RightTeeArrow:21a6;RightTeeVector:295b;RightTriangle:",
    "22b3;RightTriangleBar:29d0;RightTriangleEqual:22b5;RightUpDownVector:294f;RightUpTeeVector:295c;RightUpVecto",
    "r:21be;RightUpVectorBar:2954;RightVector:21c0;RightVectorBar:2953;Rightarrow:21d2;Ropf:211d;RoundImplies:297",
    "0;Rrightarrow:21db;Rscr:211b;Rsh:21b1;RuleDelayed:29f4;SHCHcy:429;SHcy:428;SOFTcy:42c;Sacute:15a;Sc:2abc;Sca",
    "ron:160;Scedil:15e;Scirc:15c;Scy:421;Sfr:1d516;ShortDownArrow:2193;ShortLeftArrow:2190;ShortRightArrow:2192;",
    "ShortUpArrow:2191;Sigma:3a3;SmallCircle:2218;Sopf:1d54a;Sqrt:221a;Square:25a1;SquareIntersection:2293;Square",
    "Subset:228f;SquareSubsetEqual:2291;SquareSuperset:2290;SquareSupersetEqual:2292;SquareUnion:2294;Sscr:1d4ae;",
    "Star:22c6;Sub:22d0;Subset:22d0;SubsetEqual:2286;Succeeds:227b;SucceedsEqual:2ab0;SucceedsSlantEqual:227d;Suc",
    "ceedsTilde:227f;SuchThat:220b;Sum:2211;Sup:22d1;Superset:2283;SupersetEqual:2287;Supset:22d1;*THORN:de;TRADE",
    ":2122;TSHcy:40b;TScy:426;Tab:9;Tau:3a4;Tcaron:164;Tcedil:162;Tcy:422;Tfr:1d517;Therefore:2234;Theta:398;Thic",
    "kSpace:205f,200a;ThinSpace:2009;Tilde:223c;TildeEqual:2243;TildeFullEqual:2245;TildeTilde:2248;Topf:1d54b;Tr",
    "ipleDot:20db;Tscr:1d4af;Tstrok:166;*Uacute:da;Uarr:219f;Uarrocir:2949;Ubrcy:40e;Ubreve:16c;*Ucirc:db;Ucy:423",
    ";Udblac:170;Ufr:1d518;*Ugrave:d9;Umacr:16a;UnderBar:5f;UnderBrace:23df;UnderBracket:23b5;UnderParenthesis:23",
    "dd;Union:22c3;UnionPlus:228e;Uogon:172;Uopf:1d54c;UpArrow:2191;UpArrowBar:2912;UpArrowDownArrow:21c5;UpDownA",
    "rrow:2195;UpEquilibrium:296e;UpTee:22a5;UpTeeArrow:21a5;Uparrow:21d1;Updownarrow:21d5;UpperLeftArrow:2196;Up",
    "perRightArrow:2197;Upsi:3d2;Upsilon:3a5;Uring:16e;Uscr:1d4b0;Utilde:168;*Uuml:dc;VDash:22ab;Vbar:2aeb;Vcy:41",
    "2;Vdash:22a9;Vdashl:2ae6;Vee:22c1;Verbar:2016;Vert:2016;VerticalBar:2223;VerticalLine:7c;VerticalSeparator:2",
    "758;VerticalTilde:2240;VeryThinSpace:200a;Vfr:1d519;Vopf:1d54d;Vscr:1d4b1;Vvdash:22aa;Wcirc:174;Wedge:22c0;W",
    "fr:1d51a;Wopf:1d54e;Wscr:1d4b2;Xfr:1d51b;Xi:39e;Xopf:1d54f;Xscr:1d4b3;YAcy:42f;YIcy:407;YUcy:42e;*Yacute:dd;",
    "Ycirc:176;Ycy:42b;Yfr:1d51c;Yopf:1d550;Yscr:1d4b4;Yuml:178;ZHcy:416;Zacute:179;Zcaron:17d;Zcy:417;Zdot:17b;Z",
    "eroWidthSpace:200b;Zeta:396;Zfr:2128;Zopf:2124;Zscr:1d4b5;*aacute:e1;abreve:103;ac:223e;acE:223e,333;acd:223",
    "f;*acirc:e2;*acute:b4;acy:430;*aelig:e6;af:2061;afr:1d51e;*agrave:e0;alefsym:2135;aleph:2135;alpha:3b1;amacr",
    ":101;amalg:2a3f;*amp:26;and:2227;andand:2a55;andd:2a5c;andslope:2a58;andv:2a5a;ang:2220;ange:29a4;angle:2220",
    ";angmsd:2221;angmsdaa:29a8;angmsdab:29a9;angmsdac:29aa;angmsdad:29ab;angmsdae:29ac;angmsdaf:29ad;angmsdag:29",
    "ae;angmsdah:29af;angrt:221f;angrtvb:22be;angrtvbd:299d;angsph:2222;angst:c5;angzarr:237c;aogon:105;aopf:1d55",
    "2;ap:2248;apE:2a70;apacir:2a6f;ape:224a;apid:224b;apos:27;approx:2248;approxeq:224a;*aring:e5;ascr:1d4b6;ast",
    ":2a;asymp:2248;asympeq:224d;*atilde:e3;*auml:e4;awconint:2233;awint:2a11;bNot:2aed;backcong:224c;backepsilon",
    ":3f6;backprime:2035;backsim:223d;backsimeq:22cd;barvee:22bd;barwed:2305;barwedge:2305;bbrk:23b5;bbrktbrk:23b",
    "6;bcong:224c;bcy:431;bdquo:201e;becaus:2235;because:2235;bemptyv:29b0;bepsi:3f6;bernou:212c;beta:3b2;beth:21",
    "36;between:226c;bfr:1d51f;bigcap:22c2;bigcirc:25ef;bigcup:22c3;bigodot:2a00;bigoplus:2a01;bigotimes:2a02;big",
    "sqcup:2a06;bigstar:2605;bigtriangledown:25bd;bigtriangleup:25b3;biguplus:2a04;bigvee:22c1;bigwedge:22c0;bkar",
    "ow:290d;blacklozenge:29eb;blacksquare:25aa;blacktriangle:25b4;blacktriangledown:25be;blacktriangleleft:25c2;",
    "blacktriangleright:25b8;blank:2423;blk12:2592;blk14:2591;blk34:2593;block:2588;bne:3d,20e5;bnequiv:2261,20e5",
    ";bnot:2310;bopf:1d553;bot:22a5;bottom:22a5;bowtie:22c8;boxDL:2557;boxDR:2554;boxDl:2556;boxDr:2553;boxH:2550",
    ";boxHD:2566;boxHU:2569;boxHd:2564;boxHu:2567;boxUL:255d;boxUR:255a;boxUl:255c;boxUr:2559;boxV:2551;boxVH:256",
    "c;boxVL:2563;boxVR:2560;boxVh:256b;boxVl:2562;boxVr:255f;boxbox:29c9;boxdL:2555;boxdR:2552;boxdl:2510;boxdr:",
    "250c;boxh:2500;boxhD:2565;boxhU:2568;boxhd:252c;boxhu:2534;boxminus:229f;boxplus:229e;boxtimes:22a0;boxuL:25",
    "5b;boxuR:2558;boxul:2518;boxur:2514;boxv:2502;boxvH:256a;boxvL:2561;boxvR:255e;boxvh:253c;boxvl:2524;boxvr:2",
    "51c;bprime:2035;breve:2d8;*brvbar:a6;bscr:1d4b7;bsemi:204f;bsim:223d;bsime:22cd;bsol:5c;bsolb:29c5;bsolhsub:",
    "27c8;bull:2022;bullet:2022;bump:224e;bumpE:2aae;bumpe:224f;bumpeq:224f;cacute:107;cap:2229;capand:2a44;capbr",
    "cup:2a49;capcap:2a4b;capcup:2a47;capdot:2a40;caps:2229,fe00;caret:2041;caron:2c7;ccaps:2a4d;ccaron:10d;*cced",
    "il:e7;ccirc:109;ccups:2a4c;ccupssm:2a50;cdot:10b;*cedil:b8;cemptyv:29b2;*cent:a2;centerdot:b7;cfr:1d520;chcy",
    ":447;check:2713;checkmark:2713;chi:3c7;cir:25cb;cirE:29c3;circ:2c6;circeq:2257;circlearrowleft:21ba;circlear",
    "rowright:21bb;circledR:ae;circledS:24c8;circledast:229b;circledcirc:229a;circleddash:229d;cire:2257;cirfnint",
    ":2a10;cirmid:2aef;cirscir:29c2;clubs:2663;clubsuit:2663;colon:3a;colone:2254;coloneq:2254;comma:2c;commat:40",
    ";comp:2201;compfn:2218;complement:2201;complexes:2102;cong:2245;congdot:2a6d;conint:222e;copf:1d554;coprod:2",
    "210;*copy:a9;copysr:2117;crarr:21b5;cross:2717;cscr:1d4b8;csub:2acf;csube:2ad1;csup:2ad0;csupe:2ad2;ctdot:22",
    "ef;cudarrl:2938;cudarrr:2935;cuepr:22de;cuesc:22df;cularr:21b6;cularrp:293d;cup:222a;cupbrcap:2a48;cupcap:2a",
    "46;cupcup:2a4a;cupdot:228d;cupor:2a45;cups:222a,fe00;curarr:21b7;curarrm:293c;curlyeqprec:22de;curlyeqsucc:2",
    "2df;curlyvee:22ce;curlywedge:22cf;*curren:a4;curvearrowleft:21b6;curvearrowright:21b7;cuvee:22ce;cuwed:22cf;",
    "cwconint:2232;cwint:2231;cylcty:232d;dArr:21d3;dHar:2965;dagger:2020;daleth:2138;darr:2193;dash:2010;dashv:2",
    "2a3;dbkarow:290f;dblac:2dd;dcaron:10f;dcy:434;dd:2146;ddagger:2021;ddarr:21ca;ddotseq:2a77;*deg:b0;delta:3b4",
    ";demptyv:29b1;dfisht:297f;dfr:1d521;dharl:21c3;dharr:21c2;diam:22c4;diamond:22c4;diamondsuit:2666;diams:2666",
    ";die:a8;digamma:3dd;disin:22f2;div:f7;*divide:f7;divideontimes:22c7;divonx:22c7;djcy:452;dlcorn:231e;dlcrop:",
    "230d;dollar:24;dopf:1d555;dot:2d9;doteq:2250;doteqdot:2251;dotminus:2238;dotplus:2214;dotsquare:22a1;doubleb",
    "arwedge:2306;downarrow:2193;downdownarrows:21ca;downharpoonleft:21c3;downharpoonright:21c2;drbkarow:2910;drc",
    "orn:231f;drcrop:230c;dscr:1d4b9;dscy:455;dsol:29f6;dstrok:111;dtdot:22f1;dtri:25bf;dtrif:25be;duarr:21f5;duh",
    "ar:296f;dwangle:29a6;dzcy:45f;dzigrarr:27ff;eDDot:2a77;eDot:2251;*eacute:e9;easter:2a6e;ecaron:11b;ecir:2256",
    ";*ecirc:ea;ecolon:2255;ecy:44d;edot:117;ee:2147;efDot:2252;efr:1d522;eg:2a9a;*egrave:e8;egs:2a96;egsdot:2a98",
    ";el:2a99;elinters:23e7;ell:2113;els:2a95;elsdot:2a97;emacr:113;empty:2205;emptyset:2205;emptyv:2205;emsp:200",
    "3;emsp13:2004;emsp14:2005;eng:14b;ensp:2002;eogon:119;eopf:1d556;epar:22d5;eparsl:29e3;eplus:2a71;epsi:3b5;e",
    "psilon:3b5;epsiv:3f5;eqcirc:2256;eqcolon:2255;eqsim:2242;eqslantgtr:2a96;eqslantless:2a95;equals:3d;equest:2",
    "25f;equiv:2261;equivDD:2a78;eqvparsl:29e5;erDot:2253;erarr:2971;escr:212f;esdot:2250;esim:2242;eta:3b7;*eth:",
    "f0;*euml:eb;euro:20ac;excl:21;exist:2203;expectation:2130;exponentiale:2147;fallingdotseq:2252;fcy:444;femal",
    "e:2640;ffilig:fb03;fflig:fb00;ffllig:fb04;ffr:1d523;filig:fb01;fjlig:66,6a;flat:266d;fllig:fb02;fltns:25b1;f",
    "nof:192;fopf:1d557;forall:2200;fork:22d4;forkv:2ad9;fpartint:2a0d;*frac12:bd;frac13:2153;*frac14:bc;frac15:2",
    "155;frac16:2159;frac18:215b;frac23:2154;frac25:2156;*frac34:be;frac35:2157;frac38:215c;frac45:2158;frac56:21",
    "5a;frac58:215d;frac78:215e;frasl:2044;frown:2322;fscr:1d4bb;gE:2267;gEl:2a8c;gacute:1f5;gamma:3b3;gammad:3dd",
    ";gap:2a86;gbreve:11f;gcirc:11d;gcy:433;gdot:121;ge:2265;gel:22db;geq:2265;geqq:2267;geqslant:2a7e;ges:2a7e;g",
    "escc:2aa9;gesdot:2a80;gesdoto:2a82;gesdotol:2a84;gesl:22db,fe00;gesles:2a94;gfr:1d524;gg:226b;ggg:22d9;gimel",
    ":2137;gjcy:453;gl:2277;glE:2a92;gla:2aa5;glj:2aa4;gnE:2269;gnap:2a8a;gnapprox:2a8a;gne:2a88;gneq:2a88;gneqq:",
    "2269;gnsim:22e7;gopf:1d558;grave:60;gscr:210a;gsim:2273;gsime:2a8e;gsiml:2a90;*gt:3e;gtcc:2aa7;gtcir:2a7a;gt",
    "dot:22d7;gtlPar:2995;gtquest:2a7c;gtrapprox:2a86;gtrarr:2978;gtrdot:22d7;gtreqless:22db;gtreqqless:2a8c;gtrl",
    "ess:2277;gtrsim:2273;gvertneqq:2269,fe00;gvnE:2269,fe00;hArr:21d4;hairsp:200a;half:bd;hamilt:210b;hardcy:44a",
    ";harr:2194;harrcir:2948;harrw:21ad;hbar:210f;hcirc:125;hearts:2665;heartsuit:2665;hellip:2026;hercon:22b9;hf",
    "r:1d525;hksearow:2925;hkswarow:2926;hoarr:21ff;homtht:223b;hookleftarrow:21a9;hookrightarrow:21aa;hopf:1d559",
    ";horbar:2015;hscr:1d4bd;hslash:210f;hstrok:127;hybull:2043;hyphen:2010;*iacute:ed;ic:2063;*icirc:ee;icy:438;",
    "iecy:435;*iexcl:a1;iff:21d4;ifr:1d526;*igrave:ec;ii:2148;iiiint:2a0c;iiint:222d;iinfin:29dc;iiota:2129;ijlig",
    ":133;imacr:12b;image:2111;imagline:2110;imagpart:2111;imath:131;imof:22b7;imped:1b5;in:2208;incare:2105;infi",
    "n:221e;infintie:29dd;inodot:131;int:222b;intcal:22ba;integers:2124;intercal:22ba;intlarhk:2a17;intprod:2a3c;",
    "iocy:451;iogon:12f;iopf:1d55a;iota:3b9;iprod:2a3c;*iquest:bf;iscr:1d4be;isin:2208;isinE:22f9;isindot:22f5;is",
    "ins:22f4;isinsv:22f3;isinv:2208;it:2062;itilde:129;iukcy:456;*iuml:ef;jcirc:135;jcy:439;jfr:1d527;jmath:237;",
    "jopf:1d55b;jscr:1d4bf;jsercy:458;jukcy:454;kappa:3ba;kappav:3f0;kcedil:137;kcy:43a;kfr:1d528;kgreen:138;khcy",
    ":445;kjcy:45c;kopf:1d55c;kscr:1d4c0;lAarr:21da;lArr:21d0;lAtail:291b;lBarr:290e;lE:2266;lEg:2a8b;lHar:2962;l",
    "acute:13a;laemptyv:29b4;lagran:2112;lambda:3bb;lang:27e8;langd:2991;langle:27e8;lap:2a85;*laquo:ab;larr:2190",
    ";larrb:21e4;larrbfs:291f;larrfs:291d;larrhk:21a9;larrlp:21ab;larrpl:2939;larrsim:2973;larrtl:21a2;lat:2aab;l",
    "atail:2919;late:2aad;lates:2aad,fe00;lbarr:290c;lbbrk:2772;lbrace:7b;lbrack:5b;lbrke:298b;lbrksld:298f;lbrks",
    "lu:298d;lcaron:13e;lcedil:13c;lceil:2308;lcub:7b;lcy:43b;ldca:2936;ldquo:201c;ldquor:201e;ldrdhar:2967;ldrus",
    "har:294b;ldsh:21b2;le:2264;leftarrow:2190;leftarrowtail:21a2;leftharpoondown:21bd;leftharpoonup:21bc;leftlef",
    "tarrows:21c7;leftrightarrow:2194;leftrightarrows:21c6;leftrightharpoons:21cb;leftrightsquigarrow:21ad;leftth",
    "reetimes:22cb;leg:22da;leq:2264;leqq:2266;leqslant:2a7d;les:2a7d;lescc:2aa8;lesdot:2a7f;lesdoto:2a81;lesdoto",
    "r:2a83;lesg:22da,fe00;lesges:2a93;lessapprox:2a85;lessdot:22d6;lesseqgtr:22da;lesseqqgtr:2a8b;lessgtr:2276;l",
    "esssim:2272;lfisht:297c;lfloor:230a;lfr:1d529;lg:2276;lgE:2a91;lhard:21bd;lharu:21bc;lharul:296a;lhblk:2584;",
    "ljcy:459;ll:226a;llarr:21c7;llcorner:231e;llhard:296b;lltri:25fa;lmidot:140;lmoust:23b0;lmoustache:23b0;lnE:",
    "2268;lnap:2a89;lnapprox:2a89;lne:2a87;lneq:2a87;lneqq:2268;lnsim:22e6;loang:27ec;loarr:21fd;lobrk:27e6;longl",
    "eftarrow:27f5;longleftrightarrow:27f7;longmapsto:27fc;longrightarrow:27f6;looparrowleft:21ab;looparrowright:",
    "21ac;lopar:2985;lopf:1d55d;loplus:2a2d;lotimes:2a34;lowast:2217;lowbar:5f;loz:25ca;lozenge:25ca;lozf:29eb;lp",
    "ar:28;lparlt:2993;lrarr:21c6;lrcorner:231f;lrhar:21cb;lrhard:296d;lrm:200e;lrtri:22bf;lsaquo:2039;lscr:1d4c1",
    ";lsh:21b0;lsim:2272;lsime:2a8d;lsimg:2a8f;lsqb:5b;lsquo:2018;lsquor:201a;lstrok:142;*lt:3c;ltcc:2aa6;ltcir:2",
    "a79;ltdot:22d6;lthree:22cb;ltimes:22c9;ltlarr:2976;ltquest:2a7b;ltrPar:2996;ltri:25c3;ltrie:22b4;ltrif:25c2;",
    "lurdshar:294a;luruhar:2966;lvertneqq:2268,fe00;lvnE:2268,fe00;mDDot:223a;*macr:af;male:2642;malt:2720;maltes",
    "e:2720;map:21a6;mapsto:21a6;mapstodown:21a7;mapstoleft:21a4;mapstoup:21a5;marker:25ae;mcomma:2a29;mcy:43c;md",
    "ash:2014;measuredangle:2221;mfr:1d52a;mho:2127;*micro:b5;mid:2223;midast:2a;midcir:2af0;*middot:b7;minus:221",
    "2;minusb:229f;minusd:2238;minusdu:2a2a;mlcp:2adb;mldr:2026;mnplus:2213;models:22a7;mopf:1d55e;mp:2213;mscr:1",
    "d4c2;mstpos:223e;mu:3bc;multimap:22b8;mumap:22b8;nGg:22d9,338;nGt:226b,20d2;nGtv:226b,338;nLeftarrow:21cd;nL",
    "eftrightarrow:21ce;nLl:22d8,338;nLt:226a,20d2;nLtv:226a,338;nRightarrow:21cf;nVDash:22af;nVdash:22ae;nabla:2",
    "207;nacute:144;nang:2220,20d2;nap:2249;napE:2a70,338;napid:224b,338;napos:149;napprox:2249;natur:266e;natura",
    "l:266e;naturals:2115;*nbsp:a0;nbump:224e,338;nbumpe:224f,338;ncap:2a43;ncaron:148;ncedil:146;ncong:2247;ncon",
    "gdot:2a6d,338;ncup:2a42;ncy:43d;ndash:2013;ne:2260;neArr:21d7;nearhk:2924;nearr:2197;nearrow:2197;nedot:2250",
    ",338;nequiv:2262;nesear:2928;nesim:2242,338;nexist:2204;nexists:2204;nfr:1d52b;ngE:2267,338;nge:2271;ngeq:22",
    "71;ngeqq:2267,338;ngeqslant:2a7e,338;nges:2a7e,338;ngsim:2275;ngt:226f;ngtr:226f;nhArr:21ce;nharr:21ae;nhpar",
    ":2af2;ni:220b;nis:22fc;nisd:22fa;niv:220b;njcy:45a;nlArr:21cd;nlE:2266,338;nlarr:219a;nldr:2025;nle:2270;nle",
    "ftarrow:219a;nleftrightarrow:21ae;nleq:2270;nleqq:2266,338;nleqslant:2a7d,338;nles:2a7d,338;nless:226e;nlsim",
    ":2274;nlt:226e;nltri:22ea;nltrie:22ec;nmid:2224;nopf:1d55f;*not:ac;notin:2209;notinE:22f9,338;notindot:22f5,",
    "338;notinva:2209;notinvb:22f7;notinvc:22f6;notni:220c;notniva:220c;notnivb:22fe;notnivc:22fd;npar:2226;npara",
    "llel:2226;nparsl:2afd,20e5;npart:2202,338;npolint:2a14;npr:2280;nprcue:22e0;npre:2aaf,338;nprec:2280;npreceq",
    ":2aaf,338;nrArr:21cf;nrarr:219b;nrarrc:2933,338;nrarrw:219d,338;nrightarrow:219b;nrtri:22eb;nrtrie:22ed;nsc:",
    "2281;nsccue:22e1;nsce:2ab0,338;nscr:1d4c3;nshortmid:2224;nshortparallel:2226;nsim:2241;nsime:2244;nsimeq:224",
    "4;nsmid:2224;nspar:2226;nsqsube:22e2;nsqsupe:22e3;nsub:2284;nsubE:2ac5,338;nsube:2288;nsubset:2282,20d2;nsub",
    "seteq:2288;nsubseteqq:2ac5,338;nsucc:2281;nsucceq:2ab0,338;nsup:2285;nsupE:2ac6,338;nsupe:2289;nsupset:2283,",
    "20d2;nsupseteq:2289;nsupseteqq:2ac6,338;ntgl:2279;*ntilde:f1;ntlg:2278;ntriangleleft:22ea;ntrianglelefteq:22",
    "ec;ntriangleright:22eb;ntrianglerighteq:22ed;nu:3bd;num:23;numero:2116;numsp:2007;nvDash:22ad;nvHarr:2904;nv",
    "ap:224d,20d2;nvdash:22ac;nvge:2265,20d2;nvgt:3e,20d2;nvinfin:29de;nvlArr:2902;nvle:2264,20d2;nvlt:3c,20d2;nv",
    "ltrie:22b4,20d2;nvrArr:2903;nvrtrie:22b5,20d2;nvsim:223c,20d2;nwArr:21d6;nwarhk:2923;nwarr:2196;nwarrow:2196",
    ";nwnear:2927;oS:24c8;*oacute:f3;oast:229b;ocir:229a;*ocirc:f4;ocy:43e;odash:229d;odblac:151;odiv:2a38;odot:2",
    "299;odsold:29bc;oelig:153;ofcir:29bf;ofr:1d52c;ogon:2db;*ograve:f2;ogt:29c1;ohbar:29b5;ohm:3a9;oint:222e;ola",
    "rr:21ba;olcir:29be;olcross:29bb;oline:203e;olt:29c0;omacr:14d;omega:3c9;omicron:3bf;omid:29b6;ominus:2296;oo",
    "pf:1d560;opar:29b7;operp:29b9;oplus:2295;or:2228;orarr:21bb;ord:2a5d;order:2134;orderof:2134;*ordf:aa;*ordm:",
    "ba;origof:22b6;oror:2a56;orslope:2a57;orv:2a5b;oscr:2134;*oslash:f8;osol:2298;*otilde:f5;otimes:2297;otimesa",
    "s:2a36;*ouml:f6;ovbar:233d;par:2225;*para:b6;parallel:2225;parsim:2af3;parsl:2afd;part:2202;pcy:43f;percnt:2",
    "5;period:2e;permil:2030;perp:22a5;pertenk:2031;pfr:1d52d;phi:3c6;phiv:3d5;phmmat:2133;phone:260e;pi:3c0;pitc",
    "hfork:22d4;piv:3d6;planck:210f;planckh:210e;plankv:210f;plus:2b;plusacir:2a23;plusb:229e;pluscir:2a22;plusdo",
    ":2214;plusdu:2a25;pluse:2a72;*plusmn:b1;plussim:2a26;plustwo:2a27;pm:b1;pointint:2a15;popf:1d561;*pound:a3;p",
    "r:227a;prE:2ab3;prap:2ab7;prcue:227c;pre:2aaf;prec:227a;precapprox:2ab7;preccurlyeq:227c;preceq:2aaf;precnap",
    "prox:2ab9;precneqq:2ab5;precnsim:22e8;precsim:227e;prime:2032;primes:2119;prnE:2ab5;prnap:2ab9;prnsim:22e8;p",
    "rod:220f;profalar:232e;profline:2312;profsurf:2313;prop:221d;propto:221d;prsim:227e;prurel:22b0;pscr:1d4c5;p",
    "si:3c8;puncsp:2008;qfr:1d52e;qint:2a0c;qopf:1d562;qprime:2057;qscr:1d4c6;quaternions:210d;quatint:2a16;quest",
    ":3f;questeq:225f;*quot:22;rAarr:21db;rArr:21d2;rAtail:291c;rBarr:290f;rHar:2964;race:223d,331;racute:155;rad",
    "ic:221a;raemptyv:29b3;rang:27e9;rangd:2992;range:29a5;rangle:27e9;*raquo:bb;rarr:2192;rarrap:2975;rarrb:21e5",
    ";rarrbfs:2920;rarrc:2933;rarrfs:291e;rarrhk:21aa;rarrlp:21ac;rarrpl:2945;rarrsim:2974;rarrtl:21a3;rarrw:219d",
    ";ratail:291a;ratio:2236;rationals:211a;rbarr:290d;rbbrk:2773;rbrace:7d;rbrack:5d;rbrke:298c;rbrksld:298e;rbr",
    "kslu:2990;rcaron:159;rcedil:157;rceil:2309;rcub:7d;rcy:440;rdca:2937;rdldhar:2969;rdquo:201d;rdquor:201d;rds",
    "h:21b3;real:211c;realine:211b;realpart:211c;reals:211d;rect:25ad;*reg:ae;rfisht:297d;rfloor:230b;rfr:1d52f;r",
    "hard:21c1;rharu:21c0;rharul:296c;rho:3c1;rhov:3f1;rightarrow:2192;rightarrowtail:21a3;rightharpoondown:21c1;",
    "rightharpoonup:21c0;rightleftarrows:21c4;rightleftharpoons:21cc;rightrightarrows:21c9;rightsquigarrow:219d;r",
    "ightthreetimes:22cc;ring:2da;risingdotseq:2253;rlarr:21c4;rlhar:21cc;rlm:200f;rmoust:23b1;rmoustache:23b1;rn",
    "mid:2aee;roang:27ed;roarr:21fe;robrk:27e7;ropar:2986;ropf:1d563;roplus:2a2e;rotimes:2a35;rpar:29;rpargt:2994",
    ";rppolint:2a12;rrarr:21c9;rsaquo:203a;rscr:1d4c7;rsh:21b1;rsqb:5d;rsquo:2019;rsquor:2019;rthree:22cc;rtimes:",
    "22ca;rtri:25b9;rtrie:22b5;rtrif:25b8;rtriltri:29ce;ruluhar:2968;rx:211e;sacute:15b;sbquo:201a;sc:227b;scE:2a",
    "b4;scap:2ab8;scaron:161;sccue:227d;sce:2ab0;scedil:15f;scirc:15d;scnE:2ab6;scnap:2aba;scnsim:22e9;scpolint:2",
    "a13;scsim:227f;scy:441;sdot:22c5;sdotb:22a1;sdote:2a66;seArr:21d8;searhk:2925;searr:2198;searrow:2198;*sect:",
    "a7;semi:3b;seswar:2929;setminus:2216;setmn:2216;sext:2736;sfr:1d530;sfrown:2322;sharp:266f;shchcy:449;shcy:4",
    "48;shortmid:2223;shortparallel:2225;*shy:ad;sigma:3c3;sigmaf:3c2;sigmav:3c2;sim:223c;simdot:2a6a;sime:2243;s",
    "imeq:2243;simg:2a9e;simgE:2aa0;siml:2a9d;simlE:2a9f;simne:2246;simplus:2a24;simrarr:2972;slarr:2190;smallset",
    "minus:2216;smashp:2a33;smeparsl:29e4;smid:2223;smile:2323;smt:2aaa;smte:2aac;smtes:2aac,fe00;softcy:44c;sol:",
    "2f;solb:29c4;solbar:233f;sopf:1d564;spades:2660;spadesuit:2660;spar:2225;sqcap:2293;sqcaps:2293,fe00;sqcup:2",
    "294;sqcups:2294,fe00;sqsub:228f;sqsube:2291;sqsubset:228f;sqsubseteq:2291;sqsup:2290;sqsupe:2292;sqsupset:22",
    "90;sqsupseteq:2292;squ:25a1;square:25a1;squarf:25aa;squf:25aa;srarr:2192;sscr:1d4c8;ssetmn:2216;ssmile:2323;",
    "sstarf:22c6;star:2606;starf:2605;straightepsilon:3f5;straightphi:3d5;strns:af;sub:2282;subE:2ac5;subdot:2abd",
    ";sube:2286;subedot:2ac3;submult:2ac1;subnE:2acb;subne:228a;subplus:2abf;subrarr:2979;subset:2282;subseteq:22",
    "86;subseteqq:2ac5;subsetneq:228a;subsetneqq:2acb;subsim:2ac7;subsub:2ad5;subsup:2ad3;succ:227b;succapprox:2a",
    "b8;succcurlyeq:227d;succeq:2ab0;succnapprox:2aba;succneqq:2ab6;succnsim:22e9;succsim:227f;sum:2211;sung:266a",
    ";sup:2283;*sup1:b9;*sup2:b2;*sup3:b3;supE:2ac6;supdot:2abe;supdsub:2ad8;supe:2287;supedot:2ac4;suphsol:27c9;",
    "suphsub:2ad7;suplarr:297b;supmult:2ac2;supnE:2acc;supne:228b;supplus:2ac0;supset:2283;supseteq:2287;supseteq",
    "q:2ac6;supsetneq:228b;supsetneqq:2acc;supsim:2ac8;supsub:2ad4;supsup:2ad6;swArr:21d9;swarhk:2926;swarr:2199;",
    "swarrow:2199;swnwar:292a;*szlig:df;target:2316;tau:3c4;tbrk:23b4;tcaron:165;tcedil:163;tcy:442;tdot:20db;tel",
    "rec:2315;tfr:1d531;there4:2234;therefore:2234;theta:3b8;thetasym:3d1;thetav:3d1;thickapprox:2248;thicksim:22",
    "3c;thinsp:2009;thkap:2248;thksim:223c;*thorn:fe;tilde:2dc;*times:d7;timesb:22a0;timesbar:2a31;timesd:2a30;ti",
    "nt:222d;toea:2928;top:22a4;topbot:2336;topcir:2af1;topf:1d565;topfork:2ada;tosa:2929;tprime:2034;trade:2122;",
    "triangle:25b5;triangledown:25bf;triangleleft:25c3;trianglelefteq:22b4;triangleq:225c;triangleright:25b9;tria",
    "nglerighteq:22b5;tridot:25ec;trie:225c;triminus:2a3a;triplus:2a39;trisb:29cd;tritime:2a3b;trpezium:23e2;tscr",
    ":1d4c9;tscy:446;tshcy:45b;tstrok:167;twixt:226c;twoheadleftarrow:219e;twoheadrightarrow:21a0;uArr:21d1;uHar:",
    "2963;*uacute:fa;uarr:2191;ubrcy:45e;ubreve:16d;*ucirc:fb;ucy:443;udarr:21c5;udblac:171;udhar:296e;ufisht:297",
    "e;ufr:1d532;*ugrave:f9;uharl:21bf;uharr:21be;uhblk:2580;ulcorn:231c;ulcorner:231c;ulcrop:230f;ultri:25f8;uma",
    "cr:16b;*uml:a8;uogon:173;uopf:1d566;uparrow:2191;updownarrow:2195;upharpoonleft:21bf;upharpoonright:21be;upl",
    "us:228e;upsi:3c5;upsih:3d2;upsilon:3c5;upuparrows:21c8;urcorn:231d;urcorner:231d;urcrop:230e;uring:16f;urtri",
    ":25f9;uscr:1d4ca;utdot:22f0;utilde:169;utri:25b5;utrif:25b4;uuarr:21c8;*uuml:fc;uwangle:29a7;vArr:21d5;vBar:",
    "2ae8;vBarv:2ae9;vDash:22a8;vangrt:299c;varepsilon:3f5;varkappa:3f0;varnothing:2205;varphi:3d5;varpi:3d6;varp",
    "ropto:221d;varr:2195;varrho:3f1;varsigma:3c2;varsubsetneq:228a,fe00;varsubsetneqq:2acb,fe00;varsupsetneq:228",
    "b,fe00;varsupsetneqq:2acc,fe00;vartheta:3d1;vartriangleleft:22b2;vartriangleright:22b3;vcy:432;vdash:22a2;ve",
    "e:2228;veebar:22bb;veeeq:225a;vellip:22ee;verbar:7c;vert:7c;vfr:1d533;vltri:22b2;vnsub:2282,20d2;vnsup:2283,",
    "20d2;vopf:1d567;vprop:221d;vrtri:22b3;vscr:1d4cb;vsubnE:2acb,fe00;vsubne:228a,fe00;vsupnE:2acc,fe00;vsupne:2",
    "28b,fe00;vzigzag:299a;wcirc:175;wedbar:2a5f;wedge:2227;wedgeq:2259;weierp:2118;wfr:1d534;wopf:1d568;wp:2118;",
    "wr:2240;wreath:2240;wscr:1d4cc;xcap:22c2;xcirc:25ef;xcup:22c3;xdtri:25bd;xfr:1d535;xhArr:27fa;xharr:27f7;xi:",
    "3be;xlArr:27f8;xlarr:27f5;xmap:27fc;xnis:22fb;xodot:2a00;xopf:1d569;xoplus:2a01;xotime:2a02;xrArr:27f9;xrarr",
    ":27f6;xscr:1d4cd;xsqcup:2a06;xuplus:2a04;xutri:25b3;xvee:22c1;xwedge:22c0;*yacute:fd;yacy:44f;ycirc:177;ycy:",
    "44b;*yen:a5;yfr:1d536;yicy:457;yopf:1d56a;yscr:1d4ce;yucy:44e;*yuml:ff;zacute:17a;zcaron:17e;zcy:437;zdot:17",
    "c;zeetrf:2128;zeta:3b6;zfr:1d537;zhcy:436;zigrarr:21dd;zopf:1d56b;zscr:1d4cf;zwj:200d;zwnj:200c",
  ].join("");
  const TABLE_CAPTION_STRICT_ENTITIES = Object.create(null);
  const TABLE_CAPTION_LEGACY_ENTITIES = Object.create(null);
  let TABLE_CAPTION_MAX_LEGACY_NAME = 0;
  for (const entry of TABLE_CAPTION_PACKED_ENTITIES.split(";")) {
    const sep = entry.indexOf(":");
    const isLegacy = entry.charCodeAt(0) === 42;
    const name = isLegacy ? entry.slice(1, sep) : entry.slice(0, sep);
    const decoded = String.fromCodePoint(...entry.slice(sep + 1).split(",").map((hex) => Number.parseInt(hex, 16)));
    TABLE_CAPTION_STRICT_ENTITIES[name] = decoded;
    if (isLegacy) {
      TABLE_CAPTION_LEGACY_ENTITIES[name] = decoded;
      if (name.length > TABLE_CAPTION_MAX_LEGACY_NAME) TABLE_CAPTION_MAX_LEGACY_NAME = name.length;
    }
  }

  function tableCaptionDecodeEntities(value) {
    return value.replace(/&(#[0-9]+;?|#[xX][0-9a-fA-F]+;?|[a-zA-Z][a-zA-Z0-9]*;?)/g, (whole, raw) => {
      const hasSemi = raw.endsWith(";");
      const body = hasSemi ? raw.slice(0, -1) : raw;
      if (body.startsWith("#x") || body.startsWith("#X")) {
        const code = Number.parseInt(body.slice(2), 16);
        return Number.isSafeInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
      }
      if (body.startsWith("#")) {
        const code = Number.parseInt(body.slice(1), 10);
        return Number.isSafeInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
      }
      if (hasSemi) return TABLE_CAPTION_STRICT_ENTITIES[body] ?? whole;
      if (TABLE_CAPTION_LEGACY_ENTITIES[body]) return TABLE_CAPTION_LEGACY_ENTITIES[body];
      for (let len = Math.min(body.length - 1, TABLE_CAPTION_MAX_LEGACY_NAME); len >= 2; len--) {
        const hit = TABLE_CAPTION_LEGACY_ENTITIES[body.slice(0, len)];
        if (hit) return hit + body.slice(len);
      }
      return whole;
    });
  }

  function tableCaptionText(value) {
    return tableCaptionDecodeEntities(value.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
  }

  function tableCaptionEscape(value) {
    return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  }

  function tableCaptionSpans(html) {
    const spans = [];
    const open = /<table\b[^>]*>/gi;
    let cursor = 0;
    for (;;) {
      open.lastIndex = cursor;
      const opening = open.exec(html);
      if (!opening) break;
      const tokens = /<table\b|<\/table\s*>/gi;
      tokens.lastIndex = opening.index;
      let depth = 0;
      let closeEnd = -1;
      for (let token = tokens.exec(html); token; token = tokens.exec(html)) {
        if (token[0].toLowerCase().startsWith("</")) depth -= 1;
        else depth += 1;
        if (depth === 0) {
          closeEnd = token.index + token[0].length;
          break;
        }
      }
      if (closeEnd < 0) break;
      spans.push({ openStart: opening.index, openEnd: opening.index + opening[0].length, closeEnd });
      cursor = closeEnd;
    }
    return spans;
  }

  function tableCaptionSkipped(openingTag) {
    if (/\brole\s*=\s*(?:"(?:presentation|none)"|'(?:presentation|none)'|(?:presentation|none)\b)/i.test(openingTag)) return true;
    const aria = /\baria-label(?:ledby)?\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(openingTag);
    if (!aria) return false;
    return (aria[1] ?? aria[2] ?? aria[3] ?? "").trim().length > 0;
  }

  function tableCaptionFor(source, inner, openingTag, openStart) {
    const headers = [];
    for (const match of inner.matchAll(/<th\b([^>]*)>(.*?)<\/th\s*>/gis)) {
      if (/\bscope\s*=\s*(?:"row(?:group)?"|'row(?:group)?'|row(?:group)?\b)/i.test(match[1] ?? "")) continue;
      const label = tableCaptionText(match[2] ?? "");
      if (label && !headers.includes(label)) headers.push(label);
      if (headers.length >= 4) break;
    }
    if (headers.length > 0) return headers.join(", ");
    let heading = null;
    for (const match of source.slice(0, openStart).matchAll(/<h[1-6]\b[^>]*>(.*?)<\/h[1-6]\s*>/gis)) {
      heading = tableCaptionText(match[1] ?? "") || heading;
    }
    if (heading) return heading;
    const summary = /\bsummary\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(openingTag);
    if (summary) {
      const value = tableCaptionText(summary[1] ?? summary[2] ?? "");
      if (value) return value;
    }
    return null;
  }

  function tableCaptions(body, previous, options) {
    if (typeof body !== "string" || !/<table/i.test(body)) return { body, added: 0, captions: [] };
    const untouched = new Map();
    if (typeof previous === "string" && /<table/i.test(previous)) {
      for (const span of tableCaptionSpans(previous)) {
        const table = previous.slice(span.openStart, span.closeEnd);
        untouched.set(table, (untouched.get(table) || 0) + 1);
      }
    }
    const pieces = [];
    const captions = [];
    let cursor = 0;
    for (const span of tableCaptionSpans(body)) {
      const table = body.slice(span.openStart, span.closeEnd);
      const remaining = untouched.get(table) || 0;
      if (remaining > 0) {
        untouched.set(table, remaining - 1);
        pieces.push(body.slice(cursor, span.closeEnd));
        cursor = span.closeEnd;
        continue;
      }
      const tag = body.slice(span.openStart, span.openEnd);
      const inner = body.slice(span.openEnd, span.closeEnd);
      const caption = /^\s*<caption\b/i.test(inner) || tableCaptionSkipped(tag) ? null : tableCaptionFor(body, inner, tag, span.openStart);
      if (caption && options?.skipCaption?.(caption) !== true) {
        pieces.push(body.slice(cursor, span.openEnd));
        pieces.push(`<caption>${tableCaptionEscape(caption)}</caption>`);
        pieces.push(inner);
        captions.push(caption);
      } else {
        pieces.push(body.slice(cursor, span.closeEnd));
      }
      cursor = span.closeEnd;
    }
    pieces.push(body.slice(cursor));
    return { body: pieces.join(""), added: captions.length, captions };
  }
  /* END TABLE CAPTIONS */

  function pageFieldsMatch(page, fields) {
    return fields && typeof fields === "object" && !Array.isArray(fields)
      && Object.keys(fields).length === 6
      && typeof fields.url === "string" && typeof fields.title === "string" && typeof fields.published === "boolean"
      && typeof fields.front_page === "boolean" && typeof fields.editing_roles === "string"
      && (typeof fields.publish_at === "string" || fields.publish_at === null)
      && ["url", "title", "published", "front_page", "editing_roles", "publish_at"].every((field) => Object.hasOwn(fields, field) && page[field] === fields[field]);
  }

  function contentImages(fragment) {
    return [...fragment.querySelectorAll("img")].filter((image) => !image.closest("svg, math"));
  }

  function contentFragment(body) {
    const template = document.createElement("template");
    template.innerHTML = body;
    return template.content;
  }

  function escapeAlt(value) {
    return value.replaceAll("&", "&amp;").replaceAll("\"", "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  }

  async function contentImageAltChange(body, guard) {
    if (!Number.isSafeInteger(guard.image_index) || guard.image_index < 1 || !Number.isSafeInteger(guard.image_start)
      || !Number.isSafeInteger(guard.image_end) || guard.image_start < 0 || guard.image_end < guard.image_start || guard.image_end >= body.length
      || typeof guard.image_tag_sha256 !== "string" || typeof guard.image_src_sha256 !== "string"
      || typeof guard.alt_text !== "string" || guard.alt_text.length > 500 || typeof guard.decorative !== "boolean"
      || (guard.decorative ? guard.alt_text !== "" : guard.alt_text.trim().length === 0)) throw new Error("page_image_alt_guard_invalid");
    const rawTag = body.slice(guard.image_start, guard.image_end + 1);
    if (!rawTag.startsWith("<") || !rawTag.endsWith(">") || await bodyDigest(rawTag) !== guard.image_tag_sha256) {
      throw new Error("page_image_alt_source_changed");
    }
    const rawFragment = contentFragment(rawTag);
    const rawImage = rawFragment.firstElementChild;
    if (rawFragment.childElementCount !== 1 || !(rawImage instanceof HTMLImageElement) || rawImage.hasAttribute("alt")) {
      throw new Error("page_image_alt_source_ambiguous");
    }
    const before = contentFragment(body);
    const beforeImages = contentImages(before);
    const selected = beforeImages[guard.image_index - 1];
    const source = selected?.getAttribute("src");
    if (!(selected instanceof HTMLImageElement) || !source || await bodyDigest(stableUrlText(source)) !== guard.image_src_sha256
      || selected.outerHTML !== rawImage.outerHTML || rawImage.getAttribute("src") !== source) {
      throw new Error("page_image_alt_target_changed");
    }
    const suffix = rawTag.endsWith("/>") ? "/>" : ">";
    const next = body.slice(0, guard.image_start) + rawTag.slice(0, -suffix.length) + ` alt="${escapeAlt(guard.alt_text)}"${suffix}` + body.slice(guard.image_end + 1);
    const after = contentFragment(next);
    const afterImages = contentImages(after);
    const changed = afterImages[guard.image_index - 1];
    if (!(changed instanceof HTMLImageElement) || afterImages.length !== beforeImages.length || changed.getAttribute("alt") !== guard.alt_text
      || changed.getAttribute("src") !== source) throw new Error("page_image_alt_dom_mismatch");
    const comparable = after.cloneNode(true);
    const comparableImage = contentImages(comparable)[guard.image_index - 1];
    if (!(comparableImage instanceof HTMLImageElement)) throw new Error("page_image_alt_dom_mismatch");
    comparableImage.removeAttribute("alt");
    if (!before.isEqualNode(comparable)) throw new Error("page_image_alt_dom_mismatch");
    return next;
  }

  function validPageGuard(guard) {
    const common = guard && typeof guard === "object" && !Array.isArray(guard) && pageId(guard.page_id)
      && pageId(guard.revision_id) && typeof guard.body_sha256 === "string" && /^[0-9a-f]{64}$/.test(guard.body_sha256)
      && pageFieldsMatch(guard.fields, guard.fields);
    if (!common) return false;
    if (guard.kind === "text") return typeof guard.find_text === "string" && guard.find_text.length > 0 && guard.find_text.length <= 10000
      && typeof guard.replace_text === "string" && guard.replace_text.length <= 10000
      && Object.keys(guard).every((key) => ["kind", "page_id", "revision_id", "body_sha256", "fields", "find_text", "replace_text"].includes(key));
    return guard.kind === "image_alt" && typeof guard.image_index === "number" && typeof guard.image_start === "number"
      && typeof guard.image_end === "number" && typeof guard.image_tag_sha256 === "string" && /^[0-9a-f]{64}$/.test(guard.image_tag_sha256)
      && typeof guard.image_src_sha256 === "string" && /^[0-9a-f]{64}$/.test(guard.image_src_sha256)
      && typeof guard.alt_text === "string" && typeof guard.decorative === "boolean"
      && (guard.decorative ? guard.alt_text === "" : guard.alt_text.trim().length > 0)
      && Object.keys(guard).every((key) => ["kind", "page_id", "revision_id", "body_sha256", "fields", "image_index", "image_start", "image_end", "image_tag_sha256", "image_src_sha256", "alt_text", "decorative"].includes(key));
  }

  async function checkPageSource(operation, args, url, expectedCourseId, expiresAt) {
    const guard = args.morrow_page_guard;
    if (operation.toolName !== "canvas_update_create_page_courses" || String(args.course_id) !== expectedCourseId
      || !validPageGuard(guard) || Object.keys(args).some((key) => key.startsWith("wiki_page_"))) throw new Error("page_check_invalid");
    const [page, revision] = await Promise.all([pageJson(url, expiresAt), pageJson(`${url.href}/revisions/latest`, expiresAt)]);
    if (pageId(page.page_id) !== guard.page_id || typeof page.body !== "string"
      || page.editor === "block_editor" || page.block_editor_attributes != null
      || await bodyDigest(stableUrlText(page.body)) !== guard.body_sha256
      || pageId(revision.revision_id) !== guard.revision_id || revision.latest !== true
      || revision.body !== page.body || revision.url !== page.url || revision.title !== page.title
      || !pageFieldsMatch(page, guard.fields)) {
      throw new Error("page_changed: This page changed or could not be checked. No change was sent. Create a new review from the current page.");
    }
    const changed = guard.kind === "text"
      ? pageTextChange(page.body, guard.find_text, guard.replace_text)
      : await contentImageAltChange(page.body, guard);
    // A-1: caption a table this patch creates or changes, never an untouched one.
    return tableCaptions(changed, page.body).body;
  }

  async function verifyPageChange(args, url, expiresAt) {
    const guard = args.morrow_page_guard;
    const base = { schema: "morrow.browser-verification.v1", status: "unconfirmed", strategy: "lossless-page-revision", priorRevisionId: guard.revision_id };
    try {
      const [page, revision, history] = await Promise.all([pageJson(url, expiresAt), pageJson(`${url.href}/revisions/latest`, expiresAt), pageJson(`${url.href}/revisions?per_page=2`, expiresAt)]);
      const latestId = pageId(revision.revision_id);
      const exactHistory = Array.isArray(history) && history.length === 2
        && history.every((row) => row && pageId(row.revision_id))
        && new Set(history.map((row) => pageId(row.revision_id))).size === 2
        && history.some((row) => pageId(row.revision_id) === guard.revision_id)
        && history.some((row) => pageId(row.revision_id) === latestId && row.latest === true);
      const samePage = pageId(page.page_id) === guard.page_id && stableUrlText(page.body) === stableUrlText(args.wiki_page_body)
        && stableUrlText(revision.body) === stableUrlText(args.wiki_page_body) && revision.url === guard.fields.url && revision.title === guard.fields.title
        && pageFieldsMatch(page, guard.fields);
      if (!latestId || !exactHistory || latestId === guard.revision_id || revision.latest !== true || !samePage) return { ...base, reason: "page_or_revision_chain_did_not_match" };
      if (guard.kind === "image_alt") {
        const image = contentImages(contentFragment(page.body))[guard.image_index - 1];
        if (!(image instanceof HTMLImageElement) || image.getAttribute("alt") !== guard.alt_text || await bodyDigest(stableUrlText(String(image.getAttribute("src") || ""))) !== guard.image_src_sha256) {
          return { ...base, reason: "saved_image_alt_reaudit_did_not_match" };
        }
        return { ...base, status: "verified", createdRevisionId: latestId, evidence: "full_page_preserved_and_selected_image_alt_reaudited" };
      }
      return { ...base, status: "verified", createdRevisionId: latestId, evidence: "full_page_preserved_and_one_new_revision" };
    } catch {
      return { ...base, reason: "page_readback_incomplete" };
    }
  }

  function validImageAltGuard(guard, allowed) {
    return Number.isSafeInteger(guard.image_index) && guard.image_index >= 1
      && Number.isSafeInteger(guard.image_start) && guard.image_start >= 0
      && Number.isSafeInteger(guard.image_end) && guard.image_end >= guard.image_start
      && typeof guard.image_tag_sha256 === "string" && /^[0-9a-f]{64}$/.test(guard.image_tag_sha256)
      && typeof guard.image_src_sha256 === "string" && /^[0-9a-f]{64}$/.test(guard.image_src_sha256)
      && typeof guard.alt_text === "string" && guard.alt_text.length <= 500
      && typeof guard.decorative === "boolean" && (guard.decorative ? guard.alt_text === "" : guard.alt_text.trim().length > 0)
      && Object.keys(guard).every((key) => allowed.includes(key));
  }

  function canvasContentTarget(guard) {
    if (guard.kind === "assignment_text") {
      return { toolName: "canvas_edit_assignment", operationKey: "PUT /v1/courses/{course_id}/assignments/{id}#edit_assignment", idField: "id", guardIdField: "assignment_id", contentField: "description", requestField: "assignment_description", textGuard: true };
    }
    if (guard.kind === "discussion_text") {
      return { toolName: "canvas_update_topic_courses", operationKey: "PUT /v1/courses/{course_id}/discussion_topics/{topic_id}#update_topic_courses", idField: "topic_id", guardIdField: "topic_id", contentField: "message", requestField: "message", textGuard: true };
    }
    if (guard.kind === "classic_quiz_description_text") {
      return { toolName: "canvas_edit_quiz", operationKey: "PUT /v1/courses/{course_id}/quizzes/{id}#edit_quiz", idField: "id", guardIdField: "quiz_id", contentField: "description", requestField: "quiz_description", textGuard: true };
    }
    if (guard.kind === "calendar_text") {
      return { toolName: "canvas_update_calendar_event", operationKey: "PUT /v1/calendar_events/{id}#update_calendar_event", idField: "id", guardIdField: "event_id", contentField: "description", requestField: "calendar_event_description", textGuard: true };
    }
    if (guard.kind === "syllabus_text") {
      return { toolName: "canvas_update_course", operationKey: "PUT /v1/courses/{id}#update_course", idField: "id", guardIdField: "course_id", contentField: "syllabus_body", requestField: "course_syllabus_body", textGuard: true };
    }
    if (guard.kind === "assignment_image_alt") {
      return {
        toolName: "canvas_edit_assignment",
        operationKey: "PUT /v1/courses/{course_id}/assignments/{id}#edit_assignment",
        idField: "id",
        guardIdField: "assignment_id",
        contentField: "description",
        requestField: "assignment_description",
      };
    }
    if (guard.kind === "discussion_image_alt") {
      return {
        toolName: "canvas_update_topic_courses",
        operationKey: "PUT /v1/courses/{course_id}/discussion_topics/{topic_id}#update_topic_courses",
        idField: "topic_id",
        guardIdField: "topic_id",
        contentField: "message",
        requestField: "message",
      };
    }
    if (guard.kind === "classic_quiz_description_image_alt") {
      return {
        toolName: "canvas_edit_quiz",
        operationKey: "PUT /v1/courses/{course_id}/quizzes/{id}#edit_quiz",
        idField: "id",
        guardIdField: "quiz_id",
        contentField: "description",
        requestField: "quiz_description",
      };
    }
    if (guard.kind === "classic_quiz_question_image_alt") {
      return {
        toolName: "canvas_update_existing_quiz_question",
        operationKey: "PUT /v1/courses/{course_id}/quizzes/{quiz_id}/questions/{id}#update_existing_quiz_question",
        idField: "id",
        guardIdField: "question_id",
        quizIdField: "quiz_id",
        guardQuizIdField: "quiz_id",
        contentKind: "classic_quiz_question",
        selectorField: "classic_quiz_answer",
      };
    }
    if (guard.kind === "new_quiz_item_image_alt") {
      return {
        toolName: "canvas_update_quiz_item",
        operationKey: "PATCH /quiz/v1/courses/{course_id}/quizzes/{assignment_id}/items/{item_id}#update_quiz_item",
        idField: "item_id",
        guardIdField: "item_id",
        quizIdField: "assignment_id",
        guardQuizIdField: "assignment_id",
        contentField: "entry.item_body",
        requestField: "item_entry_item_body",
        contentKind: "new_quiz_item_body",
      };
    }
    if (guard.kind === "new_quiz_choice_image_alt") {
      return {
        toolName: "canvas_update_quiz_item",
        operationKey: "PATCH /quiz/v1/courses/{course_id}/quizzes/{assignment_id}/items/{item_id}#update_quiz_item",
        idField: "item_id",
        guardIdField: "item_id",
        quizIdField: "assignment_id",
        guardQuizIdField: "assignment_id",
        requestField: "item_entry_interaction_data",
        contentKind: "new_quiz_choice",
        selectorField: "choice_id",
      };
    }
    if (guard.kind === "new_quiz_answer_feedback_image_alt") {
      return {
        toolName: "canvas_update_quiz_item",
        operationKey: "PATCH /quiz/v1/courses/{course_id}/quizzes/{assignment_id}/items/{item_id}#update_quiz_item",
        idField: "item_id",
        guardIdField: "item_id",
        quizIdField: "assignment_id",
        guardQuizIdField: "assignment_id",
        requestField: "item_entry_answer_feedback",
        contentKind: "new_quiz_answer_feedback",
        selectorField: "choice_id",
      };
    }
    if (guard.kind === "new_quiz_feedback_image_alt") {
      return {
        toolName: "canvas_update_quiz_item",
        operationKey: "PATCH /quiz/v1/courses/{course_id}/quizzes/{assignment_id}/items/{item_id}#update_quiz_item",
        idField: "item_id",
        guardIdField: "item_id",
        quizIdField: "assignment_id",
        guardQuizIdField: "assignment_id",
        requestField: "item_entry_feedback_" + guard.feedback_type,
        contentKind: "new_quiz_feedback",
        selectorField: "feedback_type",
      };
    }
    return null;
  }

  function legacyPageGuardFromCanvasContent(guard) {
    if (guard?.kind !== "page_text" && guard?.kind !== "page_image_alt") return null;
    const { course_id: _courseId, ...pageGuard } = guard;
    return { ...pageGuard, kind: guard.kind === "page_text" ? "text" : "image_alt" };
  }

  function validCanvasContentPageGuard(guard) {
    if (!guard || typeof guard !== "object" || Array.isArray(guard) || !courseId(guard.course_id)
      || typeof guard.body_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(guard.body_sha256)) return false;
    const pageGuard = legacyPageGuardFromCanvasContent(guard);
    return Boolean(pageGuard && validPageGuard(pageGuard));
  }

  function validCanvasContentGuard(guard) {
    if (validCanvasContentPageGuard(guard)) return true;
    if (!guard || typeof guard !== "object" || Array.isArray(guard)
      || typeof guard.kind !== "string" || !courseId(guard.course_id)
      || typeof guard.body_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(guard.body_sha256)
      || typeof guard.protected_state_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(guard.protected_state_sha256)) return false;
    const target = canvasContentTarget(guard);
    const idFields = target?.guardQuizIdField ? [target.guardQuizIdField, target.guardIdField] : target ? [target.guardIdField] : [];
    if (target?.textGuard) {
      return Boolean(target && idFields.every((field) => pageId(guard[field]))
        && typeof guard.find_text === "string" && guard.find_text.length > 0 && guard.find_text.length <= 10000
        && typeof guard.replace_text === "string" && guard.replace_text.length <= 10000
        && Object.keys(guard).every((key) => ["kind", "course_id", ...idFields, "body_sha256", "protected_state_sha256", "find_text", "replace_text"].includes(key)));
    }
    const selectorValid = target?.selectorField === "choice_id"
      ? typeof guard.choice_id === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(guard.choice_id)
      : target?.selectorField === "feedback_type"
        ? ["correct", "incorrect", "neutral"].includes(guard.feedback_type)
        : target?.selectorField === "classic_quiz_answer"
          ? validClassicQuizAnswerSelector(guard)
          : !target?.selectorField;
    const selectorFields = target?.selectorField === "classic_quiz_answer" ? CLASSIC_QUIZ_ANSWER_SELECTOR_FIELDS
      : target?.selectorField ? [target.selectorField] : [];
    return Boolean(target && selectorValid && idFields.every((field) => pageId(guard[field]))
      && validImageAltGuard(guard, ["kind", "course_id", ...idFields, ...selectorFields, "body_sha256", "protected_state_sha256", "image_index", "image_start", "image_end", "image_tag_sha256", "image_src_sha256", "alt_text", "decorative"]));
  }

  function newQuizEntry(value) {
    if (!value || typeof value !== "object" || Array.isArray(value) || value.entry_type !== "Item"
      || !value.entry || typeof value.entry !== "object" || Array.isArray(value.entry)) throw new Error("canvas_content_target_changed");
    return value.entry;
  }

  function directNewQuizChoices(entry, choiceId) {
    const interaction = entry.interaction_data;
    if (!["choice", "multi-answer", "ordering"].includes(entry.interaction_type_slug)
      || !interaction || typeof interaction !== "object" || Array.isArray(interaction) || !Array.isArray(interaction.choices)
      || !interaction.choices.length || interaction.choices.some((choice) => !choice || typeof choice !== "object" || Array.isArray(choice)
        || typeof choice.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(choice.id) || typeof choice.item_body !== "string")) {
      throw new Error("canvas_content_target_changed");
    }
    const ids = interaction.choices.map((choice) => choice.id);
    if (new Set(ids).size !== ids.length) throw new Error("canvas_content_target_changed");
    const selected = interaction.choices.find((choice) => choice.id === choiceId);
    if (!selected) throw new Error("canvas_content_target_changed");
    return { interaction, selected };
  }

  // A Classic Quiz question repair names one answer field or none: the image is
  // in the question text, or in exactly one field of exactly one answer.
  const CLASSIC_QUIZ_ANSWER_SELECTOR_FIELDS = ["answer_id", "answer_field"];
  const CLASSIC_QUIZ_ANSWER_SELECTOR_HTML_FIELDS = ["text", "html", "answer_text", "answer_html"];

  function validClassicQuizAnswerSelector(guard) {
    if (!Object.hasOwn(guard, "answer_id") && !Object.hasOwn(guard, "answer_field")) return true;
    return Boolean(pageId(guard.answer_id)) && CLASSIC_QUIZ_ANSWER_SELECTOR_HTML_FIELDS.includes(guard.answer_field);
  }

  function classicQuizAnswerSelected(guard) {
    return Object.hasOwn(guard, "answer_id");
  }

  function classicQuizAnswerRequestField(field) {
    return field === "text" ? "answer_text" : field === "html" ? "answer_html" : field;
  }

  /* BEGIN GENERATED CLASSIC QUIZ QUESTION CONTRACT */
  // Generated from packages/canvas-api-catalog/src/classic-quiz-question-contract.ts sha256:b129e580d232fdc1402b2c9b34ed1719e69c1afa1ac06069efda593881c6e192
  const CLASSIC_QUIZ_SUPPORTED_QUESTION_TYPES = Object.freeze([
      "multiple_choice_question",
      "true_false_question",
      "multiple_answers_question",
      "short_answer_question",
      "essay_question",
  ]);
  const CLASSIC_QUIZ_ANSWERLESS_QUESTION_TYPES = new Set(["essay_question"]);
  const CLASSIC_QUIZ_REQUIRED_TEXT_FIELDS = Object.freeze([
      "question_name",
      "question_text",
      "correct_comments",
      "incorrect_comments",
      "neutral_comments",
  ]);
  const CLASSIC_QUIZ_OPTIONAL_TEXT_FIELDS = Object.freeze([
      "correct_comments_html",
      "incorrect_comments_html",
      "neutral_comments_html",
      "text_after_answers",
  ]);
  const CLASSIC_QUIZ_NULLABLE_TYPE_FIELDS = Object.freeze([
      "variables",
      "formulas",
      "answer_tolerance",
      "formula_decimal_places",
      "matches",
      "matching_answer_incorrect_matches",
  ]);
  const CLASSIC_QUIZ_RESPONSE_FIELDS = new Set([
      "id",
      "quiz_id",
      "quiz_group_id",
      "assessment_question_id",
      "assessment_question_bank_id",
      "created_at",
      "updated_at",
      "regrade_option",
      "question_type",
      "points_possible",
      "position",
      "answers",
      ...CLASSIC_QUIZ_REQUIRED_TEXT_FIELDS,
      ...CLASSIC_QUIZ_OPTIONAL_TEXT_FIELDS,
      ...CLASSIC_QUIZ_NULLABLE_TYPE_FIELDS,
  ]);
  const CLASSIC_QUIZ_RESPONSE_ANSWER_FIELDS = new Set([
      "id",
      "text",
      "html",
      "weight",
      "comments",
      "comments_html",
      "answer_text",
      "answer_html",
      "answer_weight",
      "answer_comments",
      "answer_comment_html",
      "text_after_answers",
  ]);
  const MAX_CLASSIC_QUIZ_ANSWERS = 100;
  const CLASSIC_QUIZ_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
  function classicQuizPlainObject(value) {
      return Boolean(value) && typeof value === "object" && !Array.isArray(value);
  }
  function classicQuizReportableField(name) {
      return /^[A-Za-z0-9_]{1,60}$/.test(name) ? name : "an unexpected field";
  }
  function classicQuizIssue(category, message) {
      return { ok: false, category, message };
  }
  function classicQuizId(value) {
      if (typeof value === "number" && Number.isSafeInteger(value) && value > 0)
          return String(value);
      return typeof value === "string" && /^[1-9][0-9]{0,18}$/.test(value) ? value : null;
  }
  function classicQuizPoints(value) {
      if (typeof value === "number" && Number.isFinite(value) && value >= 0)
          return String(value);
      return typeof value === "string" && /^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(value) ? value : null;
  }
  function classicQuizAlias(value, providerField, requestField) {
      const providerPresent = Object.hasOwn(value, providerField);
      const requestPresent = Object.hasOwn(value, requestField);
      if (providerPresent && requestPresent && value[providerField] !== value[requestField]) {
          return {
              present: false,
              value: undefined,
              issue: classicQuizIssue("unmodelled_state", `Canvas returned conflicting ${providerField} and ${requestField} values on an answer of this question, and this repair cannot choose between them.`),
          };
      }
      return providerPresent ? { present: true, value: value[providerField] }
          : requestPresent ? { present: true, value: value[requestField] }
              : { present: false, value: undefined };
  }
  function classicQuizAnswers(question) {
      const rawAnswers = question.answers;
      if (CLASSIC_QUIZ_ANSWERLESS_QUESTION_TYPES.has(String(question.question_type))) {
          if (rawAnswers !== undefined && rawAnswers !== null && (!Array.isArray(rawAnswers) || rawAnswers.length > 0)) {
              return classicQuizIssue("unmodelled_state", "Canvas returned answers for this essay question, and this repair cannot send them back.");
          }
          return [];
      }
      if (!Array.isArray(rawAnswers) || rawAnswers.length < 1 || rawAnswers.length > MAX_CLASSIC_QUIZ_ANSWERS) {
          return classicQuizIssue("incomplete", "Canvas did not return the answers for this question, and Morrow will not rebuild a question without them.");
      }
      const seen = new Set();
      const rebuilt = [];
      for (const rawAnswer of rawAnswers) {
          if (!classicQuizPlainObject(rawAnswer)) {
              return classicQuizIssue("incomplete", "Canvas did not return one of this question's answers as a record, and Morrow will not rebuild a question without it.");
          }
          const unmodelled = Object.keys(rawAnswer).find((field) => !CLASSIC_QUIZ_RESPONSE_ANSWER_FIELDS.has(field));
          if (unmodelled) {
              return classicQuizIssue("unmodelled_state", `Canvas returned ${classicQuizReportableField(unmodelled)} on an answer of this question, and this repair cannot send it back.`);
          }
          const id = classicQuizId(rawAnswer.id);
          if (!id || seen.has(id)) {
              return classicQuizIssue("incomplete", "Canvas did not return one exact identifier for every answer of this question, and Morrow will not rebuild a question without them.");
          }
          seen.add(id);
          const text = classicQuizAlias(rawAnswer, "text", "answer_text");
          const weight = classicQuizAlias(rawAnswer, "weight", "answer_weight");
          const comments = classicQuizAlias(rawAnswer, "comments", "answer_comments");
          const commentsHtml = classicQuizAlias(rawAnswer, "comments_html", "answer_comment_html");
          const html = classicQuizAlias(rawAnswer, "html", "answer_html");
          for (const alias of [text, weight, comments, commentsHtml, html]) {
              if (alias.issue)
                  return alias.issue;
          }
          if (typeof text.value !== "string" || typeof weight.value !== "number" || !Number.isInteger(weight.value)
              || weight.value < 0 || weight.value > 100) {
              return classicQuizIssue("incomplete", "Canvas did not return text and weight for every answer of this question.");
          }
          for (const [field, alias] of [["comments", comments], ["comments_html", commentsHtml], ["html", html]]) {
              if (alias.present && typeof alias.value !== "string") {
                  return classicQuizIssue("incomplete", `Canvas returned ${field} on an answer of this question in a form Morrow cannot send back.`);
              }
          }
          if (Object.hasOwn(rawAnswer, "text_after_answers") && typeof rawAnswer.text_after_answers !== "string") {
              return classicQuizIssue("incomplete", "Canvas returned text_after_answers on an answer of this question in a form Morrow cannot send back.");
          }
          rebuilt.push({
              id,
              answer_text: text.value,
              answer_weight: weight.value,
              ...(comments.present ? { answer_comments: comments.value } : {}),
              ...(commentsHtml.present ? { answer_comment_html: commentsHtml.value } : {}),
              ...(html.present ? { answer_html: html.value } : {}),
              ...(Object.hasOwn(rawAnswer, "text_after_answers") ? { text_after_answers: rawAnswer.text_after_answers } : {}),
          });
      }
      return rebuilt;
  }
  function classicQuizQuestionContract(value) {
      if (!classicQuizPlainObject(value)) {
          return classicQuizIssue("incomplete", "Canvas did not return this question as a record.");
      }
      if (value.quiz_group_id !== undefined && value.quiz_group_id !== null) {
          return classicQuizIssue("group_linked", "This question belongs to a question group, so Canvas can rebuild it from a question bank and a change here could reach other quizzes. Morrow does not repair it.");
      }
      if (typeof value.question_type !== "string"
          || !CLASSIC_QUIZ_SUPPORTED_QUESTION_TYPES.includes(value.question_type)) {
          return classicQuizIssue("type_unsupported", "Morrow repairs images only in multiple choice, true or false, multiple answers, short answer, and essay Classic Quiz questions.");
      }
      const unmodelled = Object.keys(value).find((field) => !CLASSIC_QUIZ_RESPONSE_FIELDS.has(field));
      if (unmodelled) {
          return classicQuizIssue("unmodelled_state", `Canvas returned ${classicQuizReportableField(unmodelled)} for this question, and this repair cannot send it back.`);
      }
      for (const field of CLASSIC_QUIZ_REQUIRED_TEXT_FIELDS) {
          if (typeof value[field] !== "string") {
              return classicQuizIssue("incomplete", `Canvas did not return ${field} for this question, and Morrow will not rebuild a question without it.`);
          }
      }
      for (const field of CLASSIC_QUIZ_OPTIONAL_TEXT_FIELDS) {
          if (Object.hasOwn(value, field) && value[field] !== null && typeof value[field] !== "string") {
              return classicQuizIssue("incomplete", `Canvas returned ${field} for this question in a form Morrow cannot preserve.`);
          }
      }
      const points = classicQuizPoints(value.points_possible);
      if (points === null) {
          return classicQuizIssue("incomplete", "Canvas did not return points_possible for this question, and Morrow will not rebuild a question without it.");
      }
      if (!Number.isSafeInteger(value.position) || value.position < 1) {
          return classicQuizIssue("incomplete", "Canvas did not return position for this question, and Morrow will not rebuild a question without it.");
      }
      for (const field of ["assessment_question_id", "assessment_question_bank_id"]) {
          if (Object.hasOwn(value, field) && value[field] !== null && classicQuizId(value[field]) === null) {
              return classicQuizIssue("incomplete", `Canvas returned ${field} for this question in a form Morrow cannot preserve.`);
          }
      }
      for (const field of ["created_at", "updated_at"]) {
          if (Object.hasOwn(value, field) && (typeof value[field] !== "string" || !CLASSIC_QUIZ_TIMESTAMP.test(value[field])
              || !Number.isFinite(Date.parse(value[field])))) {
              return classicQuizIssue("incomplete", `Canvas returned ${field} for this question in a form Morrow cannot preserve.`);
          }
      }
      if (value.regrade_option !== undefined && value.regrade_option !== null) {
          return classicQuizIssue("unmodelled_state", "Canvas returned a nonempty regrade_option for this question, and this repair cannot preserve its regrade meaning.");
      }
      for (const field of CLASSIC_QUIZ_NULLABLE_TYPE_FIELDS) {
          if (value[field] !== undefined && value[field] !== null) {
              return classicQuizIssue("unmodelled_state", `Canvas returned nonempty ${field} for this question type, and this repair cannot send it back.`);
          }
      }
      const answers = classicQuizAnswers(value);
      return Array.isArray(answers) ? { ok: true, points, answers } : answers;
  }
  /* END GENERATED CLASSIC QUIZ QUESTION CONTRACT */

  function classicQuizQuestionError(issue) {
    const token = issue.category === "group_linked" ? "classic_quiz_question_group_linked"
      : issue.category === "type_unsupported" ? "classic_quiz_question_type_unsupported"
      : issue.category === "unmodelled_state" ? "classic_quiz_question_unmodelled_state"
      : "classic_quiz_question_incomplete";
    return new Error(`${token}: ${issue.message} No change was sent.`);
  }

  /** The complete Classic Quiz question payload rebuilt from one fresh read, or a refusal that names what stopped it. */
  function classicQuizQuestion(value, guard) {
    if (!plainObject(value) || pageId(value.quiz_id) !== guard.quiz_id) throw new Error("canvas_content_target_changed");
    const result = classicQuizQuestionContract(value);
    if (!result.ok) throw classicQuizQuestionError(result);
    const { points, answers } = result;
    if (classicQuizAnswerSelected(guard) && answers.filter((answer) => answer.id === guard.answer_id).length !== 1) {
      throw new Error("classic_quiz_question_answer_unavailable: The selected answer is no longer one exact answer of this question. No change was sent.");
    }
    return { points, answers };
  }

  function classicQuizQuestionBody(value, guard) {
    classicQuizQuestion(value, guard);
    if (!classicQuizAnswerSelected(guard)) return value.question_text;
    const selected = Array.isArray(value.answers)
      ? value.answers.find((answer) => plainObject(answer) && pageId(answer.id) === guard.answer_id)
      : null;
    if (typeof selected?.[guard.answer_field] !== "string") {
      throw new Error("classic_quiz_question_answer_unavailable: Canvas did not return the selected answer field of this question. No change was sent.");
    }
    return selected[guard.answer_field];
  }

  function contentBody(value, target, guard) {
    if (target.contentKind === "classic_quiz_question") return classicQuizQuestionBody(value, guard);
    if (target.contentKind === "new_quiz_item_body") return newQuizEntry(value).item_body;
    if (target.contentKind === "new_quiz_choice") return directNewQuizChoices(newQuizEntry(value), guard.choice_id).selected.item_body;
    if (target.contentKind === "new_quiz_answer_feedback") {
      const entry = newQuizEntry(value);
      if (entry.interaction_type_slug !== "choice") throw new Error("canvas_content_target_changed");
      directNewQuizChoices(entry, guard.choice_id);
      if (!entry.answer_feedback || typeof entry.answer_feedback !== "object" || Array.isArray(entry.answer_feedback)
        || Object.entries(entry.answer_feedback).some(([id, content]) => !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(id) || typeof content !== "string")
        || typeof entry.answer_feedback[guard.choice_id] !== "string") throw new Error("canvas_content_target_changed");
      return entry.answer_feedback[guard.choice_id];
    }
    if (target.contentKind === "new_quiz_feedback") {
      const feedback = newQuizEntry(value).feedback;
      if (!feedback || typeof feedback !== "object" || Array.isArray(feedback) || typeof feedback[guard.feedback_type] !== "string") throw new Error("canvas_content_target_changed");
      return feedback[guard.feedback_type];
    }
    return value?.[target.contentField];
  }

  function contentWriteArguments(before, target, guard, body) {
    if (target.contentKind === "classic_quiz_question") {
      const { points, answers } = classicQuizQuestion(before, guard);
      const selected = classicQuizAnswerSelected(guard);
      const requestAnswerField = classicQuizAnswerRequestField(guard.answer_field);
      const rebuilt = selected
        ? answers.map((answer) => answer.id === guard.answer_id ? { ...answer, [requestAnswerField]: body } : answer)
        : answers;
      return {
        question_question_name: before.question_name,
        question_question_text: selected ? before.question_text : body,
        question_question_type: before.question_type,
        question_points_possible: points,
        question_position: String(before.position),
        question_correct_comments: before.correct_comments,
        question_incorrect_comments: before.incorrect_comments,
        question_neutral_comments: before.neutral_comments,
        ...(typeof before.text_after_answers === "string" ? { question_text_after_answers: before.text_after_answers } : {}),
        ...(rebuilt.length ? { question_answers: rebuilt } : {}),
      };
    }
    if (target.contentKind === "new_quiz_choice") {
      const { interaction } = directNewQuizChoices(newQuizEntry(before), guard.choice_id);
      return { item_entry_interaction_data: {
        ...interaction,
        choices: interaction.choices.map((choice) => choice.id === guard.choice_id ? { ...choice, item_body: body } : choice),
      } };
    }
    if (target.contentKind === "new_quiz_answer_feedback") {
      const entry = newQuizEntry(before);
      if (!entry.answer_feedback || typeof entry.answer_feedback !== "object" || Array.isArray(entry.answer_feedback)) throw new Error("canvas_content_target_changed");
      return { item_entry_answer_feedback: { ...entry.answer_feedback, [guard.choice_id]: body } };
    }
    return { [target.requestField]: body };
  }

  function requestedContentBody(args, target, guard) {
    if (target.contentKind === "classic_quiz_question") {
      if (!classicQuizAnswerSelected(guard)) return typeof args.question_question_text === "string" ? args.question_question_text : null;
      const answers = Array.isArray(args.question_answers) ? args.question_answers : [];
      const selected = answers.filter((answer) => plainObject(answer) && answer.id === guard.answer_id);
      const requestAnswerField = classicQuizAnswerRequestField(guard.answer_field);
      return selected.length === 1 && typeof selected[0][requestAnswerField] === "string" ? selected[0][requestAnswerField] : null;
    }
    if (target.contentKind === "new_quiz_choice") {
      const interaction = args.item_entry_interaction_data;
      if (!interaction || typeof interaction !== "object" || Array.isArray(interaction) || !Array.isArray(interaction.choices)) return null;
      const selected = interaction.choices.find((choice) => choice && typeof choice === "object" && !Array.isArray(choice) && choice.id === guard.choice_id);
      return typeof selected?.item_body === "string" ? selected.item_body : null;
    }
    if (target.contentKind === "new_quiz_answer_feedback") {
      const feedback = args.item_entry_answer_feedback;
      return feedback && typeof feedback === "object" && !Array.isArray(feedback) && typeof feedback[guard.choice_id] === "string" ? feedback[guard.choice_id] : null;
    }
    return typeof args[target.requestField] === "string" ? args[target.requestField] : null;
  }

  async function protectedContentState(value, target, expectedCourseId, expectedItemId, guard) {
    if (!value || typeof value !== "object" || Array.isArray(value)
      || pageId(value.id) !== expectedItemId || (Object.hasOwn(value, "course_id") && courseId(value.course_id) !== expectedCourseId)
      || typeof contentBody(value, target, guard) !== "string") throw new Error("canvas_content_target_changed");
    const protectedFields = structuredClone(value);
    if (target.contentKind === "classic_quiz_question") {
      if (!classicQuizAnswerSelected(guard)) delete protectedFields.question_text;
      else {
        const answer = Array.isArray(protectedFields.answers)
          ? protectedFields.answers.filter((candidate) => plainObject(candidate) && pageId(candidate.id) === guard.answer_id)
          : [];
        if (answer.length !== 1) throw new Error("canvas_content_target_changed");
        delete answer[0][guard.answer_field];
      }
    } else if (target.contentKind?.startsWith("new_quiz_")) {
      const entry = newQuizEntry(protectedFields);
      delete entry.updated_at;
      if (target.contentKind === "new_quiz_item_body") delete entry.item_body;
      else if (target.contentKind === "new_quiz_choice") {
        const { selected } = directNewQuizChoices(entry, guard.choice_id);
        delete selected.item_body;
      } else if (target.contentKind === "new_quiz_answer_feedback") {
        if (!entry.answer_feedback || typeof entry.answer_feedback !== "object" || Array.isArray(entry.answer_feedback)) throw new Error("canvas_content_target_changed");
        delete entry.answer_feedback[guard.choice_id];
      } else if (target.contentKind === "new_quiz_feedback") {
        if (!entry.feedback || typeof entry.feedback !== "object" || Array.isArray(entry.feedback)) throw new Error("canvas_content_target_changed");
        delete entry.feedback[guard.feedback_type];
      }
    } else delete protectedFields[target.contentField];
    delete protectedFields.updated_at;
    return await bodyDigest(stable(protectedFields));
  }

  async function checkCanvasContentSource(operation, args, url, expectedCourseId, expiresAt) {
    const guard = args.morrow_canvas_content_guard;
    if (!validCanvasContentGuard(guard) || guard.course_id !== expectedCourseId) throw new Error("canvas_content_guard_invalid");
    if (validCanvasContentPageGuard(guard)) {
      const pageGuard = legacyPageGuardFromCanvasContent(guard);
      if (operation.toolName !== "canvas_update_create_page_courses" || operation.key !== "PUT /v1/courses/{course_id}/pages/{url_or_id}#update_create_page_courses"
        || !pageGuard || !Object.keys(args).every((key) => ["course_id", "url_or_id", "morrow_canvas_content_guard"].includes(key))) {
        throw new Error("canvas_content_check_invalid");
      }
      return {
        target: { requestField: "wiki_page_body", pageGuard },
        writeArguments: { wiki_page_body: await checkPageSource(operation, { ...args, morrow_page_guard: pageGuard }, url, expectedCourseId, expiresAt) },
      };
    }
    const target = canvasContentTarget(guard);
    const idFields = target?.quizIdField ? [target.quizIdField, target.idField] : target ? [target.idField] : [];
    const guardIdFields = target?.guardQuizIdField ? [target.guardQuizIdField, target.guardIdField] : target ? [target.guardIdField] : [];
    if (!target || operation.toolName !== target.toolName || operation.key !== target.operationKey
      || String(args.course_id) !== expectedCourseId || !idFields.every((field, index) => String(args[field]) === guard[guardIdFields[index]])
      || !Object.keys(args).every((key) => ["course_id", ...idFields, "morrow_canvas_content_guard"].includes(key))) {
      throw new Error("canvas_content_check_invalid");
    }
    const before = await pageJson(url, expiresAt);
    const itemId = guard[target.guardIdField];
    const body = contentBody(before, target, guard);
    if (typeof body !== "string" || await bodyDigest(stableUrlText(body)) !== guard.body_sha256
      || await protectedContentState(before, target, expectedCourseId, itemId, guard) !== guard.protected_state_sha256) {
      throw new Error("canvas_content_changed: This Canvas content changed or could not be checked. No change was sent. Create a new review from the current content.");
    }
    const changedBody = target.textGuard ? pageTextChange(body, guard.find_text, guard.replace_text) : await contentImageAltChange(body, guard);
    // A-1: caption a table this patch creates or changes, never an untouched one.
    const nextBody = tableCaptions(changedBody, body).body;
    return { target, writeArguments: contentWriteArguments(before, target, guard, nextBody) };
  }

  async function verifyCanvasContentChange(args, url, expectedCourseId, expiresAt) {
    const guard = args.morrow_canvas_content_guard;
    if (validCanvasContentPageGuard(guard)) {
      const pageGuard = legacyPageGuardFromCanvasContent(guard);
      return await verifyPageChange({ ...args, morrow_page_guard: pageGuard }, url, expiresAt);
    }
    const target = validCanvasContentGuard(guard) ? canvasContentTarget(guard) : null;
    const base = { schema: "morrow.browser-verification.v1", status: "unconfirmed", strategy: "lossless-canvas-content" };
    if (!target) return { ...base, reason: "canvas_content_guard_missing" };
    try {
      const after = await pageJson(url, expiresAt);
      const itemId = guard[target.guardIdField];
      const body = contentBody(after, target, guard);
      if (typeof body !== "string" || stableUrlText(body) !== stableUrlText(requestedContentBody(args, target, guard))
        || await protectedContentState(after, target, expectedCourseId, itemId, guard) !== guard.protected_state_sha256) {
        return { ...base, status: "mismatch", reason: "saved_canvas_content_did_not_preserve_target_state" };
      }
      if (target.textGuard) return { ...base, status: "verified", evidence: "full_canvas_content_preserved_and_one_exact_text_change" };
      const image = contentImages(contentFragment(body))[guard.image_index - 1];
      if (!(image instanceof HTMLImageElement) || image.getAttribute("alt") !== guard.alt_text
        || await bodyDigest(stableUrlText(String(image.getAttribute("src") || ""))) !== guard.image_src_sha256) {
        return { ...base, status: "mismatch", reason: "saved_canvas_content_image_alt_reaudit_did_not_match" };
      }
      return { ...base, status: "verified", evidence: "full_canvas_content_preserved_and_selected_image_alt_reaudited" };
    } catch {
      return { ...base, reason: "canvas_content_readback_incomplete" };
    }
  }

  // New Quizzes and Item Banks keep each course image as an inst-fs URL signed with a
  // `token` query value. That value is a file credential, and Canvas signs a new one on
  // every read, so it is removed from every answer here: it never leaves the page, and a
  // question reads the same twice. Canvas signs the bare URL again when it is saved back.
  function withoutFileAccessTokens(text) {
    if (typeof text !== "string" || !text.includes("token=")) return text;
    return text.replace(/https:\/\/inst-fs-[a-z0-9-]+\.inscloudgate\.net\/(?:[^"'\s<>\\]|\\u0026)*/gi,
      (url) => url.replace(/(\?|&amp;|&|\\u0026amp;|\\u0026)token=[A-Za-z0-9._~-]*((?:&amp;|&|\\u0026amp;|\\u0026)?)/g,
        (match, before, after) => (before === "?" ? (after ? "?" : "") : after)));
  }

  async function readBounded(response) {
    if (!response.body) return "";
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) {
        try { const cancellation = reader.cancel(); if (cancellation && typeof cancellation.catch === "function") void cancellation.catch(() => {}); } catch {}
        throw new Error("canvas_response_too_large");
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return withoutFileAccessTokens(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  }

  function parsePayload(text, contentType) {
    if (!text) return null;
    if (/application\/(?:json|problem\+json)|text\/json/i.test(contentType || "")) {
      return JSON.parse(text);
    }
    return { text: text.slice(0, MAX_RESPONSE_BYTES) };
  }

  // Canvas answers a list read with a Link header. Only a link on this origin and
  // on the exact path Morrow requested is followed, so a redirected or foreign
  // next link refuses the read instead of silently reading somewhere else. Real
  // Canvas Link header shapes are live-unverified, so a Canvas deployment that
  // paginates onto a different path would stop here rather than be followed.
  // Canvas answers a route Morrow addressed as `self` with links that name the
  // signed-in person by id, because that is who `self` resolved to. The route is
  // the same one, so a link that differs only in that one segment is followed;
  // any other path is still refused.
  // The same reads packages/canvas-api-catalog/src/operation-admission.ts names
  // as canvasRedirectRead. scripts/test/canvas-redirect-read.test.mjs fails if
  // this rule and that one ever name different operations.
  function redirectRead(operation) {
    return operation.readOnly === true && operation.responseType === "void"
      && /redirect/i.test(`${operation.summary || ""} ${operation.description || ""}`);
  }

  function sameRequestOrigin(candidate) {
    try { return new URL(candidate).origin === location.origin; } catch { return false; }
  }

  function samePersonPath(candidate, pathname) {
    const wanted = pathname.split("/");
    const offered = candidate.split("/");
    // Canvas answers a route that left the person implicit, such as
    // `/users/activity_stream`, with links that name that person: the same
    // route, written out. One added person segment directly after `users` is
    // that same route; anything else is a different address and is refused.
    if (offered.length === wanted.length + 1) {
      const at = offered.findIndex((segment, index) => segment !== wanted[index]);
      if (at < 1 || offered[at - 1] !== "users") return false;
      if (!/^(?:self|[1-9][0-9]{0,18})$/.test(offered[at])) return false;
      return offered.slice(at + 1).join("/") === wanted.slice(at).join("/");
    }
    if (wanted.length !== offered.length) return false;
    let resolvedSelf = false;
    for (const [index, segment] of wanted.entries()) {
      if (segment === offered[index]) continue;
      if (segment !== "self" || !/^[1-9][0-9]{0,18}$/.test(offered[index])) return false;
      resolvedSelf = true;
    }
    return resolvedSelf;
  }

  /**
   * The links Canvas offered for this listing. A link that leaves this Canvas
   * site is refused outright: it is not this site's answer. A link that stays on
   * the site but names a different address or a different query is simply not
   * followed, and `report.incomplete` says the listing goes on beyond what
   * Morrow read. Canvas does both to its own listings, and refusing the page
   * already in hand would throw away an answer Canvas gave correctly.
   */
  function linkHeaderUrls(value, origin, pathname, requested, report = {}) {
    const links = new Map();
    const raw = String(value || "");
    if (!raw.trim()) return links;
    for (const part of raw.split(",")) {
      const match = /^\s*<([^>]+)>;\s*rel="?([a-z]+)"?\s*$/i.exec(part);
      if (!match) throw new Error("canvas_pagination_header_refused");
      const relation = match[2].toLowerCase();
      // Canvas writes some Link headers as a path alone. A relative address is
      // resolved against this page's own origin, which is the origin the check
      // below requires anyway.
      let url;
      try { url = new URL(match[1], origin); } catch { throw new Error("canvas_pagination_header_refused"); }
      if (url.origin !== origin) {
        if (relation === "next") throw new Error("canvas_pagination_origin_refused");
        continue;
      }
      if (url.pathname !== pathname && !samePersonPath(url.pathname, pathname)) {
        if (relation === "next") report.incomplete = true;
        continue;
      }
      if (relation === "next" && requested && !sameRequestParameters(url, requested)) {
        report.incomplete = true;
        continue;
      }
      if (links.has(relation)) throw new Error("canvas_pagination_header_refused");
      links.set(relation, url);
    }
    return links;
  }

  // Whether Canvas said the listing continues, read from the header alone.
  function hasNextRelation(value) {
    return String(value || "").split(",").some((part) => /;\s*rel="?next"?\s*$/i.test(part.trim()));
  }

  function nextLink(value, origin, pathname) {
    return linkHeaderUrls(value, origin, pathname).get("next")?.href || null;
  }

  function paginationPage(url) {
    const raw = url ? url.searchParams.get("page") : null;
    return /^[1-9][0-9]{0,8}$/.test(raw || "") ? Number(raw) : null;
  }

  // Canvas sends rel="last" with numeric pagination and omits it for bookmark
  // cursors, so the exact unread page count is available only in the numeric
  // case. null means "not stated by Canvas", never zero. Live-unverified.
  function unreadPageCount(links) {
    const next = paginationPage(links.get("next"));
    const last = paginationPage(links.get("last"));
    return next !== null && last !== null && last >= next ? last - next + 1 : null;
  }

  // A later page must preserve every query that defined the first page. Canvas
  // may add one bounded per_page value and one page cursor. It may not remove a
  // filter, change a value, repeat a control, or add a new query that widens the
  // read.
  function sameRequestParameters(resumed, requested) {
    const requestedNames = new Set(requested.searchParams.keys());
    const resumedNames = new Set(resumed.searchParams.keys());
    for (const name of requestedNames) {
      if (name === "page" || name === "per_page") continue;
      const expected = requested.searchParams.getAll(name);
      const observed = resumed.searchParams.getAll(name);
      if (observed.length !== expected.length || expected.some((value, index) => observed[index] !== value)) return false;
    }
    // Canvas writes some of its own defaults into the later-page address: the
    // JSON response shape it already returned, and the id the route's own path
    // states. Neither widens the read, and refusing them would end a listing
    // Canvas paginated correctly.
    const echoed = (name) => {
      if (name === "format") return resumed.searchParams.getAll(name).join() === "json";
      const values = resumed.searchParams.getAll(name);
      const owned = /(?:^|_)id$/.test(name) && values.length === 1 && /^[1-9][0-9]*$/.test(values[0]);
      return owned && resumed.pathname.split("/").includes(values[0]);
    };
    for (const name of resumedNames) {
      if (name === "page" || name === "per_page" || requestedNames.has(name)) continue;
      if (!echoed(name)) return false;
    }
    const pages = resumed.searchParams.getAll("page");
    if (pages.length !== 1 || pages[0].length < 1 || pages[0].length > 1_024) return false;
    // Canvas caps the page size of some routes below what the request asked for
    // and writes its own cap into the later-page address. A smaller page reads
    // less at a time, never more, so it does not widen the read. Requiring the
    // asked-for size back ended every listing Canvas capped: the read stopped
    // after one page and reported the rest as unavailable.
    const expectedPerPage = requested.searchParams.getAll("per_page");
    const observedPerPage = resumed.searchParams.getAll("per_page");
    const pageSize = (value) => (/^[1-9][0-9]{0,3}$/.test(value) ? Number(value) : null);
    if (observedPerPage.length > 1) return false;
    if (expectedPerPage.length > 0) {
      if (expectedPerPage.length > 1 || observedPerPage.length !== 1) return false;
      const asked = pageSize(expectedPerPage[0]);
      const given = pageSize(observedPerPage[0]);
      if (asked === null || given === null || given > asked) return false;
    } else if (observedPerPage.length === 1 && !/^(?:[1-9]|[1-9][0-9]|100)$/.test(observedPerPage[0])) return false;
    return true;
  }

  // The public token is only an identifier. The service worker atomically claims
  // its one-use record before it sends this private state into the course tab.
  function decodeResumeToken(value, requested, state) {
    if (typeof value !== "string" || value.length < 8 || value.length > 4_096 || !/^[A-Za-z0-9_-]+$/.test(value)) {
      throw new Error("canvas_pagination_resume_refused");
    }
    if (!state || typeof state !== "object" || Array.isArray(state)
      || Object.keys(state).some((key) => !["schema", "nextUrl", "pagesRead"].includes(key))
      || state.schema !== "morrow.canvas-list-resume-state.v1"
      || !Number.isSafeInteger(state.pagesRead) || state.pagesRead < 1 || state.pagesRead >= MAX_RESUMED_PAGES
      || typeof state.nextUrl !== "string") {
      throw new Error("canvas_pagination_resume_refused");
    }
    let url;
    try {
      url = new URL(state.nextUrl);
    } catch {
      throw new Error("canvas_pagination_resume_refused");
    }
    if (url.protocol !== location.protocol || url.origin !== location.origin
      || url.pathname !== requested.pathname || url.hash !== "" || !sameRequestParameters(url, requested)) {
      throw new Error("canvas_pagination_resume_refused");
    }
    return { href: url.href, pagesRead: state.pagesRead };
  }

  function listResumeRequest(args, isRead) {
    const value = args.morrow_list_resume;
    if (value === undefined) return null;
    if (!isRead || !value || typeof value !== "object" || Array.isArray(value)
      || Object.keys(value).some((key) => key !== "next_page")) {
      throw new Error("canvas_pagination_resume_refused");
    }
    return value;
  }

  function canvasArrayMemberName(name) {
    const normalized = name === "blackout_dates:" ? "blackout_dates" : name;
    // Canvas takes these as a list of records: every field under them is written
    // with the list marker, as `polls[][question]`. The set is the parents whose
    // form parameters are all arrays in the Canvas catalog, and
    // scripts/test/canvas-array-member-name.test.mjs fails if the catalog gains
    // one this expression does not name.
    const recordField = /^(assignment_extensions|events|grading_periods|grading_scheme_entry|order|poll_choices|poll_sessions|poll_submissions|polls|quiz_extensions|quiz_groups|quiz_submissions|ratings)(\[[^\]]+\])$/.exec(normalized);
    if (recordField) return `${recordField[1]}[]${recordField[2]}`;
    const timetableField = /^timetables\[course_section_id\](\[[^\]]+\])$/.exec(normalized);
    if (timetableField) return `timetables[course_section_id][]${timetableField[1]}`;
    return `${normalized}[]`;
  }

  // Canvas reads a list of records from a form one record at a time: every field
  // of the first record, then every field of the second. Morrow takes those
  // records as one array per field, so the fields of one parent are written
  // together here, index by index. Sending them field by field instead would
  // make Canvas read `name, name, value, value` as three records rather than two.
  function appendRecordList(target, parent, entries) {
    const length = entries.reduce((most, [, value]) => Math.max(most, Array.isArray(value) ? value.length : 0), 0);
    for (let index = 0; index < length; index += 1) {
      for (const [wireName, value] of entries) {
        if (!Array.isArray(value) || index >= value.length) continue;
        const field = wireName.slice(parent.length);
        const entry = value[index];
        if (entry && typeof entry === "object" && !Array.isArray(entry)) {
          for (const [key, child] of Object.entries(entry)) appendValue(target, `${parent}[]${field}[${key}]`, child);
        } else {
          target.append(`${parent}[]${field}`, entry === null ? "" : String(entry));
        }
      }
    }
  }

  function recordListParent(name) {
    const match = canvasArrayMemberName(name).match(/^([A-Za-z0-9_]+)\[\]\[/);
    return match ? match[1] : null;
  }

  function appendBody(target, entries) {
    const groups = new Map();
    for (const [parameter, value] of entries) {
      const parent = Array.isArray(value) ? recordListParent(parameter.wireName) : null;
      if (!parent) continue;
      if (!groups.has(parent)) groups.set(parent, []);
      groups.get(parent).push([parameter.wireName, value]);
    }
    const written = new Set();
    for (const [parameter, value] of entries) {
      const parent = Array.isArray(value) ? recordListParent(parameter.wireName) : null;
      if (!parent) { appendValue(target, parameter.wireName, value); continue; }
      if (written.has(parent)) continue;
      written.add(parent);
      appendRecordList(target, parent, groups.get(parent));
    }
  }

  // Canvas writes a repeated record with its index in the field name and
  // publishes that index as the letter X, as `appointment_group[new_appointments][X]`
  // and `calendar_event[child_event_data][X][start_at]`. The letter is a
  // placeholder, never a field: sending it writes a field Canvas ignores, so the
  // values silently never reach the change. Each element is written at its own
  // index instead. scripts/test/canvas-indexed-parameter.test.mjs holds the set.
  function appendIndexedValue(target, name, value) {
    const entries = Array.isArray(value) ? value : [value];
    entries.forEach((entry, index) => {
      appendValue(target, name.replace("[X]", `[${index}]`), entry);
    });
  }

  function appendValue(target, name, value) {
    const normalized = name === "blackout_dates:" ? "blackout_dates" : name;
    if (normalized.includes("[X]")) {
      appendIndexedValue(target, normalized, value);
      return;
    }
    if (Array.isArray(value)) {
      const memberName = canvasArrayMemberName(normalized);
      for (const entry of value) {
        if (entry && typeof entry === "object" && !Array.isArray(entry)) {
          for (const [key, child] of Object.entries(entry)) appendValue(target, `${memberName}[${key}]`, child);
        } else {
          target.append(memberName, entry === null ? "" : String(entry));
        }
      }
      return;
    }
    if (value && typeof value === "object") {
      for (const [key, child] of Object.entries(value)) appendValue(target, `${normalized}[${key}]`, child);
      return;
    }
    target.append(normalized, value === null ? "" : String(value));
  }

  function wirePath(name) {
    return String(name || "").match(/[^\[\]]+/g) || [];
  }

  function assignJsonValue(target, name, value) {
    const path = wirePath(name);
    if (path.length === 0) throw new TypeError("canvas_body_parameter_invalid");
    let current = target;
    for (let index = 0; index < path.length - 1; index += 1) {
      const part = path[index];
      if (!current[part] || typeof current[part] !== "object" || Array.isArray(current[part])) current[part] = {};
      current = current[part];
    }
    current[path[path.length - 1]] = value;
  }

  // The two New Quizzes write rules, copied from
  // src/new-quiz-write-contract.js because Chrome injects this file as a
  // classic script with no module scope.
  // scripts/test/canvas-new-quiz-write-contract.test.mjs executes both copies
  // and fails if one of them disagrees with that file.
  //
  // Every POST and PATCH on /api/quiz/v1 sends a JSON body, not only the two
  // item routes: New Quizzes is a separate service from the Canvas Rails API,
  // and the harvested client sends JSON for all of them. Both encodings are
  // live-unverified against a Morrow-connected tenant.
  function usesJsonBody(operation) {
    return operation?.family === "new-quizzes"
      && typeof operation.path === "string" && operation.path.startsWith("/quiz/v1/")
      && ["POST", "PATCH"].includes(operation.method);
  }

  const NEW_QUIZ_SETTINGS_MERGE_GROUPS = ["filters", "multiple_attempts", "result_view_settings"];
  const NEW_QUIZ_SETTINGS_WIRE_PREFIX = "quiz[quiz_settings]";
  const NEW_QUIZ_SETTINGS_OPERATION_KEY = "PATCH /quiz/v1/courses/{course_id}/quizzes/{assignment_id}#update_single_quiz";

  function plainObject(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
  }

  function mergeQuizSettings(current, requested) {
    const base = plainObject(current) ? current : {};
    const change = plainObject(requested) ? requested : {};
    const merged = { ...base, ...change };
    const preserved = [];
    for (const key of Object.keys(base)) {
      const grouped = NEW_QUIZ_SETTINGS_MERGE_GROUPS.includes(key) && plainObject(base[key]);
      if (grouped && plainObject(change[key])) {
        merged[key] = { ...base[key], ...change[key] };
        for (const leaf of Object.keys(base[key])) {
          if (!Object.hasOwn(change[key], leaf)) preserved.push(`${key}.${leaf}`);
        }
      } else if (Object.hasOwn(change, key)) {
        // The caller replaced the whole value, group or not, so nothing here was kept.
      } else if (grouped) {
        for (const leaf of Object.keys(base[key])) preserved.push(`${key}.${leaf}`);
      } else {
        preserved.push(key);
      }
    }
    return { merged, preserved: preserved.sort() };
  }

  // The New Quiz item base digest, copied from src/new-quiz-write-contract.js
  // because Chrome injects this file as a classic script with no module scope.
  // scripts/test/canvas-new-quiz-write-contract.test.mjs runs both copies
  // against the same inputs and fails if they disagree.
  //
  // A partial item PATCH merges server-side, so the freshness fence binds only
  // the entry fields the patch replaces. When a patch touches a coupled field
  // the base covers all four coupled fields together.
  const NEW_QUIZ_ITEM_BASE_COUPLED_FIELDS = ["interaction_data", "scoring_data", "interaction_type_slug", "properties"];

  function newQuizItemBaseFieldNames(changedEntryFields) {
    const fields = Array.isArray(changedEntryFields)
      ? changedEntryFields.filter((field) => typeof field === "string" && field)
      : [];
    const names = [...new Set(fields)];
    if (names.some((field) => NEW_QUIZ_ITEM_BASE_COUPLED_FIELDS.includes(field))) {
      for (const field of NEW_QUIZ_ITEM_BASE_COUPLED_FIELDS) {
        if (!names.includes(field)) names.push(field);
      }
    }
    return names;
  }

  function newQuizItemBaseFields(item, changedEntryFields) {
    const entry = plainObject(item) && plainObject(item.entry) ? item.entry : {};
    const fields = {};
    for (const field of newQuizItemBaseFieldNames(changedEntryFields)) {
      fields[field] = entry[field] === undefined ? null : entry[field];
    }
    return fields;
  }

  function newQuizItemBaseDigestSource(item, changedEntryFields) {
    return stable(newQuizItemBaseFields(item, changedEntryFields));
  }

  // The settings leaves this request actually carries, rebuilt as the nested
  // object the New Quizzes service expects. null means the change touches no
  // setting, so the title, instructions, dates and points of a quiz can still
  // be changed without reading its settings first.
  function requestedQuizSettings(operation, args) {
    const requested = {};
    let present = false;
    for (const parameter of operation.parameters || []) {
      const wireName = String(parameter.wireName || "");
      if (parameter.location !== "form" || !wireName.startsWith(NEW_QUIZ_SETTINGS_WIRE_PREFIX)) continue;
      const value = args[parameter.inputName];
      if (value === undefined) continue;
      present = true;
      assignJsonValue(requested, wireName.slice(NEW_QUIZ_SETTINGS_WIRE_PREFIX.length), value);
    }
    return present ? requested : null;
  }

  function validNewQuizSettingsGuard(guard) {
    return plainObject(guard) && Object.keys(guard).length === 1
      && typeof guard.current_quiz_settings_sha256 === "string"
      && /^[0-9a-f]{64}$/.test(guard.current_quiz_settings_sha256);
  }

  // A partial quiz_settings PATCH can replace the whole block, so changing one
  // setting can delete every setting nobody asked about. The merge is the
  // safety property, not an advisory step: a quiz Morrow cannot read is a
  // refusal, never a warning, and the request is not sent.
  async function checkNewQuizSettingsSource(operation, args, url, expiresAt) {
    const guard = args.morrow_new_quiz_settings_guard;
    const settings = operation.key === NEW_QUIZ_SETTINGS_OPERATION_KEY ? requestedQuizSettings(operation, args) : null;
    if (!settings) {
      if (guard !== undefined) {
        throw new Error("new_quiz_settings_guard_refused: This change does not alter New Quiz settings, so it must not carry a settings guard. No change was sent.");
      }
      return null;
    }
    if (!validNewQuizSettingsGuard(guard)) {
      throw new Error("new_quiz_settings_guard_required: This New Quiz settings change needs the current settings from a fresh read of this quiz. No change was sent.");
    }
    let before;
    try {
      before = await pageJson(url, expiresAt);
    } catch {
      throw new Error("new_quiz_settings_read_failed: Morrow could not read this quiz before changing its settings. No change was sent.");
    }
    const quizId = pageId(args.assignment_id);
    if (!quizId || !plainObject(before) || pageId(before.id) !== quizId || !plainObject(before.quiz_settings)
      || (before.course_id !== undefined && pageId(before.course_id) !== pageId(args.course_id))) {
      throw new Error("new_quiz_settings_target_changed: This quiz does not report the settings Morrow has to preserve. No change was sent.");
    }
    if (await bodyDigest(stable(before.quiz_settings)) !== guard.current_quiz_settings_sha256) {
      throw new Error("new_quiz_settings_stale: These New Quiz settings changed in Canvas after they were read. No change was sent. Read the settings again and make a new change.");
    }
    const requestedQuizFields = newQuizPayloadFromArguments(operation, args);
    delete requestedQuizFields.quiz_settings;
    return {
      ...mergeQuizSettings(before.quiz_settings, settings),
      before: before.quiz_settings,
      requestedQuizFields,
    };
  }

  // Canvas saves a cleared count as 0 and a cleared IP list as [], whatever cleared value it was sent.
  function canvasSavedQuizSettings(settings) {
    if (!plainObject(settings)) return settings;
    const saved = JSON.parse(JSON.stringify(settings));
    if (Object.hasOwn(saved, "session_time_limit_in_seconds") && saved.session_time_limit_in_seconds === null) saved.session_time_limit_in_seconds = 0;
    if (plainObject(saved.multiple_attempts)) {
      for (const key of ["max_attempts", "cooling_period_seconds"]) {
        if (Object.hasOwn(saved.multiple_attempts, key) && saved.multiple_attempts[key] === null) saved.multiple_attempts[key] = 0;
      }
    }
    if (plainObject(saved.filters) && Object.hasOwn(saved.filters, "ips") && saved.filters.ips === null) saved.filters.ips = [];
    return saved;
  }

  async function verifyNewQuizSettingsChange(args, url, expectedSettings, previousSettings = null, requestedQuizFields = {}, expiresAt) {
    const base = { schema: "morrow.browser-verification.v1", strategy: "new-quiz-settings" };
    let saved;
    try {
      saved = await pageJson(url, expiresAt);
    } catch {
      return { ...base, status: "unconfirmed", reason: "new_quiz_settings_readback_unavailable" };
    }
    if (!plainObject(saved) || pageId(saved.id) !== pageId(args.assignment_id)
      || (saved.course_id !== undefined && pageId(saved.course_id) !== pageId(args.course_id))) {
      return { ...base, status: "mismatch", reason: "new_quiz_settings_readback_target_changed" };
    }
    if (!plainObject(saved.quiz_settings)) {
      return { ...base, status: "unconfirmed", reason: "new_quiz_settings_readback_missing" };
    }
    const savedSettings = stable(saved.quiz_settings);
    if (savedSettings !== stable(expectedSettings) && savedSettings !== stable(canvasSavedQuizSettings(expectedSettings))) {
      if (plainObject(previousSettings) && savedSettings === stable(previousSettings)) {
        return { ...base, status: "mismatch", reason: "new_quiz_settings_readback_no_effect" };
      }
      return { ...base, status: "mismatch", reason: "new_quiz_settings_readback_mismatch" };
    }
    if (!requestedNewQuizItemShapeMatches(saved, requestedQuizFields)) {
      return { ...base, status: "mismatch", reason: "new_quiz_requested_fields_readback_mismatch" };
    }
    return {
      ...base,
      status: "verified",
      evidence: Object.keys(requestedQuizFields).length > 0
        ? "complete_settings_and_requested_quiz_fields_reread_after_write"
        : "complete_settings_reread_after_write",
    };
  }

  // The New Quiz item id rule, copied from src/new-quiz-item-guard.js because
  // Chrome injects this file as a classic script with no module scope.
  // scripts/test/canvas-new-quiz-item-guard.test.mjs executes both copies and
  // fails if one of them disagrees with that file.
  //
  // In-place updates retain every interaction id. Morrow has not verified
  // how structural edits merge on a live tenant, so structural changes use
  // separate reviewed delete and create operations.
  const NEW_QUIZ_INTERACTION_ID_GROUPS = [
    "choices", "questions", "blanks", "entries", "categories", "distractors", "word_bank_choices",
  ];
  const NEW_QUIZ_ITEM_CREATE_KEY = "POST /quiz/v1/courses/{course_id}/quizzes/{assignment_id}/items#create_quiz_item";
  const NEW_QUIZ_ITEM_OPERATION_KEY = "PATCH /quiz/v1/courses/{course_id}/quizzes/{assignment_id}/items/{item_id}#update_quiz_item";
  const NEW_QUIZ_ITEM_DELETE_KEY = "DELETE /quiz/v1/courses/{course_id}/quizzes/{assignment_id}/items/{item_id}#delete_quiz_item";
  const NEW_QUIZ_CREATE_KEY = "POST /quiz/v1/courses/{course_id}/quizzes#create_new_quiz";
  const NEW_QUIZ_DELETE_KEY = "DELETE /quiz/v1/courses/{course_id}/quizzes/{assignment_id}#delete_new_quiz";
  const NEW_QUIZ_COURSE_ACCOMMODATIONS_KEY = "POST /quiz/v1/courses/{course_id}/accommodations#set_course_level_accommodations";
  const NEW_QUIZ_QUIZ_ACCOMMODATIONS_KEY = "POST /quiz/v1/courses/{course_id}/quizzes/{assignment_id}/accommodations#set_quiz_level_accommodations";
  const NEW_QUIZ_REPORT_KEY = "POST /quiz/v1/courses/{course_id}/quizzes/{assignment_id}/reports#create_quiz_report";
  const NEW_QUIZ_ITEM_LIMIT = 10_000;
  const NEW_QUIZ_ITEM_PAGE_LIMIT = 100;

  function newQuizMemberId(member) {
    if (!plainObject(member)) return null;
    if (typeof member.id === "number" && Number.isSafeInteger(member.id)) return String(member.id);
    return typeof member.id === "string" && member.id.trim() !== "" && member.id.length <= 200 ? member.id : null;
  }

  function newQuizInteractionIds(item) {
    const entry = plainObject(item) ? item.entry : null;
    const interaction = plainObject(entry) ? entry.interaction_data : null;
    const ids = {};
    if (!plainObject(interaction)) return ids;
    for (const group of NEW_QUIZ_INTERACTION_ID_GROUPS) {
      const members = interaction[group];
      if (Array.isArray(members)) {
        ids[group] = members.map(newQuizMemberId);
        continue;
      }
      if (plainObject(members)) {
        ids[group] = Object.entries(members).map(([key, member]) => newQuizMemberId(member) === key ? key : null);
      }
    }
    return ids;
  }

  function newQuizIdsPreserved(before, after) {
    const left = newQuizInteractionIds(before);
    const right = newQuizInteractionIds(after);
    for (const group of new Set([...Object.keys(left), ...Object.keys(right)])) {
      const leftIds = left[group];
      const rightIds = right[group];
      if (!leftIds || !rightIds) return false;
      if (leftIds.includes(null) || rightIds.includes(null)) return false;
      const leftSet = new Set(leftIds);
      const rightSet = new Set(rightIds);
      if (leftSet.size !== leftIds.length || rightSet.size !== rightIds.length) return false;
      // New Quizzes merges answers by id: an answer added under a new id, or removed while every
      // other id stays, saves cleanly, but renaming ids (dropping some while adding others) leaves
      // the old answers behind as blanks. A change may add ids or remove ids, never both.
      const added = [...rightSet].some((id) => !leftSet.has(id));
      const removed = [...leftSet].some((id) => !rightSet.has(id));
      if (added && removed) return false;
    }
    return true;
  }

  function validNewQuizPositionGuard(guard) {
    return plainObject(guard) && Object.keys(guard).length === 4
      && guard.kind === "new_quiz_item_position"
      && typeof guard.before_item_ids_sha256 === "string" && /^[0-9a-f]{64}$/.test(guard.before_item_ids_sha256)
      && typeof guard.expected_item_ids_sha256 === "string" && /^[0-9a-f]{64}$/.test(guard.expected_item_ids_sha256)
      && Array.isArray(guard.expected_item_ids) && guard.expected_item_ids.length > 0 && guard.expected_item_ids.length <= NEW_QUIZ_ITEM_LIMIT
      && guard.expected_item_ids.every((id) => pageId(id) !== null)
      && new Set(guard.expected_item_ids.map(String)).size === guard.expected_item_ids.length;
  }

  function validNewQuizItemBaseGuard(guard) {
    return plainObject(guard) && Object.keys(guard).length === 2
      && guard.kind === "new_quiz_item_base"
      && typeof guard.changed_fields_sha256 === "string" && /^[0-9a-f]{64}$/.test(guard.changed_fields_sha256);
  }

  function newQuizItemsListUrl(itemUrl) {
    const listUrl = new URL(itemUrl);
    if (/\/items\/[1-9][0-9]{0,18}$/.test(listUrl.pathname)) {
      listUrl.pathname = listUrl.pathname.replace(/\/[1-9][0-9]{0,18}$/, "");
    } else if (!/\/items$/.test(listUrl.pathname)) {
      throw new Error("new_quiz_item_list_target_invalid");
    }
    listUrl.search = "";
    listUrl.searchParams.set("per_page", String(NEW_QUIZ_ITEM_PAGE_LIMIT));
    return listUrl;
  }

  function newQuizItemPayloadFromArguments(operation, args) {
    const root = {};
    let present = false;
    for (const parameter of operation.parameters || []) {
      const wireName = String(parameter.wireName || "");
      if (parameter.location !== "form" || !wireName.startsWith("item[")) continue;
      const value = args[parameter.inputName];
      if (value === undefined) continue;
      assignJsonValue(root, wireName, value);
      present = true;
    }
    return present && plainObject(root.item) ? root.item : null;
  }

  function validNewQuizLifecycleGuard(guard, kind) {
    if (!plainObject(guard) || guard.kind !== kind
      || typeof guard.before_items_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(guard.before_items_sha256)) return false;
    if (kind === "create") {
      return Object.keys(guard).length === 3
        && typeof guard.payload_sha256 === "string" && /^[0-9a-f]{64}$/.test(guard.payload_sha256);
    }
    return Object.keys(guard).length === 5
      && typeof guard.target_item_sha256 === "string" && /^[0-9a-f]{64}$/.test(guard.target_item_sha256)
      && pageId(guard.item_id) !== null && guard.entry_type === "Item";
  }

  async function checkNewQuizItemLifecycleSource(operation, args, url, expiresAt) {
    const guard = args.morrow_new_quiz_item_lifecycle_guard;
    const kind = operation.key === NEW_QUIZ_ITEM_CREATE_KEY ? "create"
      : operation.key === NEW_QUIZ_ITEM_DELETE_KEY ? "delete" : "";
    if (!kind) {
      if (guard !== undefined) throw new Error("new_quiz_item_lifecycle_guard_refused: This operation is not a New Quiz item create or delete. No change was sent.");
      return null;
    }
    if (!validNewQuizLifecycleGuard(guard, kind)) {
      throw new Error(`new_quiz_item_lifecycle_guard_required: A New Quiz item ${kind} needs one complete fresh item list from the lifecycle planner. No change was sent.`);
    }
    const beforeItems = await newQuizItemMembership(url, expiresAt);
    const before = beforeItems.map((item) => item.id);
    if (await bodyDigest(stable(beforeItems)) !== guard.before_items_sha256) {
      throw new Error("new_quiz_item_lifecycle_stale: The saved New Quiz item list changed after this operation was planned. No change was sent.");
    }
    const listUrl = newQuizItemsListUrl(url);
    if (kind === "create") {
      const payload = newQuizItemPayloadFromArguments(operation, args);
      const reason = NEW_QUIZ_ITEM_PAYLOAD_CONTRACT.completeQuizItemPayloadReason(payload);
      if (reason) throw new Error(`new_quiz_item_payload_invalid: ${NEW_QUIZ_ITEM_PAYLOAD_CONTRACT.quizItemPayloadMessage(reason)} No change was sent.`);
      if (await bodyDigest(stable(payload)) !== guard.payload_sha256) {
        throw new Error("new_quiz_item_lifecycle_guard_invalid: The reviewed question payload does not match this create. No change was sent.");
      }
      return { kind, before, listUrl, payload };
    }
    const itemId = pageId(args.item_id);
    if (!itemId || itemId !== pageId(guard.item_id) || !before.includes(itemId)) {
      throw new Error("new_quiz_item_lifecycle_guard_invalid: The reviewed item is not in the complete saved New Quiz item list. No change was sent.");
    }
    let item;
    try {
      item = await pageJson(url, expiresAt);
    } catch {
      throw new Error("new_quiz_item_read_failed: Morrow could not read the item before deleting it. No change was sent.");
    }
    if (await bodyDigest(stable(item)) !== guard.target_item_sha256) {
      throw new Error("new_quiz_item_lifecycle_stale: The target New Quiz item changed after this operation was planned. No change was sent.");
    }
    if (!plainObject(item) || pageId(item.id) !== itemId || item.entry_type !== "Item"
      || pageId(item.stimulus_quiz_entry_id) || item.entry_editable === false || item.immutable === true
      || item.status !== "mutable") {
      throw new Error("new_quiz_item_delete_dependency_unverified: This item is not an editable standalone question. No change was sent.");
    }
    return { kind, before, listUrl, itemId };
  }

  function requestedNewQuizItemShapeMatches(actual, expected) {
    if (Array.isArray(expected)) {
      return Array.isArray(actual) && actual.length === expected.length
        && expected.every((value, index) => requestedNewQuizItemShapeMatches(actual[index], value));
    }
    if (plainObject(expected)) {
      return plainObject(actual) && Object.entries(expected)
        .every(([key, value]) => Object.hasOwn(actual, key) && requestedNewQuizItemShapeMatches(actual[key], value));
    }
    if (expected === null || typeof expected === "boolean") return actual === expected;
    if ((typeof expected === "string" || typeof expected === "number")
      && (typeof actual === "string" || typeof actual === "number")) return stableUrlText(String(actual)) === stableUrlText(String(expected));
    return actual === expected;
  }

  // A fresh list proves a mismatch only when it lacks the approved result. When it holds the
  // approved result and also changed in another way, such as a second copy Chrome sent on its own
  // after a reused connection closed, or a question a colleague added or removed at the same
  // moment, it proves nothing about this one change, so the change stays unconfirmed.
  async function verifyNewQuizItemLifecycleChange(change, writeData, expiresAt) {
    const base = { schema: "morrow.browser-verification.v1", strategy: "new-quiz-item-lifecycle" };
    try {
      const after = (await newQuizItemMembership(change.listUrl, expiresAt)).map((item) => item.id);
      const additions = after.filter((id) => !change.before.includes(id));
      const removed = change.before.filter((id) => !after.includes(id));
      if (change.kind === "delete") {
        if (after.includes(change.itemId)) return { ...base, status: "mismatch", reason: "new_quiz_item_delete_readback_mismatch" };
        const expected = change.before.filter((id) => id !== change.itemId);
        return after.length === expected.length && after.every((id, index) => id === expected[index])
          ? { ...base, status: "verified", evidence: "complete_item_list_reread_after_delete" }
          : { ...base, status: "unconfirmed", reason: "new_quiz_item_list_changed_concurrently" };
      }
      if (additions.length === 0) return { ...base, status: "mismatch", reason: "new_quiz_item_create_membership_mismatch" };
      const responseId = pageId(writeData?.id ?? writeData?.item?.id);
      if (responseId && !after.includes(responseId)) return { ...base, status: "mismatch", reason: "new_quiz_item_create_id_mismatch" };
      if (responseId && change.before.includes(responseId)) return { ...base, status: "unconfirmed", reason: "new_quiz_item_create_answer_not_new" };
      const itemId = responseId || (additions.length === 1 ? additions[0] : "");
      if (!itemId) return { ...base, status: "unconfirmed", reason: "new_quiz_item_duplicate_effect_suspected" };
      const concurrent = additions.length > 1 || removed.length > 0;
      // Another question added or removed ahead of this one moves it, so its position proves nothing then.
      const requested = { ...change.payload };
      if (concurrent) delete requested.position;
      const itemUrl = new URL(change.listUrl);
      itemUrl.pathname = `${itemUrl.pathname}/${itemId}`;
      itemUrl.search = "";
      const saved = await pageJson(itemUrl, expiresAt);
      if (!plainObject(saved) || pageId(saved.id) !== itemId || !requestedNewQuizItemShapeMatches(saved, requested)) {
        return { ...base, status: "mismatch", reason: "new_quiz_item_create_readback_mismatch" };
      }
      if (additions.length > 1) return { ...base, status: "unconfirmed", reason: "new_quiz_item_duplicate_effect_suspected" };
      if (removed.length > 0) return { ...base, status: "unconfirmed", reason: "new_quiz_item_list_changed_concurrently" };
      return { ...base, status: "verified", evidence: "complete_item_list_and_created_item_reread" };
    } catch {
      return { ...base, status: "unconfirmed", reason: "new_quiz_item_lifecycle_readback_unavailable" };
    }
  }

  function newQuizListUrl(url) {
    const listUrl = new URL(url);
    if (/\/quizzes\/[1-9][0-9]{0,18}$/.test(listUrl.pathname)) {
      listUrl.pathname = listUrl.pathname.replace(/\/[1-9][0-9]{0,18}$/, "");
    } else if (!/\/quizzes$/.test(listUrl.pathname)) {
      throw new Error("new_quiz_list_target_invalid");
    }
    listUrl.search = "";
    listUrl.searchParams.set("per_page", String(NEW_QUIZ_ITEM_PAGE_LIMIT));
    return listUrl;
  }

  async function newQuizMembership(url, expiresAt) {
    const requested = newQuizListUrl(url);
    const ids = [];
    let next = requested.href;
    let pages = 0;
    while (next && pages < Math.ceil(NEW_QUIZ_ITEM_LIMIT / NEW_QUIZ_ITEM_PAGE_LIMIT)) {
      const response = await fetch(next, { credentials: "include", cache: "no-store", redirect: "error", headers: { Accept: "application/json+canvas-string-ids" }, signal: requestSignal(expiresAt) });
      if (!response.ok) { try { const cancellation = response?.body?.cancel?.(); if (cancellation && typeof cancellation.catch === "function") void cancellation.catch(() => {}); } catch {} throw new Error("new_quiz_list_read_failed"); }
      const rows = JSON.parse(await readBounded(response));
      if (!Array.isArray(rows) || rows.length > NEW_QUIZ_ITEM_PAGE_LIMIT || ids.length + rows.length > NEW_QUIZ_ITEM_LIMIT) {
        throw new Error("new_quiz_list_incomplete");
      }
      for (const row of rows) {
        const id = plainObject(row) ? pageId(row.id) : null;
        if (!id || ids.includes(id)) throw new Error("new_quiz_list_invalid");
        ids.push(id);
      }
      pages += 1;
      const links = linkHeaderUrls(response.headers.get("Link"), location.origin, requested.pathname, requested);
      next = links.get("next")?.href || null;
    }
    if (next) throw new Error("new_quiz_list_incomplete");
    return ids.sort((left, right) => left.length - right.length || (left < right ? -1 : left > right ? 1 : 0));
  }

  function newQuizPayloadFromArguments(operation, args) {
    const root = {};
    let present = false;
    for (const parameter of operation.parameters || []) {
      const wireName = String(parameter.wireName || "");
      if (parameter.location !== "form" || !wireName.startsWith("quiz[")) continue;
      const value = args[parameter.inputName];
      if (value === undefined) continue;
      assignJsonValue(root, wireName, value);
      present = true;
    }
    return present && plainObject(root.quiz) ? root.quiz : {};
  }

  // The one order both sides compare a New Quiz membership in: shortest id
  // first, then by value. packages/mcp-server/src/new-quiz-lifecycle.ts sorts
  // the reviewed set the same way.
  function newQuizIdOrder(ids) {
    return [...ids].sort((left, right) => left.length - right.length || (left < right ? -1 : left > right ? 1 : 0));
  }

  function validNewQuizGuard(guard, kind) {
    if (!plainObject(guard) || guard.kind !== kind
      || !Array.isArray(guard.before_quiz_ids) || guard.before_quiz_ids.length > NEW_QUIZ_ITEM_LIMIT
      || guard.before_quiz_ids.some((id) => pageId(id) === null)
      || new Set(guard.before_quiz_ids.map(String)).size !== guard.before_quiz_ids.length
      || typeof guard.before_quiz_ids_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(guard.before_quiz_ids_sha256)) return false;
    if (kind === "create") return Object.keys(guard).length === 4
      && typeof guard.payload_sha256 === "string" && /^[0-9a-f]{64}$/.test(guard.payload_sha256);
    return Object.keys(guard).length === 7
      && typeof guard.target_quiz_sha256 === "string" && /^[0-9a-f]{64}$/.test(guard.target_quiz_sha256)
      && typeof guard.target_items_sha256 === "string" && /^[0-9a-f]{64}$/.test(guard.target_items_sha256)
      && typeof guard.target_assignment_sha256 === "string" && /^[0-9a-f]{64}$/.test(guard.target_assignment_sha256)
      && pageId(guard.quiz_id) !== null;
  }

  async function checkNewQuizLifecycleSource(operation, args, url, expiresAt) {
    const guard = args.morrow_new_quiz_lifecycle_guard;
    const kind = operation.key === NEW_QUIZ_CREATE_KEY ? "create" : operation.key === NEW_QUIZ_DELETE_KEY ? "delete" : "";
    if (!kind) {
      if (guard !== undefined) throw new Error("new_quiz_lifecycle_guard_refused: This is not a New Quiz create or delete. No change was sent.");
      return null;
    }
    if (!validNewQuizGuard(guard, kind)) throw new Error(`new_quiz_lifecycle_guard_required: A New Quiz ${kind} needs a reviewed complete course quiz list. No change was sent.`);
    // The guard names which New Quizzes the course held when the person reviewed
    // the change, not the order Canvas happened to list them in. The review sorts
    // that set, so the membership read here is compared in the same order. Comparing
    // Canvas's own listing order against the sorted set made every create and
    // delete fail as stale in any course holding more than one New Quiz.
    const before = newQuizIdOrder(await newQuizMembership(url, expiresAt));
    const reviewed = newQuizIdOrder(guard.before_quiz_ids.map(String));
    if (await bodyDigest(stable(guard.before_quiz_ids.map(String))) !== guard.before_quiz_ids_sha256
      || before.length !== reviewed.length || before.some((id, index) => id !== reviewed[index])) {
      throw new Error("new_quiz_lifecycle_stale: The course New Quiz list changed after review. No change was sent.");
    }
    const listUrl = newQuizListUrl(url);
    if (kind === "create") {
      const payload = newQuizPayloadFromArguments(operation, args);
      if (await bodyDigest(stable(payload)) !== guard.payload_sha256) throw new Error("new_quiz_lifecycle_guard_invalid: The reviewed New Quiz payload changed. No change was sent.");
      return { kind, before, listUrl, payload };
    }
    const quizId = pageId(args.assignment_id);
    if (!quizId || quizId !== pageId(guard.quiz_id) || !before.includes(quizId)) throw new Error("new_quiz_lifecycle_target_changed: The reviewed New Quiz is not in the course list. No change was sent.");
    const quiz = await pageJson(url, expiresAt);
    if (!plainObject(quiz) || pageId(quiz.id) !== quizId || await bodyDigest(stable(quiz)) !== guard.target_quiz_sha256) {
      throw new Error("new_quiz_lifecycle_stale: The New Quiz changed after review. No change was sent.");
    }
    const itemsUrl = new URL(`${url.pathname}/items`, url.origin);
    const items = await completeNewQuizItemRecords(itemsUrl, expiresAt);
    if (await bodyDigest(stable(items)) !== guard.target_items_sha256) {
      throw new Error("new_quiz_lifecycle_stale: The New Quiz item list changed after review. No change was sent.");
    }
    const assignmentUrl = new URL(`/api/v1/courses/${args.course_id}/assignments/${quizId}`, url.origin);
    const assignment = await pageJson(assignmentUrl, expiresAt);
    if (!plainObject(assignment) || pageId(assignment.id) !== quizId
      || (assignment.course_id !== undefined && pageId(assignment.course_id) !== pageId(args.course_id))
      || assignment.has_submitted_submissions !== false || assignment.graded_submissions_exist !== false
      || await bodyDigest(stable(assignment)) !== guard.target_assignment_sha256) {
      throw new Error("new_quiz_lifecycle_stale: The linked Assignment changed or has student work. No change was sent.");
    }
    return { kind, before, listUrl, quizId };
  }

  // The course list proves a mismatch only when it lacks the approved result, the same rule as
  // verifyNewQuizItemLifecycleChange above.
  async function verifyNewQuizLifecycleChange(change, writeData, expiresAt) {
    const base = { schema: "morrow.browser-verification.v1", strategy: "new-quiz-lifecycle" };
    try {
      const after = await newQuizMembership(change.listUrl, expiresAt);
      const additions = after.filter((id) => !change.before.includes(id));
      const removed = change.before.filter((id) => !after.includes(id));
      if (change.kind === "delete") {
        if (after.includes(change.quizId)) return { ...base, status: "mismatch", reason: "new_quiz_delete_readback_mismatch" };
        const expected = change.before.filter((id) => id !== change.quizId);
        return after.length === expected.length && after.every((id, index) => id === expected[index])
          ? { ...base, status: "verified", evidence: "complete_course_new_quiz_list_reread_after_delete" }
          : { ...base, status: "unconfirmed", reason: "new_quiz_list_changed_concurrently" };
      }
      if (additions.length === 0) return { ...base, status: "mismatch", reason: "new_quiz_create_membership_mismatch" };
      const responseId = pageId(writeData?.id ?? writeData?.quiz?.id);
      if (responseId && !after.includes(responseId)) return { ...base, status: "mismatch", reason: "new_quiz_create_id_mismatch" };
      if (responseId && change.before.includes(responseId)) return { ...base, status: "unconfirmed", reason: "new_quiz_create_answer_not_new" };
      const quizId = responseId || (additions.length === 1 ? additions[0] : "");
      if (!quizId) return { ...base, status: "unconfirmed", reason: "new_quiz_duplicate_effect_suspected" };
      const quizUrl = new URL(change.listUrl);
      quizUrl.pathname = `${quizUrl.pathname}/${quizId}`;
      quizUrl.search = "";
      const saved = await pageJson(quizUrl, expiresAt);
      if (!plainObject(saved) || pageId(saved.id) !== quizId || !requestedNewQuizItemShapeMatches(saved, change.payload)) {
        return { ...base, status: "mismatch", reason: "new_quiz_create_readback_mismatch" };
      }
      if (additions.length > 1) return { ...base, status: "unconfirmed", reason: "new_quiz_duplicate_effect_suspected" };
      if (removed.length > 0) return { ...base, status: "unconfirmed", reason: "new_quiz_list_changed_concurrently" };
      return { ...base, status: "verified", evidence: "complete_course_quiz_list_and_created_quiz_reread" };
    } catch {
      return { ...base, status: "unconfirmed", reason: "new_quiz_lifecycle_readback_unavailable" };
    }
  }

  function newQuizAccommodationRequest(operation, args) {
    if (![NEW_QUIZ_COURSE_ACCOMMODATIONS_KEY, NEW_QUIZ_QUIZ_ACCOMMODATIONS_KEY].includes(operation.key)) return null;
    const allowed = operation.key === NEW_QUIZ_COURSE_ACCOMMODATIONS_KEY
      ? ["user_id", "extra_time", "apply_to_in_progress_quiz_sessions", "reduce_choices_enabled"]
      : ["user_id", "extra_time", "extra_attempts", "reduce_choices_enabled"];
    const value = {};
    for (const name of allowed) if (args[name] !== undefined) value[name] = args[name];
    const userId = pageId(value.user_id);
    if (!userId) throw new Error("new_quiz_accommodation_user_invalid");
    value.user_id = userId;
    for (const name of ["extra_time", "extra_attempts"]) {
      if (value[name] === undefined) continue;
      const number = Number(value[name]);
      if (!Number.isSafeInteger(number) || number < 0 || (name === "extra_time" && number > 10_080)) {
        throw new Error("new_quiz_accommodation_value_invalid");
      }
      value[name] = number;
    }
    for (const name of ["apply_to_in_progress_quiz_sessions", "reduce_choices_enabled"]) {
      if (value[name] !== undefined && typeof value[name] !== "boolean") throw new Error("new_quiz_accommodation_value_invalid");
    }
    return value;
  }

  // The quiz service looks a string user_id up as a different user and answers 404, so the id
  // goes on the wire as a JSON number. It is spliced in as digits so a shard id beyond 2^53 stays exact.
  function newQuizAccommodationBody(request) {
    const { user_id: userId, ...rest } = request;
    if (!/^[1-9][0-9]{0,18}$/.test(String(userId))) throw new Error("new_quiz_accommodation_user_invalid");
    const fields = JSON.stringify(rest).slice(1, -1);
    return `[{"user_id":${userId}${fields ? `,${fields}` : ""}}]`;
  }

  function verifyNewQuizAccommodation(data, request) {
    const base = { schema: "morrow.browser-verification.v1", strategy: "new-quiz-accommodation-response" };
    if (!plainObject(data) || !Array.isArray(data.successful) || !Array.isArray(data.failed)) {
      return { ...base, status: "unconfirmed", reason: "new_quiz_accommodation_response_invalid" };
    }
    const successful = data.successful.filter((row) => plainObject(row) && pageId(row.user_id) === request.user_id);
    const failed = data.failed.filter((row) => plainObject(row) && pageId(row.user_id) === request.user_id);
    if (successful.length === 1 && failed.length === 0) {
      return { ...base, status: "verified", evidence: "authoritative_per_user_accommodation_success" };
    }
    // Only a failure row for this student proves the change did not apply. An answer with no row
    // for the student proves nothing either way.
    return failed.length > 0
      ? { ...base, status: "mismatch", reason: "new_quiz_accommodation_provider_failed" }
      : { ...base, status: "unconfirmed", reason: "new_quiz_accommodation_user_result_missing" };
  }

  function verifyNewQuizReport(answer, args) {
    const base = { schema: "morrow.browser-verification.v1", strategy: "new-quiz-report-progress" };
    // Canvas answers a New Quiz report request as `{"progress": {...}}`.
    const data = plainObject(answer) && plainObject(answer.progress) ? answer.progress : answer;
    const id = plainObject(data) ? pageId(data.id) : null;
    const contextId = plainObject(data) ? pageId(data.context_id) : null;
    let progressUrl;
    try { progressUrl = new URL(String(data?.url || ""), location.origin); } catch { progressUrl = null; }
    if (!id || contextId !== pageId(args.assignment_id) || data.context_type !== "Assignment"
      || !["queued", "running", "completed", "failed"].includes(String(data.workflow_state))
      || !progressUrl || progressUrl.origin !== location.origin || progressUrl.pathname !== `/api/v1/progress/${id}`) {
      return { ...base, status: "unconfirmed", reason: "new_quiz_report_progress_invalid" };
    }
    if (data.workflow_state === "failed") return { ...base, status: "mismatch", reason: "new_quiz_report_failed" };
    if (data.workflow_state === "completed") {
      let artifact;
      try { artifact = new URL(String(data.results?.url || ""), location.origin); } catch { artifact = null; }
      if (!artifact || artifact.origin !== location.origin || !/^\/api\//.test(artifact.pathname)) {
        return { ...base, status: "unconfirmed", reason: "new_quiz_report_artifact_invalid" };
      }
      return { ...base, status: "verified", evidence: "completed_progress_and_same_origin_report_artifact" };
    }
    return { ...base, status: "verified", evidence: "authoritative_assignment_bound_progress_receipt" };
  }

  async function checkNewQuizEffectGuard(operation, args, accommodation) {
    const isAccommodation = [NEW_QUIZ_COURSE_ACCOMMODATIONS_KEY, NEW_QUIZ_QUIZ_ACCOMMODATIONS_KEY].includes(operation.key);
    const isReport = operation.key === NEW_QUIZ_REPORT_KEY;
    const guard = args.morrow_new_quiz_effect_guard;
    if (!isAccommodation && !isReport) {
      if (guard !== undefined) throw new Error("new_quiz_effect_guard_refused: This is not a New Quiz accommodation or report request. No change was sent.");
      return null;
    }
    const kind = isReport ? "report" : "accommodation";
    if (!plainObject(guard) || Object.keys(guard).length !== 2 || guard.kind !== kind
      || typeof guard.payload_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(guard.payload_sha256)) {
      throw new Error(`new_quiz_effect_guard_required: This New Quiz ${kind} request needs an exact reviewed payload. No change was sent.`);
    }
    const payload = isReport
      ? { report_type: args.quiz_report_report_type, format: args.quiz_report_format }
      : accommodation;
    if (!plainObject(payload) || await bodyDigest(stable(payload)) !== guard.payload_sha256) {
      throw new Error("new_quiz_effect_guard_invalid: The New Quiz request changed after review. No change was sent.");
    }
    return { kind };
  }

  async function readNewQuizItemMembership(itemUrl, requireItemOnly, expiresAt) {
    const requested = newQuizItemsListUrl(itemUrl);
    const rows = [];
    let next = requested.href;
    let pages = 0;
    while (next && pages < Math.ceil(NEW_QUIZ_ITEM_LIMIT / NEW_QUIZ_ITEM_PAGE_LIMIT)) {
      const response = await fetch(next, { credentials: "include", cache: "no-store", redirect: "error", headers: { Accept: "application/json+canvas-string-ids" }, signal: requestSignal(expiresAt) });
      if (!response.ok) { try { const cancellation = response?.body?.cancel?.(); if (cancellation && typeof cancellation.catch === "function") void cancellation.catch(() => {}); } catch {} throw new Error("new_quiz_item_position_list_read_failed"); }
      const page = JSON.parse(await readBounded(response));
      if (!Array.isArray(page) || page.length > NEW_QUIZ_ITEM_PAGE_LIMIT || rows.length + page.length > NEW_QUIZ_ITEM_LIMIT) {
        throw new Error("new_quiz_item_position_list_incomplete");
      }
      rows.push(...page);
      pages += 1;
      const links = linkHeaderUrls(response.headers.get("Link"), location.origin, requested.pathname, requested);
      next = links.get("next")?.href || null;
    }
    if (next) throw new Error("new_quiz_item_position_list_incomplete");
    const positions = new Set();
    const ids = new Set();
    const positioned = [];
    for (const row of rows) {
      const id = plainObject(row) ? pageId(row.id) : null;
      const position = plainObject(row) && Number.isSafeInteger(row.position) && row.position >= 1 ? row.position : null;
      const entryType = plainObject(row) && typeof row.entry_type === "string" && row.entry_type.length <= 100
        && row.entry_type.trim() === row.entry_type ? row.entry_type : "";
      if (!id || !entryType || (requireItemOnly && entryType !== "Item") || position === null || ids.has(id) || positions.has(position)) {
        throw new Error("new_quiz_item_position_list_invalid");
      }
      ids.add(id);
      positions.add(position);
      positioned.push({ id, position, entry_type: entryType });
    }
    return positioned.sort((left, right) => left.position - right.position);
  }

  async function newQuizItemMembership(itemUrl, expiresAt) {
    return readNewQuizItemMembership(itemUrl, false, expiresAt);
  }

  async function completeNewQuizItemRecords(itemUrl, expiresAt) {
    const requested = newQuizItemsListUrl(itemUrl);
    const rows = [];
    let next = requested.href;
    let pages = 0;
    while (next && pages < Math.ceil(NEW_QUIZ_ITEM_LIMIT / NEW_QUIZ_ITEM_PAGE_LIMIT)) {
      const response = await fetch(next, { credentials: "include", cache: "no-store", redirect: "error", headers: { Accept: "application/json+canvas-string-ids" }, signal: requestSignal(expiresAt) });
      if (!response.ok) { try { const cancellation = response?.body?.cancel?.(); if (cancellation && typeof cancellation.catch === "function") void cancellation.catch(() => {}); } catch {} throw new Error("new_quiz_item_list_read_failed"); }
      const page = JSON.parse(await readBounded(response));
      if (!Array.isArray(page) || page.length > NEW_QUIZ_ITEM_PAGE_LIMIT || rows.length + page.length > NEW_QUIZ_ITEM_LIMIT) {
        throw new Error("new_quiz_item_list_incomplete");
      }
      rows.push(...page);
      pages += 1;
      const links = linkHeaderUrls(response.headers.get("Link"), location.origin, requested.pathname, requested);
      next = links.get("next")?.href || null;
    }
    if (next) throw new Error("new_quiz_item_list_incomplete");
    const ids = new Set();
    for (const row of rows) {
      const id = plainObject(row) ? pageId(row.id) : null;
      if (!id || ids.has(id) || !Number.isSafeInteger(row.position) || row.position < 1) throw new Error("new_quiz_item_list_invalid");
      ids.add(id);
    }
    return rows.sort((left, right) => left.position - right.position);
  }

  // A quiz's order counts every entry: questions, bank draws, and single bank questions all hold a position.
  async function newQuizItemOrder(itemUrl, expiresAt) {
    return (await readNewQuizItemMembership(itemUrl, false, expiresAt)).map((row) => row.id);
  }

  // Canvas moves a question, a bank draw, or a single bank question through the same position update.
  const NEW_QUIZ_MOVABLE_ENTRY_TYPES = ["Item", "Bank", "BankEntry"];

  async function readMovableNewQuizEntry(args, url, expiresAt) {
    let entry;
    try {
      entry = await pageJson(url, expiresAt);
    } catch {
      throw new Error("new_quiz_item_read_failed: Morrow could not read this quiz entry before moving it. No change was sent.");
    }
    const itemId = pageId(args.item_id);
    if (!itemId || !plainObject(entry) || pageId(entry.id) !== itemId || !NEW_QUIZ_MOVABLE_ENTRY_TYPES.includes(entry.entry_type)) {
      throw new Error("new_quiz_item_target_changed: This quiz entry is not the question or bank draw Morrow expected. No change was sent.");
    }
    if (pageId(entry.stimulus_quiz_entry_id) || entry.entry_editable === false || entry.immutable === true || entry.status !== "mutable") {
      throw new Error("new_quiz_item_edit_dependency_unverified: This quiz entry cannot be moved on its own. No change was sent.");
    }
    return entry;
  }

  async function checkNewQuizItemPositionSource(operation, args, url, expiresAt) {
    const guard = args.morrow_new_quiz_item_position_guard;
    const changesPosition = operation.key === NEW_QUIZ_ITEM_OPERATION_KEY && args.item_position !== undefined;
    if (!changesPosition) {
      if (guard !== undefined) throw new Error("new_quiz_item_position_guard_refused: This change does not move a New Quiz item. No change was sent.");
      return null;
    }
    if (!validNewQuizPositionGuard(guard)) throw new Error("new_quiz_item_position_guard_required: A New Quiz item move needs one complete current order and one exact expected order. No change was sent.");
    const before = await newQuizItemOrder(url, expiresAt);
    if (await bodyDigest(stable(before)) !== guard.before_item_ids_sha256) {
      throw new Error("new_quiz_item_position_stale: The saved New Quiz item order changed after this move was planned. No change was sent.");
    }
    const expected = guard.expected_item_ids.map(String);
    if (before.length !== expected.length || new Set(before).size !== new Set(expected).size || before.some((id) => !expected.includes(id))
      || await bodyDigest(stable(expected)) !== guard.expected_item_ids_sha256) {
      throw new Error("new_quiz_item_position_guard_invalid: The expected order is not an exact permutation of the current saved items. No change was sent.");
    }
    const itemId = pageId(args.item_id);
    const requestedPosition = Number(args.item_position);
    if (!itemId || !Number.isSafeInteger(requestedPosition) || requestedPosition < 1 || requestedPosition > expected.length
      || expected[requestedPosition - 1] !== itemId) {
      throw new Error("new_quiz_item_position_guard_invalid: The requested item position does not match the expected saved order. No change was sent.");
    }
    const requestedItemFields = newQuizItemPayloadFromArguments(operation, args) || {};
    delete requestedItemFields.position;
    // A move alone may address any movable entry; a move that also edits needs a standalone question.
    const item = Object.keys(requestedItemFields).length > 0
      ? await readEditableStandaloneNewQuizItem(args, url, null, expiresAt)
      : await readMovableNewQuizEntry(args, url, expiresAt);
    return { expected, url, item, requestedItemFields };
  }

  async function verifyNewQuizItemPositionChange(change, expiresAt) {
    try {
      const saved = await newQuizItemOrder(change.url, expiresAt);
      if (saved.length !== change.expected.length || saved.some((id, index) => id !== change.expected[index])) {
        return { schema: "morrow.browser-verification.v1", status: "mismatch", reason: "new_quiz_item_position_readback_mismatch" };
      }
      if (Object.keys(change.requestedItemFields).length > 0) {
        const savedItem = await pageJson(change.url, expiresAt);
        if (!plainObject(savedItem) || pageId(savedItem.id) !== pageId(change.item.id)
          || !requestedNewQuizItemShapeMatches(savedItem, change.requestedItemFields)) {
          return { schema: "morrow.browser-verification.v1", status: "mismatch", reason: "new_quiz_item_requested_fields_readback_mismatch" };
        }
      }
      return {
        schema: "morrow.browser-verification.v1",
        status: "verified",
        evidence: Object.keys(change.requestedItemFields).length > 0
          ? "complete_new_quiz_item_order_and_requested_fields_reread_after_write"
          : "complete_new_quiz_item_order_reread_after_write",
      };
    } catch {
      return { schema: "morrow.browser-verification.v1", status: "unconfirmed", reason: "new_quiz_item_position_readback_unavailable" };
    }
  }

  // Every in-place change to a New Quiz item's answer structure is checked
  // against the item Canvas holds now, whether a content guard prepared it or
  // not. A change to `scoring_data` takes the same read because that block is
  // the answer key, and it names the very ids this check protects.
  function mergeNewQuizItemPatch(before, patch) {
    const merged = { ...before, ...patch };
    if (plainObject(patch.entry)) {
      merged.entry = { ...(plainObject(before.entry) ? before.entry : {}), ...patch.entry };
      if (plainObject(patch.entry.feedback)) {
        merged.entry.feedback = { ...(plainObject(before.entry?.feedback) ? before.entry.feedback : {}), ...patch.entry.feedback };
      }
    }
    return merged;
  }

  async function readEditableStandaloneNewQuizItem(args, url, current = null, expiresAt) {
    let item = current;
    if (!item) {
      try {
        item = await pageJson(url, expiresAt);
      } catch {
        throw new Error("new_quiz_item_read_failed: Morrow could not read this quiz question before changing it. No change was sent.");
      }
    }
    const itemId = pageId(args.item_id);
    if (!itemId || !plainObject(item) || pageId(item.id) !== itemId || item.entry_type !== "Item") {
      throw new Error("new_quiz_item_target_changed: This quiz question is not the standalone item Morrow expected. No change was sent.");
    }
    if (pageId(item.stimulus_quiz_entry_id) || item.entry_editable === false || item.immutable === true
      || item.status !== "mutable") {
      throw new Error("new_quiz_item_edit_dependency_unverified: This item is not an editable standalone question. No change was sent.");
    }
    return item;
  }

  async function checkNewQuizItemIds(operation, args, url, current = null, expiresAt) {
    if (operation.key !== NEW_QUIZ_ITEM_OPERATION_KEY) return false;
    const patch = newQuizItemPayloadFromArguments(operation, args);
    if (!patch || Object.keys(patch).every((key) => key === "position")) return false;
    // The base guard is a freshness fence, not an authority class. When a caller
    // sends one, the fields it would overwrite must be unchanged since that
    // caller's read. When it is absent, today's behavior stands: no guard is
    // required, so editor and assistant flows keep working.
    const baseGuard = args.morrow_new_quiz_item_base_guard;
    if (baseGuard !== undefined && !validNewQuizItemBaseGuard(baseGuard)) {
      throw new Error("new_quiz_item_base_guard_invalid: The New Quiz question freshness guard is incomplete. No change was sent.");
    }
    const before = await readEditableStandaloneNewQuizItem(args, url, current, expiresAt);
    const itemId = pageId(args.item_id);
    if (!itemId || !plainObject(before.entry)) {
      throw new Error("new_quiz_item_target_changed: This quiz question does not report the answer structure Morrow has to preserve. No change was sent.");
    }
    if (baseGuard !== undefined) {
      const changedEntryFields = plainObject(patch.entry) ? Object.keys(patch.entry) : [];
      if (await bodyDigest(newQuizItemBaseDigestSource(before, changedEntryFields)) !== baseGuard.changed_fields_sha256) {
        throw new Error("new_quiz_item_base_stale: This New Quiz question changed in Canvas after it was read. No change was sent. Read the question again and make a new change.");
      }
    }
    const after = mergeNewQuizItemPatch(before, patch);
    // This is a change to a question Canvas already holds, so its media is
    // judged against that question. Every media problem this change would add
    // is refused, counted per element. Every rule that is not about media stays
    // absolute, so the media problems this question arrived with cannot hide
    // one of them.
    const newMedia = NEW_QUIZ_MEDIA_RULE.newMediaReason(after, before);
    if (newMedia) {
      throw new Error(`new_quiz_item_payload_invalid: ${NEW_QUIZ_ITEM_PAYLOAD_CONTRACT.quizItemPayloadMessage(newMedia)} No change was sent.`);
    }
    const reason = NEW_QUIZ_ITEM_PAYLOAD_CONTRACT.completeQuizItemPayloadReason(NEW_QUIZ_MEDIA_RULE.withoutHeldMedia(after));
    if (reason) {
      throw new Error(`new_quiz_item_payload_invalid: ${NEW_QUIZ_ITEM_PAYLOAD_CONTRACT.quizItemPayloadMessage(reason)} No change was sent.`);
    }
    if (!newQuizIdsPreserved(before, after)) {
      throw new Error("new_quiz_interaction_ids_changed: This change would give the answers in this quiz question new ids, and New Quizzes would keep the old ones as blank answers. No change was sent. Delete this question and add the replacement instead.");
    }
    return true;
  }

  // Canvas publishes the blackout-date create with its fields bare and refuses
  // the request that sends them the way it documents them: it answers 400
  // "blackout_date is missing" until each field is written inside the record it
  // belongs to. The wire name here is the one Canvas accepts.
  // scripts/test/canvas-accepted-wire-name.test.mjs holds the route list.
  const ACCEPTED_RECORD_WRAPPERS = {
    canvas_create_blackout_date_courses: { record: "blackout_date", fields: ["event_title", "start_date", "end_date"] },
    canvas_create_blackout_date_accounts: { record: "blackout_date", fields: ["event_title", "start_date", "end_date"] },
  };

  function acceptedWireName(operation, wireName) {
    const wrapper = ACCEPTED_RECORD_WRAPPERS[operation.toolName];
    return wrapper && wrapper.fields.includes(wireName) ? `${wrapper.record}[${wireName}]` : wireName;
  }

  function bulkAssignmentDatesBody(operation, args) {
    if (operation.toolName !== "canvas_bulk_update_assignment_dates"
      || operation.key !== "PUT /v1/courses/{course_id}/assignments/bulk_update#bulk_update_assignment_dates") return undefined;
    const dates = args.assignment_dates;
    if (!Array.isArray(dates) || dates.length < 1 || dates.length > 100) {
      throw new TypeError("canvas_bulk_assignment_dates_invalid");
    }
    const assignmentIds = new Set();
    for (const assignment of dates) {
      const assignmentId = pageId(assignment?.id);
      if (!assignmentId || assignmentIds.has(assignmentId) || !Array.isArray(assignment.all_dates)
        || assignment.all_dates.length < 1 || assignment.all_dates.length > 200) {
        throw new TypeError("canvas_bulk_assignment_dates_invalid");
      }
      assignmentIds.add(assignmentId);
      const selectors = new Set();
      for (const date of assignment.all_dates) {
        if (!date || typeof date !== "object" || Array.isArray(date)
          || Object.keys(date).some((key) => !["id", "base", "due_at", "unlock_at", "lock_at"].includes(key))) {
          throw new TypeError("canvas_bulk_assignment_dates_invalid");
        }
        const overrideId = pageId(date.id);
        if ((date.base === true) === Boolean(overrideId)) throw new TypeError("canvas_bulk_assignment_dates_invalid");
        const selector = date.base === true ? "base" : `override:${overrideId}`;
        if (selectors.has(selector)) throw new TypeError("canvas_bulk_assignment_dates_invalid");
        selectors.add(selector);
        const fields = ["due_at", "unlock_at", "lock_at"].filter((field) => Object.hasOwn(date, field));
        if (fields.length === 0 || fields.some((field) => date[field] !== null
          && (typeof date[field] !== "string" || date[field] !== date[field].trim() || !Number.isFinite(Date.parse(date[field]))))) {
          throw new TypeError("canvas_bulk_assignment_dates_invalid");
        }
      }
    }
    return dates;
  }

  // The Canvas Classic Quiz question routes are form-encoded, and Canvas reads the
  // answer array as indexed form fields, so one answer becomes
  // question[answers][0][answer_text] and its siblings. The catalog schema in
  // scripts/generate-canvas-api-catalog.mjs bounds the same fields.
  const CLASSIC_QUIZ_ANSWER_OPERATIONS = new Set([
    "POST /v1/courses/{course_id}/quizzes/{quiz_id}/questions#create_single_quiz_question",
    "PUT /v1/courses/{course_id}/quizzes/{quiz_id}/questions/{id}#update_existing_quiz_question",
  ]);
  const CLASSIC_QUIZ_ANSWER_FIELDS = ["id", "answer_text", "answer_weight", "answer_comments", "answer_comment_html", "answer_html", "text_after_answers"];

  function schemaAllowsNull(schema) {
    return Boolean(schema && typeof schema === "object" && (
      schema.type === "null"
      || (Array.isArray(schema.type) && schema.type.includes("null"))
      || (Array.isArray(schema.enum) && schema.enum.includes(null))
      || (Array.isArray(schema.anyOf) && schema.anyOf.some(schemaAllowsNull))
    ));
  }

  function classicQuizAnswerEntries(operation, parameter, value) {
    if (!CLASSIC_QUIZ_ANSWER_OPERATIONS.has(operation.key) || parameter.location !== "form"
      || parameter.wireName !== "question[answers]") return undefined;
    if (!Array.isArray(value) || value.length < 1 || value.length > 100) throw new TypeError("canvas_classic_quiz_answers_invalid");
    const entries = [];
    value.forEach((answer, index) => {
      if (!answer || typeof answer !== "object" || Array.isArray(answer)
        || Object.keys(answer).some((key) => !CLASSIC_QUIZ_ANSWER_FIELDS.includes(key))
        || typeof answer.answer_text !== "string"
        || !Number.isInteger(answer.answer_weight) || answer.answer_weight < 0 || answer.answer_weight > 100
        || (Object.hasOwn(answer, "id") && !pageId(answer.id))) {
        throw new TypeError("canvas_classic_quiz_answers_invalid");
      }
      for (const field of CLASSIC_QUIZ_ANSWER_FIELDS) {
        if (!Object.hasOwn(answer, field)) continue;
        const text = field === "answer_weight" ? String(answer.answer_weight)
          : field === "id" ? pageId(answer.id)
          : answer[field];
        if (typeof text !== "string" || text.length > 16_384) throw new TypeError("canvas_classic_quiz_answers_invalid");
        entries.push([{ ...parameter, wireName: `question[answers][${index}][${field}]`, schema: { type: "string" } }, text]);
      }
    });
    return entries;
  }

  function decodeFile(value) {
    if (!value || typeof value !== "object" || typeof value.name !== "string" || typeof value.base64 !== "string") {
      throw new TypeError("file parameters require name and base64");
    }
    const binary = atob(value.base64);
    if (binary.length > 20 * 1024 * 1024) throw new RangeError("file parameter exceeds 20 MiB");
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    return new File([bytes], value.name, { type: typeof value.type === "string" ? value.type : "application/octet-stream" });
  }

  function requestParts(operation, args) {
    if (operation.toolName === "canvas_create_module_item") {
      const type = args.module_item_type;
      const required = type === "Page" ? ["module_item_page_url"]
        : type === "SubHeader" ? []
        : type === "ExternalUrl" ? ["module_item_external_url"]
        : type === "ExternalTool" ? ["module_item_content_id", "module_item_external_url"]
        : ["module_item_content_id"];
      for (const name of required) {
        if (args[name] === undefined || args[name] === null || args[name] === "") throw new TypeError(`${name} is required`);
      }
    }
    let path = operation.path;
    const query = new URLSearchParams();
    const body = [];
    for (const parameter of operation.parameters) {
      const value = args[parameter.inputName];
      const preserveGuardedEmptyPageBody = operation.toolName === "canvas_update_create_page_courses"
        && Boolean(args.morrow_page_guard || args.morrow_canvas_content_guard) && parameter.inputName === "wiki_page_body";
      const preserveNewQuizValue = usesJsonBody(operation) && operation.path.startsWith("/quiz/v1/")
        && parameter.location === "form";
      const preserveNullableFormValue = value === null && parameter.location === "form"
        && schemaAllowsNull(parameter.schema);
      const guardedPageBody = operation.toolName === "canvas_update_create_page_courses"
        && parameter.inputName === "wiki_page_body";
      const preserveExplicitEmptyForm = parameter.location === "form"
        && (!guardedPageBody || preserveGuardedEmptyPageBody);
      if (value === undefined || (value === null && !preserveNewQuizValue && !preserveNullableFormValue)
        || (value === "" && !preserveExplicitEmptyForm && !preserveNewQuizValue)) {
        if (parameter.required) throw new TypeError(`${parameter.inputName} is required`);
        continue;
      }
      if (parameter.location === "path") {
        // Canvas writes an optional trailing path as its own splat segment. It is
        // sent as real path segments, each one encoded, so a folder path reaches
        // Canvas as a path and never as one escaped value.
        if (parameter.wireName.startsWith("*")) {
          const segments = String(value).split("/").filter((segment) => segment !== "");
          if (segments.some((segment) => segment === "." || segment === "..")) throw new TypeError("canvas_operation_path_refused");
          path = path.replace(`/${parameter.wireName}`, segments.length ? `/${segments.map(encodeURIComponent).join("/")}` : "");
        } else {
          path = path.replace(`{${parameter.wireName}}`, encodeURIComponent(String(value)));
        }
      } else if (parameter.location === "query") {
        appendValue(query, parameter.wireName, value);
      } else {
        const answers = classicQuizAnswerEntries(operation, parameter, value);
        if (answers) body.push(...answers);
        else body.push([parameter, preserveNullableFormValue && !preserveNewQuizValue ? "" : value]);
      }
    }
    // A splat the caller named nothing for is not part of the address.
    path = path.replace(/\/\*[A-Za-z0-9_]+$/, "");
    if (/\{[^}]+\}/.test(path) || path.includes("*") || path.includes("://") || path.split("/").includes("..")) {
      throw new TypeError("canvas_operation_path_refused");
    }
    const url = new URL(`/api${path}`, location.origin);
    for (const [name, value] of query) url.searchParams.append(name, value);
    return { url, body };
  }

  function courseScope(operation, url, args) {
    const target = operation?.morrowCourseTarget;
    if (target?.kind === "self_path" && target.argument === "course_id") return courseId(args?.course_id);
    if (!target || target.kind !== "course_path" || !["course_id", "id"].includes(target.argument)) return null;
    const match = url.pathname.match(/\/courses\/([1-9][0-9]*)(?:\/|$)/);
    if (!match) throw new Error("canvas_course_target_invalid");
    return match[1];
  }

  // The one course-ownership rule from generated/canvas-semantic-target.js, applied here to the
  // exact request this page is about to send. It is written out rather than imported because Chrome
  // injects this file as a classic script with no module scope. Both limits match
  // CANVAS_SEMANTIC_RESOLUTION_MAX_AGE_MS and its clock tolerance in that module.
  const SEMANTIC_RESOLUTION_MAX_AGE_MS = 60_000;
  const SEMANTIC_RESOLUTION_CLOCK_TOLERANCE_MS = 1_000;

  function checkSemanticTargetScope(operation, url, args, exactCourseId) {
    const target = operation?.morrowCourseTarget?.kind === "semantic_course_object"
      ? operation.morrowCourseTarget.target
      : null;
    if (!target) return false;
    const named = (name) => {
      const value = args?.[name];
      return value !== undefined && value !== null && value !== "" && !(Array.isArray(value) && value.length === 0);
    };
    const accepted = new Set((operation.parameters || []).map((parameter) => parameter.inputName));
    // The inputs Morrow will not send at all, and the ones it sends only with one value: a second
    // place for the object, a repeat or series that reaches events this request cannot read back,
    // and the instruction that keeps a file Canvas would otherwise replace.
    const inputRefused = () => (target.refusedParameters || []).some((name) => named(name))
      || (target.seriesParameters || []).some((name) => named(name))
      || Object.entries(target.requiredInputs || {})
        .some(([name, value]) => accepted.has(name) && String(args?.[name] ?? "") !== value);
    // The same context rule as generated/canvas-semantic-target.js, written out because Chrome
    // injects this file as a classic script with no module scope. Canvas names a calendar with a
    // context code, and one object can carry a list of them: Morrow sends a change only to the
    // selected course's own calendar, and never to an object that serves several courses at once.
    const contextValue = target.courseCodeParameter && named(target.courseCodeParameter)
      ? args[target.courseCodeParameter]
      : undefined;
    if (Array.isArray(contextValue) && contextValue.length > 1) throw new Error("multi_context_object_not_supported");
    if (contextValue !== undefined
      && (Array.isArray(contextValue) ? contextValue[0] : contextValue) !== `course_${exactCourseId}`) {
      throw new Error("canvas_semantic_target_course_mismatch");
    }
    // A route that creates the object names no object to read first: the context code is the whole
    // binding, and the change is read back afterwards through the new object's own route.
    if (target.createsObject) {
      if (contextValue === undefined) throw new Error("canvas_semantic_target_course_mismatch");
      if (inputRefused()) throw new Error("canvas_semantic_target_input_refused");
      return true;
    }
    const proof = operation.morrowSemanticResolution;
    if (!proof || typeof proof !== "object" || Array.isArray(proof)) throw new Error("canvas_semantic_target_course_mismatch");
    const objectId = pageId(proof.objectId);
    const wireName = (operation.parameters || [])
      .find((parameter) => parameter.inputName === target.objectParameter && parameter.location === "path")?.wireName;
    // The route names the proved object and then whatever this change is about inside it, so the
    // part of the address up to and including that object has to be the object that was read.
    const placeholder = wireName ? `{${wireName}}` : "";
    const objectEnd = placeholder ? operation.path.indexOf(placeholder) + placeholder.length : -1;
    const provedPath = objectEnd > 0
      ? `/api${operation.path.slice(0, objectEnd).replace(placeholder, encodeURIComponent(objectId))}`
      : "";
    if (!objectId || !provedPath || proof.resolverTool !== target.resolverRead
      || courseId(proof.courseId) !== exactCourseId
      || typeof proof.snapshotDigest !== "string" || !/^[0-9a-f]{64}$/.test(proof.snapshotDigest)
      || (url.pathname !== provedPath && !url.pathname.startsWith(`${provedPath}/`))) {
      throw new Error("canvas_semantic_target_course_mismatch");
    }
    // Where the change lands is part of the change: the reading has to name that exact destination,
    // and name none when the change names none. Both are read from this request's own arguments.
    const destination = target.destinationParameter && named(target.destinationParameter)
      ? pageId(args[target.destinationParameter])
      : "";
    if ((destination || "") !== (pageId(proof.destinationId) || "")) throw new Error("canvas_semantic_target_course_mismatch");
    if (inputRefused()) throw new Error("canvas_semantic_target_input_refused");
    const resolvedAt = Date.parse(String(proof.resolvedAt));
    const now = Date.now();
    if (!Number.isFinite(resolvedAt) || resolvedAt > now + SEMANTIC_RESOLUTION_CLOCK_TOLERANCE_MS
      || now - resolvedAt > SEMANTIC_RESOLUTION_MAX_AGE_MS) {
      throw new Error("canvas_semantic_target_resolution_stale");
    }
    return true;
  }

  function checkCourseScope(operation, url, args, expectedCourseId) {
    const exactId = courseId(expectedCourseId);
    if (!exactId) throw new Error("canvas_course_binding_missing");
    // A site request goes to this signed-in Canvas site as this person, and Canvas applies that
    // person's own roles to it. The selected course does not narrow it, so there is no course to
    // compare; the address was already refused above if it left this site.
    if (operation?.morrowAuthority === "site") return exactId;
    const targetId = courseScope(operation, url, args);
    if (targetId && targetId !== exactId) throw new Error("canvas_course_target_mismatch");
    if (checkSemanticTargetScope(operation, url, args, exactId)) return exactId;
    const internal = operation?.morrowInternalCourseRead;
    if (!targetId && operation?.readOnly === true && internal?.schema === "morrow.canvas-internal-course-read.v1"
      && Object.keys(internal).length === 2 && courseId(internal.courseId) === exactId) return exactId;
    if (!targetId) throw new Error("canvas_course_scope_required");
    return exactId;
  }

  const RUBRIC_WRITE_KEYS = new Set([
    "POST /v1/courses/{course_id}/rubrics#create_single_rubric",
    "PUT /v1/courses/{course_id}/rubrics/{id}#update_single_rubric",
  ]);

  async function checkRubricCourseScope(operation, args, exactCourseId, expiresAt) {
    if (!RUBRIC_WRITE_KEYS.has(operation.key)) return false;
    const assignments = new Set();
    const read = async (url) => {
      try { return await pageJson(url, expiresAt); }
      catch { throw new Error("canvas_rubric_scope_unconfirmed"); }
    };
    const checkAssociation = async (type, value) => {
      const id = pageId(value);
      if (!id) throw new Error("canvas_rubric_association_unresolved");
      if (type === "Course") {
        if (id !== exactCourseId) throw new Error("canvas_rubric_course_mismatch");
      } else if (type === "Assignment") {
        if (assignments.has(id)) return;
        const assignment = await read(new URL(`/api/v1/courses/${exactCourseId}/assignments/${id}`, location.origin));
        if (!assignment || typeof assignment !== "object" || Array.isArray(assignment)
          || pageId(assignment.id) !== id || courseId(assignment.course_id) !== exactCourseId) {
          throw new Error("canvas_rubric_course_mismatch");
        }
        assignments.add(id);
      } else {
        throw new Error("canvas_rubric_association_unresolved");
      }
    };
    const associationId = args.rubric_association_association_id;
    const associationType = args.rubric_association_association_type;
    if (associationId !== undefined || associationType !== undefined) await checkAssociation(associationType, associationId);
    const rubricId = args.id === undefined ? null : pageId(args.id);
    if (args.id !== undefined && !rubricId) throw new Error("canvas_rubric_association_unresolved");
    const joinId = args.rubric_association_id === undefined ? null : pageId(args.rubric_association_id);
    if (args.rubric_association_id !== undefined && (!joinId || !rubricId)) throw new Error("canvas_rubric_association_unresolved");
    if (rubricId) {
      const url = new URL(`/api/v1/courses/${exactCourseId}/rubrics/${rubricId}`, location.origin);
      url.searchParams.append("include[]", "associations");
      const rubric = await read(url);
      if (!rubric || typeof rubric !== "object" || Array.isArray(rubric)
        || pageId(rubric.id) !== rubricId || rubric.context_type !== "Course" || courseId(rubric.context_id) !== exactCourseId) {
        throw new Error("canvas_rubric_course_mismatch");
      }
      if (!Array.isArray(rubric.associations)) throw new Error("canvas_rubric_scope_unconfirmed");
      const joins = new Set();
      // Canvas can edit the rubric in place and resolve an explicit target outside the route's course.
      for (const association of rubric.associations) {
        const id = pageId(association?.id);
        if (!association || typeof association !== "object" || Array.isArray(association)
          || !id || joins.has(id) || pageId(association.rubric_id) !== rubricId) {
          throw new Error("canvas_rubric_association_unresolved");
        }
        joins.add(id);
        await checkAssociation(association.association_type, association.association_id);
      }
      if (joinId && !joins.has(joinId)) throw new Error("canvas_rubric_association_unresolved");
    }
    return true;
  }

  function sameInstant(left, right) {
    if (left === right) return true;
    const leftTime = Date.parse(String(left));
    const rightTime = Date.parse(String(right));
    return Number.isFinite(leftTime) && Number.isFinite(rightTime) && leftTime === rightTime;
  }

  function stable(value) {
    if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
    if (value && typeof value === "object") return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}`;
    return JSON.stringify(value === undefined ? null : value);
  }

  function isoInstant(value) {
    if (typeof value !== "string" || value !== value.trim()) return null;
    const match = value.match(/^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.\d{1,3})?)?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/);
    if (!match) return null;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const days = [31, year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    return year >= 1 && month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1] && Number.isFinite(Date.parse(value))
      ? value
      : null;
  }

  function assignmentDueDateChange(operation, args) {
    if (operation.toolName !== "canvas_edit_assignment"
      || operation.key !== "PUT /v1/courses/{course_id}/assignments/{id}#edit_assignment") return null;
    if (!Object.hasOwn(args, "assignment_due_at") || !Object.keys(args).every((key) => ["course_id", "id", "assignment_due_at"].includes(key))) return null;
    const id = pageId(args.id);
    const dueAt = isoInstant(args.assignment_due_at);
    if (!id || !dueAt) throw new Error("assignment_due_date_invalid");
    return { id, dueAt };
  }

  function assignmentDueDateState(value, expectedCourseId, expectedId) {
    if (!value || typeof value !== "object" || Array.isArray(value)
      || pageId(value.id) !== expectedId || courseId(value.course_id) !== expectedCourseId) {
      throw new Error("assignment_due_date_target_changed");
    }
    const protectedFields = { ...value };
    delete protectedFields.due_at;
    delete protectedFields.updated_at;
    return stable(protectedFields);
  }

  async function checkAssignmentDueDateSource(operation, args, url, expectedCourseId, expiresAt) {
    const change = assignmentDueDateChange(operation, args);
    if (!change) return null;
    const before = await pageJson(url, expiresAt);
    return { ...change, protectedState: assignmentDueDateState(before, expectedCourseId, change.id) };
  }

  async function verifyAssignmentDueDateChange(change, url, expectedCourseId, expiresAt) {
    const base = { schema: "morrow.browser-verification.v1", status: "unconfirmed", strategy: "assignment-due-date" };
    try {
      const after = await pageJson(url, expiresAt);
      if (assignmentDueDateState(after, expectedCourseId, change.id) !== change.protectedState) {
        return { ...base, status: "mismatch", reason: "assignment_fields_changed" };
      }
      if (!sameInstant(after.due_at, change.dueAt)) return { ...base, status: "mismatch", reason: "assignment_due_date_did_not_match" };
      return { ...base, status: "verified", evidence: "fresh_assignment_readback_preserves_other_fields" };
    } catch {
      return { ...base, reason: "assignment_readback_incomplete" };
    }
  }

  async function canvasProfile(includeCourseName = false, expiresAt) {
    const currentCourseId = currentCanvasCourseId();
    const response = await fetch(new URL("/api/v1/users/self/profile", location.origin), {
      credentials: "include",
      headers: { Accept: "application/json+canvas-string-ids" },
      cache: "no-store",
      redirect: "error",
      signal: requestSignal(expiresAt),
    });
    if (!response.ok) { cancelResponseBody(response); throw new Error(`canvas_profile_http_${response.status}`); }
    const profile = JSON.parse(await readBounded(response));
    const id = String(profile?.id || "").trim();
    if (!/^[1-9][0-9]*$/.test(id)) throw new Error("canvas_profile_id_invalid");
    let courseName;
    if (includeCourseName) {
      courseName = String((await courseJson(currentCourseId, expiresAt)).name || "").trim().slice(0, 300);
    }
    return { id, name: String(profile?.name || profile?.short_name || "Canvas user").slice(0, 200), origin: location.origin, courseId: currentCourseId, ...(courseName ? { courseName } : {}) };
  }

  /**
   * The A-5 read control. Morrow's student view module is the only sender and
   * names only the course's verified test student. A write, another route, a
   * non-decimal id, or any other id is refused before the request is built.
   */
  function applyCanvasAsUserIdReadControl(operation, url, args, allowedTestStudentId) {
    if (args?.morrow_as_user_id === undefined) return url;
    const supplied = String(args.morrow_as_user_id);
    if (!operation?.readOnly
      || operation.toolName !== "canvas_show_page_courses"
      || !/^[1-9][0-9]{0,18}$/.test(supplied)
      || !allowedTestStudentId
      || supplied !== String(allowedTestStudentId)) {
      throw new Error("canvas_as_user_id_refused");
    }
    const next = new URL(url.href);
    next.searchParams.set("as_user_id", supplied);
    return next;
  }

  async function executeCanvas(operation, args, expectedPrincipalId, expiresAt, expectedCourseId, listResumeState, allowedTestStudentId) {
    let { url, body } = requestParts(operation, args);
    url = applyCanvasAsUserIdReadControl(operation, url, args, allowedTestStudentId);
    const exactCourseId = checkCourseScope(operation, url, args, expectedCourseId);
    const profile = await canvasProfile(false, expiresAt);
    if (profile.id !== expectedPrincipalId) throw new Error("canvas_principal_changed");
    await courseJson(exactCourseId, expiresAt);
    if (await checkRubricCourseScope(operation, args, exactCourseId, expiresAt)) {
      const currentProfile = await canvasProfile(false, expiresAt);
      if (currentProfile.id !== expectedPrincipalId) throw new Error("canvas_principal_changed");
      await courseJson(exactCourseId, expiresAt);
    }
    const assignmentDueDate = await checkAssignmentDueDateSource(operation, args, url, exactCourseId, expiresAt);
    let canvasContentChange = null;
    let newQuizLifecycle = null;
    let newQuizItemLifecycle = null;
    let newQuizItemPosition = null;
    const newQuizAccommodation = newQuizAccommodationRequest(operation, args);
    const newQuizReport = operation.key === NEW_QUIZ_REPORT_KEY;
    const newQuizEffect = await checkNewQuizEffectGuard(operation, args, newQuizAccommodation);
    if (assignmentDueDate) {
      const currentProfile = await canvasProfile(false, expiresAt);
      if (currentProfile.id !== expectedPrincipalId) throw new Error("canvas_principal_changed");
      await courseJson(exactCourseId, expiresAt);
    }
    if (args.morrow_page_guard) {
      args = { ...args, wiki_page_body: await checkPageSource(operation, args, url, exactCourseId, expiresAt) };
      ({ url, body } = requestParts(operation, args));
      checkCourseScope(operation, url, args, exactCourseId);
      const currentProfile = await canvasProfile(false, expiresAt);
      if (currentProfile.id !== expectedPrincipalId) throw new Error("canvas_principal_changed");
      await courseJson(exactCourseId, expiresAt);
    }
    if (args.morrow_canvas_content_guard) {
      canvasContentChange = await checkCanvasContentSource(operation, args, url, exactCourseId, expiresAt);
      args = { ...args, ...canvasContentChange.writeArguments };
      ({ url, body } = requestParts(operation, args));
      checkCourseScope(operation, url, args, exactCourseId);
      const currentProfile = await canvasProfile(false, expiresAt);
      if (currentProfile.id !== expectedPrincipalId) throw new Error("canvas_principal_changed");
      await courseJson(exactCourseId, expiresAt);
    }
    newQuizLifecycle = await checkNewQuizLifecycleSource(operation, args, url, expiresAt);
    if (newQuizLifecycle) {
      const currentProfile = await canvasProfile(false, expiresAt);
      if (currentProfile.id !== expectedPrincipalId) throw new Error("canvas_principal_changed");
      await courseJson(exactCourseId, expiresAt);
    }
    newQuizItemLifecycle = await checkNewQuizItemLifecycleSource(operation, args, url, expiresAt);
    if (newQuizItemLifecycle) {
      const currentProfile = await canvasProfile(false, expiresAt);
      if (currentProfile.id !== expectedPrincipalId) throw new Error("canvas_principal_changed");
      await courseJson(exactCourseId, expiresAt);
    }
    newQuizItemPosition = await checkNewQuizItemPositionSource(operation, args, url, expiresAt);
    if (newQuizItemPosition) {
      const currentProfile = await canvasProfile(false, expiresAt);
      if (currentProfile.id !== expectedPrincipalId) throw new Error("canvas_principal_changed");
      await courseJson(exactCourseId, expiresAt);
    }
    if (await checkNewQuizItemIds(operation, args, url, newQuizItemPosition?.item || null, expiresAt)) {
      const currentProfile = await canvasProfile(false, expiresAt);
      if (currentProfile.id !== expectedPrincipalId) throw new Error("canvas_principal_changed");
      await courseJson(exactCourseId, expiresAt);
    }
    const newQuizSettings = await checkNewQuizSettingsSource(operation, args, url, expiresAt);
    if (newQuizSettings) {
      const currentProfile = await canvasProfile(false, expiresAt);
      if (currentProfile.id !== expectedPrincipalId) throw new Error("canvas_principal_changed");
      await courseJson(exactCourseId, expiresAt);
    }
    const isRead = operation.method === "GET";
    // A guarded repair is lossless by construction, so only a remaining whole-body update is
    // compared with its live pre-image. A create has no pre-image and is not listed.
    if (!isRead && !args.morrow_page_guard && !args.morrow_canvas_content_guard) await checkWholeBodyIntegrity(operation, args, url, expiresAt);
    const headers = new Headers({ Accept: "application/json+canvas-string-ids" });
    // Canvas answers a few documented reads with a redirect to the object
    // itself, inside its own site. Those are followed one hop and the answer is
    // refused if it left this origin; every other route still refuses a redirect
    // outright, so no request is ever silently read somewhere else.
    const followsRedirect = redirectRead(operation);
    const options = { method: operation.method, credentials: "include", headers, cache: "no-store", redirect: followsRedirect ? "follow" : "error" };
    if (!isRead) {
      const csrfCookie = document.cookie.split(";").map((entry) => entry.trim()).find((entry) => entry.startsWith("_csrf_token="));
      const csrf = csrfCookie ? decodeURIComponent(csrfCookie.slice("_csrf_token=".length)) : "";
      if (!csrf) throw new Error("canvas_csrf_context_missing");
      headers.set("X-CSRF-Token", csrf);
      headers.set("X-Requested-With", "XMLHttpRequest");
      const bulkDates = bulkAssignmentDatesBody(operation, args);
      const containsFile = body.some(([parameter]) => String(parameter.schema?.format || "") === "binary");
      if (newQuizAccommodation) {
        headers.set("Content-Type", "application/json;charset=UTF-8");
        options.body = newQuizAccommodationBody(newQuizAccommodation);
      } else if (bulkDates !== undefined) {
        headers.set("Content-Type", "application/json;charset=UTF-8");
        options.body = JSON.stringify(bulkDates);
      } else if (containsFile) {
        const form = new FormData();
        const fields = [];
        for (const [parameter, value] of body) {
          if (String(parameter.schema?.format || "") === "binary") form.append(parameter.wireName, decodeFile(value));
          else fields.push([parameter, value]);
        }
        appendBody(form, fields);
        options.body = form;
      } else if (body.length > 0 && usesJsonBody(operation)) {
        const json = {};
        for (const [parameter, value] of body) assignJsonValue(json, parameter.wireName, value);
        // The complete merged block replaces the leaves the caller supplied, so
        // a partial quiz_settings PATCH is never sent.
        if (newQuizSettings) json.quiz = { ...json.quiz, quiz_settings: newQuizSettings.merged };
        headers.set("Content-Type", "application/json;charset=UTF-8");
        options.body = JSON.stringify(json);
      } else if (body.length > 0) {
        const encoded = new URLSearchParams();
        appendBody(encoded, body.map(([parameter, value]) => {
          // Rubric.update_with_association accepts this checkbox only as "1".
          const wireValue = RUBRIC_WRITE_KEYS.has(operation.key) && parameter.inputName === "rubric_free_form_criterion_comments" && typeof value === "boolean"
            ? value ? "1" : "0"
            : value;
          return [{ ...parameter, wireName: acceptedWireName(operation, parameter.wireName) }, wireValue];
        }));
        headers.set("Content-Type", "application/x-www-form-urlencoded;charset=UTF-8");
        options.body = encoded.toString();
      }
    }
    const listResume = listResumeRequest(args, isRead);
    const resumed = listResume && listResume.next_page !== undefined ? decodeResumeToken(listResume.next_page, url, listResumeState) : null;
    const pagesBefore = resumed ? resumed.pagesRead : 0;
    const maxPages = Math.max(1, Math.min(Number(args.morrow_max_pages || 25), MAX_PAGES, MAX_RESUMED_PAGES - pagesBefore));
    if (!isRead && (!Number.isFinite(expiresAt) || Date.now() >= expiresAt)) throw new Error("canvas_request_expired_before_send");
    const pages = [];
    let next = resumed ? resumed.href : url.href;
    let moreAvailable = false;
    let links = new Map();
    let lastResponse = null;
    for (let page = 0; next && page < maxPages; page += 1) {
      let response;
      let payload;
      try {
        for (let attempt = 0; attempt < (isRead ? 3 : 1); attempt += 1) {
          try {
            response = await fetch(next, { ...options, signal: requestSignal(expiresAt) });
          } catch (error) {
            if (!isRead || attempt === 2 || !(error instanceof TypeError)) throw error;
            await waitForRetry(readRetryDelay(null, attempt), expiresAt);
            continue;
          }
          if (!isRead || !RETRYABLE_READ_STATUSES.has(response.status) || attempt === 2) break;
          cancelResponseBody(response);
          await waitForRetry(readRetryDelay(response, attempt), expiresAt);
        }
        if (followsRedirect && response.redirected && !sameRequestOrigin(response.url)) {
          cancelResponseBody(response);
          throw new Error("canvas_redirect_origin_refused");
        }
        payload = parsePayload(await readBounded(response), response.headers.get("Content-Type"));
      } catch (error) {
        // A read that fails here is the one place a mid-use session expiry surfaces: the page
        // already proved the account, so the profile request did not catch it, and Canvas answered
        // the read with a sign-in redirect. A write keeps its conservative "response unknown"
        // ending below, because a refused redirect cannot prove the change did not land.
        if (isRead) return { ok: false, sent: true, outcomeUnknown: false, error: await canvasFailureCode(error, "canvas_read_failed", expiresAt) };
        if (!isRead && newQuizEffect) {
          return {
            ok: false, sent: true, outcomeUnknown: true, error: "canvas_write_response_unknown",
            verification: { schema: "morrow.browser-verification.v1", status: "unconfirmed", strategy: newQuizReport ? "new-quiz-report-progress" : "new-quiz-accommodation-response", reason: newQuizReport ? "progress_id_response_lost" : "provider_has_no_accommodation_read_route" },
          };
        }
        if (!isRead && newQuizLifecycle) {
          const verification = await verifyNewQuizLifecycleChange(newQuizLifecycle, null, expiresAt);
          if (verification.status === "verified") {
            return { ok: true, sent: true, outcomeUnknown: false, recovered: true, status: 0, data: null, verification };
          }
          return { ok: false, sent: true, outcomeUnknown: true, error: "canvas_write_response_unknown", verification };
        }
        if (!isRead && newQuizItemLifecycle) {
          const verification = await verifyNewQuizItemLifecycleChange(newQuizItemLifecycle, null, expiresAt);
          if (verification.status === "verified") {
            return { ok: true, sent: true, outcomeUnknown: false, recovered: true, status: 0, data: null, verification };
          }
          return { ok: false, sent: true, outcomeUnknown: true, error: "canvas_write_response_unknown", verification };
        }
        if (!isRead && newQuizItemPosition) {
          const verification = await verifyNewQuizItemPositionChange(newQuizItemPosition, expiresAt);
          if (verification.status === "verified") {
            return { ok: true, sent: true, outcomeUnknown: false, recovered: true, status: 0, data: null, verification };
          }
          return { ok: false, sent: true, outcomeUnknown: true, error: "canvas_write_response_unknown", verification };
        }
        if (!isRead && newQuizSettings) {
          const verification = await verifyNewQuizSettingsChange(
            args, url, newQuizSettings.merged, newQuizSettings.before, newQuizSettings.requestedQuizFields, expiresAt,
          );
          if (verification.status === "verified") {
            return {
              ok: true,
              sent: true,
              outcomeUnknown: false,
              recovered: true,
              status: 0,
              data: null,
              newQuizSettingsPreserved: newQuizSettings.preserved,
              verification,
            };
          }
          return {
            ok: false,
            sent: true,
            outcomeUnknown: true,
            error: "canvas_write_response_unknown",
            newQuizSettingsPreserved: newQuizSettings.preserved,
            verification,
          };
        }
        return { ok: false, sent: true, outcomeUnknown: !isRead, error: isRead ? "canvas_read_failed" : "canvas_write_response_unknown" };
      }
      lastResponse = response;
      if (!response.ok && isRead) {
        // A read has no effect to be uncertain about. Its stable code is the only person-facing
        // value; the redacted Canvas answer stays in `detail`.
        const detail = readFailureDetail(payload);
        return {
          ok: false, sent: true, status: response.status,
          error: await canvasFailureCode(new Error(`canvas_read_http_${response.status}`), "canvas_read_failed", expiresAt),
          ...(detail ? { detail } : {}),
        };
      }
      if (!response.ok) {
        // The one Canvas write-outcome rule, copied from
        // src/canvas-write-outcome.js because Chrome injects this file as a
        // classic script with no module scope. A read has no effect to be
        // uncertain about, so its shape does not change.
        const outcomeUnknown = !(
          Number.isInteger(response.status) && response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429
        );
        if (outcomeUnknown && newQuizEffect) {
          return {
            ok: false, sent: true, status: response.status, outcomeUnknown: true, error: payload, requestUrl: url.pathname,
            verification: { schema: "morrow.browser-verification.v1", status: "unconfirmed", strategy: newQuizReport ? "new-quiz-report-progress" : "new-quiz-accommodation-response", reason: newQuizReport ? "progress_id_response_lost" : "provider_has_no_accommodation_read_route" },
          };
        }
        if (outcomeUnknown && newQuizLifecycle) {
          const verification = await verifyNewQuizLifecycleChange(newQuizLifecycle, payload, expiresAt);
          if (verification.status === "verified") {
            return { ok: true, sent: true, outcomeUnknown: false, recovered: true, status: response.status, data: payload, verification };
          }
          return { ok: false, sent: true, status: response.status, outcomeUnknown: true, error: payload, requestUrl: url.pathname, verification };
        }
        if (outcomeUnknown && newQuizItemLifecycle) {
          const verification = await verifyNewQuizItemLifecycleChange(newQuizItemLifecycle, payload, expiresAt);
          if (verification.status === "verified") {
            return { ok: true, sent: true, outcomeUnknown: false, recovered: true, status: response.status, data: payload, verification };
          }
          return { ok: false, sent: true, status: response.status, outcomeUnknown: true, error: payload, requestUrl: url.pathname, verification };
        }
        if (outcomeUnknown && newQuizItemPosition) {
          const verification = await verifyNewQuizItemPositionChange(newQuizItemPosition, expiresAt);
          if (verification.status === "verified") {
            return { ok: true, sent: true, outcomeUnknown: false, recovered: true, status: response.status, data: payload, verification };
          }
          return { ok: false, sent: true, status: response.status, outcomeUnknown: true, error: payload, requestUrl: url.pathname, verification };
        }
        if (outcomeUnknown && newQuizSettings) {
          const verification = await verifyNewQuizSettingsChange(
            args, url, newQuizSettings.merged, newQuizSettings.before, newQuizSettings.requestedQuizFields, expiresAt,
          );
          if (verification.status === "verified") {
            return {
              ok: true,
              sent: true,
              outcomeUnknown: false,
              recovered: true,
              status: response.status,
              data: payload,
              newQuizSettingsPreserved: newQuizSettings.preserved,
              verification,
            };
          }
          return {
            ok: false,
            sent: true,
            status: response.status,
            outcomeUnknown: true,
            error: payload,
            requestUrl: url.pathname,
            newQuizSettingsPreserved: newQuizSettings.preserved,
            verification,
          };
        }
        return { ok: false, sent: true, status: response.status, ...(isRead ? {} : { outcomeUnknown }), error: payload, requestUrl: url.pathname };
      }
      pages.push(payload);
      // A next link is judged only when Morrow may act on it: another page in
      // this call, or a resume envelope that carries it forward. A caller that
      // asked for exactly one page is answered with the page Canvas returned,
      // and told the listing continues, without Morrow ruling on an address it
      // will never request.
      const mayFollow = page + 1 < maxPages || Boolean(listResume);
      const report = {};
      links = isRead && mayFollow ? linkHeaderUrls(response.headers.get("Link"), location.origin, url.pathname, url, report) : new Map();
      next = isRead && mayFollow ? links.get("next")?.href || null : null;
      if (isRead && !mayFollow) moreAvailable = hasNextRelation(response.headers.get("Link"));
      if (report.incomplete) moreAvailable = true;
    }
    const pagesRead = pagesBefore + pages.length;
    const data = pages.length === 1 ? pages[0] : pages.flatMap((page) => Array.isArray(page) ? page : [page]);
    const pageRead = isRead && /^\/api\/v1\/courses\/[1-9][0-9]*\/pages\/[^/]+$/.test(url.pathname) && typeof data?.body === "string";
    return {
      ok: true,
      sent: true,
      status: lastResponse?.status || 0,
      data,
      ...(pageRead ? { pageBodySha256: await bodyDigest(data.body) } : {}),
      // Every settings change reports the keys it carried over from the quiz's
      // current settings, so the person reads what was kept rather than trusting it.
      ...(newQuizSettings ? {
        newQuizSettingsPreserved: newQuizSettings.preserved,
        verification: await verifyNewQuizSettingsChange(
          args, url, newQuizSettings.merged, newQuizSettings.before, newQuizSettings.requestedQuizFields, expiresAt,
        ),
      } : {}),
      ...(args.morrow_page_guard ? { verification: await verifyPageChange(args, url, expiresAt) } : {}),
      ...(canvasContentChange ? { verification: await verifyCanvasContentChange(args, url, exactCourseId, expiresAt) } : {}),
      ...(assignmentDueDate ? { verification: await verifyAssignmentDueDateChange(assignmentDueDate, url, exactCourseId, expiresAt) } : {}),
      ...(newQuizAccommodation ? { verification: verifyNewQuizAccommodation(data, newQuizAccommodation) } : {}),
      ...(newQuizReport ? { verification: verifyNewQuizReport(data, args) } : {}),
      ...(newQuizLifecycle ? { verification: await verifyNewQuizLifecycleChange(newQuizLifecycle, data, expiresAt) } : {}),
      ...(newQuizItemLifecycle ? { verification: await verifyNewQuizItemLifecycleChange(newQuizItemLifecycle, data, expiresAt) } : {}),
      ...(newQuizItemPosition ? { verification: await verifyNewQuizItemPositionChange(newQuizItemPosition, expiresAt) } : {}),
      pageCount: pages.length,
      truncated: Boolean(next) || moreAvailable,
      // The resume envelope is returned only to a caller that asked to continue
      // this list. morrow_next_page is opaque and is only ever read back here.
      ...(listResume ? {
        morrow_pages_read: pagesRead,
        ...(next ? { morrow_unread_pages: unreadPageCount(links) } : {}),
        ...(next && pagesRead < MAX_RESUMED_PAGES ? {
          _morrowListResumeState: { schema: "morrow.canvas-list-resume-state.v1", nextUrl: next, pagesRead },
        } : {}),
      } : {}),
      requestCost: lastResponse?.headers.get("X-Request-Cost") || null,
      rateLimitRemaining: lastResponse?.headers.get("X-Rate-Limit-Remaining") || null,
    };
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "morrow_canvas_probe") {
      canvasProfile(true).then((profile) => sendResponse({ ok: true, profile }), async (error) => {
        sendResponse({ ok: false, error: await canvasFailureCode(error, "canvas_probe_execution_failed") });
      });
      return true;
    }
    if (message?.type === "morrow_canvas_execute") {
      if (message.privateAttachment !== undefined) {
        sendResponse({ ok: false, sent: false, error: "canvas_private_attachment_refused" });
        return false;
      }
      executeCanvas(message.operation, message.arguments || {}, message.principalId, message.expiresAt, message.courseId, message.listResumeState, message.allowedTestStudentId)
        .then((result) => sendResponse(result), async (error) => {
          sendResponse({ ok: false, sent: false, error: await canvasFailureCode(error, "canvas_operation_execution_failed", message.expiresAt) });
        });
      return true;
    }
    if (message?.type === "morrow_canvas_list_courses") {
      Promise.all([canvasProfile(), listCourses(message.next)])
        .then(([profile, result]) => sendResponse({ ok: true, profile, ...result }), async (error) => {
          sendResponse({ ok: false, error: await canvasFailureCode(error, "canvas_list_courses_execution_failed", message.expiresAt) });
        });
      return true;
    }
    if (message?.type === "morrow_canvas_check_course") {
      checkedCourse(message.courseId)
        .then((result) => sendResponse({ ok: true, ...result }), async (error) => {
          sendResponse({ ok: false, error: await canvasFailureCode(error, "canvas_check_course_execution_failed", message.expiresAt) });
        });
      return true;
    }
    if (message?.type === "morrow_canvas_item_bank_tabs") {
      itemBankCourseTabs(message.courseId)
        .then((result) => sendResponse({ ok: true, ...result }), async (error) => {
          sendResponse({ ok: false, error: await canvasFailureCode(error, "canvas_item_bank_tabs_execution_failed", message.expiresAt) });
        });
      return true;
    }
    return false;
  });
})();

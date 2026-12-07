"""Typed, reviewable page edit plans (A6 F6).

Morrow never rewrites a whole page body. A page edit is planned from a
fresh read as an explicit list of typed operations, each with the count
the caller expects it to match. The plan applies the operations locally,
refuses a count mismatch or two operations that match one span, and
keeps every visible sentence of the old body that no operation removed
on purpose. `plan-write` then accepts only the returned `plan_id` for an
existing page body, and the post-apply readback compares the visible
text.

This module is deliberately standalone: it imports no dispatcher code so
both the executor and the tests can use it without a cycle. The caller
supplies the live body (read immediately before planning).

Operations (all take `op` and `expected_count`):

  replace_text      find, replace
  insert_block      anchor, block, before (default false)
  remove_block      find
  set_heading_level find (heading text), level (1..6)

Readback stability (Wave R): Canvas re-signs stored file URLs on every
read. `stable_text` and `stable_value` empty a volatile parameter's
value so a rotated token never looks like an edit. The parameter name,
the path, and the visible text are kept.
"""

import html
import json
import os
import re
import uuid

# Wave R volatile URL parameter names. One bundled JSON is the source of
# truth (byte-identical to the repo-root copy Desktop F-W ships). The
# value is emptied wherever the parameter appears, in every common
# encoding; the name, path, and visible text stay.
_READBACK_PARAMS_PATH = os.path.join(
    os.path.dirname(os.path.abspath(__file__)),
    "readback-volatile-params.v1.json")


def _load_volatile_params():
    with open(_READBACK_PARAMS_PATH, "r", encoding="utf-8") as fh:
        doc = json.load(fh)
    params = doc.get("params")
    if not isinstance(params, list) or not params:
        raise RuntimeError("readback volatile parameter list is empty")
    return tuple(str(name).lower() for name in params)


VOLATILE_URL_PARAMS = _load_volatile_params()

_VOLATILE_RE = re.compile(
    r"(?i)(&amp;|\\u0026|&|%26|\?)((?:"
    + "|".join(re.escape(name) for name in VOLATILE_URL_PARAMS)
    + r"))=[^&\s\"'<>\\)}\],;#]*")


def stable_text(text):
    """Empty every volatile URL parameter's value in one string."""
    if not isinstance(text, str):
        return text

    def _strip(match):
        return "%s%s=" % (match.group(1), match.group(2))

    return _VOLATILE_RE.sub(_strip, text)


def stable_value(value):
    """Apply stable_text to every string at any depth."""
    if isinstance(value, str):
        return stable_text(value)
    if isinstance(value, dict):
        return {key: stable_value(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [stable_value(item) for item in value]
    return value


_BLOCK_BREAK_RE = re.compile(
    r"(?is)<(?:/p|/div|/li|/h[1-6]|/tr|/blockquote|/section|/article|/ul|"
    r"/ol|/table)\s*>|<br\s*/?>|</?hr\s*/?>")
_TAG_RE = re.compile(r"(?s)<[^>]+>")
_SENTENCE_SPLIT_RE = re.compile(r"(?<=[.!?])\s+")


def visible_text(body):
    """The human-readable text of an HTML body, one sentence per block."""
    if not isinstance(body, str):
        return ""
    text = re.sub(r"(?is)<(script|style)\b.*?</\1>", " ", body)
    text = _BLOCK_BREAK_RE.sub(". ", text)
    text = _TAG_RE.sub(" ", text)
    text = html.unescape(text)
    text = re.sub(r"\s+", " ", text).strip()
    return text


def sentences(body):
    """The visible sentences of a body, in order, normalized."""
    text = visible_text(body)
    if not text:
        return []
    parts = _SENTENCE_SPLIT_RE.split(text)
    return [part.strip(" .") for part in parts if part.strip(" .")]


class PagePlanError(Exception):
    """A page plan the caller asked for is unsafe or does not match the
    page. Nothing was written."""


OP_KINDS = ("replace_text", "insert_block", "remove_block",
            "set_heading_level")
INTENTS = ("content_edit", "structure", "style_only")


def _required(op, key, index):
    value = op.get(key)
    if not isinstance(value, str) or not value:
        raise PagePlanError(
            "operation %d (%s) needs a non-empty %r"
            % (index + 1, op.get("op"), key))
    return value


def _expected_count(op, index):
    value = op.get("expected_count", 1)
    if isinstance(value, bool) or not isinstance(value, int) or value < 1:
        raise PagePlanError(
            "operation %d (%s) needs expected_count as a positive integer"
            % (index + 1, op.get("op")))
    return value


def _spans(body, needle):
    out = []
    start = body.find(needle)
    while start != -1:
        out.append((start, start + len(needle)))
        start = body.find(needle, start + 1)
    return out


_HEADING_RE = re.compile(r"(?is)<h([1-6])([^>]*)>(.*?)</h\1>")


def _heading_spans(body, text):
    out = []
    for match in _HEADING_RE.finditer(body):
        inner = visible_text(match.group(3))
        if text in inner:
            out.append((match.start(), match.end(), match.group(1),
                        match.group(2), match.group(3)))
    return out


def _apply(body, ops):
    """Apply typed ops to a body. Returns (new_body, removed_texts)."""
    edits = []            # (start, end, replacement)
    text_spans = []       # (start, end, kind, index)
    insertions = {}       # position -> [(order, block)]
    removed = []
    order = 0
    for index, op in enumerate(ops):
        kind = op.get("op")
        if kind not in OP_KINDS:
            raise PagePlanError(
                "operation %d names an unknown op %r; use one of %s"
                % (index + 1, kind, ", ".join(OP_KINDS)))
        expected = _expected_count(op, index)
        if kind in ("replace_text", "remove_block"):
            find = _required(op, "find", index)
            spans = _spans(body, find)
            if len(spans) != expected:
                raise PagePlanError(
                    "operation %d (%s) expected %d match(es) of %r but the "
                    "page has %d; nothing was planned"
                    % (index + 1, kind, expected, find, len(spans)))
            replacement = op.get("replace", "") if kind == "replace_text" \
                else ""
            if replacement is None:
                replacement = ""
            if not isinstance(replacement, str):
                raise PagePlanError(
                    "operation %d (%s) replace must be a string"
                    % (index + 1, kind))
            for start, end in spans:
                text_spans.append((start, end, kind, index))
                edits.append((start, end, replacement))
            removed.append(find)
        elif kind == "insert_block":
            anchor = _required(op, "anchor", index)
            block = _required(op, "block", index)
            spans = _spans(body, anchor)
            if len(spans) != expected:
                raise PagePlanError(
                    "operation %d (insert_block) expected %d match(es) of "
                    "%r but the page has %d; nothing was planned"
                    % (index + 1, expected, anchor, len(spans)))
            before = bool(op.get("before"))
            for start, end in spans:
                position = start if before else end
                insertions.setdefault(position, []).append((order, block))
                order += 1
        else:  # set_heading_level
            find = _required(op, "find", index)
            level = op.get("level")
            if isinstance(level, bool) or not isinstance(level, int) \
                    or not 1 <= level <= 6:
                raise PagePlanError(
                    "operation %d (set_heading_level) level must be 1..6"
                    % (index + 1))
            spans = _heading_spans(body, find)
            if len(spans) != expected:
                raise PagePlanError(
                    "operation %d (set_heading_level) expected %d heading "
                    "match(es) for %r but the page has %d; nothing was "
                    "planned" % (index + 1, expected, find, len(spans)))
            for start, end, _old, attrs, inner in spans:
                replacement = "<h%d%s>%s</h%d>" % (level, attrs, inner, level)
                text_spans.append((start, end, kind, index))
                edits.append((start, end, replacement))
                removed.append(inner)

    edits.sort()
    for i in range(1, len(edits)):
        if edits[i][0] < edits[i - 1][1]:
            raise PagePlanError(
                "two operations match the same span of the page; refusing "
                "an ambiguous plan")

    for position in insertions:
        for start, end, _kind, _index in text_spans:
            if start < position < end:
                raise PagePlanError(
                    "an insert_block lands inside a span another operation "
                    "replaces; refusing an ambiguous plan")

    edit_at = {start: (end, replacement)
               for start, end, replacement in edits}
    edit_starts = sorted(edit_at)
    insert_positions = sorted(insertions)
    out = []
    index = 0
    edit_pointer = 0
    insert_pointer = 0
    length = len(body)
    while index <= length:
        while insert_pointer < len(insert_positions) \
                and insert_positions[insert_pointer] == index:
            for _order, block in insertions[index]:
                out.append(block)
            insert_pointer += 1
        while edit_pointer < len(edit_starts) \
                and edit_starts[edit_pointer] < index:
            edit_pointer += 1
        if index in edit_at:
            end, replacement = edit_at[index]
            out.append(replacement)
            index = end
            continue
        if index == length:
            break
        next_edit = edit_starts[edit_pointer] \
            if edit_pointer < len(edit_starts) else length
        next_insert = insert_positions[insert_pointer] \
            if insert_pointer < len(insert_positions) else length
        stop = min(next_edit, next_insert, length)
        if stop <= index:
            stop = index + 1
        out.append(body[index:stop])
        index = stop
    return "".join(out), removed


def _normalize_sentence(text):
    return re.sub(r"\s+", " ", (text or "")).strip(" .")


def _sentence_diff(old_body, new_body):
    old = [s for s in sentences(old_body) if s]
    new = [s for s in sentences(new_body) if s]
    new_set = {_normalize_sentence(s) for s in new}
    removed = [s for s in old if _normalize_sentence(s) not in new_set]
    old_set = {_normalize_sentence(s) for s in old}
    added = [s for s in new if _normalize_sentence(s) not in old_set]
    return {"removed": removed, "added": added}


def _conservation_refusal(old_body, new_body, removed_texts):
    diff = _sentence_diff(old_body, new_body)
    visible_new = visible_text(new_body)
    removed_norm = [_normalize_sentence(text) for text in removed_texts]
    dropped = []
    for sentence in diff["removed"]:
        norm = _normalize_sentence(sentence)
        if norm and norm in visible_new:
            continue
        intended = any(
            norm and other and (norm in other or other in norm)
            for other in removed_norm)
        if not intended:
            dropped.append(sentence)
    if dropped:
        raise PagePlanError(
            "the plan drops %d sentence(s) no operation removes on "
            "purpose: %s. Add an explicit op for each, or restore the "
            "text" % (len(dropped),
                      "; ".join('"%s"' % s[:120] for s in dropped[:3])))
    return diff


def build_plan(course_id, page_id, intent, ops, old_body,
               page_url=None):
    """Build and validate a page plan from a fresh read's body.

    Returns the plan dict (also the shape stored on disk). Raises
    PagePlanError for anything unsafe."""
    if intent not in INTENTS:
        raise PagePlanError(
            "intent must be one of %s" % ", ".join(INTENTS))
    if not isinstance(ops, list) or not ops:
        raise PagePlanError("a page plan needs at least one operation")
    if not isinstance(old_body, str):
        raise PagePlanError("the page body could not be read as text")
    new_body, removed_texts = _apply(old_body, ops)
    diff = _conservation_refusal(old_body, new_body, removed_texts)
    return {
        "version": 1,
        "plan_id": uuid.uuid4().hex,
        "course_id": str(course_id),
        "page_id": str(page_id),
        "page_url": page_url,
        "intent": intent,
        "ops": ops,
        "op_count": len(ops),
        "before_body": old_body,
        "before_body_digest": _body_digest(old_body),
        "new_body": new_body,
        "new_body_digest": _body_digest(new_body),
        "sentence_diff": diff,
    }


def _body_digest(body):
    import hashlib
    if not isinstance(body, str):
        body = ""
    stable = stable_value(body)
    return "sha256:" + hashlib.sha256(
        stable.encode("utf-8")).hexdigest()


def body_digest(body):
    """The stable digest of a body (volatile tokens emptied)."""
    return _body_digest(body)


def plan_store_dir(morrow_home):
    return os.path.join(morrow_home, "page_plans")


def save_plan(plan, morrow_home):
    directory = plan_store_dir(morrow_home)
    os.makedirs(directory, mode=0o700, exist_ok=True)
    path = os.path.join(directory, "%s.json" % plan["plan_id"])
    tmp = "%s.tmp.%d" % (path, os.getpid())
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        json.dump(plan, fh, sort_keys=True)
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(tmp, path)
    return path


def load_plan(plan_id, morrow_home):
    if not re.fullmatch(r"[0-9a-f]{32}", str(plan_id or "")):
        raise PagePlanError("page plan id is not valid")
    path = os.path.join(plan_store_dir(morrow_home), "%s.json" % plan_id)
    try:
        with open(path, "r", encoding="utf-8") as fh:
            plan = json.load(fh)
    except (OSError, ValueError):
        raise PagePlanError(
            "no page plan %s is waiting; run page-plan again" % plan_id)
    if not isinstance(plan, dict) or plan.get("plan_id") != plan_id:
        raise PagePlanError("page plan %s is not readable" % plan_id)
    return plan


def verify_applied(plan, readback_body):
    """Compare a post-apply readback's visible text with the plan.

    Returns (ok, detail, sentence_diff). The op count is fixed by the
    stored plan; a body whose visible text matches proves every op
    landed on the intended span."""
    expected = visible_text(plan.get("new_body"))
    actual = visible_text(readback_body)
    diff = _sentence_diff(plan.get("new_body"), readback_body)
    if _normalize_sentence(expected) != _normalize_sentence(actual):
        return (False,
                "the readback's visible text differs from the planned body "
                "(%d op(s) planned); missing: %s; added: %s"
                % (plan.get("op_count", len(plan.get("ops") or [])),
                   "; ".join(diff["removed"][:3]) or "none",
                   "; ".join(diff["added"][:3]) or "none"),
                diff)
    return (True,
            "readback visible text matches the planned body after %d "
            "op(s)" % plan.get("op_count", len(plan.get("ops") or [])),
            diff)

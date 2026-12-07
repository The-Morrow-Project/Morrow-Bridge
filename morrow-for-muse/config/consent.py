"""Refuse explicit denial or uncertainty in a caller-verified consent citation."""

import re
import unicodedata


_NONAPPROVAL = re.compile(
    r"^(?:(?:please|absolutely|definitely|certainly)\b[\s,]+)*"
    r"(?:no\b|nope\b|nah\b|not\b|maybe\b|perhaps\b|unsure\b|uncertain\b|"
    r"cancel\b|stop\b|deny\b|decline\b|reject\b|"
    r"do\s+not\b|don't\b|"
    r"(?:actually\s+|i\s+said\s+)no\b|"
    r"i\s+(?:am\s+not\s+sure\b|am\s+unsure\b|don't\s+approve\b|do\s+not\s+approve\b|"
    r"don't\s+want\b|do\s+not\s+want\b|refuse\b)|"
    r"i'm\s+(?:not\s+sure\b|unsure\b))"
)

# Any refusal marker ANYWHERE in the reply, not only at the start. This
# is a strict superset of _NONAPPROVAL: every anchored denial token also
# appears unanchored here, so anything explicit_nonapproval matches is
# also refused by explicit_approval. A bare question mark is a refusal
# because a question is not a yes.
_REFUSAL_ANYWHERE = re.compile(
    r"(?:\bno\b|\bnope\b|\bnah\b|\bnot\b|\bmaybe\b|\bperhaps\b|\bunsure\b|"
    r"\buncertain\b|\bcancel\b|\bstop\b|\bdeny\b|\bdecline\b|\breject\b|"
    r"\bdo\s+not\b|\bdon't\b|\brefuse\b|"
    r"\bhold\s+on\b|\bwait\b|\blet\s+me\s+think\b|\bnot\s+sure\b|"
    r"\bnot\s+yet\b|\bnot\s+now\b|\blater\b|\bi\s+guess\b|\bshould\s+i\b|"
    r"\bwhat\s+would\b|\bwhat\s+will\b|\bdoes\s+this\b)"
    r"|\?"
)

# A positive approval must be a WHOLE reply made only of affirmative
# words and a small polite/edit-grant filler vocabulary. This is a
# whitelist, not a negative list: an extra clause, condition, negation,
# or arbitrary word leaves an unallowed token and refuses. Word lists
# are normalized (lowercase, apostrophe-free, punctuation split) tokens.
_AFFIRMATIVE_TOKENS = frozenset({
    "yes", "yeah", "yep", "ok", "okay", "sure", "approve", "approved",
    "confirm", "proceed", "absolutely", "definitely", "certainly",
})
_FILLER_TOKENS = frozenset({
    # Polite and edit-grant fillers.
    "please", "use", "edit", "mode", "for", "my", "course", "courses",
    "this", "conversation", "here", "again", "the", "next", "while",
    "turn", "on", "thanks", "thank", "you", "and", "now",
    # Reapproval batch fillers.
    "re", "all", "three", "paused", "changes", "change", "clear",
    # Words that make up the accepted affirmative phrases. Action verbs
    # (create, replace, delete, remove) are NOT here: they pass only
    # inside an exact _ACTION_PHRASES sequence with their object.
    "i", "it", "do", "go", "ahead", "sounds", "good", "make",
})
_ALLOWED_TOKENS = _AFFIRMATIVE_TOKENS | _FILLER_TOKENS
_AFFIRMATIVE_PHRASE = re.compile(
    r"\b(?:use\s+edit\s+mode|turn\s+on\s+edit\s+mode|"
    r"go\s+ahead|go\s+for\s+it|do\s+it|sounds\s+good|"
    r"make\s+the\s+change|delete\s+it|remove\s+it|"
    r"yes|yeah|yep|ok|okay|sure|approve|approved|confirm|proceed|"
    r"absolutely|definitely|certainly)\b"
)

# Action verbs are not free-standing consent. They are allowed only as
# these exact phrases with their object in the same reply, so
# "yes, delete the course" refuses while "delete it" and "clear and
# replace them" pass as the shown-change yes.
_ACTION_PHRASES = (
    ("create", "that", "page", "exactly", "as", "shown"),
    ("delete", "that", "page"),
    ("clear", "and", "replace", "them"),
    ("delete", "it"),
    ("remove", "it"),
)


def _strip_phrase(tokens, phrase):
    size = len(phrase)
    for index in range(len(tokens) - size + 1):
        if tuple(tokens[index:index + size]) == phrase:
            return tokens[:index] + tokens[index + size:]
    return tokens


_TOKEN = re.compile(r"[a-z0-9]+")


def _normalize(reply):
    normalized = unicodedata.normalize("NFKC", reply).strip().casefold()
    return normalized.replace("’", "'").replace("‘", "'")


def explicit_nonapproval(reply):
    if not isinstance(reply, str):
        return False
    normalized = _normalize(reply)
    return bool(_NONAPPROVAL.match(normalized.lstrip("\"'([{ ")))


def explicit_approval(reply):
    """True only when the WHOLE reply is an unambiguous yes.

    The reply must survive three checks: no denial, uncertainty,
    deferral, or question mark appears anywhere; every normalized token
    belongs to the small affirmative and polite/edit-grant vocabulary;
    and at least one full affirmative phrase is present. Any extra
    clause, condition, negation, or arbitrary word leaves an unallowed
    token, so it refuses and the agent asks one yes-or-no question.
    """
    if not isinstance(reply, str):
        return False
    normalized = _normalize(reply)
    if "?" in normalized or _REFUSAL_ANYWHERE.search(normalized):
        return False
    tokens = _TOKEN.findall(normalized)
    if not tokens:
        return False
    remaining = list(tokens)
    for phrase in _ACTION_PHRASES:
        remaining = _strip_phrase(remaining, phrase)
    if any(token not in _ALLOWED_TOKENS for token in remaining):
        return False
    return bool(_AFFIRMATIVE_PHRASE.search(" ".join(tokens)))

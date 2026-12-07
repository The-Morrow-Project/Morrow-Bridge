"""Stage 1 deterministic structured-identifier scrub and shared policy.

This is the always-on pass mirrored from the Desktop gateway's
``withoutStructuredIdentifiers``
(``desktop/packages/gateway-core/src/privacy.ts``). It removes the hard
identifiers that are never course prose no matter what a roster knows:
a Social Security number, a labelled date of birth, a personal NANP
phone number, a labelled student id, and an email address. It runs on
every egress string, whether or not a course is bound and whether or
not a roster is reachable.

The patterns, word lists, markers, teaching-content route allowlist and
plain-scrub field list live in one data file, ``privacy-patterns.v1.json``
(schema ``morrow.privacy-patterns.v1``), so both products read the same
catalog (V-3). The runtime reads only the copy bundled beside this
module, never a parent directory, so a carved standalone Muse tree needs
nothing outside ``morrow-for-muse/`` and an unrelated parent file can
never override it. The bundled copy is a byte-for-byte copy of the
repo-root file; ``test_structured_identifiers.py`` pins that.

Parity contract: for every case in the shared corpus
(``desktop/packages/gateway-core/test/fixtures/structured-identifiers.v1.json``
when the repo is present, and the bundled local copy always), this
module returns exactly the Desktop scrubber's output.
``test_structured_identifiers.py`` pins that.

Documented divergence: Python and JavaScript fold ``\\w`` and ``\\d``
over slightly different code point sets. The shared corpus is ASCII, so
the parity test is unaffected; Muse uses Python's Unicode classes.
"""

from __future__ import annotations

import json
import os
import re

_SCHEMA = "morrow.privacy-patterns.v1"
_MODULE_DIR = os.path.dirname(os.path.abspath(__file__))

_data = None
_compiled = None


def _local_catalog_path():
    return os.path.join(_MODULE_DIR, "privacy-patterns.v1.json")


def _read_catalog(path):
    try:
        with open(path, encoding="utf-8") as handle:
            data = json.load(handle)
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict) or data.get("schema") != _SCHEMA:
        return None
    return data


def load_patterns():
    """The shared policy data: only the catalog bundled beside this
    module, never a parent directory. Fails loud rather than scrubbing
    with nothing."""
    global _data
    if _data is not None:
        return _data
    data = _read_catalog(_local_catalog_path())
    if data is not None:
        _data = data
        return _data
    raise RuntimeError("privacy pattern catalog not found")


def teaching_content_routes():
    """The shared fail-closed allowlist of teaching-content route rows."""
    return list(load_patterns()["teaching_content_routes"]["routes"])


def teaching_deny_rules():
    """The shared deny block: route patterns and learner query values."""
    return dict(load_patterns()["teaching_content_routes"]["deny"])


def plain_scrub_rules():
    """The shared plain-scrub identity-field list."""
    return dict(load_patterns()["plain_scrub"])


def _flags(letter_flags):
    value = 0
    if "i" in (letter_flags or ""):
        value |= re.IGNORECASE
    return value


def _python_source(source):
    """Translate a shared regex source to Python syntax: the only named
    group form that differs is ``(?<name>...)`` -> ``(?P<name>...)``.
    The shared catalog uses positional groups, so this is a no-op there
    but keeps a hand-written named source working."""
    return re.sub(r"\(\?<(?=[A-Za-z])", "(?P<", source)


def _compile(data):
    patterns = data["patterns"]
    phone = data["institutional_phone"]
    student = data["student_id"]
    compiled = {
        "placeholders": dict(data["markers"]),
        "email": re.compile(_python_source(patterns["email"]["source"]),
                            _flags(patterns["email"].get("flags"))),
        "ssn": re.compile(_python_source(patterns["ssn"]["source"]),
                          _flags(patterns["ssn"].get("flags"))),
        "date_of_birth": re.compile(
            _python_source(patterns["date_of_birth"]["source"]),
            _flags(patterns["date_of_birth"].get("flags"))),
        "phone": re.compile(_python_source(patterns["phone"]["source"]),
                            _flags(patterns["phone"].get("flags"))),
        "phone_window": int(phone["window"]),
        "phone_sentences": int(phone["sentences"]),
        "phone_institutional": re.compile(
            _python_source(phone["institutional"]), re.IGNORECASE),
        "phone_personal": re.compile(
            _python_source(phone["personal"]), re.IGNORECASE),
        "toll_free_area_codes": frozenset(data["toll_free_area_codes"]),
        "student_id_label_exclusions": frozenset(
            student["label_exclusions"]),
        "student_id_patterns": (
            re.compile(_python_source(
                student["label"] + student["gap"] + student["value"]),
                re.IGNORECASE),
            re.compile(_python_source(
                student["sid_label"] + student["sid_gap"]
                + student["value"])),
        ),
    }
    return compiled


def _specs():
    global _compiled
    if _compiled is None:
        _compiled = _compile(load_patterns())
    return _compiled


def _core():
    # Reused for the shared normalized view: HTML entities, percent
    # escapes, NFKC and lookalike folding must match the roster pass, or
    # a hidden identifier could slip through one view and not the other.
    from privacy import core

    return core


def _is_n11_code(code):
    return len(code) == 3 and code[1] == "1" and code[2] == "1"


def _phone_verdict(specs, text, offset):
    before = text[max(0, offset - specs["phone_window"]):offset]
    parts = re.split(r"[.!?\n]\s", before)
    context = " ".join(parts[-specs["phone_sentences"]:])
    if specs["phone_personal"].search(context):
        return "personal"
    if specs["phone_institutional"].search(context):
        return "institutional"
    return "none"


def _student_id_excluded(specs, text, label_start):
    before = text[max(0, label_start - 12):label_start]
    prior = re.search(r"([A-Za-z]+)[^A-Za-z]*$", before)
    return prior is not None and \
        prior.group(1).lower() in specs["student_id_label_exclusions"]


def without_unrostered_addresses(value):
    """Replace every email address with one fixed marker.

    Mirrors Desktop's ``withoutUnrosteredAddresses`` (remove mode). The
    caller that must refuse an address instead checks it first.
    """
    if not isinstance(value, str) or not value:
        return value
    specs = _specs()
    core = _core()
    view = core._normalized_identity_text_view(value)
    replacements = []
    for match in specs["email"].finditer(view["text"]):
        source = core._source_range_for_view(view, match.start(),
                                             match.end())
        if source is not None:
            replacements.append({
                "start": source["start"], "end": source["end"],
                "replacement": specs["placeholders"]["email"]})
    if not replacements:
        return value
    return core._apply_source_replacements(value, replacements)


def mask_structured_identifiers(value):
    """Mask SSN, labelled date of birth, personal phone and labelled
    student id. Always masks, never refuses. One pass replaces every
    overlapping hit."""
    if not isinstance(value, str) or not value:
        return value
    specs = _specs()
    core = _core()
    view = core._normalized_identity_text_view(value)
    text = view["text"]
    replacements = []

    def add(start, end, replacement):
        source = core._source_range_for_view(view, start, end)
        if source is not None:
            replacements.append({"start": source["start"],
                                 "end": source["end"],
                                 "replacement": replacement})

    # D1 SSN. Hyphens only; a bare nine-digit run is too often a Canvas
    # or SIS id.
    for match in specs["ssn"].finditer(text):
        area, group, serial = match.group(1), match.group(2), match.group(3)
        if area == "000" or area == "666" or int(area) >= 900:
            continue
        if group == "00" or serial == "0000":
            continue
        add(match.start(1) - 0, match.end(), specs["placeholders"]["ssn"])

    # D2 Date of birth. Label-adjacent only; only the date group is
    # masked, so the label stays readable. Group 1 is the date.
    for match in specs["date_of_birth"].finditer(text):
        date = match.group(1)
        add(match.start(1), match.end(1),
            specs["placeholders"]["date_of_birth"])

    # D3 Personal NANP phone. One verdict per number; a personal word
    # anywhere wins over an institutional one. Groups: 1/2 area, 3
    # exchange, 4 line.
    mentions = []
    for match in specs["phone"].finditer(text):
        digits = re.sub(r"\D", "", match.group(0))[-10:]
        area = match.group(1) or match.group(2)
        mentions.append({"index": match.start(), "end": match.end(),
                         "digits": digits, "area": area,
                         "exchange": match.group(3)})
    verdicts = {}
    for mention in mentions:
        verdict = _phone_verdict(specs, text, mention["index"])
        prior = verdicts.get(mention["digits"])
        if prior == "personal" or verdict == "personal":
            verdicts[mention["digits"]] = "personal"
        elif prior == "institutional" or verdict == "institutional":
            verdicts[mention["digits"]] = "institutional"
        else:
            verdicts[mention["digits"]] = "none"
    for mention in mentions:
        if _is_n11_code(mention["area"]) \
                or _is_n11_code(mention["exchange"]):
            continue
        if mention["area"] in specs["toll_free_area_codes"]:
            continue
        if verdicts.get(mention["digits"]) == "institutional":
            continue
        add(mention["index"], mention["end"],
            specs["placeholders"]["phone"])

    # D4 Labelled student id. The label and any gap stay; only the value
    # (group 1) is masked, so "Student ID: ..." still reads.
    for pattern in specs["student_id_patterns"]:
        for match in pattern.finditer(text):
            if _student_id_excluded(specs, text, match.start()):
                continue
            student_id = match.group(1)
            add(match.start(1), match.end(1),
                specs["placeholders"]["student_id"])

    if not replacements:
        return value
    ordered = sorted(replacements,
                     key=lambda item: (item["start"], -item["end"]))
    kept = []
    for replacement in ordered:
        if kept and replacement["start"] < kept[-1]["end"]:
            continue
        kept.append(replacement)
    return core._apply_source_replacements(value, kept)


def without_structured_identifiers(value):
    """Addresses first, then the structured identifiers: the exact
    order and surface of Desktop's ``withoutStructuredIdentifiers``."""
    return mask_structured_identifiers(without_unrostered_addresses(value))

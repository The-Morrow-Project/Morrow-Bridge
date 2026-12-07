"""Public-repository hygiene gate for the Muse tree.

The repository is public, so this gate never stores an internal employer tenant,
slug, live course id, employer account id, donor name, personal machine hostname,
or private workstation path. It stores only HMAC-SHA256 values keyed by
MORROW_HYGIENE_HMAC_KEY, so the list is useless without the key. Every tracked
file path and its contents are tokenized, each token is normalized and keyed, and
the scan fails if any value matches. A temporary exception list covers the two
pending privacy waves and fails once an entry stops matching or the file is gone.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import subprocess
from pathlib import Path

REPOSITORY_ROOT = Path(__file__).resolve().parent.parent
LOCAL_KEY_PATH = Path(os.environ.get("XDG_CONFIG_HOME") or (Path.home() / ".config")) / "morrow" / "hygiene-hmac.key"

PRIVATE_TOKEN_HMAC = frozenset(
    {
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
    }
)
DONOR_NAME_HMAC = "d1c91da0f3cfc8f43e8e9d139ab45bb8c70d46c1cbc1eef01dfb2a232928ca15"

EXCEPTIONS: dict[str, str] = {}

TOKEN_PATTERN = re.compile(r"[A-Za-z0-9_.@/\\:-]+")
SPLIT_PATTERN = re.compile(r"[._@/\\:-]+")
WORD_BREAK = re.compile(r"(?<=[a-z0-9])(?=[A-Z])")


def _is_fork_pull_request(env, read_event) -> bool:
    event_path = (env.get("GITHUB_EVENT_PATH") or "").strip()
    if not event_path:
        return False
    try:
        payload = json.loads(read_event(event_path))
        head = ((payload.get("pull_request") or {}).get("head") or {}).get("repo", {}).get("full_name")
        base = (payload.get("repository") or {}).get("full_name")
        return isinstance(head, str) and isinstance(base, str) and head != base
    except Exception:
        return False


def load_hmac_key(env=None, read_local=None, read_event=None) -> str | None:
    env = os.environ if env is None else env
    env_key = (env.get("MORROW_HYGIENE_HMAC_KEY") or "").strip()
    if env_key:
        return env_key
    flag = (env.get("MORROW_HYGIENE_KEY_EXPECTED") or "").strip().lower()
    if flag in ("false", "0"):
        return None
    is_ci = env.get("CI") in ("true", "1")
    if flag in ("true", "1"):
        raise RuntimeError(
            "MORROW_HYGIENE_HMAC_KEY is required because MORROW_HYGIENE_KEY_EXPECTED is set."
        )
    if is_ci:
        if env.get("GITHUB_ACTOR") == "dependabot[bot]":
            return None
        event_reader = read_event or (lambda path: Path(path).read_text(encoding="utf-8"))
        if _is_fork_pull_request(env, event_reader):
            return None
        raise RuntimeError(
            "MORROW_HYGIENE_HMAC_KEY is required in CI; the public-hygiene gate cannot run without it."
        )
    reader = read_local or (lambda: Path(LOCAL_KEY_PATH).read_text(encoding="utf-8"))
    local = reader().strip()
    if not local:
        raise RuntimeError("The local hygiene HMAC key is empty.")
    return local


def keyed(key: str, value: str) -> str:
    return hmac.new(key.encode("utf-8"), value.encode("utf-8"), hashlib.sha256).hexdigest()


def token_forms(text: str) -> list[str]:
    forms: list[str] = []
    for match in TOKEN_PATTERN.finditer(text):
        token = match.group(0)
        forms.append(token)
        if token.startswith("/"):
            segments = [segment for segment in token.split("/") if segment]
            for index in range(1, len(segments) + 1):
                forms.append("/" + "/".join(segments[:index]))
        for piece in SPLIT_PATTERN.split(token):
            if not piece:
                continue
            forms.append(piece)
            forms.extend(part for part in WORD_BREAK.split(piece) if part)
    return forms


def scan_text(key: str, text: str, path: str = "<memory>", digests: frozenset[str] = PRIVATE_TOKEN_HMAC):
    found = []
    for form in token_forms(text):
        value = keyed(key, form.lower())
        if value in digests:
            found.append((path, "private_token", form, value))
    return found


def tracked_files() -> list[str]:
    output = subprocess.run(
        ["git", "-C", str(REPOSITORY_ROOT), "ls-files", "--cached", "--others", "--exclude-standard", "-z"],
        check=True,
        capture_output=True,
    ).stdout.decode("utf-8")
    return [
        name for name in output.split("\0")
        if name and (REPOSITORY_ROOT / name).is_file()
    ]


def text_of(relative_path: str) -> str | None:
    path = REPOSITORY_ROOT / relative_path
    try:
        data = path.read_bytes()
    except OSError:
        return None
    if b"\x00" in data:
        return None
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        return None


def _event(head, base):
    return lambda _path: json.dumps(
        {
            "repository": {"full_name": base},
            "pull_request": {"head": {"repo": {"full_name": head}}},
        }
    )


def test_key_loader_requires_key_in_ci_and_reads_local_key_off_ci() -> None:
    assert load_hmac_key({"MORROW_HYGIENE_HMAC_KEY": "key-value"}, lambda: "unused") == "key-value"
    try:
        load_hmac_key(
            {"CI": "true", "GITHUB_EVENT_PATH": "/event.json"},
            lambda: "unused",
            _event("The-Morrow-Project/Morrow-Bridge", "The-Morrow-Project/Morrow-Bridge"),
        )
    except RuntimeError as error:
        assert "required in CI" in str(error)
    else:
        raise AssertionError("the key loader must fail in CI when the key is missing")
    assert (
        load_hmac_key(
            {"CI": "true", "GITHUB_EVENT_PATH": "/event.json"},
            lambda: "unused",
            _event("someone/Morrow-Bridge", "The-Morrow-Project/Morrow-Bridge"),
        )
        is None
    )
    assert load_hmac_key({"CI": "1", "GITHUB_ACTOR": "dependabot[bot]"}, lambda: "unused") is None
    assert load_hmac_key({"CI": "false"}, lambda: "local-key\n") == "local-key"
    try:
        load_hmac_key({"MORROW_HYGIENE_KEY_EXPECTED": "true"}, lambda: "local-key")
    except RuntimeError as error:
        assert "MORROW_HYGIENE_KEY_EXPECTED" in str(error)
    else:
        raise AssertionError("the key loader must honor MORROW_HYGIENE_KEY_EXPECTED=true")
    assert load_hmac_key({"MORROW_HYGIENE_KEY_EXPECTED": "false"}, lambda: "local-key") is None


def test_no_tracked_path_or_content_carries_private_markers() -> None:
    key = load_hmac_key()
    if key is None:
        return
    violations: list[tuple[str, str, str, str]] = []
    exception_hits: set[str] = set()

    def consider(found):
        for violation in found:
            if violation[0] in EXCEPTIONS and violation[3] == DONOR_NAME_HMAC:
                exception_hits.add(violation[0])
            else:
                violations.append(violation)

    for relative_path in tracked_files():
        consider(scan_text(key, relative_path, f"{relative_path} (path)"))
        text = text_of(relative_path)
        if text is not None:
            consider(scan_text(key, text, relative_path))
    for exception_path in EXCEPTIONS:
        if exception_path not in exception_hits:
            violations.append((exception_path, "stale_exception", "<exception no longer triggered>", ""))
    assert not violations, "public-hygiene violations:\n" + "\n".join(
        f"{path}: {marker}" for path, marker, _token, _digest in violations
    )


def test_scanner_fails_loudly_on_seeded_digest() -> None:
    key = "test-key"
    canary = "synthetic-hygiene-canary"
    violations = scan_text(key, f"before {canary} after", "seeded.md", frozenset({keyed(key, canary)}))
    assert [marker for _, marker, _token, _digest in violations] == ["private_token"]


def test_scanner_accepts_synthetic_tenant() -> None:
    assert scan_text("test-key", "base url https://example.instructure.com/api/v1/courses/1001") == []

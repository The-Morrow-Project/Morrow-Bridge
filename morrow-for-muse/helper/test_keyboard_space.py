"""Pin #keyboard in helper/index.html as a <textarea> using .value.

A contenteditable element causes Chromium to store a typed space as U+00A0
(non-breaking space) instead of U+0020, which breaks credentials entered into
the school's sign-in page.
"""
from pathlib import Path
import re


HTML_PATH = Path(__file__).resolve().with_name("index.html")


def test_helper_keyboard_is_textarea_with_value_capture():
    html = HTML_PATH.read_text(encoding="utf-8")
    assert re.search(r"<textarea\b[^>]*\bid=[\"']keyboard[\"']", html), (
        "helper/index.html #keyboard must remain a <textarea> so Chromium sends U+0020 spaces"
    )
    keyboard_tag = re.search(r"<[^>]*\bid=[\"']keyboard[\"'][^>]*>", html)
    assert keyboard_tag is not None
    assert "contenteditable" not in keyboard_tag.group(0), (
        "#keyboard must not use contenteditable"
    )
    assert "keyboard.disabled = blocked;" in html
    assert "var text = keyboard.value;" in html
    assert "keyboard.textContent" not in html

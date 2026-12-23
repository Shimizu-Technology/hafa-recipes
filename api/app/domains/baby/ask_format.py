"""The restricted Ask rich text grammar shared with the Baby renderer."""

import re
import unicodedata
from dataclasses import dataclass

LABELS = ("Feeds", "Diapers", "Sleep", "Spit-up", "Pumping", "Growth", "Latest", "Next", "Logged")
CAVEAT = "This only reflects what’s logged in the app."
PUNCTUATION = frozenset(" .,;'’\"“”()%/?!&+-")
# Default_Ignorable_Code_Point ranges outside Cf. Strip Cf and controls separately.
IGNORABLE = re.compile(r"[\u034f\u115f-\u1160\u17b4-\u17b5\u180b-\u180f\u2060-\u206f\u3164"
                       r"\ufe00-\ufe0f\uffa0\ufff0-\ufff8\U000e0000-\U000e0fff]")
LINE_SEPARATOR = re.compile(r"\r\n?|[\u2028\u2029\x85\x0b\x0c]")
# Preserve word boundaries when removing controls or folding Unicode spaces.
HORIZONTAL_SPACE = re.compile(r"[\t\x1c-\x1f\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]")
LABEL = re.compile(r"\*\*(" + "|".join(LABELS) + r")\*\*: ")
CITATION = re.compile(r"\[(S[0-9]+)\]")
ORDERED_MARKER = re.compile(r"^(?:[0-9]+|[ivxlcdmIVXLCDM]{2,})[.)] ")
DIGITS = "0123456789"


def normalize_text(text):
    text = HORIZONTAL_SPACE.sub(" ", LINE_SEPARATOR.sub("\n", text))
    text = IGNORABLE.sub("", text)
    return "".join(char for char in text if char == "\n" or unicodedata.category(char) not in ("Cf", "Cc"))


def valid_body(text, offered_refs):
    # Citations are the only brackets accepted. Check the rest character by
    # character so new markup is rejected without a growing list of probes.
    refs = CITATION.findall(text)
    if any(ref not in offered_refs for ref in refs):
        return False
    words = CITATION.sub(" ", text)
    if not text or text.startswith((" ", "-", "+")) or text.endswith(" ") or ORDERED_MARKER.match(text):
        return False
    if text[1:3] in (". ", ") ") and unicodedata.category(text[0]).startswith("L"):
        return False
    has_word = False
    for index, char in enumerate(words):
        if char in DIGITS or unicodedata.category(char).startswith("L"):
            has_word = True
        elif char in ":–":
            if not (0 < index < len(words) - 1 and words[index - 1] in DIGITS and words[index + 1] in DIGITS):
                return False
        elif char not in PUNCTUATION:
            return False
    return has_word


@dataclass(frozen=True)
class RichAnswer:
    text: str
    plain: str
    bodies: tuple[str, ...]
    data_rows: tuple[str, ...]
    bullets: tuple[tuple[str | None, str], ...]

    @property
    def body_views(self):
        body_rows = "\n ".join(self.bodies)
        return body_rows, " ".join(body_rows.split())

    @property
    def contextual_views(self):
        data_rows = "\n ".join(self.data_rows)
        return self.text, self.plain, " ".join(self.plain.split()), data_rows, " ".join(data_rows.split())


def parse_rich_answer(text, offered_refs=()):
    """Return lossless prose and the label-free rows of an accepted draft."""
    rows = text.split("\n")
    if not rows[0] or not rows[-1] or (len(rows) == 1 and not text.startswith("- ")):
        return None
    plain, bodies, data_rows, bullets = [], [], [], []
    for index, row in enumerate(rows):
        bullet = row.startswith("- ")
        body = row[2:] if bullet else row
        label = LABEL.match(body) if bullet else None
        if label:
            body = body[label.end():]
        if bullet:
            bullets.append((label[1] if label else None, body))
        if row and not valid_body(body, offered_refs):
            return None
        if body == CAVEAT and (bullet or index < 2 or rows[index - 1] or index != len(rows) - 1):
            return None
        bodies.append(body)
        plain.append(f"{label[1]}: {body}" if label else body)
        data_rows.append(f"{label[1]} {body}" if label else body)
    return RichAnswer(text, "\n".join(plain), tuple(bodies), tuple(data_rows), tuple(bullets))

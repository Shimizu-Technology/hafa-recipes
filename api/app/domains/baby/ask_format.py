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
COLON_LABEL = re.compile(r"^(- \*\*(?:" + "|".join(LABELS) + r")):\*\* ", re.M)
FINAL_CAVEAT = re.compile(r"(?:\n+(?:- )?|(?<=[.!?]) +)This only reflects what['’]s logged in the app\.$")
TYPOGRAPHY = str.maketrans({"‘": "’", "‑": "-", "−": "-", "…": "..."})
LIST_PREFIX = re.compile(r"^ *(?:[-+*•] |[0-9]+[.)] )(?:\[[ xX]\] +)?")
HEADING_PREFIX = re.compile(r"^ *#+(?: +|$)")
HEADING_SUFFIX = re.compile(r" +#+ *$")
DECORATION_ROW = re.compile(r"^ *(?:`{3,}.*|~{3,}.*|(?:[-*_] *){3,}|=+) *$")
MARKDOWN_LINK = re.compile(r"!?\[([^\]\n]*)\](?:\([^\n)]*\)|\[([^\]\n]*)\])")
EMPHASIS = re.compile(r"(?<!\w)(\*|_{1,3})(?=\S)([^\n]+?)(?<=\S)\1(?!\w)")
QUOTE_PREFIX = re.compile(r"^ *>+ *(?=[^\s=0-9])")
TABLE_SEPARATOR = re.compile(r"^ *\|? *:?-{3,}:? *(?:\| *:?-{3,}:? *)+\|? *$", re.M)
BLOCK_TAG = re.compile(
    r"</?(?:br|hr|p|div|section|article|header|footer|h[1-6]|li|[ou]l|dl|d[dt]|pre|blockquote"
    r"|table|thead|tbody|tfoot|t[dh]|tr)(?=[\s/>])[^<>]*>", re.I,
)


def normalize_text(text):
    text = HORIZONTAL_SPACE.sub(" ", LINE_SEPARATOR.sub("\n", text))
    text = IGNORABLE.sub("", text)
    return "".join(char for char in text if char == "\n" or unicodedata.category(char) not in ("Cf", "Cc"))


def canonicalize_rich_draft(text):
    """Make common typography fit build 98's grammar. Callers still validate every view."""
    text = text.translate(TYPOGRAPHY)
    text = COLON_LABEL.sub(r"\1**: ", text)
    text = re.sub(r"(?<=[0-9]) *[—–] *(?=[0-9])", "–", text)
    text = re.sub(r" +[—–] +|(?<=\w) *— *(?=\w)", " - ", text)
    text = re.sub(r"(?<=[^\W\d_])–(?=[^\W\d_])", "-", text)
    text = re.sub(r'(?<=[\w)”"])(?<![0-9]): +(?=\w|["“(])', ", ", text)
    text = re.sub(r"(?<=[^\W\d_]):$", ".", text, flags=re.M)
    text = re.sub(r"(?<=[0-9]) ?°([FC])\b", r" degrees \1", text)
    text = re.sub(r"(?<=[0-9]) *× *(?=[0-9])", " x ", text)
    text = re.sub(r"(?<![\w~])~ *(?=[0-9])", "about ", text)
    text = re.sub(r"(?<=[.!?]) +[🍼💤🌙📝💧]$", "", text, flags=re.M)
    text = re.sub(r"^(- )[🍼💤🌙📝💧] +", r"\1", text, flags=re.M)
    return FINAL_CAVEAT.sub("\n\n" + CAVEAT, text)


def plain_link(match):
    label, target = match.groups()
    label_ref = CITATION.fullmatch(f"[{label}]")
    target_ref = CITATION.fullmatch(f"[{target}]") if target else None
    if label_ref:
        return label_ref[0] + (target_ref[0] if target_ref else "")
    if target_ref:
        return f"{label} {target_ref[0]}".strip()
    return label


def strip_markdown(text):
    """Flatten model markup for plain display, preserving ordinary prose."""
    # A table's columns or a struck-out sentence can change meaning in
    # plain text. Let the caller use its empty-draft reply after safety checks.
    if "~~" in text or TABLE_SEPARATOR.search(text):
        return ""
    rows = []
    for row in text.split("\n"):
        if DECORATION_ROW.fullmatch(row):
            continue
        while True:
            heading = HEADING_PREFIX.sub("", row)
            bare = HEADING_SUFFIX.sub("", heading) if heading != row else LIST_PREFIX.sub("", QUOTE_PREFIX.sub("", row))
            if bare == row:
                break
            row = bare
        # Adjacent Ask citations look like a Markdown reference link.
        row = MARKDOWN_LINK.sub(plain_link, row)
        row = BLOCK_TAG.sub(" ", row)
        row = re.sub(r"</?[A-Za-z][^<>]*>", "", row)
        row = EMPHASIS.sub(r"\2", re.sub(r"\*{2,}|`+", "", row))
        rows.append(row)
    return "\n".join(rows)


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

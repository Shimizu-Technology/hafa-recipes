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
BOLD_LABEL = re.compile(r"^\*\*([^*\n]+?)(?::\*\*|\*\*:) +")
FINAL_CAVEAT = re.compile(r"(?:\n+(?:- )?|(?<=[.!?\]]) +)This only reflects what['’]s logged in the app\.$")
TYPOGRAPHY = str.maketrans({"‘": "'", "‑": "-", "−": "-", "…": "..."})
LIST_PREFIX = re.compile(r"^ *(?:[-+*•] +|[0-9]+[.)] +)")
TASK_PREFIX = re.compile(r"^\[([ xX])\](?: +|$)")
HEADING_PREFIX = re.compile(r"^ *#+(?: +|$)")
HEADING_SUFFIX = re.compile(r" +#+ *$")
DECORATION_ROW = re.compile(r"^ *(?:`{3,}.*|~{3,}.*|(?:[-*_] *){3,}|=+) *$")
MARKDOWN_LINK = re.compile(r"(!?)\[((?:[^\[\]\n]|\[[^\[\]\n]*\])*)\](?:\([^\n)]*\)|\[([^\]\n]*)\])")
EMPHASIS = re.compile(r"(?<!\w)([*_])(?=\S)([^\n]+?)(?<=\S)\1(?!\w)")
QUOTE_PREFIX = re.compile(r"^ *>+ *(?=[^\s=0-9]|$)")
TABLE_SEPARATOR = re.compile(r":?-+:?")
HTML_COMMENT = re.compile(r"<!--.*?(?:-->|\Z)", re.S)
DECORATIVE_EMOJI = "🍼💤🌙📝💧💛✨📌📸🗓📋🌼"
BLOCK_TAG = re.compile(
    r"</?(?:br|hr|p|div|section|article|header|footer|h[1-6]|li|[ou]l|dl|d[dt]|pre|blockquote"
    r"|table|thead|tbody|tfoot|t[dh]|tr)(?=[\s/>])[^<>]*>", re.I,
)


def normalize_text(text):
    text = HORIZONTAL_SPACE.sub(" ", LINE_SEPARATOR.sub("\n", text))
    text = IGNORABLE.sub("", text)
    return "".join(char for char in text if char == "\n" or unicodedata.category(char) not in ("Cf", "Cc"))


def canonicalize_rich_draft(text):
    """Rewrite familiar answer layouts into the existing build 98 grammar."""
    text = re.sub(r"‘([^\n]*?)’(?!\w)", r"'\1'", text)
    text = text.translate(TYPOGRAPHY)
    # A tight en dash between digits denotes a range. A prose dash can
    # separate two different quantities, even when both neighbors are digits.
    text = re.sub(r" *— *| +– *| *– +|(?<![0-9])–|–(?![0-9])", " - ", text)
    text = "\n".join(canonical_row(row) for row in text.split("\n")).strip()
    text = re.sub(r'(?<=[\w)”"])(?<![0-9]): +(?=\w|["“(])', ", ", text)
    text = re.sub(r"(?<=[^\W\d_]):$", ".", text, flags=re.M)
    text = re.sub(r"(?<![0-9.])1 ?°([FC])\b", r"1 degree \1", text)
    text = re.sub(r"(?<=[0-9]) ?°([FC])\b", r" degrees \1", text)
    text = re.sub(r"(?<=[0-9]) *× *(?=[0-9])", " x ", text)
    text = re.sub(r"(?<![\w~])~ *(?=[0-9])", "about ", text)
    return FINAL_CAVEAT.sub("\n\n" + CAVEAT, text)


def canonical_row(row):
    heading = HEADING_PREFIX.sub("", row)
    if heading != row:
        row = HEADING_SUFFIX.sub("", heading)
    bullet = LIST_PREFIX.match(row)
    if bullet:
        row = "- " + row[bullet.end():]
        row = COLON_LABEL.sub(r"\1**: ", row)
        body = row[2:].strip(DECORATIVE_EMOJI + " ")
        label = LABEL.match(body)
        if label:
            return f"- {label[0]}{strip_inline(body[label.end():])}"
        if label := BOLD_LABEL.match(body):
            return f"- {strip_inline(label[1])}. {strip_inline(body[label.end():])}"
        if body.endswith(("**:", ":**")):
            return row
        return "- " + strip_inline(body)
    return strip_inline(row.strip(DECORATIVE_EMOJI + " "))


def plain_link(match):
    image, label, target = match.groups()
    if image or target is None:
        # The label of an inline URL or image is prose, even when it looks
        # like a reference. Only reference-link syntax can preserve [S#].
        display = CITATION.sub(r"\1", label)
        return f" {display} " if image else display
    label_ref = CITATION.fullmatch(f"[{label}]")
    target_ref = CITATION.fullmatch(f"[{target}]") if target else None
    if label_ref:
        return label_ref[0] + (target_ref[0] if target_ref else "")
    if target_ref:
        return f"{label} {target_ref[0]}".strip()
    return label


def flatten_markdown_links(text):
    return MARKDOWN_LINK.sub(plain_link, text)


def strip_inline(text):
    # Guard each literal reference during markup removal. De-formatting a
    # string such as [**S1**] must not mint an additional live citation.
    text = CITATION.sub(lambda match: f"\0{match[1]}\0", text)
    text = BLOCK_TAG.sub(" ", text)
    text = re.sub(r"</?[A-Za-z][^<>]*>", "", text)
    text = EMPHASIS.sub(r"\2", re.sub(r"\*{2,}|_{2,}|`+", "", text))
    text = CITATION.sub(r"\1", text)
    return re.sub(r"\x00(S[0-9]+)\x00", r"[\1]", text)


def strip_markdown(text):
    """Flatten model markup for plain display, preserving ordinary prose."""
    # A table's columns or a struck-out sentence can change meaning in
    # plain text. Let the caller use its empty-draft reply after safety checks.
    if "~~" in text:
        return ""
    rows = []
    input_rows = HTML_COMMENT.sub(" ", text).split("\n")
    for index, row in enumerate(input_rows):
        if "|" in row:
            cells = [cell.strip() for cell in row.strip().strip("|").split("|")]
            if all(TABLE_SEPARATOR.fullmatch(cell) for cell in cells):
                return ""
            row = ", ".join(cell for cell in cells if cell)
        elif index and "|" in input_rows[index - 1] and TABLE_SEPARATOR.fullmatch(row.strip()):
            return ""
        if DECORATION_ROW.fullmatch(row):
            continue
        while True:
            heading = HEADING_PREFIX.sub("", row)
            bare = HEADING_SUFFIX.sub("", heading) if heading != row else QUOTE_PREFIX.sub("", row)
            if bullet := LIST_PREFIX.match(bare):
                bare = bare[bullet.end():]
                if task := TASK_PREFIX.match(bare):
                    status = "Done: " if task[1].strip() else "Not done: "
                    bare = status + bare[task.end():]
            if bare == row:
                break
            row = bare
        # Adjacent Ask citations look like a Markdown reference link.
        rows.append(strip_inline(flatten_markdown_links(row)))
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

"""Separate the rich wire format from the words inspected by the safety floor."""

import re
import unicodedata
from dataclasses import dataclass

LABELS = ("Feeds", "Diapers", "Sleep", "Spit-up", "Latest", "Pumping", "Growth", "Notes", "Next", "Logged")
NEUTRAL_LABELS = frozenset(label.casefold() for label in LABELS)
CAVEAT = "This only reflects what’s logged in the app."
# Default_Ignorable_Code_Point ranges outside Cf. Cf is removed separately.
IGNORABLE = re.compile(r"[\u034f\u115f-\u1160\u17b4-\u17b5\u180b-\u180f\u2060-\u206f\u3164"
                       r"\ufe00-\ufe0f\uffa0\ufff0-\ufff8\U000e0000-\U000e0fff]")
LEADING = re.compile(r"^(?:>\s*|#+\s*|\[[ xX]\](?:\s+|$)|(?:[-–—*+•]|[0-9]+[.)])(?:\s+|$))")
MARKER_ONLY = re.compile(r"^[-–—*+•#_`>| ]*$")
EMPHASIS = re.compile(r"\*{2,}|_{2,}")
LABEL = re.compile(r"^([^.!?;:\n]+?)(?:(?<!\d):(?!/)|:(?![/\d])|\s+-\s*|\s*[–—]\s*)\s*(\S.*|)$")
EXPLICIT_LABEL = re.compile(r"^(?:\*\*|__)(.+?)(?:\*\*|__)\s*[:–—-]\s*(.*)$")
RICH_LABEL = re.compile(r"^\*\*(" + "|".join(LABELS) + r")\*\*: (?=\S)", re.I)
RICH_BAD = re.compile(r"^[-–—>*+#•]|^[0-9]+[.)]\s|^\[[ xX]\](?:\s|$)|[|`<>*_]|!?\[[^\]\n]*\]\(|https?://", re.I)
FIRST_WORD = re.compile(r"^((?:please\s+)?\w+)\s+", re.I)
# A compatibility fraction following a number must not turn 2½ into 21/2.
VULGAR_FRACTION = re.compile(r"(?<=\d)(?=[¼-¾⅐-⅞])")


def strip_invisibles(text):
    return "".join(char for char in IGNORABLE.sub("", text) if unicodedata.category(char) != "Cf")


def normalize_text(text):
    return unicodedata.normalize("NFKC", VULGAR_FRACTION.sub(" ", strip_invisibles(text))).replace("⁄", "/")


@dataclass(frozen=True)
class AnswerLine:
    text: str
    body: str
    labels: tuple[str, ...] = ()
    heading: bool = False
    labeled_row: bool = False

    @property
    def subjects(self):
        return (self.body,) if self.heading else tuple(label for label in self.labels if label.casefold() not in NEUTRAL_LABELS)


def label_prefix(text, *, explicit=False):
    label = LABEL.match(text)
    return label if label and (explicit or len(label[1].split()) <= 5) else None


def answer_lines(text):
    lines = []
    for raw in normalize_text(text).splitlines():
        raw = " ".join(raw.split())
        original = raw
        heading = False
        while match := LEADING.match(raw):
            heading |= raw.startswith("#")
            raw = raw[match.end():]
        heading |= bool(re.fullmatch(r"\*\*[^*]+\*\*|__[^_]+__", raw))

        words = EMPHASIS.sub("", raw).strip()
        if MARKER_ONLY.fullmatch(words):
            words = ""
        labels, body = [], words
        explicit_label = EXPLICIT_LABEL.match(raw)
        label = explicit_label or label_prefix(words)
        while label:
            labels.append(EMPHASIS.sub("", label[1]).strip())
            body = EMPHASIS.sub("", label[2]).strip()
            label = label_prefix(body)
        labeled_row = bool(labels and (explicit_label or original != raw or labels[0].casefold() in NEUTRAL_LABELS))
        lines.append(AnswerLine(words, body, tuple(labels), heading, labeled_row))
    return lines


def canonical_text(lines):
    if not any(line.body or line.subjects for line in lines):
        return ""
    return "\n".join(line.text for line in lines).strip()


def eligible_feeding_evidence(original, evidence):
    # NFKC must not qualify amounts originally written with non-ASCII numerals.
    if evidence and any(char.isnumeric() and not char.isascii() for char in original):
        return ()
    return evidence


def _flatten(words):
    # A colon or dash at a line edge is a layout separator as well as prose
    # punctuation. Retain the punctuation in the separate line-preserving view.
    return " ".join(text for word in words if (text := word.rstrip(" :–—-")))


def labeled_claims(lines):
    """Find assertions inside a labeled section, including wrapped bodies."""
    claims, section = [], None
    for line in lines:
        if line.labeled_row or line.heading or (not line.text and section):
            if section:
                claims.append(_flatten(section))
            section = [] if line.labeled_row or line.heading else None
        if section is not None and line.body:
            claims.append(line.body)
            section.append(line.body)
    if section:
        claims.append(_flatten(section))
    return tuple(dict.fromkeys(claims))


def floor_views(lines):
    """Read each presentation as rows, continuous speech and labelled clauses."""
    body = [line.body for line in lines]
    yield canonical_text(lines)
    yield "\n ".join(body).strip()
    yield _flatten(body)
    yield _flatten(" ".join((*line.labels, line.body)).strip() for line in lines)
    # An outer label can introduce a clause containing its own colon. Remove
    # each layer in turn so the inner clause can still lead the sentence.
    for depth in range(1, max((len(line.labels) for line in lines), default=0)):
        yield _flatten(" ".join((*line.labels[depth:], line.body)).strip() for line in lines)

    clauses, pending = [], []
    for line in lines:
        pending.extend(line.subjects)
        if line.body and not line.heading:
            clauses.extend((subject, line.body) for subject in pending or ("",))
            pending.clear()
    if any(subject for subject, _ in clauses):
        yield _flatten(f"{words.rstrip('.!?')} {subject}" if subject else words for subject, words in clauses)
        yield _flatten(
            FIRST_WORD.sub(lambda match: f"{match[1]} {subject} ", words) if subject else words
            for subject, words in clauses
        )


def rich_text(original):
    """Accept an already well-formed draft. Never promote unsupported markup."""
    text = strip_invisibles(original)
    if not text or len(text.splitlines()) == 1 and not text.startswith("- "):
        return None
    rows = text.split("\n")
    for index, line in enumerate(rows):
        if not line:
            continue
        if line != line.strip():
            return None
        bullet = line.startswith("- ") and len(line) > 2 and not line[2].isspace()
        words = line[2:] if bullet else line
        label = RICH_LABEL.match(words) if bullet else None
        body = words[label.end():] if label else words
        if RICH_BAD.search(body) or label_prefix(body):
            return None
        if body == CAVEAT and (bullet or not index or rows[index - 1] or index != len(rows) - 1):
            return None
    return text

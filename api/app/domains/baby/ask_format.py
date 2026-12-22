"""The line format shared by Ask's display and publication checks."""

import re
import unicodedata
from dataclasses import dataclass

LABELS = ("Feeds", "Diapers", "Sleep", "Spit-up", "Latest", "Pumping", "Growth", "Notes", "Next", "Logged")
NEUTRAL_LABELS = frozenset(label.casefold() for label in LABELS)
INVISIBLE = str.maketrans("", "", "\u200b\u200c\u200d\u2060\ufeff")
BULLET = re.compile(r"^(?:(?:[-–—*+•]|[0-9]+[.)])\s+)+")
EMPTY_BULLET = re.compile(r"^(?:[-–—*+•]|[0-9]+[.)])$")
HEADING = re.compile(r"^#{1,6}\s+")
EMPHASIS = re.compile(r"\*{2,}|_{2,}")
LABEL = re.compile(r"^([^.!?;:\n]+?)(?:(?<!\d):(?!/)|:(?![/\d])|\s+[-–—](?:\s+|$))\s*(\S.*|)$")
RICH_UNSUPPORTED = re.compile(r"^[>*+#•-]|^[0-9]+[.)]\s|[|\x60<>*_]|!?\[[^\]\n]*\]\(|https?://", re.I)
FRAGMENT_VERDICT = re.compile(r"^(normal|fine|typical|harmless|expected|okay)[.!?]?$", re.I)
# Preserve the boundary before a compatibility fraction, e.g. 2½ must not become 21/2.
VULGAR_FRACTION = re.compile(r"(?<=\d)(?=[¼-¾⅐-⅞])")
FIRST_WORD = re.compile(r"^((?:please\s+)?\w+)\s+", re.I)


@dataclass(frozen=True)
class AnswerLine:
    text: str
    body: str
    labels: tuple[str, ...] = ()
    bullet: bool = False
    rich_ok: bool = True

    @property
    def safety_labels(self):
        return tuple(label for label in self.labels if label.casefold() not in NEUTRAL_LABELS)


def answer_lines(text):
    """Read structure once, before any checker sees the model's words."""
    text = unicodedata.normalize("NFKC", VULGAR_FRACTION.sub(" ", text.translate(INVISIBLE))).replace("⁄", "/")
    lines = []
    for raw in text.splitlines():
        raw = " ".join(raw.split())
        marker = BULLET.match(raw)
        words = raw[marker.end():] if marker else raw
        if EMPTY_BULLET.fullmatch(words):
            words = ""
        heading = HEADING.match(words)
        styled_label = words.startswith(("**", "__"))
        words = EMPHASIS.sub("", HEADING.sub("", words)).strip()
        prefix = LABEL.match(words)
        # A prose lead-in followed by a colon stays a sentence. Explicitly
        # styled prefixes still carry their words into the label checks.
        labels, body = [], words
        label = prefix if prefix and (styled_label or len(prefix[1].split()) <= 5) else None
        while label:
            labels.append(label[1].strip())
            body = label[2]
            nested = LABEL.match(body)
            label = nested if nested and len(nested[1].split()) <= 5 else None
        lines.append(AnswerLine(
            text=words, body=body, labels=tuple(labels), bullet=bool(marker),
            rich_ok=heading is None and (not prefix or (len(labels) == 1 and bool(body))) and not RICH_UNSUPPORTED.search(body),
        ))
    return lines


def canonical_text(lines):
    return "\n".join(line.text for line in lines).strip()


def eligible_feeding_evidence(original, evidence):
    # NFKC is for the displayed text. It must not qualify amounts written using
    # non-ASCII digits for the exact cited-feeding exception.
    if evidence and any(char.isnumeric() and not char.isascii() for char in original):
        return ()
    return evidence


def floor_views(lines):
    """Keep semantic line boundaries and recover phrases that wrap within them."""
    # Known category names are display metadata. Other labels remain visible to
    # the floor in their original order and as both subject and object.
    body = []
    for line in lines:
        words = line.body
        if line.labels and FRAGMENT_VERDICT.fullmatch(words):
            words = f"That's {words.lower()}"
        body.append(words)
    yield "\n ".join(body).strip()

    if any(line.safety_labels for line in lines):
        yield "\n ".join(line.text if line.safety_labels else line.body for line in lines).strip()
        labelled, pending = [], []
        for line, words in zip(lines, body, strict=True):
            pending.extend(line.safety_labels)
            if words:
                labelled.extend((label, words) for label in pending or ("",))
                pending.clear()
        yield "\n ".join(
            f"{label} {words}" if label else words for label, words in labelled
        ).strip()
        yield "\n ".join(
            f"{re.sub(r'[.!?]+$', '', words)} {label}" if label else words for label, words in labelled
        ).strip()
        # A product label can supply the missing object in an imperative.
        yield "\n ".join(
            FIRST_WORD.sub(lambda match: f"{match[1]} {label} ", words) if label else words for label, words in labelled
        ).strip()

    # Also read across unpunctuated boundaries. For example, a wrapped dose
    # can separate the quantity from its unit or the product from its verb.
    joined = []
    for words in body:
        if not words:
            continue
        if joined and not joined[-1].endswith((".", "!", "?", ";")):
            joined[-1] += f" {words}"
        else:
            joined.append(words)
    yield "\n ".join(joined).strip()


def plain_prose(lines):
    if not any(line.bullet for line in lines):
        return canonical_text(lines)
    paragraphs = canonical_text(lines).split("\n\n")
    return "\n\n".join(
        " ".join(line if line.endswith((".", "!", "?", ";", ":")) else f"{line}."
                 for line in paragraph.splitlines() if line)
        for paragraph in paragraphs if paragraph
    )


def rich_text(lines):
    if not any(line.bullet or line.labels for line in lines) and len(lines) < 2:
        return None
    if any(not line.rich_ok or line.safety_labels for line in lines):
        return None
    return "\n".join(
        ("- " if line.bullet and line.text else "")
        + (f"**{line.labels[0]}**: {line.body}" if line.labels else line.text)
        for line in lines
    ).strip()

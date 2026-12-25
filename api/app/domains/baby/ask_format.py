"""The restricted Ask rich text grammar shared with the Baby renderer."""

import re
import unicodedata
from dataclasses import dataclass
from html import unescape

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
LABEL_HEADER = re.compile(r"^\*\*([^*\n]+?)(?::\*\*|\*\*:)$")
FINAL_CAVEAT = re.compile(r"(?:\n+(?:- )?|(?<=[.!?\]\ue001]) +)This only reflects what['’]s logged in the app\.$")
TYPOGRAPHY = str.maketrans({"‘": "'", "‑": "-", "−": "-", "…": "..."})
LIST_PREFIX = re.compile(r"^ *(?:[-+*•] +|([0-9]+)[.)] +)")
STEP_LABEL = re.compile(r"^Step ([0-9]+)\. ")
TASK_PREFIX = re.compile(r"^\[([ xX])\](?: +|$)")
HEADING_PREFIX = re.compile(r"^ *#+(?: +|$)")
HEADING_SUFFIX = re.compile(r" +#+ *$")
RULE_ROW = re.compile(r"^ *(?:(?:- *){3,}|(?:\* *){3,}|(?:_ *){3,})$")
DECORATION_ROW = re.compile(r"^ *(?:`{3,}.*|~{3,}.*|=+|[-+*•]) *$")
LINK_LABEL = r"(!?)\[((?:[^\[\]\n]|\[[^\[\]\n]*\])*)\]"
INLINE_LINK = re.compile(LINK_LABEL + r"\((?:[^()\n]|\([^()\n]*\))*\)")
REFERENCE_LINK = re.compile(LINK_LABEL + r"\[([^\]\n]*)\](?!\()")
EMPHASIS = re.compile(r"(?<!\w)([*_])(?=\S)([^\n]+?)(?<=\S)\1(?!\w)")
INTRAWORD_MARKUP = re.compile(r"([*_])(?=\S)([^*_\n]+?)(?<=\S)\1")
QUOTE_PREFIX = re.compile(r"^ *>+ *(?=[0-9]+[.)] +|[^\s=0-9]|$)")
INDENTED_CODE_QUOTE = re.compile(r"^(?: {0,3}> ?)+")
TABLE_SEPARATOR = re.compile(r":?-+:?")
HTML_COMMENT = re.compile(r"<!--.*?(?:-->|\Z)", re.S)
HTML_TAG = re.compile(r"</?[A-Za-z][^<>]*>")
TABLE_TAG = re.compile(r"</?(?:table|thead|tbody|tfoot|tr|th|td|caption|colgroup|col)(?=[\s/>])", re.I)
BLOCK_PREFIX = r"[^\S\n]*(?:>[^\S\n]*)*"
CODE_FENCE = re.compile(
    rf"^{BLOCK_PREFIX}(?P<fence>(?P<marker>[`~])(?P=marker){{2,}})[^\n]*\n"
    rf".*?(?:^{BLOCK_PREFIX}(?P=fence)(?P=marker)*[^\S\n]*$|\Z)",
    re.M | re.S,
)
CODE_SPAN = re.compile(r"(?<!`)(?P<run>`+)(?!`)(?:(?!\n[^\S\n]*\n).)*?(?<!`)(?P=run)(?!`)", re.S)
REFERENCE_DEFINITION = re.compile(
    rf"^{BLOCK_PREFIX}\[([^\]\n]+)\]:[^\S\n]*(?:\n{BLOCK_PREFIX})?"
    r"""(?:<[^<>\n]*>|[^\s<>]+)(?:[^\S\n]+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?[^\S\n]*$""",
    re.M,
)
LINK_DESTINATION_TOKEN = re.compile(r"\\[^\n]|[()\n]")
DECORATIVE_EMOJI = "🍼💤🌙📝💧💛✨📌📸🗓📋🌼👶🧷⏰"
DISPLAY_REF = re.compile(r"\[(S[0-9]+)\]")  # ASCII digits, as CITATION.
GUARDED_REF = re.compile(r"\ue000(S[0-9]+)\ue001")
REF_GUARD_CHARACTERS = str.maketrans({"\ue000": " ", "\ue001": " "})
BLOCK_TAG = re.compile(
    r"</?(?:br|hr|p|div|section|article|header|footer|h[1-6]|li|[ou]l|dl|d[dt]|pre|blockquote"
    r"|table|thead|tbody|tfoot|t[dh]|tr)(?=[\s/>])[^<>]*>", re.I,
)


def normalize_text(text):
    text = HORIZONTAL_SPACE.sub(" ", LINE_SEPARATOR.sub("\n", text))
    text = IGNORABLE.sub("", text)
    return "".join(char for char in text if char == "\n" or unicodedata.category(char) not in ("Cf", "Cc"))


# ask_research.REF and chat.strip_assistant_control_markers, as the answer pipeline applies them. Any digit here, wider
# than REF's ASCII ones, so saved text loses everything that could ever read as a ref.
LIVE_REF = re.compile(r"\[(S\d+)\]")
CONTROL_MARKER = re.compile(r"\ue200cite(?:\ue202[^\s\ue200-\ue2ff]*)+\ue201?")
PRIVATE_MARKER = re.compile(r"[\ue200-\ue2ff]")


def normalized_views(text):
    """Each view the answer pipeline reads refs in, as (character, original index) pairs.

    The text as written, after normalize_text, and after the reply's control-marker cleanup too. A ref can show
    in only one of them: inside a provider control marker, cleanup removes it with the marker.
    """
    chars = [(char, index) for index, char in enumerate(text)]

    def replaced(pattern, replacement):
        joined, kept, last = "".join(char for char, _ in chars), [], 0
        for match in pattern.finditer(joined):
            kept.extend(chars[last:match.start()])
            if replacement:
                kept.append((replacement, chars[match.start()][1]))
            last = match.end()
        return kept + chars[last:]

    raw = chars
    chars = replaced(LINE_SEPARATOR, "\n")
    chars = replaced(HORIZONTAL_SPACE, " ")
    chars = replaced(IGNORABLE, "")
    chars = [(char, index) for char, index in chars if char == "\n" or unicodedata.category(char) not in ("Cf", "Cc")]
    normalized = chars
    chars = replaced(CONTROL_MARKER, "")
    return raw, normalized, replaced(PRIVATE_MARKER, "")


def merged(spans):
    joined = []
    for start, end in sorted(spans):
        if joined and start <= joined[-1][1]:
            joined[-1] = (joined[-1][0], max(joined[-1][1], end))
        else:
            joined.append((start, end))
    return joined


# Past this, every bracket becomes a parenthesis instead. Tool results are capped at 30,000 characters.
LIVE_REF_CHARS = 50_000
LIVE_REF_PASSES = 4
REF_WORD = re.compile(r"\w")
REF_CLOSING = frozenset(".,;:!?)]}\"'’”…")
REF_OPEN, REF_S, REF_DIGITS, REF_NONE = range(4)


def refs_in(view):
    """Original-text spans of every ref in a view, nested ones too, in one scan with a bracket stack.

    A frame is one open bracket and what its contents say so far. A ref inside it is removed with its own
    brackets, so [S[S2]1] and [S1[S2]] close as refs, and [[S1]] goes whole.
    """
    spans, stack = [], []
    for char, index in view:
        if char == "[":
            stack.append([index, REF_OPEN, False])
        elif not stack:
            continue
        elif char == "]":
            opened, state, held_ref = stack.pop()
            if state == REF_DIGITS or (state == REF_OPEN and held_ref):
                spans.append((opened, index + 1))
                if stack:
                    stack[-1][2] = True
            elif stack:
                stack[-1][1] = REF_NONE
        else:
            frame = stack[-1]
            if frame[1] == REF_OPEN and char == "S":
                frame[1] = REF_S
            elif frame[1] in (REF_S, REF_DIGITS) and char.isdecimal():
                frame[1] = REF_DIGITS
            else:
                frame[1] = REF_NONE
    return spans


def without_live_refs(text):
    """Text without any span the answer pipeline would read as an [S#] ref, however it is spelled underneath.

    Removing one can assemble another, as in [S[S2]1], so nested refs go together, and the passes repeat until
    no view holds one. Only spans that read as a live ref go: [S-1], [s1] and full-width brackets stay as written.
    Each pass is linear in the text's length.
    """
    for _ in range(LIVE_REF_PASSES):
        # Normalization only removes characters or turns them into spaces and line breaks, so text with no
        # bracket pair and no S can't hold a ref in any view.
        if "[" not in text or "]" not in text or "S" not in text:
            return text
        if len(text) > LIVE_REF_CHARS:
            break
        views = normalized_views(text)
        spans = merged(span for view in views for span in refs_in(view))
        if not spans:
            return text
        text = joined_without(text, spans, views[2])
    # Defense in depth: too long, or still changing. No ref survives without square brackets.
    return text.replace("[", "(").replace("]", ")")


def joined_without(text, spans, cleaned):
    """text without spans, spaced by the characters the pipeline will show beside each one."""
    size = len(text)
    removed = bytearray(size)
    for start, end in spans:
        removed[start:end] = b"\x01" * (end - start)
    shown = [None] * size
    for char, index in cleaned:
        shown[index] = char
    # The nearest character that stays and is shown, on each side, and unmatched brackets on the same line.
    left_of, last = [-1] * (size + 1), -1
    open_before, depth = [0] * (size + 1), 0
    for index in range(size):
        left_of[index], open_before[index] = last, depth
        if removed[index]:
            continue
        if shown[index] is not None:
            last = index
        char = text[index]
        depth = 0 if char == "\n" else depth + 1 if char == "[" else max(0, depth - 1) if char == "]" else depth
    right_of, after = [size] * (size + 1), size
    close_after, depth = [0] * (size + 1), 0
    for index in range(size - 1, -1, -1):
        if not removed[index]:
            if shown[index] is not None:
                after = index
            char = text[index]
            depth = 0 if char == "\n" else depth + 1 if char == "]" else max(0, depth - 1) if char == "[" else depth
        right_of[index], close_after[index] = after, depth
    shown_before = [0] * (size + 1)
    for index in range(size):
        shown_before[index + 1] = shown_before[index] + (shown[index] is not None)

    pieces, last, left = [], 0, ""
    for start, end in spans:
        before = text[last:start]
        # The left neighbour is the last shown character written so far, which a skipped space never is.
        prior = left
        if left_of[start] >= last:
            left = shown[left_of[start]]
        right = shown[right_of[end]] if right_of[end] < size else ""
        # A tag inside a control marker vanishes with it, and never stood between the words.
        visible = shown_before[end] > shown_before[start]
        # Only a bracket pair around this tag, on its own line, holds it.
        inside = open_before[start] > 0 and close_after[end] > 0
        if visible and REF_WORD.match(left) and REF_WORD.match(right) and not inside:
            before += " "  # sleep[S1]safe: keep the words apart.
            left = " "
        elif not right or right.isspace() or right in REF_CLOSING:
            stripped = before.rstrip(" \t")  # Back sleeping [S1]. or a tag at the end.
            if len(stripped) < len(before):
                kept = last + len(stripped)
                left = shown[left_of[kept]] if left_of[kept] >= last else prior
            before = stripped
        if not left or left == "\n":
            # A tag at the start of the text or a line: no space left in front of what follows.
            while end < size and text[end] in " \t":
                end += 1
        pieces.append(before)
        last = end
    pieces.append(text[last:])
    return "".join(pieces)


def without_live_refs_in(value):
    """without_live_refs for every string in a JSON-like value, keys included.

    A key that cleans to one already there gets a number after it, so neither value is lost.
    """
    if isinstance(value, str):
        return without_live_refs(value)
    if isinstance(value, (list, tuple)):
        return [without_live_refs_in(item) for item in value]
    if isinstance(value, dict):
        cleaned = {}
        for key, item in value.items():
            name = without_live_refs(key) if isinstance(key, str) else key
            if name != key and (name in cleaned or name in value):
                number = 2
                while f"{name} ({number})" in cleaned or f"{name} ({number})" in value:
                    number += 1
                name = f"{name} ({number})"
            cleaned[name] = without_live_refs_in(item)
        return cleaned
    return value


def guard_citations(text):
    """Keep only citations that stand alone in both readings of the draft."""
    from app.domains.baby.chat import strip_assistant_control_markers

    # Remember the original occurrences before cleanup can assemble tokens
    # or change their surrounding brackets and escapes.
    # The temporary brackets have the same width as the original brackets.
    marked = mark_standalone_citations(text.translate(REF_GUARD_CHARACTERS))
    text = strip_assistant_control_markers(normalize_text(marked))
    literal_starts = {match.start() for match in GUARDED_REF.finditer(text)}
    text = GUARDED_REF.sub(r"[\1]", text)
    return mark_standalone_citations(text, literal_starts) if literal_starts else text


def mark_standalone_citations(text, allowed_starts=None):
    if not CITATION.search(text):
        return text
    # Ignore brackets in HTML and code without moving the recorded offsets.
    def mask(match):
        return re.sub(r"[^\n]", " ", match[0])

    scan = HTML_COMMENT.sub(mask, text)
    scan = HTML_TAG.sub(mask, scan)
    scan = CODE_FENCE.sub(mask, scan)
    scan = CODE_SPAN.sub(mask, scan)
    scan = mask_indented_code(text, scan)
    definitions = set()
    for definition in REFERENCE_DEFINITION.finditer(text):
        # The label must be outside code and HTML. A destination such as
        # <https://example.test/> can itself look like an HTML tag.
        if scan[definition.start(1) - 1] == "[":
            definitions.add(definition[1].casefold())
            start, end = definition.span()
            scan = scan[:start] + mask(definition) + scan[end:]
    stack, pairs = [], {}
    for token in re.finditer(r"\\[^\n]|[\[\]]", scan):
        if token[0] == "[":
            stack.append(token.start())
        elif token[0] == "]" and stack:
            pairs[stack.pop()] = token.end()

    parts, copied, index = [], 0, 0
    while (start := scan.find("[", index)) >= 0:
        if start not in pairs:
            # An unclosed bracket can be an outer label.
            if start in stack:
                break
            index = start + 1
            continue
        end = pairs[start]
        index = end
        ref = CITATION.fullmatch(scan, start, end)
        if scan[end:end + 1] == "(":
            index = link_destination_end(scan, end)
            continue
        if end in pairs:
            target_end = pairs[end]
            target = CITATION.fullmatch(scan, end, target_end)
            if scan[target_end:target_end + 1] != "(" and not (ref and target):
                index = target_end
                continue
        # The bracket scan consumed escaped characters in pairs, so only
        # unescaped opening brackets have a matching entry in pairs.
        if start and text[start - 1] == "!":
            if end in pairs and scan[pairs[end]:pairs[end] + 1] != "(":
                index = pairs[end]
            continue
        if ref and ref[1].casefold() not in definitions and (allowed_starts is None or start in allowed_starts):
            parts.extend((text[copied:start], f"\ue000{ref[1]}\ue001"))
            copied = end
    parts.append(text[copied:])
    return "".join(parts)


def mask_indented_code(text, scan):
    """Mask code while keeping offsets and the list's content indentation."""
    rows = scan.split("\n")
    list_indents = [0]
    previous_blank = True
    code_indent = None
    quote_depth = 0
    for index, (original, row) in enumerate(zip(text.split("\n"), rows, strict=True)):
        quoted = INDENTED_CODE_QUOTE.match(original)
        depth = quoted[0].count(">") if quoted else 0
        if depth != quote_depth:
            quote_depth = depth
            list_indents = [0]
            previous_blank = True
            code_indent = None
        if quoted:
            original, row = original[quoted.end():], row[quoted.end():]
        if not row.strip():
            previous_blank = True
            continue
        content = original.lstrip(" \t")
        indent = len(original[:len(original) - len(content)].expandtabs(4))
        bullet = LIST_PREFIX.match(content)
        if previous_blank or bullet or code_indent is not None:
            while indent < list_indents[-1]:
                list_indents.pop()
        if code_indent is not None and indent < code_indent:
            code_indent = None
        if previous_blank and indent >= list_indents[-1] + 4:
            code_indent = list_indents[-1] + 4
        if code_indent is not None:
            rows[index] = " " * len(rows[index])
        elif bullet:
            list_indents.append(indent + bullet.end())
        previous_blank = False
    return "\n".join(rows)


def link_destination_end(text, start):
    depth = 0
    for token in LINK_DESTINATION_TOKEN.finditer(text, start):
        if token[0] == "\n":
            return token.end()
        if token[0] == "(":
            depth += 1
        elif token[0] == ")":
            depth -= 1
            if not depth:
                return token.end()
    return len(text)


def reveal_citations(text):
    # Spacing keeps a nested or newly assembled reference inert even when
    # another layer of brackets surrounds it.
    return GUARDED_REF.sub(r"[\1]", inert_citations(text))


def inert_citations(text):
    return DISPLAY_REF.sub(r" \1 ", text)


def safety_markup_views(text):
    if not any(char in text for char in "<&*_"):
        return ()
    decoded = normalize_text(unescape(text))
    cleaned = INTRAWORD_MARKUP.sub(r"\2", re.sub(r"\*{2,}|_{2,}|`+", "", decoded))
    clean_html = HTML_COMMENT.sub(" ", cleaned)
    return (
        decoded,
        HTML_TAG.sub("", BLOCK_TAG.sub(" ", clean_html)),
        HTML_TAG.sub("", clean_html),
        HTML_TAG.sub("", HTML_COMMENT.sub("", cleaned)),
    )


def canonicalize_rich_draft(text):
    """Rewrite familiar answer layouts into the existing build 98 grammar."""
    text = re.sub(r"‘([^\n]*?)’(?!\w)", r"'\1'", text)
    text = text.translate(TYPOGRAPHY)
    # A tight en dash between digits denotes a range. A prose dash can
    # separate two different quantities, even when both neighbors are digits.
    text = re.sub(r" *— *| +– *| *– +|(?<![0-9])–|–(?![0-9])", " - ", text)
    labeled_clauses = []
    rows = [strip_quote_prefix(row) for row in text.split("\n")]
    text = "\n".join(canonical_row(row, rows[index + 1] if index + 1 < len(rows) else "", labeled_clauses)
                     for index, row in enumerate(rows) if not RULE_ROW.fullmatch(row)).strip()
    text = re.sub(r"""(?<=[\w)”"])(?<![0-9]): +(?=\w|['"“(])""", ", ", text)
    text = re.sub(r"(?<=[^\W\d_]):$", ".", text, flags=re.M)
    text = re.sub(r"(?<![0-9.])1 ?°([FC])\b", r"1 degree \1", text)
    text = re.sub(r"(?<=[0-9]) ?°([FC])\b", r" degrees \1", text)
    text = re.sub(r"(?<=[0-9]) *× *(?=[0-9])", " x ", text)
    text = re.sub(r"(?<![\w~])~ *(?=[0-9])", "about ", text)
    return FINAL_CAVEAT.sub("\n\n" + CAVEAT, text), labeled_clauses


def canonical_row(row, next_row, labeled_clauses):
    row = re.sub(r"(?<!\w)#(?=[0-9])", "Number ", row)
    heading = HEADING_PREFIX.sub("", row)
    if heading != row:
        row = HEADING_SUFFIX.sub("", heading)
    bullet = LIST_PREFIX.match(row)
    if bullet:
        step = f"Step {bullet[1]}. " if bullet[1] else ""
        row = COLON_LABEL.sub(r"\1**: ", "- " + row[bullet.end():])
        body = row[2:].strip(DECORATIVE_EMOJI + " ")
        standard = LABEL.match(body)
        if label := standard or BOLD_LABEL.match(body):
            name, clause = strip_inline(label[1]), strip_inline(body[label.end():])
            if standard and not step:
                return f"- {label[0]}{clause}"
            labeled_clauses.append((name, clause))
            return f"- {step}{name}, {clause}"
        if step:
            return f"- {step}{strip_inline(body)}"
        if next_row.startswith(" ") and LIST_PREFIX.match(next_row) and (header := LABEL_HEADER.fullmatch(body)):
            return strip_inline(header[1])
        if body.endswith(("**:", ":**")):
            return row
        return "- " + strip_inline(body)
    return strip_inline(row.strip(DECORATIVE_EMOJI + " "))


def flatten_markdown_links(text):
    def label_only(match):
        image, label = match[1], match[2]
        return f" {label} " if image else label

    def reference_label(match):
        if not match[1] and CITATION.fullmatch(f"[{match[2]}]") and CITATION.fullmatch(f"[{match[3]}]"):
            return match[0]
        return label_only(match)

    text = REFERENCE_DEFINITION.sub("", text)
    return REFERENCE_LINK.sub(reference_label, INLINE_LINK.sub(label_only, text))


def strip_inline(text):
    return EMPHASIS.sub(r"\2", re.sub(r"\*{2,}|_{2,}|`+", "", text))


def strip_quote_prefix(row):
    while (bare := QUOTE_PREFIX.sub("", row)) != row:
        row = bare
    return row


def strip_markdown(text):
    """Flatten model markup for plain display, preserving ordinary prose."""
    # A table's columns or a struck-out sentence can change meaning in
    # plain text. Let the caller use its empty-draft reply after safety checks.
    text = HTML_COMMENT.sub(" ", text)
    if "~~" in text or TABLE_TAG.search(text):
        return ""
    rows = []
    text = HTML_TAG.sub("", BLOCK_TAG.sub(" ", text))
    input_rows = [strip_quote_prefix(row) for row in text.split("\n")]
    for index, row in enumerate(input_rows):
        if "|" in row:
            cells = [cell.strip() for cell in row.split("|")]
            while cells and not cells[0]:
                cells.pop(0)
            while cells and not cells[-1]:
                cells.pop()
            if cells and all(TABLE_SEPARATOR.fullmatch(cell) for cell in cells):
                return ""
            row = ", ".join(cell for cell in cells if cell)
        elif index and "|" in input_rows[index - 1] and TABLE_SEPARATOR.fullmatch(row.strip()):
            return ""
        if RULE_ROW.fullmatch(row) or DECORATION_ROW.fullmatch(row):
            continue
        number = None
        while True:
            heading = HEADING_PREFIX.sub("", row)
            bare = HEADING_SUFFIX.sub("", heading) if heading != row else QUOTE_PREFIX.sub("", row)
            if bullet := LIST_PREFIX.match(bare):
                number = number or bullet[1]
                bare = bare[bullet.end():]
                if task := TASK_PREFIX.match(bare):
                    status = "Done: " if task[1].strip() else "Not done: "
                    bare = status + bare[task.end():]
            if bare == row:
                break
            row = bare
        row = flatten_markdown_links(strip_inline(row))
        rows.append(f"{number}. {row}" if number is not None else row)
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


def parse_rich_answer(text, offered_refs=(), *, numbered_plain=False):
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
        if label:
            plain.append(f"{label[1]}: {body}")
        elif bullet and numbered_plain:
            plain.append(STEP_LABEL.sub(r"\1. ", body))
        else:
            plain.append(body)
        data_rows.append(f"{label[1]} {body}" if label else body)
    return RichAnswer(text, "\n".join(plain), tuple(bodies), tuple(data_rows), tuple(bullets))

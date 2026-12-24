"""Ask's answers laid out for a small phone, whatever the model wrote.

A day the model names is listed from the totals the app counted for that child, never from the model's numbers: the
app's lead, one line per kind, then the first eight of what the model gave in day_notes as bullets, then any of the
server's own notices as paragraphs, then the caveat. The model's whole answer (message) is never cut up; it's what main
publishes whenever the day isn't listed. A sentence of it that names care, unless a note says the same words, or that
carries a source no note carries, is kept as a last bullet, or keeps the whole answer when it can't stand alone.
Any other long paragraph is split into a lead and short paragraphs, keeping every word.
"""

import math
import re
from datetime import date, datetime, timedelta

from app.domains.baby.ask_format import (
    CAVEAT,
    LABELS,
    canonicalize_rich_draft,
    normalize_text,
    parse_rich_answer,
)

CARE_KINDS = ("feeding", "diaper", "sleep", "spit_up")
LAST_24H = "24h"  # summary_day for care_stats' rolling 24 hours.
OZ_TO_ML = 30  # As the app converts.
LABEL_MARKUP = re.compile(r"\*\*(" + "|".join(LABELS) + r")\*\*: ")

# Where a sentence can end: after . ! or ?, closing quotes or refs, before a space and a capital, digit or quote.
ENDING = re.compile(r"[.!?][\"”’)]*(?: ?\[S[0-9]+\])*(?= +(?:[\"“(A-Z0-9]|\[(?!S[0-9])))")
ABBREVIATION = re.compile(r"(?:\b(?:Dr|Mr|Mrs|Ms|St|Jr|Sr|vs|No|approx|e\.g|i\.e|a\.m|p\.m|U\.S)|\b[A-Z])\.$")
# A sentence that only means something with the one before it stays with it: "If so, call." "Otherwise, ..."
CONTINUES = re.compile(
    r"^(?:If (?:so|not|any|this|that|these|those|it|they)\b|If you (?:see|notice) (?:any|this|these|that|those)\b|"
    r"Otherwise\b|In (?:that|this|either) case\b|Either way\b|Until then\b|Don['’]t wait\b|Do not wait\b|"
    r"(?:Any|All) of (?:these|those|this)\b|These (?:signs|symptoms|can|could|may|might|need|warrant|mean)\b|"
    r"This (?:can|could|may|might|needs|warrants|means|is a sign)\b)",
)
CONDITION_ONLY = re.compile(r"^(?:If|When|Whenever|Unless|Should|In case)\b[^,]*$")
THEN = re.compile(r"^Then\b")  # A next step joins one step before it, so a list of steps still breaks up.
# The numbers a person writes, as the app writes them.
# A grouped number ("1,234.5 minutes") is left as written.
# The end of a range ("1.5-2.5 hours", "1.5 to 2.5 hours") stays as written: "2 hours 30 minutes" would break it.
NOT_IN_RANGE = r"(?<![0-9.,])(?<![0-9][-–—])(?<![0-9] [-–—])(?<![0-9][-–—] )(?<![0-9] [-–—] )(?<![0-9] (?:to|or) )(?<![0-9] and )"
DECIMAL_MINUTES = re.compile(NOT_IN_RANGE + r"([0-9]+\.[0-9]+) ?(?:minutes?|mins?)\b", re.I)
DECIMAL_HOURS = re.compile(NOT_IN_RANGE + r"([0-9]+\.[0-9]+) ?(?:hours?|hrs?)\b", re.I)
HEDGED = re.compile(r"\b(?:about|around|approximately|roughly) $", re.I)
MILLILITERS = re.compile(r"(?<=[0-9]) ?(?:milliliters?|millilitres?|mls?)\b", re.I)
OUNCES = re.compile(r"(?<=[0-9]) ?(?:ounces?|ozs)\b", re.I)
# An emoji with a space or an end on one side: left out. One inside a word ("5🍼mg") stays, never joining its sides.
EMOJI_CHARACTER = r"[\u2600-\u27bf\u2b00-\u2bff\U0001f000-\U0001faff\ufe0f\u200d]"
# A run that starts after a space, or one that ends before one; possessive and anchored, so it stays linear.
EMOJI = re.compile(rf"(?<!\S){EMOJI_CHARACTER}++|(?<!{EMOJI_CHARACTER}){EMOJI_CHARACTER}++(?!\S)")

# A day shows its first this many notes; a longer note, or a record ID or link in one, and the day isn't listed.
NOTE_LIMIT, NOTE_CHARS = 8, 400
# A sentence that names care: kept from the message unless a note says the same.
HELP = re.compile(r"\b(?i:doctors?|dr|pa?ediatricians?|clinicians?|physicians?|providers?|pharmacists?|nurses?|midwife|midwives|"
                  r"consultants?|ob|obgyn|obstetricians?|care team|maternity|labor and delivery|triage|hospitals?|clinics?|"
                  r"(?:urgent|immediate|medical|emergency) (?:care|help|advice|attention)|emergency|emergencies|ambulance|"
                  r"paramedics?|poison (?:control|cent(?:er|re))|(?:hot|help)lines?|seek|call|contact|right away|"
                  r"immediately|crisis|watch (?:for|out)|(?:warning|danger) signs?|red flags?)\b|\b(?:911|988)\b|\bER\b")
EMERGENCY = re.compile(r"\b(?i:emergency|ambulance|right away|immediately)\b|\b(?:911|988)\b|\bER\b")
# Words that point at another sentence: such a one is never shown without it.
LEANS = re.compile(r"\b(?:these|those|this|them|either|such|above|below|following|otherwise|mentioned|(?:it|that)(?!['’]s (?:reason|okay|ok|fine)\b))\b|"
                   r"\bif (?:so|not|any)\b", re.I)
GOES_ON = re.compile(r"(?:These|Those|This|That|It|They|Such|Signs|Don['’]t|Do not|Especially|Or|And|But|Unless|Except|Until|Even|Also)\b")
# What makes care advice whole on its own: its condition. "If needed" isn't one.
WHEN = re.compile(r"\b(?:if|when|whenever|unless|watch (?:for|out for))\b(?! (?:needed|necessary|possible|in doubt|you (?:want|like|wish)))", re.I)
# "The logs alone can't tell whether anything was wrong.": what's said next is about the sentence before it.
LOGS_CANT_TELL = re.compile(r"\b(?:logs?|notes?|observations?|app)\b.*(?:\bnot\b|n['’]t\b|\bcannot\b)", re.I)
ALSO = re.compile(r"\b(?:also|another|too|as well)\b", re.I)
DAY_ROW = re.compile(rf"(?:- )?(?:\*\*)?(?:{'|'.join(LABELS)})\b")  # The model's own "- **Feeds**: ...".
DOCTOR = re.compile(r"\b(?:doctor|dr|pa?ediatrician)\b", re.I)  # One person, however named.
ADVICE = re.compile(r"\b(?:call|calling|contact|ask|see|go|tell|phone|reach|seek|head|take|bring|get|check|checking|mention|"
                    r"mentioning|watch|consider|worth|should|needs?)\b|\bif (?:you['’]re|you are) (?:worried|concerned)\b", re.I)
# Words that don't change what a care sentence asks for; every other one ("not", "right", "blue", "100.4") has to match.
SMALL_WORDS = {"a", "an", "the"}
REF = re.compile(r"\[(S[0-9]+)\]")
# Markup, or a mark drawn over a letter, left once a note is cleaned: it could join or split words after the checks read them, so the list declines.
MARKUP = re.compile(r"[`*_\u0300-\u036f\u2800\ue200-\ue2ff]")
# A note shows no record ID and no link: app://, markdown links and web addresses decline the list. So do HTML and "~~".
HIDDEN = re.compile(r"<|~~|&#?\w+;|app://|\]\(|https?://|\bwww\.|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b", re.I)
ASIDE = re.compile(r"\[(?!S[0-9]+\])([^\[\]\n]*)\]")  # "[not a doctor instruction]": the app's grammar takes no brackets but refs.
NOTE_MARK = re.compile(r"^(?:(?:[-+•–]|\*(?!\*)|(?:Step )?[0-9]{1,3}[.)])\s+)*(?:\*\*[^*\n]{1,40}?(?::\*\*|\*\*:)\s*)?")  # "- ", "1. ", "**Feeds**: "

# Questions answered as they are today: one fact or time, a span of days, or how much to give.
# "The last 24 hours", "the last day" and "last night" are summaries; "when was the last feed" is one fact.
ONE_FACT = re.compile(r"\b(?:how (?:many|much|long|often)|what times?|when|last(?! (?:24 hours|twenty-four hours|day|night)\b)|latest|"
                      r"first|weeks?|months?|days)\b", re.I)
GIVING = re.compile(r"\b(?:give|giving|feed (?:her|him|them)|take|taking|offer|dose\w*|dosage|should)\b", re.I)


def remember_day(tools, *, child, name, day, today, totals, sleeping, kinds, latest):
    """What day_log (a date) or care_stats (LAST_24H) read for one child, kept for listing it. None is the model's."""
    tools.days = getattr(tools, "days", [])
    tools.days.append({  # Her name as one line, wherever it's used here: no row of it can hide in the lines' place.
        "child": child, "name": " ".join(name.split()) if isinstance(name, str) else name, "date": day if day == LAST_24H else day.isoformat(), "today": today.isoformat(),
        "totals": totals, "sleeping": sleeping, "kinds": kinds, "latest": latest,
    })


def read_child(tools, child):
    """A day_log or care_stats read of this child this turn, whether or not its totals were kept."""
    if child:
        tools.read_children = getattr(tools, "read_children", set()) | {str(child)}


def named_day(tools, summary_day):
    """The day the model named, if this turn read only one child, for any day, and all of that day was counted."""
    if not isinstance(summary_day, str):
        return None
    try:
        day = summary_day if summary_day == LAST_24H else date.fromisoformat(summary_day).isoformat()
    except ValueError:
        return None
    every = getattr(tools, "days", ())
    reads = [read for read in every if read["date"] == day]
    children = {read["child"] for read in every} | getattr(tools, "read_children", set())
    if not reads or len(children) != 1 or not reads[-1]["totals"].get("complete", True):
        return None
    return reads[-1]


def plural(count, word):
    return f"{count} {word}{'' if count == 1 else 's'}"


def js_round(value, places=0):
    scale = 10 ** places
    return math.floor(value * scale + 0.5) / scale


def amount(value, unit, exact):
    """As the app's care-format amount(): to the tenth as logged, a converted mL whole."""
    step = 0.1 if exact or (unit == "oz" and value < 10) else 1
    near = js_round(value) if step == 1 else js_round(value, 1)
    shown = max(step, near) if value > 0 else near
    text = f"{shown:,.1f}".removesuffix(".0") if step != 1 else f"{int(shown):,}"
    return f"{text} {unit}"


def bottle_total(ml, oz):
    """The app's bottleTotal(): "215 mL" as logged, or "about 3,180 mL (106 oz)" when units were mixed."""
    if not ml and not oz:
        return None
    unit = "oz" if js_round(oz * 10) * OZ_TO_ML > js_round(ml * 10) else "mL"
    other = "oz" if unit == "mL" else "mL"
    logged = {"mL": ml, "oz": oz}
    combined = {"mL": ml + oz * OZ_TO_ML, "oz": oz + ml / OZ_TO_ML}
    if not logged[other]:
        return amount(logged[unit], unit, True)
    return f"about {amount(combined[unit], unit, False)} ({amount(combined[other], other, not logged[unit])})"


def minutes(value):
    """"under 1 minute", "about 12 minutes", "1 hour 20 minutes"."""
    if not value or value <= 0:
        return None
    if value < 1:
        return "under 1 minute"
    total = int(js_round(value))
    hours, rest = divmod(total, 60)
    words = [plural(hours, "hour")] if hours else []
    if rest or not hours:
        words.append(plural(rest, "minute"))
    return ("about " if abs(total - value) > 1e-9 else "") + " ".join(words)


def clock(at):
    moment = datetime.fromisoformat(str(at))
    return f"{moment.hour % 12 or 12}:{moment.minute:02d} {'PM' if moment.hour >= 12 else 'AM'}"


def feeds_line(feeding, shows):
    count = feeding.get("count", 0)
    if not count:
        return "Nothing logged." if shows else None
    bottles, breast = feeding.get("bottle_count", 0), feeding.get("breast_count")
    milk = bottle_total(feeding.get("bottle_ml", 0), feeding.get("bottle_oz", 0))
    nursed = minutes(feeding.get("breast_minutes", 0))
    contents = next((word for key, word in (("formula_count", "formula "), ("breast_milk_count", "breast milk "))
                     if bottles and feeding.get(key) == bottles), "")
    unended = feeding.get("unknown_end_feeds", 0)
    ending = f", {unended} with no end time" if unended else ""
    if bottles == count:
        return f"{plural(bottles, contents + 'bottle')}, {milk + ' in all' if milk else 'no amounts logged'}."
    if breast == count:
        return f"{plural(count, 'breastfeed')}{', ' + nursed + ' nursing' if nursed else ''}{ending}."
    parts = [f"{milk} in {plural(bottles, contents + 'bottle')}" if milk else plural(bottles, contents + "bottle")] if bottles else []
    if nursed and breast:
        parts.append(f"{nursed} nursing in {plural(breast, 'breastfeed')}")
    elif nursed:
        parts.append(f"{nursed} nursing")
    elif breast:
        parts.append(plural(breast, "breastfeed"))
    return f"{plural(count, 'feed')}{', ' + ' and '.join(parts) if parts else ''}{ending}."


def diapers_line(diapers, shows):
    """Changes, pee, poo and dry as counted. How many had both is left out: a change with no type hides it."""
    count, pee, poo, dry = (diapers.get(key, 0) for key in ("count", "pee", "poo", "dry"))
    if not count:
        return "Nothing logged." if shows else None
    if count == 1:
        kind = "pee and poo" if pee and poo else "pee" if pee else "poo" if poo else "dry" if dry else None
        return f"1 change, {kind}." if kind else "1 change."
    parts = [f"{pee} pee" if pee else "", f"{poo} poo" if poo else ""]
    words = " and ".join(part for part in parts if part)
    if dry:
        words = f"{words}, {dry} dry" if words else f"{dry} dry"
    return f"{count} changes{', ' + words if words else ''}."


def started(at, day, ongoing):
    """"10:00 PM", or with the day it began when that isn't the day listed: "10:00 PM yesterday", "9:15 AM on March 2"."""
    moment = datetime.fromisoformat(str(at))
    if moment.date() == day:
        return clock(at)
    yesterday = ongoing and moment.date() == day - timedelta(days=1)  # Only today's "yesterday" is hers.
    return f"{clock(at)} {'yesterday' if yesterday else f'on {moment:%B} {moment.day}'}"


def sleep_line(sleep, sleeping, ongoing, day, shows):
    sleeps = sleep.get("sleeps", 0)
    parts = []
    if sleeps:
        longest = minutes(sleep.get("longest_minutes", 0)) if sleeps > 1 else None
        parts.append(f"{minutes(sleep.get('total_minutes', 0)) or 'no time'} over {plural(sleeps, 'sleep')}"
                     + (f", longest {longest}" if longest else ""))
    if sleeping:
        start = started(sleeping[-1], day, ongoing)
        parts.append(f"asleep since {start}" if ongoing else f"a sleep from {start} with no end logged")
    if unusable := sleep.get("unusable", 0):  # Logged, but its times can't be counted: never "Nothing logged".
        parts.append(f"{plural(unusable, 'sleep')} with no usable times")
    if not parts:
        return "Nothing logged." if shows else None
    text = ", and ".join(parts)
    return text[0].upper() + text[1:] + "."


def spit_up_line(spit_ups):
    """The app's spitUpCountsLine(), with commas."""
    if not spit_ups or not spit_ups.get("count"):
        return None
    vomits = spit_ups.get("vomits", 0)
    parts = [plural(spit_ups["count"] - vomits, "spit-up") if spit_ups["count"] > vomits else "",
             plural(vomits, "vomit") if vomits else "",
             f"{spit_ups['most']} most of a feed" if spit_ups.get("most") else "",
             f"{spit_ups['flagged']} with blood or green/yellow" if spit_ups.get("flagged") else ""]
    return ", ".join(part for part in parts if part) + "."


def number(value):
    return value if isinstance(value, int | float) and not isinstance(value, bool) and math.isfinite(value) else None


def latest_line(feed):
    if not feed or not feed.get("at"):
        return None
    at, method = clock(feed["at"]), feed.get("method")
    if method == "breast":
        side = {"left": "Left breast", "right": "Right breast", "both": "Both sides"}.get(feed.get("side"), "Breastfeed")
        if feed.get("state") == "running":
            return f"{side}, started at {at} and still going."
        # As stats: a feed whose end wasn't logged has no length.
        took = None if feed.get("state") == "unknown_end" else minutes(number(feed.get("duration_minutes")))
        return f"{side}{' for ' + took if took else ''} at {at}."
    if method == "bottle":
        value = number(feed.get("amount"))
        unit = "oz" if feed.get("unit") == "oz" else "mL"
        held = f"{amount(value, unit, True)} bottle" if value and value > 0 else "Bottle"
        return f"{held} at {at}."
    return f"Feed at {at}."


def day_lines(read):
    """The day as logged, one labeled line per kind. A kind this family never logs is left out."""
    totals, kinds = read["totals"], read["kinds"]
    today = read["date"] == read["today"]
    ongoing = today or read["date"] == LAST_24H  # A sleep with no end is still going.
    day = date.fromisoformat(read["today"] if read["date"] == LAST_24H else read["date"])

    def shows(kind):
        return kinds is None or kind in kinds

    lines = [
        ("Feeds", feeds_line(totals.get("feeding", {}), shows("feeding"))),
        ("Diapers", diapers_line(totals.get("diapers", {}), shows("diaper"))),
        ("Spit-up", spit_up_line(totals.get("spit_ups"))),
        ("Sleep", sleep_line(totals.get("sleep", {}), read["sleeping"], ongoing, day, shows("sleep"))),
        ("Latest", latest_line(read["latest"]) if today else None),
    ]
    return [(label, text) for label, text in lines if text]


def day_lead(read):
    name = read["name"]
    if read["date"] == LAST_24H:
        return f"Here are {name}'s last 24 hours."
    day = date.fromisoformat(read["date"])
    if read["date"] == read["today"]:
        return f"Here's {name}'s day so far today."
    yesterday = date.fromisoformat(read["today"]) - timedelta(days=1)
    return f"Here's how {name}'s day went {'yesterday, ' if day == yesterday else 'on '}{day:%B} {day.day}."


def human_numbers(text):
    """Model numbers as a person writes them: 'about 12 minutes', 'under 1 minute', '215 mL'."""
    def spoken(match, scale=1):
        said = minutes(float(match[1]) * scale)
        if said and HEDGED.search(match.string[max(0, match.start() - 15):match.start()]):
            return said.removeprefix("about ")  # "about 12.4 minutes" says "about" already.
        return said or match[0]

    text = DECIMAL_HOURS.sub(lambda match: spoken(match, 60), DECIMAL_MINUTES.sub(spoken, text))
    return OUNCES.sub(" oz", MILLILITERS.sub(" mL", text))


def sentences(text):
    pieces, start = [], 0
    for match in ENDING.finditer(text):
        # An abbreviation is a few letters: look back that far, not to the sentence's start, so this stays linear.
        if ABBREVIATION.search(text, max(start, match.start() - 12), match.start() + 1):
            continue
        pieces.append(text[start:match.end()].strip())
        start = match.end()
    pieces.append(text[start:].strip())
    return [piece for piece in pieces if piece]


def chunks(parts):
    """Sentences that belong together: a condition with its advice, and a follow-on with what it follows."""
    grouped = []
    for sentence in parts:
        if grouped and (CONTINUES.match(sentence) or CONDITION_ONLY.match(grouped[-1][-1])
                        or (THEN.match(sentence) and len(grouped[-1]) == 1)):
            grouped[-1].append(sentence)
        else:
            grouped.append([sentence])
    return grouped


def paragraphs(parts):
    """A lead, then paragraphs of at most two sentences, never parting a condition from its advice."""
    laid = []
    for index, chunk in enumerate(chunks(parts)):
        if index > 1 and len(laid[-1]) + len(chunk) <= 2:
            laid[-1].extend(chunk)
        else:
            laid.append(list(chunk))
    return [" ".join(paragraph) for paragraph in laid]


LIST_ITEM = re.compile(r"(?:- |(?:Step )?[0-9]+[.)] )")
TRAILING_REFS = re.compile(r"(?: ?\[S[0-9]+\])+$")


def prose_row(row):
    """A row of sentences that runs on into the next in the app's block: not a bullet, number, step or heading."""
    if not row or LIST_ITEM.match(row):
        return False
    end = row.rstrip()
    if end.endswith("]"):
        end = TRAILING_REFS.sub("", end[-200:])
    return end.rstrip("\"”’)").endswith((".", "!", "?"))


def split_rows(text):
    """Each row of three or more sentences as short paragraphs, the caveat alone at the end. Words unchanged."""
    out, block = [], []

    def flush():  # Prose rows with no blank line between are one block in the app (answerBlocks), so counted as one.
        parts = [part for row in block for part in sentences(row)]
        caveat = len(parts) > 1 and is_caveat(parts[-1])
        if caveat:
            parts = parts[:-1]
        if len(parts) >= 3:
            out.append("\n\n".join(paragraphs(parts)))
        elif block:
            out.append(" ".join(parts) if caveat else "\n".join(block))
        if caveat:
            out.append(f"\n{CAVEAT}")
        block.clear()

    for row in text.split("\n"):
        if prose_row(row):
            block.append(row)
            continue
        flush()
        if row and not row.startswith("- "):  # A heading or numbered item: its own row, as before.
            block.append(row)
            flush()
        else:
            out.append(row)
    flush()
    return re.sub(r"\n{3,}", "\n\n", "\n".join(out)).strip()


def is_caveat(sentence):
    return sentence.replace("'", "’") == CAVEAT


def joined(rows):
    """Bullets one under another, other rows as their own paragraphs."""
    text = ""
    for index, row in enumerate(rows):
        if index:
            text += "\n" if row.startswith("- ") and rows[index - 1].startswith("- ") else "\n\n"
        text += row
    return text


def words_of(row):
    """A row without its bullet mark or bold label. A label that says what to watch for is part of the words."""
    mark = NOTE_MARK.match(row)[0]
    return row.removeprefix(mark.split("**")[0] if HELP.search(mark) else mark)


def note(text):
    """One note as a bullet's words: one row, no bullet mark or bold label of its own, numbers as people say them."""
    text = words_of(" ".join(str(text).split()))
    return tidy(human_numbers(re.sub(r"\*\*([^*]+)\*\*", r"\1", text)))


def day_notes(notes):
    """The model's first notes for the listed day, cleaned, or None when they can't be shown: one too long, not text,
    or with a record ID or link."""
    if notes is None:
        notes = []
    if not isinstance(notes, list | tuple):
        return None
    notes = notes[:NOTE_LIMIT]  # Those past it aren't shown; the keep rule still saves care advice and sources.
    if any(not isinstance(item, str) or len(item) > NOTE_CHARS for item in notes):
        return None
    notes = [shown_words(item) for item in notes]
    if any(HIDDEN.search(item) for item in notes):
        return None
    cleaned = [note(no_asides(item)) for item in notes]
    return [item for item in dict.fromkeys(cleaned) if any(char.isalnum() for char in item) and not is_caveat(item)]


def shown_words(text):
    """The words as they'll be published, as answer_draft reads message: invisible characters and the provider's
    control marks go before any check reads a note."""
    from app.domains.baby.chat import strip_assistant_control_markers

    return strip_assistant_control_markers(normalize_text(text))


def no_asides(text):
    """Bracketed asides left out, so they can't cost the whole layout; one that gives care advice keeps its words."""
    return ASIDE.sub(lambda aside: aside[1] if ADVICE.search(aside[1]) and HELP.search(aside[1]) else "", text)


def care_words(sentence):
    """What a care sentence says: its words in order but the small ones, any word for her doctor as one."""
    text = DOCTOR.sub("doctor", REF.sub("", sentence)).lower().replace("’", "'").replace("n't", " not").replace("'re", " are")
    return tuple(word for word in re.findall(r"[^\W_]+(?:[.'][^\W_]+)*", text) if word not in SMALL_WORDS)


def recapped(sentence, notes):
    """Whether the notes already say most of this sentence: seven in ten of its words of three letters or more."""
    words = {word for word in care_words(sentence) if len(word) > 2}
    return len(words) > 2 and len(words & {word for item in notes for word in care_words(item)}) >= 0.7 * len(words)


def whole(sentence):
    """Whether a care sentence means the same alone: it points at no other words, and advice carries its condition."""
    return not LEANS.search(sentence) and bool(WHEN.search(sentence) or not (ADVICE.search(sentence) or EMERGENCY.search(sentence)))


def kept_sentences(text, notes):
    """Sentences of the model's answer to show as bullets under its notes, so the ones that name care or carry a source
    are never lost with it. None when one could lose what it's about: then the whole answer stays as written.

    A care sentence, in a note or not, is shown alone only when it's whole and nothing after it goes on from it.
    "Call 911 if you see any of these", "Call 911 right away" and one that introduces a list aren't. Only advice to ask
    a doctor may lean on what's above it: on the sentence before it (and the one before an "also"), which comes along
    unless the notes say it.
    A note covers a care sentence only by saying the same words in the same order, and a source by carrying its ref."""
    said = {care_words(sentence) for item in notes for sentence in sentences(item)}
    if any(EMERGENCY.search(sentence) and not whole(sentence) for item in notes for sentence in sentences(item)):
        return None
    cited = set(REF.findall(" ".join(notes)))
    parts = []  # Every sentence, and what its row is: "day" for the model's own totals, "list" or "prose".
    for row in filter(None, (row.strip() for row in text.split("\n"))):
        kind = "day" if DAY_ROW.match(row) else "prose" if prose_row(row) else "list"
        parts += [(sentence, kind) for sentence in sentences(words_of(row)) if not is_caveat(sentence)]
    kept = []
    for index, (sentence, kind) in enumerate(parts):
        care, uncited = HELP.search(sentence), set(REF.findall(sentence)) - cited
        if not care and not uncited:
            continue
        back = index - 1
        while back > 0 and LOGS_CANT_TELL.search(parts[back][0]) and not HELP.search(parts[back][0]):
            back -= 1
        end = back + 1
        while back > 0 and ALSO.search(parts[back][0]):  # "She also had a rash." is one of the things "those" are.
            back -= 1
        before = parts[max(back, 0):end]
        after, after_kind = parts[index + 1] if index + 1 < len(parts) else ("", "")
        if sentence.endswith(":") or GOES_ON.match(after) or kind == "prose" and after_kind == "list":
            return None
        covered = care_words(sentence) in said and not uncited
        if whole(sentence) or not care and not LEANS.search(sentence):
            shown = sentence
        elif care and not EMERGENCY.search(sentence) and before and all(
                row == "prose" and not LEANS.search(said_before) for said_before, row in [*before, ("", kind)]):
            missing = [said_before for said_before, _ in before if not recapped(said_before, notes)]
            if covered and missing and LEANS.search(sentence):
                return None
            shown = " ".join([*missing, sentence])
        else:
            return None
        if not covered:
            if kept and shown.startswith(kept[-1]):
                kept.pop()  # The sentence before it was kept too.
            kept.append(shown)
    return [item for item in dict.fromkeys(map(note, kept)) if item not in notes]


def bottle_mix(read, notes):
    """What the Feeds line leaves out: how many bottles were formula and how many breast milk, when there were both and
    no note says so."""
    if any("formula" in item.lower() and "breast milk" in item.lower() for item in notes):
        return []
    formula, milk = (read["totals"].get("feeding", {}).get(key) or 0 for key in ("formula_count", "breast_milk_count"))
    return [f"{plural(formula, 'formula bottle')} and {plural(milk, 'breast milk bottle')}."] if formula and milk else []


def day_answer(read, text, refs, notes=(), notices=()):
    """(plain, rich or None, the published words without the app's own rows: plain and marked), or None when a
    sentence that has to stay can't stand alone.

    The app's lead, the app's lines, each note as a bullet, any kept sentence of the answer, each of the server's
    notices as its own paragraph, word for word, then the caveat: the app reads the caveat only as the last row.
    """
    kept = kept_sentences(no_asides(text), notes)
    if kept is None:
        return None
    items = [f"- {item}" for item in (*bottle_mix(read, notes), *notes, *kept)]
    lead, lines = day_lead(read), [f"- **{label}**: {line}" for label, line in day_lines(read)]
    rows = [*lines, *items, *notices, CAVEAT]
    candidates = (joined([first, *rows]) for first in dict.fromkeys((lead, tidy(lead))))
    rich = next((candidate for candidate in candidates if parse_rich_answer(candidate, refs)), None)
    marked = rich or joined([lead, *rows])
    plain = plain_of(rich, refs) or unmarked(marked)
    # The app's own lines and the server's notices are left out of the checked words by what they are, in either form.
    own = {*lines, *(unmarked(line) for line in lines), *notices}
    return plain, rich, tuple("\n".join(row for row in published.split("\n") if row not in own) for published in (plain, marked))


def laid_out(text, refs):
    """(plain, rich or None, marked) for any other answer: human numbers, and long paragraphs split. None if unchanged."""
    split = split_rows(human_numbers(text))
    if split == text:
        return None
    rich = next((candidate for candidate in (split, tidy(split)) if parse_rich_answer(candidate, refs)), None)
    return plain_of(rich, refs) or unmarked(split), rich, rich or split


def tidy(text):
    """Symbols the app's grammar doesn't take, spelled out or left out: dashes, degrees, an emoji standing alone."""
    text = EMOJI.sub("", canonicalize_rich_draft(text)[0]) if text else text
    return re.sub(r" +([.,;!?])", r"\1", re.sub(r" {2,}", " ", text)).strip()


def unmarked(text):
    """Plain rows for when the app's grammar can't take the words: no bullet marks or label asterisks."""
    return re.sub(r"(?m)^- ", "", LABEL_MARKUP.sub(r"\1: ", text))


def name_words(text):
    """A name's or a text's words, read both ways punctuation reads: "Mary-Jane" is maryjane, mary and jane;
    "L.J.", "L. J." and "LJ" are lj. No possessives."""
    text = re.sub(r"['’]s\b", "", text.lower())
    words = set(re.sub(r"[^\w\s]", "", text).split()) | {word for word in re.split(r"\W+", text) if len(word) > 1}
    return words | {re.sub(r"\W", "", run) for run in re.findall(r"(?<!\w)\w(?:\W{1,3}\w(?!\w))+", text)}


def lays_out_day(question, read, text="", child_names=()):
    """Whether to list the day: a whole-day question, about the child the lines are for and no other of hers.

    Any word of another child's name in the question or answer declines it, even one this child's name shares, and
    so does a missing roster: child_names is every child this reader may see, never only the chosen one.
    """
    own = name_words(read["name"]) if read and isinstance(read["name"], str) else set()
    if not own or not child_names or ONE_FACT.search(question) or GIVING.search(question):
        return False  # No name to say, or no roster to check her siblings against.
    others = [name_words(" ".join(name.split())) if isinstance(name, str) else set() for name in child_names]
    if own not in others:
        return False  # Not a name she has now: renamed, or not hers.
    others.remove(own)
    said = name_words(f"{question} {text}")
    return not any(said & name for name in others)


def plain_of(rich, refs):
    parsed = parse_rich_answer(rich, refs) if rich else None
    return parsed.plain if parsed else None

"""Ask's answers laid out for a small phone, whatever the model wrote.

A day the model names is listed from the totals the app counted for that child, never from the model's numbers.
Any other long paragraph is split into a lead and short paragraphs, keeping every word.
"""

import math
import re
from datetime import date, datetime, timedelta

from app.domains.baby.ask_format import (
    CAVEAT,
    LABELS,
    STEP_LABEL,
    canonicalize_rich_draft,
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
# "These are just the entries in the app, so ...": it speaks of all the logs, which the app's lines now are. Nothing
# looser: "They're logged as green" and "Those are the entries where you noted mucus" speak of the sentence before.
ABOUT_THE_LOGS = re.compile(r"^(?:(?:These|Those|They)(?:['’]re| are)|(?:This|That|It)(?:['’]s| is)) (?:just|only) (?:the "
                            r"(?:entries|logs?)|what(?:['’]s| is| was) logged)(?: (?:in|from) the app)?(?:, so\b|[.!]|$)")

# A model sentence is left out only when all of it reads as plain facts about the listed day, each equal to the
# app's own total. Anything else in it, a word, a number word, a range, a date or a bare hour, keeps it.
TOKEN = re.compile(r"[0-9]+(?:\.[0-9]+)?(?::[0-9]{2})?|[a-z]+(?:-[a-z]+)*|'[a-z]+|\S")
COUNT = re.compile(r"[1-9][0-9]*")
DECIMAL = re.compile(r"[0-9]+(?:\.[0-9]+)?")
CLOCK = re.compile(r"(1[0-2]|[1-9]):([0-5][0-9]) ([ap])m")
# What a count counts, by the total that counts it; a phrase's last word may be plural.
NOUNS = {(*phrase[:-1], last): key for key, phrases in {
    ("feeding", "count"): "feed|feeding", ("feeding", "bottle_count"): "bottle",
    ("feeding", "formula_count"): "formula bottle|bottle of formula",
    ("feeding", "breast_milk_count"): "breast milk bottle|bottle of breast milk",
    ("feeding", "breast_count"): "breastfeed|breastfeeding|nursing|nursing session|breastfeeding session",
    ("diapers", "count"): "diaper|change|diaper change|nappy|nappies|nappy change",
    ("diapers", "pee"): "pee|wee|wet|wet diaper|pee diaper", ("diapers", "dry"): "dry|dry diaper",
    ("diapers", "poo"): "poo|poop|dirty|dirty diaper|poo diaper|poop diaper|poopy diaper",
    ("sleep", "sleeps"): "sleep|nap", ("spit_ups", "spit-ups"): "spit-up", ("spit_ups", "vomits"): "vomit",
}.items() for phrase in map(str.split, phrases.split("|")) for last in (phrase[-1], phrase[-1] + "s")}
# A bare count in these gives way to the app's even when it differs; any other noun ("naps", "changes") only when equal.
BARE = {(*phrase[:-1], last) for phrase in map(str.split, "feed|feeding|bottle|breastfeed|diaper|diaper change|wet|"
        "wet diaper|pee|pee diaper|poo|poop|dirty|dirty diaper|poo diaper|poop diaper|poopy diaper|sleep".split("|"))
        for last in (phrase[-1], phrase[-1] + "s")}
NUMBER_WORDS = dict(zip("one two three four five six seven eight nine ten eleven twelve".split(), map(str, range(1, 13)),
                        strict=True))
UNITS = {"ml": "ml", "mls": "ml", "oz": "oz", "ounce": "oz", "ounces": "oz"}
HOURS, MINUTES = {"hour", "hours", "hr", "hrs"}, {"minute", "minutes", "min", "mins"}
# What a verb or a line's label counts with "times"; its group says what its durations are.
VERB_COUNTS = {"fed": ("feeding", "count"), "nursed": ("feeding", "breast_count"), "breastfed": ("feeding", "breast_count"),
               "slept": ("sleep", "sleeps"), "napped": ("sleep", "sleeps"), "spit-up": ("spit_ups", "spit-ups"),
               "feeds": ("feeding", "count"), "diapers": ("diapers", "count"), "sleep": ("sleep", "sleeps")}
SPANS = {"feeding": ("feeding", "breast_minutes"), "sleep": ("sleep", "total_minutes")}
SPAN_WORDS = {("nursing",): "feeding", ("of", "nursing"): "feeding", ("breastfeeding",): "feeding",
              ("of", "breastfeeding"): "feeding", ("of", "sleep"): "sleep", ("asleep",): "sleep"}
BOTTLES = {("feeding", name) for name in ("count", "bottle_count", "formula_count", "breast_milk_count")}
TIMED = {("feeding", "count"), ("feeding", "breast_count"), ("sleep", "sleeps")}  # Counts a duration can total.
COUNTED = {phrase[0] for phrase in NOUNS} | {"times", "time"} | set(UNITS) | HOURS | MINUTES  # What a number word counts.
SLEEP_WORDS = {"sleep", "sleeps", "slept", "sleeping", "asleep", "nap", "naps", "napped", "napping"}
UNIT_LIMIT = 200  # A repeat is short: a longer unit isn't read.
COUNTS = {"count", "tally"}  # A tally is a count whose noun may mean something else: it must equal the app's.
ACTIONS = {"fed", "slept", "napped", "nursed", "breastfed", "spit-up"}  # Verbs that say nothing without a number after.
VERBS = {tuple(phrase.split()) for phrase in
         "had|has had|fed|slept|napped|nursed|breastfed|spit-up|is|'s|has been|'s been".split("|")}
FILLER = {tuple(phrase.split()) for phrase in (
    ",|;|:|(|)|and|plus|with|including|about|around|now|total|altogether|logged|recorded|in all|in total|a total of|"
    "was logged|were logged|was recorded|were recorded|there were|there was|there have been|you logged|you 've logged|"
    "you have logged|the app shows|the log shows|the app log shows|'s app log shows|'s log shows").split("|")}
ATTACHED = {tuple(phrase.split()) for phrase in ("totaling", "totalling", "totaled", "for a total of", "adding up to")}
SINCE = {("asleep", "since"), ("still", "asleep", "since"), ("asleep", "now", "since"), ("asleep", "now", ",", "since")}
LONGEST = {(*her, "longest", *what, *was) for her in ((), ("the",), ("her",)) for what in ((), ("sleep",), ("nap",), ("stretch",))
           for was in ((), ("was",), ("of",), ("at",), ("lasting",))}
LINE_LABELS = {"feeding": "Feeds", "diapers": "Diapers", "sleep": "Sleep", "spit_ups": "Spit-up"}
# An opening that only introduces: "Here's what's going on with Juniper today."
INTRODUCING = frozenset("""here here's heres this is was what what's whats how how's hows going on with went goes go look
quick a an the at her his their she he day days summary recap overview update of for it it's its let's take last past 24
hours""".split())
MONTHS = "january february march april may june july august september october november december".split()
WEEKDAYS = "monday tuesday wednesday thursday friday saturday sunday".split()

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


def paragraphs(parts, lead=True):
    """A lead if it has one, then paragraphs of at most two sentences, never parting a condition from its advice."""
    laid = []
    for index, chunk in enumerate(chunks(parts)):
        if index > lead and len(laid[-1]) + len(chunk) <= 2:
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


def split_rows(text, lead=True):
    """Each row of three or more sentences as short paragraphs, the caveat alone at the end. Words unchanged."""
    out, block = [], []

    def flush():  # Prose rows with no blank line between are one block in the app (answerBlocks), so counted as one.
        parts = [part for row in block for part in sentences(row)]
        caveat = len(parts) > 1 and is_caveat(parts[-1])
        if caveat:
            parts = parts[:-1]
        if len(parts) >= 3:
            out.append("\n\n".join(paragraphs(parts, lead)))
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


def tokens(text):
    text = LABEL_MARKUP.sub(r"\1: ", STEP_LABEL.sub("", text.removeprefix("- ")))
    text = re.sub(r" ?\[S[0-9]+\]", "", text).lower().replace("’", "'")
    text = re.sub(r"(?<=[0-9]),(?=[0-9]{3}\b)", "", re.sub(r"\b([ap])\.m\.?", r"\1m", text))
    words = TOKEN.findall(re.sub(r"\bbreast-?milk\b", "breast milk", re.sub(r"\bspit (?=ups?\b)", "spit-", text)))
    # "Five diapers", "two times", "three ounces": a number word before what it counts is that number.
    return [NUMBER_WORDS[word] if word in NUMBER_WORDS and nxt in COUNTED else word
            for word, nxt in zip(words, [*words[1:], ""], strict=True)]


def day_phrases(read):
    """The ways a sentence names the listed day: "yesterday", "on Monday, March 3", "in the last 24 hours"."""
    if read["date"] == LAST_24H:
        return {(*lead, *the, when, *span) for lead in ((), ("in",), ("over",), ("during",), ("for",)) for the in ((), ("the",))
                for when in ("last", "past") for span in (("24", "hours"), ("day",))}
    day = date.fromisoformat(read["date"])
    names = {(WEEKDAYS[day.weekday()],), *((MONTHS[day.month - 1], str(day.day), *th) for th in ((), ("st",), ("nd",), ("rd",), ("th",)))}
    if read["date"] == read["today"]:
        names |= {("today",), ("so", "far", "today"), ("so", "far")}
    elif day == date.fromisoformat(read["today"]) - timedelta(days=1):
        names.add(("yesterday",))
    return names | {("on", *name) for name in names}


def index(phrases):
    """Phrases by their first word, longest first, so a lookup reads only those that could start there."""
    by_first = {}
    for phrase in sorted(phrases, key=len, reverse=True):
        by_first.setdefault(phrase[0], []).append(phrase)
    return by_first


def longest(words, at, phrases):
    """Where the longest of these indexed phrases ends if one starts at `at`, else None."""
    for phrase in phrases.get(words[at], ()) if at < len(words) else ():
        if tuple(words[at:at + len(phrase)]) == phrase:
            return at + len(phrase)
    return None


NOUN_INDEX, VERB_INDEX, SINCE_INDEX, LONGEST_INDEX = index(NOUNS), index(VERBS), index(SINCE), index(LONGEST)
SPAN_INDEX, ATTACHED_INDEX = index(SPAN_WORDS), index(ATTACHED)


def noun(words, at):
    """(where it ends, the total it counts, whether a bare count of it gives way) for a noun at `at`."""
    end = longest(words, at, NOUN_INDEX)
    return end and (end, NOUNS[tuple(words[at:end])], tuple(words[at:end]) in BARE)


def quantity(words, at):
    """(where it ends, "amount" or "span", value): "215 mL", "38 minutes", "10 hours and 12 minutes", "under 1 minute".

    "About 10 hours" and "around 40 minutes" are ("about", 60 or 10, minutes): totals that round to that hour or ten.
    """
    if words[at:at + 3] == ["under", "1", "minute"]:
        return at + 3, "span", "under"
    leading = words[at:at + 1] in (["about"], ["around"])
    at, about = at + leading, leading or at and words[at - 1] in ("about", "around")
    unit = words[at + 1] if at + 1 < len(words) and DECIMAL.fullmatch(words[at]) else None
    if unit in UNITS:
        return at + 2, "amount", (float(words[at]), UNITS[unit])
    if unit not in MINUTES | HOURS:
        return None
    value, rest = float(words[at]) * (60 if unit in HOURS else 1), at + 2 + (words[at + 2:at + 3] == ["and"])
    if unit in HOURS and rest + 1 < len(words) and DECIMAL.fullmatch(words[rest]) and words[rest + 1] in MINUTES:
        return rest + 2, "span", value + float(words[rest])
    step = (60 if unit in HOURS else 10) if about and value > 0 and value % (60 if unit in HOURS else 10) == 0 else None
    return at + 2, "span", ("about", step, value) if step else value


def from_bottles(words, at):
    """(where it ends, its fact) for "from bottles", "from 5 bottles" or "by bottle" after an amount, else (at, None)."""
    counted = words[at:at + 1] in (["from"], ["by"]) and at + 1 < len(words) and COUNT.fullmatch(words[at + 1])
    got = words[at:at + 1] in (["from"], ["by"]) and noun(words, at + 1 + bool(counted))
    if not got or got[1] not in BOTTLES - {("feeding", "count")}:
        return at, None
    return got[0], ("count", got[1], int(words[at + 1])) if counted else ("every", got[1], None)


def clock_at(words, at):
    """Minutes past midnight for "11:43 am" at `at`, else None."""
    time = CLOCK.fullmatch(" ".join(words[at:at + 2]))
    return time and int(time[1]) % 12 * 60 + int(time[2]) + 720 * (time[3] == "p")


def context(read):
    """What every unit of one answer is read against, worked out once."""
    days, subject = day_phrases(read), tuple(tokens(read["name"] or "")) or ("she",)
    name = re.escape(" ".join(subject))
    # The one sentence about the latest feed that is read: all of it, against the Latest line.
    latest = re.compile(rf"(?:(?:(?:her|his|the|{name} 's) )?(?:latest|last|most recent) feed(?:ing)? was|(?:she|he|{name}) "
                        rf"last fed) at (?P<at>{CLOCK.pattern})(?: ,)?(?: on (?:the )?(?P<side>left|right)(?: breast| side)?)?"
                        r"(?: ,)?(?: for (?P<took>under 1 minute|(?:about |around )?[0-9]+ (?:minutes?|hours?)))?(?: [.!])?")
    return {"days": days, "stops": index(FILLER | days), "subjects": index({("she",), ("he",), ("baby",), ("the", "baby"), subject}),
            "latest": latest, "lines": dict(day_lines(read)), "name": set(subject)}


def acted(words, at, said):
    """Where a fact starts after a verb, or None: an action ("fed", "slept") reads only with a count or a length after it."""
    at += words[at:at + 1] == ["for"]  # "slept for 3 hours"; never "3 naps for 1 hour", which may be each.
    counted = at + (words[at:at + 1] in (["about"], ["around"]))
    times = counted + 1 < len(words) and COUNT.fullmatch(words[counted]) and words[counted + 1] in ("times", "time")
    got = quantity(words, at)
    if said in ACTIONS and not times and not (got and said != "spit-up" and (got[1] == "span" or said == "fed")):
        return None  # "She had 5 feeds and spit up", "spit up 60 mL": nothing a line says.
    return at


def latest_repeats(unit, read, known):
    """Whether the unit is the Latest line in words: when, and the side and length if it says them, all as logged."""
    feed, match = read["latest"], len(unit) <= UNIT_LIMIT and known["latest"].fullmatch(" ".join(tokens(unit)))
    if not (match and feed and feed.get("at") and known["lines"].get("Latest")):
        return False
    moment, said = datetime.fromisoformat(str(feed["at"])), match["at"].split()
    if clock_at(said, 0) != moment.hour * 60 + moment.minute:
        return False
    if match["side"] and not (feed.get("method") == "breast" and feed.get("side") == match["side"]):
        return False
    took = None if feed.get("method") != "breast" or feed.get("state") in ("unknown_end", "running") else number(feed.get("duration_minutes"))
    got = match["took"] and quantity(match["took"].split(), 0)
    return not match["took"] or bool(got and took is not None and span_holds(took, got[2]))


def facts(unit, read, known=None):
    """What a sentence says, as (kind, total, value) facts, if all of it reads as plain facts about the listed day.

    None when any of it doesn't: another word, a range, a date, a bare hour, a question, or more than a repeat's length.
    """
    if len(unit) > UNIT_LIMIT:
        return None
    known = known or context(read)
    words = tokens(unit)
    words = words[:-1] if words[-1:] in (["."], ["!"]) else words
    verb = VERB_COUNTS.get(words[0]) if words[1:2] == [":"] and words[0] in ("feeds", "diapers", "sleep", "spit-up") else None
    at, found, said = 2 if verb else 0, [], None

    while at < len(words):
        if end := longest(words, at, known["stops"]):
            at = end
        elif end := longest(words, at, known["subjects"]):
            if not (end := longest(words, end, VERB_INDEX)) or (at := acted(words, end, words[end - 1])) is None:
                return None  # "Juniper is 3 months": no verb a fact goes with.
            verb, said = VERB_COUNTS.get(words[end - 1]), words[end - 1]
        elif at and (end := longest(words, at, VERB_INDEX)):  # "... and slept 3 hours": the same subject.
            if (at := acted(words, end, words[end - 1])) is None:
                return None
            verb, said = VERB_COUNTS.get(words[end - 1]), words[end - 1]
        elif (end := longest(words, at, SINCE_INDEX)) and (minute := clock_at(words, end)) is not None:
            at = end + 2
            found.append(("since", ("sleep", "since"), minute))
        elif (end := longest(words, at, LONGEST_INDEX)) and (got := quantity(words, end)) and got[1] == "span":
            at = got[0]
            found.append(("span", ("sleep", "longest_minutes"), got[2]))
        elif words[at] in ("no", "0") and (got := noun(words, at + 1)):
            at = got[0]
            found.append(("absent", got[1], 0))
        elif got := quantity(words, at):
            at, kind, value = got
            before = found[-1][1] if found else verb
            timed = found[-1][1] if found and found[-1][0] in COUNTS and found[-1][1] in TIMED else None
            end = longest(words, at, SPAN_INDEX)  # "38 minutes nursing", "2 hours of sleep".
            measure, at = (SPAN_WORDS[tuple(words[at:end])], end) if end else (None, at)
            bound = None
            if words[at:at + 1] in (["in"], ["over"], ["across"]) and COUNT.fullmatch(words[min(at + 1, len(words) - 1)]):
                if not (bound := noun(words, at + 2)):
                    return None
                found.append(("count", bound[1], int(words[at + 1])))  # "140 mL in 3 bottles": the count is a fact too.
                at = bound[0]
            # A duration's total: its own words, its count, the verb or label, or the count right before it.
            key = ("feeding", "bottle") if kind == "amount" else (
                SPANS.get(measure) or (bound and SPANS.get(bound[1][0])) or (verb and SPANS.get(verb[0])) or (timed and SPANS[timed[0]]))
            if not key or bound and bound[1] not in (BOTTLES if kind == "amount" else TIMED):
                return None
            at, source = from_bottles(words, at) if kind == "amount" and not bound else (at, None)
            # An amount alone is the bottles' only next to feeds or bottles: never "2 spit-ups, 60 mL" or "nursed 60 mL".
            if kind == "amount" and not (bound or source) and (
                    said in ACTIONS - {"fed"} or before not in BOTTLES | {None, ("feeding", "bottle")}):
                return None
            found += [(kind, key, value), *filter(None, [source])]
        elif COUNT.fullmatch(words[at]) and (got := noun(words, at + 1) or (
                words[at + 1:at + 2] in (["times"], ["time"]) and verb and (at + 2, verb, said == "fed"))):
            end, key, bare = got
            found.append(("count" if bare else "tally", key, int(words[at])))
            verb = None  # What follows is about this count, not the verb before it.
            at = longest(words, end, ATTACHED_INDEX) or end
            if at != end:  # "5 bottles totaling 420 mL", "3 nursing sessions totaling about 12 minutes".
                attached = quantity(words, at)
                total = attached and (("feeding", "bottle") if attached[1] == "amount" and key in BOTTLES
                                      else SPANS[key[0]] if attached[1] == "span" and key in TIMED else None)
                if not total:
                    return None
                at, source = from_bottles(words, attached[0]) if attached[1] == "amount" else (attached[0], None)
                found += [(attached[1], total, attached[2]), *filter(None, [source])]
        elif found and found[-1][0] in COUNTS and found[-1][1] == ("diapers", "count") and (
                words[at:at + 4] == ["both", "pee", "and", "poo"] or words[at:at + 3] == ["pee", "and", "poo"]):
            at += 4 if words[at] == "both" else 3  # "1 change, with both pee and poo": each was both.
            found += [("count", ("diapers", "pee"), found[-1][2]), ("count", ("diapers", "poo"), found[-1][2])]
        elif words[at] == "all" and found and found[-1][0] in COUNTS and found[-1][1] == ("diapers", "count") and (
                got := noun(words, at + 1)) and got[1][0] == "diapers" != got[1][1] != "count":  # "3 changes, all poo".
            at = got[0]
            found.append(("all", got[1], found[-1][2]))
        else:
            return None
    if any(fact[1] == ("sleep", "longest_minutes") for fact in found) and not SLEEP_WORDS & set(words):
        return None  # "The longest was 3 hours": of what, only a sleep word says.
    return found or None


def stated(read, key):
    """What the app's lines say for one total, or None when no line says it."""
    group, name = key
    data = read["totals"].get(group) or {}
    if name == "since":  # A sleep still going that began today.
        start = read["sleeping"] and datetime.fromisoformat(read["sleeping"][-1])
        ongoing = read["date"] in (read["today"], LAST_24H) and start and start.date().isoformat() == read["today"]
        return start.hour * 60 + start.minute if ongoing else None
    if name == "bottle":
        return (data.get("bottle_ml", 0), data.get("bottle_oz", 0)) if data.get("bottle_ml") or data.get("bottle_oz") else None
    value = data.get("count", 0) - data.get("vomits", 0) if name == "spit-ups" else data.get(name, 0)
    if name in ("formula_count", "breast_milk_count") and value != data.get("bottle_count"):
        return None  # Only "8 formula bottles" says how many were formula.
    return None if name == "longest_minutes" and data.get("sleeps", 0) < 2 else value or None


def span_holds(have, value):
    if value == "under":
        return 0 < have < 1
    if isinstance(value, tuple):  # "About 10 hours": the total rounds to that hour.
        return have >= 1 and js_round(have / value[1]) * value[1] == value[2]
    return have >= 1 and js_round(have) == value


def holds(fact, read, known=None):
    """Whether one fact is what the app's own lines say."""
    kind, key, value = fact
    if kind == "absent":  # "No sleep was logged" only beside "Sleep: Nothing logged.", which none of that kind makes.
        return (known or context(read))["lines"].get(LINE_LABELS[key[0]]) == "Nothing logged."
    if (have := stated(read, key)) is None:
        return False
    if kind == "every":  # "from formula bottles": a line says every bottle was that.
        return True
    if kind == "all":  # "all poo": every change was poo, and none was anything else.
        diapers = read["totals"].get("diapers") or {}
        return have == value and not any(diapers.get(name, 0) for name in ("pee", "poo", "dry") if name != key[1])
    if kind == "amount":
        (said, unit), (ml, oz) = value, have
        return abs(said - (ml + oz * OZ_TO_ML if unit == "ml" else oz + ml / OZ_TO_ML)) < (0.5 if unit == "ml" else 0.05)
    if kind == "span":
        return span_holds(have, value)
    return have == value


def repeats(unit, read, known=None):
    """Whether the unit only says what the app's lines say: all of it read, every fact equal to the app's own total.

    One bare count of a feed, bottle, breastfeed, diaper, change of diaper, pee, poo or sleep gives way to the line
    even when it differs: one total, the true one. When unsure, it stays: a repeat is harmless, a lost fact is not.
    """
    known = known or context(read)
    if latest_repeats(unit, read, known):
        return True
    found = facts(unit, read, known)
    if found and len(found) == 1 and found[0][0] == "count" and stated(read, found[0][1]) is not None:
        return True
    return bool(found) and all(holds(fact, read, known) for fact in found)


def introduces_only(unit, read, known=None):
    """An opening that says nothing: "Here's what's going on with Juniper today." The app's own lead says it."""
    known = known or context(read)
    days = {word for phrase in known["days"] for word in phrase}
    words = {re.sub(r"['’]s$", "", word) for word in re.findall(r"[\w'’-]+", unit.lower().replace("’", "'"))}
    return bool(words) and words <= INTRODUCING | days | known["name"]


def without_repeats(text, read):
    """The model's units (sentences and bullets), less the repeats it opens with.

    Repeats go only from the start, while each unit says nothing but what the app's lines say; the first that says
    more ends it, and it and everything after it stay word for word, repeats included. The repeat right before it
    stays with it, so nothing kept points at a sentence that's gone: "She had 2 spit-ups. One had blood in it."
    """
    known, units = context(read), []
    for row in text.split("\n"):
        if row.startswith("- "):
            units.append(row)
        elif row:
            units.extend(sentence for sentence in sentences(row) if not is_caveat(sentence))
    start, last = 0, None
    for index, unit in enumerate(units):
        if repeats(unit, read, known):
            last = index
        elif index or not introduces_only(unit, read, known):  # The opening that only introduces never comes back.
            break
        start = index + 1
    if last is not None and start < len(units) and not ABOUT_THE_LOGS.match(units[start]):
        start = last
    return [relabeled(unit, known["lines"]) for unit in units[start:]]


def relabeled(unit, listed):
    """A kept bullet names its kind in plain words, not as a second Feeds line: "- Diapers - Your note mentions blood."."""
    match = LABEL_MARKUP.match(unit.removeprefix("- ")) if unit.startswith("- ") else None
    return f"- {match[1]} - {unit[2 + match.end():]}" if match and match[1] in listed else unit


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


def day_answer(read, text, refs):
    """(plain, rich or None, the published words without the app's lines: plain and marked).

    The app's lead, the app's lines, the model's other words in order, the caveat.
    """
    rest = []  # Prose units run on together, as one row; each bullet is its own.
    for unit in without_repeats(human_numbers(text), read):
        if rest and not unit.startswith("- ") and not rest[-1][0].startswith("- "):
            rest[-1].append(unit)
        else:
            rest.append([unit])
    rest = joined([run[0] if run[0].startswith("- ") else split_rows(" ".join(run), lead=False) for run in rest])
    lead, lines = day_lead(read), [f"- **{label}**: {line}" for label, line in day_lines(read)]
    candidates = (joined([first, *lines, *filter(None, [then]), CAVEAT])  # As written, then tidied.
                  for first, then in dict.fromkeys(((lead, rest), (tidy(lead), tidy(rest)))))
    rich = next((candidate for candidate in candidates if parse_rich_answer(candidate, refs)), None)
    marked = rich or joined([lead, *lines, *filter(None, [rest]), CAVEAT])
    plain = plain_of(rich, refs) or unmarked(marked)
    # The app's own lines are left out of the checked words by what they are, in either form.
    own = {*lines, *(unmarked(line) for line in lines)}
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

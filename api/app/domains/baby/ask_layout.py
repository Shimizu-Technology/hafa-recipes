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

# A model sentence the app's lines already say: every word plain counting language. One other word keeps it.
COUNTING = frozenset("""
she her he him his they them their baby had has have was were is are logged recorded totaling totalling totaled total including
included and also too or with no none nothing in all of for at on the a an about longest stretch across there to from
added adding came app log logs entries entry shows still now both side sides been yet times
ml oz milliliter milliliters millilitre millilitres ounce ounces minute minutes min mins hour hours hr hrs am pm
""".split())
# Which line a care word is about. A clause with none of them is about the one before it.
KIND_WORDS = {kind: frozenset(words.split()) for kind, words in {
    "feeding": "feed feeds feeding feedings fed bottle bottles breastfeed breastfeeds breastfeeding nursing nursed session "
               "sessions formula milk breast breast-milk breastmilk left right",
    "diaper": "diaper diapers nappy nappies change changes pee pees poo poos poop poops wee wet dirty dry",
    "sleep": "sleep sleeps slept nap naps asleep",
    "spit_up": "spit-up spit-ups vomit vomits",
}.items()}
# What a care word says beyond its kind, and how its kind's line says it: "formula" needs "formula" in the Feeds line.
CONTENT = {word: tuple(alternatives.split("|")) for words, alternatives in (
    ("bottle bottles", "bottle"), ("formula", "formula"), ("milk", "milk"), ("breast-milk breastmilk", "breast milk"),
    ("breast", "breast"), ("breastfeed breastfeeds breastfeeding nursing nursed", "breast|nursing"),
    ("left", "left"), ("right", "right"), ("pee pees wee wet", "pee"), ("poo poos poop poops dirty", "poo"), ("dry", "dry"),
    ("vomit vomits", "vomit"), ("asleep", "asleep"), ("side sides", "side"),
) for word in words.split()}
# Whole amounts and durations, read the same way on both sides: "3 hours" is not "3 hours 5 minutes".
QUANTITY = re.compile(
    r"(?P<under>under )?(?:(?P<h>[0-9]+(?:\.[0-9]+)?) ?(?:hours?|hrs?)\b(?: (?:and )?(?P<hm>[0-9]+(?:\.[0-9]+)?) ?"
    r"(?:minutes?|mins?)\b)?|(?P<m>[0-9]+(?:\.[0-9]+)?) ?(?:minutes?|mins?)\b|(?P<v>[0-9]+(?:\.[0-9]+)?) ?(?P<unit>ml|oz)\b)"
)
UNIT_WORDS = frozenset("ml oz milliliter milliliters millilitre millilitres ounce ounces minute minutes min mins hour hours "
                       "hr hrs".split())
# The thing a count counts, as the lines name it: "5 bottles" must be "5 ... bottles" in the line.
NOUNS = {word: noun for words, noun in (
    ("feed feeds feeding feedings", "feed"), ("bottle bottles", "bottle"),
    ("breastfeed breastfeeds nursing nursings session sessions", "breastfeed"),
    ("diaper diapers nappy nappies change changes", "change"), ("pee pees wee wet", "pee"),
    ("poo poos poop poops dirty", "poo"), ("dry", "dry"), ("sleep sleeps nap naps", "sleep"),
    ("spit-up spit-ups", "spit-up"), ("vomit vomits", "vomit"),
) for word in words.split()}
# An opening that only introduces: "Here's what's going on with Juniper today."
INTRODUCING = frozenset("""here here's heres this is was what what's whats how how's hows going on with went goes go look
quick a an the at her his their she he day days summary recap overview update of for it it's its let's take""".split())
LABEL_KINDS = {"Feeds": "feeding", "Latest": "feeding", "Diapers": "diaper", "Sleep": "sleep", "Spit-up": "spit_up"}
MONTHS = "january february march april may june july august september october november december".split()
WEEKDAYS = "monday tuesday wednesday thursday friday saturday sunday".split()
DATE = re.compile(r"\b(" + "|".join(MONTHS) + r") ([0-9]{1,2})(?:st|nd|rd|th)?\b")
ABSENT = frozenset("no none nothing zero 0".split())
AMOUNT = re.compile(r"(?<![0-9.,])([0-9][0-9,]*(?:\.[0-9]+)?) ?(ml|oz|min(?:ute)?s?|h(?:ou)?rs?)\b")
CLAUSE = re.compile(r"[,:](?![0-9])|[;()]|\b(?:and|but|while|plus)\b")
NUMBER_WORDS = frozenset("zero one two three four five six seven eight nine ten eleven twelve".split())
NUMBER_WORDS_VALUE = {word: str(value) for value, word in enumerate(
    "zero one two three four five six seven eight nine ten eleven twelve".split())}
ALL_KIND_WORDS = frozenset().union(*KIND_WORDS.values())
TIME = re.compile(r"\b(?P<hour>[0-9]{1,2})(?::(?P<minute>[0-9]{2}))?(?: ?(?P<half>[ap])m\b|(?<=:[0-9]{2}))")
WORDS = re.compile(r"[0-9][0-9.,:]*(?:st|nd|rd|th)?|[^\W\d_]+(?:[-'’][^\W\d_]+)*")
NUMBER = re.compile(r"[0-9][0-9.,:]*(?:st|nd|rd|th)?")
# "That's a reason to call her doctor" keeps the sentence it points back to.
POINTS_BACK = re.compile(r"^(?:This|That|These|Those|It|They|Which)\b")
# Advice: never the answer's lead, and it keeps a count it points back to.
ADVICE = re.compile(r"\b(?:if|when|unless|call|contact|doctor|pediatrician|seek|911|emergency|urgent|should)\b", re.I)

# The numbers a person writes, as the app writes them.
# A grouped number ("1,234.5 minutes") is left as written.
# The end of a range ("1.5-2.5 hours", "1.5 to 2.5 hours") stays as written: "2 hours 30 minutes" would break it.
NOT_IN_RANGE = r"(?<![0-9.,])(?<![0-9][-–—])(?<![0-9] [-–—])(?<![0-9][-–—] )(?<![0-9] [-–—] )(?<![0-9] (?:to|or) )(?<![0-9] and )"
DECIMAL_MINUTES = re.compile(NOT_IN_RANGE + r"([0-9]+\.[0-9]+) ?(?:minutes?|mins?)\b", re.I)
DECIMAL_HOURS = re.compile(NOT_IN_RANGE + r"([0-9]+\.[0-9]+) ?(?:hours?|hrs?)\b", re.I)
MILLILITERS = re.compile(r"(?<=[0-9]) ?(?:milliliters?|millilitres?|mls?)\b", re.I)
OUNCES = re.compile(r"(?<=[0-9]) ?(?:ounces?|ozs)\b", re.I)
EMOJI = re.compile(r"[\u2600-\u27bf\u2b00-\u2bff\U0001f000-\U0001faff]")

# Questions answered as they are today: one fact or time, a span of days, or how much to give.
# "The last 24 hours", "the last day" and "last night" are summaries; "when was the last feed" is one fact.
ONE_FACT = re.compile(r"\b(?:how (?:many|much|long|often)|what times?|when|last(?! (?:24 hours|twenty-four hours|day|night)\b)|latest|"
                      r"first|weeks?|months?|days)\b", re.I)
GIVING = re.compile(r"\b(?:give|giving|feed (?:her|him|them)|take|taking|offer|dose\w*|dosage|should)\b", re.I)


def remember_day(tools, *, child, name, day, today, totals, sleeping, kinds, latest):
    """What day_log (a date) or care_stats (LAST_24H) read for one child, kept for listing it. None is the model's."""
    tools.days = getattr(tools, "days", [])
    tools.days.append({
        "child": child, "name": name, "date": day if day == LAST_24H else day.isoformat(), "today": today.isoformat(),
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
    count, pee, poo, dry = (diapers.get(key, 0) for key in ("count", "pee", "poo", "dry"))
    if not count:
        return "Nothing logged." if shows else None
    if count == 1:
        kind = "pee and poo" if pee and poo else "pee" if pee else "poo" if poo else "dry" if dry else None
        return f"1 change, {kind}." if kind else "1 change."
    both = pee + poo + dry - count  # Never more than the diapers with both: one with no type counts in neither.
    parts = [f"{pee} pee" if pee else "", f"{poo} poo" if poo else ""]
    words = " and ".join(part for part in parts if part)
    if both > 0 and pee and poo:
        words += f" ({both} with both)"
    if dry:
        words = f"{words}, {dry} dry" if words else f"{dry} dry"
    return f"{count} changes{', ' + words if words else ''}."


def sleep_line(sleep, sleeping, today, shows):
    sleeps = sleep.get("sleeps", 0)
    parts = []
    if sleeps:
        longest = minutes(sleep.get("longest_minutes", 0)) if sleeps > 1 else None
        parts.append(f"{minutes(sleep.get('total_minutes', 0)) or 'no time'} over {plural(sleeps, 'sleep')}"
                     + (f", longest {longest}" if longest else ""))
    if sleeping:
        start = clock(sleeping[-1])
        parts.append(f"asleep since {start}" if today else f"a sleep from {start} with no end logged")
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


def latest_line(feed):
    if not feed or not feed.get("at"):
        return None
    at, method = clock(feed["at"]), feed.get("method")
    if method == "breast":
        side = {"left": "Left breast", "right": "Right breast", "both": "Both sides"}.get(feed.get("side"), "Breastfeed")
        if feed.get("state") == "running":
            return f"{side}, started at {at} and still going."
        took = minutes(feed.get("duration_minutes")) if isinstance(feed.get("duration_minutes"), int | float) else None
        return f"{side}{' for ' + took if took else ''} at {at}."
    if method == "bottle":
        value = feed.get("amount")
        unit = "oz" if feed.get("unit") == "oz" else "mL"
        held = f"{amount(value, unit, True)} bottle" if isinstance(value, int | float) and value > 0 else "Bottle"
        return f"{held} at {at}."
    return f"Feed at {at}."


def day_lines(read):
    """The day as logged, one labeled line per kind. A kind this family never logs is left out."""
    totals, kinds = read["totals"], read["kinds"]
    today = read["date"] == read["today"]
    ongoing = today or read["date"] == LAST_24H  # A sleep with no end is still going.

    def shows(kind):
        return kinds is None or kind in kinds

    lines = [
        ("Feeds", feeds_line(totals.get("feeding", {}), shows("feeding"))),
        ("Diapers", diapers_line(totals.get("diapers", {}), shows("diaper"))),
        ("Spit-up", spit_up_line(totals.get("spit_ups"))),
        ("Sleep", sleep_line(totals.get("sleep", {}), read["sleeping"], ongoing, shows("sleep"))),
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
    def spoken(match):
        return minutes(float(match[1])) or match[0]

    text = DECIMAL_MINUTES.sub(spoken, text)
    text = DECIMAL_HOURS.sub(lambda match: minutes(float(match[1]) * 60) or match[0], text)
    return OUNCES.sub(" oz", MILLILITERS.sub(" mL", text))


def sentences(text):
    pieces, start = [], 0
    for match in ENDING.finditer(text):
        if ABBREVIATION.search(text[start:match.start() + 1]):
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


def app_facts(read):
    """What the app's lines say for this read, by kind, and the day words that name the day it lists."""
    lines = {}
    for label, line in day_lines(read):
        lines.setdefault(LABEL_KINDS[label], []).append(line.lower().replace(",", ""))
    days = set()
    if read["date"] != LAST_24H:
        day = date.fromisoformat(read["date"])
        days.add(WEEKDAYS[day.weekday()])
        if read["date"] == read["today"]:
            days |= {"today", "so", "far"}
        elif day == date.fromisoformat(read["today"]) - timedelta(days=1):
            days.add("yesterday")
    return lines, days


def clock_minutes(match):
    hour, minute, half = int(match["hour"]), int(match["minute"] or 0), match["half"]
    return (hour % 12 + (12 if half == "p" else 0) if half else hour) * 60 + minute


def quantities(text):
    """Each amount ("ml"/"oz") and duration in minutes ("min", or "under" for "under 1 minute"), and the text without them."""
    found = []
    for match in QUANTITY.finditer(text):
        if match["unit"]:
            found.append((match["unit"], float(match["v"])))
        else:
            value = float(match["h"]) * 60 + float(match["hm"] or 0) if match["h"] else float(match["m"])
            found.append(("under" if match["under"] else "min", round(value, 1)))
    return found, QUANTITY.sub(" ", text)


KIND_NOUNS = {"feeding": "feed", "diaper": "change", "sleep": "sleep", "spit_up": "spit-up"}


def counts(text, kinds=()):
    """(count, what it counts or None) for each number left in the text. "8 times" counts the clause's own kind."""
    words = WORDS.findall(text)
    nouns = {**NOUNS, **({"time": KIND_NOUNS[next(iter(kinds))], "times": KIND_NOUNS[next(iter(kinds))]}
                         if len(kinds) == 1 else {})}
    found = []
    for index, word in enumerate(words):
        count = NUMBER_WORDS_VALUE.get(word, word if word.isdigit() else None)
        if count is not None and count != "0":
            noun = next((nouns[after] for after in words[index + 1:index + 4] if after in nouns), None)
            found.append((count, noun))
    return found


def says_only(clause, kinds, lines, strict=False):
    """Whether one line of the clause's own kind says all of it: every amount, time, care detail and, in a sentence with an
    amount or time (strict), every count. Two lines together never do: the Feeds line's bottles and the Latest line's
    breastfeed time are not "a bottle at 11:43 AM"."""
    clause = re.sub(r"(?<=[0-9]),(?=[0-9]{3}\b)", "", clause)
    said, rest = quantities(clause)
    if UNIT_WORDS & set(WORDS.findall(rest)):
        return False  # "over an ounce", "half an hour", "two hours": an amount it can't compare.
    if not kinds:  # "Nothing was logged": only when every line says so.
        absent = ABSENT & set(WORDS.findall(clause))
        empty = all(kind_lines == ["nothing logged."] for kind_lines in lines.values())
        return not (said or TIME.search(clause) or absent and not empty)
    if any(kind not in lines for kind in kinds):
        return False  # A kind the lines leave out: nothing to check it against.
    if said and "asleep" in clause:
        return False  # How long she has been asleep is in no line.
    if "since" in clause and (kinds != {"sleep"} or re.search(r"\bsince (?!" + TIME.pattern + ")", clause)):
        return False  # Only the sleep line's own "asleep since 1:40 PM".
    # "No wet diapers" says what "3 changes, 3 poo" never does. Only a line that is "Nothing logged" says none.
    if ABSENT & set(WORDS.findall(clause)) and not all(lines[kind] == ["nothing logged."] for kind in kinds):
        return False
    details = [word for word in WORDS.findall(clause) if word in CONTENT]
    times = [clock_minutes(match) for match in TIME.finditer(clause)]
    numbers = counts(TIME.sub(" ", rest), kinds) if strict else []
    return any(line_says(line, said, details, times, numbers) for kind in kinds for line in lines[kind])


def line_says(line, said, details, times, numbers):
    shown, rest = quantities(line)
    rest = TIME.sub(" ", rest)
    return (all(quantity in shown for quantity in said)  # "3 hours" is not "3 hours 5 minutes"; "60 mL" not "140 mL".
            and all(any(re.search(rf"\b{alternative}", line) for alternative in CONTENT[word]) for word in details)
            and all(time in {clock_minutes(match) for match in TIME.finditer(line)} for time in times)
            # Beside an amount or time a count is a fact: "One bottle was 420 mL", "38 minutes at one feeding".
            and all(noun and re.search(rf"\b{count}\s+(?:[a-z-]+\s+){{0,2}}{noun}", rest) for count, noun in numbers))


def introduces_only(unit, read, days):
    """An opening that says nothing: "Here's what's going on with Juniper today." The app's own lead says it."""
    words = {re.sub(r"['’]s$", "", word) for word in WORDS.findall(unit.lower().replace("’", "'"))}
    return bool(words) and words <= INTRODUCING | days | set(read["name"].lower().split()) | {"last", "past", "24", "hours"}


def only_counts(unit, read, facts=None):
    """Whether the unit only restates what the app's lines say: every word plain counting language, a care word, a
    number, the child's name or a word naming the listed day, and each clause nothing its own kind's line doesn't say.
    When unsure, it stays: a repeat is harmless, a lost fact is not."""
    lines, days = facts or app_facts(read)
    known = COUNTING | days | set(read["name"].lower().split()) | NUMBER_WORDS
    text = re.sub(r"\[S[0-9]+\]", " ", LABEL_MARKUP.sub(r"\1: ", STEP_LABEL.sub("", unit.removeprefix("- ")))).lower()
    text = re.sub(r"\bspit (?=ups?\b)", "spit-", re.sub(r"\b([ap])\.m\.?", r"\1m", text))
    text = re.sub(r"\bright now\b", "now", text)  # Not the right side.
    text = re.sub(r"\badd(?:ed|ing|s)? up\b", "added", text)
    if "sleep" in lines:  # "over 5 sleeps", as the sleep line says it; any other "over" is a comparison.
        text = re.sub(r"\bover (?=[0-9]+ (?:sleeps?|naps?)\b)", "", text) if " over " in " ".join(lines["sleep"]) else text
    if re.search(r"[0-9]/[0-9]", text):
        return False  # "3/3": a date it can't read.
    for match in DATE.finditer(text):
        if read["date"] == LAST_24H or date.fromisoformat(read["date"]).strftime("%B %-d").lower() != f"{match[1]} {int(match[2])}":
            return False  # Another day's count.
    text = DATE.sub(" ", text)
    if read["date"] == LAST_24H:
        text = re.sub(r"\b(?:in )?(?:the )?(?:last|past) 24 hours\b", " ", text)  # The lead's own range.
    elif read["latest"] and read["date"] == read["today"]:
        known |= {"latest", "last"}  # Today's lines have the latest feed.
    strict = bool(quantities(re.sub(r"(?<=[0-9]),(?=[0-9]{3}\b)", "", text))[0] or TIME.search(text))
    # "10 hours and 12 minutes" is one duration, not two clauses.
    text = re.sub(r"\b(hours?|hrs?) and (?=[0-9]+(?:\.[0-9]+)? ?(?:minutes?|mins?)\b)", r"\1 ", text)
    kinds = set()
    for clause in CLAUSE.split(text):
        words = [re.sub(r"['’]s$", "", word) for word in WORDS.findall(QUANTITY.sub(" 0 ", clause))]
        if any(not (word in known or word in ALL_KIND_WORDS or word == "since" or NUMBER.fullmatch(word)) for word in words):
            return False
        named = {kind for kind, names in KIND_WORDS.items() if names & set(words)} or kinds
        if not says_only(clause, named, lines, strict):
            return False
        kinds = named
    return bool(WORDS.search(text))


def without_repeats(text, read):
    """The model's text without the sentences that only restate the logged counts, and whether its first one stayed."""
    units = []
    for row in text.split("\n"):
        if row.startswith("- "):
            units.append(row)
        elif row:
            units.extend(sentence for sentence in sentences(row) if not is_caveat(sentence))
    facts = app_facts(read)
    dropped = [only_counts(unit, read, facts) or (not index and introduces_only(unit, read, facts[1]))
               for index, unit in enumerate(units)]
    for index, unit in enumerate(units):
        if index and dropped[index - 1] and not dropped[index] and POINTS_BACK.match(unit) and ADVICE.search(unit):
            dropped[index - 1] = False
    listed = {label for label, _ in day_lines(read)}
    kept = [unlabeled(unit, listed) for unit, gone in zip(units, dropped, strict=True) if not gone]
    return kept, bool(units) and not dropped[0]


def unlabeled(unit, listed):
    """A kept bullet keeps its words, not a label the app already lists: never two Feeds lines."""
    match = LABEL_MARKUP.match(unit.removeprefix("- ")) if unit.startswith("- ") else None
    return f"- {unit[2 + match.end():]}" if match and match[1] in listed else unit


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
    """(plain, rich or None, the model's words in it): a lead, the app's lines, the model's other words, the caveat."""
    kept, led = without_repeats(human_numbers(text), read)
    lead = day_lead(read)
    # Today keeps the app's own opening: it is what says "so far today".
    if led and read["date"] != read["today"] and not kept[0].startswith("- ") and not ADVICE.search(kept[0]) \
            and len(kept[0]) <= 160:
        lead, kept = kept[0], kept[1:]
    rest = []
    for unit in kept:
        if rest and not unit.startswith("- ") and not rest[-1].startswith("- "):
            rest[-1] += " " + unit
        else:
            rest.append(unit)
    rest = joined([unit if unit.startswith("- ") else split_rows(unit) for unit in rest])
    lines = [f"- **{label}**: {line}" for label, line in day_lines(read)]
    rich = None
    for words in dict.fromkeys(((lead, rest), (tidy(lead), tidy(rest)))):
        candidate = joined([words[0], *lines, *filter(None, [words[1]]), CAVEAT])
        if parse_rich_answer(candidate, refs):
            rich = candidate
            break
    plain = plain_of(rich, refs) or unmarked(joined([lead, *lines, *filter(None, [rest]), CAVEAT]))
    model_words = joined([lead, rest] if lead != day_lead(read) else [rest]) if rest or lead != day_lead(read) else ""
    return plain, rich, LABEL_MARKUP.sub(r"\1: ", model_words)


def laid_out(text, refs):
    """(plain, rich or None) for any other answer: human numbers, and long paragraphs split. None if nothing changed."""
    split = split_rows(human_numbers(text))
    if split == text:
        return None
    rich = next((candidate for candidate in (split, tidy(split)) if parse_rich_answer(candidate, refs)), None)
    return plain_of(rich, refs) or unmarked(split), rich


def tidy(text):
    """Symbols the app's grammar doesn't take, spelled out or left out: dashes, degrees, emoji."""
    text = EMOJI.sub("", canonicalize_rich_draft(text)[0]) if text else text
    return re.sub(r" +([.,;!?])", r"\1", re.sub(r" {2,}", " ", text)).strip()


def unmarked(text):
    """Plain rows for when the app's grammar can't take the words: no bullet marks or label asterisks."""
    return re.sub(r"(?m)^- ", "", LABEL_MARKUP.sub(r"\1: ", text))


def lays_out_day(question, read, text="", child_names=()):
    """Whether to list the day: a whole-day question, about the child the lines are for and no other of hers."""
    if read is None or ONE_FACT.search(question) or GIVING.search(question):
        return False
    own = set(read["name"].lower().split())
    others = {part for name in child_names for part in name.lower().split()} - own
    said = set(WORDS.findall(f"{question} {text}".lower().replace("’", "'")))
    return not ({re.sub(r"'s$", "", word) for word in said} & others)


def plain_of(rich, refs):
    parsed = parse_rich_answer(rich, refs) if rich else None
    return parsed.plain if parsed else None

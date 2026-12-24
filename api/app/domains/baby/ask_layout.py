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
included and also too or with no none nothing in all of for at on the a an so far today yesterday about under over
longest stretch across there to added adding up came app log logs entries entry shows
feed feeds feeding feedings fed bottle bottles breastfeed breastfeeds breastfeeding nursing nursed session sessions
diaper diapers nappy nappies change changes spit-up spit-ups vomit vomits sleep sleeps slept nap naps asleep still now
formula milk breast breast-milk breastmilk pee pees poo poos poop poops wee wet dirty dry both left right side sides
ml oz milliliter milliliters millilitre millilitres ounce ounces minute minutes min mins hour hours hr hrs am pm
january february march april may june july august september october november december
monday tuesday wednesday thursday friday saturday sunday
""".split())
NUMBER_WORDS = frozenset("zero one two three four five six seven eight nine ten eleven twelve".split())
TIME = re.compile(r"\b(?P<hour>[0-9]{1,2})(?::(?P<minute>[0-9]{2}))?(?: ?(?P<half>[ap])m\b|(?<=:[0-9]{2}))")
WORDS = re.compile(r"[0-9][0-9.,:]*(?:st|nd|rd|th)?|[^\W\d_]+(?:[-'’][^\W\d_]+)*")
NUMBER = re.compile(r"[0-9][0-9.,:]*(?:st|nd|rd|th)?")
# "That's a reason to call her doctor" keeps the sentence it points back to.
POINTS_BACK = re.compile(r"^(?:This|That|These|Those|It|They|Which)\b")
# Advice: never the answer's lead, and it keeps a count it points back to.
ADVICE = re.compile(r"\b(?:if|when|unless|call|contact|doctor|pediatrician|seek|911|emergency|urgent|should)\b", re.I)

# The numbers a person writes, as the app writes them.
# A grouped number ("1,234.5 minutes") is left as written.
DECIMAL_MINUTES = re.compile(r"(?<![0-9.,])([0-9]+\.[0-9]+) ?(?:minutes?|mins?)\b", re.I)
DECIMAL_HOURS = re.compile(r"(?<![0-9.,])([0-9]+\.[0-9]+) ?(?:hours?|hrs?)\b", re.I)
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


def named_day(tools, summary_day):
    """The day the model named, if this turn read it for exactly one child, and all of it was counted."""
    if not isinstance(summary_day, str):
        return None
    try:
        day = summary_day if summary_day == LAST_24H else date.fromisoformat(summary_day).isoformat()
    except ValueError:
        return None
    reads = [read for read in getattr(tools, "days", ()) if read["date"] == day]
    if len({read["child"] for read in reads}) != 1 or not reads[-1]["totals"].get("complete", True):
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
    if nursed:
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


def split_rows(text):
    """Each row of three or more sentences as short paragraphs, the caveat alone at the end. Words unchanged."""
    rows, out = text.split("\n"), []
    for row in rows:
        parts = [] if row.startswith("- ") else sentences(row)
        caveat = len(parts) > 1 and is_caveat(parts[-1])
        if caveat:
            parts = parts[:-1]
        if len(parts) >= 3:
            out.append("\n\n".join(paragraphs(parts)))
        else:
            out.append(" ".join(parts) if caveat else row)
        if caveat:
            out.append(f"\n{CAVEAT}")
    return re.sub(r"\n{3,}", "\n\n", "\n".join(out)).strip()


def shown_times(read):
    """The clock times the app's lines show for this read, in minutes after midnight."""
    shown = " ".join(line for _, line in day_lines(read)).lower()
    return {clock_minutes(match) for match in TIME.finditer(shown)}


def clock_minutes(match):
    hour, minute, half = int(match["hour"]), int(match["minute"] or 0), match["half"]
    return (hour % 12 + (12 if half == "p" else 0) if half else hour) * 60 + minute


def only_counts(unit, read, times=None):
    """Whether the unit only restates what the app counted: every word plain counting language, a number or the
    child's name, and every clock time one the lines show. One other word or time keeps it."""
    times = shown_times(read) if times is None else times
    known = COUNTING | set(read["name"].lower().split())
    if read["latest"] and read["date"] == read["today"]:
        known |= {"latest", "last"}  # Today's lines have the latest feed.
    if read["date"] == LAST_24H:
        known |= {"last", "past"}  # "In the last 24 hours" is the lead's own range.
    text = re.sub(r"\[S[0-9]+\]", " ", LABEL_MARKUP.sub(r"\1: ", STEP_LABEL.sub("", unit.removeprefix("- ")))).lower()
    text = re.sub(r"\bspit (?=ups?\b)", "spit-", re.sub(r"\b([ap])\.m\.?", r"\1m", text))
    if any(clock_minutes(match) not in times for match in TIME.finditer(text)):
        return False  # "At 3 AM", "since 8 AM": a time the lines don't say.
    if re.search(r"\bsince (?!" + TIME.pattern + ")", text):
        return False  # "Since Monday" is a fact; "since 1:40 PM" is the sleep line's own time.
    words = [re.sub(r"['’]s$", "", word) for word in WORDS.findall(TIME.sub(" ", text)) if word != "since"]
    return bool(words) and all(word in known or word in NUMBER_WORDS or NUMBER.fullmatch(word) for word in words)


def without_repeats(text, read):
    """The model's text without the sentences that only restate the logged counts, and whether its first one stayed."""
    units = []
    for row in text.split("\n"):
        if row.startswith("- "):
            units.append(row)
        elif row:
            units.extend(sentence for sentence in sentences(row) if not is_caveat(sentence))
    times = shown_times(read)
    dropped = [only_counts(unit, read, times) for unit in units]
    for index, unit in enumerate(units):
        if index and dropped[index - 1] and not dropped[index] and POINTS_BACK.match(unit) and ADVICE.search(unit):
            dropped[index - 1] = False
    kept = [unit for unit, gone in zip(units, dropped, strict=True) if not gone]
    return kept, bool(units) and not dropped[0]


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
    if led and not kept[0].startswith("- ") and not ADVICE.search(kept[0]) and len(kept[0]) <= 160:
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


def lays_out_day(question, read):
    return read is not None and not ONE_FACT.search(question) and not GIVING.search(question)


def plain_of(rich, refs):
    parsed = parse_rich_answer(rich, refs) if rich else None
    return parsed.plain if parsed else None

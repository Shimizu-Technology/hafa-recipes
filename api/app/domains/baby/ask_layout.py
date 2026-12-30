"""Ask's answers laid out for a small phone, whatever the model wrote.

A day the model names is listed from the totals the app counted for that child, never from the model's numbers: the
app's lead, one line per kind, then the rest of the model's answer as bullets, in its own words and order, then any of
the server's own notices as paragraphs, then the caveat. The only sentences left out are those that give nothing but
totals the app's lines give. An answer with urgent advice, or with more to say than a short list, isn't listed.
Any other long paragraph is split into a lead and short paragraphs, keeping every word.
"""

import math
import re
from datetime import date, datetime, timedelta

from app.domains.baby.ask_format import (
    CAVEAT,
    LABELS,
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

REST_LIMIT, REST_CHARS = 10, 600  # With more bullets, or a longer one, than this the answer reads better as paragraphs.
SENTENCE_LIMIT, SENTENCE_CHARS = 60, 800  # Longer than any recap of a day: not listed.
# A sentence is left out only when it's all facts the app's own lines state ("8 formula bottles", "215 mL in all", "no
# sleep") and these words to join them. Any other word, number, time or bare "bottle" keeps the whole sentence.
JOINING = frozenset("""
    a an the and with of in on at from to for by over across including included includes plus also was were is are had has have been
    there there's here here's along she her how went day log logs logged recorded record records entry entries app data show shows showed list listed
    total totals totaling totaled totalling combined count counted yet so far
""".split())
TO_DO = re.compile(r"(?:(?:then|also|and|so|now|today|for now),? )*(?:log|record|count|list|include|show|total)\b", re.I)  # "Log 3 wet diapers."
NUMBER_WORDS = {word: str(number) for number, word in enumerate(
    "zero one two three four five six seven eight nine ten eleven twelve".split())} | {"no": "0"}
DIGITS = re.compile(rf"\b(?:{'|'.join(NUMBER_WORDS)})\b")
CLOCK = r"[0-9]{1,2}(?::[0-9]{2})? ?[ap]\.?m\b\.?"
LENGTH = r"(?:(?P<hours>[0-9]{1,3}) hours?)?(?:(?: and)? ?(?P<minutes>[0-9]{1,4}) minutes?)?(?<=[sre])\b"
URGENT = re.compile(r"\b(?i:maternity|labor and delivery|triage|hospitals?|(?:urgent|immediate|medical|emergency) (?:care|help|"
                    r"advice|attention|evaluation)|emergency|emergencies|ambulance|paramedics?|poison\w*|(?:hot|help)lines?|seek|"
                    r"right away|immediate(?:ly)?|urgent(?:ly)?|crisis|warning|danger\w*|serious|red flags?|evaluat\w+|"
                    r"watch (?:\w+ )?(?:for|out)|look (?:out )?for|keep an? (?:\w+ )?eye|monitor|(?:checked|seen) (?:out|today|now|soon)|"
                    r"(?:have|get) (?:her|him) (?:checked|seen)|be (?:checked|seen)|(?:bring|take) (?:her|him) in|get help)\b|"
                    r"\b(?:911|988)\b|\bER\b")
# A sentence that points at the one before it takes that one along: "She vomited twice. Call her doctor if it goes on."
THESE_LOGS = re.compile(r"(?:these|those) (?:are|were) (?:just |only )?(?:the |logged )?(?:entries|logs|observations|records|totals)\b", re.I)
OPENS_BACK = re.compile(r"(?:that|this|it|they|these|those|but|and|or|so(?! far)|also|even|unless|except|until|then|otherwise|"
                        r"(?:one|some|both|another|each|most|all|none)(?! (?:[a-z-]+ )?(?:bottle|feed|breastfeed|diaper|poo|spit-up|nap|sleep|note|entry)s?\b))\b", re.I)
POINTS_BACK = re.compile(r"\b(?:it|them|they|such|above|either|these|those)\b(?! (?:entries|logs?|records|totals|notes?|observations|days)\b)|"
                         r"\b(?:this|that)\b(?= (?:to|if|when|with|at|today|change|was|is|were|may|might|could|can|would|means)\b| ?[.,;]|$)", re.I)
# Any word the first bullet may use for something in the totals left out just before it takes those totals along.
REFERS = re.compile(r"\b(?:it|its|their|they|them|this(?! (?:[0-9]+-hour )?(?:period|window|day|app)\b)|that|these|those|such|both|either|neither|others|same|half|few|several|couple|[0-9]+ (?:were|was|had|of|looked)|(?:the|her) (?:first|second|third|last|latest|next|rest|only)(?= (?:was|were|had|looked|came|seemed)\b)|"
                    r"(?:one|two|three|four|five|six|seven|eight|nine|ten|each|some|most|all|none|another|other)(?! (?:of (?:the|her) )?(?:[a-z-]+ )?"
                    r"(?:bottle|feed|breastfeed|diaper|poo|spit-up|nap|sleep|note|entry)s?\b))\b", re.I)
# Another day or night, once the listed day's own names are taken out: after one, "no sleep" may be about that day.
ELSEWHERE = re.compile(r"\b(?:(?:mon|tues|wednes|thurs|fri|satur|sun)days?|yesterday|today|tonight|tomorrow|nights?|weekend|(?:last|this|next|past|other|the|every|each|first) (?:week|month|day|time)s?|days|[0-9]{1,2}/[0-9]{1,2}|[0-9]{4}-[0-9]{2}|"
                       r"(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? [0-9]{1,2}|earlier|previous(?:ly)?|before|ago)\b|:$")
KIND_NOUNS = {"feeding": re.compile(r"\b(?:bottles?|(?:breast)?feed(?:ing)?s?|nurs(?:ed|ing))\b", re.I), "diaper": re.compile(r"\b(?:diapers?|poos?|poops?|pees?|bowel movements?)\b", re.I),
              "spit_up": re.compile(r"\b(?:spit(?:s|ting)?[- ]ups?|vomit(?:s|ed|ing)?)\b", re.I), "sleep": re.compile(r"\b(?:sleeps?|naps?|slept|asleep)\b", re.I)}
# "- **Feeds**: ", or "Feeds: " when the draft came through as plain text.
ROW_LABEL = re.compile(rf"(?:[-•*] )?(?:\*\*)?({'|'.join(LABELS[:4])})(?:\*\*:|:\*\*|:)\s+", re.I)
ROW_KINDS = {"Feeds": "feeding", "Diapers": "diaper", "Spit-up": "spit_up", "Sleep": "sleep"}
KIND = re.compile(r"\b(?:bottles?|(?:breast)?feeds?|diapers?|poos?|spit-ups?|naps?|sleep)\b", re.I)  # "One bottle ... to finish it": not back.
# Advice the model put before the totals stays there: it's never moved under them.
CARE = re.compile(r"\b(?:call|contact|doctors?|dr|pa?ediatric\w*|nurses?|midwife|clinics?|checked|seen)\b", re.I)
REF = re.compile(r"\[(S[0-9]+)\]")
# Markup, or a mark drawn over a letter: it could join or split words after the checks read them, so the list declines.
MARKUP = re.compile(r"[`*_\u0300-\u036f\u2800\ue200-\ue2ff]")
# A bullet shows no record ID and no link: app://, markdown links and web addresses decline the list. So do HTML and "~~".
HIDDEN = re.compile(r"<|~~|&#?\w+;|app://|\]\(|https?://|\bwww\.|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b", re.I)
ASIDE = re.compile(r"\[(?!S[0-9]+\])([^\[\]\n]*)\]")  # "[not a doctor instruction]": the app's grammar takes no brackets but refs.
NOTE_MARK = re.compile(r"^(?:(?:[-+•–]|\*(?!\*)|(?:Step )?[0-9]{1,3}[.)])\s+)*(?:\*\*[^*\n]{1,40}?(?::\*\*|\*\*:)\s*)?")  # "- ", "1. ", "**Feeds**: "
KIND_LABEL = re.compile(rf"\*\*(?:{'|'.join(LABELS[:4])}|Notes?|Other)(?:\*\*:|:\*\*)", re.I)

# Questions answered as they are today: one fact or time, a span of days, or how much to give.
# "The last 24 hours", "the last day" and "last night" are summaries; "when was the last feed" is one fact.
ONE_FACT = re.compile(r"\b(?:how (?:many|much|long|often)|what times?|when|last(?! (?:24 hours|twenty-four hours|day|night)\b)|latest|"
                      r"first|weeks?|months?|days)\b", re.I)
SPAN = re.compile(r"\b(\d+|two|three|four|six|eight|ten|twelve|twenty-four|few|couple(?: of)?) ?(?:hours?|hrs?|h)\b", re.I)
NAMED_DAY = re.compile(r"\b(day before yesterday|yesterday|today)\b", re.I)
MONTHS = ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")
MONTH = (r"(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|"
         r"dec(?:ember)?)")
# What follows a year, never a unit: "On May 1, 2026 calories were logged" is a number of calories.
AFTER_YEAR = (r"$|[.,;:!?)”\"\n]| \(| (?:at|and|or|to|when|while|after|before|because|she|he|they|you|your|her|his|the|with|for|from|"
              r"in|on|as|is|was|says|said)\b")
CALENDAR_DAY = re.compile(rf"\b({MONTH})\.? ([0-9]{{1,2}})(?:st|nd|rd|th)?\b", re.I)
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
    if not value or value <= 0 or not math.isfinite(value):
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


def bottles_of(feeding, contents):
    """How many real bottles held this milk: one finished over two feeds counts once."""
    count = feeding.get(f"{contents}_count") or 0
    return (feeding.get("bottle_contents") or {}).get(contents, {}).get("bottles", count) if count else 0


def feeds_line(feeding, shows):
    count = feeding.get("count", 0)
    if not count:
        return "Nothing logged." if shows else None
    bottles, breast = feeding.get("bottle_count", 0), feeding.get("breast_count")
    # One bottle finished over two feeds is one bottle, so the line gives both numbers.
    held = feeding.get("bottles", bottles)
    milk = bottle_total(feeding.get("bottle_ml", 0), feeding.get("bottle_oz", 0))
    nursed = minutes(feeding.get("breast_minutes", 0))
    contents = next((word for key, word in (("formula_count", "formula "), ("breast_milk_count", "breast milk "))
                     if bottles and feeding.get(key) == bottles), "")
    unended = feeding.get("unknown_end_feeds", 0)
    ending = f", {unended} with no end time" if unended else ""
    if held == bottles == count:
        return f"{plural(bottles, contents + 'bottle')}, {milk + ' in all' if milk else 'no amounts logged'}."
    if breast == count:
        return f"{plural(count, 'breastfeed')}{', ' + nursed + ' nursing' if nursed else ''}{ending}."
    parts = [f"{milk} in {plural(held, contents + 'bottle')}" if milk else plural(held, contents + "bottle")] if bottles else []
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


def spit_up_line(spit_ups, shows=False):
    """The app's spitUpCountsLine(), with commas."""
    if not spit_ups or not spit_ups.get("count"):
        return "Nothing logged." if shows and spit_ups else None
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
    """The day as logged, one labeled line per kind. A kind this family never logs is left out, and so is a day without
    spit-ups, unless the answer mentions it (``mentioned``)."""
    totals, kinds, said = read["totals"], read["kinds"], read.get("said", ())
    today = read["date"] == read["today"]
    ongoing = today or read["date"] == LAST_24H  # A sleep with no end is still going.
    day = date.fromisoformat(read["today"] if read["date"] == LAST_24H else read["date"])

    def shows(kind):
        return kinds is None or kind in kinds or kind in said

    lines = [
        ("Feeds", feeds_line(totals.get("feeding", {}), shows("feeding"))),
        ("Diapers", diapers_line(totals.get("diapers", {}), shows("diaper"))),
        ("Spit-up", spit_up_line(totals.get("spit_ups"), "spit_up" in said)),
        ("Sleep", sleep_line(totals.get("sleep", {}), read["sleeping"], ongoing, day, shows("sleep"))),
        ("Latest", latest_line(read["latest"]) if today else None),
    ]
    return [(label, text) for label, text in lines if text]


def mentioned(read, text):
    """The read, with the kinds of care the answer mentions: "no spit-ups" gets a line of the app's own to say so."""
    return {**read, "said": {kind for kind, noun in KIND_NOUNS.items() if noun.search(text)}}


def called(question, name):
    """Her name the way the question says it: "Juniper" for "How is Juniper today?" when she's saved as Juniper Reyes.

    Never cut to a word of two letters ("So far today", "My baby"), a month before a day ("May 4"), or half of a name
    said with a hyphen ("Mary-Jane"). A three-letter one counts only written as it's saved.
    """
    words = name.split() if isinstance(name, str) else []
    for end in range(len(words), 0, -1):
        first = " ".join(words[:end])
        said = re.search(r"(?<![\w-])" + r"[ -]".join(map(re.escape, words[:end])) + r"(?![\w-]| [0-9])", question, re.I)
        if said and len(first) > 2 and (len(first) > 3 or said[0] == first):
            return first
    return name


def day_lead(read):
    name = read.get("called") or read["name"]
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


def without_this_year(text, year):
    """"Dec 14 at 7:45 PM", not "Dec 14, 2026 at 7:45 PM", in 2026. Her own quoted words keep it, and so does an answer
    with another year in it, or with quotes that can't be paired: single ones, or an inch mark ("20\" tall")."""
    if not year or set(re.findall(r"\b(?:19|20)[0-9]{2}\b", text)) != {str(year)}:
        return text
    if re.search(r"[0-9]\"|(?<!\w)['‘]", text) or text.count('"') % 2 or text.count("“") != text.count("”"):
        return text
    pieces, start, straight, curly = [], 0, 0, 0
    for found in re.finditer(rf"\b({MONTH}\.? [0-9]{{1,2}}(?:st|nd|rd|th)?),? {year}(?={AFTER_YEAR})", text, re.I):
        before = text[start:found.start()]
        straight, curly = straight + before.count('"'), curly + before.count("“") - before.count("”")
        pieces += [before, found[0] if straight % 2 or curly else found[1]]
        start = found.end()
    return "".join([*pieces, text[start:]])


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
    """A row without its bullet mark, or a bold label that only names a kind of log. Any other label is part of the words."""
    mark = NOTE_MARK.match(row)[0]
    return row.removeprefix(mark if KIND_LABEL.search(mark) else mark.split("**")[0])


def note(text):
    """Sentences as a bullet's words: one row, no bullet mark or bold label of its own, numbers as people say them."""
    text = words_of(" ".join(str(text).split()))
    return tidy(human_numbers(re.sub(r"\*\*([^*]+)\*\*", r"\1", text)))


def no_brackets(text):
    """Bracketed asides in parentheses: the app's grammar takes no brackets but a source's."""
    return ASIDE.sub(r"(\1)", text)


def counted(number, nouns):
    """"5 diapers", "5 logged diapers", "3 were bottles"."""
    return rf"\b{number} (?:(?:of them )?(?:were|was) )?(?:(?:logged|recorded|total) )*(?:{nouns})\b"


def stated(read):
    """What the app's lines say, as (pattern, what its lengths and amounts may be) to take out of a sentence."""
    totals, latest, rolling = read["totals"], read["latest"] if read["date"] == read["today"] else None, read["date"] == LAST_24H
    feeding, diapers, spit_ups, sleep = (totals.get(kind) or {} for kind in ("feeding", "diapers", "spit_ups", "sleep"))

    def count(group, key="count"):
        return group.get(key) or 0

    feeds, bottles, breast, formula, milk = (count(feeding, key) for key in ("count", "bottle_count", "breast_count", "formula_count", "breast_milk_count"))
    used, used_formula = feeding.get("bottles", bottles), bottles_of(feeding, "formula")
    contents = "formula" if bottles and formula == bottles else "(?:expressed )?breast[- ]milk" if bottles and milk == bottles else "bottles?"
    held = rf"(?: (?:total |logged )?(?:of|in|from|for) (?:logged )?(?:{contents}|bottles?))?"
    things = "(?: (?:diapers?|changes?|entries))?"
    wet, dirty = "pees?|wet", "poos?|poops?|stools?|dirty|bowel movements?"
    kinds = [("Feeds", feeds, "feed(?:ing)?s?"),
             ("Feeds", bottles, rf"(?:{contents} )?(?:bottle[- ]feed(?:ing)?s?|bottles?|{'feeds?' if bottles == feeds else 'bottles?'}){held}"),
             ("Feeds", breast, "breastfeed(?:ing)?s?(?: sessions?)?|nursing sessions?"),
             ("Diapers", count(diapers), "(?:diaper|nappy) (?:changes?|entries)|diapers?|nappies|changes?"),
             ("Diapers", count(diapers, "pee"), f"(?:with )?(?:{wet}){things}"),
             ("Diapers", count(diapers, "poo"), f"(?:with )?(?:{dirty}){things}"),
             ("Diapers", count(diapers, "dry"), f"dry{things}"), ("Spit-up", count(spit_ups), "spit-ups?"),
             ("Spit-up", count(spit_ups) - count(spit_ups, "vomits"), "spit-ups?"), ("Spit-up", count(spit_ups, "vomits"), "vomits?|vomiting"),
             ("Sleep", count(sleep, "sleeps"), "sleeps?(?: (?:sessions?|periods?|entries))?|naps?")]
    if used != bottles:
        # The bottles themselves, fewer than the feeds from them. The number a sentence gives may be either.
        kinds.append(("Feeds", used, rf"(?:{contents} )?bottles?{held}"))
    if formula and milk:
        kinds += [("Feeds", used_formula, "formula(?: bottles?)?")] if used_formula != formula else []
        kinds += [("Feeds", formula, "formula(?: bottles?)?"), ("Feeds", milk, "(?:expressed )?breast[- ]milk(?: bottles?)?")]
    # "No sleep" is said only by a Sleep line that says so. "5 changes" doesn't say none were wet, so that stays.
    lines = dict(day_lines(read))
    nothing = {label for label, line in lines.items() if line == "Nothing logged."}
    empty = "|".join(nouns for label, number, nouns in kinds if not number and (
        label in nothing or label in lines and (label == "Spit-up" or label == "Feeds" and bottles + breast == feeds)))
    slept, longest, nursed = [count(sleep, "total_minutes")], [count(sleep, "longest_minutes")], [count(feeding, "breast_minutes")]
    hedge = r"(?:(?:for|lasting|at|was) )?(?:(?P<about>about|around|approximately|roughly|nearly) )?"
    # A length counts only beside the word it measures: "3 bottles in 2 hours" isn't her 2 hours of sleep.
    facts = [(rf"\blongest(?: logged)?(?: sleep)?(?: (?:stretch|session|period|nap|1))? {hedge}{LENGTH}", longest),
             (rf"\b(?:slept|sleep (?:totaled|was)) {hedge}{LENGTH}(?: (?:of|in) (?:total |logged )?sleep)?", slept),
             (rf"\b{hedge}{LENGTH} (?:(?:of|in) )?(?:total |logged )?sleep\b", slept),
             (rf"\b{hedge}{LENGTH}(?= (?:over|across|in|from) [0-9]+ (?:logged )?(?:sleeps?|naps?)\b)", slept),
             (rf"\bnursed {hedge}{LENGTH}", nursed),
             (rf"\b(?:{breast} (?:logged )?)?breastfeeds?,? (?:(?:were )?(?:logged|timed) |time was )?(?:with )?{hedge}{LENGTH}(?: of (?:(?:logged|timed) )?(?:breastfeeding|nursing))?(?: (?:were )?(?:logged|timed|recorded))?", nursed),
             (rf"\b{hedge}{LENGTH}(?: of)?(?: (?:logged|timed|recorded))? (?:breastfeeding|nursing)\b", nursed),
             (rf"\b(?:total(?:ing|ed)|adding up to|(?:for|with) a total of) {hedge}{LENGTH}", slept + nursed)]
    facts += [(rf"\b0 (?:(?:logged|recorded) )?(?:{empty})\b(?:(?:,? or|,? and|,) (?:0 )?(?:{empty})\b)*", None)] if empty else []
    if bottles and bottles == feeds:
        facts.append((rf"\ball (?:{contents} )?bottles?{held}\b", None))
    facts += [(counted(number, nouns), None) for _, number, nouns in kinds if number]
    if count(diapers) == count(diapers, "pee") == count(diapers, "poo") == 1:
        facts.append((r"\b(?:with|as) (?:both )?pee and poo\b", None))
    if (both := count(diapers, "pee") + count(diapers, "poo") - count(diapers)) > 0 and count(diapers) in (count(diapers, "pee"), count(diapers, "poo")):
        # Every change had one of them, so the counts do say how many had both: "2 wet, and 1 also had a bowel movement".
        other = "|".join(nouns for key, nouns in (("poo", wet), ("pee", dirty)) if count(diapers, key) == count(diapers))
        # Only in a sentence about diapers and nothing else logged: "2 spit-ups, and 1 also had a bowel movement" is its own fact.
        facts.insert(0, (rf"\b{both} (?:of (?:them|those) )?(?:also )?(?:had|has|was|were|included) (?:also )?(?:a )?(?:both(?: pee and poo)?|{other})\b",
                         lambda found: re.search(rf"\b(?:diapers?|nappies|changes?|{wet}|{dirty})\b", found.string[:found.start()])
                         and not any(noun.search(found.string) for kind, noun in KIND_NOUNS.items() if kind != "diaper")))
    if count(diapers, "pee") + count(diapers, "poo") > count(diapers):  # The counts say so. How many had both, they don't.
        # Only beside pee and poo: "You noted mucus or blood in a few. Some had both" is about something else, and so is
        # "You noted mucus and blood. She had 3 poos, and some had both".
        facts.insert(0, (r"\b(?:some (?:diapers? |changes |of them )?(?:had|were|included|may have (?:been|had)|may include)|a diaper can (?:have|include)) both\b",
                         lambda found: re.search(r"\b(?:poos?|poops?|stools?|dirty)\b", found.string[:found.start()])
                         and re.search(r"\b(?:pees?|wet)\b", found.string[:found.start()])))
    if latest and latest.get("at"):
        side = latest.get("side") if latest.get("method") == "breast" else None
        what = {"breast": "feed(?:ing)?|breastfeed", "bottle": "feed(?:ing)?|bottle"}.get(latest.get("method"), "feed(?:ing)?")
        # The side alone, "right at 11:43 AM", is how a time is said: "on the right", "right side" and "right breast" are sides.
        bare = rf"{side}(?! (?:at|after|before|around|about|when|then|now|away)\b)"
        of_it = [rf"at {re.escape(clock(latest['at']).lower())}", *([rf"(?:(?:on )?(?:the |a ){side}|(?:on )?{side}(?=[- ](?:side|breast)\b)|{bare})(?:[- ]side)?(?:[- ]breast)?(?: feed|(?: )?breastfeed(?:ing)?)?|breastfeed(?:ing)?|breast"] if side in ("left", "right") else [])]
        if latest.get("state") not in ("unknown_end", "running") and (took := minutes(number(latest.get("duration_minutes")))):
            of_it.append(rf"(?:for |lasting )?{took}")
        if latest.get("method") == "bottle" and (size_ := number(latest.get("amount")) or 0) > 0:
            size = re.escape(amount(size_, "oz" if latest.get("unit") == "oz" else "mL", True).lower())
            of_it.append(rf"{size}(?: (?:{contents}))?(?: bottle)?")  # What was in it, only when every bottle held the same.
            facts.insert(0, (rf"^\W*latest\W+(?:{of_it[-1]})(?:(?:,| at)? {re.escape(clock(latest['at']).lower())})?(?!\w)", None))
        # "The latest was at 11:43 AM" may be about a spit-up: without the word feed, it takes the feed's side to say which.
        joins = r"(?:,|:| was| is| as| a| on the| logged| recorded)*"
        facts.insert(0, (rf"\b(?:latest|last|most recent) (?:logged )?(?:{what})\b(?:{joins} (?:{'|'.join(of_it)})\b)+", None))
        if side in ("left", "right"):
            facts.insert(0, (rf"\blatest{joins} (?:{of_it[1]})\b(?:{joins} (?:{'|'.join(of_it)})\b)*", None))
        # A row labeled Latest that says it again: "**Latest**: Her last feed was at 9:35 AM."
        facts.insert(0, (r"^\W*latest\W+(?=(?:the |her )?(?:latest|last|most recent)\b)", None))
    today = date.fromisoformat(read["today"])
    if read["sleeping"]:
        since = re.escape(clock(read["sleeping"][-1]).lower())
        facts += [(rf"\b(?:(?:1|a) )?sleep(?: period| session)? (?:is|was) (?:still )?in progress\b(?:,? (?:at {CLOCK}|(?:logged )?(?:from|since) {since})(?: today| on {f'{today:%B} {today.day}'.lower()})?)?", None),
                  (rf"\b(?:still )?asleep(?: right now| now)?,? since {since}(?!\w)", None)]
    facts += [(rf"\b(?P<amount>[0-9][0-9,]*(?:\.[0-9]+)?) (?P<unit>ml|oz){held}\b", feeds_line(feeding, True))]
    days = [today, today - timedelta(days=1)] if rolling else [date.fromisoformat(read["date"])]
    dated = "|".join(rf"{day:%B} {day.day}(?:, {day.year})?".lower() for day in days)
    if rolling:
        facts += [(rf"\b(?P<at>{CLOCK}) yesterday (?:to|through) (?P=at) today\b|\b(?:{dated}) at (?P<from>{CLOCK}) (?:to|through) (?:{dated}) at (?P=from)|\b(?P<since>{CLOCK}) on (?:{dated}) (?:to|through) (?P=since) on (?:{dated})|(?:{dated}),? (?P<start>{CLOCK}) ?(?:to|through|[-–—]) ?(?:{dated}),? (?P=start)", None),
                  (r"^this covers\b", None),
                  (r"\b(?:the )?(?:(?:last|past) (?:24 hours|day)|24 hours(?= from))\b", None)]
    else:
        named = {today: "|today", today - timedelta(days=1): "|yesterday"}.get(days[0], "")
        facts.append((rf"\b(?:(?:{days[0]:%A},? )?(?:{dated})|{days[0]:%A}{named})\b(?:'s)?".lower(), None))
    facts.append((r"\b(?:in all|altogether|overall|adding up|that day)\b|^it (?:also )?logged\b", None))
    return [(re.compile(pattern), values) for pattern, values in facts], name_of(read["name"])


def left_over(sentence, listed, label=None):
    """A sentence without what the app's own lines state."""
    facts, name = listed
    said = human_numbers(name.sub(" ", sentence)).lower().replace("’", "'")
    if label:  # "**Spit-up**: None logged."
        said = re.sub(r"^([0-9]+) (?=(?:logged|recorded|total)\b)", rf"\1 {label} ", re.sub(r"^(?:none|nothing)\b", f"0 {label}", said))
    said = DIGITS.sub(lambda word: NUMBER_WORDS[word[0]], said)

    def taken(values):
        def take(found):
            if values is None or callable(values):
                return " , " if values is None or values(found) else found[0]
            groups = found.groupdict()
            if groups.get("amount"):
                return " , " if re.search(rf"(?<![0-9,.]){re.escape(groups['amount'])} {groups['unit']}\b", values.lower()) else found[0]
            length = 60 * int(groups["hours"] or 0) + int(groups["minutes"] or 0)
            near = 15 if groups["about"] and groups["hours"] else 1  # "About 10 hours" for 10 hours 12 minutes.
            return " , " if length and any(abs(length - value) < near for value in values) else found[0]
        return take

    for pattern, values in facts:
        said = pattern.sub(taken(values), said)
    return said


def only_totals(sentence, listed, label=None):
    """Whether a sentence only states what the app's own lines do."""
    if REF.search(sentence) or TO_DO.match(sentence):
        return False
    return all(word in JOINING for word in re.findall(r"[^\W_]+(?:'[^\W_]+)*", left_over(sentence, listed, label)))


def points_back(sentence):
    """Whether a sentence needs the one before it."""
    found = POINTS_BACK.search(sentence)
    return not THESE_LOGS.match(sentence) and bool(OPENS_BACK.match(sentence) or CONTINUES.match(sentence) or found and not KIND.search(sentence[:found.start()]))


WHEN = re.compile(r"^(?:notes?, )?(?:[a-z0-9]+ ){0,3}(?:after|before|during|following|with|at|around|by|since|until)\b[^,]*, ?", re.I)


def refers(sentence):
    """Whether a sentence may be about something in the totals just before it, not something it names itself: "her 6:10
    AM bottle ... to finish it", "2 spit-ups, and the second one", "a small one", "one note says ..., and another"."""
    def its_own(found):
        word, after = found[0].lower(), sentence[found.end():]
        before = WHEN.sub("", sentence[:found.start()])  # "After her 6 PM bottle, ... in it" isn't about the bottle.
        return (word == "their" and REF.search(sentence)  # "Babies should sleep on their backs [S1]."
                or word in {"it", "them"} and re.match(r" ?[.,;!?)]|$", after) and KIND.search(before)
                or word == "one" and re.search(r"\b(?:first|second|third|last|other|an? [a-z-]+) $", before) and KIND.search(before)
                or word == "another" and re.search(r"\bnotes?\b", before))

    return not THESE_LOGS.match(sentence) and not all(map(its_own, REFERS.finditer(sentence)))


def name_of(name):
    """The child's name as it's written, never the plain word: "May had 8 bottles", not "she may have"."""
    words = "|".join(re.escape(word[0].upper() + word[1:]) for word in re.findall(r"[^\W_]+", name))
    return re.compile(rf"\b(?:{words})\b(?! [0-9])(?:['’]s\b)?") if words else re.compile(r"(?!)")


def rest_of_answer(text, read):
    """The model's answer as bullets, in its own words and order, without the sentences that give only the totals the
    app's lines give. One the next sentence may be about stays, and so does every sentence after another day is named.
    None when it should show whole: urgent advice comes first, not under the totals, and a long answer isn't a list."""
    if "[" in REF.sub("", text):
        return None  # A bracket that isn't a source's, even now: the app's grammar can't take it.
    listed, parts, count = stated(read), [], 0  # Each sentence, and each row the model labeled as the app does, whole.
    for row in filter(None, map(str.strip, text.split("\n"))):
        labeled = ROW_LABEL.match(row)
        label = labeled and next(label for label in LABELS if label.lower() == labeled[1].lower())
        words = [sentence for sentence in sentences(row[labeled.end():] if labeled else words_of(row)) if not is_caveat(sentence)]
        count += len(words)
        if count > SENTENCE_LIMIT or any(len(sentence) > SENTENCE_CHARS or URGENT.search(sentence) for sentence in words):
            return None
        if label and words:
            noun = label.lower().removesuffix("s") + ("s" if label != "Sleep" else "")  # "**Spit-up**: None logged."
            totals = [only_totals(sentence, listed, noun) for sentence in words]
            opens = totals.index(False) if False in totals else 0  # The totals its other sentences follow.
            kept = " ".join(words[0 if opens and refers(words[opens]) else opens:])
            parts.append((kept if KIND_NOUNS[ROW_KINDS[label]].search(kept) else f"{label} - {kept}", all(totals), True))
        else:
            # Any other label starts something of its own: "**Pumping**: It was 120 mL."
            parts += [(sentence, only_totals(sentence, listed), not index and "**" in NOTE_MARK.match(row)[0]) for index, sentence in enumerate(words)]
    first = next((index for index, (words, totals, _) in enumerate(parts) if totals or any(only_totals(clause, listed) for clause in words.split("; "))), len(parts))
    if any(CARE.search(words) for words, *_ in parts[:first]):
        return None
    rest, this_day, before = [], True, None  # The part just left out.
    for words, totals, labeled in parts:
        if totals and this_day:
            before = words
            continue
        this_day = this_day and not ELSEWHERE.search(left_over(words, listed))
        if before and not labeled and refers(words):
            rest.append([before, words])
        elif rest and not before and not labeled and (points_back(words) or rest[-1][-1].endswith(":") or CONDITION_ONLY.match(rest[-1][-1])):
            rest[-1].append(words)
        else:
            rest.append([words])
        before = None
    bullets = list(dict.fromkeys(note(" ".join(together)) for together in rest))
    return None if len(bullets) > REST_LIMIT or any(len(bullet) > REST_CHARS for bullet in bullets) else bullets


COUNTS = ("none", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten")


def bottle_mix(read, rest):
    """What the Feeds line leaves out: how many bottles were formula and how many breast milk, when there were both and
    no bullet gives those counts."""
    formula, milk = (bottles_of(read["totals"].get("feeding") or {}, contents) for contents in ("formula", "breast_milk"))
    said = [re.compile(rf"\b(?:{'|'.join((str(count), *COUNTS[count:count + 1]))}) (?:(?:bottles?|were|was|of) ){{0,3}}{kind}\b", re.I)
            for count, kind in ((formula, "formula"), (milk, "breast ?milk"))]
    if any(all(kind.search(item) for kind in said) for item in rest):
        return []
    return [f"{plural(formula, 'formula bottle')} and {plural(milk, 'breast milk bottle')}."] if formula and milk else []


def day_answer(read, refs, rest=(), notices=()):
    """(plain, rich or None, the published words without the app's own rows: plain and marked).

    The app's lead, the app's lines, the rest of the answer as bullets, each of the server's notices as its own
    paragraph, word for word, then the caveat: the app reads the caveat only as the last row.
    """
    items = [f"- {item}" for item in (*bottle_mix(read, rest), *rest)]
    lead, lines = day_lead(read), [f"- **{label}**: {line}" for label, line in day_lines(read)]
    rows = [*lines, *items, *notices, CAVEAT]
    candidates = (joined([first, *rows]) for first in dict.fromkeys((lead, tidy(lead))))
    rich = next((candidate for candidate in candidates if parse_rich_answer(candidate, refs)), None)
    marked = rich or joined([lead, *rows])
    plain = plain_of(rich, refs) or unmarked(marked)
    # The app's own lines and the server's notices are left out of the checked words by what they are, in either form.
    own = {*lines, *(unmarked(line) for line in lines), *notices}
    return plain, rich, tuple("\n".join(row for row in published.split("\n") if row not in own) for published in (plain, marked))


def laid_out(text, refs, year=None):
    """(plain, rich or None, marked) for any other answer: human numbers, no "2026" on this year's dates, and long
    paragraphs split. None if unchanged."""
    split = split_rows(human_numbers(without_this_year(text, year)))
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


def asked_period(question, read):
    """Whether the day read is the one the question names, when it names one: "24 hours", "yesterday", "today" or "March 3"."""
    if span := SPAN.search(question):
        return read["date"] == LAST_24H and span[1].lower() in {"24", "twenty-four"}
    today = date.fromisoformat(read["today"])
    back = {"today": 0, "yesterday": 1, "day before yesterday": 2}
    named = {(today - timedelta(days=back[found.lower()])).isoformat()[5:] for found in NAMED_DAY.findall(question)}
    named |= {f"{MONTHS.index(month[:3].lower()) + 1:02d}-{int(day):02d}" for month, day in CALENDAR_DAY.findall(question)}
    return not named or read["date"][5:] in named  # With two named, the lead says which is listed.


def lays_out_day(question, read, text="", child_names=()):
    """Whether to list the day: a whole-day question, about the child the lines are for and no other of hers.

    Any word of another child's name in the question or answer declines it, even one this child's name shares, and
    so does a missing roster: child_names is every child this reader may see, never only the chosen one.
    """
    own = name_words(read["name"]) if read and isinstance(read["name"], str) else set()
    if not own or not child_names or not asked_period(question, read) or ONE_FACT.search(question) or GIVING.search(question):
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

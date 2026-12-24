"""Ask's answers laid out for a small phone, whatever the model wrote.

A day the model names is listed from the totals the app counted for that child, never from the model's numbers: the
app's lead, one line per kind, then the first eight of what the model gave in day_notes as bullets, then any of the
server's own notices as paragraphs, then the caveat. The model's whole answer (message) is never cut up; it's what main
publishes whenever the day isn't listed. The day is listed only when that costs her nothing: each sentence of the answer
gives totals the app's lines give, repeats one note, or is kept as a last bullet ("If you're worried, call her doctor.", a
sentence with a source).
Any other long paragraph is split into a lead and short paragraphs, keeping every word.
"""

import math
import re
from datetime import date, datetime, timedelta
from types import SimpleNamespace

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
SENTENCE_LIMIT = 60  # An answer longer than any recap of a day shows whole, and so does one with a sentence over 800 characters.
# The model's answer is left out on a listed day only when the list says the same: every part of it either gives totals the
# app's own lines give, or repeats one note. A part that gives totals has only these words, and only the lines' numbers.
TOTAL_WORDS = frozenset("""
    a an the and or but with of in on at from to for by as so over across through plus also along both each since while where what here how
    she her he his they their i you your there it its this that those these which one ones no none nothing zero
    is are was were had has have been did does them looked so far still yet too now else any happened because other ate full steady busy quiet overall altogether
    today day days date january february march april may june july august september october november december
    monday tuesday wednesday thursday friday saturday sunday am pm earlier either
    hour minute ml oz ounce milliliter millilitre total totals totaling totaled totalling amount volume count counted number time times
    duration about around approximately roughly nearly under longest latest combined add adds added adding together
    log logs logged logging record recorded records entry entries app data note noted show shows showed detail observation caregiver
    say says said list listed include included includes including marked marks complete reports coverage care reflects period activity
    feed feeds feeding bottle formula breast milk expressed breastfeed breastfeeding nursing nursed session side left right intake
    method type kind different differ differed differently measured unit
    diaper nappy nappie change pee poo wet dirty dry poop stool
    sleep sleeps slept asleep nap napped stretch progress ongoing spit vomit lasted lasting
""".split())
# What may join a note's words together when a part repeats it. Everything else has to be in that note: its numbers and times,
# and the bottle, diaper or spit-up it's about.
GLUE = frozenset("""
    a an the and or but with of in on at to for by as so also another other which that it one was were is are had has been there
    she her he his your i you while note entry log logged noted recorded describe describes described say says said mention mentions
    mentioned include included including show shows showed seemed seeming seems came up right during after then later
""".split())
KIND_WORDS = frozenset("diaper nappy pee poo poop stool bottle feed feeding breastfeed nursing spit vomit sleep nap".split())
NEGATIONS = frozenset("no none nothing without never".split())
POINTS = frozenset("it that this they those these other another".split())  # "It was green." is only as clear as the sentence before it.
PARTS = re.compile(r"[;:](?![0-9])|, and |, (?=(?:an?|one|the|another) )")
LATER = re.compile(r"\b(?:a|the) (?:later|last) (?=[\w-]+ (?:note|entry)\b|(?:note|entry)\b)", re.I)
OTHER_DAY = re.compile(r"\b(?:the day before|previous day|(?:january|february|march|april|may|june|july|august|september|october|november|december) [0-9])", re.I)
FAMILY = dict.fromkeys(("bottle", "breastfeed", "nursing", "feeding"), "feed") | dict.fromkeys(("pee", "poo", "poop", "stool", "nappy"), "diaper")
SUBJECT = re.compile(r" ?(?:and )?(?:she|he|your notes?|[A-Z]\w+)\b")
MONTH_DAY = re.compile(r"\b(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day, )?(january|february|march|april|may|june|july|august|september|october|"
                       r"november|december) ([0-9]{1,2})(?:, [0-9]{4})?\b", re.I)
CLOCK = re.compile(r"\b([0-9]{1,2})(?::([0-9]{2}))? ?([ap])\.?m\b\.?", re.I)
NUMBER_WORDS = {word: str(number) for number, word in enumerate(
    "zero one two three four five six seven eight nine ten eleven twelve".split()) if number > 1}
# What the logs can't say, or that sleep wasn't logged: closed phrases that ask nothing of her.
LIMITS = re.compile(r"\b(?:(?:ca|could|do|does|did)(?:n['’]t|nnot| not) (?:tell|say|determine|judge|establish|see|find|show|compare|let (?:me|us) compare)\b|"
                    r"cannot (?:tell|say|determine|judge|compare)\b|whether anything was (?:medically )?(?:off|wrong)\b|anything was off\b|"
                    r"(?:not|isn['’]t) (?:a|an) (?:medical |clinical )?(?:assessment|diagnosis)\b|(?:was|were)(?:n['’]t| not) (?:logged|recorded)\b|"
                    r"(?:are|is)(?:n['’]t| not) (?:directly )?comparable\b|whether she ate less\b|(?:logs?|entries|records|totals) alone\b|"
                    r"notes worth (?:flagging|noting|checking in on)(?= ?[:,])|(?:the )?last (?=(?:24 hours|day)\b)|just the entries\b|in all\b|came to\b|add(?:s|ed|ing)? up\b|"
                    r"all (?=(?:on the (?:left|right)|logged|recorded|formula|bottles|breast milk)\b)|what stood out in the notes(?= ?[:,])|"
                    r"(?:those|these) entries stand out in the (?:notes?|logs?)\b|you asked\b|right now\b|(?:between|across) (?:the|those|these) (?:two )?days\b|"
                    r"no (?:bottle|milk|breast milk) (?:volume|amount)s? (?:was|were|is|are) (?=logged|recorded)|is [0-9]+ (?:days?|weeks?|months?) old\b|(?:that['’]s all )?you can see in the app|"
                    r"may (?:be incomplete|not (?:capture|include|tell|show) (?:everything|the (?:whole|full) (?:story|day)))\b|"
                    r"how much she ate\b|not (?:by )?(?:milk|bottle) volume\b|what (?:else )?(?:was going on|happened) beyond (?:those|these) (?:entries|logs)\b|"
                    r"no (?:logged )?(?:spit-ups? or )?vomiting\b)", re.I)
# A total can't open as something to do: "Log wet diapers.", "Then feed Juniper."
TO_DO = re.compile(r"(?:(?:then|also|and|so|now|today|for now),? )*(?:feed|breastfeed|change|log|record|count|note|nurse|pump|add|list|include|show|say)\b"
                   r"(?!.*\b(?:was|were|had|has|is|are|shows?|totaled|came)\b)", re.I)
CALLS_FOR = re.compile(r"\b(?:if|unless|until|should(?:n['’]t)?|needs?|must(?:n['’]t)?|have to|has to|never|not|\w+n['’]t|every|try|consider|"
                       r"recommend\w*|suggest\w*|important|sure|keep|worth|better|best|safe\w*|avoid|watch|monitor|means?|too \w+)\b", re.I)
ADD_IT = re.compile(r"If you (?:tracked|logged|wrote|have|noted) [^.,;:]*,? you can add (?:it|them)(?: here| in the app)?\.")
# Words of care. A sentence with one shows only in a plain form below, or when a note repeats it.
CLINIC = re.compile(r"\b(?:doctors?|dr|pa?ediatric\w*|clinicians?|physicians?|providers?|pharmacists?|nurses?|midwife|midwives|"
                    r"consultants?|specialists?|professionals?|gp|ob|obgyn|obstetricians?|care team|clinics?|after-hours|walk-in)\b", re.I)
SIGNS = re.compile(r"\b(?:signs?|symptoms?|check-?ups?)\b", re.I)
URGENT = re.compile(r"\b(?i:maternity|labor and delivery|triage|hospitals?|(?:urgent|immediate|medical|emergency) (?:care|help|"
                    r"advice|attention|evaluation)|emergency|emergencies|ambulance|paramedics?|poison\w*|(?:hot|help)lines?|seek|"
                    r"right away|immediate(?:ly)?|urgent(?:ly)?|crisis|warning|danger\w*|serious|red flags?|evaluat\w+|"
                    r"watch (?:\w+ )?(?:for|out)|look (?:out )?for|keep an? (?:\w+ )?eye|monitor|(?:checked|seen) (?:out|today|now|soon)|"
                    r"(?:have|get) (?:her|him) (?:checked|seen)|be (?:checked|seen)|(?:bring|take) (?:her|him) in|get help)\b|"
                    r"\b(?:911|988)\b|\bER\b")
GRAVE = re.compile(r"\b(?:dehydrat\w+|unresponsive|letharg\w*|seizures?|blue|breathing|limp\w*|hard to wake|won['’]t wake|swallowed)\b", re.I)
CONTACT = re.compile(r"\b(?:call|contact|reach out|follow up|get in touch|check(?: in)? with|let \w+ know|patient portal)\b", re.I)
# The plain forms: "If you're worried, call her doctor.", "If she has a fever, contact Dr. Rivera's office." and "Call her
# doctor if she has a fever." The condition is only these words or a name; "The logs alone can't tell ...;" may come first.
HER_DOCTOR = (r"(?:(?i:her|his|your|the baby['’]s|the|a|health ?care|dr\.)|[A-Z][\w-]*(?:['’]s)?)(?: (?:(?i:health ?care|dr\.)|[A-Z][\w-]*(?:['’]s)?)){0,3} "
              r"(?i:doctor|pa?ediatrician|care team|clinician|provider|midwife|nurse|office)(?:['’]s office)?")
REACH = r"(?i:call|contact|check(?: in)? with|reach out to|talk to)"
ENOUGH = r"(?:you can |(?i:it|that)['’]s (?:a )?(?:good )?reason enough to |please )?"
CONDITION = frozenset("if you're you are mean worried concerned she she's he he's is has a fever seems seem looks feels unwell sick ill not feeding "
                      "eating well currently anything something off wrong or and about her the spit up diapers sleep discomfort".split())
CANT_TELL = (r"(?:I|(?:The|These|Those) (?:app(?:['’]s)? )?(?:logs?|entries|records|notes|totals)(?: alone)?) (?:can['’]t|cannot) (?:tell|determine|show|say|confirm) "
             r"(?:from (?:the|these) logs? (?:alone )?)?(?:whether|if) (?:anything|something) was (?:medically )?(?:off|wrong); ")
ADVISED = re.compile(rf"(?:{CANT_TELL})?(?:[Ii]f ([^;.]*), {ENOUGH}{REACH} {HER_DOCTOR}(?: for advice| today| promptly)?|"
                     rf"(?:Please )?{REACH} {HER_DOCTOR} if ([^;.]*))\.")
JUST_WORRIED = re.compile(rf"(?i:if you(?:['’]re| are) (?:worried|concerned)), {ENOUGH}{REACH} {HER_DOCTOR}(?: for advice)?\.")
# "Her doctor's visit is on Friday."
VISIT = re.compile(r"(?:Her|His|She|He|The|There)\b[^.;:]*\b(?:doctor|pa?ediatrician|nurse|midwife|clinic|ob|dr)(?:['’]s)?"
                   r"(?: office)? (?:visit|appointment)\b[^;:]*", re.I)
REPORTED = re.compile(r"(?:(?:Your|Her|His|The|A|An|One|Another) )?(?:[\w-]+ ){0,3}notes? (?:says?|said|mentions?|mentioned|describes?|described)\b", re.I)
NOT_A_FACT = re.compile(r"\b(?:ask|bring|mention|tell|before|until|when|may|might|could|can|would|good|benefit|schedul\w+|book|discuss|"
                        r"share|check|require|warrant|soon)\b", re.I)
# Words that point at another sentence.
LEANS = re.compile(r"\b(?:these|those|this|them|they|either|such|above|below|following|otherwise|it|that)\b", re.I)
GOES_ON = re.compile(r"(?:These|Those|This|That|It|They|Such|Don['’]t|Do not|Or|And|But|Unless|Except|Until|Even|Also)\b")
DOCTOR = re.compile(r"\b(?:doctor|dr|pa?ediatrician)\b", re.I)  # One person, however named.
# Words that don't change what a care sentence asks for; every other one ("not", "right", "blue", "100.4") has to match.
SMALL_WORDS = {"a", "an", "the"}
REF = re.compile(r"\[(S[0-9]+)\]")
# Markup, or a mark drawn over a letter, left once a note is cleaned: it could join or split words after the checks read them, so the list declines.
MARKUP = re.compile(r"[`*_\u0300-\u036f\u2800\ue200-\ue2ff]")
# A note shows no record ID and no link: app://, markdown links and web addresses decline the list. So do HTML and "~~".
HIDDEN = re.compile(r"<|~~|&#?\w+;|app://|\]\(|https?://|\bwww\.|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b", re.I)
ASIDE = re.compile(r"\[(?!S[0-9]+\])([^\[\]\n]*)\]")  # "[not a doctor instruction]": the app's grammar takes no brackets but refs.
NOTE_MARK = re.compile(r"^(?:(?:[-+•–]|\*(?!\*)|(?:Step )?[0-9]{1,3}[.)])\s+)*(?:\*\*[^*\n]{1,40}?(?::\*\*|\*\*:)\s*)?")  # "- ", "1. ", "**Feeds**: "
KIND_LABEL = re.compile(rf"\*\*(?:{'|'.join(LABELS)}|Feedings?|Bottles?|Diaper|Notes?|Other)(?:\*\*:|:\*\*)", re.I)

# Questions answered as they are today: one fact or time, a span of days, or how much to give.
# "The last 24 hours", "the last day" and "last night" are summaries; "when was the last feed" is one fact.
ONE_FACT = re.compile(r"\b(?:how (?:many|much|long|often)|what times?|when|last(?! (?:24 hours|twenty-four hours|day|night)\b)|latest|"
                      r"first|weeks?|months?|days)\b", re.I)
SPAN = re.compile(r"\b(\d+|two|three|four|six|eight|ten|twelve|twenty-four|few|couple(?: of)?) ?(?:hours?|hrs?|h)\b", re.I)
NAMED_DAY = re.compile(r"\b(day before yesterday|yesterday|today)\b", re.I)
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
    """A row without its bullet mark, or a bold label that only names a kind of log. Any other label is part of the words."""
    mark = NOTE_MARK.match(row)[0]
    return row.removeprefix(mark if KIND_LABEL.search(mark) else mark.split("**")[0])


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
    """Bracketed asides left out, so they can't cost the whole layout; one about care keeps its words."""
    return ASIDE.sub(lambda aside: aside[1] if is_care(aside[1]) and not aside[1].lower().startswith("not a ") else "", text)


def care_words(sentence):
    """What a care sentence says: its words in order but the small ones, any word for her doctor as one."""
    text = DOCTOR.sub("doctor", REF.sub("", sentence)).lower().replace("’", "'").replace("n't", " not").replace("'re", " are")
    return tuple(word for word in re.findall(r"[^\W_]+(?:[.'][^\W_]+)*", text) if word not in SMALL_WORDS)


def is_care(sentence):
    return any(words.search(sentence) for words in (CLINIC, SIGNS, URGENT, GRAVE, CONTACT))


def is_guidance(sentence):
    """Care words that aren't only what her logs or notes say happened: "She was hard to wake for the 2 AM feed"."""
    return bool(URGENT.search(sentence)) or not REPORTED.match(sentence) and any(
        words.search(sentence) for words in (CLINIC, SIGNS, CONTACT))


def advised(sentence):
    """Whether care guidance is one of the forms that lose nothing on their own: "If ..., call her doctor.", when its
    condition is made only of CONDITION's words, so it points at nothing else."""
    if URGENT.search(sentence):  # "Call the ER doctor" is more than "call her doctor".
        return False
    form = ADVISED.fullmatch(sentence)
    said = re.findall(r"[^\W_]+(?:'[^\W_]+)*", (form[1] or form[2] or "").replace("’", "'")) if form else ()
    return bool(said) and all(word in CONDITION or word.lower() in CONDITION or word.istitle() for word in said)


def what_the_list_says(read, notes):
    """The app's lines and the notes, ready to compare sentences with."""
    lines = "\n".join([*(line for _, line in day_lines(read)), *bottle_mix(read, ())])
    given, rolling, totals = numbers(lines), read["date"] == LAST_24H, read["totals"]
    for value in (totals.get("feeding", {}).get("breast_minutes"), *(totals.get("sleep", {}).get(key) for key in ("total_minutes", "longest_minutes"))):
        for whole in {math.floor(value), math.ceil(value)} if number(value) else ():  # "2 hours 48 minutes" or "168 minutes".
            given |= {str(whole), *map(str, divmod(whole, 60))}
    day = date.fromisoformat(read["today"] if rolling else read["date"])
    name = plain_words(read["name"])
    return SimpleNamespace(
        name=name, rolling=rolling, counts=kind_counts(totals), given=given | {"24"} if rolling else given, clocks=clock_times(lines),
        dates={(f"{one:%B}".lower(), str(one.day)) for one in ((day, day - timedelta(days=1)) if rolling else (day,))},
        totals=TOTALS | name | (set() if read["date"] == read["today"] else {"yesterday"}),
        notes=[families(part_words(item)) for item in notes],
        compared=[part_words(item) for item in notes if OTHER_DAY.search(item)],
    )


def restated(sentence, listed):
    """Whether the list says all of this sentence: each part of it is totals the app's lines give, or repeats one note."""
    rest = LATER.sub("a ", human_numbers(LIMITS.sub(" ", sentence)))
    if CALLS_FOR.search(rest) or TO_DO.match(rest):
        return False
    before = None
    for position, part in enumerate(PARTS.split(rest)):
        words = part_words(part)
        if gives_totals(part, words, listed) or compares(part, words, listed):
            before = None
            continue
        said = words - JOINING - listed.name
        # "There was blood" doesn't repeat "No blood was seen."
        repeats = next((index for index, item in enumerate(listed.notes) if families(said) <= item and item & NEGATIONS <= words), None)
        if repeats is None:
            return False
        # "And it was green" is only as clear as what comes before it, so it has to name what it's about.
        if not said & KIND_WORDS and repeats != before and (words & POINTS or position and not SUBJECT.match(part)):
            return False
        before = repeats
    return True


def kind_counts(totals):
    """How many of each kind the app counted, by every word for it."""
    feeding, diapers, spit_ups = totals.get("feeding", {}), totals.get("diapers", {}), totals.get("spit_ups") or {}
    vomits, spits = spit_ups.get("vomits", 0), spit_ups.get("count", 0)
    counted = {
        "feed feeding": {feeding.get("count", 0)}, "bottle": {feeding.get("bottle_count", 0)}, "breastfeed nursing": {feeding.get("breast_count", 0)},
        "diaper nappy": {diapers.get("count", 0)}, "pee wet": {diapers.get("pee", 0)}, "poo poop stool dirty": {diapers.get("poo", 0)},
        "dry": {diapers.get("dry", 0)}, "spit": {spits, spits - vomits}, "vomit": {vomits}, "sleep nap": {totals.get("sleep", {}).get("sleeps", 0)},
    }
    return {word: counts for words, counts in counted.items() for word in words.split()}


def counts_match(part, listed):
    """Whether each "5 spit-ups", "no wet diapers" or "one vomit" in a part is the app's own count of that kind."""
    pending, open_none = None, False  # "One" may be one of them: "one diaper had both".
    for word in part_list(part):
        if word in {"no", "zero"} or word.isdigit() or word == "one":
            pending, open_none = {"no": 0, "zero": 0, "one": "one"}.get(word, int(word) if word.isdigit() else 0), word in {"no", "zero"}
        elif word in listed.counts:
            counts = listed.counts[word]
            if pending is None and word in {"dry", "vomit"} or pending == "one" and not max(counts) or isinstance(pending, int) and pending not in counts:
                return False
            pending = 0 if open_none else None  # "No spit-ups or vomits."
        elif word in {"ml", "oz", "ounce", "milliliter", "millilitre", "hour", "minute", "time"}:
            pending, open_none = None, False  # "215 mL in bottles": the number was an amount.
        elif open_none and word != "or" and pending == 0 and word in {"and", "with", "but"}:
            pending, open_none = None, False
    return True


def gives_totals(part, words, listed):
    """Whether a part has only the words of totals, and only numbers, times and dates the app's own lines give."""
    if not all(word in listed.totals or word[0].isdigit() for word in words) or (
            words & {"side", "left", "right"} and not words & {"feed", "feeding", "breastfeed", "nursing", "nursed", "breast"}):
        return False
    times, undated = clock_times(part), MONTH_DAY.sub(lambda found: " " if (found[1].lower(), found[2]) in listed.dates else found[0], part)
    # "From 3 PM to 3 PM", and "still in progress at 3 PM": the time she asked. The Sleep line says since when.
    now = "progress" in words or listed.rolling and len(times) == 1 and len(CLOCK.findall(part)) == 2
    return counts_match(undated, listed) and numbers(undated) <= listed.given and (now or times <= listed.clocks)


def compares(part, words, listed):
    """Whether a part gives another day's totals, or which day had fewer, for something a note already compares: "The day
    before, March 2, she had 9 breastfeeds." The note has to be about the same kind of log and say the same direction."""
    more = {word for word, said in (("fewer", {"fewer", "lower"}), ("more", {"more"})) if words & said}
    if not listed.compared or CLOCK.search(part) or not (more or OTHER_DAY.search(part)):
        return False
    if not all(word in COMPARING or word in listed.name or word[0].isdigit() for word in words):
        return False
    return any(families(words & KIND_WORDS) <= families(item) and more <= item for item in listed.compared)


def families(words):
    return {FAMILY.get(word, word) for word in words}


def numbers(text):
    """The numbers in a text but its clock times, words as digits. "One" is left out: it's as often a pronoun."""
    found = re.findall(r"[0-9]+(?:\.[0-9]+)?", CLOCK.sub(" ", text.replace(",", "")))
    return {number for number in found if number != "1"} | {NUMBER_WORDS[word] for word in plain_words(text) if word in NUMBER_WORDS}


def clock_times(text):
    return {(int(hour), int(minute or 0), half.lower()) for hour, minute, half in CLOCK.findall(text)}


def part_words(text):
    return set(part_list(text))


def part_list(text):
    """A text's words in order, plurals and number words read one way, and a clock time as one word."""
    text = re.sub(r"(?i)\bspit(?:ting)?[- ]ups?\b|\bspitting up\b", "spit", text)
    text = CLOCK.sub(lambda at: f" {int(at[1])}_{int(at[2] or 0)}{at[3].lower()}m ", text)
    words = [NUMBER_WORDS.get(word, word) for word in word_list(text.replace("fterwards", "fter").replace("fterward", "fter"))]
    words = [word[:-1] if len(word) > 3 and word.endswith("s") and not word.endswith("ss") else word for word in words]
    return ["uncomfortable" if word == "discomfort" else word for word in words]


def word_list(text):
    return [re.sub(r"'s$", "", word) for word in re.findall(r"[^\W]+(?:['.][^\W]+)*", text.lower().replace("’", "'"))]


def plain_words(text):
    return set(word_list(text))


def kept_sentences(text, notes, read):
    """Sentences of the model's answer to show as bullets under its notes, so care guidance and sources are never lost
    with it. None when that can't be sure: then the day isn't listed, and the whole answer shows.

    Guidance is never picked apart. The day is listed only when each sentence of the answer is ``restated``, is
    in one of the plain forms of ``advised`` and ends the answer, is a visit that happened or is planned, or is an
    observation a note repeats. A note may not carry other guidance either."""
    def plain(sentence):
        return advised(sentence) or bool(VISIT.fullmatch(sentence)) and not (
            CALLS_FOR.search(sentence) or NOT_A_FACT.search(sentence) or LEANS.search(sentence) or URGENT.search(sentence) or SIGNS.search(sentence) or CONTACT.search(sentence))

    noted = [REF.sub("", sentence).replace(" .", ".") for item in notes for sentence in sentences(item)]
    if any(is_guidance(sentence) and not plain(sentence) for sentence in noted):
        return None
    said, reassured = {care_words(sentence) for sentence in noted}, any(
        JUST_WORRIED.fullmatch(sentence) and DOCTOR.search(sentence) for sentence in noted)
    listed = what_the_list_says(read, notes)
    cited = set(REF.findall(" ".join(notes)))
    kept, ending = [], False
    rows = [row for row in map(str.strip, text.split("\n")) if row]
    parts = [(sentence, prose_row(row)) for row in rows for sentence in sentences(words_of(row)) if not is_caveat(sentence)]
    if len(parts) > SENTENCE_LIMIT or any(len(sentence) > 2 * NOTE_CHARS for sentence, _ in parts):
        return None
    for (sentence, prose), (after, after_prose) in zip(parts, [*parts, ("", True)][1:], strict=True):
        bare, uncited = REF.sub("", sentence).replace(" .", "."), set(REF.findall(sentence)) - cited
        care, covered = is_care(bare), care_words(sentence) in said or reassured and JUST_WORRIED.fullmatch(bare)
        # An uncited one's source keeps the sentence itself, below.
        told = not care and (uncited or ADD_IT.fullmatch(bare) or restated(bare, listed))
        if ending and not advised(bare) or not (told or prose and plain(bare) or covered and not is_guidance(bare)):
            return None
        ending = ending or advised(bare)
        if uncited and not care and (LEANS.search(bare) or GOES_ON.match(after) or not prose or not after_prose):
            return None
        if uncited or (care or plain(bare)) and not covered:
            kept.append(note(sentence))
    return [item for item in dict.fromkeys(kept) if item not in notes]


COUNTS = ("none", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten")


def bottle_mix(read, notes):
    """What the Feeds line leaves out: how many bottles were formula and how many breast milk, when there were both and
    no note gives those counts."""
    formula, milk = (read["totals"].get("feeding", {}).get(key) or 0 for key in ("formula_count", "breast_milk_count"))
    counted = [re.compile(rf"\b(?:{'|'.join((str(count), *COUNTS[count:count + 1]))}) (?:(?:bottles?|were|was|of) ){{0,3}}{kind}\b", re.I)
               for count, kind in ((formula, "formula"), (milk, "breast ?milk"))]
    if any(all(kind.search(item) for kind in counted) for item in notes):
        return []
    return [f"{plural(formula, 'formula bottle')} and {plural(milk, 'breast milk bottle')}."] if formula and milk else []


TOTALS, JOINING = part_words(" ".join(TOTAL_WORDS)), part_words(" ".join(GLUE))
COMPARING = TOTALS | {"before", "previou", "compared", "yesterday", "fewer", "lower", "more"}


def day_answer(read, refs, notes=(), kept=(), notices=()):
    """(plain, rich or None, the published words without the app's own rows: plain and marked).

    The app's lead, the app's lines, each note as a bullet, any kept sentence of the answer, each of the server's
    notices as its own paragraph, word for word, then the caveat: the app reads the caveat only as the last row.
    """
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


def asked_period(question, read):
    """Whether the day read is the one the question names, when it names one: "24 hours", "yesterday" or "today"."""
    if span := SPAN.search(question):
        return read["date"] == LAST_24H and span[1].lower() in {"24", "twenty-four"}
    today = date.fromisoformat(read["today"])
    back = {"today": 0, "yesterday": 1, "day before yesterday": 2}
    named = {(today - timedelta(days=back[found.lower()])).isoformat() for found in NAMED_DAY.findall(question)}
    return not named or read["date"] in named  # With two named, the lead says which is listed.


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

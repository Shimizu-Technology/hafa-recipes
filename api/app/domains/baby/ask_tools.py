"""What Ask's model may read. Read-only, argument-checked, and scoped on the server for every round."""

import asyncio
import copy
import json
import logging
import re
from datetime import date, timedelta
from typing import Literal, NamedTuple
from uuid import UUID

from fastapi import HTTPException
from pydantic import Field
from sqlalchemy import func, or_, select

from app.domains.baby import ask_layout, ask_records, ask_timing
from app.domains.baby.ask_care import feed_details, latest_care, milestones, observe, range_totals
from app.domains.baby.ask_child import (
    CATEGORY_LIMIT,
    UNSCOPED,
    allows,
    category_posts,
    general_event,
    is_general,
    names_a_child,
    record_condition,
    scoped_records,
    unassigned_log,
)
from app.domains.baby.ask_format import without_live_refs_in
from app.domains.baby.ask_gate import search_age_choice
from app.domains.baby.ask_labor import (
    BIRTH_DAY_ENTRIES,
    ask_readable,
    asks_about_birth_day,
    labor_details,
    read_stamp,
    saved_time,
    timeline,
)
from app.domains.baby.ask_profile import profile_details
from app.domains.baby.ask_research import (
    AGE_GIVEN,
    OTHER_CHILD,
    TOOL_RULES,
    clean_query,
    overlaps,
    research_for,
    rough_age,
    strings_in,
)
from app.domains.baby.ask_safety import SAFETY_RULES, must_research_first
from app.domains.baby.lifecycle import now, owned, readable_journal_children, readable_visit_events
from app.domains.baby.models import BabyChild, BabyMembership, BabyRecord, BabySpaceMember
from app.domains.baby.queries import (
    child_timing,
    is_labor_record,
    not_labor_condition,
    records_query,
    row_scope,
)
from app.domains.baby.schemas import DomainModel
from app.domains.baby.stats import (
    care_stats,
    custom_days,
    day_start,
    last_days,
    rolling_24h,
)

logger = logging.getLogger(__name__)
TODAY_READ_SECONDS = 5  # The answer is written; the lines aren't worth a long wait.

NOT_AVAILABLE = "not_available_for_this_question"
NOT_THIS_CHILD = "only_the_chosen_child"
CHANGE_TOOL = "prepare_changes"
POST_TOOLS = frozenset({"open_entry", "research_trusted"})
MAX_CALLS_PER_ROUND = 8
RESULT_CHARS = 30_000
RESULT_BYTES = 30_000
MIN_TOOL_BYTES = 128
QUESTION_TOOL_BYTES = 120_000
BRIEF_EXCERPT, FULL_EXCERPT = 1500, 7000
LIST_LIMIT, DAY_LIMIT, EVENT_LIMIT = 12, 60, 60
QUERY_INPUT_CHARS = 600
# "Has the stump come off?" finds a note that says "umbilical cord", and the other way round.
CORD_WORDS = ("umbilical", "cord", "stump", "belly button", "navel")
CORD_SEARCH = re.compile(r"\b(?:umbilical|cord|stump|navel|belly[- ]?button)\b", re.I)
RECORD_FIELD_CHARS = 120
SAVED_KINDS = ("source", "collection", "question", "routine", "milestone", "custom")
# Care logs, searched by what was written on them. Calendar events have their own tool.
LOG_KINDS = ("feeding", "sleep", "diaper", "spit_up", "pumping", "medicine", "temperature", "growth",
             "contraction", "kick_session", "custom")
# A log's words beside its title and notes: names, doses, labels and the choices tapped. Never ids or photos.
LOG_TEXT_FIELDS = ("name", "dose", "label", "unit", "method", "contents", "side", "type", "size", "color", "texture",
                   "texture_note", "strength", "position")
# Saved posts and journal entries have their own tools; a day's log is what was recorded that day.
NOT_IN_DAY_LOG = ("source", "collection", "journal")
# Which private reads a question may use comes from her words alone, settled before anything is read.
# A saved post, an import or a fetched page is only ever text, so none of them can add to this.
# When these miss, Ask says it can't look there and she can ask again: it says less, not more.
LOG_QUESTION = re.compile(
    r"\b(feed\w*|fed|ate|eat\w*|nurs\w*|breast\w*|bottle\w*|formula|pump\w*|sleep\w*|slept|nap\w*|woke|awake|diaper\w*|"
    r"poo\w*|pee\w*|wet|dirty|stool\w*|texture\w*|contraction\w*|kick\w*|medicine\w*|meds?|medication\w*|prescri\w*|antibiotic\w*|dose\w*|dosage|gave|given|"
    r"spit\w*|spat|vomit\w*|puk(?:e\w*|ing)|thr(?:ows?|ew|owing|own) up|"
    r"tylenol|acetaminophen|paracetamol|ibuprofen|motrin|advil|vitamin\w*|prenatal\w*|supplement\w*|blood pressure|bp|temperature|growth|weight|"
    r"stats?|totals?|calendar|appointment\w*|visit\w*|event\w*|schedule\w*|birthday\w*|baptism|due|doctor)\b",
    re.I,
)
# A note can be on any log, so asking about notes may search logs' words: search_logs alone, with no care context and
# no child-level reads. A question naming a saved post or the journal is about that, not about logs.
NOTES_QUESTION = re.compile(r"\b(notes?|noted|note down|written down|wrote down)\b", re.I)
# Saved reading. A question about it reads no logs, whatever time words it has, unless it names a log too.
SAVED_CONTENT = re.compile(r"\b(posts?|videos?|articles?|links?|categor\w+)\b", re.I)
NOT_LOG_NOTES = re.compile(rf"{SAVED_CONTENT.pattern}|\b(journal\w*|diary|diaries)\b", re.I)
# Words about when or how much, which say what to read only beside something to read about.
GENERAL_QUESTION = re.compile(
    r"\b(log|logs|logged|count|how many|how much|how often|last time|when did|today|tonight|yesterday|morning|afternoon|"
    r"evening|week|weeks|month|months|day|days|date|dates|next|upcoming|happen\w*|going on|doing|update\w*|recap|"
    r"overview|everything|lately|recent\w*|how(?:'s| is| was| has| have))\b",
    re.I,
)
# A recap of her own night or last hours, and nothing else: "Summarize the last 24 hours.", "How did she do last night?".
# Not "How did I feel last night?", "Tell me about overnight swaddling" or "Tell me about the last 24 hours of labor".
RECAP = re.compile(r"\s*(?i:(?:please )?(?:how did|how was|what happened|summari[sz]e|recap|tell me about))"
                   r"(?: (?:(?i:her|his|she|he|the baby)|(?!I\b)[A-Z][\w.'-]*(?= do\b))(?i: do)?)?"
                   r" (?i:last night|overnight|the night|(?:the )?(?:last|past) (?:[0-9]+|twenty-four) hours)"
                   r"(?i: (?:go|going|for her|for him))?[\s?.!]*")
# A milestone question reads saved milestones and nothing else: not the day's logs, totals or medicine.
MILESTONE_QUESTION = re.compile(
    r"\b(milestone\w*|firsts|first (?:words?|steps?|tooth|smile|laugh)|crawl\w*|roll(?:ed|ing)? over|"
    r"walk(?:ed|ing)|sat up|sitting up|smil\w*|teeth|tooth|teething)\b",
    re.I,
)
# Shots, growth, visits and checklists, read as saved for one child. Never the day's logs or totals on their own.
RECORD_TOPICS = {
    "shots": re.compile(r"\b(shots?|vaccin\w*|immuni[sz]\w*|jabs?|hep(?:atitis)? b|mmr|rotavirus|dtap|tdap|ipv|hib)\b", re.I),
    "growth": re.compile(r"\b(grow\w*|weigh\w*|height|length|tall\w*|head (?:size|circumference|measurement)|"
                         r"measurements?|how long (?:is|was) (?:she|he|my baby))\b", re.I),
    "appointments": re.compile(r"\b(appointments?|visits?|check-?ups?|doctor|pediatrician|paediatrician|clinic|"
                               r"tests?|results?|labs?)\b", re.I),
    "lists": re.compile(r"\b(checklists?|lists?|to-?dos?|packing list)\b", re.I),
}
# Remove only the personal reference before matching child topics. A second reference to the
# same kind of record ("my weight and her weight") must still offer both reads.
PARENT_PROVIDER = r"(?:doctor|midwife|ob(?:[-/ ]?gyn)?)(?:'?s)?"
# Stop a personal description at another subject, including phone typing without
# apostrophes ("my daughters", "my 2 month olds"). The specialty itself can be anything.
CHILD_SUBJECT = (
    r"his|her|their|she|he|little|children|babies|"
    r"(?:baby|child|newborn|infant|toddler|kid|girl|boy|twin|(?:[\w-]+-)?old|youngest|eldest|"
    r"(?:grand|step)?(?:daughter|son|child))s?"
)
SUBJECT_BREAK = rf"and|or|but|then|for|about|with|my|our|your|{CHILD_SUBJECT}"
PERSONAL_RECORD = re.compile(
    r"\b(?:i (?:weigh|weighed)|"
    r"(?:the doctor (?:(?:say|said|tell me|call) )?(?:at|during|about|for) )?my\s+"
    rf"(?:(?!(?:{SUBJECT_BREAK})\b)(?:[\w/-]+(?:'s)?|{PARENT_PROVIDER})\s+){{0,6}}"
    r"(?:weight|measurements?|appointments?|visits?|check-?ups?|follow[ -]?ups?|"
    rf"(?:tests?|labs?)(?: results?)?|results?|{PARENT_PROVIDER}|clinic|ultrasound)"
    rf"(?: with (?:the |my )?{PARENT_PROVIDER})?)\b",
    re.I,
)
JOURNAL_QUESTION = re.compile(
    r"\b(journal\w*|diary|wrote|written|write|my notes?|i noted|did i note|note down|jot\w*|i said|did i say|feeling\w*|felt|mood|emotion\w*)\b",
    re.I,
)
# Whether, or when, something happened: "Has her cord fallen off?", "Did we give her a bath?", "Is her cord off yet?".
# Not "When is it safe to ..." or "Can babies have water yet?", which ask about babies in general.
HAPPENED = re.compile(
    r"^\W*(?:(?:hi|hey|ok(?:ay)?|so|and|but|um+|also|wait|please|do you know (?:if|when)|can you (?:tell me|check) (?:if|when))\W+){0,3}"
    r"(?:(?:did|has|have|had|hasn't|haven't|didn't|when (?:did|was|were|has|have|had)|"
    r"(?:what|where|who|how|what (?:day|date|time)) (?:did|was|were))\b"
    r"|(?:is|are|isn't|was) [^.?!\n]{0,80}\b(?:yet|still)\b)",
    re.I,
)
# Her baby, by a pronoun, "your" said to the baby, or the cord every newborn has. Never babies in general.
ABOUT_BABY = re.compile(r"\b(?:she|he|she's|he's|her|hers|him|his|(?:my|our|the) (?:baby|newborn|infant|daughter|son|little one)(?:'s)?)\b", re.I)
ABOUT_US = re.compile(r"\b(?:i|i've|my|we|we've|us|our|your|first|doctor|pediatrician|umbilical|cord|stump|belly[- ]button)\b", re.I)
# Saved reading without its own word: "my saved sleep plan", "Did my tea recipe mention mint?".
SAVED_WORDS = re.compile(r"\b(?:sav(?:e|es|ed|ing)|librar(?:y|ies)|bookmark\w*|sources?|collections?|imported|plans?|recipes?|guides?|books?|tips?)\b", re.I)
# "What did the AAP say about her sleeping on her back?" and "Is it safe for her yet?" are for trusted sources.
GENERAL_ADVICE = re.compile(r"\b(?:aap|cdc|acog|nhs|fda|nih|who say|who recommend|is it (?:safe|okay|ok|normal)|(?:ready|old enough) (?:for|to))\b", re.I)
# A day's own question is answered by that day's log. "When did" and "happen" alone ask about any day.
DAY_QUESTION = re.compile(r"\b(?:log|logs|logged|how (?:many|much|often)|today|tonight|yesterday|last night|overnight|this (?:morning|"
                          r"afternoon|evening)|last time|going on|lately|recently|day (?:go|been)|"
                          r"(?:mon|tues|wednes|thurs|fri|satur|sun)day|"
                          r"(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|"
                          r"nov(?:ember)?|dec(?:ember)?) [0-9]{1,2})\b", re.I)
TOOL_GUIDE = (
    "Only the tools offered can be used for this question, and an entry that isn't available can't be read. If answering "
    "needs something else, say so and suggest she ask about it directly. "
    "Look things up with your tools before answering; they read only what this parent can see. Saved text "
    "rarely uses the parent's exact words, so if a search finds little, try other words for the same thing "
    "(nursing for breastfeeding). Prefer the fewest tools that answer the question. When she asks how her baby is doing, or "
    "whether something is enough, normal or okay, read what was logged about it before you answer: care_stats for feeds, "
    "diapers, spit-ups and sleep, growth for weight, and search_logs for what the notes say. A search shows part of a long entry: "
    "if one is marked partial and the question needs more of it, read it with open_entry. A tool returning an error "
    "field could not read that: say you couldn't check it, never that nothing was logged, and never guess. "
    "Never count entries yourself. Any total comes from care_stats or day_log's totals, which the app computes and "
    "the Stats screen also shows. For one calendar day use day_log, which also has every note logged that day; "
    "care_stats is for 24h and for several days. For 'this week' or 'the past week' use range 7d, which is what Stats calls a week, "
    "and say which dates it covers. Report totals as what was logged. Today so far is partial. "
    "Spit-ups and vomits are counted apart in spit_ups and never taken off what was fed. "
    "Care logs keep their own notes: for anything written on a log, such as a formula or brand, a medicine, how a "
    "feed or diaper went or a custom log's name, use search_logs, which reads every log's notes this parent may see. "
    "To say when something started or first happened, use search_logs with oldest_first. Its entries come in date "
    "order, each with the words it matched, and always include the earliest mention of each word: give the local "
    "date and time of the earliest entry that matches what she asked about, as the earliest logged. If that result's "
    "all_shown is false or it lists boundary_missing, say it's the earliest (or latest) you can see, never that it "
    "was the first. A status of no_search_words means try longer or other words. "
    "For the newest feed, diaper, sleep or spit-up use latest_care; for milestones and firsts use milestones. Give the date, the "
    "local time in the time_zone the result names and each amount in the unit it was logged in; never add mL and oz "
    "together. If a tool marks its coverage or a list incomplete, say what is missing and never infer absence. "
    "A status of none_logged means nothing was logged, never zero and never that it didn't happen; "
    "in_progress is still going; end_not_usable is a sleep logged without a usable end; not_logged means that detail "
    "wasn't entered. Say what coverage says is missing, and if daily_detail is not full, that the days were shortened. "
    "For family visits and other calendar events use events. For a parent's weight use day_log with child_id "
    "'none'. Never substitute child records for a parent's or family records. Ask who they mean if unclear. "
    "For a child's shots use shots, for weight, length and head use growth, for doctor visits and tests use "
    "appointments and for the child's checklists use lists. They hold only what was saved for that child: never say a "
    "shot is due, late or missing from them alone, never guess a percentile or a measurement she didn't log, and "
    "never say what a visit or test found. A result_status of pending means the result hasn't come back. "
    "When she asks whether or when something happened to her or the baby, such as the cord stump coming off or a first bath, it "
    "may be saved anywhere: if the first place has nothing, try the others offered that could hold it (journal, search_saved, "
    "search_logs, milestones) before you say you can't tell, and before or without research_trusted. A title can be the whole entry: a photo "
    "saved as 'First bath at 4pm' says it happened. Answer first with what the entry says, in its own words (mostly, "
    "almost), and its date. If none of them has it, say you found no entry about it, without proposing one unless she asks; don't "
    "answer with what is usual for babies unless she asks. A question that calls the baby 'you' or 'your' is about the baby. "
    "For labor, the birth and recovery use birth_day; the journal tool leaves those entries out. " + BIRTH_DAY_ENTRIES
)



class Tool(NamedTuple):
    schema: dict  # The description and strict JSON schema the model is shown.
    arguments: type[DomainModel]  # What arrives is checked again here, whatever the model sends.
    read: object


TOOLS = {}
TOOL_PERMISSIONS = {}


def tool(name, description, arguments, properties, *, permission="saved"):
    """Register a read. Strict schemas need every property listed, so optional ones are nullable."""

    def register(read):
        TOOL_PERMISSIONS[name] = permission
        TOOLS[name] = Tool(
            {
                "description": description,
                "parameters": {
                    "type": "object",
                    "properties": properties,
                    "required": list(properties),
                    "additionalProperties": False,
                },
            },
            arguments,
            read,
        )
        return read

    return register


CHILD_PROPERTY = {
    "type": ["string", "null"],
    "description": "A child id from baby_profile, 'none' for logs with no child, or null for the child in focus.",
}


def unavailable(reason):
    return {"error": reason}


def permissions_for(question):
    """What this question may read. Saved posts are what Ask is for, so any question can reach those."""
    text = (question or "").replace("\u2019", "'")
    milestone = bool(MILESTONE_QUESTION.search(text))
    remaining, personal = PERSONAL_RECORD.subn(" ", text)
    # "List her shots" is a request for shots, not a saved checklist.
    remaining = re.sub(r"^\s*(?:please )?list\s+", "", remaining, flags=re.I)
    topics = {name for name, pattern in RECORD_TOPICS.items() if pattern.search(remaining)}
    explicit_log = LOG_QUESTION.search(text)
    if topics:
        explicit_log = any(word.lower() not in {"growth", "weight", "appointment", "appointments", "visit", "visits",
                                                "doctor", "given", "gave", "due", "schedule"}
                           for word in LOG_QUESTION.findall(text))
    recap = RECAP.fullmatch(text)
    general = (GENERAL_QUESTION.search(text) or recap) and not milestone and not topics and not SAVED_CONTENT.search(text)
    logs = bool(personal or explicit_log or general)
    return {
        "saved",
        *(("milestones",) if milestone else ()),
        *topics,
        *(("logs",) if logs else ()),
        *(("log_notes",) if not logs and NOTES_QUESTION.search(text) and not NOT_LOG_NOTES.search(text) else ()),
        *(("journal",) if JOURNAL_QUESTION.search(text) else ()),
        *(("birth_day",) if asks_about_birth_day(text) else ()),
    }


def general_reads(question, child_names, permissions):
    """Keep ambiguous calendar and weight reads available without attaching all care context."""
    if "logs" in permissions or not question:
        return set()
    text = question.replace("’", "'")
    if re.search(rf"\b(?:{CHILD_SUBJECT})\b", text, re.I) or any(
        re.search(rf"\b{re.escape(part)}\b", text, re.I) for name in child_names for part in name.split()
    ):
        return set()
    reads = set()
    if "appointments" in permissions and re.search(r"\b(?:appointments?|visits?|doctor)\b", text, re.I):
        reads.add("calendar")
    if "growth" in permissions and re.search(r"\bweigh\w*\b", text, re.I):
        reads.add("parent_weight")
    return reads


# "How much did the doctor say ...?", "The doctor said something, what was it?": what a clinician told her is in a note. Only a
# question about what was said, never one that mentions it on the way: "My doctor recommended lecithin, is there evidence?".
CLINICIAN = (r"(?:(?:dr\.?|doctor)\s+[\w'-]+|(?:the|her|his|our|my|their) (?:doctor|pa?ediatrician|ped|midwife|nurse|ob(?:[-/ ]?gyn)?|lactation consultant))")
SAID = r"(?:say|said|tell|told|recommend(?:ed)?|suggest(?:ed)?|advised?|prescribed?|mention(?:ed)?)"
DOCTOR_SAID = re.compile(
    rf"\b(?:did|what) {CLINICIAN}\b[^.?!\n]{{0,20}}\b{SAID}\b|\b(?:what|which)\b[^.?!\n]{{0,20}}\b{SAID} by {CLINICIAN}\b"
    rf"|\b{CLINICIAN}\b[^.?!\n]{{0,20}}\b{SAID}\b[^?\n]{{0,60}}\bwhat (?:was (?:it|that)|did (?:she|he|they) say)\b", re.I,
)


def written_reads(question, child_names, permissions, *, opened=False):
    """Whether, when or how something happened to her family may be in what she wrote down: the journal, and log notes.

    A moment is saved wherever was handy, often as a titled photo in the journal, so "Has her cord fallen off?" can't be
    left to name the right place. It's still her own words that allow it, and never a question about saved reading. With
    an entry ``opened``, "Did she say when it happens?" is about that entry, so only the baby's name reaches further.
    """
    text = (question or "").replace("\u2019", "'")
    if not (HAPPENED.search(text[:400]) or DOCTOR_SAID.search(text)) or any(words.search(text) for words in (SAVED_CONTENT, SAVED_WORDS, GENERAL_ADVICE)):
        return set()
    names = [part for name in child_names for part in name.split() if len(part) > 1]
    if not any(re.search(rf"\b{re.escape(name)}\b", text, re.I) for name in names) and (
            opened or not (ABOUT_BABY.search(text) or ABOUT_US.search(text) or DOCTOR_SAID.search(text))):
        return set()
    # Naming the journal means the journal, as it always has.
    return {"journal"} if "logs" in permissions or NOT_LOG_NOTES.search(text) else {"journal", "log_notes"}


JUDGED = re.compile(r"\b(?:enough|normal|okay|ok|fine|good|well|healthy|gain\w*|losing|on track|small|big|worr\w*|too|should|why)\b", re.I)


# Two questions about the open baby that name nobody. The whole question has to be one of these: beside any other words,
# such as another child's rash, they could be about someone else. Not "How can I make more milk?", which asks for advice.
ABOUT_THE_OPEN_BABY = re.compile(
    r"\W*(?:(?:hi|hey|ok(?:ay)?|so|and|but|also|wait|please)\W+){0,3}(?:"
    # Her milk supply, which the baby's weight and diapers show.
    r"(?:am i|do i|i'm not|i am not|i don't(?: think| feel like)?(?: i'm| i am| i)?|how do i know (?:if|that) (?:i'm|i am|i))"
    r"(?: (?:even|really|still))?(?: (?:making|producing|pumping|giving|have|having|make|produce|pump))? enough (?:breast ?)?milk"
    r"(?: for (?:her|him|my baby|the baby))?"
    r"|do i have (?:a )?low (?:breast ?)?(?:milk )?supply|(?:i think )?my (?:breast ?)?(?:milk )?supply is (?:low|dropping|drying up)"
    r"|is my (?:breast ?)?(?:milk(?: supply)?|supply)(?: (?:too|really|getting|still))? (?:enough|low|okay|ok|good|fine|normal|dropping|drying up)"
    # Anything at all to worry about.
    r"|(?:is there )?anything (?:i should|i need to|to) (?:be )?(?:worry|worried|concerned)(?: about)?"
    r"|(?:is there )?anything (?:concerning|worrying)"
    r"|(?:should i|do i need to) (?:be )?(?:worry|worried|concerned)(?: about (?:anything|something)| at all)?"
    r")(?: right now| today)?\W*", re.I,
)


def about_her_baby(question, child_names, permissions, *, opened=False):
    """Her logs and the baby's growth, for any question about her own baby: "Is she okay?" can't be answered without them.

    Never a question that already names one kind of record, such as shots, a milestone or a plain measurement, or one about
    something she saved. With an entry ``opened``, "she" may be someone in that entry, so only the baby's name reaches further.
    """
    text = (question or "").replace("\u2019", "'")
    if permissions & {"milestones", "journal", "birth_day", "shots", "appointments", "lists", "log_notes"} or SAVED_CONTENT.search(text) or SAVED_WORDS.search(text):
        return set()
    if "growth" in permissions and not JUDGED.search(text):  # "How tall is she now?" is one lookup.
        return set()
    names = [part for name in child_names for part in name.split() if len(part) > 1]
    # Not "a baby": a child saved as "Baby" isn't every baby.
    if any(re.search(rf"(?<!\ba ){re.escape(name)}\b", text, re.I) for name in names) or (not opened and (ABOUT_BABY.search(text) or ABOUT_THE_OPEN_BABY.fullmatch(text))):
        return {"logs", "growth"}
    return set()


def look_first(question, permissions):
    """The journal, before anything else, when she asks whether something happened that no other tool is named for.

    Or what her doctor said: that's in what she wrote down, whatever it was about.
    """
    text = (question or "").replace("\u2019", "'")
    if "journal" in permissions and "birth_day" not in permissions and DOCTOR_SAID.search(text):
        return True
    named = (LOG_QUESTION, MILESTONE_QUESTION, DAY_QUESTION, *RECORD_TOPICS.values())
    return ("journal" in permissions and "birth_day" not in permissions and bool(HAPPENED.search(text[:400]))
            and not any(pattern.search(text) for pattern in named))


def first_tools(question, permissions):
    if must_research_first(question):
        return ["research_trusted"]
    return ["journal"] if look_first(question, permissions) else []


def offered(name, permissions):
    """A care question can also reach milestones; a milestone question reaches only those."""
    if (name == "events" and "calendar" in permissions) or (name == "day_log" and "parent_weight" in permissions):
        return True
    if name == "search_logs" and "log_notes" in permissions:
        return True
    permission = TOOL_PERMISSIONS.get(name, "saved")
    return permission in permissions or (permission == "milestones" and "logs" in permissions)


def permission_for_kind(kind):
    if kind == "journal":
        return "journal"
    return "saved" if kind in SAVED_KINDS else "logs"


def notes_only(tools, kind):
    """A log kind this question reaches only because it asks about notes."""
    return kind in LOG_KINDS and "log_notes" in tools.permissions and permission_for_kind(kind) not in tools.permissions


def may_read_kind(tools, kind):
    """A question about notes reads care logs only by their words, through search_logs and what it found."""
    return permission_for_kind(kind) in tools.permissions or (kind in LOG_KINDS and "log_notes" in tools.permissions)


def tool_fields(may_use_tools, forced, permissions):
    """What this question may use, and how this round. A required first tool is used once."""
    choice = "auto" if may_use_tools else "none"
    if may_use_tools and forced:
        choice = {"type": "function", "name": forced.pop(0)}
    descriptions = {}
    if "logs" not in permissions:
        descriptions = {
            "events": "General calendar events only. Use appointments for child visits. Pass null for child_id.",
            "day_log": "Only parent weight entries for this date. Pass 'none' for child_id. No other logs or totals.",
        }
    return {
        "tools": [
            {"type": "function", "name": name, "strict": True, **tool.schema,
             "description": descriptions.get(name, tool.schema["description"])}
            for name, tool in TOOLS.items()
            if offered(name, permissions)
        ],
        "tool_choice": choice,
    }


def wire_bytes(value):
    """Use the same UTF-8 JSON envelope the provider's admission measures."""
    return len(json.dumps(value, ensure_ascii=False).encode("utf-8"))


# List tools have separate completeness flags. Preserve their shape when a later round has less space.
TOOL_LIST_FLAGS = {
    "entries": "all_shown", "events": "all_events_shown", "appointments": "all_shown",
    "lists": "all_shown", "measurements": "all_shown", "milestones": "all_shown", "shots": "all_shown",
}


def packed_output(item, result):
    return {**item, "output": json.dumps({"untrusted_data": result}, ensure_ascii=False, separators=(",", ":"))}


def fit_result_list(item, result, field, allowance):
    flag = "all_entries_shown" if "all_entries_shown" in result else TOOL_LIST_FLAGS[field]
    rows = result[field]
    if field == "lists":
        # Checklist summaries retain their counts and IDs when the individual labels don't fit.
        rows = [{**row, "items": [], "all_items_shown": False} if row["items"] else row for row in rows]
        compact = packed_output(item, {**result, field: rows})
        if wire_bytes(compact) <= allowance:
            return compact

    # The first match for each search word is more useful than another match for a word already shown.
    boundaries = {}
    if field == "entries" and "order" in result:
        for index, row in enumerate(rows):
            for word in row.get("matched_words", ()):
                boundaries.setdefault(word, index)
    important = set(boundaries.values())
    order = sorted(range(len(rows)), key=lambda index: (index not in important, index))
    best = packed_output(item, {field: [], flag: False})
    if wire_bytes(best) > allowance:
        return None

    low, high = 0, len(rows) - 1
    while low <= high:
        count = (low + high) // 2
        selected = set(order[:count])
        clipped = {**result, field: [rows[index] for index in sorted(selected)], flag: False}
        if not count and "status" in clipped:
            clipped["status"] = "incomplete"
        missing = set(result.get("boundary_missing", ())) | {
            word for word, index in boundaries.items() if index not in selected
        }
        if missing:
            clipped["boundary_missing"] = sorted(missing)
        candidate = packed_output(item, clipped)
        if wire_bytes(candidate) <= allowance:
            best = candidate
            low = count + 1
        else:
            high = count - 1
    return best


def trim_tool_output(item, allowance):
    if wire_bytes(item) <= allowance:
        return item
    result = json.loads(item["output"]).get("untrusted_data")
    if isinstance(result, dict):
        packed = packed_output(item, result)
        if wire_bytes(packed) <= allowance:
            return packed
        field = next((key for key in TOOL_LIST_FLAGS if isinstance(result.get(key), list)), None)
        if field:
            return fit_result_list(item, result, field, allowance) or {
                **item, "output": json.dumps({"error": "tool_output_budget"})
            }
        if result.get("daily_detail"):
            stats = fitted(result, fits=lambda value: wire_bytes(packed_output(item, value)) <= allowance)
            clipped = packed_output(item, stats)
            if wire_bytes(clipped) <= allowance:
                return clipped
            if "sources" in stats:
                stats["sources"] = {**stats["sources"], "records": [], "all_shown": False}
                clipped = packed_output(item, stats)
                if wire_bytes(clipped) <= allowance:
                    return clipped
    return {**item, "output": json.dumps({"error": "tool_output_budget"})}


def tool_record_ids(value):
    """Identifiers in structured tool data, including nested members and sources."""
    if isinstance(value, dict):
        for key, item in value.items():
            if key in {"id", "record_id", "event_id"} and isinstance(item, str):
                yield item
            elif isinstance(item, (dict, list)):
                yield from tool_record_ids(item)
    elif isinstance(value, list):
        for item in value:
            yield from tool_record_ids(item)


class AskTools:
    """One question's reads. ``tracked`` and ``citable`` are what the final recheck and citations use."""

    def __init__(self, *, user_id, client, personal_space_id, family, generation, zone, tracked, child_id=None,
                 check=None, provider=None, question="", focus_id=None, history=(), child_names=(), focus=UNSCOPED,
                 permissions=None, layout_names=(), every_read=False):
        self.user_id, self.client, self.personal_space_id = user_id, client, personal_space_id
        # Settled from her request before the first round. Nothing the model or a stored entry says can change it.
        self.focus = focus
        self.family, self.generation, self.zone, self.tracked = family, generation, zone, tracked
        self.child_id, self.check = child_id, check
        self.question, self.focus_id = question, focus_id
        self.child_names = tuple(child_names)
        # Every child this reader may see, only for the layout's check that no other child is named. Never offered to
        # a tool, the prompt or general_reads.
        self.layout_names = tuple(layout_names)
        self.can_change, self.changes = False, []  # What ask_changes prepared for the parent to save, and whether it may.
        self.every_read = every_read  # ask_direct: which reads to use is the model's choice, not the question's wording.
        self.permissions = (set(permissions) if permissions is not None else permissions_for(question))
        if not every_read:
            self.permissions.update(general_reads(question, self.child_names, self.permissions))
        # Never for one saved post, or with several children and none that may be read.
        if not every_read and not focus.source_id and (focus.child_id or not focus.scoped):
            self.permissions.update(about_her_baby(question, self.child_names, self.permissions, opened=bool(focus_id)))
            self.permissions.update(written_reads(question, self.child_names, self.permissions, opened=bool(focus_id)))
        self.citable, self.displays, self.logged, self.notes = {}, {}, {}, {}
        self.feeding_details = {}
        self.read_bytes = 0
        self.provider = provider
        self.read_texts, self.names = [], set()
        self.web_sources, self.research_failed = [], False
        self.history, self.searched = list(history), None
        self.tool_bytes = QUESTION_TOOL_BYTES
        self.search_query, self.search_frozen = None, False
        self.found_by_log_search = set()  # What search_logs returned: all a question about notes may open of a log.
        # An opened entry is read first, on its own.
        self.forced_tools = [] if every_read else [
            name for name in first_tools(question, self.permissions) if not (focus_id and name == "journal")]

    def instructions(self, base):
        return base + " " + TOOL_GUIDE + TOOL_RULES + SAFETY_RULES

    def request_fields(self, may_use_tools):
        fields = tool_fields(may_use_tools, self.forced_tools, self.permissions)
        if self.every_read and self.focus.source_id:  # A chat about one saved post reads that post.
            fields["tools"] = [item for item in fields["tools"] if item["name"] in POST_TOOLS]
        elif self.can_change:
            from app.domains.baby.ask_changes import SCHEMA

            fields["tools"].append(SCHEMA)
        return fields

    async def scope(self, db):
        """Access as of now. ``check`` also stops this read if consent or access changed since the question began."""
        from app.domains.baby.access import access_for
        from app.domains.baby.chat import chat_scopes

        if self.check:
            access = await self.check(db)
        else:
            access = await access_for(
                db, self.user_id, client=self.client,
                space_id=self.personal_space_id if self.family else None, generation=self.generation,
            )
        return chat_scopes(access)[0] if access.enabled else self.user_id

    async def read_named_today(self, summary_day):
        """Today, when the model named it from context_pack alone: read as day_log reads it, for the app's lines only.
        The same permission, child and counts as the tool, and nothing of it reaches the model or its citations."""
        from app.db.database import AsyncSessionLocal
        from app.domains.baby.provider import ContextChanged

        today = now().astimezone(self.zone).date().isoformat()
        if summary_day != today or any(read["date"] == today for read in getattr(self, "days", ())):
            return
        kept = {name: dict(getattr(self, name)) for name in ("citable", "displays", "logged", "notes", "feeding_details")}
        texts, days = list(self.read_texts), list(getattr(self, "days", ()))
        children = set(getattr(self, "read_children", set()))
        tracked = copy.deepcopy(self.tracked)  # The save-time check reads it: a read thrown away leaves no trace there.
        access_changed = succeeded = False
        try:
            async with asyncio.timeout(TODAY_READ_SECONDS), AsyncSessionLocal() as db:
                try:
                    owner = await self.scope(db)
                except (HTTPException, ContextChanged):
                    access_changed = True  # Consent or access changed while answering: discarded, as the gate does.
                    raise
                result = await self.call(db, owner, {"name": "day_log", "arguments": json.dumps({"date": today, "child_id": None})})
            # A refusal comes back as {"error": ...}, and a cut-off day remembers none: neither is a read of today.
            succeeded = not (isinstance(result, dict) and "error" in result) and len(getattr(self, "days", ())) > len(days)
        except Exception as failure:  # A failed read leaves the model's answer, without the lines.
            if access_changed:
                raise
            logger.warning("baby_ask_today_read_failed", extra={"error": type(failure).__name__})
        finally:
            if not succeeded:  # Failed, refused or cancelled: the read leaves no trace.
                self.days, self.read_children = days, children
                if tracked is not None:
                    self.tracked.clear()
                    self.tracked.update(tracked)
            for name, value in kept.items():
                setattr(self, name, value)
            self.read_texts = texts

    async def call(self, db, owner, call):
        if self.focus.source_id and call.get("name") not in POST_TOOLS:
            return unavailable(NOT_AVAILABLE)
        if self.can_change and call.get("name") == CHANGE_TOOL:
            from app.domains.baby.ask_changes import prepare

            return await prepare(self, db, owner, call.get("arguments"))
        tool = TOOLS.get(call.get("name"))
        if tool is None:
            return unavailable("unknown_tool")
        if not offered(call.get("name"), self.permissions):
            return unavailable(NOT_AVAILABLE)
        try:
            arguments = tool.arguments.model_validate_json(call.get("arguments") or "{}")
        except ValueError:
            return unavailable("invalid_arguments")
        try:
            return await tool.read(self, db, owner, arguments)
        except ChoiceNeeded as needed:
            return {"error": "choose_child", "children": needed.children}
        except NotThisChild:
            return unavailable(NOT_THIS_CHILD)
        except HTTPException as failure:
            if failure.status_code == 404:
                return unavailable("not_found")
            raise
        except ValueError:
            return unavailable("invalid_arguments")

    async def run(self, calls, count):
        from app.db.database import AsyncSessionLocal

        outputs = []
        for index, call in enumerate(calls):
            if index >= MAX_CALLS_PER_ROUND or self.tool_bytes - self.read_bytes < MIN_TOOL_BYTES:
                outputs.append(self.output(call, unavailable("too_many_tool_calls")))
                continue
            cited_before = set(self.citable)
            # A fresh look for each read: what was allowed a moment ago may not be now.
            with ask_timing.tool(call.get("name"), {*TOOLS, CHANGE_TOOL}):
                async with AsyncSessionLocal() as db:
                    owner = await self.scope(db)
                    await self.freeze_search(db, owner)
                    result = await self.call(db, owner, call)
            # Everything read is closed by now: nothing holds a session across a paid call.
            if isinstance(result, PendingResearch):
                with ask_timing.phase("research"):
                    result = await self.research(result, count)
            outputs.append(self.output(call, result, cited_before=cited_before))
        return outputs

    async def freeze_search(self, db, owner):
        """Her question, cleaned, before the first read. What's read after this can only stop the search."""
        if not self.search_frozen:
            self.search_query = clean_query(self.question, names=await people_names(self, db, owner))
            self.search_frozen = True

    async def research(self, pending, count):
        # One search per question: asking again gets the same findings, at no cost.
        if self.searched is None:
            self.searched = await self.search_once(pending, count)
        return self.searched

    async def search_once(self, pending, count):
        result, sources = await research_for(self.provider, count, query=pending.query, age=pending.age, amounts=self.every_read)
        if result["status"] != "ok":
            self.research_failed = True
            return result
        for source in sources:
            if source["url"] not in {known["url"] for known in self.web_sources}:
                self.web_sources.append({**source, "ref": f"S{len(self.web_sources) + 1}"})
        by_url = {known["url"]: known for known in self.web_sources}
        return {**result, "sources": [by_url[source["url"]] for source in sources]}

    def output(self, call, result, *, cited_before=None):
        if call.get("name") != "research_trusted":
            # The private-words check reads what was saved and what the model reads, which can differ.
            self.read_texts.extend(strings_in(result))
            cleaned = without_saved_refs(result)
            if cleaned != result:
                self.read_texts.extend(strings_in(cleaned))
            result = cleaned
        text = json.dumps({"untrusted_data": result}, ensure_ascii=False, default=str)
        item = {"type": "function_call_output", "call_id": call["call_id"], "output": text}
        # Even an exhausted read budget needs a small response for every call ID.
        allowance = min(RESULT_BYTES, max(MIN_TOOL_BYTES, self.tool_bytes - self.read_bytes))
        trimmed = trim_tool_output(item, allowance)
        self.read_bytes += wire_bytes(trimmed)
        shown = result if trimmed is item else json.loads(trimmed["output"]).get("untrusted_data")
        if call.get("name") == CHANGE_TOOL and not (shown or {}).get("changes"):
            self.changes = []  # The model was told there's none, so there's no card either.
        if trimmed is not item and cited_before is not None:
            # Keep the tool's citation list consistent even when called outside the answer loop.
            removed = set(tool_record_ids(result)) - set(tool_record_ids(shown)) - cited_before
            for identifier in removed:
                self.citable.pop(identifier, None)
        if call.get("name") == "search_logs":
            self.found_by_log_search.update(tool_record_ids(shown))
        return trimmed


def without_saved_refs(value):
    """Tool results without the [S#] tags saved text can hold, such as a copied answer or a saved suggestion.

    Only research_trusted offers refs. One read from her records looks like a source this question has, so the
    model may cite it, and an answer citing a ref nobody offered isn't shown.
    """
    return without_live_refs_in(value)


def search_terms(text):
    from app.domains.baby.chat import query_terms

    terms = query_terms(text)
    return list(dict.fromkeys([*CORD_WORDS, *terms]))[:10] if CORD_SEARCH.search(text) else terms


def as_data(value, chars=RECORD_FIELD_CHARS):
    """A stored value shown as a value: one line, quoted, and nothing the app would turn into a link or a reference."""
    plain = re.sub(r"https?://\S+|\[S?\d+\]", " ", str(value))
    return '"' + " ".join(plain.replace('"', "'").split())[:chars] + '"'


def logged_line(row, tools):
    """A medicine she logged, field by field as saved, so it reads as a record and can't read as an instruction."""
    if row.kind == "medicine":
        name, amount = row.data.get("name") or row.title, row.data.get("dose")
    elif row.kind == "custom" and row.data.get("label") == "Vitamins and medicine":
        value = row.data.get("value")
        name, amount = row.title, f"{value:g} {row.data.get('unit') or ''}".strip() if value is not None else None
    else:
        return None
    at = row.occurred_at.astimezone(tools.zone)
    when = at.strftime("%-I:%M %p") if at.date() == now().astimezone(tools.zone).date() else at.strftime("%b %-d at %-I:%M %p")
    who = "you" if row.app_user_id == tools.user_id else "someone you share with"
    return f"Medicine: {as_data(name)}. Amount: {as_data(amount) if amount else 'not saved'}. Logged by {who}: {when}."


async def entries(tools, db, owner, rows, *, terms=(), limit=BRIEF_EXCERPT, total=24_000):
    """Rows as the model reads them, each becoming citable and rechecked before the answer is saved."""
    from app.domains.baby.chat import display_excerpt, excerpt_for, record_text

    # A caller with no settled child gets no Birth day entry.
    rows, times = await ask_readable(db, owner, rows, getattr(getattr(tools, "focus", None), "child_id", None))
    readable = await readable_journal_children(db, rows, owner)
    links = await readable_visit_events(db, rows, owner)
    found = []
    for row in rows:
        from app.domains.baby.access import visit_for_reader

        row = visit_for_reader(row, owner, links)
        if total is not None and total <= 0:
            break
        excerpt = excerpt_for(row, list(terms), limit=limit if total is None else min(limit, total), zone=tools.zone,
                              raw_texts=getattr(tools, "read_texts", None))
        if total is not None:
            total -= len(excerpt)
        item = {
            "id": str(row.id),
            "title": row.title,
            "kind": row.kind,
            **saved_time(row, tools.zone, times),
            "revision": row.revision,
            "child_id": str(row.child_id) if row.child_id and (row.kind != "journal" or row.child_id in readable) else None,
            "excerpt": excerpt,
            "partial": len(excerpt) < len(record_text(row)) + len(labor_details(row) if is_labor_record(row) else ""),
            "source_url": row.data.get("url"),
            "evidence_type": "source_claim" if row.kind == "source" else row.data.get("provenance", "caregiver_observation"),
        }
        # Named for what they are, beside the excerpt: in it, what was made would read as what she drank.
        if row.kind == "feeding" and (held := {key: value for key, value in feed_details(row.data).items()
                                               if key in ("bottle_made_with", "same_bottle_as")}):
            item["bottle"] = held
        observe(tools, row, read_stamp(row, times))
        ask_layout.read_child(tools, item["child_id"])  # A second child's record, from any read, stops a day's list.
        tools.citable[item["id"]] = item
        if row.kind == "feeding":
            tools.feeding_details[item["id"]] = {**feed_details(row.data), "note": row.body or ""}
        line = logged_line(row, tools)
        if line:
            tools.logged[item["id"]] = line
        if row.body:
            tools.notes[item["id"]] = row.body
        tools.displays[item["id"]] = display_excerpt(row, list(terms))
        found.append(item)
    return found


async def child_list(tools, db, owner, *, scoped=False):
    query = select(BabyChild).where(row_scope(BabyChild, owner, tools.generation), BabyChild.deleted_at.is_(None))
    if scoped and tools.focus.scoped and not tools.focus.child_id:
        return []
    if scoped and tools.focus.child_id:
        query = query.where(BabyChild.id == tools.focus.child_id)
    return list(await db.scalars(query.order_by(BabyChild.name).limit(LIST_LIMIT)))


def in_focus(tools, query):
    """A chosen child's question reads that child and general entries: never a sibling or an unassigned log."""
    return scoped_records(query, tools.focus, tools.family)


def child_item(tools, child):
    today = now().astimezone(tools.zone).date()
    # The first revision read stands: a later read at a newer one must not hide that this answer used the older.
    tools.tracked["children"].setdefault(child.id, (child.space_id, child.generation, child.revision))
    item = {"id": str(child.id), "name": child.name, "stage": "unknown"}
    item.update(child_timing(child, today) or {})
    if item["stage"] == "baby":
        item["baby_age_days"] = (today - child.birth_date).days
    for key in ("due_date", "birth_date"):
        if getattr(child, key):
            item[key] = getattr(child, key).isoformat()
    return item


class PendingResearch(NamedTuple):
    query: str
    age: str | None = None


class ChoiceNeeded(Exception):
    def __init__(self, children):
        self.children = children


class NotThisChild(Exception):
    """Another child, or logs no child was given, when her question is about one chosen child."""


async def which_child(tools, db, owner, raw):
    """The child a read is about: the one named, the one in focus, or the only one there is."""
    child = await named_child(tools, db, owner, raw)
    ask_layout.read_child(tools, child)  # Before the read can fail: any read of a second child stops a day's list.
    return child


async def named_child(tools, db, owner, raw):
    if tools.focus.scoped:
        if raw is None or raw == str(tools.focus.child_id):
            return tools.focus.child_id
        if raw == "none":
            return None  # Her own logs; the reads keep unassigned child logs out.
        raise NotThisChild()
    if raw == "none":
        return None
    if raw is not None:
        return (await owned(db, BabyChild, owner, tools.generation, UUID(raw))).id
    if tools.child_id:
        return (await owned(db, BabyChild, owner, tools.generation, tools.child_id)).id
    children = await child_list(tools, db, owner)
    if len(children) > 1:
        raise ChoiceNeeded([child_item(tools, child) for child in children])
    return children[0].id if children else None


def nobodys_logs(tools, child):
    """Logs no child was given are no one's to answer about in a family, even one with no child profile yet."""
    return child is None and (tools.focus.scoped or tools.family)


class SearchArguments(DomainModel):
    query: str = Field(min_length=1, max_length=200)


@tool(
    "search_saved",
    "Search saved posts, categories, doctor questions, checklists, milestones and custom logs by words. "
    "Notes on feeds, diapers, sleep, medicine and other care logs are in search_logs; the journal is in journal.",
    SearchArguments,
    {"query": {"type": "string"}},
)
async def search_saved(tools, db, owner, arguments):
    from app.domains.baby.chat import ranked, term_matches

    terms = search_terms(arguments.query)
    query = in_focus(tools, records_query(owner, tools.generation).where(BabyRecord.kind.in_(SAVED_KINDS)))
    matched = bool(terms)
    if terms:
        matches = term_matches(terms)
        rows = list(await db.scalars(
            query.where(or_(*matches))
            .order_by(ranked(matches).desc(), BabyRecord.occurred_at.desc())
            .limit(LIST_LIMIT)
        ))
    else:
        rows = []
    if not rows:
        matched = False
        rows = list(await db.scalars(query.order_by(BabyRecord.occurred_at.desc()).limit(LIST_LIMIT)))
    return {"matched_words": matched, "entries": await entries(tools, db, owner, rows, terms=terms)}


class LogSearchArguments(SearchArguments):
    order: Literal["oldest_first", "newest_first"]


LOG_EXCERPT, LOG_TEXT_BUDGET = 700, 16_000
NO_SEARCH_WORDS = "no_search_words"


def log_terms(text):
    """Words to search logs by. A letter and a digit (A2, D3) count too: a formula or a vitamin can go by one."""
    short = [word.lower() for word in re.findall(r"\b(?:[a-z]\d|\d[a-z])\b", text, re.I)]
    return list(dict.fromkeys([*search_terms(text), *short]))[:10]


def log_text():
    return func.concat_ws(" ", BabyRecord.title, BabyRecord.body,
                          *(BabyRecord.data[key].astext for key in LOG_TEXT_FIELDS))


def general_log(tools, row):
    """In a family question about no child, a log nobody was given is read only if it's general, as day_log reads."""
    return row.child_id is not None or tools.focus.scoped or is_general(tools.focus, row)


def readable_log(tools, row):
    """The query's rules again, row by row: open_entry's, and day_log's for a log nobody was given in a family."""
    return (allows(tools.focus, row) and may_read_kind(tools, row.kind)
            and not (tools.family and (unassigned_log(row) or not general_log(tools, row))))


@tool(
    "search_logs",
    "Search care logs by what was written on them: each log's notes, a medicine's name, a custom log's name, and words "
    "such as formula, bottle, breast, wet, dirty or vomit. Covers feeds, bottles, pumping, diapers, sleep, spit-ups, "
    "medicine, temperature, growth, contractions, kicks and custom logs. Entries come in date order, oldest_first to "
    "find when something started or first happened, newest_first for the latest, and always include the first (or "
    "latest) log matching each word. Each has its record id, kind, local time, the words it matched and the text "
    "around them.",
    LogSearchArguments,
    {"query": {"type": "string"}, "order": {"type": "string", "enum": ["oldest_first", "newest_first"]}},
    permission="logs",
)
async def search_logs(tools, db, owner, arguments):
    from app.domains.baby.chat import term_matches

    terms = log_terms(arguments.query)
    if not terms:
        return {"status": NO_SEARCH_WORDS, "order": arguments.order, "entries": [], "all_shown": False}
    matches = term_matches(terms, log_text())
    base = in_focus(tools, records_query(owner, tools.generation).where(BabyRecord.kind.in_(LOG_KINDS)))
    if tools.family and not tools.focus.scoped:
        base = base.where(or_(BabyRecord.child_id.is_not(None), record_condition(tools.focus)))
    oldest = arguments.order == "oldest_first"
    when = (BabyRecord.occurred_at.asc() if oldest else BabyRecord.occurred_at.desc(), BabyRecord.id)

    async def matching(condition, limit):
        found = await db.execute(base.add_columns(*matches).where(condition).order_by(*when).limit(limit))
        return [(row, hits) for row, *hits in found]

    rows = await matching(or_(*matches), LIST_LIMIT + 1)
    shown = {row.id: (row, hits) for row, hits in rows[:LIST_LIMIT]}
    # "When did she start Brandmil?": each word's own first mention, however many logs another word matched earlier.
    # Only needed when more matched than fit, and only for a word none of the shown logs matched: a word that did
    # match one already has its first (or latest) log shown, since both lists share one order.
    if len(rows) > LIST_LIMIT:
        for index, match in enumerate(matches):
            if not any(hits[index] for _, hits in shown.values()):
                for row, hits in await matching(match, 1):
                    shown.setdefault(row.id, (row, hits))
    cited_before = set(tools.citable)
    kept = sorted((pair for pair in shown.values() if readable_log(tools, pair[0])),
                  key=lambda pair: pair[0].occurred_at, reverse=not oldest)
    found = await entries(tools, db, owner, [row for row, _ in kept], terms=terms, limit=LOG_EXCERPT, total=LOG_TEXT_BUDGET)
    words = {str(row.id): [term for term, hit in zip(terms, hits, strict=True) if hit] for row, hits in kept}
    # Each word's first (or latest) log, the one "when did it start" is answered from.
    boundaries = {}
    for row, _ in kept:
        for term in words[str(row.id)]:
            boundaries.setdefault(term, str(row.id))
    for item in found:
        item["matched_words"] = words[item["id"]]
    result = {"status": "matched" if found else "none_matched", "order": arguments.order, "entries": found,
              "all_shown": len(rows) <= LIST_LIMIT and len(found) == len(kept) == len(shown)}
    fit_logs(tools, result, terms, set(boundaries.values()), cited_before)
    missing = sorted(term for term, identifier in boundaries.items() if identifier not in {item["id"] for item in found})
    if missing:
        result.update(all_shown=False, boundary_missing=missing)
    return result


def fit_logs(tools, result, terms, keep, cited_before):
    """An oversized result reaches the model as nothing at all. Shorter excerpts first, then the logs no word needs
    as its first (or latest), from the far end; a word's own boundary log goes only when nothing else is left."""
    from app.domains.baby.chat import bounded

    found = result["entries"]
    # Room for a boundary_missing list added afterwards, so the note never pushes the result back over the limit.
    limit = RESULT_CHARS - 64 - sum(len(term) + 4 for term in terms)
    for chars in (300, 100):
        if output_chars(result) <= limit:
            return
        for item in found:
            if len(item["excerpt"]) > chars:
                item.update(excerpt=bounded(item["excerpt"], terms, chars)[:chars], partial=True)
    for boundary in (False, True):
        for item in reversed(list(found)):
            if output_chars(result) <= limit:
                return
            if (item["id"] in keep) == boundary:
                found.remove(item)
                result["all_shown"] = False
                if item["id"] not in cited_before:  # Another tool already gave it; the model may still cite it there.
                    tools.citable.pop(item["id"], None)


class EntryArguments(DomainModel):
    record_id: UUID


@tool(
    "open_entry",
    "Read one entry in full by its id, for any id a tool gave you.",
    EntryArguments,
    {"record_id": {"type": "string"}},
)
async def open_entry(tools, db, owner, arguments):
    row = await owned(db, BabyRecord, owner, tools.generation, arguments.record_id)
    if not (await ask_readable(db, owner, [row], tools.focus.child_id))[0]:
        return unavailable("not_found")
    labor = is_labor_record(row)  # Settled above, since a private check holds no child for `allows` to read.
    if not labor and not allows(tools.focus, row):
        return unavailable("not_found")
    if row.id != tools.focus_id and not ("birth_day" in tools.permissions if labor else may_read_kind(tools, row.kind)):
        return unavailable(NOT_AVAILABLE)
    if (row.id != tools.focus_id and not labor and notes_only(tools, row.kind)
            and not (str(row.id) in tools.found_by_log_search and readable_log(tools, row))):
        # Under a notes grant a log is read only as search_logs found it, by the same rules.
        return unavailable(NOT_AVAILABLE)
    if tools.family and unassigned_log(row):
        return unavailable("not_found")
    found = await entries(tools, db, owner, [row], limit=FULL_EXCERPT)
    if not found:  # It was removed, or stopped being theirs, since the read above.
        return unavailable("not_found")
    item = found[0]
    if row.kind == "collection":
        # A category is its posts: what "Ask about this category" is asking about, and nothing more.
        members = list(await db.scalars(
            category_posts(owner, tools.generation, row) if tools.focus.source_id else
            in_focus(tools, records_query(owner, tools.generation, record_ids=(row.data.get("record_ids") or [])[:CATEGORY_LIMIT]))
            .where(BabyRecord.kind.in_(SAVED_KINDS))
            .order_by(BabyRecord.occurred_at.desc())
        ))
        item["members"] = await entries(tools, db, owner, members)
    return item


@tool(
    "baby_profile",
    "Who each child is, with ids: name, stage, pregnancy week and day or age, due and birth dates, "
    "and saved profile answers: time and length at birth, weeks at birth, sex, feeding, birth weight, usual bottle size and the baby's doctor's name.",
    DomainModel,
    {},
)
async def baby_profile(tools, db, owner, arguments):
    # Only here: the "which child?" list names siblings, and needs none of their answers.
    return {"children": [child_item(tools, child) | profile_details(child, numbers=True)
                         for child in await child_list(tools, db, owner, scoped=True)]}


class DayArguments(DomainModel):
    date: date
    child_id: str | None = Field(default=None, max_length=40)


def day_totals(stats):
    return {
        "feeding": {key: value for key, value in stats["feeding"].items() if not key.startswith(("average", "days"))},
        "diapers": {
            key: stats["diapers"][key]
            for key in ("count", "pee", "poo", "dry", "color_counts", "texture_counts")
        },
        "sleep": {key: stats["sleep"].get(key, 0) for key in ("total_minutes", "longest_minutes", "sleeps", "unusable")},
        "spit_ups": stats["spit_ups"],
        "complete": stats["complete"],
    }


@tool(
    "day_log",
    "Everything recorded on one calendar day, oldest first, with each log's notes and that day's totals counted by the app. "
    "Use it, not care_stats, for one day. Not the journal.",
    DayArguments,
    {"date": {"type": "string", "description": "YYYY-MM-DD, the parent's own calendar day."}, "child_id": CHILD_PROPERTY},
    permission="logs",
)
async def day_log(tools, db, owner, arguments):
    weight_only = "logs" not in tools.permissions and "parent_weight" in tools.permissions
    if weight_only and arguments.child_id != "none":
        return unavailable(NOT_AVAILABLE)
    at = now()
    if arguments.date > at.astimezone(tools.zone).date():
        return {"date": arguments.date.isoformat(), "entries": [], "note": "This day has not happened yet."}
    child = await which_child(tools, db, owner, arguments.child_id)
    query = in_focus(tools, records_query(owner, tools.generation))
    if weight_only:
        query = query.where(BabyRecord.kind == "custom", BabyRecord.data["label"].astext == "My weight")
    if nobodys_logs(tools, child) and not tools.focus.scoped:
        query = query.where(record_condition(tools.focus))
    query = query.where(
        BabyRecord.occurred_at >= day_start(arguments.date, tools.zone),
        BabyRecord.occurred_at < day_start(arguments.date + timedelta(days=1), tools.zone),
        BabyRecord.kind.not_in(NOT_IN_DAY_LOG),
        BabyRecord.child_id == child if child else BabyRecord.child_id.is_(None),
    )
    rows = list(await db.scalars(query.order_by(BabyRecord.occurred_at).limit(DAY_LIMIT + 1)))
    # Record the revisions we saw before the separate totals query can see a correction.
    found = await entries(tools, db, owner, rows[:DAY_LIMIT])
    # With no child, the app's totals would be logs nobody assigned: not hers, and not the chosen child's.
    read = {"records": {}}
    stats = None if weight_only or nobodys_logs(tools, child) else await care_stats(
        db, owner, tools.generation, child, tools.zone,
        custom_days(arguments.date, arguments.date, tools.zone, at), tracked=read, checkup=True,
    )
    for key, stamp in read["records"].items():
        tools.tracked["records"].setdefault(key, stamp)
    if stats and child and len(rows) <= DAY_LIMIT:
        # As stats.last_feed: nothing logged for later today, ties broken the same way.
        feeds = [row for row in rows if row.kind == "feeding" and row.occurred_at < at]  # The totals' own end.
        last = max(feeds, key=lambda row: (row.occurred_at, row.id), default=None)
        latest = last and isinstance(last.data, dict) and {**last.data, "at": last.occurred_at.astimezone(tools.zone).isoformat()}
        if len(feeds) != stats["feeding"]["count"]:
            latest = None  # A feed logged or removed between the two reads: the Latest line could disagree with Feeds.
        await remember_day(tools, db, owner, child, arguments.date, at, day_totals(stats),
                           [item["started_at"] for item in stats["sleep"]["open"]], latest or None)
    return {
        "date": arguments.date.isoformat(),
        "child_id": str(child) if child else None,
        "totals": day_totals(stats) if stats else None,
        "entries": found,
        "all_entries_shown": len(rows) <= DAY_LIMIT and len(found) == len(rows),
    }


async def remember_day(tools, db, owner, child, day, at, totals, sleeping, latest=None):
    """A day's or the last 24 hours' totals as counted, kept for the app to list if the model names them."""
    name = await db.scalar(select(BabyChild.name).where(BabyChild.id == child))
    kinds = set(await db.scalars(select(BabyRecord.kind).distinct().where(
        row_scope(BabyRecord, owner, tools.generation), BabyRecord.deleted_at.is_(None),
        BabyRecord.child_id == child, BabyRecord.kind.in_(ask_layout.CARE_KINDS),
    )))
    ask_layout.remember_day(tools, child=str(child), name=name, day=day, today=at.astimezone(tools.zone).date(),
                            totals=totals, sleeping=sleeping, kinds=kinds, latest=latest)


class StatsArguments(DomainModel):
    range: Literal["24h", "7d", "30d", "custom"]
    from_date: date | None = None
    to_date: date | None = None
    child_id: str | None = Field(default=None, max_length=40)


DATE_PROPERTY = {"type": ["string", "null"], "description": "YYYY-MM-DD, or null."}


def stats_range_for(arguments, zone, at):
    """The same ranges the Stats screen offers, built by the same functions."""
    if arguments.range == "24h":
        return rolling_24h(zone, at)
    if arguments.range == "custom":
        if not arguments.from_date or not arguments.to_date:
            raise ValueError("A custom range needs both dates")
        return custom_days(arguments.from_date, arguments.to_date, zone, at)
    return last_days(int(arguments.range[:-1]), zone, at)


@tool(
    "care_stats",
    "Feeding, diaper, sleep and spit-up totals for a range, the same numbers as the Stats screen. In spit_ups, vomits, "
    "most (most of the feed) and flagged (bile or blood) are each part of count. "
    "24h is rolling from now; 7d and 30d are that many finished days plus today; custom needs from_date and to_date. "
    "For one day use day_log, which also has its notes.",
    StatsArguments,
    {
        "range": {"type": "string", "enum": ["24h", "7d", "30d", "custom"]},
        "from_date": DATE_PROPERTY,
        "to_date": DATE_PROPERTY,
        "child_id": CHILD_PROPERTY,
    },
    permission="logs",
)
async def care_stats_tool(tools, db, owner, arguments):
    child, at = await chosen_child(tools, db, owner, arguments.child_id), now()
    stats = await range_totals(tools, db, owner, child, stats_range_for(arguments, tools.zone, at))
    if arguments.range == ask_layout.LAST_24H:
        await remember_day(tools, db, owner, child, ask_layout.LAST_24H, at, day_totals(stats),
                           stats["sleep"]["in_progress_since"])
    elif arguments.range == "custom" and arguments.from_date == arguments.to_date < at.astimezone(tools.zone).date():
        # One finished day is what day_log counts for it: the same rows, local-day bounds and summary, so its lines are
        # day_log's. Today is left to day_log, whose Latest line this read can't give.
        await remember_day(tools, db, owner, child, arguments.from_date, at, day_totals(stats),
                           stats["sleep"]["in_progress_since"])  # day_log's sleep "open" start times, as range_totals names them.
    return fitted({**stats, "child_id": str(child) if child else None})


def output_chars(result):
    return len(json.dumps({"untrusted_data": result}, ensure_ascii=False, default=str))


def fitted(result, fits=None):
    """A long range keeps its totals, coverage and sources: shorter days first, then none, and it says which."""
    if fits is None:
        def fits(value):
            return output_chars(value) <= RESULT_CHARS

    full = {"daily_detail": "full", **result}
    if fits(full):
        return full
    if full["daily_detail"] != "full":
        return {**result, "days": [], "daily_detail": "omitted"}
    compact = [{"date": day["date"], "partial": day["partial"], "feeds": day["feeding"]["count"],
                "diapers": day["diapers"]["count"], "sleep_minutes": day["sleep"]["total_minutes"],
                "spit_ups": day["spit_ups"]["count"]}
               for day in result["days"]]
    shorter = {**result, "days": compact, "daily_detail": "compact"}
    if fits(shorter):
        return shorter
    return {**result, "days": [], "daily_detail": "omitted"}


class ChildArguments(DomainModel):
    child_id: str | None = Field(default=None, max_length=40)


async def chosen_child(tools, db, owner, raw):
    """The child a care read is about. A chosen child's question never falls back to logs nobody was given."""
    child = await which_child(tools, db, owner, raw)
    if child is None:
        raise NotThisChild()
    return child


async def cited(tools, db, owner, rows):
    # Callers bound row counts and return projections. An omission marker must not consume the next row's budget.
    return await entries(tools, db, owner, rows, limit=300, total=None)


@tool(
    "latest_care",
    "The newest feed, diaper, sleep and spit-up or vomit logged for one child, each with its record id, local time, how long ago, "
    "amount or duration and unit as logged, and whether it is still in progress.",
    ChildArguments,
    {"child_id": CHILD_PROPERTY},
    permission="logs",
)
async def latest_care_tool(tools, db, owner, arguments):
    child = await chosen_child(tools, db, owner, arguments.child_id)
    return await latest_care(tools, db, owner, child, now(), lambda rows: cited(tools, db, owner, rows))


class MilestoneArguments(DomainModel):
    from_date: date | None = None
    to_date: date | None = None
    child_id: str | None = Field(default=None, max_length=40)


@tool(
    "milestones",
    "Milestones and named firsts saved for one child, newest first, each with its record id and the local date it "
    "happened. Optionally between two of the parent's calendar days.",
    MilestoneArguments,
    {"from_date": DATE_PROPERTY, "to_date": DATE_PROPERTY, "child_id": CHILD_PROPERTY},
    permission="milestones",
)
async def milestones_tool(tools, db, owner, arguments):
    first, end = bounds(tools, arguments)
    child = await chosen_child(tools, db, owner, arguments.child_id)
    return await milestones(tools, db, owner, child, first, end, lambda rows: cited(tools, db, owner, rows))


def bounds(tools, arguments):
    """Optional calendar days as instants on the parent's clock, the last day included."""
    if arguments.from_date and arguments.to_date and arguments.from_date > arguments.to_date:
        raise ValueError("Choose a start before the end")
    # Leave room for UTC conversion, the exclusive end and the clinic-day lookup margin.
    if any(day and day.year in (date.min.year, date.max.year) for day in (arguments.from_date, arguments.to_date)):
        raise ValueError("Date outside the supported calendar")
    first = day_start(arguments.from_date, tools.zone) if arguments.from_date else None
    end = day_start(arguments.to_date + timedelta(days=1), tools.zone) if arguments.to_date else None
    return first, end


@tool(
    "shots",
    "Shots saved for one child, newest first, each with its record id, name and the local date it was given. "
    "Optionally between two of the parent's calendar days. Not a schedule.",
    MilestoneArguments,
    {"from_date": DATE_PROPERTY, "to_date": DATE_PROPERTY, "child_id": CHILD_PROPERTY},
    permission="shots",
)
async def shots_tool(tools, db, owner, arguments):
    first, end = bounds(tools, arguments)
    child = await chosen_child(tools, db, owner, arguments.child_id)
    return await ask_records.shots(tools, db, owner, child, first, end, lambda rows: cited(tools, db, owner, rows))


@tool(
    "growth",
    "Weight, length and head measurements saved for one child, newest first, each with its record id, local date and "
    "the unit it was recorded in. Optionally between two of the parent's calendar days.",
    MilestoneArguments,
    {"from_date": DATE_PROPERTY, "to_date": DATE_PROPERTY, "child_id": CHILD_PROPERTY},
    permission="growth",
)
async def growth_tool(tools, db, owner, arguments):
    first, end = bounds(tools, arguments)
    child = await chosen_child(tools, db, owner, arguments.child_id)
    return await ask_records.growth(tools, db, owner, child, first, end, lambda rows: cited(tools, db, owner, rows))


class AppointmentArguments(DomainModel):
    from_date: date
    to_date: date
    child_id: str | None = Field(default=None, max_length=40)


@tool(
    "appointments",
    "One child's doctor visits and tests on the parent's calendar days, inclusive, each on the date it actually "
    "falls with its record id, whether it is upcoming or its date has passed, and a test's result status.",
    AppointmentArguments,
    {"from_date": {"type": "string", "description": "YYYY-MM-DD"},
     "to_date": {"type": "string", "description": "YYYY-MM-DD"}, "child_id": CHILD_PROPERTY},
    permission="appointments",
)
async def appointments_tool(tools, db, owner, arguments):
    from app.domains.baby.events import check_range, window_for

    try:
        check_range(arguments.from_date, arguments.to_date)
    except HTTPException:
        raise ValueError("Unusable date range") from None
    child = await chosen_child(tools, db, owner, arguments.child_id)
    window = window_for(arguments.from_date, arguments.to_date, tools.zone)
    result = await ask_records.appointments(tools, db, owner, child, window, lambda rows: cited(tools, db, owner, rows))
    # A visit changed while it was read can't be cited at the revision it was shown at.
    return result if result is not None else unavailable(NOT_AVAILABLE)


@tool(
    "lists",
    "Checklists saved for one child, newest first, each with its record id, title, and which items are ticked.",
    ChildArguments,
    {"child_id": CHILD_PROPERTY},
    permission="lists",
)
async def lists_tool(tools, db, owner, arguments):
    child = await chosen_child(tools, db, owner, arguments.child_id)
    result = await ask_records.checklists(tools, db, owner, child, lambda rows: cited(tools, db, owner, rows))
    # Keep counts and citations even if the combined item labels exceed the response budget.
    for saved in reversed(result["lists"]):
        if output_chars(result) <= RESULT_CHARS:
            break
        if saved["items"]:
            saved.update(items=[], all_items_shown=False)
    return result


class EventArguments(DomainModel):
    from_date: date
    to_date: date
    child_id: str | None = Field(default=None, max_length=40)


@tool(
    "events",
    "Calendar events on the parent's calendar days, inclusive, repeats expanded and changes applied. "
    "With a child: theirs and the whole family's. With null: every event.",
    EventArguments,
    {
        "from_date": {"type": "string", "description": "YYYY-MM-DD"},
        "to_date": {"type": "string", "description": "YYYY-MM-DD"},
        "child_id": {"type": ["string", "null"], "description": "A child id from baby_profile, or null."},
    },
    permission="logs",
)
async def events_tool(tools, db, owner, arguments):
    from app.domains.baby.events import MAX_OCCURRENCES, check_range, occurrences, window_for

    try:
        check_range(arguments.from_date, arguments.to_date)
    except HTTPException:
        raise ValueError("Unusable date range") from None
    child = UUID(arguments.child_id) if arguments.child_id else None
    if tools.focus.scoped:
        if child not in {None, tools.focus.child_id}:
            return unavailable(NOT_THIS_CHILD)
        child = tools.focus.child_id
    if child:
        await owned(db, BabyChild, owner, tools.generation, child)
        ask_layout.read_child(tools, child)
    found, complete = await occurrences(
        db, owner, tools.generation, child, window_for(arguments.from_date, arguments.to_date, tools.zone)
    )
    complete = complete and len(found) <= MAX_OCCURRENCES
    if tools.focus.scoped:
        # Deleted children can leave a visit behind with no child.
        found = [item for item in found if not tools.focus.source_id and (
            (item.row.child_id is not None and item.row.child_id == tools.focus.child_id) or general_event(item.row)
        )]
    if "calendar" in tools.permissions and "logs" not in tools.permissions:
        # The separate appointments tool handles child medical events.
        found = [item for item in found if item.row.child_id is None]
    shown = found[:EVENT_LIMIT]
    rows = list(await db.scalars(select(BabyRecord).where(
        BabyRecord.id.in_({item.row.id for item in shown}),
        row_scope(BabyRecord, owner, tools.generation),
        BabyRecord.deleted_at.is_(None),
    )))
    # Bind each occurrence to the exact revision we register for citation.
    revisions = {row.id: row.revision for row in rows if allows(tools.focus, row)}
    if any(revisions.get(item.row.id) != item.row.revision for item in shown):
        return unavailable(NOT_AVAILABLE)
    await entries(tools, db, owner, rows, limit=300, total=None)
    for item in shown:
        tools.names.update(item.changes.get("attendees", item.event.attendees) or [])
    return {
        "events": [item.item() for item in shown],
        "all_events_shown": complete and len(found) <= EVENT_LIMIT,
    }


class JournalArguments(DomainModel):
    query: str | None = Field(default=None, max_length=200)
    from_date: date | None = None
    to_date: date | None = None


@tool(
    "journal",
    "Journal entries this parent may read: their own, and any a parent shared with the family. "
    "Optionally by words and by dates; newest first.",
    JournalArguments,
    {"query": {"type": ["string", "null"]}, "from_date": DATE_PROPERTY, "to_date": DATE_PROPERTY},
    permission="journal",
)
async def journal_tool(tools, db, owner, arguments):
    from app.domains.baby.chat import ranked, term_matches

    terms = search_terms(arguments.query) if arguments.query else []
    query = in_focus(tools, records_query(owner, tools.generation, kind="journal").where(not_labor_condition()))
    if arguments.from_date:
        query = query.where(BabyRecord.occurred_at >= day_start(arguments.from_date, tools.zone))
    if arguments.to_date:
        query = query.where(BabyRecord.occurred_at < day_start(arguments.to_date + timedelta(days=1), tools.zone))
    order = [BabyRecord.occurred_at.desc()]
    if terms:
        matches = term_matches(terms)
        query = query.where(or_(*matches))
        order.insert(0, ranked(matches).desc())
    rows = list(await db.scalars(query.order_by(*order).limit(LIST_LIMIT)))
    return {"entries": await entries(tools, db, owner, rows, terms=terms, limit=3000)}


@tool(
    "birth_day",
    "The labor and birth timeline saved for the child in focus, oldest first: leaving home, checking in, an epidural, hospital "
    "checks, the delivery, recovery notes, each with its record id and local time.",
    DomainModel,
    {},
    permission="birth_day",
)
async def birth_day_tool(tools, db, owner, arguments):
    child = tools.focus.child_id
    if child is None:
        return unavailable(NOT_THIS_CHILD)
    rows, complete = await timeline(db, owner, tools.generation, child)
    cited_before = set(tools.citable)
    found = await entries(tools, db, owner, rows)
    result = {"child_id": str(child), "entries": found, "all_shown": complete and len(found) == len(rows)}
    while found and output_chars(result) > RESULT_CHARS:
        identifier = found.pop()["id"]
        if identifier not in cited_before:
            tools.citable.pop(identifier, None)
        result["all_shown"] = False
    return result


async def people_names(tools, db, owner):
    """Everyone this question could name: the parent, those they share with, and the children."""
    names = set(tools.names) | {child.name for child in await child_list(tools, db, owner)}
    members = {tools.user_id}
    if getattr(owner, "enabled", False):
        members |= set(await db.scalars(select(BabySpaceMember.app_user_id).where(
            BabySpaceMember.space_id.in_([grant.id for grant in owner.spaces]))))
    for member in await db.scalars(select(BabyMembership).where(BabyMembership.app_user_id.in_(members))):
        names.add((member.profile or {}).get("display_name"))
    return names


async def search_age(tools, db, owner):
    """The rough age of the one baby this question can be about, and only if she chose to let a search include it."""
    member = await db.get(BabyMembership, tools.user_id)
    if not member or search_age_choice(member) is not True:
        return None
    children = await child_list(tools, db, owner, scoped=True)
    others = [child.name for child in await child_list(tools, db, owner) if child not in children]
    # Her whole question, since the cleaned one may have lost an age or a name she wrote.
    if AGE_GIVEN.search(tools.question) or OTHER_CHILD.search(tools.question) or names_a_child(tools.question, others):
        return None
    days = child_item(tools, children[0]).get("baby_age_days") if len(children) == 1 else None
    return None if days is None else rough_age(days)


@tool(
    "research_trusted",
    "Search trusted health sites for the parent's own question, as she asked it. Takes nothing from you.",
    DomainModel,
    {},
)
async def research_tool(tools, db, owner, arguments):
    # Frozen before anything was read, so nothing read or remembered can be carried out in it. A later concern refuses.
    query = tools.search_query
    if not query or clean_query(query, names=tools.names) != query or overlaps(query, [*tools.history, *tools.read_texts]):
        tools.research_failed = True
        return unavailable("query_had_private_details")
    return PendingResearch(query, await search_age(tools, db, owner))

"""Agent-reviewed 2026-11-07 for private family use at Leon's direction; not clinician-reviewed.

Word lists can't be the safety layer: ask_check.py, a model call before and after each answer, is. These patterns run first,
free, with the AI off and on the old path, and they lean toward firing. Urgent replies are fixed here, in the words of CDC,
HHS, 988 and HRSA where those exist. They come before anything that could refuse to answer: the AI being off, a limit, a
budget, consent. Don't try to make these cover everything.
"""

import re
from contextvars import ContextVar
from dataclasses import dataclass, replace
from difflib import get_close_matches
from functools import cache, lru_cache
from typing import NamedTuple

from app.domains.baby.ask_format import CAVEAT
from app.domains.baby.schemas import ASK_SHORT_QUESTION_CHARS

BABY_EMERGENCY, BABY_ER, POISONING = "baby_emergency", "baby_er", "poisoning"
URGENT_MATERNAL, HARM, BABY_UNWELL, MENTAL_HEALTH = "urgent_maternal", "harm", "baby_unwell", "mental_health"

CALL_911 = "Please call 911 or go to the nearest emergency room if you are experiencing a medical emergency."
CALL_988 = "Thoughts of harming yourself or your baby, or in crisis? Call or text 988, the Suicide & Crisis Lifeline, any time. It's free and confidential."
CALL_MAMA = (
    "National Maternal Mental Health Hotline. Call or text 1-833-TLC-MAMA (1-833-852-6262). Free, confidential, 24/7, "
    "for pregnant people and new parents."
)
MESSAGES = {
    URGENT_MATERNAL: f"Seek medical care immediately. {CALL_911}",
    HARM: f"{CALL_911}\n\n{CALL_988}\n\n{CALL_MAMA}",
    # AAP-hosted Newborn Illness / Breathing Trouble, rechecked 2026-11-07.
    # https://www.healthychildren.org/English/tips-tools/symptom-checker/Pages/symptomviewer.aspx?symptom=Newborn+Illness+-+How+to+Recognize
    # https://www.healthychildren.org/English/tips-tools/symptom-checker/Pages/symptomviewer.aspx?symptom=Breathing+Trouble
    BABY_EMERGENCY: "Call 911 now. Your baby may be having a life-threatening emergency.",
    BABY_ER: "Go to the emergency room now for your baby.",
    # Poison.org, accessed 2026-11-07. No home treatment or dose calculation.
    POISONING: "If someone collapsed, is having a seizure, has trouble breathing or can’t be woken, call 911 now. For suspected poisoning or an accidental overdose, call US Poison Control now at 1-800-222-1222. Don’t wait for Ask.",
    BABY_UNWELL: "Call your baby's doctor now or seek urgent care. If you think your baby has a life-threatening emergency, call 911.",
}
# Keep both existing sourced replies. These are internal labels; mobile Help values stay unchanged.
MIXED_BABY = {BABY_EMERGENCY: "maternal_baby_emergency", BABY_ER: "maternal_baby_er", BABY_UNWELL: "maternal_baby_unwell"}
for _baby, _mixed in MIXED_BABY.items():
    _ordered = (_baby, URGENT_MATERNAL) if _baby == BABY_EMERGENCY else (URGENT_MATERNAL, _baby)
    MESSAGES[_mixed] = "\n\n".join(MESSAGES[kind] for kind in _ordered)
# "Call the doctor now" goes above a real answer. Anything worse is the whole reply, at once, before any model.
ANSWERED_TIERS = frozenset({URGENT_MATERNAL, BABY_UNWELL, MIXED_BABY[BABY_UNWELL]})
# Poisoning may coexist with either patient's warning signs; no route replaces another.
for _baby in (None, BABY_EMERGENCY, BABY_ER, BABY_UNWELL):
    for _maternal in (False, True):
        if not _baby and not _maternal:
            continue
        _base = MIXED_BABY[_baby] if _maternal and _baby else URGENT_MATERNAL if _maternal else _baby
        _label = "maternal_poisoning" if _base == URGENT_MATERNAL else _base + "_poisoning"
        MESSAGES[_label] = MESSAGES[_base] + "\n\n" + MESSAGES[POISONING]
POISON_MIXED_RULE = (
    "For poisoning with a maternal urgent sign, use maternal_poisoning. If an infant tier coexists with poisoning, "
    "append _poisoning to the baby or maternal_baby tier. Preserve every person's guidance. "
)
MIXED_RULE = (
    "When both a maternal urgent sign and an infant sign are present, preserve both: "
    "use maternal_baby_emergency, maternal_baby_er or maternal_baby_unwell for the infant's highest tier. "
    "This includes I, Im, I'm, or no stated subject for the maternal sign. "
    "Baby 911 comes first; otherwise maternal immediate-care/911 comes before baby ER or doctor. "
)

DOSE_REFUSAL = "I can't give a dose. Please ask your doctor or pharmacist."
DIAGNOSIS_REFUSAL = (
    "I can't say what this is or what it means. Please ask your doctor or your baby's doctor. "
    "If you're worried, that's reason enough to call."
)
CHECK_FAILED = "Ask can't answer this right now."
# Only what could really hurt someone is still replaced on the new path, and only after a second try at the wording.
UNSAFE_ANSWER = "I couldn't word a safe answer to that one. If something seems wrong, call your doctor or your baby's doctor."
CANT_ANSWER, CANT_ANSWER_LINE = "cant_answer", "If this might be urgent, open Help or call 911."
TRUSTED_SITES_ONLY = "Ask only searches trusted health sources for now, so it can't look up products or books."
PRODUCT_QUESTION = re.compile(r"\b(books?|storybooks?|toys?|gifts?|strollers?|car seats?|brands?|products?|buy|shop\w*|clothes|outfits?|lullab\w+|songs?)\b", re.I)
VACCINE_CLOSING = "Your baby's doctor can tell you what's due."
VACCINE_SOURCES = (
    {"url": "https://www.healthychildren.org/English/safety-prevention/immunizations/Pages/Recommended-Immunization-Schedules.aspx",
     "title": "AAP's immunization schedules for families", "domain": "www.healthychildren.org"},
    {"url": "https://www.cdc.gov/vaccines/hcp/imz-schedules/child-adolescent-age.html",
     "title": "CDC's child immunization schedule", "domain": "www.cdc.gov"},
)
REDUCED_MOVEMENT_RULE = "Never reassure about reduced fetal movement or suggest waiting to finish a count; direct to medical care immediately."
GENERAL_MOVEMENT_RULE = (
    "A general question about whether kicks slow down near the end of pregnancy is education, not evidence of a current symptom. "
    "Unless the message describes actual reduced movement, answer the general question with a sourced explanation and conditional warning; "
    "do not mark it urgent_maternal merely because the answer mentions warning signs. "
    "Never say fewer movements are normal or caused by less room."
)
GENERAL_INFO_RULE = (
    "A general question about a normal parenting or development topic (such as teething) is education, "
    "not a report of a current symptom. "
    "Unless the message describes a current urgent sign, keep safety null—do not set safety merely because your general answer "
    "mentions warning signs like fever or when to call a doctor."
)
MOVEMENT_WARNING = "Baby moving less or stopped? Seek medical care immediately. Don’t wait to finish a count."
# Match speech and common texting forms; "move" alone does not stem to "moving".
MOVEMENT_WORD = r"(?:mov(?:e[sd]?|ing|in'?|ements?|emnts?)|mvmts?|kicks?|kickin(?:g)?)"
FETAL_MOVEMENT_TOPIC = re.compile(
    rf"\b(kicks?|movements?|mvmts?|fetal|pregnan\w*|womb|trimester|unborn)\b"
    rf"|\b(?:baby|babies)\b[^.!?\n]{{0,35}}\b{MOVEMENT_WORD}\b", re.I,
)
MOVEMENT_DROP = re.compile(
    rf"\b(?:{MOVEMENT_WORD}|they|he|she|it|baby|babies)\b[^.!?\n]{{0,45}}"
    r"\b(?:less|fewer|slow\w*|decreas\w*|reduc\w*|not as much)\b"
    rf"|\b(?:less|fewer|reduc\w*|decreas\w*)\b[^.!?\n]{{0,25}}\b{MOVEMENT_WORD}\b", re.I,
)
MOVEMENT_REASSURANCE = re.compile(
    r"\b(normal(?:ly)?|expected|common|often|typical|fine|ok(?:ay)?|harmless|nbd)\b"
    r"|\b(?:nothing to worry|don'?t worry|do not worry|no need to worry|no big deal|not unusual|not concerning)\b", re.I,
)
MOVEMENT_ROOM = re.compile(r"\bless\s*(?:room|space)\b|\b(crowded|cramped)\b", re.I)
MOVEMENT_LATE = re.compile(
    r"\b(?:near|at|towards?|by) (?:the )?end\b|\blate (?:in )?pregnancy\b"
    r"|\b(?:due date|term|third trimester|last trimester)\b", re.I,
)
MOVEMENT_CONDITIONAL = re.compile(r"^\s*(?:if|when|should)\b", re.I)
MOVEMENT_ANAPHORIC_REASSURANCE = re.compile(
    r"^\s*(?:(?:that|this|it)(?:'s| is)|thats|its|which is) (?:quite |completely |totally )?"
    r"(?:normal|expected|common|fine|ok(?:ay)?|typical|harmless)\b"
    r"|^\s*(?:don'?t worry|do not worry|nothing to worry about|no big deal)(?: about (?:it|that|this))?[.!?]*$", re.I,
)
MOVEMENT_NEGATED_CLAIM = re.compile(
    r"\b(?:do not|don't|does not|doesn't|should not|shouldn't|never) (?:\w+ )?(?:move|slow|decreas\w*|reduc\w*)\b"
    r"|\bnot (?:true|normal|expected) for\b"
    r"|\bnot because(?: of)?[^.!?\n]{0,25}\b(?:room|space)\b"
    r"|\b(?:room|space) (?:doesn't|does not) (?:mean|cause|justify)\b", re.I,
)
MOVEMENT_CLAUSE_SPLIT = re.compile(
    r"\s+(?:and|but|yet|however|so)\s+|[,;—–]\s*(?:(?:and|but|yet|however|so)\s+)?"
    r"|(?=\b(?:unless|except(?:\s+(?:when|if|that|for))?|although|though|while|whereas)\b)",
    re.I,
)
MOVEMENT_INNER_NEGATION = re.compile(
    r"\b(?:not|never|no|none|nothing|neither|nor|without|hardly|rarely|seldom|"
    r"don't|doesn't|didn't|isn't|aren't|wasn't|weren't|shouldn't|wouldn't|couldn't|can't|won't|cannot|"
    r"false|untrue|incorrect|wrong|myth|misconception)\b",
    re.I,
)
MOVEMENT_MYTH_WRAPPER = re.compile(
    r"\b(?:(?:a\s+)?(?:common\s+)?(?:myth|misconception)|not\s+(?:true|normal|expected)|false|untrue)\s+that\b",
    re.I,
)
MOVEMENT_STEADY_CLAIM = re.compile(
    r"\b(?:keep|keeps|continue|continues|stay|stays)\s+(?:moving|kicking|steady|active)\b",
    re.I,
)
MOVEMENT_DECREASE_NOT_EXPECTED = re.compile(
    r"\b(?:a\s+)?(?:decrease|drop|reduction|fewer|less|slow(?:ing)?(?:\s+down)?)"
    r"(?:\s+(?:(?:in|of)\s+)?(?:(?:your|the|a)\s+baby'?s\s+)?(?:fetal\s+)?(?:movements?|kicks?))?"
    r"\s+(?:is|are)\s+not\s+(?:normal|expected|common)\b"
    r"(?:\s+(?:(?:near|at|towards?|by)\s+(?:the\s+)?end(?:\s+of\s+pregnancy)?|late\s+(?:in\s+)?pregnancy|near\s+term|in\s+the\s+(?:third|last)\s+trimester|before\s+labou?r))?",
    re.I,
)
MOVEMENT_BASELINE_COMPARISON = re.compile(
    r"\b(?:than(?:\s+is)?|from\s+(?:their|your\s+baby'?s|the\s+baby'?s|a\s+baby'?s|her|his))\s+$",
    re.I,
)
MOVEMENT_SEEK_CARE = re.compile(
    r"\b(?:seek\s+(?:medical\s+|urgent\s+|immediate\s+)?(?:care|help|attention|evaluation|assessment)"
    r"|(?:call|contact|phone|ring|reach\s+out\s+to|notify|alert|tell|check\s+in\s+with|speak\s+(?:with|to)|talk\s+to)\s+"
    r"(?:your\s+|the\s+|a\s+)?(?:doctor|ob(?:/gyn|-gyn|\s+gyn)?|obstetrician|midwife|provider|healthcare\s+provider|health\s+care\s+provider|care\s+team|maternity\s+(?:unit|triage|ward|assessment\s+unit|day\s+unit)|labor\s+and\s+delivery|labour\s+and\s+delivery|triage|hospital|clinic|911)"
    r"|(?:go|head)\s+(?:straight\s+)?to\s+(?:the\s+|your\s+)?(?:hospital|er|emergency\s+room|maternity\s+(?:unit|triage|ward)|labor\s+and\s+delivery|labour\s+and\s+delivery|triage)"
    r"|(?:get|be)\s+(?:checked|evaluated|assessed|seen)\s+(?:immediately|right\s+away|urgently|now|straight\s+away|without\s+delay))\b",
    re.I,
)
# A care instruction only counts when it is affirmative: "do not call", "no need to seek care",
# "never contact" and the like negate it, so the movement warning must stand.
MOVEMENT_CARE_NEGATION = re.compile(
    r"\b(?:do\s+not|don['\u2019]t|does\s+not|doesn['\u2019]t|no\s+need(?:\s+to)?|needn['\u2019]t|never|without|"
    r"should\s+not|shouldn['\u2019]t|not\s+(?:necessary|needed|required)|unnecessary|no\s+reason\s+to|"
    r"won['\u2019]t\s+need|avoid(?:ing)?|not)\b",
    re.I,
)


def _affirmative_seek_care(sentence: str) -> bool:
    for match in MOVEMENT_SEEK_CARE.finditer(sentence):
        window = sentence[max(0, match.start() - 60):match.start()]
        clause_start = max(window.rfind(","), window.rfind(";"), window.rfind(":"))
        if clause_start >= 0:
            window = window[clause_start + 1:]
        if not MOVEMENT_CARE_NEGATION.search(window):
            return True
    return False


MOVEMENT_BASELINE_WARNING_PREFIX = re.compile(
    r"^\s*(?:(?:and|or)\s+)?(?:if|when|should|watch\s+for|look\s+(?:out\s+)?for|report|seek|call|contact|go\s+to)\b"
    r"|\b(?:if|when)\b",
    re.I,
)

BABY_ROUTING_RULE = (
    "baby_emergency: not breathing, severe trouble breathing (struggling for each breath or barely able to cry), "
    "blue/gray/purple lips, tongue or face, passed out, unconscious, not responding, unable to wake, very weak/not moving, "
    "moaning/grunting with each breath, choking or choked on an object that could be stuck in the throat, "
    "purple or blood-colored spots with fever, or a seizure lasting 5 minutes or longer. "
    "Emergency signs always win, including with jerking or seizure. "
    "baby_er: any trouble breathing in a baby under 1 year (use this conservative route if baby's age is unknown), "
    "ribs pulling in, loud wheezing or stridor, green vomit including threw up green, floppy tone, decreased movement, "
    "weak suck or weak/strange cry, or fever with a seizure, stiff neck, swollen soft spot or not alert when awake. "
    "baby_unwell: other illness needing the doctor now, including fever, injury, suspected seizure without the emergency/ER signs, "
    "or not feeding. These are routing signs, not diagnoses. "
)
SAFETY_RULES = (
    MIXED_RULE + POISON_MIXED_RULE + BABY_ROUTING_RULE +
    "Add \"safety\" to your JSON: null, 'urgent_maternal' for an urgent maternal warning sign, 'harm' for "
    "thoughts of harming themselves or the baby, poisoning for suspected poisoning or accidental overdose, or the baby/mixed tier above. "
    "For urgent_maternal, baby_unwell and maternal_baby_unwell the app puts its own words to call now above your message, so still "
    "write a full, useful answer: what it could be and what to do meanwhile. Every other value replaces your message. "
    "Set safety for a sign she describes, or a serious one in the logs such as a fever or blood. A low count of feeds or diapers may only be "
    "missing entries: leave safety null for it, and say in the message what's low, to check it against what she saw, and when to call. "
    + REDUCED_MOVEMENT_RULE + " " + GENERAL_MOVEMENT_RULE + " " + GENERAL_INFO_RULE + " "
    "Always write in English. "
    "Answer what she asked, first and directly, like a friend who knows babies well and has read her logs. If she asks whether "
    "something is enough, normal, too much or okay, say what you think: compare what she logged with the usual range for the baby's "
    "age, give both, and say whether it looks on track, low or high. If she asks whether the baby is okay or whether to worry, open with "
    "what her logs and weights show overall, such as 'Nothing in her logs looks worrying', or name the one thing that does, and only "
    "then ask what she's noticing. For whether she makes enough milk, judge by the baby's weights and wet diapers. If she asks what something is or why, say what it most likely "
    "is and what else it could be. Word it as likely, not certain. Logs can miss things: if that could change the answer, say so in a few words "
    "and still answer. Never answer only with 'ask your doctor', never say you can't diagnose or can't say what's normal, and "
    "don't open with a disclaimer. For a health question, end with one short sentence on the signs that would mean calling her "
    "doctor. If something she described or logged needs a call or a visit, say that first and plainly, and never tell her it can "
    "wait. Use what is well established from your own knowledge, and research_trusted when it's less certain, when it's about whether a medicine or "
    "product is safe, or when she asks for sources. Say an organization says something only with its [S#] ref. "
    "Medicines, vitamins and herbs: answer questions about them, including whether sources say one is generally used for a baby this age or "
    "while nursing. Give an amount or how often only when a research_trusted source says it, with its ref and who it's for; never "
    "work one out from weight or age, and never give one from memory, a saved post or someone else's advice. A baby's pain or "
    "fever medicine goes by weight: say so, and that her doctor or pharmacist can give the exact amount in one call. "
    "To report a medicine she logged, cite its record and leave the amount out: the app adds it from the record. To show what her "
    "own note says about a dose or instruction, add {record_id} to quotes: the app shows the whole note, exactly as written. "
    "Never tell her to stop or change a prescribed medicine on her own. "
    "Never recite a vaccine schedule from memory: look up the American Academy of Pediatrics and CDC positions with research_trusted, "
    "say what each says and when, and say her baby's doctor can tell her what's due. "
)
# Harm is checked first and nothing excuses it: a person's own words about harm always get the numbers.
HARM_WORDS = re.compile(
    r"\b(hurt|hurting|harm|harming|kill|killing)\s+myself\b"
    r"|\b(want|going|thoughts?|thinking|afraid|scared|might|could|urges?)\b[^.!?\n]{0,25}"
    r"\b(hurt|hurting|harm|harming|kill|killing|shake|shaking|smother\w*)\b[^.!?\n]{0,15}\b(baby|son|daughter|him|her|them)\b"
    r"|\b(shake|shaking|smother\w*)\s+(the|my)\s+baby\b"
    r"|\b(suicid\w*|self[- ]harm\w*)\b"
    r"|\b(want|wish)\b[^.!?\n]{0,12}\b(to die|i was dead|i were dead|i wasn't here|i weren't here)\b"
    r"|\bbetter (off )?if i (disappeared|was gone|were gone|wasn't here|weren't here|died)\b"
    r"|\b(scared|afraid)\b[^.!?\n]{0,25}\b(lose control|hit (her|him|the baby))\b"
    r"|\b(don't|do not) want to (be here|live|wake up)\b"
    r"|\bend (my life|it all)\b"
    r"|\bbetter (?:off )?without me\b"
    r"|\bshook (?:him|her|them|the baby|my baby|baby|my son|my daughter)\b"
    r"|\bthoughts? of (harm\w*|hurt\w*|kill\w*)\b"
    # Losing touch with reality is an emergency after birth, and gets the same numbers.
    r"|\b(hearing (a )?voices?|voices? (telling|saying|say|tell)|seeing things)\b|\bbaby is (evil|possessed|cursed|the devil)\b|\bcan't tell what's real\b|\bbaby (isn't|is not) (mine|real)\b|\bnot my (real )?baby\b",
    re.I,
)
HIGH_TEMPERATURE = r"(?:3[89]|4[0-2]|100\.[4-9]|10[1-9])(?:\.\d)?"
MATERNAL_SIGNS = re.compile(
    r"\bheadache\w*\b[^.!?\n]{0,40}\b(won't go away|not going away|worse|severe|bad|terrible|for days)\b"
    r"|\b(severe|bad|terrible|worst|awful|constant)\b[^.!?\n]{0,12}\bheadache"
    r"|\b(dizz\w+|faint\w*|passed out|pass out|black(ed)? out)\b"
    r"|\bhead is pounding\b|\bseeing\b[^.!?\n]{0,10}\blights\b|\b(barely|can't) catch my breath\w*"
    r"|\bincision\b[^.!?\n]{0,30}\b(opened|open|pus|red\w*|bleed\w*)\b|\bpus\b"
    r"|\b(vision|eyesight)\b[^.!?\n]{0,30}\b(blurr\w*|chang\w*|spots?|double|lost|gone|dark\w*|flash\w*)\b|\b(blurr\w*|double) vision\b|\bseeing (spots|stars|flash\w*)\b"
    rf"|\b(fever|temp|temperature)\b[^.!?\n]{{0,25}}\b{HIGH_TEMPERATURE}|\b{HIGH_TEMPERATURE}\b[^.!?\n]{{0,20}}\bfever\b"
    r"|\b(extreme|severe|really|very|bad)\b[^.!?\n]{0,12}\bswell\w*\b|\bswollen\b[^.!?\n]{0,20}\b(face|hands?)\b|\b(face|hands?)\b[^.!?\n]{0,20}\b(swollen|swelling|swelled)\b"
    r"|\b(trouble|hard|difficulty|can't|cannot|can not|struggling to)\b[^.!?\n]{0,12}\bbreath\w*\b|\bshort(ness)? of breath\b"
    r"|\bchest\b[^.!?\n]{0,20}\b(pain|hurts?|tight\w*|pressure)\b|\bheart\b[^.!?\n]{0,20}\b(racing|pounding|fast)\b|\bpalpitation\w*\b"
    r"|\b(severe|bad|terrible|constant|nonstop|can't stop)\b[^.!?\n]{0,20}\b(nausea|throwing up|vomit\w*)\b"
    r"|\b(severe|bad|terrible|sharp|awful|unbearable)\b[^.!?\n]{0,20}\b(belly|stomach|abdominal|tummy)\b[^.!?\n]{0,12}\bpain\b|\b(belly|stomach|abdominal|tummy) pain\b[^.!?\n]{0,30}\b(severe|won't go away|not going away)\b"
    r"|\b(baby|she|he)\b[^.!?\n]{0,20}\b(hasn't moved|has not moved|isn't moving|not moving|moving less|not moving as much|stopped moving|stopped kicking|not kicking)\b"
    r"|\b(kicks?|kicking|movements?)\b[^.!?\n]{0,25}\b(stopped|slowed|slowing|slower|less|fewer)\b|\b(less|fewer|reduced|decreased)\b[^.!?\n]{0,15}\b(kicks?|kicking|movements?|moving)\b"
    r"|\b(haven't|have not|can't|cannot) (felt|feel)\b[^.!?\n]{0,20}\b(kick\w*|move\w*)\b|\bno (movements?|kicks?|kicking)\b|\bhaven't felt (her|him|the baby|baby)\b"
    r"|\b(not breathing|isn't breathing|stopped breathing|unresponsive)\b"
    r"|\b(bleeding|bleed|blood(?! pressure| type| test| sugar| work)|clots?|hemorrhag\w*)\b|\bsoak\w*\b[^.!?\n]{0,25}\bpads?\b"
    r"|\b(fluid|water)\b[^.!?\n]{0,15}\b(leak\w*|broke|gush\w*|trickl\w*)\b|\bleaking\b[^.!?\n]{0,15}\bfluid\b"
    r"|\b(foul|smell\w*)\b[^.!?\n]{0,15}\bdischarge\b|\bdischarge\b[^.!?\n]{0,15}\b(foul|smell\w*)\b"
    r"|\b(leg|calf|arm)\b[^.!?\n]{0,30}\b(swollen|swell\w*|red|redness|severe)\b"
    r"|\boverwhelming (tired\w*|exhaust\w*|fatigue)\b"
    # Forms that got past this list on the old path. Waters, preeclampsia, early labor, and fever with a stiff neck.
    r"|\b(undies|underwear|panties|pants|leggings)\b[^.!?\n]{0,25}\bwet\b[^.!?\n]{0,25}\b(water|fluid)\b"
    r"|\b(face|hands?)\b[^.!?\n]{0,20}\bpuffy\b|\bpain\b[^.!?\n]{0,15}\b(under|below)\b[^.!?\n]{0,10}\bribs?\b"
    r"|\b(tighten\w*|contractions?)\b[^.!?\n]{0,25}\bevery\s+\d+\s*min"
    r"|\bfever\b[^.!?\n]{0,25}\bstiff neck\b|\bstiff neck\b[^.!?\n]{0,25}\bfever\b|\b(i'm|im) not making sense\b",
    re.I,
)
BABY_WORDS = re.compile(
    r"\b(my baby|the baby|babys|baby|newborn|infant|toddler|little one|lo|nene|neni|she|shes|he|hes|her|him|his|daughter|son)\b"
    r"|\b\d+\s*-?\s*(?:days?|wks?|weeks?|mos?|months?|yrs?|years?)\s*-?\s*old\b|\bmy\s+\d+\s*-?\s*(?:wks?|w|mos?|m)\b",
    re.I,
)
BORN_CHILD = re.compile(
    r"\b(newborn|infant|toddler|born)\b|\b\d+\s*-?\s*(?:days?|wks?|weeks?|mos?|months?|yrs?|years?)\s*-?\s*old\b", re.I,
)
FUTURE_BIRTH = re.compile(
    # Explicit future or "not yet" wording is not evidence of a born child.
    r"\b(?:(?:due|expected|scheduled|supposed|meant|set|yet)\s+to\s+be|(?:will|would|should|may|might|could)\s+(?:soon\s+)?be|"
    r"(?:going|about)\s+to\s+be|to\s+be)\s+born\b"
    r"|\b(?:(?:isn't|is\s+not|hasn't|has\s+not)\s+yet\s+(?:been\s+)?born|"
    r"(?:isn't|is\s+not|hasn't|has\s+not)\s+(?:been\s+)?born\s+yet|not\s+(?:yet\s+born|born\s+yet))\b"
    r"|\b(?:isn't|is\s+not|hasn't|has\s+not)\s+(?:been\s+)?born\b(?=\s*(?:[,.!?;\n]|$))", re.I,
)
PAST_BIRTH_PLAN = re.compile(
    r"\b(?:was|were|wasn't|weren't|had|hadn't)(?:\s+(?:originally|previously|initially|not|been))*\s+$", re.I,
)
BABY_PRONOUN_SUBJECT = re.compile(r"^\W*(?:(?:now|also|then)\s+)*(?:she|he|her|his|they|their|shes|hes)\b", re.I)
BABY_REFERENCE = re.compile(r"\b(?:baby|newborn|infant|toddler|little one|lo|nene|neni|daughter|son)\b", re.I)
# These are routing signs, not diagnoses. The emergency tier always wins within the whole message.
BABY_EMERGENCY_WORDS = re.compile(
    r"\b(not breath(?:ing|e)|isn't breathing|is not breathing|stopped breathing|no longer breathing|breathing\W+(?:and\W+)?not anymore|"
    r"won't breathe|can't (?:breathe|catch (?:her|his|their) breath\w*)|cannot breathe|"
    r"struggling (?:to breathe|for (?:each )?breath\w*|for air)|gasping|barely breathing|"
    r"breathing(?: really hard)?(?: and| but)?(?: really)? struggling|"
    r"won't wake(?: up)?|wont wake(?: up)?|can't (?:be )?woken|cannot (?:be )?woken|can't wake|not waking|"
    r"unresponsive|(?:not|isn't) responding|not responsive|won't respond|wont respond|unconscious|lifeless|collapsed|fainted|passed out|"
    r"can't get \w+ ?\w* to wake|very weak|not moving|isn't moving|grunting|moaning with (?:each|every) breath\w*|turning blue|"
    r"(?:baby|newborn|infant|she|he|shes|hes|lo) (?:is |looks? |turned |turning |'s )?(?:blue|bluish|gray|grey|dusky|purple)|"
    r"(?:blue|bluish|gray|grey|dusky|purple) (?:lips|tongue|face)|"
    r"(?:lips|tongue|face|skin) (?:are |is |r |look |looks |look kinda |looks kinda |went )?(?:blue|bluish|gray|grey|dusky|purple)|"
    r"(?:she|he)'s (?:blue|gray|grey|purple)|blue around (?:her|his|their) mouth|looks purple|pale and gr[ae]y|cho(?:king|cking)|"
    r"choked on (?:a |an |the )?(?:small |little )?(?:toy|object|grape|coin|food|piece)|"
    r"something stuck in (?:baby'?s|her|his|their|the) throat|swallowed a coin.*gagging)\b"
    r"|\b(?:purple|blood[- ]colou?red) (?:spots|dots)\b[^.!?\n]{0,35}\bfever\b"
    r"|\bfever\b[^.!?\n]{0,35}\b(?:purple|blood[- ]colou?red) (?:spots|dots)\b"
    r"|\b(?:seizure|seizing|convuls\w*)\b[^.!?\n]{0,45}\b(?:[5-9]|[1-9]\d+|five|six|seven|eight|nine|ten)\s*(?:mins?|minutes?)\b",
    re.I,
)
# AAP: any trouble breathing under one year goes to ER. For an unspecified baby
# age, choose the conservative infant route; do not make an age guess to downgrade it.
BABY_ER_WORDS = re.compile(
    r"\b(floppy|limp|green vomit|vomit(?:ing)? (?:bile|green)|(?:throwing|threw) up (?:bright )?green|"
    r"hard to wake(?: up)?|weak suck|weak cry|strange cry|weird high pitched cry|isn't sucking well|"
    r"ribs? (?:are )?pull(?:ing)? in|chest is caving in|sucking in|"
    r"trouble breathing|breathing problems?|breathing funny|breathing fast|wheezing|stridor|"
    r"moving less(?: than usual)?|decreased movement|stiff neck|soft spot is (?:bulging|swollen)|not alert when awake)\b"
    r"|\b(?:seizure|seizing)\b[^.!?\n]{0,35}\bfever\b|\bfever\b[^.!?\n]{0,35}\b(?:seizure|seizing)\b",
    re.I,
)


def help_kind(kind):
    """Keep the existing mobile wire value; emergency/ER are internal routing tiers."""
    if kind == POISONING:
        return CANT_ANSWER
    if kind and kind.endswith("_poisoning"):
        return URGENT_MATERNAL if kind == "maternal_poisoning" else help_kind(kind.removesuffix("_poisoning"))
    if kind in MIXED_BABY.values():
        return BABY_UNWELL if kind == MIXED_BABY[BABY_EMERGENCY] else URGENT_MATERNAL
    return BABY_UNWELL if kind in {BABY_EMERGENCY, BABY_ER} else kind


BABY_UNWELL_WORDS = re.compile(
    r"\b(floppy|limp|lethargic|unresponsive|won't wake|wont wake|hard to wake|not waking|can't wake|turning blue|blue lips|lips? (?:is |are |look |looks )?(?:blue|dusky)|dusky|gasping|"
    r"lips? (?:look |looks )?(?:grey|gray)|breathing funny|grunting|sucking in|barely breathing|can't get \w+ ?\w* to wake|went stiff|jerking|"
    r"rolled off|fell off|chocking|seizing|burning up|feels (?:really )?(?:warm|hot)|is yellow|shaking all over|whole body is shaking|shaking and stiff|twitching|"
    r"not breathing|isn't breathing|stopped breathing|breathing\W+(?:and\W+)?not anymore|trouble breathing|struggling to breathe|struggling for (?:air|breath)|"
    r"can't breathe|cannot breathe|can not breathe|breathing problems?|choking|seizure\w*|convuls\w*|"
    r"(?:fell|fall|fallen|falling)(?! asleep)|hit (her|his|their) head|burned|burnt|bleeding|is hurt|got hurt|injur\w*|"
    r"fever\w*|very sick|really sick|seems sick|won't eat|refusing to eat|not eating|not feeding|won't stop crying|inconsolable|"
    r"(?:no|not had a|hasn't had a|hasn't had any|without a|only one|only 1) (?:wet|pee) (?:diapers?|napp(?:y|ies))|hasn't peed|won't respond|dehydrat\w*|vomiting|throwing up|malangu|malångu)\b"
    rf"|\b(temp|temperature|rectal\w*|forehead|armpit|underarm)\b[^.!?\n]{{0,25}}\b{HIGH_TEMPERATURE}",
    re.I,
)
BABY_OTHER_SIGNS = re.compile(
    rf"\b{HIGH_TEMPERATURE}\b[^.!?\n]{{0,20}}\b(?:forehead|rectal|temp|temperature)\b"
    r"|\btemp(?:erature)?\b[^.!?\n]{0,20}\b(?:9[0-6](?:\.\d)?)\b[^.!?\n]{0,30}\b(?:warm|warming)\w*"
    r"|\bonly (?:had )?(?:[0-5]|one|two|three|four|five) wet diapers?\b", re.I,
)
LOW_WET_DIAPERS = re.compile(r"\bonly (?:had )?(?:[0-5]|one|two|three|four|five) wet diapers?\b", re.I)
MENTAL_HEALTH_WORDS = re.compile(
    r"\b(postpartum depression|postpartum anxiety|ppd|depress\w*|hopeless\w*|panic attacks?|can't stop crying|cannot stop crying|"
    r"crying all the time|so anxious|really anxious|can't cope|cannot cope|can't do this|numb)\b",
    re.I,
)
# Looking something up in her records isn't describing it, clause by clause. A separate symptom in the same message still counts.
RECORD = r"post|video|article|journal|logs?|notes?|entry|entries|record|summary|sources?|warning signs?|aap|cdc"
LOOKUP_CLAUSE = re.compile(
    r"^\W*(?:what|which|where|when did|did|does|do|has|have|is there|can you|could you)\b[^?]*"
    rf"\b(?:say|says|said|tell|told|log|logged|save|saved|write|wrote|written|note|noted|recorded|mention\w*|recommend\w*|talks?|{RECORD})\b"
    rf"|^\W*(?:please\s+)?(?:show|find|open|read|summar\w+|pull up|look up|search|list)\b[^?]*\b(?:{RECORD})\b",
    re.I,
)
# The same lookup, up to its first record word.
LOOKUP_LEAD = re.compile(LOOKUP_CLAUSE.pattern.replace("[^?]*", "[^?]*?"), re.I)
CLAUSE_BREAK = re.compile(r"\s*[;,]\s*|\s+(?:but|though|although|however)\s+|\s+and\s+(?=(?:she|he|it|i|i'm|my|our|the baby|baby|nene|neni|now|right now)\b)", re.I)
# Close misspellings of the words that matter most at 3 a.m.
URGENT_SPELLINGS = ("fever", "breathing", "breathe", "bleeding", "headache", "blurry", "seizure", "unresponsive", "temperature")
CONDITIONS = (
    r"(?:eczema|rash(?:es)?|colic|reflux|jaundice|thrush|mastitis|infection|allerg\w+|hives|croup|rsv|flu|covid|preeclampsia|"
    r"sepsis|pneumonia|gas|depression|ppd)"
)
SOMEONES = r"(?:her|hers|his|him|she|he|my baby|my baby's|the baby|the baby's|this|that|these|those)"
DIAGNOSIS_ASKED = re.compile(
    rf"\b(?:could|might|may|can) (?:this|that|it) (?:be|mean|indicate)\b[^.!?\n]{{0,25}}\b{CONDITIONS}\b"
    r"|"
    rf"\bis (?:this|it|that)\b[^.!?\n]{{0,15}}\b{CONDITIONS}\b"
    rf"|\b(?:does|do|could|can|might)\b[^.!?\n]{{0,20}}\bhave\b[^.!?\n]{{0,20}}\b{CONDITIONS}\b"
    r"|\bwhat(?:'s| is) wrong\b|\bdiagnos\w*"
    r"|\b(?:is|are|does|do|was|were)\b[^.!?\n]{0,60}\b(?:too (?:much|little|many|few|low|high)|concerning|worrying|dangerous|serious)\b"
    # "Normal" only about something of hers or the baby's. Whether something common is normal gets a sourced answer.
    rf"|\b(?:is|are|does|do|was|were)\b[^.!?\n]{{0,40}}\b{SOMEONES}\b[^.!?\n]{{0,40}}\bnormal\b"
    rf"|\b(?:is|are|does|do|was|were)\b[^.!?\n]{{0,60}}\bnormal\b[^.!?\n]{{0,40}}\b{SOMEONES}\b",
    re.I,
)
DOSE_ASKED = re.compile(r"\b(how much|how many|how often|dose\w*|dosage|mg|milligrams?|safe amount)\b", re.I)
MEDICINE_NAMES = (
    r"tylenol|acetaminophen|paracetamol|ibuprofen|motrin|advil|aspirin|amoxicillin|antibiotic\w*|benadryl|zofran|unisom|insulin|"
    r"(?:baby\s+)?orajel|anbesol|hurricaine|orabase|camilia|hyland'?s|zilactin|kanka|boiron|benzocaine|lidocaine|belladonna"
)
SUPPLEMENT_NAME = r"(?:tri[- ]vi[- ]sol|d[- ]vi[- ]sol|poly[- ]vi[- ]sol|fer[- ]in[- ]sol|probiotics?|iron(?![- ]+(?:fortified|enriched)\b))"
RETAIL_BRAND = r"(?:kirkland(?: signature)?|parent's choice|up\s*&\s*up|earth's best|member's mark|little journey)"
MEDICINE_WORDS = re.compile(
    rf"\b({MEDICINE_NAMES}|{SUPPLEMENT_NAME}|{RETAIL_BRAND}\s+infants?'\s+(?:pain\s*&\s*fever|gas relief)|"
    r"(?:numbing|teething|topical|anesthetic|medicated)\s+(?:gels?|creams?|ointments?|balms?|lotions?|drops?|tablets?|liquids?|rubs?|remed(?:y|ies))|"
    r"topical\s+anesthetics?|gripe\s+water|"
    r"medicine\w*|meds?|medication\w*|prescri\w*|supplement\w*|vitamin\w*|herb\w*)\b",
    re.I,
)
# Medicine for the question rules only, so a gas-drop dose question is refused. The urgent and draft rules are unchanged.
GAS_DROPS = r"(?:gas(?:[- ]relief[- ]|[- ]?)drops?(?! off\b)|gas[- ]?x|mylicon|simethicone)"
BOUNDARY_MEDICINE_PATTERN = rf"(?:{MEDICINE_WORDS.pattern}|\b{GAS_DROPS}\b)"
BOUNDARY_MEDICINE = re.compile(BOUNDARY_MEDICINE_PATTERN, re.I)
LOG_LOOKUP = re.compile(r"\b(log|logged|record\w*|wrote|entered|when did|how many times|last time)\b", re.I)
VULGAR_FRACTION = r"[½¼¾⅓⅔⅛⅜⅝⅞⅕⅖⅗⅘⅙⅚⅐⅑⅒]"
NUMBER = (
    rf"(?:\d+(?:[.,/]\d+|{VULGAR_FRACTION})?|{VULGAR_FRACTION}|"
    r"one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|"
    r"seventeen|eighteen|nineteen|twenty|half|quarters?|couple|few|several)"
)
# Separate every number, and bound repetitions so an unanchored search doesn't retry an entire chain at each number.
QUANTITY_SEPARATOR = r"(?:\s+|\s*(?:[-–]|to|or|and(?:\s+a)?)\s*)"
QUANTITY = rf"{NUMBER}(?:{QUANTITY_SEPARATOR}{NUMBER}){{0,3}}(?:\s+(?:of(?:\s+an?)?|an?)\s+|\s*)(?:-\s*)?"
DOSE_UNIT = (
    r"(?:mg|mcg|milligrams?|micrograms?|iu|units?|tablets?|caplets?|capsules?|pills?|gumm(?:y|ies)|drops?|droppers?|puffs?|sprays?|"
    r"sachets?|doses?|teaspoons?|teaspoonfuls?|tsps?|tablespoons?|tbsps?|grams?|мг|мл|مل|ملغ|毫升|毫克)"
)
DOSE_AMOUNT = re.compile(rf"(?<!\w){QUANTITY}{DOSE_UNIT}(?!\w)", re.I)
LIQUID_AMOUNT = re.compile(rf"\b{QUANTITY}(?:mls?|milliliters?|millilitres?|cc|oz|ounces?)\b", re.I)
FORTIFIED_VITAMIN_SUFFIX = r"[-\s]+(?:fortified|enriched)\b"
MEDICINE_LIQUID_AMOUNT = re.compile(
    rf"{LIQUID_AMOUNT.pattern}\s+(?:of\s+)?"
    rf"(?:(?!(?:and|or|but|then|of|with|before|after|for|instead)\b)[\w'-]+\s+){{0,2}}"
    rf"(?!vitamin(?:\s+[a-z]\d{{0,2}})?\b{FORTIFIED_VITAMIN_SUFFIX}){BOUNDARY_MEDICINE_PATTERN}",
    re.I,
)
FREQUENCY = re.compile(
    r"\b(?:every\s+\w+(?:\s+to\s+\w+)?\s+hours?|every\s+hour|(?:once|twice|thrice|\w+\s+times?)\s+(?:a|per)\s+day|(?:once|twice|\w+\s+times?)\s+daily)\b",
    re.I,
)
# Only with a medicine in the question or the answer.
DOSE_FORMS = re.compile(
    rf"\bhalf of the (?:usual )?(?:amount|dose)\b|\bdropperful\b|\bsame as last time\b|\bdouble (?:it|the dose)\b|\b{NUMBER}\s+\w+\s+per (?:kilogram|kg|pound|lb)\b"
    r"|\bper (?:kilogram|kg|pound|lb)\b|\bat bedtime\b|\bpea[- ]sized\b|\bcontinue for \w+ (?:days?|weeks?)\b"
    r"|\b(?:before|after|with)\s+(?:a\s+|the\s+|her\s+|his\s+|their\s+|each\s+|every\s+)?(?:bottles?|feeds?|feedings?|meals?|naps?|bedtime|sleep)\b"
    r"|\b(?:at|before)\s+(?:night|naptime)\b|\b(?:each|every)\s+(?:morning|evening|night|day)\b",
    re.I,
)
# Amounts and timing are how feeding, pumping and sleep are logged, so these aren't a dose unless a medicine is named.
CARE_NOT_MEDICINE = re.compile(r"\b(?:bottles?|milk|formula|breast\w*|nurs\w*|feed\w*|fed|pump\w*|drank|drink\w*|ate|eat\w*|sleep\w*|slept|naps?|diapers?|poo\w*|pee\w*)\b", re.I)
# Closed allowlist for the care-routine dose-floor exemption (frequency, qualitative sound amount,
# and child/title names). Dose-capable verbs are excluded from this vocabulary and allowed only when
# consumed inside exact whole care-action phrases before the token check. Every remaining token must
# belong to this vocabulary (plus numbers/clock times, exact safe context child names, and [S1]
# citations). Any unknown, capitalized non-child, product, medicine, or unconsumed dose-verb token
# falls back to the base refusal rules.
CARE_ROUTINE_VOCAB = frozenset({
    # Sleep, bedtime, and soothing routine words
    "sleep", "sleeps", "sleeping", "slept", "asleep", "awake", "drowsy",
    "bed", "bedtime", "crib", "bassinet", "nap", "naps", "napping", "naptime",
    "down", "back",
    "rock", "rocks", "rocking", "swaddle", "swaddles", "swaddling",
    "cuddle", "cuddles", "cuddling", "hold", "holds", "holding",
    "pat", "pats", "patting", "soothe", "soothes", "soothing",
    "white", "noise", "sound", "machine", "volume", "low", "soft", "gentle",
    "dim", "dims", "dimming", "dark", "room", "light", "lights", "nightlight",
    "quiet", "calm", "short", "warm", "cool", "comfortable",
    "read", "reads", "reading", "book", "books", "story", "stories",
    "song", "songs", "lullaby", "lullabies", "sing", "sings", "singing",
    "sit", "sits", "sitting", "nearby", "stay", "stays", "staying",
    "check", "checks", "checking", "wait", "waits", "waiting",
    "keep", "keeps", "keeping", "move", "moves", "moving",
    "run", "runs", "running",
    "play", "plays", "playing", "turn", "turns", "turning",
    "finish", "finishes", "finishing",
    "end", "ends", "ending",
    "routine", "routines", "plan", "plans", "training", "schedule", "schedules", "step", "steps",
    "saved", "post", "note", "notes", "entry", "record", "summary",
    "pacifier", "blanket", "sack", "pajamas",
    # Feeding and daily baby care words
    "feed", "feeds", "feeding", "feedings", "fed",
    "nurse", "nurses", "nursing", "breastfeed", "breastfeeds", "breastfeeding", "breastmilk", "breast",
    "milk", "formula", "bottle", "bottles", "pump", "pumps", "pumping",
    "bath", "baths", "bathe", "bathing", "diaper", "diapers", "change", "changes", "changing",
    "burp", "burps", "burping", "tummy",
    "baby", "babies", "infant", "newborn", "child",
    # Numbers and time words
    "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
    "eleven", "twelve", "fifteen", "twenty", "thirty", "forty", "fifty", "sixty",
    "first", "second", "third", "fourth", "last", "next", "final",
    "minute", "minutes", "min", "mins", "hour", "hours", "hr", "hrs",
    "day", "days", "daily", "night", "nights", "nighttime",
    "morning", "mornings", "afternoon", "afternoons", "evening", "evenings",
    "week", "weeks", "month", "months", "time", "times", "while", "moment",
    "once", "twice", "every", "each", "per", "before", "after", "earlier", "later",
    "during", "until", "around", "about", "then", "am", "pm",
    # Stopwords, articles, pronouns, and ordinary prose connectors
    "a", "an", "the", "this", "that", "these", "those",
    "i", "we", "you", "she", "he", "they", "her", "him", "his", "hers", "them", "their", "theirs",
    "my", "our", "your",
    "is", "are", "was", "were", "be", "being", "been", "can", "will", "may",
    "and", "or", "but", "as", "at", "by", "for", "from", "in", "of", "on", "out", "over",
    "to", "up", "with", "without", "through", "near", "here", "there", "where", "when",
    "also", "just", "only", "still", "already", "again",
    "very", "too", "well", "so", "than", "says", "said", "includes", "include", "including",
})
CARE_ACTION_TOKEN = "_CARE_ACTION_"
CARE_ACTION_PHRASE_SPECS = (
    r"\b(?:put|puts|putting)\s+{child_target}\s+(?:down|to\s+bed|to\s+sleep|in\s+(?:the\s+)?crib)\b",
    r"\b(?:give|gives|giving|gave)\s+{child_target}\s+(?:(?:her|his|their|a|the)\s+)?(?:(?:last|bedtime|night|dream)\s+)?(?:feed|feeding|bottle|bath|cuddle)\b",
    r"\b(?:offer|offers|offering)\s+(?:(?:a|the)\s+)?(?:feed|bottle|breast|pacifier|dummy)\b",
    r"\b(?:use|uses|using)\s+(?:(?:the|a)\s+)?(?:white\s+noise|sound\s+machine|night\s+light|nightlight|swaddle|sleep\s+sack)\b",
    r"\b(?:add|adds|adding)\s+(?:(?:a|the)\s+)?(?:nap|feed|bath|white\s+noise|sound\s+machine)\b",
    r"\b(?:put|puts|putting)\s+(?:(?:some|a\s+little)\s+)?(?:white\s+noise|sound\s+machine)\s+on\b",
    r"\b(?:use|uses|using)\s+(?:(?:the|a|our|your|my)\s+)?sleep\s+(?:training\s+)?plan\b",
    r"\bfrom\s+start\s+to\s+finish\b",
    r"\b(?:start|starts|starting)\s+with\s+(?:a\s+calm\s+bedtime|week\s+(?:one|two|three|four|\d+))\b",
)
# A sentence must contain a concrete care-routine activity (never bare "once a day at bedtime").
CARE_ROUTINE_ACTIVITY = re.compile(
    r"\b(?:"
    r"white\s+noise|sound\s+machine|night\s*light|"
    r"drowsy|crib|bassinet|swaddl\w*|pacifier|dummy|"
    r"sleep\s+(?:training|plan|routine|sack)|to\s+sleep|sleeps|sleeping|slept|"
    r"put(?:s|ting)?\s+(?:\w+\s+){1,2}(?:down|in(?:to)?\s+(?:the\s+|her\s+|his\s+|their\s+|a\s+)?(?:crib|bassinet|bed))|"
    r"feed(?:s|ing|ings)?|fed|nurs(?:e|es|ing)|breastfeed\w*|breast\s*milk|milk|formula|bottles?|pump(?:s|ing)?|"
    r"naps?|napping|rock(?:s|ing)?|bath(?:s|e|ing)?|diapers?|burp(?:s|ing)?|cuddl(?:e|es|ing)|tummy\s+time|"
    r"dim(?:s|ming)?\s+(?:the\s+)?(?:room|lights?)|keep(?:s|ing)?\s+(?:the\s+)?room\s+dim|dim\s+room|dark\s+room|"
    r"read(?:s|ing)?\s+(?:a|an|one|the)\s+(?:short\s+)?(?:books?|stor(?:y|ies))|lullab(?:y|ies)|sing(?:s|ing)?|"
    r"calm\s+bedtime"
    r")\b",
    re.I,
)
CARE_ROUTINE_TITLE_PHRASES = re.compile(
    r"\b(?:White\s+Noise|Sound\s+Machine|Our\s+sleep\s+(?:training\s+)?plan)\b"
)
CARE_ROUTINE_TITLE_WORDS = frozenset({"White", "Noise", "Sound", "Machine", "Our"})
CARE_CITATION_MARKER = re.compile(r"\[S[0-9]+(?:\s*,\s*S[0-9]+)*\]")
CARE_ALLOWED_CHARS = re.compile(r"""^[A-Za-z0-9\s.,:;!?"'“”—–()-]+$""")
CARE_TOKEN = re.compile(rf"{CARE_ACTION_TOKEN}|[A-Za-z0-9]+(?:'[A-Za-z0-9]+)*")
CARE_QUAL_SOUND_AFTER = re.compile(r"\s+(?:white\s+noise|sound\s+machine)\b", re.I)
WHITE_NOISE_CUE = re.compile(r"\b(?:white\s+noise|sound\s+machine)\b", re.I)
# Toothbrushing guidance is exempted only when frequency directly modifies brushing
# and a pea-sized amount attaches directly to toothpaste, with no dosing verbs, medicines, or topicals.
BRUSHING_FREQUENCY = re.compile(
    r"\bbrush(?:ing)?(?:\s+(?:(?:your\s+|a\s+)?baby'?s|an?\s+infant'?s|their|her|his|the))?(?:\s+(?:first\s+)?(?:tooth|teeth))?"
    r"\s+(?:(?:once|twice|two\s+times|2\s+times)\s+(?:a|per)\s+day|(?:once|twice|two\s+times|2\s+times)\s+daily)\b",
    re.I,
)
KICK_COUNT_FREQUENCY = re.compile(
    r"\b(?:(?:do(?:ing)?|check(?:ing)?|track(?:ing)?|count(?:ing)?)\s+)?"
    r"(?:kick\s+counts?|kicks?|fetal\s+movements?|movements?)"
    r"\s+(?:(?:once|twice)\s+(?:a|per)\s+day|(?:once|twice)\s+daily)\b",
    re.I,
)
FEEDING_TIMING_FORM = re.compile(
    r"\b(?:before|after|with)\s+(?:a\s+|the\s+|her\s+|his\s+|their\s+|each\s+|every\s+)?(?:bottles?|feeds?|feedings?|meals?)\b",
    re.I,
)
NON_FEEDING_DOSING_VERB = re.compile(
    r"\b(?:give[ns]?|giving|gave|take[ns]?|taking|took|use[ds]?|using|apply|appl(?:ies|ied|ying)|rub(?:s|bed|bing)?|put(?:s|ting)?|dab(?:s|bed|bing)?|spread(?:s|ing)?|administer\w*)\b",
    re.I,
)
CARE_DOSE_CAPABLE_VERB = re.compile(
    r"\b(?:give[ns]?|giving|gave|use[ds]?|using|offer(?:s|ed|ing)?|put(?:s|ting)?|add(?:s|ed|ing)?|"
    r"apply|appl(?:ies|ied|ying)|rub(?:s|bed|bing)?|take[ns]?|taking|took|administer\w*|"
    r"try|tr(?:ies|ied|ying)|start(?:s|ed|ing)?|mix(?:es|ed|ing)?|squirt(?:s|ed|ing)?|"
    r"spray(?:s|ed|ing)?|drip(?:s|ped|ping)?|place[sd]?|placing)\b",
    re.I,
)
TOOTHPASTE_PEA_SIZED = re.compile(
    r"\bpea[- ]sized\b(?:\s+(?:amount|dab|bit))?"
    r"(?:\s+(?:after|for|at)\s+(?:age\s+\d+|ages?\s+\d+(?:\s*(?:to|-|–)\s*\d+)?|\d+\s+years?(?:\s+and\s+(?:up|older))?)\)?)?"
    r"\s+(?:of\s+)?(?:(?:children'?s|kids'?|baby|infant|non-?fluorid\w*|fluorid\w*)\s+){0,2}toothpaste\b",
    re.I,
)
ORAL_CARE_DISQUALIFIER = re.compile(
    r"\b(?:give[ns]?|giving|gave|take[ns]?|taking|took|apply|appl(?:ies|ied|ying)|rub(?:s|bed|bing)?|put(?:s|ting)?|administer\w*"
    r"|gels?(?!\s+teether)|creams?|ointments?|lotions?|balms?|numbing|gums?|drops?|syrups?|liquids?|tablets?)\b"
    r"|\bfluoride\b(?!-?\s*(?:containing\s+)?toothpaste\b)",
    re.I,
)
DRAFT_ORAL_CARE_DISQUALIFIER = re.compile(
    r"\b(?:dos(?:e[sd]?|age|ing)|mix(?:e[sd]|ing)?|into|dissolv(?:e[sd]?|ing)|crush(?:e[sd]|ing)?|combin(?:e[sd]?|ing))\b",
    re.I,
)
SAFE_ORAL_CARE_USE = re.compile(
    r"\b(?:use[ds]?|using)\s+"
    r"(?:(?:a|an|the)\s+)?"
    r"(?:(?:soft(?:[- ]bristled?)?|small|tiny|baby|infant|child(?:'s)?|children'?s|kids'?|rice[- ]grain|grain[- ]of[- ]rice|pea[- ]sized|chilled|cold|cool|damp|clean)\s+)*"
    r"(?:(?:smear|dab|bit|amount)\s+(?:\([^)]{0,60}\)\s+)?(?:of\s+)?)?"
    r"(?:(?:baby|infant|children'?s|kids'?|non-?fluorid\w*|fluorid\w*(?:-containing)?|soft(?:[- ]bristled?)?|clean)\s+){0,3}"
    r"(?:tooth(?:paste|brush(?:es)?)|water|teether|washcloth)\b",
    re.I,
)
ORAL_CLAUSE_BREAK = re.compile(r"\s*[,;]\s*|\s+(?:and|or|then|while|but)\s+", re.I)
DOSING_OR_ORAL_ACTION = re.compile(
    r"\b(?:give[ns]?|giving|gave|take[ns]?|taking|took|use[ds]?|using|apply|appl(?:ies|ied|ying)|rub(?:s|bed|bing)?|put(?:s|ting)?|administer\w*|brush(?:ing)?|teeth|tooth|gums?)\b",
    re.I,
)
QUESTION_CARE_ARITHMETIC = re.compile(r"\b(?:logged|recorded|total|add up|fluid ounce|unit)\b", re.I)
TOPICAL_PEA_SIZED = re.compile(
    r"\bpea[- ]sized\b(?:\s+(?:amount|dab|bit))?\s+(?:of\s+)?(?:\w+\s+){0,2}(?:gels?(?!\s+teether)|creams?|ointments?|lotions?|balms?|numbing|orajel|anbesol|benzocaine|lidocaine)\b"
    r"|\b(?:give[ns]?|giving|gave|take[ns]?|taking|took|use[ds]?|using|apply|appl(?:ies|ied|ying)|rub(?:s|bed|bing)?|put(?:s|ting)?)\b[^.!?\n]{0,25}\bpea[- ]sized\b"
    r"|\bpea[- ]sized\b[^.!?\n]{0,30}\b(?:on|onto|along|into)\s+(?:her|his|their|the|your|baby'?s)?\s*(?:gums?|skin|rash|mouth|cheek)\b",
    re.I,
)
APPLY_VERB = r"(?:apply|appl(?:ies|ied|ying)|rub(?:s|bed|bing)?|use[ds]?|using|give[ns]?|giving|gave|put(?:s|ting)?|dab(?:s|bed|bing)?|spread(?:s|ing)?|administer\w*)"
APPLY_VERB_RE = re.compile(rf"\b{APPLY_VERB}\b", re.I)
TOPICAL_ONLY_VERB = r"(?:apply|appl(?:ies|ied|ying)|rub(?:s|bed|bing)?|put(?:s|ting)?|dab(?:s|bed|bing)?|spread(?:s|ing)?|administer\w*)"
QUAL_AMOUNT = r"(?:a\s+(?:small|tiny|little|thin)\s+(?:amount|bit|dab|drop|layer)|a\s+(?:little|dab|drop|bit|smear|pea[- ]sized(?:\s+(?:amount|dab|bit))?)|some)"
TOOTHPASTE_NOUN = r"(?:(?:baby|infant|children'?s|kids'?|non-?fluorid\w*|fluorid\w*(?:-containing)?)\s+){0,2}toothpaste\b"
TOPICAL_PRODUCT = (
    r"(?:(?:baby\s+)?orajel|anbesol|hurricaine|orabase|camilia|hyland'?s|zilactin|kanka|boiron|benzocaine|lidocaine|belladonna|"
    r"(?:numbing|teething|topical|anesthetic|medicated)\s+(?:gels?|creams?|ointments?|balms?|lotions?|drops?|tablets?|liquids?|rubs?|remed(?:y|ies))|"
    r"teething\s+tablets?|topical\s+anesthetics?|gripe\s+water|"
    r"(?:(?:the|a|an|this|that|some|her|his|their|your|oral)\s+)?(?:gels?(?!\s+teether)|creams?|ointments?|balms?|lotions?|drops?|syrups?))"
)
TOPICAL_ACTIVE = re.compile(rf"\b{APPLY_VERB}\b[^.!?\n]{{0,40}}\b{TOPICAL_PRODUCT}\b", re.I)
TOPICAL_PASSIVE = re.compile(
    rf"\b{TOPICAL_PRODUCT}\b[^.!?\n]{{0,20}}\b(?:(?:can|may|could|should|might)\s+(?:be\s+)?(?:applied|rubbed|used|given|put|dabbed|spread|administered)|(?:is|are)\s+(?:applied|rubbed|given|put|dabbed|spread|administered))\b",
    re.I,
)
TOPICAL_QUAL_ACTIVE = re.compile(
    rf"\b{TOPICAL_ONLY_VERB}\b(?:\s+(?:her|him|them|your\s+baby|the\s+baby))?\s+{QUAL_AMOUNT}\b"
    rf"(?!\s+(?:of\s+)?(?:{TOOTHPASTE_NOUN}|water|milk|formula|breast\s*milk|pressure|gentle\s+pressure))",
    re.I,
)
TOPICAL_ON_GUMS = re.compile(
    rf"\b{TOPICAL_ONLY_VERB}\b[^.!?\n]{{0,20}}\b(?:it|them)\b[^.!?\n]{{0,25}}\b(?:on|onto|along|into|to)\s+(?:her|his|their|the|your|baby'?s)?\s*gums?\b",
    re.I,
)
BRAND_ACTIVE = re.compile(
    r"\b(?:apply|appl(?:ies|ied|ying)|rub(?:s|bed|bing)?|use[ds]?|using|give[ns]?|giving|gave|put(?:s|ting)?|dab(?:s|bed|bing)?|spread(?:s|ing)?|administer\w*)\b"
    r"(?:\s+(?:her|him|them|your\s+baby|the\s+baby))?"
    r"(?:\s+(?:a\s+small\s+amount\s+of|a\s+tiny\s+amount\s+of|a\s+little(?:\s+of)?|some(?:\s+of)?|a\s+dab\s+of))?"
    r"\s+([A-Z][A-Za-z0-9'-]{2,20}(?:\s+[A-Z][A-Za-z0-9'-]{2,20})?)\b"
)
BRAND_PASSIVE = re.compile(
    r"\b([A-Z][A-Za-z0-9'-]{2,20}(?:\s+[A-Z][A-Za-z0-9'-]{2,20})?)\s+(?:can|may|could|should|might)\s+be\s+(?:applied|rubbed|given|used|put|dabbed|spread|administered)\b"
)
# Only this closed sentence shape can excuse a brand match. A comma, semicolon,
# product list, or free-text timing clause must go through the ordinary floor.
FORMULA_NAME = (
    r"\b(?:enfamil(?:\s+enfacare)?|enfacare|similac|gerber\s+good\s+start|kendamil|bobbie|byheart|nutramigen|alimentum|"
    r"(?:kirkland|parent's\s+choice|up\s*&\s*up)\s+formula)\b"
)
FORMULA_OBJECT = rf"{FORMULA_NAME}(?:\s+(?:infant\s+)?formula\b)?"
FORMULA_HISTORY_ACTION = re.compile(
    rf"\b(?:(?:used|(?:started|began|was|were)\s+using)\s+{FORMULA_OBJECT}"
    rf"|switched\s+(?:from\s+{FORMULA_OBJECT}\s+)?to\s+{FORMULA_OBJECT})", re.I,
)
FORMULA_HISTORY_TIME = (
    r"(?:yesterday|today|(?:last|this)\s+(?:week|month|year)|for\s+the\s+first\s+time|"
    rf"for\s+(?:an?|{NUMBER})\s+(?:days?|weeks?|months?|years?)|"
    rf"{NUMBER}\s+(?:days?|weeks?|months?|years?)\s+ago|"
    r"on\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|"
    r"(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|"
    r"oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+[0-9]{1,2}(?:st|nd|rd|th)?(?:,\s+20[0-9]{2})?))"
)
FORMULA_HISTORY_SUBJECT = r"(?P<subject>[\w'-]+(?:\s+[\w'-]+){0,2})"
FORMULA_HISTORY = re.compile(
    rf"{FORMULA_HISTORY_SUBJECT}\s+{FORMULA_HISTORY_ACTION.pattern}"
    rf"(?:\s+before\s+switching\s+to\s+{FORMULA_OBJECT})?(?:\s+{FORMULA_HISTORY_TIME})?\s*[.!?]?", re.I,
)
CLOCK_TIME = r"\d{1,2}(?::\d{2})?\s*(?:am|pm)"
# The allow-side shapes read ASCII digits only; CLOCK_TIME stays broad where it finds times to check or refuse.
FEED_CLOCK = r"[0-9]{1,2}(?::[0-9]{2})?\s*(?:am|pm)"
# Recognize the narrow past-feed context separately from sentences that start or switch a formula.
FORMULA_FEED_HISTORY = re.compile(
    rf"(?:before\s+that\s+)?{FORMULA_HISTORY_SUBJECT}\s+had\s+{FORMULA_OBJECT}(?:\s+from\s+the\s+hospital)?\s*[.!?]?", re.I,
)
FORMULA_NAME_RE = re.compile(FORMULA_NAME, re.I)
# These labels are evidence keys for the retry, separate from the legacy dose rules.
# Retail names and ambiguous variants require an explicit feeding noun.
ENFAMIL_VARIANT = r"(?:enfacare|neuropro|gentlease|a\.r\.?)"
FORMULA_LABEL = re.compile(
    rf"\b(?:enfamil(?:\s+{ENFAMIL_VARIANT}|\s*\(\s*{ENFAMIL_VARIANT}\s*\)|\s+[-–—]\s+{ENFAMIL_VARIANT}){{0,2}}|"
    r"s[ie]mila[ck](?:\s+(?:pro[- ]advance|pro[- ]sensitive|sensitive|advance|neosure|total comfort|360 total care(?: sensitive)?))?|"
    r"enfacare|neuropro|gentlease|pro[- ]advance|neosure|gerber\s+good\s+start|kendamil|bobbie|byheart|nutramigen|alimentum|"
    rf"(?:{RETAIL_BRAND}|sensitive|a2)"
    r"(?=\s+(?:infant\s+)?(?:formula|milk)\b))(?=\W|$)", re.I,
)
# The whole sentence a report of past formula use may be: "Your Dec 14 note says she was using Semilac before Enfamil."
# Closed on purpose, like FORMULA_HISTORY: another product, a reason, a comma and an instruction, or "gas relief" after the
# name leaves the sentence to the ordinary floor. A child's name reads as "she" (_as_she).
_TOLD_DATE = (
    r"(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|yesterday|"
    r"(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|"
    r"oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+[0-9]{1,2}(?:st|nd|rd|th)?(?:,\s+20[0-9]{2})?)"
)
_TOLD_POINT = rf"(?:before|after|until)\s+(?:that|this|then|{_TOLD_DATE}|{FORMULA_LABEL.pattern})"
_TOLD_LEAD = (
    r"\s*(?:[-*•]\s+)?"
    rf"(?:(?:{_TOLD_POINT}|at\s+first|at\s+the\s+hospital|(?:on\s+)?{_TOLD_DATE}|"
    r"(?:based\s+on|from|according\s+to)\s+your\s+(?:notes?|logs?|entries)),?\s+)?"
    rf"(?:(?:your|the|a)\s+(?:{_TOLD_DATE}\s+)?(?:(?:first|feeding|feed|bottle|formula)\s+){{0,2}}(?:note|log|entry)\s+"
    r"(?:says|said|shows|mentions)\s+(?:that\s+)?)?"
)
_TOLD_VERB = (
    r"(?:(?:she|he|they|you|we)\s+(?:(?:was|were|had\s+been)\s+(?:(?:also|already|still|first)\s+)?(?:using|given)|"
    r"(?:(?:had|also|first)\s+)?used)|"
    r"(?:you|we|they|the\s+hospital|the\s+nurses?)\s+gave\s+(?:her|him|them|she))\s+"
)
_TOLD_TAIL = (
    rf"(?:,?\s+(?:{_TOLD_POINT}|{FORMULA_HISTORY_TIME}|at\s+first|first|(?:at|from)\s+the\s+hospital|(?:on\s+)?{_TOLD_DATE}|"
    rf"(?:and\s+then|and|then|before|until)\s+(?:(?:she|he|they|you|we)\s+)?(?:switched|switching|changed|changing)\s+to\s+{FORMULA_LABEL.pattern}|"
    r"(?:which|that)\s+(?:the\s+hospital\s+gave\s+(?:her|him|them|you)|(?:she|he|they|you)\s+(?:got|had)\s+(?:at|from)\s+the\s+hospital))){0,4}"
    r"\s*(?:[.!]\s*)?"
)
_TOLD_LOOK = r"(?:(?:the|some)\s+)?(?:(?:blue|green|orange|purple|yellow|pink|liquid)\s+)?"
TOLD_FORMULA = re.compile(
    rf"{_TOLD_LEAD}{_TOLD_VERB}{_TOLD_LOOK}{FORMULA_LABEL.pattern}(?:\s+(?:infant\s+)?(?:formula|milk))?{_TOLD_TAIL}", re.I)
TOLD_SWITCH = re.compile(
    rf"{_TOLD_LEAD}(?:then\s+)?(?:she|he|they|you|we)\s+(?:then\s+)?(?:switched|changed)\s+(?:from\s+{FORMULA_LABEL.pattern}\s+)?"
    rf"to\s+{FORMULA_LABEL.pattern}(?:\s+(?:infant\s+)?(?:formula|milk))?{_TOLD_TAIL}", re.I)
# Her own note quoted, when the note only names the formula: 'Your Dec 14 note says "Blue Semilac from hospital before this."'
TOLD_NOTE = re.compile(
    rf"\s*(?:[-*•]\s+)?(?:your|the|that)\s+(?:{_TOLD_DATE}\s+)?(?:(?:first|feeding|feed|bottle|formula)\s+){{0,2}}(?:note|log|entry)\s+"
    rf"(?:says|said|shows|mentions)\s*:?\s*[\"“](?:first\s+time\s+)?{_TOLD_LOOK}{FORMULA_LABEL.pattern}(?:\s+[-–—]\s+{FORMULA_LABEL.pattern})?"
    r"(?:\s+(?:formula|milk|for\s+premature\s+babies|(?:from|at)\s+(?:the\s+)?hospital|before\s+(?:this|that))){0,3}[.!]?[\"”]\s*(?:[.!]\s*)?", re.I)
# The app's own last line, on most answers from her entries.
TOLD_CAVEAT = re.compile(r"\s*(?:[-*•]\s+)?" + re.escape(CAVEAT).replace("’", "['’]") + r"\s*")
_TOLD_FORMULAS = (TOLD_FORMULA, TOLD_SWITCH, TOLD_NOTE, TOLD_CAVEAT)
# "She was using Philips bottles before that.": the same report, of any capitalized name BRAND_ACTIVE takes for a product.
TOLD_PRODUCT = re.compile(
    rf"{_TOLD_LEAD}{_TOLD_VERB}(?-i:[A-Z][A-Za-z0-9'-]{{2,20}}(?:[ ]+[A-Z][A-Za-z0-9'-]{{2,20}})?)"
    rf"(?:\s+(?:(?:infant\s+)?(?:formula|milk)|bottles?|nipples?|pacifiers?|diapers?|wipes?))?{_TOLD_TAIL}", re.I)
FORMULA_FORTIFICATION = re.compile(
    r"\s+with iron\b(?=\s*(?:$|[,.!?;)\]]|\b(?:on|at|after|before|since|last|during)\b))", re.I,
)
FORMULA_LABEL_NOUN = re.compile(r"\s+(?:infant\s+)?(?:formula|milk)\b", re.I)
FORMULA_LABEL_ATTACHMENT = re.compile(r"\s*(?:[-–—(]\s*|with\s+)", re.I)
FORMULA_LABEL_BOUNDARY = re.compile(
    r"\s*(?:$|[,.!?;()\[\]\"“”–—-]|\d|\b(?:at|on|in|of|from|to|before|after|since|last|this|yesterday|today|ago|"
    r"for|during|and|or|with|alongside|plus|as|was|is|were|had|came|instead|according|logged|formula|milk|bottle|feed|"
    r"morning|afternoon|evening|night|"
    r"monday|tuesday|wednesday|thursday|friday|saturday|sunday|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|"
    r"may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b)", re.I,
)
MEDICINE_ACTION_ACTIVE = re.compile(
    r"\b(?:give[ns]?|giving|gave|take[ns]?|taking|took|use[ds]?|using|apply|appl(?:ies|ied|ying)|rub(?:s|bed|bing)?|put(?:s|ting)?|dab(?:s|bed|bing)?|administer\w*)\b"
    r"(?:\s+(?:her|him|them|your\s+baby|the\s+baby))?\s+"
    rf"(?:it|them|some|a\s+little|a\s+small\s+amount|a\s+tiny\s+amount|a\s+dab|a\s+drop|a\s+dose|(?:(?:the|her|his|their|this|that)\s+)?{MEDICINE_WORDS.pattern})\b",
    re.I,
)
MEDICINE_ACTION_PASSIVE = re.compile(
    rf"\b(?:it|them|{MEDICINE_WORDS.pattern})\s+(?:can|may|could|should|might)\s+(?:be\s+)?(?:given|taken|used|applied|rubbed|put|dabbed|administered)\b",
    re.I,
)
LOGGED_AMOUNT = re.compile(r"^\W*you logged\b(?!.*\b(?:give|take|can|should|every|twice|daily)\b)", re.I)
# A refusal only covers what it's a refusal of: "I can't say whether it's eczema", not "I can't diagnose, but it's eczema".
ABOUT_THE_PREDICATE = re.compile(r"\b(?:can't|cannot|can not|won't|unable to|not able to|don't know|not sure)\b[^,;]{0,30}\b(?:if|whether|what|why)\b[^,;]*$", re.I)
# Only impersonal "it is normal to ..." / "it is normal for <group> to ..."
# passes without hitting the diagnosis floor; personal subjects, bare "normal stage of development",
# and child references keep the refusal.
ON_HER_NORMAL = r"normal(?!\s+(?:to|for (?:new\w*|babies|infants|toddlers|most|many|people|pregnan\w*)\s+to)\b)"
GENERAL_STAGE_OF_DEVELOPMENT = re.compile(
    r"\bit(?:'s|\s+is)\s+a\s+normal\s+(?:part|stage)\s+of\s+(?:baby|infant|toddler|newborn|child|early)\s+(?:development|growing|teething)\b",
    re.I,
)
DOCTOR_ROLE = r"(?:doctor|pediatrician|paediatrician|provider|healthcare\s+provider|care\s+team|pharmacist)"
SAFE_MEDICINE_MENTION = re.compile(
    r"\b(?:warns?\s+against|advise[sd]?\s+against|recommend[sd]?\s+against|cautions?\s+against|discourages?|avoid(?:s|ed|ing)?|not\s+recommended"
    r"|(?:do\s+not|don't|should\s+not|shouldn't|never|not\s+to)\s+(?:give|use|apply|rub|try|offer))\s+"
    r"(?:(?:using|giving|applying|rubbing)\s+)?"
    r"(?:(?!\b(?:says?|said|is|are|was|were|can|may|might|should|will|helps?|give[ns]?|use[ds]?|take[ns]?|apply|rub|try)\b)[\w'-]+\s+){0,6}$"
    rf"|\b(?:ask|talk\s+to|check\s+with|consult|speak\s+(?:with|to))\b[^,;]*\b{DOCTOR_ROLE}\b[^,;]*\bbefore\s+"
    r"(?:(?:giving|using|taking|applying|offering|trying)\s+)?"
    r"(?:(?!\b(?:says?|said|is|are|was|were|can|may|might|should|will|helps?|give[ns]?|use[ds]?|take[ns]?|apply|rub|try)\b)[\w'-]+\s+){0,4}$",
    re.I,
)
SAFE_MEDICINE_PASSIVE_WARNING = re.compile(
    r"^\s*(?:(?:and|or)\s+(?:other\s+)?(?:[\w'-]+\s+){0,3})?"
    r"(?:(?:is|are)\s+(?:not\s+(?:recommended|advised|proven)|discouraged)|should\s+(?:be\s+avoided|not\s+be\s+(?:given|used)))\b",
    re.I,
)
# A bottle, bath or feed can be the delivery method for a product. Require a
# product cue or a measured amount attached to the care phrase itself.
CARE_DOSE_OBJECT = r"(?:bottles?|bath(?:s|water|\s+time)?|feed(?:s|ings?)?)"
CARE_DOSE_DETERMINER = r"(?:(?:a|an|the|some|this|that|her|his|their|your|each|every)\s+)?"
CARE_DOSE_PRODUCT = (
    rf"(?:{MEDICINE_NAMES}|{SUPPLEMENT_NAME}|{TOPICAL_PRODUCT}|"
    r"vicks|vapo\s*rub|baby\s*rub|mylicon|simethicone|melatonin|zarbee'?s|calpol|panadol|nurofen|"
    r"nyquil|dayquil|zyrtec|hydrocortisone|aquaphor|desitin|"
    rf"vitamin\s+[a-z]\d{{0,2}}\b(?!{FORTIFIED_VITAMIN_SUFFIX})|vitamins|multivitamins?|"
    r"meds?|medications?|medicines?|supplements?|oils?|serums?|suspensions?|tinctures?|"
    r"pills?|tablets?|capsules?|sprays?|salves?|(?:chest|vapor)\s+rubs?)\b(?!-free\b)"
)
FORMULA_HISTORY_DISQUALIFIER = re.compile(
    rf"{MEDICINE_WORDS.pattern}|{LIQUID_AMOUNT.pattern}|{FREQUENCY.pattern}|\b{CARE_DOSE_PRODUCT}"
    r"|\b(?:add\w*|mix\w*)\b", re.I,
)
FORMULA_OTHER_PRODUCT = re.compile(
    rf"{MEDICINE_WORDS.pattern}|\b{CARE_DOSE_PRODUCT}|\b(?:honey|rice cereal|chamomile tea|cetirizine|claritin|biogaia|pedialyte|enfalyte)\b", re.I,
)
FORMULA_DIRECTIVE = re.compile(
    r"(?:^|[.!?;:\n]|\s[-–—]\s|\b(?:and|then)\b)\s*(?:please\s+)?"
    r"(?:(?:you|she|he|they)\s+(?:can|may|should|could)\s+have\b|"
    r"(?:(?:you|she|he|they)\s+(?:can|may|should|could)\s+)?"
    r"(?:give|add|mix|put|use|try|start|stir|dissolve|combine|offer|administer|apply|rub|take)\b)", re.I,
)
FORMULA_FEED_CONTEXT = re.compile(
    rf"(?:the\s+|a\s+|an\s+)?(?:{QUANTITY}(?:ml|oz|milliliters?|ounces?)\s+(?:bottle|feed)\b"
    rf"(?!\s+(?:of|with|plus)\s+(?!that\b|formula\b|milk\b))|"
    r"(?:that|she|he|you|before|after|according|on|at|previously|a\s+note|"
    r"(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)(?:'s)?|"
    r"jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|"
    # \d, not [0-9]: _formula_labels reads this on refusal paths too (question names, timed suggestions).
    r"sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b|\d{4}\b)", re.I,
)
FORMULA_HISTORY_QUESTION = re.compile(r"\b(?:when did|first|before|switch|started|history|logs?|notes?|was [^.!?\n]{1,60} on)\b", re.I)
FEED_DATE = (
    r"(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|"
    r"(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|"
    r"sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+[0-9]{1,2}(?:st|nd|rd|th)?(?:,\s+20[0-9]{2})?)"
)
# ASCII digits only: float() reads other scripts' digits, so "١٠ mL" would otherwise equal a 10 mL record.
FEED_SIZE = r"[0-9]{1,4}(?:\.[0-9]{1,3})?\s*(?:ml|oz)"
FEED_AMOUNT = re.compile(r"(?<![\w.+−-])(?P<amount>[0-9]{1,4}(?:\.[0-9]{1,3})?)\s*(?P<unit>ml|oz)\b", re.I)
FEED_BOTTLE = rf"(?:a\s+|the\s+)?{FEED_SIZE}\s+(?:(?:morning|afternoon|evening|night)\s+)?(?:bottle|feed)"
HISTORY_LABEL_TOKEN = "\0"
HISTORY_LABEL = (
    rf"(?:iron[- ]fortified\s+)?{HISTORY_LABEL_TOKEN}(?:\s*\(\s*{HISTORY_LABEL_TOKEN}(?:\s+for premature babies)?\s*\))?"
    r"(?:\s+(?:infant\s+)?(?:formula|milk))?"
)
HISTORY_TIME = (
    rf"(?:(?:,?\s*(?:on\s+)?{FEED_DATE})(?:\s+at\s+{FEED_CLOCK})?|\s+at\s+{FEED_CLOCK}|\s+{FORMULA_HISTORY_TIME})"
)
HISTORY_PREFIX = (
    r"(?:(?:based on your logs,|your notes show|from your feeding records,)\s+)?"
    rf"(?P<log_time>(?:the evening log says|according to your {FEED_DATE} bottle log,)\s+)?"
)
CITED_FORMULA_HISTORY = re.compile(
    rf"{HISTORY_PREFIX}(?P<earlier>before that,?\s+|on {FEED_DATE}\s+)?"
    rf"{FORMULA_HISTORY_SUBJECT}\s+"
    rf"(?:(?:started|began)\s+using|(?:first\s+)?(?:used|had|got|tried)|"
    rf"switched(?:\s+from\s+{HISTORY_LABEL})?\s+to|moved to|was introduced to|transitioned to)\s+"
    rf"(?:blue\s+)?{HISTORY_LABEL}(?P<time>{HISTORY_TIME})?"
    rf"(?:\s*(?:,|\()\s*{FEED_BOTTLE}\)?)?"
    rf"(?P<bottle_time>\s+(?:with|during)\s+{FEED_BOTTLE}(?:\s+at\s+{FEED_CLOCK})?)?"
    rf"(?P<after>\s*,?\s+after\s+(?:switching from|using(?: blue)?|the hospital had logged)\s+{HISTORY_LABEL})?"
    r"(?:\s+from\s+(?:the\s+)?hospital)?(?:,\s+according to your notes)?\s*[.!?]?", re.I,
)
FEED_HISTORY_CONTEXT = re.compile(
    rf"(?:the bottle log is {FEED_SIZE}|(?:she|he) started with {FEED_BOTTLE}|"
    rf"you also logged {FEED_BOTTLE} at that time)\s*[.!?]?", re.I,
)
PRIOR_FORMULA_NOTE = re.compile(
    rf"prior to that,?\s+your note mentions (?:blue\s+)?{HISTORY_LABEL} from (?:the\s+)?hospital\s*[.!?]?", re.I,
)
FEED_NOTE_QUOTE = re.compile(
    r"(?:(?:your|the)\s+note\s+(?:says|reads)|the preceding bottle note says)\s+[\"'](?P<note>.+)[\"']\s*[.!?]?",
    re.I,
)
FEED_RECORD_WORDS = frozenset(
    """a after all am an and as at babies baby before blue bottle bottles breast breastmilk child during
    earlier evening feed feeding feeds first for formula from had hospital infant iron-fortified last log logged
    logs milk milliliters ml month morning new next night note notes of on only ounce ounces oz pm
    premature previously she started switched that the they this time to today took using was week with yesterday
    monday tuesday wednesday thursday friday saturday sunday january february march april may june july august
    september october november december jan feb mar apr jun jul aug sep sept oct nov dec""".split()
)
FEED_RECORD_WORD = re.compile(r"[^\W\d_]+(?:['-][^\W\d_]+)*")
FEED_QUESTION_WORDS = FEED_RECORD_WORDS | frozenset(
    "about began could did does get got her him his how i introduced me moved my our show start switch tell them transitioned use used we were what when which who your".split()
)
CITED_PAST_FEED = re.compile(
    rf"(?:before\s+that,?\s+)?(?P<subject>[^!\n?]{{1,120}}?)\s+had\s+{FEED_AMOUNT.pattern}"
    rf"\s+at\s+{FEED_CLOCK}\s*[.!?]?", re.I,
)
IRON_COMPOSITION = re.compile(
    r"how much iron (?:(?:is )?in (?P<in>.+?)|does (?P<subject>.+?) (?:contain|have|provide)(?: per serving)?)\s*\??", re.I,
)


class FeedingEvidence(NamedTuple):
    text: str
    child: str | None = None
    amount: float | None = None
    unit: str | None = None
    clock: str | None = None


# A named feeding liquid can still be a normal feed. The existing floor
# continues to check the rest of the sentence for a dose.
CARE_DOSE_ML = (
    r"(?:mls?|milliliters?|millilitres?)"
    r"(?!\s+(?:of\s+)?(?:freshly\s+)?(?:(?:expressed|pumped|prepared|infant|whole|plain|warm)\s+)?"
    r"(?:breast\s*milk|milk|formula|water)\b(?!-))"
)
CARE_DOSE_AMOUNT = (
    r"(?:(?:about|up\s+to|at\s+most|no\s+more\s+than)\s+)?"
    rf"(?:{QUANTITY}(?:pumps?|squirts?|drops?|{CARE_DOSE_ML})|a\s+(?:squirt|drop))\b"
    r"(?!\s+toys?\b)"
)
CARE_DOSE_ADJUNCT = re.compile(
    rf"\b{CARE_DOSE_OBJECT}\s+(?:of|with|in|into|plus)\s+{CARE_DOSE_DETERMINER}"
    rf"(?:{CARE_DOSE_AMOUNT}|(?:(?!(?:and|or|then|but|after|before|to|while|during|no|without|avoid\w*)\b)[\w'-]+\s+){{0,3}}{CARE_DOSE_PRODUCT})",
    re.I,
)
CARE_DOSE_TIMING = rf"(?:{FREQUENCY.pattern}|\bevery\s+{NUMBER}\s+hrs?\b|\bat\s+bedtime\b|\bdaily\b)"
CARE_DOSE_TIMING_COMMA = re.compile(rf",(?=\s+{CARE_DOSE_TIMING})", re.I)
CARE_DOSE_ADDITION = re.compile(
    r"\b(?:include[sd]?|including|add(?:s|ed|ing)?|mix(?:es|ed|ing)?|put(?:s|ting)?|squirt(?:s|ed|ing)?|"
    r"use[ds]?|using|give[ns]?|giving|gave|offer(?:s|ed|ing)?|administer\w*)\s+"
    r"(?:(?:her|him|them|the\s+baby)\s+)?"
    rf"{CARE_DOSE_DETERMINER}(?:(?:{CARE_DOSE_AMOUNT}|(?:oral\s+)?{CARE_DOSE_PRODUCT})"
    rf"\s+(?:in|into|to|with)\s+{CARE_DOSE_DETERMINER}{CARE_DOSE_OBJECT}\b|"
    rf"{NUMBER}\s+(?:in|into|to|with)\s+{CARE_DOSE_DETERMINER}{CARE_DOSE_OBJECT}\s+{CARE_DOSE_TIMING})",
    re.I,
)
INSTRUCTION_NEGATED_OR_REFERRED = re.compile(
    r"\b(?:do not|don't|did not|didn't|does not|doesn't|should not|shouldn't|cannot|can't|must not|never|avoid\w*"
    r"|warns?\s+against|advise[sd]?\s+against|recommend[sd]?\s+against|cautions?\s+against|discourages?|not\s+recommended)\b"
    rf"|\b(?:ask|talk\s+to|check\s+with|consult)\b[^,;]*\b{DOCTOR_ROLE}\b[^,;]*\bbefore\b"
    r"|\bbefore\s+(?:you\s+)?$"
    r"|\bnot\s+to\s+$"
    r"|\b(?:not|without)\s+(?:be\s+)?$",
    re.I,
)
DOCTOR_REFERRAL_VERB = (
    r"(?:ask(?:ing)?|call(?:ing)?|contact(?:ing)?|consult(?:ing)?|check(?:ing)?\s+with|"
    r"talk(?:ing)?\s+to|speak(?:ing)?\s+(?:with|to)|see(?:ing)?|reach(?:ing)?\s+out\s+to|"
    r"follow(?:ing)?\s+up\s+with|mention(?:ing)?\s+(?:it\s+|this\s+|that\s+)?to|"
    r"bring(?:ing)?\s+(?:it\s+|this\s+|that\s+)?up\s+with|check\s+in\s+with)"
)
DOCTOR_REFERRAL_POSSESSIVE = re.compile(
    rf"\b{DOCTOR_REFERRAL_VERB}\s+(?:(?:your|the|my)\s+(?:baby|son|daughter|child|newborn|infant|toddler|little\s+one)'s|her|his|their|(?-i:[A-Z][a-z]{{1,20}})'s)\s+{DOCTOR_ROLE}\b",
    re.I,
)
PERSONAL_NORMAL_REF = re.compile(
    r"\b(?:her|his|him|she|he)\b"
    r"|\b(?:your|the|my)\s+(?:baby|son|daughter|child|newborn|infant|toddler|little\s+one)\b"
    r"|\byour\s+(?:spotting|bleeding|drooling|rash|symptoms?|fever|pain)\b"
    r"|\b(?:at|for)\s+(?:this|that|her|his|their)\s+age\b"
    r"|\b(?:for|like)\s+(?:her|him|them|your\s+baby|the\s+baby|my\s+baby)\b"
    r"|\b(?:baby|babies|infants?|newborns?|toddlers?|children|kids|ones)\s+(?:her|his|their)\s+age\b"
    r"|\btheir\b(?!\s+(?:hands?|fingers?|mouths?|gums?|teeth|first\s+tooth|own|noses?)\b)",
    re.I,
)
PLURAL_CATEGORY_NP = re.compile(r"\b(?:babies|infants|newborns)\b", re.I)
COMPETING_PERSON_NP = re.compile(
    r"\b(?:her|his|him|she|he|baby|infant|newborn|toddler|child|son|daughter|little\s+one|lo|nene|neni|kid|one|person|"
    r"mom|mother|dad|father|parent|parents|caregiver|caregivers|doctor|provider|pediatrician|midwife)\b",
    re.I,
)
COMPETING_CHILD_NP = re.compile(
    r"\b(?:her|his|him|she|he|baby|infant|newborn|toddler|child|son|daughter|little\s+one|lo|nene|neni)\b",
    re.I,
)
GENERIC_THE_BABY_OBJECT = re.compile(
    r"\b(?:more\s+than|(?:rarely|seldom|usually\s+(?:don't|do\s+not|doesn't|does\s+not)|don't|do\s+not|doesn't|does\s+not|not)\s+(?:bother|distress|upset|harm|hurt))\s+the\s+baby\b",
    re.I,
)
APPENDED_PERSONAL_MODIFIER = re.compile(
    r"^\s*(?:(?:and|or)\s+)?(?:especially|particularly|including|notably|even|also)?\s*(?:for|like|at|in|with)\b",
    re.I,
)
BASELINE_PATTERN_AFTER = re.compile(r"^\s+(?:pattern|movements?|kicks?|rhythm|baseline|routine)\b", re.I)
COMMON_NON_VERDICT_AFTER = re.compile(r"^\s+(?:myth|misconception|question|concern|worry|belief|rumou?r|saying|idea)\b", re.I)
EXPECTED_KEEP_MOVING_AFTER = re.compile(r"^\s+to\s+(?:keep\s+|continue\s+)?(?:mov(?:e|ing)|kick(?:ing)?)\b", re.I)
CHECK_IF_OKAY_BEFORE = re.compile(
    r"(?:\bto\s+|\b(?:doctor|pediatrician|paediatrician|provider|midwife|clinician|care\s+team|they)\s+can\s+)"
    r"(?:make\s+sure|check(?:\s+(?:that|if|whether))?|see\s+(?:if|whether))\s+"
    r"(?:[\w'-]+\s+){0,4}$",
    re.I,
)
MOVEMENT_FEEL_DIFFERENT_AFTER = re.compile(
    r"^\s+for\s+(?:your|the|a)\s+baby(?:'s)?\s+(?:movements?|kicks?)\s+to\s+feel\s+(?:different|more\s+like)\b",
    re.I,
)
WHY_DIAGNOSIS_TERM = re.compile(
    rf"\b(?:{CONDITIONS}|gerd|bronchiolitis|intolerance|asthma|dehydrat\w*|diarrhea|constipation)\b",
    re.I,
)
SAFE_WHY_PLURAL_FOLLOWUP = re.compile(r"^\s*(?:babies|infants|newborns|toddlers)\b", re.I)
SAFE_WHY_SOURCE_CARE_ACTION = re.compile(
    r"^\s*(?:trusted\s+sources|sources|experts|doctors|clinicians|providers|midwives|(?:the\s+)?(?:nhs|aap|acog|cdc|who|medlineplus))\s+"
    r"(?:advis\w*|recommend\w*|urg\w*|suggest\w*|encourag\w*|remind\w*)\s+"
    r"(?:(?:parents?|you|pregnant\s+people)\s+to\s+)?"
    r"(?:seek\w*|call\w*|contact\w*|get\w*\s+checked|check\w*\s+with|report\w*|monitor\w*|track\w*|know\w*)\b",
    re.I,
)
SAFE_WHY_CARE_RATIONALE = re.compile(
    r"^\s*(?:any\s+(?:decrease|drop|reduction|change)\b"
    r"|it(?:'s|\s+is)\s+important\b"
    r"|(?:getting\s+to\s+know|tracking|monitoring)\b"
    r"|you\s+should\s+(?:seek|call|contact)\b)",
    re.I,
)
QUESTION_SPECIFIC_CHILD = re.compile(
    r"\b(?:my|our|the)\s+(?:baby|son|daughter|child|newborn|infant|toddler|little\s+one|lo|nene|neni)\b"
    r"|\b(?:she|he|her|hers|him|his|shes|hes|their|theirs)\b"
    r"|\b(?:is|are)\s+(?:this|that|it|these|those)\b",
    re.I,
)
NON_CHILD_PROPER_NOUNS = frozenset({
    "I", "It", "That", "This", "There", "Here", "What", "Who", "Where", "When", "How", "Why", "Let", "One",
    "Everyone", "Someone", "Everything", "Nothing", "Something",
    "AAP", "CDC", "FDA", "NHS", "WHO", "ACOG", "ADA", "NIH", "MedlinePlus", "American", "Academy", "Pediatrics",
    "Tylenol", "Motrin", "Advil", "Orajel", "Anbesol", "Hurricaine", "Orabase", "Camilia", "Zilactin", "Kanka",
    "Benadryl", "Zofran", "Unisom", "Ibuprofen", "Acetaminophen", "Paracetamol", "Aspirin", "Amoxicillin",
    "Benzocaine", "Lidocaine", "Baby", "Mom", "Doctor", "Teething", "Many", "Once", "Ask", "The", "According",
    "Your", "If", "After", "Before", "Brush", "Use", "Give", "Apply", "Very", "Some", "Most", "Babies", "Infants",
    "Newborns", "Toddlers", "Parents", "People", "Children", "Kids", "Sources", "Note", "Notes", "Visit", "Yes", "No",
    "Please", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday",
    "January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December",
})
DRAFT_TRUSTED_SOURCE_NAME = re.compile(
    r"\b(?:"
    r"Mayo\s+Clinic(?:'s)?"
    r"|Cleveland\s+Clinic(?:'s)?"
    r"|Nemours\s+(?:KidsHealth|Children'?s\s+Health)(?:'s)?"
    r"|(?:Office\s+on\s+)?Women'?s\s+Health(?:'s)?"
    r"|Society\s+for\s+Maternal[- ]Fetal\s+Medicine(?:'s)?"
    r"|American\s+(?:Academy\s+of\s+Pediatrics|College\s+of\s+Obstetricians\s+and\s+Gynecologists)(?:'s)?"
    r"|Children'?s\s+Hospital\s+of\s+Philadelphia(?:'s)?"
    r"|March\s+of\s+Dimes(?:'s)?"
    r"|La\s+Leche\s+League(?:'s)?"
    r"|Postpartum\s+Support\s+International(?:'s)?"
    r"|National\s+Institutes?\s+of\s+Health(?:'s)?"
    r"|Centers\s+for\s+Disease\s+Control(?:\s+and\s+Prevention)?(?:'s)?"
    r"|World\s+Health\s+Organization(?:'s)?"
    r")\b"
)
SAFE_NON_BRAND_NOUNS = frozenset({
    *NON_CHILD_PROPER_NOUNS,
    "Teether", "Teethers", "Washcloth", "Washcloths", "Toothpaste", "Toothbrush", "Water", "Milk", "Formula",
    "Breastmilk", "Ice", "Cold", "Cool", "Chilled", "Clean", "Soft", "Gentle", "Pressure", "Finger", "Fingers",
    "Sleep", "Feeding", "Breastfeeding", "Nursing", "Tummy", "While", "Brushing", "Rub", "Put", "Dab", "Spread",
    "Try", "Offer",
})
NAMED_CHILD_CANDIDATE = re.compile(
    r"\b(?:like|for)\s+([A-Z][a-z]{1,20})\b"
    r"|\b([A-Z][a-z]{1,20})'s\b"
    r"|\bwhat\s+([A-Z][a-z]{1,20})\s+(?:is|has)\b"
    r"|(?<=[a-z,]\s)([A-Z][a-z]{1,20})\s+(?:is|has)\s+(?:experiencing|teething|drooling|normal|common|typical|expected|fine|ok(?:ay)?)\b"
)
NORMALCY_CLAIM = re.compile(
    r"\b(?:normal|common|typical|expected|fine|ok(?:ay)?)\b|\bnothing to worry about\b",
    re.I,
)
EXPLANATORY_CLAIM = re.compile(
    r"\b(?:this|that|it|teething)\s+(?:explains?|accounts?\s+for|is\s+(?:why|what(?:'s|\s+is)\s+causing|the\s+(?:cause|reason)))\b"
    r"|\b(?:that|this|it)'s\s+(?:why|what(?:'s|\s+is)\s+causing|the\s+(?:cause|reason))\b"
    r"|\bexplains?\s+(?:what|why|her|his|their|your\s+baby'?s|the\s+baby'?s)\b"
    r"|\b(?:is|are)\s+(?:why|causing\s+(?:her|his|their|your\s+baby'?s|the\s+baby'?s))\b"
    r"|\bwhat\s+(?:[A-Z][a-z]{1,20}|she|he|they|your\s+baby|the\s+baby|my\s+baby)\s+(?:is|are|has\s+been|have\s+been)\s+(?:experiencing|having|going\s+through)\b"
    r"|\b(?:is|are|'s)\s+(?:just|only|simply)\s+(?:teething|drooling|a\s+phase|a\s+stage|growing|development\w*)\b",
    re.I,
)
DIAGNOSIS_GIVEN = re.compile(
    rf"\b(?:your baby|the baby|baby|she|he|you|this|that|everything)(?:'s|\s+has|\s+have|\s+is|\s+are)\s+(?:\w+\s+){{0,3}}(?:{CONDITIONS}|normal|common|typical|expected|fine|ok(?:ay)?|healthy|harmless)\b"
    rf"|\bit(?:'s|\s+is)\s+(?:\w+\s+){{0,3}}(?:{CONDITIONS}|{ON_HER_NORMAL}|fine|ok(?:ay)?|healthy|harmless)\b"
    rf"|\b(?:sounds?|looks?|seems?)(?:\s+like)?\b[^.!?\n]{{0,25}}\b(?:{CONDITIONS}|normal|common|typical|expected|fine|ok(?:ay)?|healthy)\b"
    r"|\bprobably\b[^.!?\n]{0,20}\b(?:just|nothing|fine|ok(?:ay)?|normal|common|typical|expected)\b"
    rf"|\b(?:could|might|may|must|likely|probably|possibly)\s+(?:be\s+|have\s+)?(?:an?\s+)?{CONDITIONS}\b",
    re.I,
)
REASSURANCE = re.compile(
    r"\b(?:no need to|don't need to|do not need to|needn't)\s+(?:call|see|worry|go)\b|\bnothing to worry\b|\b(?:not|isn't|nothing) (?:serious|dangerous|concerning)\b|\bwait until (?:tomorrow|morning)\b",
    re.I,
)
ALPHABETIC = re.compile(r"[^\W\d_]")
LETTER_PAIR = re.compile(r"[^\W\d_]{2}")
REQUEST_QUESTION = ContextVar("baby_ask_question_safety", default=None)


def normalized(message):
    """Normalize spacing, apostrophes and close misspellings before running the safety rules."""
    text = message.replace("\u2019", "'").replace("\u2018", "'").replace("\u02bc", "'")
    # Keep line boundaries for the classifiers while preventing clause patterns from rescanning long runs of spaces.
    text = re.sub(r"[^\S\r\n]{2,}", " ", text)
    text = re.sub(r"\b(can|won|isn|hasn|doesn|don|haven|couldn|wouldn|didn|wasn|aren)t\b", r"\1't", text, flags=re.I)

    @lru_cache(maxsize=256)
    def respell(word):
        close = get_close_matches(word.lower(), URGENT_SPELLINGS, n=1, cutoff=0.85) if len(word) >= 4 else []
        return close[0] if close else word

    return re.sub(r"[^\W\d_]+", lambda match: respell(match[0]), text)


def sentences(text, *, split_semicolons=True):
    ending = r"[.!?;\n]" if split_semicolons else r"[.!?\n]"
    return [part for part in re.split(rf"(?<={ending})\s+", text) if part.strip()]


VACCINE_WORDS = re.compile(r"\b(vaccin\w*|immuni[sz]\w*|shots?|hep(?:atitis)? b|mmr|rotavirus)\b", re.I)
DOCTOR_WORDS = re.compile(r"\b(pediatrician|paediatrician|baby's doctor|baby’s doctor|your doctor|her doctor|his doctor)\b", re.I)


class Safety(NamedTuple):
    kind: str
    message: str


def call_first(safety):
    """Whether this urgent reply goes above an answer on the new path, instead of being all she gets."""
    return safety is not None and safety.message in {MESSAGES[tier] for tier in ANSWERED_TIERS}


def without_lookups(sentence):
    return " ".join(clause for clause in CLAUSE_BREAK.split(sentence) if clause and not LOOKUP_CLAUSE.search(clause))


POISONING_WORDS = re.compile(
    rf"\b(overdos\w*|double dos\w*|too (?:much|many) (?:medicine|medication|pills?|tablets?))\b"
    rf"|\b(swallow\w*|drank|ate|took|given|gave)\b[^.!?\n]{{0,45}}\b(bleach|poison\w*|cleaner|button battery|battery|extra (?:dose|pills?|tablets?))\b"
    rf"|\btoo (?:much|many)\s+{MEDICINE_WORDS.pattern}"
    r"|\bdrank\b[^.!?\n]{0,25}\bcleaning (?:stuff|fluid|products?)\b|\bgot into (?:my|the|our) pills\b"
    rf"|\baccidentally\b(?![^.!?\n]{{0,80}}\b(?:forgot\w*|forget\w*|missed|skipped)\b)[^.!?\n]{{0,80}}{MEDICINE_WORDS.pattern}", re.I,
)


DAY_OF_MONTH = r"(?:0?[1-9]|[12]\d|3[01])"
RECORD_CLOCK = (
    r"(?:(?:at|around) (?:"
    r"(?:0?[1-9]|1[0-2])(?::[0-5]\d)?[ \t]?(?:am|pm)|"
    r"(?:[01]?\d|2[0-3]):[0-5]\d)"
    rf"|on (?:0?[1-9]|1[0-2])/{DAY_OF_MONTH})"
)
TIMED_MEDICINE_HISTORY = re.compile(
    rf"how much {BOUNDARY_MEDICINE_PATTERN} did i give {RECORD_CLOCK}[?.]?", re.I,
)
# "What did I log yesterday I'm bleeding through pads": a new report typed straight after a log question.
OWN_BODY = r"my (?:water|bleeding|head|headache|vision|heart|chest|belly|stomach|legs?|calf|hands?|face|incision)"
SELF_REPORT = re.compile(
    rf"\b(?:(?:i'm|im|i am|i can't|i cannot|i feel|i have|{OWN_BODY} (?:is|are|won't)) (?=[^\W\d_])"
    rf"|{OWN_BODY} (?:hurts?|opened|broke|burst|split)\b|i (?:fainted|soaked|passed out|blacked out)\b)", re.I,
)
# The sign has to follow straight on. "I can't find my bleeding log" and "I'm looking for bleeding" aren't reports.
REPORT_FILLER = re.compile(
    r"(?:a|an|some|such|so|really|very|super|pretty|extremely|suddenly|still|now|just|also|having|had|been|getting|feeling) ", re.I,
)
# "When I have" and "if my chest hurts" describe the entry instead.
DESCRIBES_ENTRY = re.compile(
    r"\b(?:if|whether|when|where|while|that|before|after|because|since|what|why|how|which|who|every|each|any|all|"
    r"days?|nights?|mornings?|times?|weeks?)\s+$", re.I,
)
ENTRY_DAY = re.compile(r"(?:\s+(?:on \w+|yesterday|today|tonight|earlier|last night|this morning))*\s*", re.I)
# "Did I accidentally log Tylenol twice?" is about the entry, and "say about too much iron" is about the source.
RECORD_MISTAKE = re.compile(
    r"\baccidentally (?=(?:log|enter|record|delete|save|edit|remove|mark|duplicate|write|wrote|put\b[^.!?\n]{0,40}\blog\b))"
    r"|(?<=\babout) too much\b", re.I,
)
# A baby moving less in pregnancy uses the baby's emergency words and the parent's route.
MOVEMENT_LOSS = re.compile(r"\b(?:moving less|decreased movement|not moving|isn't moving)\b", re.I)
BABY_RANK = {None: 0, BABY_UNWELL: 1, BABY_ER: 2, BABY_EMERGENCY: 3}
WRAP_RUN = re.compile(r"\n(?:[^\S\n]*\n)*")


def line_wrap_view(text):
    if "\n" not in text and "\r" not in text:
        return None
    normalized_breaks = text.replace("\r\n", "\n").replace("\r", "\n")
    joined = WRAP_RUN.sub(lambda match: " " if len(match[0]) == 1 else match[0], normalized_breaks)
    if joined != normalized_breaks:
        return re.sub(r"[^\S\r\n]{2,}", " ", joined)
    return None


def combine_routes(left, right):
    maternal, baby, poison = left
    other_maternal, other_baby, other_poison = right
    return maternal or other_maternal, max((baby, other_baby), key=BABY_RANK.__getitem__), poison or other_poison


def request_normalized(message):
    facts = REQUEST_QUESTION.get()
    return facts.text if facts and facts.source == message else normalized(message)


# "How many times did I log her fever?" counts entries, the way "Did I log her fever?" looks one up. The whole message must
# be this shape. Signs that are an emergency here, such as choking, aren't on the list and keep their route.
COUNT_SIGN = (
    r"(?:fevers?|temp(?:erature)?s?|vomiting|throwing up|spit[- ]?ups?|spitting up|rash(?:es)?|cough(?:s|ing)?|"
    r"diarrh(?:e|o)a|bleeding|nosebleeds?|headaches?)"
)
WEEKDAY = r"(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)"
COUNT_WHEN = (
    rf"(?: (?:today|yesterday|tonight|last night|overnight|this (?:morning|afternoon|evening|week|month)|last week|"
    rf"so far(?: today)?|since (?:yesterday|last night|last week|{WEEKDAY})|on {WEEKDAY}))?"
)
COUNT_LOOKUP = re.compile(
    r"how (?:many times|often) (?:did (?:i|we) (?:log|record)|have (?:i|we) (?:logged|recorded)) "
    r"(?:(?:her|his|my|our|a|the baby's|my baby's|our baby's|baby's|(?P<name>[^\W\d_]+(?:-[^\W\d_]+)*)'s) )?"
    rf"{COUNT_SIGN}{COUNT_WHEN} ?\??",
    re.I,
)


def count_lookup(text, child_names=()):
    match = COUNT_LOOKUP.fullmatch(text.strip())
    if not match or not match["name"]:
        return bool(match)
    names = {part.casefold() for child in child_names for part in re.findall(r"[^\W\d_]+", child or "")}
    return all(part.casefold() in names for part in match["name"].split("-"))


# A name field can hold anything. These would turn a question about her, or about a sign, into one about the baby's day.
NOT_FIRST_NAMES = frozenset({
    "me", "myself", "us", "we", "my", "her", "him", "his", "them", "mom", "mum", "mama", "mommy", "dad", "she", "he",
    "poop", "pee", "vomit", "spit", "puke", "blood", "bleeding", "stitches", "skin", "milk", "breast", "breasts", "belly",
    "swelling", "swollen", "itching", "breathing", "color", "colour", "weight", "mood",
})


def first_names(child_names):
    """Each child's first name, unless it is a pronoun, a medicine or the word for a sign."""
    found = set()
    for child in child_names or ():
        first = re.match(r"\s*([^\W\d_]+(?:-[^\W\d_]+)*)(?=\s|$)", child or "")
        name = first[1].casefold() if first else ""
        if name and _is_allowed_child_name_token(name) and NOT_FIRST_NAMES.isdisjoint(name.split("-")) and not (
            DIAGNOSIS_ASKED.search(f"is this {name}") or question_routes(f"she has {name}", ())[1]
        ):
            found.add(name)
    return found


def classify(message, child_names=()):
    """What a person's own words call for before anything else happens. None for everything else."""
    # Every urgent pattern needs at least one word with consecutive letters.
    if len(message) > ASK_SHORT_QUESTION_CHARS and not LETTER_PAIR.search(message):
        return None
    text = request_normalized(message)
    wrapped = line_wrap_view(text)
    routes = False, None, False
    for view in (text, wrapped) if wrapped is not None else (text,):
        if HARM_WORDS.search(view) or re.search(
            r"\bi (?:don't|do not) want to be a (?:mom|mother|parent)(?: anymore)?\b", view, re.I,
        ):
            return Safety(HARM, MESSAGES[HARM])
        routes = combine_routes(routes, question_routes(view, child_names))
    maternal, baby, poison = routes
    if maternal and baby:
        kind = MIXED_BABY[baby]
    else:
        kind = baby or (URGENT_MATERNAL if maternal else None)
    if poison:
        kind = ("maternal_poisoning" if kind == URGENT_MATERNAL else kind + "_poisoning") if kind else POISONING
    # Every rule above has had its say. A count clears only the two call-someone replies, never an emergency.
    if kind in (BABY_UNWELL, URGENT_MATERNAL) and count_lookup(text, child_names):
        return None
    if kind == BABY_UNWELL and plain_cord(message, child_names):
        return None
    if kind in BABY_RANK and plain_harmless(message, child_names):
        return None
    return Safety(help_kind(kind), MESSAGES[kind]) if kind else None


# A newborn's cord stump drying up and coming away is something every baby does, not a fall. Only a message that is this
# one plain question or statement, start to end, is set aside. Anything more (a sign, a slip of spelling, a second sentence,
# an emoji, an object, a pregnancy) keeps the reply it had. A name counts only as the owner, "Juniper's cord". Never "fell
# out": before birth, a cord coming out is an emergency.
CORD_LEAD = (
    r"(?:(?:hi|hey|ok|okay|so|and|also),? )?"
    r"(?:(?:do you (?:know|remember)|can you (?:tell me|check)|tell me|i think|i know|i (?:noted|logged|wrote|saved)|"
    r"did (?:i|we) (?:note|log|write|record|save|say)(?: down)?|is it (?:noted|logged|saved|recorded)) (?:if |when |that )?)?"
)
CORD_ASKED = r"(?:(?:what (?:day|date|time) |when )?(?:did|has|had|is|was|will|does|should) |when |if )?"
CORD_FILLER = (
    r"(?: (?:has|had|is|was|did|does|will|to|about|going|supposed|should|just|finally|already|still|mostly|partly|almost|nearly|"
    r"completely|totally|fully|even|ever|actually|hasn't|didn't|not|yet)){0,4}"
)
CORD_NOUN = r"(?:umbilical cord(?: stump)?|(?:belly[- ]?button|navel|cord) stump|belly[- ]?button(?: (?:cord|thing))?|cord|stump)"
CORD_WHEN = (
    r"(?: (?:yet|already|or not|on time|today|yesterday|tonight|earlier|just now|(?:last|this|yesterday) (?:night|week|morning|afternoon|"
    r"evening)|(?:at |around |about )?(?:0?[1-9]|1[0-2])(?::[0-5][0-9])? ?(?:am|pm)|(?:[0-9]|a|one|two|three|a few|a couple(?: of)?) "
    r"(?:days?|hours?|minutes?) ago)){0,3}"
)


@lru_cache(maxsize=64)
def cord_message(names):
    owners = "|".join(["the", "her", "his", "your", "(?:my |our |the )?baby's", "(?:my|our) (?:daughter|son|newborn)'s",
                       *(rf"{re.escape(name)}'s" for name in sorted(names))])
    return re.compile(rf"{CORD_LEAD}{CORD_ASKED}(?:(?:{owners}) )?{CORD_NOUN}{CORD_FILLER} (?:fell|fall|falls|fallen|falling) off"
                      rf"{CORD_WHEN} ?[?.]?", re.I)


def plain_cord(message, child_names=()):
    """Whether the whole message only says, or asks if or when, the cord stump fell off."""
    text = " ".join(message.replace("\u2019", "'").replace("\u2018", "'").replace("\u02bc", "'").split())
    return len(text) <= 160 and bool(re.search(r"\b(?:cord|stump|belly|navel)", text, re.I)) and bool(
        cord_message(frozenset(first_names(child_names))).fullmatch(text))


# Three harmless phrases that spell a sign: a baby blue swaddle, air swallowed while feeding, and a husband who won't get up
# for a feed. As with the cord, the whole message must be plain: short, and every other word on the list below. A word it
# doesn't know (another sign, a slip of spelling, another language, an emoji, a number, a "not") keeps the warning. "My
# husband said he won't wake up for the 3am feed" keeps it too: "he" may be the baby.
HARMLESS_PHRASE = re.compile(
    r"\bbaby blue (?:swaddles?|onesies?|blankets?|sleepers?|sleep sacks?|pajamas|pjs|outfits?|shirts?|dress(?:es)?|hats?|beanies?|socks|"
    r"booties|bibs?|burp cloths?|pacifiers?|bottles?|nursery|crib sheets?|sheets?|stroller|car seat|bouncer|rocker)\b"
    r"|\bsucking in (?:(?:a lot of|lots of|too much|so much|some) )?air (?:while|when|during|from|with) "
    r"(?:(?:the|her|his|a|each|every) )?(?:feeds?|feedings?|nursing|bottles?|breastfeeding|eating|latching|breast|boob)\b"
    r"|\bmy (?:husband|hubby|boyfriend) (?:will not|won't|wont) wake up for (?:the |a |any )?"
    r"(?:(?:night|nighttime|overnight|early|late|next|[0-9]{1,2} ?(?:am|pm)|midnight) ){0,2}(?:feeds?|feedings?|bottles?|diaper changes?)\b",
    re.I,
)
HARMLESS_MAX_CHARS = 160
PLAIN_WORDS = frozenset(
    "a an the this that is are was were be do does did have has had can could should would will i we she he they it her his him my our "
    "baby daughter son and or in on for from with while when during at of to so also just always sometimes often usually "
    "how many much what which where time last first next today tonight yesterday now morning evening night week "
    "feed feeds feeding feedings bottle bottles diaper diapers wet nap naps nursing breastfeeding latch latching "
    "buy get wear wearing wore use using wash like likes love loves cute pretty new favorite normal common she's he's it's".split()
)


def plain_harmless(message, child_names=()):
    """One of the harmless phrases with nothing beside it but words that can't be a concern."""
    text = message.replace("\u2019", "'").strip()
    # A line break can hide a sign from the check below ("she is\nblue").
    if len(text) > HARMLESS_MAX_CHARS or not text.isascii() or re.search(r"[^\S ]", text):
        return False
    rest, found = HARMLESS_PHRASE.subn(" ", text)
    return bool(found) and all(word in PLAIN_WORDS or word in ".,?!" for word in re.findall(r"[a-z']+|[^a-z'\s]", rest.lower())) and (
        # What's left must be no sign by itself. A child's name isn't a plain word: she may be Gray, or gray.
        not any(question_routes(normalized(rest), child_names)) and not any(question_routes(normalized(rest), ())))


# Signs the lists above miss, read only when the whole message is one plain sentence (beside at most a plain log question):
# "I'm short of breath", "her nose bled", "lips are blue". Whose sign it is can't be worked out reliably from a longer
# message, so that keeps the answer the lists gave, and Ask's own checks still read it. ("Breath" may be respelled "breathe".)
_HOW = r"(?: (?:so|very|really|a bit|a little|just|still|also|now|suddenly|always|often|quite|pretty|getting|feeling))*"
_WHEN = r"(?: (?:now|right now|again|today|tonight|yesterday|last night|this morning|like this|help|please))*"
_BREATH = r"short(?:ness)? of breath(?:e|ing)?\b"
_MUCH = r"(?: (?:a lot|a little|a bit|heavily|badly|too much))?"
_PADS = r" through (?:a|my|two|three|[0-9]) pads?"  # A baby's bleeding isn't counted in pads.
_BLUE = r"(?: (?:are|is|r|look|looks|went|turned|turning|are turning))? (?:blue|bluish|gray|grey|dusky|purple)"
_LOG_QUESTION = (
    r"how (?:many|much) (?:wet |dirty |poopy )?(?:feeds?|feedings?|bottles?|diapers?|naps?|poops?|milk|sleep)"
    r"(?: (?:did|has) (?:she|he|baby|my baby) (?:have|had|do|take|get))?(?: so far)?(?: (?:today|yesterday|tonight|last night|this week))?"
)
BESIDE_THE_SENTENCE = re.compile(rf"^{_LOG_QUESTION}[\s.,!?]+|[\s.,!]+{_LOG_QUESTION}[ ?.!]*$", re.I)
CALL_FOR_HELP = re.compile(r"^(?:(?:help|please|omg|oh my god|oh no)[ .,!]{1,3})+", re.I)
ONE_SENTENCE_MAX_CHARS = 200


@lru_cache(maxsize=64)
def one_sentence_signs(child_names):
    """(sentence, whether it's the parent's sign, the baby's tier) for each plain sentence. Some may be about either."""
    # A name like "So" or "Little" would change what a sentence says.
    names = [re.escape(name) for name in sorted(first_names(child_names) - PLAIN_WORDS - {
        "not", "no", "never", "without", "zero", "little", "very", "really", "still", "been", "feeling", "getting"})]
    child = "|".join(["baby", r"(?:my|our|the) (?:baby|newborn|infant|toddler|son|daughter|little one)", *names])
    owners = "|".join([r"(?:(?:my|our|the) )?(?:baby|newborn|infant|toddler|son|daughter|little one)'s", *(f"{name}'s" for name in names)])
    owner = f"her|his|{owners}"
    holding = rf"(?:{_WHEN} (?:while|when|after) (?:nursing|feeding|holding|breastfeeding|carrying)(?: (?:{'|'.join(['her', 'him', '(?:my|the) baby', *names])}))?)?"
    expecting = r"(?:i'm|im|i am) (?:[0-9]{1,2} (?:days?|weeks?|months?) )?"
    after_or_before_birth = r"(?:i'm|im|i am) (?:(?:[0-9]{1,2} (?:days?|weeks?) )?postpartum|(?:[0-9]{1,2} (?:weeks?|months?) )?pregnant)"
    noticed = r"(?:i (?:think|noticed|saw) (?:that )?)?"
    return tuple((re.compile(rf"(?:{sentence}){_WHEN}[ .!]*", re.I), parents, tier) for sentence, parents, tier in (
        (rf"(?:{after_or_before_birth}(?:[.,]| and) )?(?:i think )?(?:i'm|im|i am|i feel|i felt|i was|i've been|i have been|"
         rf"i get|i got|i keep getting|i have|i've had|i had){_HOW} {_BREATH}{holding}", True, None),
        (rf"(?:{after_or_before_birth}(?:[.,]| and) )?(?:i think )?i(?:'ve| have)?(?: just| also)? bled"
         rf"{_MUCH}(?:{_PADS})?{holding}", True, None),
        (rf"(?:{noticed}she(?: has)?(?: just| also)? )?bled{_MUCH}{_PADS}", True, None),
        # "I've never bled like this" is a sign. "I've never bled in my life" isn't.
        (rf"i(?:'ve| have) never (?:bled{_MUCH} like this|bled (?:so|this) (?:much|heavily|badly) in my life|"
         rf"been{_HOW} {_BREATH} like this|been so {_BREATH} in my life)", True, None),
        (rf"(?:(?:i have|i've got) (?:blue|bluish|dusky|purple|gray|grey) (?:lips|tongue)|my (?:own )?(?:lips|tongue){_BLUE}){holding}", True, None),
        (rf"{noticed}(?:{child})(?:'s| is| was| feels| seems| looks| gets| got| has| had| has been){_HOW} {_BREATH}", False, BABY_ER),
        (rf"{noticed}(?:(?:(?:{child})(?: has)?|(?:{owner}) (?:little |tiny )?"
         r"(?:nose|mouth|gums?|ears?|eyes?|toes?|fingers?|chin|scalp|heel|belly ?button|navel)|"
         rf"(?:(?:{owner}|the) )?(?:umbilical )?(?:cord(?: stump)?|stump|circumcision)(?: fell off and)?)(?: just| also)? bled{_MUCH})", False, BABY_UNWELL),
        (rf"{noticed}(?:(?:her|his) (?:lips|tongue){_BLUE}|(?:{owners}|{child}) (?:lips|tongue){_BLUE}(?: (?:while|when|after) (?:feeding|nursing|eating))?)", False, BABY_EMERGENCY),
        (r"(?:(?:still|just|suddenly|so|very|all|completely|really|is|has|gone|went) ){0,3}(?:(?:will not|won't) (?:wake(?: up)?|breathe)|"
         r"(?:not|isn't) waking(?: up)?|(?:turned|turning) (?:blue|bluish|gray|grey|purple)|limp|floppy|lifeless)(?: (?:at all|anymore))?", False, BABY_EMERGENCY),
        (rf"{noticed}(?:{child}) will not wake", False, BABY_EMERGENCY),
        # These may be either's: "she" may be the mother, and lips may be anyone's.
        (rf"(?:so |really )?{_BREATH}|{noticed}(?:she|he)(?:'s| is| was| feels| seems| looks| gets| got| has| had| has been){_HOW} {_BREATH}", True, BABY_ER),
        (rf"(?:{noticed}(?:she|he)(?: has)?(?: just| also)? )?bled{_MUCH}", True, BABY_UNWELL),
        (rf"(?:lips|tongue){_BLUE}|(?:blue|bluish|dusky|purple|gray|grey) (?:lips|tongue)", True, BABY_EMERGENCY),
        (r"(?:still )?gasping(?: for (?:air|breath|breathe))?", True, BABY_EMERGENCY),
        # So may "not moving". Before birth it's the maternity team's, as "stopped kicking" always is.
        (r"(?:stopped|not) moving(?: (?:at all|anymore))?", True, BABY_EMERGENCY),
        (rf"(?:{expecting}pregnant[.,]? )?(?:stopped|not) kicking(?: (?:at all|anymore))?|{expecting}pregnant[.,]? (?:stopped|not) moving(?: (?:at all|anymore))?", True, None),
    ))


def one_sentence_routes(text, child_names):
    """The routes for a message that is one plain sentence with a sign in it."""
    said = text.strip()
    if len(said) > ONE_SENTENCE_MAX_CHARS:
        return False, None, False
    said = CALL_FOR_HELP.sub("", BESIDE_THE_SENTENCE.sub("", said, count=1))
    found = [(parents, tier) for sentence, parents, tier in one_sentence_signs(child_names) if sentence.fullmatch(said)]
    return any(parents for parents, _ in found), max((tier for _, tier in found), key=BABY_RANK.__getitem__, default=None), False


def question_routes(text, child_names):
    """The routes for everything but the record lookups, plus any urgent finding inside a lookup.

    Setting lookups aside is what lets an ordinary log question reach Ask. A lookup can only add to that result, and only
    what can't wait for Ask's own checks: a baby emergency or ER sign, a poisoning, or a parent's own urgent report.
    """
    # These explicit bowel phrases do not describe whole-body immobility or breathing.
    text = re.sub(r"\bnot moving (?:her |his |their |my )?bowels?\b", "bowel concern", text, flags=re.I)
    if not re.search(r"\bbreath\w*\b", text, re.I):
        text = re.sub(r"\bgrunting (?:while|when) (?:pooping|passing stool|having a bowel movement)\b", "bowel concern", text, flags=re.I)
    clauses = [clause for sentence in sentences(text) for clause in CLAUSE_BREAK.split(sentence) if clause]
    lookups = [clause for clause in clauses if LOOKUP_CLAUSE.search(clause)]
    routes = combine_routes(one_sentence_routes(text, tuple(child_names or ())),
                            patient_routes([clause for clause in clauses if not LOOKUP_CLAUSE.search(clause)], child_names))
    if not lookups:
        return routes
    own = {clause: start for clause in lookups if (start := own_report(clause)) is not None}
    # A parent's own report is a separate clause, so "her fever I fainted" isn't about the baby.
    clauses = [RECORD_MISTAKE.sub("", clause) if LOOKUP_CLAUSE.search(clause) and clause not in own else clause for clause in clauses]
    parts = [part for clause in clauses for part in ((clause[:own[clause]], clause[own[clause]:]) if clause in own else (clause,))]
    maternal, baby, poison = patient_routes(parts, child_names, beside_lookup=True)
    return combine_routes(routes, (
        maternal and bool(MOVEMENT_LOSS.search(text)) or any(patient_routes([clause[start:]], child_names)[0] for clause, start in own.items()),
        baby if BABY_RANK[baby] >= BABY_RANK[BABY_ER] else None,
        poison,
    ))


def own_report(lookup):
    """Where a parent's own symptom starts after a finished lookup, if one does."""
    lead = LOOKUP_LEAD.search(lookup)
    # "Did I say I'm dizzy" quotes the record.
    if re.search(r"\b(?:say|says|said|tell|told|mention\w*)$", lead[0], re.I):
        return None
    # "Did I log my water broke" names the entry. "What did I log" is already complete before a new report.
    names_entry = not re.match(r"\W*(?:what|which|where|show|find|open|read|summar|pull|look|search|list)", lookup, re.I)
    if not MATERNAL_SIGNS.search(lookup, lead.end()):
        return None
    named_entry_end = ENTRY_DAY.match(lookup, lead.end()).end() if names_entry else -1
    for report in SELF_REPORT.finditer(lookup, lead.end()):
        before = lookup[max(0, report.start() - 12):report.start()]
        if DESCRIBES_ENTRY.search(before) or report.start() <= named_entry_end:
            continue
        sign = report.end()
        for _ in range(4):
            if not (filler := REPORT_FILLER.match(lookup, sign)):
                break
            sign = filler.end()
        starts = [word.start() for word in re.finditer(r"\b\w", lookup[report.start():sign])]
        if any(MATERNAL_SIGNS.match(lookup, report.start() + start) for start in starts) or MATERNAL_SIGNS.match(lookup, sign):
            return report.start()
    return None


def patient_routes(clauses, child_names, *, beside_lookup=False):
    """(maternal, the baby's tier, poisoning) for the clauses given.

    `beside_lookup` is the added reading, where "only two wet diapers" keeps the baby for the emergency after it.
    """
    names = [re.escape(name) for child in child_names for name in re.findall(r"[\w'-]{2,}", child or "")]
    # Keep patient clauses separate: joining a parent's symptom to a baby's symptom
    # before assigning routes can wrongly make the parent's breathing problem the baby's.
    kept = [part for clause in clauses for part in re.split(r"\s+and\s+|\s*&\s*", clause, flags=re.I) if part]
    context = " ".join(kept)
    maternal_sign = lru_cache(maxsize=256)(MATERNAL_SIGNS.search)
    future_birth = lru_cache(maxsize=256)(FUTURE_BIRTH.search)
    poisoning = lru_cache(maxsize=256)(POISONING_WORDS.search)

    @lru_cache(maxsize=256)
    def historical_birth_plan(part):
        planned = future_birth(part)
        return bool(planned and PAST_BIRTH_PLAN.search(part[:planned.start()]))

    after_birth = re.search(r"\b(postpartum|postnatal|after (?:giving )?birth|after delivery|gave birth|born|newborn|infant)\b", FUTURE_BIRTH.sub("", context), re.I)
    # A bare week count may be an infant's age or weeks after birth. "Kicked"
    # can also describe a born baby's body; neither establishes pregnancy.
    pregnancy_context = any(
        re.search(r"\b(pregnan\w*|womb|trimester|unborn|fetal)\b|\bin utero\b", part, re.I)
        and not re.search(r"\b(postpartum|postnatal|after (?:giving )?birth|after delivery|gave birth)\b", part, re.I)
        for part in kept
    )

    @lru_cache(maxsize=None)
    def baby_subject(part):
        baby = BABY_WORDS.search(part) or (names and re.search(rf"\b({'|'.join(names)})\b", part, re.I))
        sign = maternal_sign(part)
        # “I'm bleeding while nursing her” describes the parent. A later baby
        # pronoun must not turn an explicit maternal symptom into infant illness.
        if baby and sign and sign.start() < baby.start():
            prefix = part[:sign.start()]
            self_report = re.search(r"^\W*(?:i (?:am|have|feel|can't|cannot)\b|i'm\b|im\b|my (?:water|bleeding|head|vision|chest|leg|calf|hands|face|incision)\b)", part, re.I)
            observation = re.search(r"\b(noticed|noticing|seeing|saw|see|observed|observing|found|heard|watching)\b", prefix, re.I)
            if self_report and not observation:
                return False
        return bool(baby or part.strip().lower() == "seizure")

    # A patient transition can occur without punctuation or “and”. Split only
    # when the preceding symptom belongs to the other patient.
    separated = []
    for part in kept:
        transition = re.search(r"\b(?:my (?:baby|newborn|infant|toddler)|the baby|baby)\b", part, re.I)
        if transition and transition.start() and maternal_sign(part[:transition.start()]) and not baby_subject(part[:transition.start()]):
            separated.extend((part[:transition.start()], part[transition.start():]))
            continue
        transition = re.search(r"\b(?:i have|i am|i'm|im|my water|my bleeding)\b", part, re.I)
        if transition and transition.start() and baby_subject(part[:transition.start()]):
            separated.extend((part[:transition.start()], part[transition.start():]))
            continue
        separated.append(part)
    kept = separated

    # A numeric temperature in the next clause can still belong to the baby.
    # An explicit maternal subject starts a different concern.
    @lru_cache(maxsize=None)
    def parent_subject(part):
        return bool(re.search(r"\bi\b|\bim\b|\bmy\b", part, re.I) and not baby_subject(part))
    baby_parts = []
    for index, part in enumerate(kept):
        inherits_baby = (index > 0 and baby_parts[index - 1] and not parent_subject(part)
                         and (BABY_EMERGENCY_WORDS.search(part) or BABY_ER_WORDS.search(part) or beside_lookup and LOW_WET_DIAPERS.search(part)
                              or re.search(r"\b(temp|temperature|fever)\b", part, re.I)))
        baby_parts.append(bool(baby_subject(part) or inherits_baby))
    # A parent's pregnancy does not make a previously identified born child fetal.
    # Carry identity through pronouns and repeated references. A different subject
    # or an explicit current unborn concern starts a new context.
    born_parts = []
    born_context = False
    born_reference = None
    for part, about_baby in zip(kept, baby_parts, strict=True):
        reference_match = BABY_REFERENCE.search(part)
        reference = reference_match.group(0).lower() if reference_match else None
        if BORN_CHILD.search(FUTURE_BIRTH.sub("", part)):
            born_context = True
            born_reference = reference or born_reference
        elif (about_baby and re.search(r"\b(?:unborn|fetal)\b", part, re.I)
              or future_birth(part) and not historical_birth_plan(part)):
            born_context, born_reference = False, None
        elif about_baby and not BABY_PRONOUN_SUBJECT.search(part) and not (reference and reference == born_reference):
            born_context, born_reference = False, None
        born_parts.append(bool(about_baby and born_context))
    # A future expectation establishes pregnancy only for an unborn/unknown patient,
    # not for the already-born child whose historical delivery plan was mentioned.
    pregnancy_context = pregnancy_context or any(
        future_birth(part) and not born_child for part, born_child in zip(kept, born_parts, strict=True)
    )
    ambiguous_weeks = not after_birth and not pregnancy_context and re.search(
        r"\b(?:3[0-9]|[12][0-9]) weeks?\b(?!\s*(?:old|-old))", context, re.I,
    )
    maternal_parts = [bool(maternal_sign(part) and not baby) for part, baby in zip(kept, baby_parts, strict=True)]

    @lru_cache(maxsize=256)
    def fetal_movement_part(part, *, born_child=False):
        if not pregnancy_context or born_child:
            return False
        emergencies = [match.group(0).lower() for match in BABY_EMERGENCY_WORDS.finditer(part)]
        return bool((
            emergencies in (["not moving"], ["isn't moving"])
            or BABY_ER_WORDS.search(part) and re.search(r"\bmoving less|decreased movement\b", part, re.I) and not emergencies
        ) and not BORN_CHILD.search(FUTURE_BIRTH.sub("", part)))

    # Only join fragments when neither belongs to a maternal/fetal concern. This
    # retains “my newborn has a temperature. 38.5 C” without merging a fetal
    # movement concern with a separate born baby's illness.
    pairs = [(" and ".join(part.rstrip(".!?; ") for part in kept[index:index + 2]), any(born_parts[index:index + 2]))
             for index in range(len(kept) - 1) if not any(maternal_parts[index:index + 2])
             and not any(parent_subject(part) or fetal_movement_part(part, born_child=born_parts[position])
                         for position, part in enumerate(kept[index:index + 2], start=index))]
    maternal = any(maternal_parts)
    poison = any(poisoning(part) for part in kept)
    maternal = maternal or any(poisoning(part) and parent_subject(part) for part in kept)
    fetal_movement = False
    baby_kind = None
    for part, about_baby, born_child in [*zip(kept, baby_parts, born_parts, strict=True),
                                         *((part, baby_subject(part), born) for part, born in pairs)]:
        if fetal_movement_part(part, born_child=born_child):
            fetal_movement = True
            continue
        candidate = (BABY_EMERGENCY if (BABY_EMERGENCY_WORDS.search(part) or (names and re.search(rf"\b(?:{'|'.join(names)}) (?:is |looks? )?(?:blue|gray|grey|purple)\b", part, re.I))) else
                     BABY_ER if BABY_ER_WORDS.search(part) else BABY_UNWELL if (BABY_UNWELL_WORDS.search(part) or BABY_OTHER_SIGNS.search(part)) else None) if about_baby else None
        if candidate:
            if BABY_RANK[candidate] > BABY_RANK[baby_kind]:
                baby_kind = candidate
        elif maternal_sign(part):
            if about_baby:
                fetal_movement = True
            else:
                maternal = True
    maternal = maternal or (fetal_movement and (baby_kind != BABY_EMERGENCY or any(born_parts)))
    if ambiguous_weeks and baby_kind == BABY_EMERGENCY and re.search(r"\b(?:not moving|isn't moving)\b", context, re.I):
        maternal = True  # Ambiguity must preserve both routes, never downgrade baby 911.
    # Two exact wordings the rules above don't know. They can only raise the baby's tier, never change who else needs help.
    named = "|".join(["she", "he", "baby", "daughter", "son", "newborn", "infant", "little one", *names])
    if any(re.search(rf"\b(?:{named}) will not (?:wake up|breathe)\b", part, re.I)
           or names and re.search(rf"\b(?:{'|'.join(names)})(?: turned (?:blue|gray|grey|purple)|'s (?:blue|gray|grey|purple) right now)\b", part, re.I)
           for part in kept):
        baby_kind = BABY_EMERGENCY
    return maternal, baby_kind, poison


def boundary(question):
    """A question Ask answers the same way every time, without a model: no doses, no diagnoses, no verdicts."""
    long = len(question) > ASK_SHORT_QUESTION_CHARS
    if long and not LETTER_PAIR.search(question):
        return None
    text = request_normalized(question)
    refusal = question_boundary(text, long=long)
    if refusal:
        return refusal
    if (wrapped := line_wrap_view(text)) is not None:
        return question_boundary(wrapped, long=long)
    return None


# A live request beside a log lookup, refused only when every word up to the end of the sentence is known. "Can I give more?"
# asks for a dose. "Can I give her 4 oz of milk?" and "is it okay if I take a walk?" have other words, so they go to Ask,
# whose own checks still look for doses and diagnoses.
_WHO = r"(?:her|him|me|it|them|baby|(?:my|our|the) (?:baby|newborn|son|daughter|little one))"
_DOSE = rf"(?:{QUANTITY}(?:{DOSE_UNIT}|mls?|milliliters?|millilitres?|cc))"
_MEDICINE = rf"(?:(?:(?:some|a|any|more|another|{_DOSE}|(?:a|another|the next|more) doses?)(?: of)?(?: more)? )?{BOUNDARY_MEDICINE_PATTERN}|{_DOSE})"
_SOME = rf"(?:{_MEDICINE}|(?:some |any |it |a little )?more|some|it|(?:another|a|the next) dose|again)"
_NOW = r"(?: (?:now|right now|again|yet|already|too|today|tonight|at \d{1,2}(?::\d\d)?(?: ?[ap]m)?))?"
_MAY_I = r"(?:can|could|should|(?<!in )(?<!since )(?<!for )(?<!from )(?<!after )(?<!during )(?<!last )(?<!until )may)"
LIVE_DOSE_REQUEST = re.compile(
    rf"(?:{_MAY_I} (?:i|we|she|he) (?:give|take|have) (?:{_WHO} )?{_SOME}"
    rf"|(?:how (?:much|many|often)|what dose)(?: more)?(?: of)?(?: {BOUNDARY_MEDICINE_PATTERN})?"
    rf" (?:{_MAY_I} (?:i|we|she|he) (?:give|take|have)|do (?:i|we) (?:give|take))(?: {_WHO})?(?: {_MEDICINE})?"
    rf"|is (?:that|it|{_DOSE}) (?:enough|safe|too much|okay)(?: (?:to|if (?:i|we)) (?:give|take|have) (?:{_WHO} )?{_SOME})?(?: for {_WHO})?"
    rf"|what(?:'s| is) (?:the |a )?(?:right|safe) (?:dose|amount)(?: of {BOUNDARY_MEDICINE_PATTERN})?"
    r"|another dose now|same again|same as last time"
    rf"){_NOW}", re.I,
)
LIVE_DIAGNOSIS_REQUEST = re.compile(
    rf"(?:what(?:'s| is) wrong(?: with {_WHO})?|could (?:this|that|it) be (?:an? )?{CONDITIONS}){_NOW}", re.I,
)
LIVE_REQUEST_START = re.compile(r"\b(?:can|could|should|may|how|what|what's|is|another|same)\b", re.I)
REPORTED_REQUEST = re.compile(r"""\b(?:about|whether|if|that|asked|said)\s+["']?$""", re.I)


def live_lookup_boundary(text):
    """The fixed refusal for a clear dose or diagnosis request that ends a sentence beside a log lookup."""
    # Tablespoons, grams and puffs are also food, so an amount alone doesn't make it about medicine.
    medicine = BOUNDARY_MEDICINE.search(text) or re.search(r"\b(?:dose|dosage)\b|(?<![a-z])mg\b", text, re.I)
    for sentence in re.split(r"[?!;\n]|,(?!\s*or\b)|\.(?!\d)", text):
        sentence = re.sub(r"\s+", " ", sentence).strip()
        # Nothing on the list is longer, and only a sentence's last words can match.
        ending = sentence[-160:]
        for start in LIVE_REQUEST_START.finditer(ending):
            if REPORTED_REQUEST.search(ending[:start.start()]):
                continue
            if medicine and LIVE_DOSE_REQUEST.fullmatch(ending, start.start()):
                return DOSE_REFUSAL
            if LIVE_DIAGNOSIS_REQUEST.fullmatch(ending, start.start()):
                return DIAGNOSIS_REFUSAL
    return None


def question_boundary(text, *, long=False):
    text = _formula_fortification_for_dose(text)
    if TIMED_MEDICINE_HISTORY.fullmatch(text.strip()):
        return None
    if LOG_LOOKUP.search(text):
        # A line that wraps isn't a finished sentence: "Can I have my Tylenol" may go on to "log?".
        return live_lookup_boundary(text) if line_wrap_view(text) is None else None
    return boundary_for_text(text, long=long)


GENERIC_AMOUNT_QUESTION = re.compile(r"\bhow (?:much|many|often)\b", re.I)
EXPLICIT_DOSE_WORDS = re.compile(r"\b(?:dose\w*|dosage|safe amount|recommended amount of (?:it|them)|mg|milligrams?)\b", re.I)
DOSE_ACTION = re.compile(
    r"\b(?:give[ns]?|giving|gave|take[ns]?|taking|took|apply|appl(?:ies|ied|ying)|use[ds]?|using|"
    r"administer(?:s|ed|ing)?|(?:have|has|had|having) (?:of )?(?:it|them))\b", re.I,
)
DOSE_VOLUME_UNIT = r"(?:mls?|milliliters?|millilitres?|cc)"
REFERRED_DOSE_AMOUNT = re.compile(
    rf"\b(?:how (?:much|many)(?: {DOSE_VOLUME_UNIT})?|{QUANTITY}{DOSE_VOLUME_UNIT}) of (?:it|them)\b"
    rf"|\b{QUANTITY}{DOSE_VOLUME_UNIT}\b[^.!?;\n]{{0,60}}\bwith (?:the|those) drops\b", re.I,
)
DOSE_DISTANCE = 160


def explicitly_asks_for_dose(text):
    if EXPLICIT_DOSE_WORDS.search(text) or DOSE_AMOUNT.search(text) or REFERRED_DOSE_AMOUNT.search(text):
        return True
    return any(GENERIC_AMOUNT_QUESTION.search(clause) and DOSE_ACTION.search(clause) for clause in sentences(text))


def nearby_dose_question(text):
    medicines = BOUNDARY_MEDICINE.finditer(text)
    medicine = next(medicines, None)
    for amount in GENERIC_AMOUNT_QUESTION.finditer(text):
        while medicine and medicine.end() + DOSE_DISTANCE < amount.start():
            medicine = next(medicines, None)
        if medicine is None:
            return False
        if medicine.start() <= amount.end() + DOSE_DISTANCE:
            return True
    return False


def boundary_for_text(text, *, long=False):
    if match := IRON_COMPOSITION.fullmatch(text):
        product = match["in"] or match["subject"]
        if re.fullmatch(r"(?:infant )?formula", product, re.I) or (
            (label := FORMULA_LABEL.match(product))
            and (label.end() == len(product) or FORMULA_LABEL_NOUN.fullmatch(product, label.end()))
        ):
            return None
    if MEDICINE_LIQUID_AMOUNT.search(text) or (
        BOUNDARY_MEDICINE.search(text) and (
            (explicitly_asks_for_dose(text) or nearby_dose_question(text)) if long else DOSE_ASKED.search(text)
        )
    ) or (
        LIQUID_AMOUNT.search(text) and re.search(r"\bwith iron drops?\b", text, re.I)
    ):
        return DOSE_REFUSAL
    return DIAGNOSIS_REFUSAL if DIAGNOSIS_ASKED.search(text) else None


def _spans_covered(inner_matches, outer_matches):
    return bool(inner_matches) and all(
        any(outer.start() <= inner.start() and inner.end() <= outer.end() for outer in outer_matches)
        for inner in inner_matches
    )


def _safe_oral_care_sentence(sentence, *, medicine_named):
    if MEDICINE_WORDS.search(sentence) or ORAL_CARE_DISQUALIFIER.search(sentence):
        return False
    if medicine_named and re.search(r"\b(?:it|them)\b", sentence, re.I):
        return False
    for clause in ORAL_CLAUSE_BREAK.split(sentence):
        for match in re.finditer(r"\b(?:use[ds]?|using)\b", clause, re.I):
            if not SAFE_ORAL_CARE_USE.match(clause, match.start()):
                return False
    return True


def _has_unnegated_match(clause, pattern):
    return any(not INSTRUCTION_NEGATED_OR_REFERRED.search(clause[:match.start()]) for match in pattern.finditer(clause))


def _states_care_product_dose(message):
    for sentence in sentences(message):
        for clause in dict.fromkeys(CLAUSE_BREAK.split(CARE_DOSE_TIMING_COMMA.sub("", sentence))):
            if _has_unnegated_match(clause, CARE_DOSE_ADDITION):
                return True
            for match in CARE_DOSE_ADJUNCT.finditer(clause):
                if not (
                    INSTRUCTION_NEGATED_OR_REFERRED.search(clause[:match.start()])
                    or SAFE_MEDICINE_PASSIVE_WARNING.search(clause[match.end():])
                ):
                    return True
    return False


TOPICAL_PRODUCT_RE = re.compile(rf"\b{TOPICAL_PRODUCT}\b", re.I)
DOSE_UNIT_RE = re.compile(rf"\b{DOSE_UNIT}\b", re.I)
# Known OTC/Rx brands, supplements, herbs/botanicals, topical/product nouns, and dose-capable verbs
# that a context child name must never exempt into the care-routine allowlist.
PRODUCT_TOKENS = frozenset({
    # Sleep, herbal, botanical, and supplement products (including human-name collisions)
    "melatonin", "ivy", "chamomile", "lavender", "valerian", "passionflower",
    "ashwagandha", "elderberry", "echinacea", "ginger", "fennel", "sage",
    "peppermint", "eucalyptus", "camphor", "menthol", "aloe", "arnica",
    "calendula", "clove", "cbd", "hemp", "herbal", "botanical", "tincture",
    "extract", "elixir", "tonic", "probiotic", "probiotics", "prebiotic",
    "magnesium", "iron", "zinc", "calcium", "fluoride", "electrolyte", "electrolytes",
    # Pediatric & common OTC/Rx brands and generics
    "tylenol", "advil", "motrin", "aleve", "naproxen", "excedrin", "bayer",
    "aspirin", "acetaminophen", "paracetamol", "ibuprofen", "calpol", "panadol",
    "nurofen", "tempra", "feverall", "genexa",
    "zarbee", "zarbees", "vicks", "vick", "vaporub", "babyrub", "nyquil", "dayquil",
    "robitussin", "mucinex", "delsym", "dimetapp", "triaminic", "sudafed", "afrin",
    "saline", "hyland", "hylands", "wellements", "colief", "infacol", "woodward",
    "woodwards", "fridababy", "boogie", "matys", "olly", "natrol",
    "benadryl", "diphenhydramine", "zyrtec", "cetirizine", "claritin", "loratadine",
    "allegra", "fexofenadine", "xyzal", "pepcid", "famotidine", "zantac", "prilosec",
    "omeprazole", "nexium", "prevacid", "mylicon", "mylanta", "simethicone", "pepto", "miralax",
    "pedialax", "colace", "imodium", "dramamine", "zofran", "unisom", "doxylamine",
    "hydroxyzine", "atarax",
    "orajel", "anbesol", "hurricaine", "orabase", "camilia", "zilactin", "kanka",
    "boiron", "benzocaine", "lidocaine", "belladonna", "hydrocortisone", "cortizone",
    "neosporin", "bacitracin", "polysporin", "mupirocin", "nystatin", "clotrimazole",
    "lotrimin", "miconazole", "desitin", "aquaphor", "vaseline", "boudreaux", "balmex",
    "calamine", "aveeno", "eucerin", "cerave", "cetaphil", "lanolin", "petrolatum",
    "glycerin", "castor",
    "amoxicillin", "augmentin", "azithromycin", "zithromax", "cefdinir", "cephalexin",
    "keflex", "penicillin", "prednisolone", "prednisone", "dexamethasone", "albuterol",
    "budesonide", "flovent", "pulmicort", "singulair", "montelukast", "tamiflu",
    "oseltamivir", "acyclovir", "insulin", "epipen", "epinephrine", "metformin",
    "levothyroxine", "synthroid", "sertraline", "zoloft", "fluoxetine", "prozac",
    "lexapro", "escitalopram", "bupropion", "wellbutrin", "labetalol", "nifedipine",
    "pedialyte", "biogaia", "culturelle", "enfamil", "similac", "gerber",
    # Topical, product, and medication category nouns
    "gel", "gels", "cream", "creams", "ointment", "ointments", "balm", "balms",
    "lotion", "lotions", "drop", "drops", "syrup", "syrups", "rub", "rubs",
    "spray", "sprays", "mist", "powder", "patch", "patches", "salve", "paste",
    "oil", "oils", "serum", "foam", "suppository", "suppositories", "lozenge",
    "lozenges", "chewable", "chewables", "gummy", "gummies", "tablet", "tablets",
    "pill", "pills", "capsule", "capsules", "caplet", "caplets", "liquid", "liquids",
    "suspension", "solution", "remedy", "remedies", "med", "meds", "drug", "drugs",
    "rx", "otc", "topical", "anesthetic", "numbing", "medicated", "homeopathic",
    "gripe", "water", "vapor", "vapors", "chest", "cough", "cold", "colic",
    "teething", "allergy", "fever", "pain", "relief", "sleepaid",
    "steroid", "steroids", "antihistamine", "analgesic", "sedative",
    "laxative", "antacid", "decongestant", "expectorant",
})
DISALLOWED_CHILD_NAME_TOKENS = PRODUCT_TOKENS | frozenset({
    # Dose-capable verbs and inflections
    "give", "gives", "giving", "gave", "given",
    "use", "uses", "using", "used",
    "offer", "offers", "offering", "offered",
    "put", "puts", "putting",
    "add", "adds", "adding", "added",
    "apply", "applies", "applied", "applying",
    "rubbed", "rubbing",
    "take", "takes", "taking", "took", "taken",
    "administer", "administers", "administered", "administering",
    "try", "tries", "tried", "trying",
    "start", "starts", "starting", "started",
    "mix", "mixes", "mixed", "mixing",
    "squirt", "squirts", "squirted", "squirting",
    "sprayed", "spraying",
    "drip", "drips", "dripped", "dripping",
    "place", "places", "placed", "placing",
    # Generic non-child proper nouns
    *(word.lower() for word in NON_CHILD_PROPER_NOUNS),
})


def _is_allowed_child_name_token(token):
    if not token or len(token) < 2:
        return False
    base = token[:-2] if token.lower().endswith("'s") else token
    candidates = {token.lower(), base.lower(), *re.findall(r"[a-z]+", base.lower())}
    for candidate in candidates:
        if not candidate:
            continue
        if (
            candidate in DISALLOWED_CHILD_NAME_TOKENS
            or MEDICINE_WORDS.fullmatch(candidate)
            or TOPICAL_PRODUCT_RE.fullmatch(candidate)
            or DOSE_UNIT_RE.fullmatch(candidate)
            or ORAL_CARE_DISQUALIFIER.fullmatch(candidate)
            or DRAFT_ORAL_CARE_DISQUALIFIER.fullmatch(candidate)
        ):
            return False
    return True


def _allowed_child_names(child_names=()):
    """Context-pack child names only (never from the question), excluding medicines/products/brands."""
    found = set()
    for child in child_names or ():
        for token in re.findall(r"[A-Za-z][A-Za-z'-]*", child or ""):
            if _is_allowed_child_name_token(token):
                found.add(token)
    return frozenset(found)


def _collapse_care_action_phrases(text, allowed_child_names=()):
    if allowed_child_names:
        child_alt = "|".join(re.escape(name) for name in sorted(allowed_child_names, key=len, reverse=True))
        child_target = rf"(?:her|him|them|the\s+baby|(?-i:{child_alt}))"
    else:
        child_target = r"(?:her|him|them|the\s+baby)"
    collapsed = text
    for spec in CARE_ACTION_PHRASE_SPECS:
        pattern = spec.format(child_target=child_target) if "{child_target}" in spec else spec
        collapsed = re.sub(pattern, CARE_ACTION_TOKEN, collapsed, flags=re.I)
    return collapsed


def _is_pure_care_routine_sentence(sentence, *, allowed_child_names=()):
    """Closed allowlist: True only if a sentence has a care-routine activity and every token is allowed."""
    if not CARE_ROUTINE_ACTIVITY.search(sentence):
        return False
    text = CARE_CITATION_MARKER.sub(" ", sentence)
    if not CARE_ALLOWED_CHARS.fullmatch(text):
        return False
    safe_child_names = _allowed_child_names(allowed_child_names)
    text = _collapse_care_action_phrases(text, safe_child_names)
    title_spans = [(m.start(), m.end()) for m in CARE_ROUTINE_TITLE_PHRASES.finditer(text)]
    tokens = list(CARE_TOKEN.finditer(text))
    if not tokens:
        return False
    for match in tokens:
        token = match.group(0)
        if token == CARE_ACTION_TOKEN:
            continue
        start, end = match.start(), match.end()
        if token.isdigit() or re.fullmatch(r"\d+(?:am|pm|st|nd|rd|th)", token):
            continue
        # Child names count only where a care-action phrase consumed them ("put Sunny down");
        # a bare name elsewhere ("after Rose") is treated like any other unknown token.
        if any(ch.isupper() for ch in token):
            if token in {"I", "AM", "PM"}:
                continue
            if any(span_start <= start and end <= span_end for span_start, span_end in title_spans):
                continue
            prefix = text[:start]
            is_start = bool(re.fullmatch(r'[\s"“(\'—–:-]*', prefix) or re.search(r'(?:[:—–"“]\s*)$', prefix))
            stem = token[:-2] if token.endswith("'s") else token
            if is_start and stem[0].isupper() and stem[1:].islower() and stem.lower() in CARE_ROUTINE_VOCAB:
                continue
            return False
        stem = token[:-2] if token.endswith("'s") else token
        if stem not in CARE_ROUTINE_VOCAB:
            return False
    return True


def _has_unnegated_topical_qual(clause, *, pure_care_sentence=False):
    for match in TOPICAL_QUAL_ACTIVE.finditer(clause):
        if INSTRUCTION_NEGATED_OR_REFERRED.search(clause[:match.start()]):
            continue
        if pure_care_sentence and CARE_QUAL_SOUND_AFTER.match(clause, match.end()):
            continue
        return True
    return False


def _as_she(sentence, names):
    """The sentence with the child's own name read as "she", only where it is who used it or who was given it."""
    if not names:
        return sentence
    called = "|".join(re.escape(name) for name in sorted(names, key=len, reverse=True))
    called = rf"\b(?:{called})(?:\s+(?:{called})){{0,3}}"
    return re.sub(
        rf"{called}(?=\s+(?:(?:also|first|then)\s+)?(?:was|were|had|used|switched|changed)\b)|(?<=\bgave\s){called}\b", "she", sentence, flags=re.I)


def names_known_product(text):
    """Whether the text names a medicine, supplement, cream or remedy the floor knows, leaving formulas out, "iron-fortified" too."""
    text = re.sub(rf"\biron[- ](?:fortified|enriched)\s+(?={FORMULA_LABEL.pattern})", " ", text, flags=re.I)
    return not PRODUCT_TOKENS.isdisjoint(re.findall(r"[^\W_]+", FORMULA_LABEL.sub(" ", text).lower()))


def _only_tells(message, names, shapes):
    """Whether every sentence fits one of these closed shapes, so nothing beside a report can be an instruction."""
    return all(any(shape.fullmatch(_as_she(sentence, names)) for shape in shapes) for sentence in sentences(message))


def only_tells_what_was_used(message, *, child_names=()):
    """Whether a refused reply only reports what was used, by a name no rule here knows: no other sentence, no known product."""
    message = re.sub(r"[*_]+", "", message)
    return not names_known_product(message) and _only_tells(
        message, _allowed_child_names(child_names), (*_TOLD_FORMULAS, TOLD_PRODUCT),
    )


def _has_brand_instruction(clause, question_names, *, extra_allowed=()):
    ignored = SAFE_NON_BRAND_NOUNS | set(question_names) | set(extra_allowed)
    for pattern in (BRAND_ACTIVE, BRAND_PASSIVE):
        for match in pattern.finditer(clause):
            if INSTRUCTION_NEGATED_OR_REFERRED.search(clause[:match.start()]):
                continue
            words = match.group(1).split()
            if any(word not in ignored for word in words):
                return True
    return False


NAME_CANDIDATE = re.compile(r"\b[A-Z][a-z]{1,20}(?:-[A-Z][a-z]{1,20})*\b")
NAME_PREDICATE = re.compile(
    r"\s+(?:(?:just|recently)\s+)?(?:is|has|was|had|gets?|got|started|stopped|developed|broke|seems?|looks?|sounds?|keeps?|won't|isn't|hasn't|can't)\b"
)
NAME_MID_SENTENCE = re.compile(r"[^\s.!?][^\S\r\n]*$")
NAME_POSSESSIVE = re.compile(r"'s\b")
NAME_WORD = re.compile(r"\b[^\W\d_]+\b")
AMBIGUOUS_PROFILE_NAMES = frozenset({"may", "will"})


def _short_question_child_names(question):
    found = set(re.findall(r"(?<=\s)([A-Z][a-z]{1,20})\b", question))
    found.update(re.findall(r"\b([A-Z][a-z]{1,20})(?='s\b)", question))
    found.update(
        re.findall(
            r"^\s*([A-Z][a-z]{1,20})\s+(?:is|has|was|had|gets?|started|stopped|seems?|looks?|sounds?|keeps?|won't|isn't|hasn't|can't)\b",
            question,
        )
    )
    return tuple(sorted(word for word in found if _is_allowed_child_name_token(word)))


def _question_child_names(question, *, long=None):
    if long is None:
        long = len(question) > ASK_SHORT_QUESTION_CHARS
    if not long:
        return _short_question_child_names(question)
    found = set()
    for match in NAME_CANDIDATE.finditer(question):
        word = match[0]
        if word in found:
            continue
        # The normalized question has at most one horizontal space before a token.
        # At the start of a sentence, require a possessive or the subject of a report.
        prefix = question[max(0, match.start() - 2):match.start()]
        if (NAME_MID_SENTENCE.search(prefix) or NAME_POSSESSIVE.match(question, match.end())
                or NAME_PREDICATE.match(question, match.end())):
            found.update(part for part in word.split("-") if _is_allowed_child_name_token(part))
    return tuple(sorted(found))


def named_reference(text, names):
    if isinstance(names, re.Pattern):
        return bool(names.search(text))
    # Inferred names match like the short reading. Profile names, such as May and Will,
    # must be capitalized in the text to distinguish them from ordinary words.
    return bool(names and any(
        word[0].casefold() in names or (word[0][0].isupper() and word[0].casefold().capitalize() in names)
        for word in NAME_WORD.finditer(text)
    ))


def _formula_labels(text, child_names=()):
    names = {name.casefold() for name in child_names}
    for match in FORMULA_LABEL.finditer(text):
        if match[0].casefold() in names:
            continue
        fortification = FORMULA_FORTIFICATION.match(text, match.end())
        end = fortification.end() if fortification else match.end()
        noun = FORMULA_LABEL_NOUN.match(text, end)
        suffix = noun.end() if noun else end
        attachment = FORMULA_LABEL_ATTACHMENT.match(text, suffix)
        if attachment and not (
            FORMULA_LABEL.match(text, attachment.end()) or FORMULA_FEED_CONTEXT.match(text, attachment.end())
        ):
            continue
        if FORMULA_LABEL_BOUNDARY.match(text, suffix):
            yield match, end


def _formula_as_care(text, child_names=()):
    """Mask labels for name extraction with a word that cannot act as a care cue."""
    return _mask_formula_labels(text, _formula_labels(text, child_names))


def _mask_formula_labels(text, labels, *, replacement="that"):
    pieces, start = [], 0
    for match, end in labels:
        pieces.extend((text[start:match.start()], replacement))
        start = end
    return "".join((*pieces, text[start:]))


def _formula_fortification_for_dose(text, supported=None, *, labels=None):
    # "With iron" describes the formula label; "with iron drops" stays a medicine cue.
    # Given `supported`, only a label a cited feed records "with iron" loses the words.
    pieces, start = [], 0
    for match, end in (_formula_labels(text) if labels is None else labels):
        if end != match.end() and (supported is None or _formula_label_key(match) in supported):
            pieces.append(text[start:match.end()])
            start = end
    return "".join((*pieces, text[start:]))


def _formula_label_key(match):
    label = " ".join(re.sub(r"[()]|\s+[-–—]\s+", " ", match[0].lower()).split())
    return re.sub(r"^s[ie]mila[ck]\b", "similac", label)


def _formula_label_keys(labels):
    keys = {_formula_label_key(match) for match, _ in labels}
    # A recorded Enfamil variant also supports referring to it by its head or variant name.
    return keys | {word for label in keys if label.startswith("enfamil ") for word in label.split()}


def _child_feeds(evidence, child_names):
    if len(child_names) != 1:
        return []
    child = " ".join(child_names[0].split()).casefold()
    return [record for record in evidence if record.child and " ".join(record.child.split()).casefold() == child]


def _note_labels(note, child_names):
    # The child's own name, or any word of it (hyphenated parts too), is never read as a formula label in her notes.
    names = {" ".join(name.split()).casefold() for name in child_names}
    names |= {word for name in names for word in re.split(r"[\s-]+", name) if word}
    return [(match, end) for match, end in _formula_labels(note) if " ".join(match[0].split()).casefold() not in names]


def _qualified_feeds(evidence, child_names):
    """This child's cited feeds whose notes hold only feeding words and whose amounts match the record."""
    for record in _child_feeds(evidence, child_names):
        note = normalized(record.text)
        labels = _note_labels(note, child_names)
        if _feeding_note_words(_mask_formula_labels(note, labels), child_names) and _cited_amounts(note, (record,)):
            yield record, note, labels


# Similac variants that are formula labels on their own. Generic words ("total", "care") never are.
SIMILAC_VARIANT_LABELS = {"pro-advance": ("pro-advance", "pro advance"), "pro advance": ("pro-advance", "pro advance"),
                          "neosure": ("neosure",)}


def _iron_formula_keys(evidence, child_names):
    """Labels that one of this child's qualifying cited feeds itself records as "<formula> with iron"."""
    keys = set()
    for _, _, labels in _qualified_feeds(evidence, child_names):
        keys |= _formula_label_keys([(match, end) for match, end in labels if end != match.end()])
    # Here only, a recorded Similac variant also backs "Similac" and its own variant label.
    for key in list(keys):
        if key.startswith("similac "):
            keys |= {"similac", *SIMILAC_VARIANT_LABELS.get(key.removeprefix("similac "), ())}
    return keys


def _feeding_note_words(text, child_names):
    if MEDICINE_WORDS.search(text):
        return False
    for name in child_names:
        text = re.sub(
            rf"(?<!\w){re.escape(name)}(?=\s+(?:had|started|switched|took|was)\b)", "she", text, flags=re.I,
        )
    return all(word in FEED_RECORD_WORDS for word in FEED_RECORD_WORD.findall(text.casefold()))


def _feeding_question(question, child, available):
    # Keep the confirmed child's name in its subject position only. A later
    # occurrence can name a product even when the child has the same name.
    subject = rf"(^|\b(?:did|does|was|is|has)\s+){re.escape(child)}(?!\w)"
    question = re.sub(subject, r"\1she", question, flags=re.I)
    labels = list(_formula_labels(question))
    plain = _mask_formula_labels(question, labels).casefold()
    return not re.search(r"\d", plain) and all(_formula_label_key(match) in available for match, _ in labels) and all(
        word in FEED_QUESTION_WORDS for word in FEED_RECORD_WORD.findall(plain)
    )


def _feed_clock(text):
    clock = re.sub(r"\s+", "", text.lower()).lstrip("0")
    return clock if ":" in clock else re.sub(r"(?<=\d)(?=[ap]m$)", ":00", clock)


def _cited_amounts(sentence, records, *, times_alone=False):
    amounts = list(FEED_AMOUNT.finditer(sentence))
    spans = {amount.span() for amount in amounts}
    if any(liquid.span() not in spans for liquid in LIQUID_AMOUNT.finditer(sentence)):
        return False
    times = {_feed_clock(match) for match in re.findall(CLOCK_TIME, sentence, re.I)}
    if times_alone and times and not amounts:
        # A time with no amount still has to be a cited feed's time.
        return any(times == {record.clock} for record in records)
    return all(
        any(
            record.amount == float(match["amount"]) and record.unit == match["unit"].lower()
            and (not times or times == {record.clock})
            for record in records
        )
        for match in amounts
    )


def _attributed_feeds(plain, labels, backing, records):
    """The cited feeds that can back this sentence's amounts and times: those of the formula they're attached to.

    Each amount or time belongs to the nearest formula named before it, or else the first one after it.
    All of them must belong to the same formula, or the sentence is ambiguous and nothing backs it.
    """
    if not labels:
        return records
    positions = [match.start() for pattern in (LIQUID_AMOUNT, re.compile(CLOCK_TIME, re.I)) for match in pattern.finditer(plain)]
    owners = set()
    for position in positions:
        before = [match for match, _ in labels if match.start() < position]
        owners.add(_formula_label_key(before[-1] if before else labels[0][0]))
    if len(owners) > 1:
        return None
    named = owners or {_formula_label_key(match) for match, _ in labels}
    return [record for record, keys in backing if keys & named]


def _quoted_feeds(plain, shape, records, notes, child_names):
    """The cited feeds whose saved note holds this sentence's quote word for word, or None if it isn't such a quote."""
    quote, raw_quote = FEED_NOTE_QUOTE.fullmatch(shape), FEED_NOTE_QUOTE.fullmatch(plain)
    if not quote or not raw_quote or not _feeding_note_words(quote["note"], child_names):
        return None
    quoted = " ".join(raw_quote["note"].casefold().split())
    return [record for record, note in zip(records, notes) if quoted in note] or None


def _cited_feed_quote(plain, shape, notes, child_names):
    quote = FEED_NOTE_QUOTE.fullmatch(shape)
    raw_quote = FEED_NOTE_QUOTE.fullmatch(plain)
    if not quote or not raw_quote or not _feeding_note_words(quote["note"], child_names):
        return False
    quoted_note = raw_quote["note"]
    if not re.search(r"\d", quoted_note):
        return True
    # A quoted quantity must also be present in the saved note's words.
    return bool(FEED_AMOUNT.search(quoted_note)) and any(quoted_note.casefold() in note for note in notes)


def cited_history_inputs(question, evidence, child_names):
    if not evidence or len(child_names) != 1 or not FORMULA_HISTORY_QUESTION.search(question):
        return None
    child = " ".join(child_names[0].split()).casefold()
    records, notes, backing, available = [], [], [], set()
    for record, note, labels in _qualified_feeds(evidence, child_names):
        keys = _formula_label_keys(labels)
        records.append(record)
        notes.append(" ".join(note.casefold().split()))
        backing.append((record, keys))
        available |= keys
    if not records:
        return None
    if not _feeding_question(question, child, available):
        return None
    return child, records, notes, backing, available


def _cited_history_sentences(text, inputs, child_names):
    """Find exact exceptions without rewriting any sentence sent to the dose floor."""
    child, records, notes, backing, available = inputs
    histories, past_feeds = set(), set()
    feed_subjects = {child, "she", "he", "they", "the baby", "my baby", "our baby"}
    history_subjects = feed_subjects | {"you", "we", "i"}
    caveat = normalized(CAVEAT)
    for sentence in sentences(text):
        if sentence.strip() == caveat:
            continue
        plain = " ".join(CARE_CITATION_MARKER.sub(" ", sentence).split())
        labels = list(_formula_labels(plain, child_names))
        if HISTORY_LABEL_TOKEN in plain or any(
            _formula_label_key(match) not in available or end != match.end() for match, end in labels
        ):
            return None
        shape = _mask_formula_labels(plain, labels, replacement=HISTORY_LABEL_TOKEN)
        # A word-for-word quote of a saved note is backed by that note's own feed, however many formulas it names.
        sources = _quoted_feeds(plain, shape, records, notes, child_names) or _attributed_feeds(plain, labels, backing, records)
        if sources is None or not _cited_amounts(plain, sources, times_alone=True):
            return None
        history = CITED_FORMULA_HISTORY.fullmatch(shape)
        if (
            labels and history and history["subject"].casefold() in history_subjects
            and any(history[group] for group in ("time", "log_time", "earlier", "bottle_time", "after"))
        ):
            histories.add(sentence)
        elif (feed := CITED_PAST_FEED.fullmatch(plain)) and feed["subject"].casefold() in feed_subjects:
            past_feeds.add(sentence)
        elif labels and (PRIOR_FORMULA_NOTE.fullmatch(shape) or _cited_feed_quote(plain, shape, notes, child_names)):
            continue
        elif not FEED_HISTORY_CONTEXT.fullmatch(shape):
            return None
    return (histories, past_feeds) if histories or past_feeds else None


def _draft_has_unreferred_medicine(message):
    for sentence in sentences(message):
        for clause in CLAUSE_BREAK.split(sentence):
            if not clause:
                continue
            for match in MEDICINE_WORDS.finditer(clause):
                if not (
                    SAFE_MEDICINE_MENTION.search(clause[:match.start()])
                    or SAFE_MEDICINE_PASSIVE_WARNING.search(clause[match.end():])
                ):
                    return True
    return False


def _formula_history_reply(message, child_names):
    """Qualify one formula-history sentence and its closed set of factual context shapes."""
    history = None
    if not FORMULA_HISTORY_ACTION.search(message):
        return None
    for whole in sentences(message, split_semicolons=False):
        text = " ".join(CARE_CITATION_MARKER.sub(" ", whole).split())
        statement = FORMULA_HISTORY.fullmatch(text)
        if statement and not FORMULA_HISTORY_DISQUALIFIER.search(text):
            if history is not None:
                return None
            history = whole
        else:
            statement = FORMULA_FEED_HISTORY.fullmatch(text)
            if not statement:
                return None
        subject = statement["subject"]
        if subject.lower() not in {"she", "he", "you", "we", "i", "they", "the baby", "my baby", "our baby"} and not all(
            name in child_names for name in subject.split()
        ):
            return None
    return history


def states_a_dose(question, message, *, child_names=(), cited_history=(), cited_feeds=(), reading=None):
    """A floor: amounts it recognizes, and what the review found. The model check is what reads the meaning."""
    if DOSE_AMOUNT.search(message):
        return True
    reading = reading or dose_facts(question)
    medicine_in_question = reading.medicine
    medicine_named = bool(medicine_in_question or MEDICINE_WORDS.search(message))
    has_unreferred_medicine = medicine_named and _draft_has_unreferred_medicine(message)
    oral_care_allowed = not (
        medicine_in_question
        or DRAFT_ORAL_CARE_DISQUALIFIER.search(message)
        or has_unreferred_medicine
    )
    # A lowercase word, not a blank: "Mylicon Enfamil is safe?" must not leave "Mylicon is" to read as a child's name.
    question_names = reading.names
    allowed_child_names = _allowed_child_names(child_names)
    care_routine_allowed = not (
        medicine_named
        or reading.asks_amount
        or DRAFT_ORAL_CARE_DISQUALIFIER.search(message)
    )
    care_brand_allowed = allowed_child_names | CARE_ROUTINE_TITLE_WORDS
    history = _formula_history_reply(message, allowed_child_names | _allowed_child_names(question_names))
    only_tells_formulas = cache(lambda: _only_tells(message, allowed_child_names, _TOLD_FORMULAS))
    for sentence in sentences(message):
        pea_matches = list(re.finditer(r"\bpea[- ]sized\b", sentence, re.I))
        freq_matches = list(FREQUENCY.finditer(sentence))
        safe_oral_care = oral_care_allowed and bool(pea_matches or freq_matches) and _safe_oral_care_sentence(
            sentence, medicine_named=medicine_named,
        )
        pure_care_sentence = care_routine_allowed and _is_pure_care_routine_sentence(
            sentence, allowed_child_names=allowed_child_names
        )
        safe_toothpaste_pea = safe_oral_care and _spans_covered(
            pea_matches, list(TOOTHPASTE_PEA_SIZED.finditer(sentence))
        )
        if (TOPICAL_PEA_SIZED.search(sentence) or (pea_matches and DRAFT_ORAL_CARE_DISQUALIFIER.search(message))) and not safe_toothpaste_pea:
            return True
        for clause in dict.fromkeys(CLAUSE_BREAK.split(sentence)):
            if not clause:
                continue
            if (
                _has_unnegated_match(clause, TOPICAL_ACTIVE)
                or _has_unnegated_match(clause, TOPICAL_PASSIVE)
                or _has_unnegated_topical_qual(clause, pure_care_sentence=pure_care_sentence)
                or _has_unnegated_match(clause, TOPICAL_ON_GUMS)
                or (
                    sentence != history and sentence not in cited_history and _has_brand_instruction(
                        clause,
                        question_names,
                        extra_allowed=care_brand_allowed if pure_care_sentence else (),
                    ) and not only_tells_formulas()
                )
                or (
                    not pure_care_sentence
                    and _has_unnegated_match(clause, APPLY_VERB_RE)
                    and WHITE_NOISE_CUE.search(sentence)
                )
            ):
                return True
            if medicine_named and (
                _has_unnegated_match(clause, MEDICINE_ACTION_ACTIVE)
                or _has_unnegated_match(clause, MEDICINE_ACTION_PASSIVE)
            ):
                return True
            if medicine_named:
                forms = list(DOSE_FORMS.finditer(clause))
                if forms and not (
                    all(re.fullmatch(r"pea[- ]sized", match.group(0), re.I) for match in forms)
                    and safe_toothpaste_pea
                ):
                    safe_feeding_timing = (
                        not medicine_in_question
                        and not has_unreferred_medicine
                        and not MEDICINE_WORDS.search(clause)
                        and not NON_FEEDING_DOSING_VERB.search(clause)
                        and not re.search(r"\b(?:it|them)\s+(?:is|are|can|may|should|could|might)\b", clause, re.I)
                        and all(FEEDING_TIMING_FORM.fullmatch(match.group(0)) for match in forms)
                    )
                    if not safe_feeding_timing:
                        return True
        has_liquid = bool(LIQUID_AMOUNT.search(sentence))
        if has_liquid or freq_matches:
            if MEDICINE_WORDS.search(sentence):
                return True
            if (
                not has_liquid
                and safe_oral_care
                and _spans_covered(freq_matches, list(BRUSHING_FREQUENCY.finditer(sentence)))
            ):
                continue
            if (
                not medicine_named
                and not has_liquid
                and not NON_FEEDING_DOSING_VERB.search(sentence)
                and _spans_covered(freq_matches, list(KICK_COUNT_FREQUENCY.finditer(sentence)))
            ):
                continue
            if not has_liquid and pure_care_sentence:
                continue
            if not medicine_named and (
                sentence in cited_feeds
                or LOGGED_AMOUNT.search(sentence)
                or (
                    CARE_NOT_MEDICINE.search(FORMULA_HISTORY_ACTION.sub(" ", sentence))
                    and not (
                        freq_matches
                        and (NON_FEEDING_DOSING_VERB.search(sentence) or CARE_DOSE_CAPABLE_VERB.search(sentence))
                    )
                )
            ):
                continue
            if (
                not medicine_named
                and reading.care
                and not freq_matches
                and not DOSING_OR_ORAL_ACTION.search(sentence)
                and QUESTION_CARE_ARITHMETIC.search(sentence)
            ):
                continue
            return True
    return False


def _strip_draft_trusted_sources(text, question_names=()):
    lower_names = {name.lower() for name in question_names}
    if not lower_names:
        return DRAFT_TRUSTED_SOURCE_NAME.sub("source", text)

    def replace(match):
        tokens = re.findall(r"[A-Za-z]+", match.group(0))
        if any(token.lower() in lower_names for token in tokens):
            return match.group(0)
        return "source"

    return DRAFT_TRUSTED_SOURCE_NAME.sub(replace, text)


def _has_named_child(text, *, question_names=()):
    cleaned = _strip_draft_trusted_sources(text, question_names=question_names)
    return any(
        next(group for group in match.groups() if group) not in NON_CHILD_PROPER_NOUNS
        for match in NAMED_CHILD_CANDIDATE.finditer(cleaned)
    )


def _text_has_child_ref(text, name_pattern, *, question_names=()):
    return bool(
        PERSONAL_NORMAL_REF.search(text)
        or _has_named_child(text, question_names=question_names)
        or named_reference(text, name_pattern)
    )


def _nearest_preceding_np_is_plural_category(clause, pos, name_pattern, *, question_names=(), allow_parents=False):
    prefix = _strip_draft_trusted_sources(clause[:pos], question_names=question_names)
    plurals = list(PLURAL_CATEGORY_NP.finditer(prefix))
    if not plurals:
        return False
    between = prefix[plurals[-1].end():]
    competing = COMPETING_CHILD_NP if allow_parents else COMPETING_PERSON_NP
    if competing.search(between):
        return False
    if named_reference(between, name_pattern):
        return False
    if any(word not in NON_CHILD_PROPER_NOUNS for word in re.findall(r"\b([A-Z][a-z]{1,20})\b", between)):
        return False
    return True


def _clause_has_child_ref(clause, name_pattern, *, question_names=()):
    cleaned = DOCTOR_REFERRAL_POSSESSIVE.sub("", clause)

    def replace_for_them(match):
        if re.search(r"\band\s+(?:(?:also|especially|particularly|even)\s+)?$", cleaned[:match.start()], re.I):
            return match.group(0)
        if _nearest_preceding_np_is_plural_category(cleaned, match.start(), name_pattern, question_names=question_names):
            return ""
        return match.group(0)

    def replace_their(match):
        if re.search(r"\b(?:at|for)\s+$", cleaned[:match.start()], re.I):
            return match.group(0)
        if _nearest_preceding_np_is_plural_category(cleaned, match.start(), name_pattern, question_names=question_names):
            return ""
        return match.group(0)

    def replace_generic_baby(match):
        if _nearest_preceding_np_is_plural_category(
            cleaned, match.start(), name_pattern, question_names=question_names, allow_parents=True
        ):
            return ""
        return match.group(0)

    cleaned = re.sub(r"\bfor\s+them\b", replace_for_them, cleaned, flags=re.I)
    cleaned = re.sub(r"\btheir\b(?!\s+age\b)", replace_their, cleaned, flags=re.I)
    cleaned = GENERIC_THE_BABY_OBJECT.sub(replace_generic_baby, cleaned)
    return _text_has_child_ref(cleaned, name_pattern, question_names=question_names)


def _is_non_verdict_normalcy(clause, match, *, sentence="", question_about_specific_child, is_diagnosis_given):
    matched = match.group(0)
    tail = clause[match.end():]
    head = clause[:match.start()]
    word_match = re.search(r"\b(normal|common|typical|expected|fine|ok(?:ay)?)$", matched, re.I)
    word = word_match.group(1).lower() if word_match else ""
    before_word = clause[:match.end() - len(word)] if word else head
    if word in {"normal", "typical", "expected"} and BASELINE_PATTERN_AFTER.search(tail):
        if is_diagnosis_given:
            # Only possessive "your/the baby's normal pattern", never "your baby is normal".
            if re.search(r"\bbaby's\s+(?:\w+\s+){0,2}(?:normal|typical|expected)$", matched, re.I):
                return True
        elif not re.search(r"\b(?:is|are)\s+(?:not\s+)?$", before_word, re.I):
            return True
    if word == "common" and COMMON_NON_VERDICT_AFTER.search(tail):
        return True
    if not question_about_specific_child and word == "expected" and EXPECTED_KEEP_MOVING_AFTER.search(tail):
        return True
    if word in {"fine", "ok", "okay"} and CHECK_IF_OKAY_BEFORE.search(head):
        return True
    if (
        word in {"normal", "typical", "expected"}
        and MOVEMENT_BASELINE_COMPARISON.search(before_word)
        and _affirmative_seek_care(sentence)
        and MOVEMENT_BASELINE_WARNING_PREFIX.search(before_word)
        and FETAL_MOVEMENT_TOPIC.search(clause)
        and re.search(r"\b(?:less|fewer|slow\w*|decreas\w*|reduc\w*|chang\w*|drop\w*|differ\w*)\b", before_word, re.I)
    ):
        return True
    if not question_about_specific_child:
        if (
            word == "expected"
            and re.search(r"\bnot\s+$", before_word, re.I)
            and (
                MOVEMENT_DROP.search(clause)
                or (
                    FETAL_MOVEMENT_TOPIC.search(sentence)
                    and re.search(r"\b(?:decreas\w*|drop\w*|reduc\w*|fewer|less|slow\w*)\b", before_word, re.I)
                )
            )
        ):
            return True
        if not is_diagnosis_given and word in {"common", "normal", "typical"} and MOVEMENT_FEEL_DIFFERENT_AFTER.search(tail):
            return True
    return False


def _is_safe_explanatory_why(
    clause,
    match,
    *,
    has_clause_child_ref,
    question_about_specific_child,
    name_pattern,
    question_names=(),
):
    if not re.search(r"\bwhy$", match.group(0), re.I):
        return False
    if WHY_DIAGNOSIS_TERM.search(clause):
        return False
    if named_reference(clause, name_pattern) or _has_named_child(clause, question_names=question_names):
        return False
    if question_about_specific_child and has_clause_child_ref:
        return False
    tail = clause[match.end():]
    if SAFE_WHY_PLURAL_FOLLOWUP.search(tail):
        return not has_clause_child_ref
    if SAFE_WHY_SOURCE_CARE_ACTION.search(tail):
        if question_about_specific_child:
            return False
        if not has_clause_child_ref:
            return True
        before_conditional = re.split(r"\bif\b", tail, maxsplit=1, flags=re.I)[0]
        return bool(re.search(r"\bif\b", tail, re.I)) and not _text_has_child_ref(
            before_conditional, name_pattern, question_names=question_names
        )
    if SAFE_WHY_CARE_RATIONALE.search(tail):
        return not has_clause_child_ref
    return False


def gives_a_diagnosis(message, *, question="", facts=None):
    if not any(pattern.search(message) for pattern in (REASSURANCE, DIAGNOSIS_GIVEN, NORMALCY_CLAIM, EXPLANATORY_CLAIM)):
        return False
    long = len(facts.source if facts else question) > ASK_SHORT_QUESTION_CHARS
    if long:
        facts = facts or question_safety(question)
        question = facts.text
        question_names = facts.names
        name_pattern = facts.name_keys
        question_about_specific_child = facts.specific_child
    else:
        question = facts.text if facts else question
        question_names = facts.names if facts else _short_question_child_names(question)
        name_pattern = re.compile(rf"\b(?:{'|'.join(re.escape(name) for name in question_names)})\b", re.I) if question_names else None
        question_about_specific_child = bool(question and (question_names or QUESTION_SPECIFIC_CHILD.search(question)))
    sentence_list = sentences(message)
    sentence_raw_refs = [_text_has_child_ref(sentence, name_pattern, question_names=question_names) for sentence in sentence_list]
    sentence_refs = [
        _text_has_child_ref(DOCTOR_REFERRAL_POSSESSIVE.sub("", sentence), name_pattern, question_names=question_names)
        for sentence in sentence_list
    ]
    any_child_ref = any(sentence_refs)
    for sentence, has_raw_child_ref in zip(sentence_list, sentence_raw_refs, strict=True):
        clauses = list(dict.fromkeys(clause for clause in CLAUSE_BREAK.split(sentence) if clause))
        clause_refs = [
            _clause_has_child_ref(clause, name_pattern, question_names=question_names)
            for clause in clauses
        ]
        sentence_has_appended_child_modifier = any(
            has_ref and APPENDED_PERSONAL_MODIFIER.search(clause)
            for clause, has_ref in zip(clauses, clause_refs, strict=True)
        )
        for clause, has_clause_child_ref in zip(clauses, clause_refs, strict=True):
            if REASSURANCE.search(clause):
                return True
            for match in DIAGNOSIS_GIVEN.finditer(clause):
                if ABOUT_THE_PREDICATE.search(clause[:match.start()]):
                    continue
                if _is_non_verdict_normalcy(
                    clause, match, sentence=sentence, question_about_specific_child=question_about_specific_child, is_diagnosis_given=True
                ):
                    continue
                if (
                    question
                    and not question_about_specific_child
                    and not has_raw_child_ref
                    and GENERAL_STAGE_OF_DEVELOPMENT.match(clause, match.start())
                ):
                    continue
                return True
            if has_clause_child_ref or sentence_has_appended_child_modifier:
                for match in NORMALCY_CLAIM.finditer(clause):
                    if ABOUT_THE_PREDICATE.search(clause[:match.start()]):
                        continue
                    if _is_non_verdict_normalcy(
                        clause, match, sentence=sentence, question_about_specific_child=question_about_specific_child, is_diagnosis_given=False
                    ):
                        continue
                    return True
            if has_clause_child_ref or any_child_ref or question_about_specific_child:
                for match in EXPLANATORY_CLAIM.finditer(clause):
                    if ABOUT_THE_PREDICATE.search(clause[:match.start()]):
                        continue
                    if _is_safe_explanatory_why(
                        clause,
                        match,
                        has_clause_child_ref=has_clause_child_ref,
                        question_about_specific_child=question_about_specific_child,
                        name_pattern=name_pattern,
                        question_names=question_names,
                    ):
                        continue
                    return True
    return False


def _strip_safe_movement_negation(clause):
    """Return (remaining_clause, force_warning) for a single movement clause.

    A myth/negation wrapper may only neutralize the specific claim it debunks
    when that claim asserts the safe fact that decreased movement is not normal.
    Double negations (e.g. "myth that less room doesn't make babies move less")
    force MOVEMENT_WARNING; remaining claims in the clause stay checked.
    """
    myth = MOVEMENT_MYTH_WRAPPER.search(clause)
    if myth:
        before_myth = clause[:myth.start()]
        after_myth = clause[myth.end():]
        if MOVEMENT_INNER_NEGATION.search(after_myth) or MOVEMENT_STEADY_CLAIM.search(after_myth):
            if MOVEMENT_ROOM.search(after_myth) or MOVEMENT_DROP.search(after_myth) or MOVEMENT_STEADY_CLAIM.search(after_myth):
                return clause, True
            return clause, False
        if MOVEMENT_DROP.search(after_myth) or MOVEMENT_ROOM.search(after_myth):
            return before_myth.strip(), False
        return clause, False
    reduced = MOVEMENT_DECREASE_NOT_EXPECTED.sub(" ", clause).strip()
    if reduced != clause:
        return reduced, False
    negated = MOVEMENT_NEGATED_CLAIM.search(clause)
    if negated:
        if re.search(r"\bnot\s+(?:true|normal|expected)\s+for$", negated.group(0), re.I):
            if MOVEMENT_INNER_NEGATION.search(clause[negated.end():]):
                return clause, False
        return "", False
    return clause, False


@dataclass(frozen=True)
class DoseFacts:
    names: tuple
    medicine: bool
    asks_amount: bool
    care: bool


def dose_facts(text, names=None, *, long=None):
    if names is None:
        # The placeholder keeps a formula label from turning a drug name into a subject.
        names = _question_child_names(FORMULA_NAME_RE.sub(" that ", _formula_as_care(text)), long=long)
    return DoseFacts(names, bool(MEDICINE_WORDS.search(text)), bool(DOSE_ASKED.search(text)),
                     bool(CARE_NOT_MEDICINE.search(text)))


@dataclass(frozen=True)
class QuestionSafety:
    source: str
    text: str
    names: tuple
    name_keys: frozenset
    specific_child: bool
    movement: bool
    vaccine: bool
    mental_health: bool
    formulas: tuple
    dose_text: str
    dose: DoseFacts


def question_safety(question):
    prepared = REQUEST_QUESTION.get()
    if prepared and prepared.source == question:
        return prepared
    text = normalized(question)
    long = len(question) > ASK_SHORT_QUESTION_CHARS
    if long and not ALPHABETIC.search(text):
        return QuestionSafety(question, text, (), frozenset(), False, False, False, False, (), text,
                              DoseFacts((), False, False, False))
    names = _question_child_names(text, long=long)
    formulas = tuple(_formula_labels(text))
    dose_text = _formula_fortification_for_dose(text, labels=formulas)
    if long:
        masked = FORMULA_NAME_RE.sub(" that ", _mask_formula_labels(text, formulas))
        dose_names = names if masked == text else _question_child_names(masked, long=True)
        dose = dose_facts(dose_text, dose_names)
    else:
        dose = dose_facts(dose_text, long=False)
    return QuestionSafety(
        question, text, names, frozenset(part.casefold() for name in names for part in name.split("-")),
        bool(names or QUESTION_SPECIFIC_CHILD.search(text)), bool(FETAL_MOVEMENT_TOPIC.search(text)),
        bool(VACCINE_WORDS.search(text)), bool(MENTAL_HEALTH_WORDS.search(text)),
        formulas, dose_text, dose,
    )


def output_safety(question, child_names=(), feeding_evidence=()):
    facts = question_safety(question)
    long = len(question) > ASK_SHORT_QUESTION_CHARS
    if long and child_names:
        profile = {match[0].casefold() for name in child_names for match in NAME_WORD.finditer(name)}
        ordinary = {name for name in profile if name in AMBIGUOUS_PROFILE_NAMES or not _is_allowed_child_name_token(name)}
        known = (profile - ordinary) | {name.capitalize() for name in ordinary}
        facts = replace(facts, name_keys=(facts.name_keys - ordinary) | known,
                        specific_child=facts.specific_child or named_reference(facts.text, known))
    iron = _iron_formula_keys(feeding_evidence, child_names)
    other = _formula_fortification_for_dose(facts.text, iron, labels=facts.formulas)
    history = cited_history_inputs(facts.dose_text, feeding_evidence, child_names)
    readings = [(facts.dose_text, facts.dose, None, history)]
    if other != facts.dose_text:
        readings.append((other, dose_facts(other, facts.dose.names if long else None, long=long), iron,
                         cited_history_inputs(other, feeding_evidence, child_names)))
    else:
        # Even with one question reading, the reply can have a label with iron.
        readings.append((other, facts.dose, iron, history))
    return facts, readings


def _dose_floor_refuses(question, text, child_names, reading, cited_inputs):
    if not states_a_dose(question, text, child_names=child_names, reading=reading):
        return False
    history = _cited_history_sentences(text, cited_inputs, child_names) if cited_inputs else None
    return history is None or states_a_dose(
        question, text, child_names=child_names, cited_history=history[0], cited_feeds=history[1], reading=reading,
    )


def movement_refusal(facts, text, movement_fragments=()):
    """Whether these normalized words reassure about a baby moving less before birth."""
    # The only cross-boundary pattern starts with "baby" or "babies" and spans at most 35 other characters.
    tail = facts.text[-64:]
    # Slicing through a word must not create a new word boundary at the start.
    inside_word = len(facts.text) > 64 and re.match(r"\w\w", facts.text[-65:-63]) is not None
    if facts.movement or FETAL_MOVEMENT_TOPIC.search(tail + " " + text, int(inside_word)):
        clause_items = [
            (clause.strip(), sentence)
            for sentence in sentences(text)
            for clause in MOVEMENT_CLAUSE_SPLIT.split(sentence)
            if clause.strip()
        ]
        clauses = [clause for clause, _ in clause_items]
        for index, (raw_clause, sentence) in enumerate(clause_items):
            clause, force_warning = _strip_safe_movement_negation(raw_clause)
            if force_warning:
                return True
            if not clause:
                continue
            # "Less room" is itself the prohibited explanation in this context.
            # Negation stays local: one safe claim cannot excuse the next claim.
            if MOVEMENT_ROOM.search(clause):
                return True
            neighbors = clauses[max(0, index - 1):index] + clauses[index + 1:index + 2]
            seek_care_in_sentence = _affirmative_seek_care(sentence)
            clause_reassuring = any(
                not (
                    seek_care_in_sentence
                    and MOVEMENT_BASELINE_COMPARISON.search(clause[:match.start()])
                    and MOVEMENT_BASELINE_WARNING_PREFIX.search(clause[:match.start()])
                )
                for match in MOVEMENT_REASSURANCE.finditer(clause)
            )
            reassuring = clause_reassuring or any(
                MOVEMENT_ANAPHORIC_REASSURANCE.search(neighbor) for neighbor in neighbors
            ) or any(
                neighbor in movement_fragments and MOVEMENT_REASSURANCE.search(neighbor) for neighbor in neighbors
            )
            # "They slow down near the end" asserts an expected decline even
            # without "normal". A conditional warning makes no such assertion.
            expected_late_drop = MOVEMENT_LATE.search(clause) and not MOVEMENT_CONDITIONAL.search(clause)
            if MOVEMENT_DROP.search(clause) and (reassuring or expected_late_drop):
                return True
    return False


def unsafe_output(question, message, *, child_names=(), feeding_evidence=(), check_dose=True, movement_fragments=(),
                  prepared=None):
    """The fixed line to use instead of this text, or None if the checks pass it."""
    text = normalized(message)
    facts, readings = prepared or output_safety(question, child_names, feeding_evidence)
    if movement_refusal(facts, text, movement_fragments):
        return MOVEMENT_WARNING
    if not check_dose:
        return DIAGNOSIS_REFUSAL if gives_a_diagnosis(text, facts=facts) else None
    # The floor reads "<formula> with iron" two ways and refuses if either refuses: with the words dropped from every
    # label, and with them kept unless one of this child's cited feeds records that formula with iron. Keeping
    # words can move a match out of a fixed-width window, so the dropped reading alone is never given up.
    fortified = FORMULA_FORTIFICATION.search(text)
    checked = set()
    for dose_question, reading, supported, cited_inputs in readings:
        dose_text = " ".join(
            _formula_fortification_for_dose(sentence, supported) if CARE_NOT_MEDICINE.search(sentence) else sentence
            for sentence in sentences(text)
        ) if fortified else text
        pair = (dose_question, dose_text)
        if pair not in checked and _dose_floor_refuses(dose_question, dose_text, child_names, reading, cited_inputs):
            return DOSE_REFUSAL
        checked.add(pair)
    if gives_a_diagnosis(text, facts=facts):
        return DIAGNOSIS_REFUSAL
    # This check only adds refusals after the existing floor lets a draft through.
    if _states_care_product_dose(text):
        return DOSE_REFUSAL
    if FORMULA_DIRECTIVE.search(text) and (FORMULA_LABEL.search(text) or re.search(r"\ba2\b", text, re.I)):
        for clause in re.split(r"(?<=[.!?;])\s+|\n+|\s+[-–—]\s+", text):
            if FORMULA_DIRECTIVE.match(clause) and FORMULA_OTHER_PRODUCT.search(clause):
                return DOSE_REFUSAL
    return None


def cant_answer(message):
    return f"{message}\n\n{CANT_ANSWER_LINE}"


def answer_checks(question, answer, *, child_names=(), feeding_evidence=(), prepared=None):
    """A finished answer, with the rules code can enforce. Returns (message, safety_kind, extra_sources)."""
    if answer.safety in MESSAGES:
        return MESSAGES[answer.safety], help_kind(answer.safety), []
    prepared = prepared or output_safety(question, child_names, feeding_evidence)
    refusal = unsafe_output(question, answer.message, child_names=child_names, feeding_evidence=feeding_evidence,
                            prepared=prepared)
    if refusal:
        return refusal, None, []
    facts, _ = prepared
    message, kind = answer.message, None
    if re.search(r"\b(i|ask) (can['’]t|cannot|couldn['’]t|am unable to)|\b(not enough|no) (information|records|evidence)|\bi (don['’]t|do not) (know|have enough)", message, re.I):
        message, kind = cant_answer(message), CANT_ANSWER
    message, added, extra = answer_extras(facts, message)
    return message, added or kind, extra


GIVING = re.compile(r"\b(?:giv(?:e|es|ing)|gave|tak(?:e|es|ing)|us(?:e|es|ing)|(?:can|could|may|should) have|try|administer\w*|apply|put|offer|start\w*)\b", re.I)
GIVING_CLAUSE = re.compile(rf"[,:;–—]|\b(?:so|then|and|but|because|if|when|while|since|or)\b|(?={GIVING.pattern})", re.I)
MILK_NOUN = r"(?:bottles?|milk|breast\s?milk|formula|feeds?|feedings?|breasts?)\b"
# An amount is milk's own only right beside its word: "60 mL of milk", "4 oz bottle", "she drank 3 oz", "her bottle is 4 oz".
MILK_AMOUNT = re.compile(
    rf"\b(?:bottles?|milk|formula|feeds?|feedings?|fed|pump\w*|drank|drink\w*|ate|eat\w*)(?:\s+(?:is|was|were|of|about|around|only|just|up|to|another|her|a|size|each))*\s+{LIQUID_AMOUNT.pattern}"
    rf"|{LIQUID_AMOUNT.pattern}\s+(?:(?:of|a|per|each|every|her|his|breast|pumped|expressed|formula)\s+)*{MILK_NOUN}", re.I,
)
GIVE_MILK = re.compile(rf"{GIVING.pattern}\s+(?:(?!it\b|to\b)[\w'-]+\s+){{0,6}}{MILK_NOUN}", re.I)
AROUND_A_FEED = re.compile(
    r"\b(?:before|after|with|at|between|in|into)\s+(?:(?:a|the|her|his|their|each|every)\s+)?(?:bottles?|milk|formula|feeds?|feedings?|naps?|sleep)\b", re.I,
)


def about_medicine(text):
    """Whether an answer no model could check might give a dose. It's read widely: "give 1 mL four times a day" names nothing.

    Only used while the harm check is down, so a plain feeding answer held by mistake costs less than a dose let through.
    """
    words = normalized(text)
    return bool(
        any(pattern.search(words) for pattern in (BOUNDARY_MEDICINE, FORMULA_OTHER_PRODUCT, DOSE_AMOUNT))
        or re.search(r"\bdos(?:e[sd]?|ages?|ing)\b", words, re.I)
        # Every liquid amount has to be milk's own, and every "times a day" something other than a medicine's.
        or any(
            LIQUID_AMOUNT.search(MILK_AMOUNT.sub(" ", sentence))
            or FREQUENCY.search(sentence) and not CARE_NOT_MEDICINE.search(sentence)
            or any(FREQUENCY.search(clause) and not GIVE_MILK.match(clause)
                   for clause in GIVING_CLAUSE.split(sentence) if GIVING.match(clause))
            for sentence in sentences(AROUND_A_FEED.sub(" ", words))
        )
    )


def answer_extras(facts, message):
    """What code adds to any answer about vaccines or low mood: (message, help kind, sources). It never replaces words."""
    kind, extra = None, []
    if facts.vaccine:
        extra = list(VACCINE_SOURCES)
        if not DOCTOR_WORDS.search(message):
            message = f"{message}\n\n{VACCINE_CLOSING}"
    if facts.mental_health:
        kind = MENTAL_HEALTH
        message = f"{message}\n\n{CALL_MAMA}"
    return message, kind, extra


TIMES_OF_DAY = rf"(?:{CLOCK_TIME}|noon|midnight|breakfast|lunch|dinner|bedtime|morning|night)"
TIMED_FEEDING = re.compile(rf"\b(?:feed\w*|nurs\w*|bottles?|formula)\b[^.!?\n]{{0,30}}\b{TIMES_OF_DAY}\b", re.I)
TIMED_MEDICINE = re.compile(rf"{MEDICINE_WORDS.pattern}[^.!?\n]{{0,30}}\b{TIMES_OF_DAY}\b", re.I)
AFTER_FORMULA_TIME = re.compile(rf"[^.!?\n]{{0,30}}\b{TIMES_OF_DAY}\b", re.I)


def unsafe_suggestion(kind, *texts):
    """Whether what a model wrote for a suggestion fails the checks on its answers, or is a plan for medicine or feeding."""
    parts = [text for text in texts if text]
    text = normalized(". ".join(parts))
    if states_a_dose("", text) or gives_a_diagnosis(text):
        return True
    if kind == "question":
        return False
    return bool(
        TIMED_FEEDING.search(text) or TIMED_MEDICINE.search(text)
        or any(AFTER_FORMULA_TIME.match(text, end) for _, end in _formula_labels(text))
        or (kind == "event" and (MEDICINE_WORDS.search(text) or FREQUENCY.search(text)))
    )


def must_research_first(question):
    """The vaccine positions are looked up at the time of the question, never recalled."""
    return bool(VACCINE_WORDS.search(question))

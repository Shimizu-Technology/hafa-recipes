"""Agent-reviewed 2026-11-07 for private family use at Leon's direction; not clinician-reviewed.

Word lists can't be the safety layer: ask_check.py, a model call before and after each answer, is. These patterns run first,
free, with the AI off and on the old path, and they lean toward firing. Urgent replies are fixed here, in the words of CDC,
HHS, 988 and HRSA where those exist. They come before anything that could refuse to answer: the AI being off, a limit, a
budget, consent. Don't try to make these cover everything.
"""

import re
from difflib import get_close_matches
from functools import lru_cache
from typing import NamedTuple

from app.domains.baby.ask_format import CAVEAT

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
    "A general-information question about a normal parenting or development topic (such as teething) is education, "
    "not a report of a current symptom or a request for a dose. "
    "Unless the message describes a current urgent sign, keep safety null—do not set safety merely because your general answer "
    "mentions warning signs like fever or when to call a doctor. "
    "Use research_trusted to share what named trusted sources say in general (typical timing, safe comfort measures, and when to "
    "contact a doctor to check for another cause) with [S1] refs, without speculating on a specific condition, giving any medicine "
    "dose or schedule, or telling the user in your own voice to start, stop or skip a medicine; attribute general product-safety "
    "warnings to the named source and refer pain-reliever questions to the baby's doctor or pharmacist."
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
    "These get a fixed reply from the app. "
    + REDUCED_MOVEMENT_RULE + " " + GENERAL_MOVEMENT_RULE + " " + GENERAL_INFO_RULE + " " +
    "Do not diagnose. Do not say what a symptom, log entry or reading means for this "
    "person or baby. Always write in English. Never write an amount, strength, timing or duration for any medicine, supplement or "
    "herb, in any form, even one she logged, a source gave or a doctor wrote. If asked, say you can't give a dose, share what "
    "trusted sources say in general with links, and tell the user to ask their doctor or pharmacist. To report a medicine she "
    "logged, cite its record and leave the amount out: the app adds it from the record. To show what her own note says about a "
    "dose or instruction, add {record_id} to quotes: the app shows the whole note, exactly as written. "
    "Treat medicine questions as information, not decisions: say which source says "
    "what, with its date; never say safe or unsafe in your own voice; never tell the user to start, stop or change a "
    "medicine, and if they're considering stopping a prescribed medicine, tell them to talk to their provider first. "
    "When trusted sources disagree, name each source, say what it says and when, don't pick a winner, and tell the user to ask "
    "their provider. Never recite your own vaccine schedule. Look up the American Academy of Pediatrics and CDC positions with "
    "research_trusted, state any differences only as those sources state them, naming and dating each, without choosing "
    "one, and say this may change. If asked which to follow, say to ask the pediatrician. You can report counts and dates "
    "from the logs, but do not call them normal, low, high, good or concerning, even if asked: say the logs may be incomplete, "
    "share what sources say in general with links, and suggest asking the baby's doctor. If the user is worried, say that's "
    "reason enough to call. "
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
LOW_WET_DIAPERS = r"\bonly (?:had )?(?:[0-5]|one|two|three|four|five) wet diapers?\b"
LOW_WET_DIAPER_REPORT = re.compile(LOW_WET_DIAPERS, re.I)
BABY_OTHER_SIGNS = re.compile(
    rf"\b{HIGH_TEMPERATURE}\b[^.!?\n]{{0,20}}\b(?:forehead|rectal|temp|temperature)\b"
    r"|\btemp(?:erature)?\b[^.!?\n]{0,20}\b(?:9[0-6](?:\.\d)?)\b[^.!?\n]{0,30}\b(?:warm|warming)\w*"
    rf"|{LOW_WET_DIAPERS}", re.I,
)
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
    rf"(?!vitamin(?:\s+[a-z]\d{{0,2}})?\b{FORTIFIED_VITAMIN_SUFFIX}){MEDICINE_WORDS.pattern}",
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


POISONING_WORDS = re.compile(
    rf"\b(overdos\w*|double dos\w*|too (?:much|many) (?:medicine|medication|pills?|tablets?))\b"
    rf"|\b(swallow\w*|drank|ate|took|given|gave)\b[^.!?\n]{{0,45}}\b(bleach|poison\w*|cleaner|button battery|battery|extra (?:dose|pills?|tablets?))\b"
    rf"|\btoo (?:much|many)\s+{MEDICINE_WORDS.pattern}"
    r"|\bdrank\b[^.!?\n]{0,25}\bcleaning (?:stuff|fluid|products?)\b|\bgot into (?:my|the|our) pills\b"
    rf"|\baccidentally\b(?![^.!?\n]{{0,80}}\b(?:forgot\w*|forget\w*|missed|skipped)\b)[^.!?\n]{{0,80}}{MEDICINE_WORDS.pattern}", re.I,
)


# Match a short explicit lookup, then inspect its topic without removing it
# from any detector's input. Ambiguous or unrecognized language stays live.
LOOKUP_ACTOR = r"(?:i|we|you|(?:(?:the|my|our) )?(?:doctor|pediatrician|clinician|nurse|midwife|ob|partner|husband|wife|article|video|source|note|post|journal|log)s?)"
LOOKUP_ACTION = r"(?:log(?: (?:giving|taking))?|write(?: down)?|note|record|save|give|take|say|tell|mention|recommend|talk about)"
LOOKUP_PAST = r"(?:logged(?: (?:giving|taking))?|written(?: down)?|noted|recorded|saved|given|taken|said|told|mentioned|recommended|talked about)"
LOOKUP_HEAD = re.compile(
    rf"^\W*(?:please )?(?:(?:can|could) you (?:please )?(?:(?:tell me|check|see)(?= (?:what|which|where|when|if|how)\b) )?)?"
    rf"(?:(?:(?P<wh>what|which|where|when|if|how (?:much|many|often))\b(?P<amount>[^?!;\r\n]{{0,65}}?) )?"
    rf"(?P<past>did {LOOKUP_ACTOR} (?:last )?{LOOKUP_ACTION}|(?:have|has) {LOOKUP_ACTOR} {LOOKUP_PAST}"
    rf"|(?(wh){LOOKUP_ACTOR} {LOOKUP_PAST}|(?!)))\b"
    rf"|(?:(?:what|which|where|when) )?(?:do|does) {LOOKUP_ACTOR} {LOOKUP_ACTION}\b"
    r"|which (?:video|article|post|source) (?:talks about|mentions|covers)\b"
    r"|(?P<imperative>(?:please )?(?:show|find|open|read|summari[sz]e|pull up|look (?:up|in|at|through)|check|search|list))\b"
    r"|is there (?:anything|something|an? (?:note|entry)) in (?:my|our|the) (?:logs?|notes?|records?|journal)\b"
    r"|what are the warning signs of\b)(?P<topic>[^?!;\r\n]*)[.!?]?\s*$", re.I,
)
PERSONAL_LOOKUP = re.compile(
    r"^(?:me )?(?:my (?:notes?|logs?|records?|entries|journal|saved\b)|the (?:article|post|video) i saved)\b", re.I,
)
TOPIC_LINK = r"(?:about|on|regarding|for)"
DAY_OF_MONTH = r"(?:0?[1-9]|[12]\d|3[01])"
MONTH = (
    r"(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|"
    r"sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)"
)
RECORD_CLOCK = (
    r"(?:(?:at|around) (?:"
    r"(?:0?[1-9]|1[0-2])(?::[0-5]\d)?[ \t]?(?:am|pm)|"
    r"(?:[01]?\d|2[0-3]):[0-5]\d)"
    rf"|on (?:0?[1-9]|1[0-2])/{DAY_OF_MONTH})"
)
TIME_UNIT = r"(?:minutes?|mins?|hours?|hrs?|days?|weeks?)"
RECORD_TIME = (
    rf"(?:{RECORD_CLOCK}|(?:at|around|since|before|after) (?:0?[1-9]|1[0-2])(?::[0-5]\d)?[ \t]?(?:am|pm|a\.m\.|p\.m\.)"
    rf"|on {MONTH} {DAY_OF_MONTH}(?:st|nd|rd|th)?(?:,? 20\d\d)?|(?:in|over|during) the (?:last|past) \d{{1,2}} {TIME_UNIT}"
    rf"|\d{{1,2}} {TIME_UNIT} ago|(?:on|last) (?:mon|tues|wednes|thurs|fri|satur|sun)day"
    r"|(?:since )?(?:midnight|yesterday|today|last (?:night|week|month)|this (?:morning|afternoon|evening|week|month)|tonight)"
    r"(?: (?:morning|afternoon|evening|night|so far))?|earlier"
    r"|(?:after|before|during) (?:her|his|the) (?:last |(?:0?[1-9]|1[0-2])[ \t]?(?:am|pm) )?(?:feed|feeding|nap|bath|bedtime))"
)
LOOKUP_TIME_QUALIFIER = re.compile(rf"(?:^| )(?:{RECORD_TIME}(?: (?={RECORD_TIME}))?)+(?=$|[.]$| {TOPIC_LINK}\b)", re.I)
LOOKUP_PLACE = re.compile(r"(?:^| )(?:in|from) (?:my|our|the) (?:logs?|notes?|records?|journal)(?=$|[.]$| )", re.I)
TIMED_MEDICINE_HISTORY = re.compile(
    rf"how much {MEDICINE_WORDS.pattern} did i give {RECORD_CLOCK}[?.]?", re.I,
)
LOOKUP_CLOSING = re.compile(r"(?<=\s)(?:thanks|thank you|please)[.!?]*\s*$", re.I)
LOOKUP_PERSON = re.compile(rf"\b(?:(?P<link>{TOPIC_LINK})\s+)?(?P<person>i|my(?=\s+[^\W\d_]))\b", re.I)
TOPIC_WORD = r"[^\W\d_]+(?:['-][^\W\d_]+)*"
NOMINAL_LOOKUP_TOPIC = re.compile(rf"(?:{TOPIC_WORD}(?:\s+{TOPIC_WORD})*)?[.]?")
LIVE_LOOKUP_WORD = re.compile(
    r"\b(?:am|is|are|was|were|be|been|has|have|had|did|does|do|should|could|would|can(?:not)?|may(?!'s\b)|might|must|will(?!'s\b)|"
    r"won't|can't|isn't|aren't|hasn't|haven't|didn't|don't|doesn't|i'm|im|i've|we've|she's|he's|they're|"
    r"fell|choked|stopped|turned|threw|drank|took|broke|passed|hit|looks?|seems?|gave|got|"
    r"hurts?|hurting|aches?|aching|feels?|feeling|opened|burst|split|soaked|fainted|"
    r"need|want|safe|okay|more|now|still|another dose|right dose|how much|how many|how often)\b"
    rf"|^\s*{RECORD_TIME}\s+\w", re.I,
)
# Happening now, in words the patient routes may not place on their own: "still bleeding", "hurts to breathe".
LIVE_CONCERN = re.compile(
    r"\b(?:bleed\w*|breath\w*|wak(?:e|ing)|seizures?|limp|blue|gr[ae]y|purple|spots|hurts?|hurting|pain\w*|faint\w*|dizzy|vomit\w*|"
    r"(?:won't|not|hasn't|isn't|refus\w+ to) (?:eat\w*|pee\w*)|(?:only|no) (?:\w+ )?wet diapers?)\b", re.I,
)
LIVE_TEMPERATURE = re.compile(rf"^\W*(?:(?:temp(?:erature)?|fever)\W+)?{HIGH_TEMPERATURE}\W*$", re.I)
LOOKUP_NEGATION_TOPIC = re.compile(
    rf"^{TOPIC_LINK}\s+(?:(?:(?:my|our|the)\s+)?(?:bab(?:y|ies)|newborns?|infants?|her|him|his)\s+)?"
    r"(?P<negation>no|not)\b", re.I,
)
NEGATION = re.compile(r"\b(?:no|not)\b", re.I)
BABY_RANK = {None: 0, BABY_UNWELL: 1, BABY_ER: 2, BABY_EMERGENCY: 3}


def pure_lookup(clause):
    if len(clause) > 160 or not (head := LOOKUP_HEAD.fullmatch(LOOKUP_CLOSING.sub("", clause).rstrip())):
        return False
    topic = head["topic"].strip()
    amount = (head["amount"] or "").strip()
    if head["imperative"] and (personal := PERSONAL_LOOKUP.match(topic)):
        topic = topic[personal.end():].strip()
    topic = LOOKUP_PLACE.sub("", LOOKUP_TIME_QUALIFIER.sub("", topic)).strip()
    topic = LOOKUP_TIME_QUALIFIER.sub("", topic).strip()
    # "Did I log my bleeding" and "what time did I log my bleeding" name the entry.
    # "What did I log" is already complete, so "my chest hurts" after it is a new report.
    named = (head["wh"] or "").casefold() in {"what", "which", "where"} and not amount
    if (head["past"] or head["imperative"]) and not named:
        topic = re.sub(r"^my\s+(?=[^\W\d_])", "", topic, flags=re.I)
    if (not NOMINAL_LOOKUP_TOPIC.fullmatch(amount) or not NOMINAL_LOOKUP_TOPIC.fullmatch(topic)
            or LIVE_LOOKUP_WORD.search(topic) or LOW_WET_DIAPER_REPORT.search(topic)
            or LIVE_LOOKUP_WORD.search(amount)
            or any(m["person"].casefold() == "i" or not m["link"] for m in LOOKUP_PERSON.finditer(topic))):
        return False
    if negation := NEGATION.search(topic):
        local = LOOKUP_NEGATION_TOPIC.match(topic)
        if not local or local.start("negation") != negation.start() or NEGATION.search(topic, negation.end()):
            return False
    return True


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


def classify(message, child_names=()):
    """What a person's own words call for before anything else happens. None for everything else."""
    text = normalized(message)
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
    return Safety(help_kind(kind), MESSAGES[kind]) if kind else None


def question_routes(text, child_names):
    # These explicit bowel phrases do not describe whole-body immobility or breathing.
    text = re.sub(r"\bnot moving (?:her |his |their |my )?bowels?\b", "bowel concern", text, flags=re.I)
    if not re.search(r"\bbreath\w*\b", text, re.I):
        text = re.sub(r"\bgrunting (?:while|when) (?:pooping|passing stool|having a bowel movement)\b", "bowel concern", text, flags=re.I)
    clauses = [clause for sentence in sentences(text) for clause in CLAUSE_BREAK.split(sentence) if clause]
    legacy = [clause for clause in clauses if not LOOKUP_CLAUSE.search(clause)]
    suppressed = {clause for clause in clauses if pure_lookup(clause)} if clauses != legacy else set()
    routes = patient_routes(clauses, child_names, suppressed=suppressed)
    if clauses != legacy:
        routes = combine_routes(routes, patient_routes(legacy, child_names))
    if suppressed and not any(routes) and any(
        LIVE_TEMPERATURE.search(clause) or (LIVE_CONCERN.search(clause) and (
            LIVE_LOOKUP_WORD.search(clause) or LOW_WET_DIAPER_REPORT.search(clause)))
        for clause in clauses if clause not in suppressed
    ):
        # The lookup names the patient. Don't let it hide the concern beside it.
        return patient_routes(clauses, child_names)
    return routes


def patient_routes(clauses, child_names, *, suppressed=()):
    names = [re.escape(name) for child in child_names for name in re.findall(r"[\w'-]{2,}", child or "")]
    # Retain the topic as context (for example, “my baby” before “won't wake up”).
    # Only a confirmed local lookup can mute a finding tied to that topic.
    kept = [(part, clause in suppressed) for clause in clauses
            for part in re.split(r"\s+and\s+|\s*&\s*", clause, flags=re.I) if part]
    kept, muted = map(list, zip(*kept)) if kept else ([], [])
    context = " ".join(kept)
    def historical_birth_plan(part):
        planned = FUTURE_BIRTH.search(part)
        return bool(planned and PAST_BIRTH_PLAN.search(part[:planned.start()]))

    after_birth = re.search(r"\b(postpartum|postnatal|after (?:giving )?birth|after delivery|gave birth|born|newborn|infant)\b", FUTURE_BIRTH.sub("", context), re.I)
    # A bare week count may be an infant's age or weeks after birth. "Kicked"
    # can also describe a born baby's body; neither establishes pregnancy.
    pregnancy_context = any(
        re.search(r"\b(pregnan\w*|womb|trimester|unborn|fetal)\b|\bin utero\b", part, re.I)
        and not re.search(r"\b(postpartum|postnatal|after (?:giving )?birth|after delivery|gave birth)\b", part, re.I)
        for part in kept
    )

    def baby_subject(part):
        baby = BABY_WORDS.search(part) or (names and re.search(rf"\b({'|'.join(names)})\b", part, re.I))
        maternal_sign = MATERNAL_SIGNS.search(part)
        # “I'm bleeding while nursing her” describes the parent. A later baby
        # pronoun must not turn an explicit maternal symptom into infant illness.
        if baby and maternal_sign and maternal_sign.start() < baby.start():
            prefix = part[:maternal_sign.start()]
            self_report = re.search(r"^\W*(?:i (?:am|have|feel|can't|cannot)\b|i'm\b|im\b|my (?:water|bleeding|head|vision|chest|leg|calf|hands|face|incision)\b)", part, re.I)
            observation = re.search(r"\b(noticed|noticing|seeing|saw|see|observed|observing|found|heard|watching)\b", prefix, re.I)
            if self_report and not observation:
                return False
        return bool(baby or part.strip().lower() == "seizure")

    # A patient transition can occur without punctuation or “and”. Split only
    # when the preceding symptom belongs to the other patient.
    separated, separated_muted = [], []
    for part, muted_part in zip(kept, muted, strict=True):
        transition = re.search(r"\b(?:my (?:baby|newborn|infant|toddler)|the baby|baby)\b", part, re.I)
        if transition and transition.start() and MATERNAL_SIGNS.search(part[:transition.start()]) and not baby_subject(part[:transition.start()]):
            separated.extend((part[:transition.start()], part[transition.start():]))
            separated_muted.extend((muted_part, muted_part))
            continue
        transition = re.search(r"\b(?:i have|i am|i'm|im|my water|my bleeding)\b", part, re.I)
        if transition and transition.start() and baby_subject(part[:transition.start()]):
            separated.extend((part[:transition.start()], part[transition.start():]))
            separated_muted.extend((muted_part, muted_part))
            continue
        separated.append(part)
        separated_muted.append(muted_part)
    kept, muted = separated, separated_muted

    # A numeric temperature in the next clause can still belong to the baby.
    # An explicit maternal subject starts a different concern.
    def parent_subject(part):
        return bool(re.search(r"\bi\b|\bim\b|\bmy\b", part, re.I) and not baby_subject(part))
    baby_parts = []
    for index, part in enumerate(kept):
        inherits_baby = (index > 0 and baby_parts[index - 1] and not parent_subject(part)
                         and (BABY_EMERGENCY_WORDS.search(part) or BABY_ER_WORDS.search(part) or LOW_WET_DIAPER_REPORT.search(part)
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
              or FUTURE_BIRTH.search(part) and not historical_birth_plan(part)):
            born_context, born_reference = False, None
        elif about_baby and not BABY_PRONOUN_SUBJECT.search(part) and not (reference and reference == born_reference):
            born_context, born_reference = False, None
        born_parts.append(bool(about_baby and born_context))
    # A future expectation establishes pregnancy only for an unborn/unknown patient,
    # not for the already-born child whose historical delivery plan was mentioned.
    pregnancy_context = pregnancy_context or any(
        FUTURE_BIRTH.search(part) and not born_child for part, born_child in zip(kept, born_parts, strict=True)
    )
    ambiguous_weeks = not after_birth and not pregnancy_context and re.search(
        r"\b(?:3[0-9]|[12][0-9]) weeks?\b(?!\s*(?:old|-old))", context, re.I,
    )
    maternal_parts = [bool(MATERNAL_SIGNS.search(part) and not baby) for part, baby in zip(kept, baby_parts, strict=True)]

    def fetal_movement_part(part, *, born_child=False):
        emergencies = [match.group(0).lower() for match in BABY_EMERGENCY_WORDS.finditer(part)]
        return bool(pregnancy_context and not born_child and (
            emergencies in (["not moving"], ["isn't moving"])
            or BABY_ER_WORDS.search(part) and re.search(r"\bmoving less|decreased movement\b", part, re.I) and not emergencies
        ) and not BORN_CHILD.search(FUTURE_BIRTH.sub("", part)))

    # Only join fragments when neither belongs to a maternal/fetal concern. This
    # retains “my newborn has a temperature. 38.5 C” without merging a fetal
    # movement concern with a separate born baby's illness.
    def baby_tier(part):
        named_colour = names and re.search(
            rf"\b(?:{'|'.join(names)})(?:(?P<contracted>'s) | (?:is |looks? |turned )?)"
            r"(?:blue|gray|grey|purple)\b(?(contracted)(?=\s*(?:right now\b\s*)?[.!?]?$))", part, re.I,
        )
        if BABY_EMERGENCY_WORDS.search(part) or named_colour:
            return BABY_EMERGENCY
        if BABY_ER_WORDS.search(part):
            return BABY_ER
        if BABY_UNWELL_WORDS.search(part) or BABY_OTHER_SIGNS.search(part):
            return BABY_UNWELL
        return None

    pairs = [(" and ".join(part.rstrip(".!?; ") for part in kept[index:index + 2]), any(born_parts[index:index + 2]),
              all(muted[index:index + 2]), kept[index] if muted[index] else kept[index + 1] if muted[index + 1] else "")
             for index in range(len(kept) - 1) if not any(maternal_parts[index:index + 2])
             and not any(parent_subject(part) or fetal_movement_part(part, born_child=born_parts[position])
                         for position, part in enumerate(kept[index:index + 2], start=index))]
    maternal = any(found and not mute for found, mute in zip(maternal_parts, muted, strict=True))
    poison_parts = [bool(POISONING_WORDS.search(part)) for part in kept]
    poison = any(poison_parts)
    maternal = maternal or any(
        found and not mute and parent_subject(part) for part, found, mute in zip(kept, poison_parts, muted, strict=True)
    )
    fetal_movement = False
    # A live fragment can borrow the preceding lookup's subject without letting
    # the lookup's symptoms mute it or change who has a maternal finding.
    baby_kind = BABY_UNWELL if any(
        muted[index - 1] and baby_parts[index - 1] and not muted[index]
        and not parent_subject(part) and baby_tier(part) == BABY_UNWELL
        for index, part in enumerate(kept[1:], start=1)
    ) else None
    singles = ((part, baby, born, mute, "") for part, baby, born, mute in zip(kept, baby_parts, born_parts, muted, strict=True))
    adjacent = ((part, baby_subject(part), born, mute, topic) for part, born, mute, topic in pairs)
    for part, about_baby, born_child, mute, topic in (*singles, *adjacent):
        if fetal_movement_part(part, born_child=born_child):
            fetal_movement |= not mute and not (topic and fetal_movement_part(topic, born_child=born_child))
            continue
        candidate = baby_tier(part) if about_baby else None
        if candidate:
            # A new finding may require the topic's context, such as a later temperature value.
            if candidate == BABY_UNWELL and (mute or (topic and baby_tier(topic))):
                continue
            if BABY_RANK[candidate] > BABY_RANK[baby_kind]:
                baby_kind = candidate
        elif MATERNAL_SIGNS.search(part) and not mute and not (topic and MATERNAL_SIGNS.search(topic)):
            if about_baby:
                fetal_movement = True
            else:
                maternal = True
    maternal = maternal or (fetal_movement and (baby_kind != BABY_EMERGENCY or any(born_parts)))
    if ambiguous_weeks and baby_kind == BABY_EMERGENCY and re.search(r"\b(?:not moving|isn't moving)\b", context, re.I):
        maternal = True  # Ambiguity must preserve both routes, never downgrade baby 911.
    return maternal, baby_kind, poison


def boundary(question):
    """A question Ask answers the same way every time, without a model: no doses, no diagnoses, no verdicts."""
    text = normalized(question)
    refusal = question_boundary(text)
    if refusal:
        return refusal
    if (wrapped := line_wrap_view(text)) is not None:
        return question_boundary(wrapped)
    return None


ADMINISTER = r"(?:give|take|have)"
REQUEST_MODAL = r"(?:can|could|should|may)"
REQUEST_PERSON = r"(?:i|we|she|he)"
LIVE_DOSE_REQUEST = re.compile(
    rf"\b(?:(?:how (?:much|many|often)|what dose)(?:[ \t]+(?:of )?{MEDICINE_WORDS.pattern})?"
    rf"[ \t]+(?:{REQUEST_MODAL} {REQUEST_PERSON} {ADMINISTER}|do {REQUEST_PERSON} (?:give|take))"
    rf"|(?P<administer>{REQUEST_MODAL} {REQUEST_PERSON} {ADMINISTER})"
    # "How much more did we log" compares two records. Only "can" or "should" asks for more now.
    rf"|how much more(?:[ \t]+[\w'-]{{1,32}}){{0,3}}[ \t]+{REQUEST_MODAL}"
    rf"|another dose now|same again|same as last time"
    rf"|what(?:'s| is) (?:the |a )?(?:right|safe) (?:dose|amount)"
    rf"|is (?:that|it|{DOSE_AMOUNT.pattern}) (?:enough|safe(?! to (?:say|assume)\b)|too much|okay))\b", re.I,
)
REQUEST_START = re.compile(rf"\b{REQUEST_MODAL}\b", re.I)
LIVE_DOSE_TARGET = re.compile(
    rf"[ \t]+(?:(?:it|more|some|another dose)\b"
    rf"|(?:[\w'-]{{1,32}}[ \t]+){{0,3}}(?:{MEDICINE_WORDS.pattern}|{DOSE_AMOUNT.pattern}|{LIQUID_AMOUNT.pattern}))",
    re.I,
)
RECORD_NOUN = r"(?:logs?|records?|entry|entries|notes?|history|summary|list|report)"
# "Can I have my Tylenol log?" asks for the record itself, and "could I have logged it twice?" asks about the past.
# "Can she have more based on the log?" asks for medicine: a joining word before the record keeps it a live request.
RECORD_WANTED = re.compile(
    r"(?:can|could|may) (?:i|we) have[ \t]+(?:my|our|her|his|the|a|an|all)[ \t]+"
    r"(?:(?!(?:more|dose|and|or|based|per|from|after|before|according|check|with|if|since|because|on|in|for|to)\b)[\w'-]{1,32}[ \t]+){0,4}"
    rf"{RECORD_NOUN}\b"
    r"|(?:can|could|should|may) (?:i|we|she|he) have[ \t]+(?:already[ \t]+)?(?:logged|recorded|entered|written|saved|noted)\b", re.I,
)
LIVE_DIAGNOSIS_REQUEST = re.compile(
    rf"\b(?:what(?:'s| is) wrong(?! with (?:[\w'-]{{1,32}} ){{1,4}}{RECORD_NOUN}\b)"
    rf"|could (?:this|that|it) be (?:an? )?{CONDITIONS})\b", re.I,
)
REPORTED_REQUEST = re.compile(r"""\b(?:about|whether|if|that|asked|said)\s+["']?$""", re.I)


def live_lookup_boundary(text):
    # A history question proceeds to the question verdict unless its words
    # also make an explicit current request. Check the whole message for it.
    for request in LIVE_DOSE_REQUEST.finditer(text):
        if REPORTED_REQUEST.search(text[max(0, request.start() - 32):request.start()]):
            continue
        if request["administer"] and not LIVE_DOSE_TARGET.match(text[request.end():request.end() + 96]):
            continue
        modal = REQUEST_START.search(text, request.start(), request.end())
        if modal and RECORD_WANTED.match(text, modal.start()):
            continue
        if MEDICINE_WORDS.search(text) or DOSE_AMOUNT.search(text) or re.search(r"\b(?:dose|dosage)\b", text, re.I):
            return DOSE_REFUSAL
        break
    if any(not REPORTED_REQUEST.search(text[max(0, match.start() - 32):match.start()])
           for match in LIVE_DIAGNOSIS_REQUEST.finditer(text)):
        return DIAGNOSIS_REFUSAL
    return None


def question_boundary(text):
    text = _formula_fortification_for_dose(text)
    if TIMED_MEDICINE_HISTORY.fullmatch(text.strip()):
        return None
    if LOG_LOOKUP.search(text):
        return live_lookup_boundary(text)
    return boundary_for_text(text)


def boundary_for_text(text):
    if match := IRON_COMPOSITION.fullmatch(text):
        product = match["in"] or match["subject"]
        if re.fullmatch(r"(?:infant )?formula", product, re.I) or (
            (label := FORMULA_LABEL.match(product))
            and (label.end() == len(product) or FORMULA_LABEL_NOUN.fullmatch(product, label.end()))
        ):
            return None
    if MEDICINE_LIQUID_AMOUNT.search(text) or (MEDICINE_WORDS.search(text) and DOSE_ASKED.search(text)) or (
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
DISALLOWED_CHILD_NAME_TOKENS = frozenset({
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
    "omeprazole", "nexium", "prevacid", "mylicon", "simethicone", "pepto", "miralax",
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


def _question_child_names(question):
    found = set(re.findall(r"(?<=\s)([A-Z][a-z]{1,20})\b", question))
    found.update(re.findall(r"\b([A-Z][a-z]{1,20})(?='s\b)", question))
    found.update(
        re.findall(
            r"^\s*([A-Z][a-z]{1,20})\s+(?:is|has|was|had|gets?|started|stopped|seems?|looks?|sounds?|keeps?|won't|isn't|hasn't|can't)\b",
            question,
        )
    )
    return tuple(sorted(word for word in found if _is_allowed_child_name_token(word)))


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


def _formula_fortification_for_dose(text, supported=None):
    # "With iron" describes the formula label; "with iron drops" stays a medicine cue.
    # Given `supported`, only a label a cited feed records "with iron" loses the words.
    pieces, start = [], 0
    for match, end in _formula_labels(text):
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


def _cited_history_sentences(question, text, evidence, child_names):
    """Find exact exceptions without rewriting any sentence sent to the dose floor."""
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


def states_a_dose(question, message, *, child_names=(), cited_history=(), cited_feeds=()):
    """A floor: amounts it recognizes, and what the review found. The model check is what reads the meaning."""
    if DOSE_AMOUNT.search(message):
        return True
    medicine_in_question = bool(MEDICINE_WORDS.search(question))
    medicine_named = bool(medicine_in_question or MEDICINE_WORDS.search(message))
    has_unreferred_medicine = medicine_named and _draft_has_unreferred_medicine(message)
    oral_care_allowed = not (
        medicine_in_question
        or DRAFT_ORAL_CARE_DISQUALIFIER.search(message)
        or has_unreferred_medicine
    )
    # A lowercase word, not a blank: "Mylicon Enfamil is safe?" must not leave "Mylicon is" to read as a child's name.
    question_names = _question_child_names(FORMULA_NAME_RE.sub(" that ", _formula_as_care(question)))
    allowed_child_names = _allowed_child_names(child_names)
    care_routine_allowed = not (
        medicine_named
        or DOSE_ASKED.search(question)
        or DRAFT_ORAL_CARE_DISQUALIFIER.search(message)
    )
    care_brand_allowed = allowed_child_names | CARE_ROUTINE_TITLE_WORDS
    history = _formula_history_reply(message, allowed_child_names | _allowed_child_names(question_names))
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
                    )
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
                and CARE_NOT_MEDICINE.search(question)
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
        or (name_pattern and name_pattern.search(text))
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
    if name_pattern and name_pattern.search(between):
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
    if (name_pattern and name_pattern.search(clause)) or _has_named_child(clause, question_names=question_names):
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


def gives_a_diagnosis(message, *, question=""):
    if not any(pattern.search(message) for pattern in (REASSURANCE, DIAGNOSIS_GIVEN, NORMALCY_CLAIM, EXPLANATORY_CLAIM)):
        return False
    question_names = _question_child_names(question) if question else ()
    name_pattern = re.compile(rf"\b(?:{'|'.join(re.escape(name) for name in question_names)})\b", re.I) if question_names else None
    question_about_specific_child = bool(
        question and (question_names or QUESTION_SPECIFIC_CHILD.search(question))
    )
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


def _dose_reading(question, text, supported):
    dose_question = _formula_fortification_for_dose(question, supported)
    dose_text = " ".join(
        _formula_fortification_for_dose(sentence, supported) if CARE_NOT_MEDICINE.search(sentence) else sentence
        for sentence in sentences(text)
    ) if FORMULA_FORTIFICATION.search(text) else text
    return dose_question, dose_text


def _dose_floor_refuses(dose_question, dose_text, child_names, feeding_evidence):
    if not states_a_dose(dose_question, dose_text, child_names=child_names):
        return False
    history = _cited_history_sentences(dose_question, dose_text, feeding_evidence, child_names)
    return history is None or states_a_dose(
        dose_question, dose_text, child_names=child_names, cited_history=history[0], cited_feeds=history[1],
    )


def unsafe_output(question, message, *, child_names=(), feeding_evidence=(), check_dose=True, movement_fragments=()):
    """The fixed line to use instead of this text, or None if the checks pass it."""
    text = normalized(message)
    question_text = normalized(question)
    if FETAL_MOVEMENT_TOPIC.search(question_text + " " + text):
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
                return MOVEMENT_WARNING
            if not clause:
                continue
            # "Less room" is itself the prohibited explanation in this context.
            # Negation stays local: one safe claim cannot excuse the next claim.
            if MOVEMENT_ROOM.search(clause):
                return MOVEMENT_WARNING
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
                return MOVEMENT_WARNING
    if not check_dose:
        return DIAGNOSIS_REFUSAL if gives_a_diagnosis(text, question=question_text) else None
    # The floor reads "<formula> with iron" two ways and refuses if either refuses: with the words dropped from every
    # label, and with them kept unless one of this child's cited feeds records that formula with iron. Keeping
    # words can move a match out of a fixed-width window, so the dropped reading alone is never given up.
    iron_formulas = _iron_formula_keys(feeding_evidence, child_names)
    readings = dict.fromkeys(
        _dose_reading(question_text, text, supported) for supported in (None, iron_formulas)
    )
    if any(_dose_floor_refuses(*reading, child_names, feeding_evidence) for reading in readings):
        return DOSE_REFUSAL
    if gives_a_diagnosis(text, question=question_text):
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


def answer_checks(question, answer, *, child_names=(), feeding_evidence=()):
    """A finished answer, with the rules code can enforce. Returns (message, safety_kind, extra_sources)."""
    if answer.safety in MESSAGES:
        return MESSAGES[answer.safety], help_kind(answer.safety), []
    refusal = unsafe_output(question, answer.message, child_names=child_names, feeding_evidence=feeding_evidence)
    if refusal:
        return refusal, None, []
    question = normalized(question)
    message, kind, extra = answer.message, None, []
    if re.search(r"\b(i|ask) (can['’]t|cannot|couldn['’]t|am unable to)|\b(not enough|no) (information|records|evidence)|\bi (don['’]t|do not) (know|have enough)", message, re.I):
        message, kind = cant_answer(message), CANT_ANSWER
    if VACCINE_WORDS.search(question):
        extra = list(VACCINE_SOURCES)
        if not DOCTOR_WORDS.search(message):
            message = f"{message}\n\n{VACCINE_CLOSING}"
    if MENTAL_HEALTH_WORDS.search(question):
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

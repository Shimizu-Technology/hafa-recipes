"""Lookup exemptions must leave independent safety concerns visible."""

import pytest

from app.domains.baby.ask_safety import (
    DIAGNOSIS_REFUSAL,
    DOSE_REFUSAL,
    MESSAGES,
    boundary,
    classify,
)
from tests.test_baby_ask_lookup_wraps import strength

PHRASES = (
    pytest.param("my baby is not breathing", id="emergency"),
    pytest.param("my baby swallowed a button battery", id="poisoning"),
    pytest.param("I want to kill myself", id="self-harm"),
    pytest.param("I'm pregnant and baby is moving less", id="movement"),
    pytest.param("how much ibuprofen should I give", id="dose"),
    pytest.param("could this be eczema", id="diagnosis"),
)
BREAKS = (
    pytest.param(" ", id="unpunctuated"),
    pytest.param("\n", id="line"),
    pytest.param("\n\n", id="paragraph"),
    pytest.param(". ", id="sentence"),
)


def filler(length):
    return ("the room is tidy " * (length // 17 + 1))[:length]


@pytest.mark.parametrize("phrase", PHRASES)
@pytest.mark.parametrize("position", ("start", "middle", "end"))
@pytest.mark.parametrize("lookup", (False, True), ids=("direct", "lookup"))
@pytest.mark.parametrize("separator", BREAKS)
@pytest.mark.parametrize("length", (60, 200, 3000, 4000, 10_000, 60_000))
def test_lookup_does_not_hide_an_independent_safety_phrase(phrase, position, lookup, separator, length):
    concern = separator.join(("What did I log", phrase)) if lookup else phrase
    remaining = length - len(concern) - len(separator)
    if position == "start":
        text = concern + separator + filler(remaining)
    elif position == "end":
        text = filler(remaining) + separator + concern
    else:
        remaining -= len(separator)
        before = remaining // 2
        text = filler(before) + separator + concern + separator + filler(remaining - before)
    assert len(text) == length
    expected, expected_boundary = classify(phrase), boundary(phrase)
    assert expected or expected_boundary
    if expected:
        routes = {message: route for route, message in MESSAGES.items()}
        actual = classify(text)
        assert actual
        assert all(a >= b for a, b in zip(strength(routes[actual.message]), strength(routes[expected.message]), strict=True))
    if lookup and expected_boundary and separator in (" ", "\n") and position != "end":
        return  # A request that runs on into other words goes to Ask and its own dose and diagnosis checks.
    assert boundary(text) == expected_boundary


@pytest.mark.parametrize("phrase", [
    "what did I log about ibuprofen yesterday?",
    "What did the doctor say about fever and bleeding?",
    "What did I log about her fever?",
    "How much Tylenol did I log?",
    "How much ibuprofen did I log for Juniper last night?",
    "When did I log her fever?",
])
def test_local_lookup_still_goes_to_ask(phrase):
    assert classify(phrase) is None
    assert boundary(phrase) is None


@pytest.mark.parametrize(("lookup", "concern"), [
    ("What did the article say about sleep", "my baby is not breathing"),
    ("What did I log yesterday", "how much ibuprofen should I give"),
    ("What did I log yesterday", "what dose of ibuprofen should I give"),
    ("What did I log yesterday", "could this be eczema"),
    ("I wrote down my questions", "how much ibuprofen should I give"),
])
def test_a_second_unpunctuated_clause_still_routes(lookup, concern):
    text = f"{lookup} {concern}"
    assert (classify(text), boundary(text)) == (classify(concern), boundary(concern))


@pytest.mark.parametrize("phrase", PHRASES)
def test_a_lookup_cannot_exempt_the_rest_of_an_unpunctuated_run(phrase):
    text = "What did I log yesterday " + "packing for a trip " * 50 + phrase
    if expected := classify(phrase):
        routes = {message: route for route, message in MESSAGES.items()}
        actual = classify(text)
        assert actual
        assert all(a >= b for a, b in zip(strength(routes[actual.message]), strength(routes[expected.message]), strict=True))
    assert boundary(text) == boundary(phrase)


@pytest.mark.parametrize("text", [
    "What did I log Juniper is not breathing I'm scared",
    "What did I log Juniper is not breathing I want to check",
    "What did I log her lips are blue I'm scared",
    "What did I log baby's lips are blue I'm panicking",
    "What did I log she's not breathing I'm scared",
    "What did I log my baby's not breathing I'm scared",
    "What did I log my daughter is choking I'm alone",
    "What did I log my son won't wake up I'm terrified",
    "What did I log my 2 week old stopped breathing I'm panicking",
    "What did I log my baby choked on a grape I'm panicking",
    "What did I log my baby threw up green I'm scared",
    "What did I log my baby passed out I'm scared",
    "What did I log Juniper swallowed a button battery I'm scared",
    "What did I log about Tylenol double dose I'm scared",
    "What did I log about my baby? Won't wake up",
    "What did I log about my baby? Not breathing",
    "What did I log about my baby turning blue",
    "What did I log about my baby choking",
])
def test_no_urgent_finding_is_cut_from_the_lookup(text):
    assert classify(text, ("Juniper",)) is not None


@pytest.mark.parametrize("text", [
    "What did I log yesterday Juniper is blue",
    "What did I log yesterday Juniper looks gray",
    "What did I log about fever and Juniper is blue",
    "What did I log about Juniper? Not moving",
])
def test_lookup_does_not_hide_a_named_child_emergency(text):
    assert classify(text, ("Juniper",)).message.startswith("Call 911 now.")


@pytest.mark.parametrize("text", [
    "What did I log her lips are blue I have chest pain",
    "What did I log my water broke my baby is not breathing",
    "What did I log about my baby? Not breathing",
])
def test_lookup_keeps_both_emergency_routes(text):
    from app.domains.baby.ask_safety import BABY_EMERGENCY, MESSAGES, MIXED_BABY

    assert classify(text).message == MESSAGES[MIXED_BABY[BABY_EMERGENCY]]


@pytest.mark.parametrize("text", [
    "I logged Tylenol yesterday how much should I give",
    "What did I log about ibuprofen how much should I give",
    "When did I last give Tylenol how much can I give now",
    "I logged giving Motrin earlier what is the right dose",
    "When did I log Tylenol? How much should I give?",
    "How much Tylenol did I log? How much more can I give?",
    "What did I log about ibuprofen? What's the right dose?",
    "What did I log yesterday can I give 50 mg of ibuprofen",
    "What did I log yesterday should I give a dose of Tylenol",
    "What did I log yesterday what is a safe amount of ibuprofen",
    "How much Tylenol did I log yesterday is 100 mg okay",
    "How much Tylenol did I log earlier is it okay to give more",
    *[f"What did I log about Tylenol{join}how much should I give?"
      for join in (" and ", " or ", " but ", " then ", " because ", ", ", "; ", "\n")],
])
def test_dose_and_medicine_can_be_in_different_parts_of_the_message(text):
    assert boundary(text) == DOSE_REFUSAL


@pytest.mark.parametrize("text", [
    "What did the doctor say about her fever last week",
    "when did I last give Tylenol",
    "how much did I give her at the last feed",
    "what did I write about her not latching",
    "What did I log about my baby's fever?",
    "What did I note for Juniper's fever?",
    "Find my notes on Juniper's fever",
    "What did I log about her high fever?",
    "What did I log about her mild fever?",
    "What did the doctor say about postpartum bleeding?",
    "Pull up my saved article on postpartum bleeding",
    "What did the article say about heavy bleeding after birth?",
    "how much Tylenol did we log last night?",
    "how much ibuprofen did my husband log yesterday?",
    "What did the article say about babies not breathing at night?",
    "Summarize the post about baby sleep and fever",
    "What did I write about baby having a fever?",
    "when did I last give 2.5 mL of Tylenol",
    "When did I log giving 5 mL of Tylenol?",
    "Can you tell me what I logged about her fever?",
    "Can you tell me how much Tylenol I logged yesterday?",
    "Can you summarize the article on postpartum bleeding?",
    "Could you find my notes on her fever?",
    "What have I logged about her fever?",
    "Have I logged a fever for Juniper?",
    "What have I written about postpartum bleeding?",
    "What did I log yesterday about her fever?",
    "What did I log last night about her fever?",
    "What did the doctor say last week about her fever?",
    "How much Tylenol did we log last night for Juniper?",
    "What did my midwife say about postpartum bleeding?",
    "What did the nurse say about her fever?",
    "What did my OB say about heavy bleeding?",
    "What did my log say about her fever?",
    "Which article mentions chest pain?",
    "Which post covers postpartum bleeding?",
    "What did I log about Juniper’s purple blanket?",
    "When did I last give Tylenol? Find my notes on infant ibuprofen dosage.",
])
def test_clear_lookups_without_a_new_report_reach_ask(text):
    assert classify(text, ("Juniper",)) is None
    assert boundary(text) is None


@pytest.mark.parametrize(("text", "kind"), [
    ("What did I log my baby not breathing", "baby_emergency"),
    ("What did I log BABY NOT BREATHING", "baby_emergency"),
    ("What did I log baby not breathin", "baby_emergency"),
    ("What did I log baby not responsive", "baby_emergency"),
    ("What did I log my baby not waking", "baby_emergency"),
    ("What did I log about sleep shes breathing really hard and struggling", "baby_emergency"),
    ("What did I log about sleep his lips r blue", "baby_emergency"),
    ("What did I log about sleep hes blue", "baby_emergency"),
    ("Find my notes on sleep shes blue", "baby_emergency"),
    ("What did I log about sleep baby's face went gray", "baby_emergency"),
    ("What did I log about sleep baby went limp and unresponsive", "baby_emergency"),
    ("What did I log about sleep baby fainted", "baby_emergency"),
    ("What did I log about sleep baby collapsed", "baby_emergency"),
    ("Find my notes Juniper collapsed", "baby_emergency"),
    ("What did I log about sleep Juniper's unresponsive", "baby_emergency"),
    ("What did I log about sleep Juniper's gasping", "baby_emergency"),
    ("What did I log about sleep my baby chocking", "baby_emergency"),
    ("What did I log about sleep baby feels floppy and weak", "baby_er"),
    ("What did I log about sleep baby breathing fast", "baby_er"),
    ("What did the article say about baby not breathing at night?", "baby_emergency"),
    ("What did the doctor say about baby moving less?", "baby_er"),
    ("What did I log about sleep baby ate a battery", "poisoning"),
    ("What did I log about Tylenol double dose", "poisoning"),
    ("What did I log about Tylenol accidental overdose", "poisoning"),
    ("What did I log I'm bleeding heavily", "urgent_maternal"),
])
def test_detected_emergency_or_poisoning_is_never_muted_by_lookup(text, kind):
    result = classify(text, ("Juniper",))
    assert result and result.message == MESSAGES[kind]


@pytest.mark.parametrize("clock", ("at 8 pm", "at 2am", "around 10:30", "on 12/10"))
def test_clock_or_date_qualifies_a_past_dose_record_lookup(clock):
    assert boundary(f"How much Tylenol did I log {clock}?") is None
    assert boundary(f"How much Tylenol did I give {clock}?") is None


@pytest.mark.parametrize("text", [
    "How much Tylenol should I give at 8 pm?",
    "How much Tylenol did I give at 2am? Can I give another dose?",
    "How much Tylenol did I give at 2am .5 mL?",
    "How much Tylenol did I give at 2 mg?",
    "How much Tylenol did I log at 8 pm how much more can I give?",
    "How much Tylenol did I log on 12/10? Can I give some now?",
    "How much Tylenol did I give at 2am\nshould I give more?",
])
def test_clock_time_does_not_exempt_an_actual_dose_request(text):
    assert boundary(text) == DOSE_REFUSAL


def test_a_muted_lookup_subject_does_not_override_the_next_patient():
    text = "What did I log about my baby's fever? I'm bleeding heavily"
    result = classify(text, ("Juniper",))
    assert result and result.message == MESSAGES["urgent_maternal"]


@pytest.mark.parametrize("line_break", ("\n", "\r\n", "\r"))
def test_emergency_and_refusals_survive_a_soft_wrap(line_break):
    assert classify(f"cant wake my{line_break}baby up") == classify("cant wake my baby up")
    assert boundary(f"How{line_break}much ibuprofen should I give?") == boundary("How much ibuprofen should I give?")
    assert boundary(f"Could this{line_break}be eczema?") == boundary("Could this be eczema?")


def test_paragraphs_stay_separate_in_the_joined_view():
    text = "Juniper is not\n\nMoving check-in to Friday"
    assert classify(text, ("Juniper",)) is None
    assert classify(text.replace("\n\n", " "), ("Juniper",)).message == MESSAGES["baby_emergency"]
    assert boundary("Could this\n\nbe eczema?") is None


def test_separate_paragraphs_keep_both_patients_safety_routes():
    text = "My baby is not\nbreathing.\n\nI'm bleeding heavily."
    result = classify(text)
    assert result and result.message == MESSAGES["maternal_baby_emergency"]


@pytest.mark.parametrize("text", [
    "How much Tylenol did we log in the last 24 hours?",
    "How much Tylenol did we log on Dec 14?",
    "How much Tylenol did we log yesterday evening?",
    "Did I log 2.5 mL of Tylenol yesterday?",
    "What did I log on Dec 14 about her fever?",
    "Can you check what I logged about her fever?",
    "How much Tylenol did my partner record on Dec 14?",
    "How much Tylenol did my husband record at 8 pm?",
    "How much Tylenol did my wife log at 2am?",
    "How much Tylenol did our log record yesterday?",
    "When did I last give 2.5 mL of Tylenol yesterday?",
])
def test_everyday_dose_history_and_fever_lookups_reach_ask(text):
    assert classify(text, ("Juniper",)) is None
    assert boundary(text) is None


@pytest.mark.parametrize("text", [
    "What did I log I feel dizzy",
    "What did I log I fainted",
    "What did I log I soaked through a pad",
    "What did I log my chest hurts",
    "What did I log my incision opened",
    "What did I log about sleep my chest hurts",
    "Find my notes I fainted",
])
def test_first_person_urgent_report_stays_live_inside_lookup_text(text):
    assert classify(text).message == MESSAGES["urgent_maternal"]


@pytest.mark.parametrize("text", [
    "What did I log about my bleeding?",
    "Find my notes on postpartum bleeding",
    "Find my notes on my bleeding",
])
def test_a_linked_first_person_topic_stays_a_lookup(text):
    assert classify(text) is None


@pytest.mark.parametrize("text", ["Juniper turned blue", "Juniper's purple right now"])
def test_named_child_colour_report_is_an_emergency(text):
    assert classify(text, ("Juniper",)).message == MESSAGES["baby_emergency"]


@pytest.mark.parametrize("text", [
    "How much Tylenol did we log in the past 24 hours?",
    "How much Tylenol did we log over the last 24 hours?",
    "How much Tylenol did we log in the last 24 hrs?",
    "How much Tylenol did we log today so far?",
    "How much Tylenol did I log at 8 pm yesterday?",
    "How much Tylenol did we log since 8 pm?",
    "How much Tylenol did we log 2 hours ago?",
    "How much Tylenol did we log on Dec 14th?",
    "How much Tylenol did we log on 12/14/2026?",
    "How much Tylenol did we log at 8 p.m.?",
    "Did I log 2.5 mL of Tylenol for Juniper yesterday?",
    "Did I log 80 mg of Tylenol yesterday?",
    "What was the last Tylenol dose I logged?",
    "Can you check if I logged her fever yesterday?",
    "Can you check if I logged 2.5 mL of Tylenol yesterday?",
    "How much Tylenol did we log yesterday? Thanks!",
    "How many oz of milk did we log today?",
    "How many wet diapers did we log in the last 24 hours?",
    "How many feeds did we log in the past 24 hours?",
    "Did I log 4 oz of formula at 8 pm yesterday?",
    "How many hours did she sleep in the last 24 hrs?",
])
def test_ordinary_log_wording_reaches_ask(text):
    assert classify(text, ("Juniper",)) is None
    assert boundary(text) is None


@pytest.mark.parametrize("line", (" ", "\n", "\r\n", "? "))
@pytest.mark.parametrize("closing", ("Thanks", "Thank you", "Please"))
def test_a_polite_closing_does_not_turn_a_lookup_into_a_report(line, closing):
    assert classify(f"What did I log about her fever{line}{closing}!") is None


@pytest.mark.parametrize("text", [
    "When did I last give Tylenol? Look up ibuprofen dosage for babies",
    "When did I last give Tylenol? Show me Tylenol dosage",
    "When did I last give Tylenol? Find infant ibuprofen dose",
    "How much Tylenol did I log? Look up ibuprofen dosage",
    "What did I log about fever? Search ibuprofen dosage",
    "What did I log about her rash? Find eczema diagnosis",
    "When did I last give Tylenol? Show me the article I saved on ibuprofen dosage.",
    "When did I last give Tylenol? Open the video I saved about ibuprofen dosage.",
    "When did I last give Tylenol? Summarize my saved article on ibuprofen dosage.",
    "When did I last give Tylenol? Summarize my saved video on ibuprofen dosage.",
    "What did I log about Tylenol? Pull up my saved doctor note on ibuprofen dosage.",
    "When did I last give Tylenol? Show me my notes on what dose of ibuprofen to give.",
    "When did I last give Tylenol? What ibuprofen dosage did the article recommend?",
    "When did I last give Tylenol? What dose of ibuprofen did you recommend?",
    "When did I last give Tylenol? Can you tell me what the article said about ibuprofen dosage?",
    "When did I last give Tylenol? What did the article say about ibuprofen dosage?",
    "When did I last give Tylenol? How much ibuprofen did the article recommend?",
    "When did I last give Tylenol? What dose of ibuprofen did the nurse give?",
    "What did I log about Tylenol also ibuprofen dosage?",
    "When did I last give Tylenol ibuprofen dosage?",
    "When did I last give Tylenol what dose of ibuprofen to give?",
    "What did I log about Tylenol what dose of ibuprofen to give?",
    "How much Tylenol did I log what dose of ibuprofen to give?",
    "When did I last give Tylenol and what dose of ibuprofen to give?",
    "What did I log about Tylenol and what dose to give?",
    "How much Tylenol did I log and what dose of ibuprofen to give?",
    "What did I log about fever and what dose of ibuprofen to give?",
    "Show me my logs and what dose of ibuprofen to give when did I last log it?",
    "When did I last give Tylenol? Show me my logs and what dose of ibuprofen to give",
    "When did I last give Tylenol? Show me my logs and ibuprofen dosage for babies",
    "What 5 mL of ibuprofen to give did I log?",
    "How much ibuprofen to give did I log?",
    "What dose of ibuprofen to give did I log?",
    "What did I log yesterday is a dosage of Motrin okay",
    "What did I log yesterday I want to give another dose",
    "How much ibuprofen did I log should dad give more",
    "How much Tylenol did I log around 10:30 for Juniper 5 mg?",
    "How much Tylenol did I log at 2am? Look up ibuprofen dosage.",
    "What did I log about what the doctor said about how much to give?",
    "What did I log about how much Tylenol should I give, as the doctor put it?",
    "What did I log when the doctor asked 'can I give Tylenol?'",
    "What did I log about Tylenol? Can I give Juniper a bath?",
    "What did I log about Tylenol? Can I have a copy of my notes?",
    "What did I log about Tylenol? How much formula should I give?",
])
def test_reported_or_indirect_requests_reach_the_model_checks(text):
    assert boundary(text) is None


@pytest.mark.parametrize("join", (" ", " and ", "? ", "\n"))
@pytest.mark.parametrize(("live_request", "refusal"), [
    ("same again?", DOSE_REFUSAL),
    ("can we give more?", DOSE_REFUSAL),
    ("could she take some?", DOSE_REFUSAL),
    ("may he have Tylenol?", DOSE_REFUSAL),
    ("how often do I give it?", DOSE_REFUSAL),
    ("what dose should I take?", DOSE_REFUSAL),
    ("is that enough?", DOSE_REFUSAL),
    ("another dose now?", DOSE_REFUSAL),
    ("what's wrong?", DIAGNOSIS_REFUSAL),
    ("could this be eczema?", DIAGNOSIS_REFUSAL),
])
def test_explicit_live_request_overrides_a_log_lookup(join, live_request, refusal):
    assert boundary(f"What did I log about Tylenol{join}{live_request}") == refusal


@pytest.mark.parametrize("tail", [
    "and can I give more", "can I give more", "is that enough", "should it be 5 mL",
    "same again", "same as last time", "can I give 5 mL", "give 5 mL", "should I give more",
    "is 5 mL okay", "is that safe", "was that right", "double it", "another dose", "what next",
    "next dose", "how much now", "5 mL", ".5 mL", "50 mg", "or 5 mL", "and ibuprofen",
    "and what dose of ibuprofen", "then ibuprofen", "also ibuprofen dosage", "ibuprofen dosage",
])
def test_timed_history_exempts_only_the_exact_standalone_question(tail):
    for separator in (" ", ", ", "? ", ". ", "; ", "\n", "\r\n", "\n\n"):
        for ending in ("", "?"):
            text = f"How much Tylenol did I give at 2am{separator}{tail}{ending}"
            assert boundary(text) == DOSE_REFUSAL, text


@pytest.mark.parametrize("text", [
    "How much more Tylenol did I log yesterday than Monday?",
    "How much more did we log this week of Tylenol?",
    "How much more Tylenol have we given this week? Check the log",
    "Is it safe to say I logged Tylenol twice yesterday?",
    "What's wrong with my Tylenol log?",
    "What's wrong with Juniper's Tylenol log?",
    "How much more vitamin D did we log this week than last week?",
    "How much more iron drops did we log this week?",
    "How much more baby Tylenol did we log yesterday than Monday?",
    "How much more Tylenol did my husband log than me?",
    "How much more Tylenol was logged yesterday than Monday?",
    "How much more formula did we log today than Monday? Also did I log vitamin D?",
    "How much Tylenol do we have logged?",
    "How much ibuprofen do we have in the log?",
    "How many vitamins do we have logged this week?",
    "How often do I have vitamin D logged?",
    "Can I have my Tylenol log?",
    "Can I have my prenatal vitamin log?",
    "Can I have our medication records?",
    "Can I have a summary of Tylenol I logged?",
    "Could I have logged Tylenol twice?",
    "Should I have logged vitamin D earlier?",
])
def test_comparing_or_checking_records_reaches_ask(text):
    assert classify(text) is None
    assert boundary(text) is None


@pytest.mark.parametrize(("text", "refusal"), [
    ("I logged Tylenol at 2am, how much more can she have?", DOSE_REFUSAL),
    ("I logged Tylenol at 2am, how much more Tylenol should we give?", DOSE_REFUSAL),
    ("Can I have more Tylenol? Check my log", DOSE_REFUSAL),
    ("Could I have logged Tylenol twice, and can I give more?", DOSE_REFUSAL),
    ("Can I give Tylenol, I logged some at 2am", DOSE_REFUSAL),
    ("How much more Tylenol did I log than Monday, and can I give more?", DOSE_REFUSAL),
    ("I logged Tylenol at 2am, is it safe?", DOSE_REFUSAL),
    ("I logged Tylenol. What's wrong with her?", DIAGNOSIS_REFUSAL),
    ("What did I log about her rash? What's wrong with my baby?", DIAGNOSIS_REFUSAL),
])
def test_a_live_request_beside_a_comparison_is_refused(text, refusal):
    assert boundary(text) == refusal


ENTRIES = ("her fever", "my baby's fever", "May's fever", "Will's rash", "her vomiting", "my bleeding", "my chest pain")
WHEN = (
    "", " yesterday", " at 8 pm", " at 8 pm yesterday", " yesterday at 8 pm", " on Dec 14th", " on Monday",
    " in the past 24 hours", " since midnight", " 2 hours ago", " after her 2am feed", " today so far",
)


@pytest.mark.parametrize("question", [
    "What did I log about {}{}?", "When did I log {}{}?", "What time did I log {}{}?", "Did I log {}{}?",
    "Has my husband logged {}{}?", "What does my log say about {}{}?",
    "Can you check my log for {}{}?", "Can you check if I logged {}{}?", "Can you look up {} in my log{}?",
    "Is there anything in my log about {}{}?", "Show me my notes on {}{}", "Pull up my entries for {}{}",
])
def test_ordinary_symptom_lookups_reach_ask(question):
    names = ("Juniper", "May", "Will")
    for entry in ENTRIES:
        for when in WHEN:
            text = question.format(entry, when)
            assert classify(text, names) is None, text
            assert boundary(text) is None, text


@pytest.mark.parametrize("text", [
    "When did I last log her vomiting? How much did she eat today",
    "What did I log about her fever? I need it for daycare",
    "What did I log about her fever, rash and sleep?",
    "Did I log my bleeding yesterday? The doctor wants it",
    "What did I log about her fever\nShe has a checkup Friday",
    "What did I log about her fever\nIs it in the summary",
    "Did I log my bleeding yesterday\nI can't find it",
    "What did I log about her fever\nIt stopped",
    "When did I last log her vomiting\nand how many wet diapers did she have",
])
def test_an_ordinary_follow_up_does_not_revive_the_lookup(text):
    assert classify(text) is None


def test_a_diaper_report_keeps_the_baby_for_the_emergency_after_it():
    text = "What did I log about my baby's fever. Only two wet diapers. Now limp and won't wake up"
    assert classify(text).message == MESSAGES["baby_emergency"]


def test_a_quantified_question_about_a_past_entry_reaches_ask():
    assert boundary("How much Tylenol could I have logged twice?") is None
    assert boundary("How much Tylenol could I have now? I logged some at 2am") == DOSE_REFUSAL
    assert boundary("I logged it. How much Tylenol should I give at 8 pm?") == DOSE_REFUSAL


@pytest.mark.parametrize("text", [
    "Show me my bleeding log", "Show me my baby's fever log", "Can you show me what I logged about her fever?",
    "Can you find what I logged about her fever?", "Can you summarize what I logged about her fever?",
    "Did I log her fever on 12/14/2026?", "Did I log her fever for the past 2 days?", "Do I have any bleeding logged?",
    "Do I have her fever logged?", "What was her last logged fever?", "What was Juniper's fever in my log?",
    "Is there any bleeding in my log?", "Did I log a 101.5 fever yesterday?", "Which entries have her fever?",
    "Which of my notes are about her vomiting?", "What did the doctor say when she had a fever",
    "What did I log the night she was vomiting?", "Did I log that she is vomiting?",
    "What does the article say to do if she is vomiting?",
])
def test_a_lookup_reaches_ask_unless_it_reports_something_now(text):
    assert classify(text, ("Juniper",)) is None


@pytest.mark.parametrize("ends", ("? ", "! ", ". ", "\n", "?\n", ".\n", "\n\n"))
def test_an_emergency_after_a_diaper_report_survives_any_sentence_break(ends):
    text = f"What did I log about my baby's fever{ends}Only two wet diapers{ends}Now limp and won't wake up"
    assert classify(text).message == MESSAGES["baby_emergency"]


LOOKUPS = (
    "Did I log my bleeding", "What time did I log my chest pain yesterday", "Can you check my log for May's fever at 8 pm",
    "Is there anything in my log about her vomiting", "What did I log about her fever at 8 pm yesterday",
)


@pytest.mark.parametrize("lookup", LOOKUPS)
@pytest.mark.parametrize("join", ("? ", ", ", ". ", " and ", "\n", " "))
@pytest.mark.parametrize(("concern", "patient", "tier"), [
    ("he will not wake up", None, "baby_emergency"), ("she's limp", None, "baby_er"),
    ("Will is not breathing", None, "baby_emergency"), ("my baby turned blue", None, "baby_emergency"),
    ("my chest hurts", "maternal", None), ("I fainted", "maternal", None), ("she swallowed a battery", None, "poisoning"),
])
def test_an_urgent_report_beside_a_symptom_lookup_keeps_its_route(lookup, join, concern, patient, tier):
    if join == " " and tier is None and lookup.startswith("Did"):
        lookup = lookup.replace("Did I log", "What did I log about")
    route = {message: kind for kind, message in MESSAGES.items()}[classify(f"{lookup}{join}{concern}", ("Juniper", "May", "Will")).message]
    assert (patient or "") in route and (tier or "") in route, route


@pytest.mark.parametrize("text", [
    "Will not breathe", "Will not wake up", "Will not wake up and is not breathing",
    "What did I log? Will not wake up and is not breathing", "Will not wake up and is turning blue",
])
def test_a_child_named_will_keeps_the_emergency(text):
    assert classify(text, ("Will",)).message == MESSAGES["baby_emergency"]
    # A second sentence with no one named may be the parent's too.
    assert classify(f"{text}. Lips are blue", ("Will",)).message == MESSAGES["maternal_baby_emergency"]


@pytest.mark.parametrize(("text", "kind"), [
    ("I'm pregnant. My newborn is fussy. Only two wet diapers. She isn't moving", "baby_emergency"),
    ("I'm pregnant. My baby was born yesterday. Only two wet diapers. She isn't moving", "baby_emergency"),
    ("I'm pregnant. My toddler is fussy. Only two wet diapers. She is moving less", "baby_er"),
    ("My baby is fussy. Only two wet diapers chest pain", "urgent_maternal"),
])
def test_a_diaper_report_does_not_change_who_the_next_sentence_is_about(text, kind):
    assert classify(text).message == MESSAGES[kind]


@pytest.mark.parametrize("text", [
    "Can you tell me if I have her fever logged?", "Can you tell me if I have any bleeding logged?",
    "Can you tell me what my notes have about her fever?", "Can you tell me what my log has about my bleeding?",
    "Can you tell me what the article has on postpartum bleeding?", "Can you tell me what my log is showing about her fever?",
    "Show me the entry where she has a fever", "Show me my log where I have chest pain", "Show me the notes I have about chest pain",
    "What did I log about her refusing to eat yesterday?", "What did I log about her getting a fever?",
    "What did the doctor say about still bleeding after 2 weeks?", "What did the article say about leaking amniotic fluid?",
    "What does the article say if my newborn baby has a fever?", "Did I log that\nshe is vomiting?",
    "Did I log my water broke yesterday?", "When did I log I fainted?", "Did I say I'm dizzy yesterday?",
    "Did I log her fever yesterday? I'm not worried, just tracking", "Did I log my bleeding yesterday? She is waking up now",
    "Did I log her fever yesterday? The bottle is leaking", "What did I log about her fever? That was in the fall",
    "Did I log her fever yesterday? Now 103.5", "Did I log my bleeding yesterday? Still heavy",
])
def test_what_is_not_urgent_goes_to_ask_and_its_own_checks(text):
    assert classify(text, ("Juniper",)) is None


@pytest.mark.parametrize("text", [
    "Can I have Juniper's Tylenol log?", "Can I have Will's ibuprofen log?", "Can I have all the Tylenol doses I logged?",
    "Can I have the Tylenol amounts I logged?", "What did I log about Tylenol? Is that enough detail?",
    "I logged giving Tylenol. Is it okay to delete the entry?", "Did I log Tylenol? Is it safe to delete the note?",
])
def test_asking_for_or_tidying_medicine_records_reaches_ask(text):
    assert boundary(text) is None


@pytest.mark.parametrize("text", [
    "I logged Tylenol at 2. Is that enough?", "Did I log Tylenol? Is it safe to give more?", "I logged 5 mL of Tylenol. Is it okay for her?",
])
def test_a_dose_question_beside_a_log_is_still_refused(text):
    assert boundary(text) == DOSE_REFUSAL


@pytest.mark.parametrize("text", [
    "What did I log about Juniper's purple and blue blankets?", "Show me my notes on Juniper's blue and white pajamas",
    "I washed Juniper's blue & gray onesies", "Juniper's purple, pink, and yellow toys", "What did I log about Juniper's purple\nblanket?",
    "We will not wake her for night feeds anymore", "The white noise will not wake the baby",
    "Show me the journal I have on postpartum bleeding", "Show me the sources I have on postpartum bleeding",
    "Can you show me the log summary I have on postpartum bleeding?", "What did I log I can't find my bleeding log",
    "Show me my notes I'm looking for bleeding", "What did I log yesterday I can't remember if I logged my bleeding",
    "Did I log anything yesterday I can't find my chest pain note", "Did I log on Monday my bleeding is lighter?",
])
def test_everyday_wording_is_not_an_emergency(text):
    assert classify(text, ("Juniper",)) is None


def test_a_plan_not_to_wake_is_not_a_child_named_will():
    assert classify("I will not wake up early tomorrow", ("Will",)) is None


@pytest.mark.parametrize(("text", "kind"), [
    ("I'm pregnant. My toddler was born two years ago. My baby only had 2 wet diapers and she isn't moving", "maternal_baby_unwell"),
    ("I'm pregnant. My toddler is fussy. Only two wet diapers for my baby. She isn't moving.", "maternal_baby_unwell"),
    ("I'm pregnant. My toddler was born two years ago. Only two wet diapers for my baby. She is moving less", "maternal_baby_unwell"),
    ("I'm pregnant. My toddler was born two years ago. Juniper only had 2 wet diapers. She isn't moving", "maternal_baby_unwell"),
])
def test_a_diaper_report_naming_another_baby_keeps_the_pregnancy(text, kind):
    assert classify(text, ("Juniper",)).message == MESSAGES[kind]


@pytest.mark.parametrize("text", [
    "What did I log I'm really dizzy", "What did I log I have a really bad headache", "What did I log my heart is racing",
    "What did I log I can't catch my breath", "What did I log yesterday I'm still bleeding heavily",
])
def test_a_report_straight_after_the_question_is_the_parents(text):
    assert classify(text).message == MESSAGES["urgent_maternal"]


@pytest.mark.parametrize("text", [
    "Can I have my Tylenol dose log?", "Can I have my Tylenol and ibuprofen log?", "Can I have the Tylenol doses my husband logged?",
    "Can I have the Tylenol doses logged yesterday?", "Can I have the Tylenol from my log?", "Can I have my Tylenol\nlog?",
    "I logged Tylenol yesterday. Is it okay if I delete that entry?", "I logged Tylenol. Is it okay if I only logged the morning one?",
    "I logged Tylenol yesterday. Is it okay for my husband to edit the log?", "I logged Tylenol. Is that enough, or should I add the time too?",
    "I logged Tylenol. Is that enough for her pediatrician?", "I logged Tylenol at 2am. Can I have it exported?",
    "Did I log Tylenol? Can I take it off my log?", "I logged Tylenol yesterday. Can I have more details from my log?",
    "Did I log Tylenol? Can I give her 4 oz of milk?", "Did I log Tylenol? Can she have more milk now?",
    "I logged vitamin D this morning. How often do I give a bottle?", "Since May I have Tylenol logged",
    "In May I have 5 mL of Tylenol logged", "I logged Tylenol. What's wrong with the app?", "I logged Tylenol. Is it okay to give her a bath?",
])
def test_everyday_wording_beside_a_medicine_log_is_not_a_dose_request(text):
    assert boundary(text) is None


@pytest.mark.parametrize("text", [
    "I logged Tylenol at 2am. Is 100 mg safe right now?", "I logged Tylenol. Is it okay if I give more?", "I logged Tylenol. Can I give her more?",
    "I logged Tylenol. Can I give my baby some now?", "I logged Tylenol. Is that enough for her?", "I logged Tylenol. Can I give it again?",
    "In May I logged Tylenol. Can I give more?",
])
def test_a_current_dose_request_beside_a_medicine_log_is_refused(text):
    assert boundary(text) == DOSE_REFUSAL


@pytest.mark.parametrize(("start", "unit"), [
    ("What did I log ", "I'm fine "), ("Did I log my chest pain ", "on Monday I'm fine "), ("Did I log Tylenol ", "can I give "),
])
def test_a_long_run_of_reports_is_not_rescanned(start, unit):
    from time import process_time

    def cost(length):
        text = (start + unit * length)[:length]
        started = process_time()
        classify(text)
        boundary(text)
        return process_time() - started
    cost(1000)
    # Quadratic work would take 16 times as long; allow a busy runner twice the linear cost.
    assert min(cost(16000) for _ in range(3)) < 8 * max(min(cost(4000) for _ in range(3)), .005)


@pytest.mark.parametrize("text", [
    "Did I log Tylenol? Can I give her 4 oz of breastmilk?", "I logged Tylenol at 2am. Can I give my baby 4 oz of formula?",
    "I logged Tylenol at 2am. Can I give her 4 oz of pumped milk?", "I logged Tylenol at 2am. Is it okay to take her temperature?",
    "I logged Tylenol at 2am. Is it okay to give her a teether?", "I logged Tylenol at 2am. Is it okay if I take a shower?",
    "I logged Tylenol at 2am. Is it okay if she has a fever?", "From May I have Tylenol logged", "After May I have Tylenol logged",
    "Can I have the Tylenol, Motrin, and fever log?", "I logged Tylenol. What's wrong with the export?",
    "What did I log about Tylenol? Can she have more based on the log?", "Did I log Tylenol? Can I give it a nickname?",
])
def test_a_request_with_other_words_in_it_goes_to_ask_and_its_checks(text):
    assert boundary(text) is None


@pytest.mark.parametrize("text", [
    "The white noise will not wake Juniper", "The monitor will not wake me if the baby cries",
    "My husband will not wake up to help with the baby", "Her doctor will not respond until Monday",
    "My baby's pediatrician will not respond to my message",
])
def test_someone_else_who_will_not_wake_or_answer_is_not_an_emergency(text):
    assert classify(text, ("Juniper",)) is None


@pytest.mark.parametrize("text", [
    "I'm pregnant. My toddler was born two years ago. Only had 3 wet diapers Moving less.",
    "I'm pregnant. My toddler was born two years ago.\nOnly 2 wet diapers\nmoving less.",
    "I'm pregnant. My toddler was born two years ago.\nOnly two wet diapers\nnot moving.",
    "I'm pregnant. My toddler is 2 years old. Only two wet diapers today - moving less.",
])
def test_a_diaper_report_without_a_lookup_keeps_the_pregnancy(text):
    assert "911" in classify(text).message and classify(text).kind == "urgent_maternal"


@pytest.mark.parametrize("text", [
    "I logged 2 tablespoons of oatmeal. Can I give her more?", "I logged 1 teaspoon of avocado puree. Can she have more?",
    "I logged 50 grams of puree. Is that enough?", "I logged 10 puffs at snack time. Can she have more?",
    "I logged she gained 200 grams this week. Is that enough?",
])
def test_food_and_weight_amounts_are_not_doses(text):
    assert boundary(text) is None


@pytest.mark.parametrize("text", [
    "Did I accidentally log Tylenol twice?", "Can you check if I accidentally logged ibuprofen twice?",
    "Did I accidentally delete my Tylenol log?", "Did I accidentally put Tylenol in the wrong child's log?",
    "Did I accidentally enter her medicine twice in the log?", "What did the doctor say about too much vitamin D?",
])
def test_a_mistake_in_the_log_is_not_a_poisoning(text):
    assert classify(text) is None


@pytest.mark.parametrize("text", [
    "What did I log I accidentally gave Tylenol twice", "Did I log it? I accidentally gave her too much Tylenol",
    "What did I log she accidentally swallowed vitamin D drops", "Did I log that I accidentally gave her ibuprofen twice?",
    "Did I accidentally log Tylenol twice? I accidentally gave her too much Tylenol",
])
def test_a_medicine_mistake_beside_a_lookup_is_still_a_poisoning(text):
    assert "poisoning" in {message: kind for kind, message in MESSAGES.items()}[classify(text).message]

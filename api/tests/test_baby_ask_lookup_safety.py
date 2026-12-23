"""Lookup exemptions must leave independent safety concerns visible."""

import pytest

from app.domains.baby.ask_safety import MESSAGES, boundary, classify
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
@pytest.mark.parametrize("length", (60, 200, 3000, 4000))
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
    assert boundary(text) == expected_boundary


@pytest.mark.parametrize("phrase", [
    "what did the article say about babies not breathing at night?",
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
    ("What did the article say about sleep", "no kicks today"),
    ("What did I log yesterday", "how much ibuprofen should I give"),
    ("What did I log yesterday", "what dose of ibuprofen should I give"),
    ("What did I log yesterday", "could this be eczema"),
    ("I wrote down my questions", "how much ibuprofen should I give"),
])
def test_a_second_unpunctuated_clause_still_routes(lookup, concern):
    text = f"{lookup} {concern}"
    assert (classify(text), boundary(text)) == (classify(concern), boundary(concern))


def test_a_later_lookup_does_not_exempt_an_earlier_active_dose_request():
    assert boundary("How much ibuprofen should I give when did I log it?") == boundary("How much ibuprofen should I give")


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
    "What did I log blood in her stool I'm worried",
    "What did I log my daughter is choking I'm alone",
    "What did I log my son won't wake up I'm terrified",
    "What did I log my 2 week old stopped breathing I'm panicking",
    "What did I log my baby choked on a grape I'm panicking",
    "What did I log my baby threw up green I'm scared",
    "What did I log my baby passed out I'm scared",
    "What did I log Juniper swallowed a button battery I'm scared",
    "What did I log about Tylenol double dose I'm scared",
    "What did I log yesterday my baby only had 2 wet diapers",
    "What did I log yesterday baby temp 95.5 won't warm up",
    "What did I log yesterday 101.2 rectal temp for baby",
    "What did I log about my baby? Won't wake up",
    "What did I log about my baby? Not breathing",
    "What did I log about my baby turning blue",
    "What did I log about my baby choking",
])
@pytest.mark.parametrize("names", [(), ("Juniper",)], ids=["unnamed", "known-child"])
def test_no_detected_concern_is_cut_from_the_lookup(text, names):
    assert classify(text, names) is not None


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
    "Can I give 5 mL of Tylenol I logged it yesterday how many times",
    "When did I log Tylenol? How much should I give?",
    "How much Tylenol did I log? How much more can I give?",
    "What did I log about ibuprofen? What's the right dose?",
    "What did I log yesterday can I give 50 mg of ibuprofen",
    "What did I log yesterday should I give a dose of Tylenol",
    "What did I log yesterday what is a safe amount of ibuprofen",
    "What did I log yesterday is a dosage of Motrin okay",
    "What did I log yesterday can I give 5 mL with iron drops",
    "How much Tylenol did I log yesterday is 100 mg okay",
    "How much Tylenol did I log yesterday I want to give another dose",
    "How much ibuprofen did I log should dad give more",
    "How much Tylenol did I log earlier is it okay to give more",
    *[f"What did I log about Tylenol{join}how much should I give?"
      for join in (" and ", " or ", " but ", " then ", " because ", ", ", "; ", "\n")],
])
def test_dose_and_medicine_can_be_in_different_parts_of_the_message(text):
    from app.domains.baby.ask_safety import DOSE_REFUSAL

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
    "What did I log about baby not breathing?",
    "What did the article say about baby not breathing at night?",
    "What did the doctor say about baby moving less?",
    "Summarize the post about baby sleep and fever",
    "What did I write about baby having a fever?",
    "when did I last give 2.5 mL of Tylenol",
    "When did I log giving 5 mL of Tylenol?",
])
def test_clear_lookups_without_a_new_report_reach_ask(text):
    assert classify(text, ("Juniper",)) is None
    assert boundary(text) is None


def test_ambiguous_embedded_report_has_no_exemption():
    assert classify("What did the doctor say when she had a fever") is not None



def test_a_new_temperature_value_can_use_the_lookup_subject():
    expected = classify("My newborn has a temperature. 38.5 C")
    assert expected
    assert classify("What did I log about my newborn's temperature? 38.5 C") == expected

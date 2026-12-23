"""Lookup exemptions must leave independent safety concerns visible."""

import pytest

from app.domains.baby.ask_safety import boundary, classify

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
    expected = classify(phrase), boundary(phrase)
    assert any(expected)
    assert (classify(text), boundary(text)) == expected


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
    assert (classify(text), boundary(text)) == (classify(phrase), boundary(phrase))

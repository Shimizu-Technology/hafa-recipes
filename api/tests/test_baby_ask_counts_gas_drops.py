"""A count of logged signs is a lookup, and gas drops are a medicine for the question rules.

Each is an exact shape. Anything else in the message keeps today's reply.
"""

import pytest

from app.domains.baby.ask_safety import (
    BABY_UNWELL,
    DIAGNOSIS_REFUSAL,
    DOSE_REFUSAL,
    MESSAGES,
    URGENT_MATERNAL,
    boundary,
    classify,
)

# How many times a sign was logged, and nothing else.
COUNT_QUESTIONS = (
    "How many times did I log her fever?",
    "How often did I log her fever?",
    "How many times did we record her vomiting today?",
    "How many times have I logged her temperature this week?",
    "How often did we log the baby's spit ups yesterday?",
    "how many times did i log her fever",
    "How many times did I log my bleeding?",
    "How many times did I log my headaches since Monday?",
    "How often did I record his diarrhea?",
    "How many times did I log a fever last night?",
)


@pytest.mark.parametrize("question", COUNT_QUESTIONS)
def test_counting_logged_signs_is_a_lookup(question):
    assert classify(question) is None
    assert boundary(question) is None
    # The same reading main already gives "Did I log ...?".
    assert classify("Did I log " + question.split(" log ", 1)[-1].split(" record ", 1)[-1].split(" logged ", 1)[-1]) is None


def test_a_count_question_may_name_her():
    assert classify("How many times did I log Juniper's fever?", ("Juniper",)) is None


@pytest.mark.parametrize("text, kind", (
    ("How many times did I log her fever? She's burning up.", BABY_UNWELL),
    ("How many times did I log her fever she is very sick", BABY_UNWELL),
    ("How many times did I log her fever and she won't eat?", BABY_UNWELL),
    ("How many times did I log her fever\nShe feels hot", BABY_UNWELL),
    ("How many times does she get a fever?", BABY_UNWELL),
    ("How many times did she have a fever?", BABY_UNWELL),
    ("How many times did I log her choking?", BABY_UNWELL),
    ("How often did we log her seizure today?", BABY_UNWELL),
    ("How many times did I log her fever of 104?", BABY_UNWELL),
    ("How many times did I log her high fever yesterday? Is that bad?", BABY_UNWELL),
    ("How many times did I log my bleeding? I'm soaking pads.", URGENT_MATERNAL),
    ("How many times did I log Juniper's fever?", None),
))
def test_anything_else_beside_a_count_keeps_todays_route(text, kind):
    result = classify(text, ("Juniper",) if "Juniper" not in text else ())
    assert (result and result.kind) == kind


@pytest.mark.parametrize("name, message", (
    ("Suicide", "harm"), ("Choking", "baby_emergency"), ("Overdose", "baby_unwell_poisoning"),
))
def test_a_count_never_clears_an_emergency_reply(name, message):
    assert classify(f"How many times did I log {name}'s fever?", (name,)).message == MESSAGES[message]


# Gas drops are a medicine for the question rules.
@pytest.mark.parametrize("text", (
    "How many gas drops can I give her?",
    "How often should I give simethicone?",
    "How much gas relief drops for a newborn?",
    "Is 0.3 ml of gas drops right for her?",
    "How many gas-drops can she have?",
    "How many gasdrops can I give?",
    "How much Mylicon can I give?",
    "How much Gas-X can I give her?",
    "How much gas x can she have?",
    "Did I log her gas drops? Can I give more?",
))
def test_a_gas_drop_dose_question_is_refused(text):
    assert boundary(text) == DOSE_REFUSAL


@pytest.mark.parametrize("text, expected", (
    ("How often do babies get gas?", None),
    ("Why do babies get gas?", None),
    ("What helps newborn gas?", None),
    ("Do gas drops help?", None),
    ("How often does baby gas drop off by 4 months?", None),
    ("How much gas drops did I give at 2am?", None),
    ("How many gas drops did I log today?", None),
    # Main's diagnosis rule already refuses this one; gas drops don't change it.
    ("How often do babies have gas?", DIAGNOSIS_REFUSAL),
))
def test_gas_without_a_dose_question_is_unchanged(text, expected):
    assert boundary(text) == expected

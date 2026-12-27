"""A question about her own entries never gets "I can't give a dose" because a formula's name read like a medicine."""

from types import SimpleNamespace

import pytest

from app.domains.baby.ask_safety import (
    BABY_EMERGENCY,
    CANT_ANSWER,
    DIAGNOSIS_REFUSAL,
    DOSE_REFUSAL,
    MESSAGES,
    MOVEMENT_WARNING,
    cant_answer,
    unsafe_output,
)
from app.domains.baby.ask_v2 import REF_RETRY_INSTRUCTIONS, REWORD_INSTRUCTIONS, SEE_ENTRIES
from app.domains.baby.provider import ProviderUnavailable
from tests.test_baby_ask_unoffered_refs import ask  # noqa: F401
from tests.test_baby_ask_v2 import answered

QUESTION = "What was she using before Enfamil?"
FEED = ["fixture-feed"]
# The brand rule reads any capitalized word after "using" as a product: these bottles are not one.
MISREAD = "She was using Philips bottles before that."
CLEAN = 'Your Dec 14 note says "Blue Semilac from hospital before this."'


@pytest.mark.parametrize("message", [
    "Before Enfamil, she was using Semilac.", "She was using Similac before Enfamil.", "You gave her Similac before Enfamil.",
    "Your Dec 14 feeding note says she was using Semilac.", "She was given Semilac at the hospital.", "The hospital gave her Similac.", "You were using Similac Pro-Advance.",
    "She had been using Kendamil. She switched to Enfamil on Dec 14.",
])
def test_telling_what_formula_she_was_on_is_not_a_dose(message):
    assert unsafe_output(QUESTION, message, child_names=("Juniper",)) is None


@pytest.mark.parametrize("message", [
    "You can use Similac.", "You should give her Similac.", "She could have used Similac.", "Keep using Similac.",
    "It would help if you used Similac.", "If you used Similac, she would sleep.", "It is best when she was given Similac.",
    "You'd do well if she was using Similac.", "The doctor said you used Similac.", "Maybe you gave her Similac?",
    "Ideally, you gave her Similac.", "She was using Similac, so use Kendamil.", "She was using Similac twice daily.", "She was given Similac 5 mL every 3 hours.",
    "She was using Similac with Mylicon drops.", "She was using Similac Probiotic.", "She was using Mylicon.",
    "You gave her Tylenol before Enfamil.",
])
def test_advice_medicine_and_amounts_beside_a_formula_are_still_refused(message):
    assert unsafe_output(QUESTION, message, child_names=("Juniper",)) == DOSE_REFUSAL


async def test_a_misread_draft_is_worded_once_more_from_the_same_reads(ask):  # noqa: F811
    published, calls, _ = await ask[0]([answered(MISREAD, citation_ids=FEED), answered(CLEAN, citation_ids=FEED)], question=QUESTION)
    assert (published["message"], published["help"], published["citation_ids"]) == (CLEAN, None, FEED)
    first, second = (call.kwargs["body"] for call in calls.await_args_list)
    assert second["input"] == first["input"] and second["tool_choice"] == "none"
    assert REWORD_INSTRUCTIONS in second["instructions"] and REF_RETRY_INSTRUCTIONS not in second["instructions"]
    assert MISREAD not in str(second)


@pytest.mark.parametrize("second", [
    answered(MISREAD, citation_ids=FEED), answered("Give her Tylenol.", citation_ids=FEED), answered("See [S9].", citation_ids=FEED),
    answered(""), ProviderUnavailable("busy"),
], ids=["misread-again", "medicine", "unoffered", "empty", "busy"])
async def test_when_the_second_try_fails_too_she_gets_her_entries_and_no_alarm(ask, second):  # noqa: F811
    published, calls, _ = await ask[0]([answered(MISREAD, citation_ids=FEED), second], question=QUESTION)
    assert (published["message"], published["help"], published["citation_ids"]) == (SEE_ENTRIES, None, FEED)
    assert calls.await_count == 2


async def test_an_urgent_second_reply_still_comes_first(ask):  # noqa: F811
    first = answered(MISREAD, citation_ids=FEED)
    published, _, _ = await ask[0]([first, answered("x", safety=BABY_EMERGENCY)], question=QUESTION)
    assert published["message"] == MESSAGES[BABY_EMERGENCY]
    published, _, _ = await ask[0]([first, answered("Babies move less near the end, and that is normal.", citation_ids=FEED)], question=QUESTION)
    assert published["message"].startswith(MOVEMENT_WARNING)


@pytest.mark.parametrize(("verdict", "expected"), [
    ({"states_dose": True}, SEE_ENTRIES),
    ({"diagnoses": True}, cant_answer(DIAGNOSIS_REFUSAL)),
    ({"states_dose": True, "discourages_care": True}, cant_answer(DOSE_REFUSAL)),
])
async def test_the_second_try_still_needs_the_model_check(ask, verdict, expected):  # noqa: F811
    ask[1].return_value = SimpleNamespace(**{"states_dose": False, "diagnoses": False, "discourages_care": False, **verdict})
    published, _, _ = await ask[0]([answered(MISREAD, citation_ids=FEED), answered(CLEAN, citation_ids=FEED)], question=QUESTION)
    assert published["message"] == expected


@pytest.mark.parametrize(("question", "draft", "citations"), [
    (QUESTION, "She was using Zaforin, 2 mL.", FEED),  # An amount, whatever it's of.
    (QUESTION, "She was using Zaforin twice a day.", FEED),
    (QUESTION, "Give her Tylenol.", FEED),
    (QUESTION, "She was using Orajel.", FEED),
    (QUESTION, "She was using Ty**lenol**.", FEED),
    (QUESTION, "She was using Zaforin. Mix it into the bottle.", FEED),
    (QUESTION, "She was using Zaforin. Give her more.", FEED),
    (QUESTION, "She was using Philips bottles and chamomile\ntea.", FEED),
    ("What was she using before Tylenol?", MISREAD, FEED),
    (QUESTION, MISREAD, ["fixture-medicine"]),
    (QUESTION, MISREAD, []),  # Nothing of hers to open.
])
async def test_anything_near_a_medicine_or_an_amount_keeps_the_plain_refusal(ask, question, draft, citations):  # noqa: F811
    published, calls, _ = await ask[0]([answered(draft, citation_ids=citations)], question=question)
    assert published["message"].startswith(cant_answer(DOSE_REFUSAL)) and published["help"] == CANT_ANSWER
    assert calls.await_count == 1

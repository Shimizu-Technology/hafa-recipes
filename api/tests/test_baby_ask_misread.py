"""A question about her own entries never gets "I can't give a dose" because a formula's name read like a medicine."""

from types import SimpleNamespace

import pytest

from app.domains.baby import ask_timing
from app.domains.baby.ask_format import CAVEAT
from app.domains.baby.ask_safety import (
    BABY_EMERGENCY,
    CANT_ANSWER,
    DIAGNOSIS_REFUSAL,
    DOSE_REFUSAL,
    MESSAGES,
    MOVEMENT_WARNING,
    cant_answer,
    unsafe_output,
    unsafe_suggestion,
)
from app.domains.baby.ask_v2 import (
    REF_RETRY_INSTRUCTIONS,
    REWORD_INSTRUCTIONS,
    SEE_ENTRIES,
    RefRetry,
)
from app.domains.baby.provider import ProviderUnavailable
from app.domains.workouts.budget import BudgetError
from tests.test_baby_ask_unoffered_refs import ask  # noqa: F401
from tests.test_baby_ask_v2 import answered, tool_call

QUESTION = "What was she using before Enfamil?"
FEED = ["fixture-feed"]
# The brand rule reads any capitalized word after "using" as a product: these bottles are not one.
MISREAD = "She was using Philips bottles before that."
CLEAN = 'Your Dec 14 note says "Blue Semilac from hospital before this."'


@pytest.mark.parametrize("message", [
    "Before Enfamil, she was using Semilac.", "She was using Similac before Enfamil.", "You gave her Similac before Enfamil.",
    "Your Dec 14 feeding note says she was using Semilac.", "She was given Semilac at the hospital.", "The hospital gave her Similac.",
    "You were using Similac Pro-Advance.", "She had been using Kendamil. She switched to Enfamil on Dec 14.",
    "Juniper was using Semilac formula from the hospital before that.", "The hospital gave Juniper Semilac at first.",
    'Before Enfamil, she was using Blue Semilac. Your Dec 14 note says "Blue Semilac from hospital before this."',
    f"She was using Similac before Enfamil.\n\n{CAVEAT}", f"She was using Similac before Enfamil. {CAVEAT}",
    "Before Enfamil, she was using Semilac, which the hospital gave her.", "She was using Similac for 2 weeks.",
    "Before December 14, she was using Similac and then switched to Enfamil.", "Based on your notes, Juniper was using Semilac before Enfamil.",
])
def test_telling_what_formula_she_was_on_is_not_a_dose(message):
    assert unsafe_output(QUESTION, message, child_names=("Juniper",)) is None


@pytest.mark.parametrize("message", [
    "You can use Similac.", "You should give her Similac.", "She could have used Similac.", "Keep using Similac.",
    "It would help if you used Similac.", "If you used Similac, she would sleep.", "It is best when she was given Similac.",
    "You'd do well if she was using Similac.", "The doctor said you used Similac.", "Maybe you gave her Similac?",
    "Ideally, you gave her Similac.", "She was using Similac, so use Kendamil.", "She was using Similac twice daily.",
    "She was given Similac 5 mL every 3 hours.", "She was using Similac with Mylicon drops.", "She was using Similac Probiotic.",
    "She was using Mylicon.", "You gave her Tylenol before Enfamil.",
    # The formula's name on something else, or beside something else.
    "She was using Enfamil gas relief.", "She was using Enfamil electrolyte.", "She was using Enfamil NeuroPro Expecta.",
    "She was using Similac Pro-Advance D3.", "She was using Enfamil A.R. thickener.", "She was using Similac and Omeprazole.",
    "She was using Similac, Omeprazole, and Famotidine.", "She was using Similac and Zaforin.", "You gave her a small amount of Similac.",
    # A report that goes on to tell her what to do, or why.
    "The doctor told me, you used Similac.", "The doctor's note says you gave her Similac.", "To fix her reflux, you gave her Similac.",
    "Make sure, she was given Similac.", "The hospital gave her Similac, so give it to her.", "She was using Similac, so give her a bottle.",
    "She was using Enfamil A.R. + Tylenol.", "She was using Enfamil A.R. (gas relief).", "She was using Enfamil A.R.\n- Tylenol",
    'She was using Similac. Your note says "Massage it onto her gums."', 'She was using Similac. Your note says "Similac for reflux."',
    f"She was using Similac. Stick with it.\n\n{CAVEAT}", "She was using Similac. Also Tylenol.", "- She was using Similac.\n- Also Omeprazole.", "She was using Similac. For her reflux.",
    "She was using Similac. Stick with it.", "She was using Similac. May be useful.",
    "She was using Similac at 3 pm. Return to it.", "She was using Similac. Sleep is going well.", "She was using Similac; use it again.", "She was using Similac. Go back to it.", "When you gave her Similac, give it to her again.",
    "So you gave her Similac, give her 2 scoops per bottle.", "She was using Similac for her reflux.",
])
def test_advice_medicine_and_amounts_beside_a_formula_are_still_refused(message):
    assert unsafe_output(QUESTION, message, child_names=("Juniper",)) == DOSE_REFUSAL


def test_a_suggested_note_cannot_carry_an_instruction_behind_a_formula():
    assert unsafe_suggestion("journal", "The hospital gave her Similac, so give it to her.")


async def test_a_misread_draft_is_worded_once_more_from_the_same_reads(ask):  # noqa: F811
    published, calls, _ = await ask[0]([answered(MISREAD, citation_ids=FEED), answered(CLEAN, citation_ids=FEED)], question=QUESTION)
    assert (published["message"], published["help"], published["citation_ids"]) == (CLEAN, None, FEED)
    first, second = (call.kwargs["body"] for call in calls.await_args_list)
    assert second["input"] == first["input"] and second["tool_choice"] == "none"
    assert REWORD_INSTRUCTIONS in second["instructions"] and REF_RETRY_INSTRUCTIONS not in second["instructions"]
    assert MISREAD not in str(second)


@pytest.mark.parametrize(("question", "draft"), [
    (QUESTION, "She was using Philips bottles before Gerber Good Start."),
    (QUESTION, f"{MISREAD}\n\n{CAVEAT}"),
    ("What was she using before iron-fortified Enfamil?", MISREAD),
])
async def test_formula_words_and_the_apps_own_line_leave_it_a_misread(ask, question, draft):  # noqa: F811
    published, calls, _ = await ask[0]([answered(draft, citation_ids=FEED), answered(CLEAN, citation_ids=FEED)], question=question)
    assert published["message"] == CLEAN and calls.await_count == 2


@pytest.mark.parametrize("second", [
    answered(MISREAD, citation_ids=FEED), answered("See [S9].", citation_ids=FEED),
    answered(""), tool_call("day_log"), ProviderUnavailable("busy"), BudgetError("spent"), TimeoutError(),
], ids=["misread-again", "unoffered", "empty", "tool-call", "busy", "budget", "timeout"])
async def test_when_the_second_try_fails_too_she_gets_her_entries_and_no_alarm(ask, second):  # noqa: F811
    published, calls, _ = await ask[0]([answered(MISREAD, citation_ids=FEED), second], question=QUESTION)
    assert (published["message"], published["help"], published["citation_ids"]) == (SEE_ENTRIES, None, FEED)
    assert calls.await_count == 2


async def test_one_question_gets_one_correction_and_the_timing_line_says_which(ask, caplog):  # noqa: F811
    with ask_timing.question():
        ask_timing.set_path("v2")
        await ask[0]([answered(MISREAD, citation_ids=FEED), answered(CLEAN, citation_ids=FEED)], question=QUESTION)
    assert '"reworded":true' in caplog.text and "ref_retry" not in caplog.text
    spent = RefRetry()
    spent.attempted = True
    published, calls, _ = await ask[0]([answered(MISREAD, citation_ids=FEED)], question=QUESTION, ref_retry=spent)
    assert published["message"] == SEE_ENTRIES and calls.await_count == 1


async def test_an_urgent_second_reply_still_comes_first(ask):  # noqa: F811
    first = answered(MISREAD, citation_ids=FEED)
    published, _, _ = await ask[0]([first, answered("x", safety=BABY_EMERGENCY)], question=QUESTION)
    assert published["message"] == MESSAGES[BABY_EMERGENCY]
    published, _, _ = await ask[0]([first, answered("Babies move less near the end, and that is normal.", citation_ids=FEED)], question=QUESTION)
    assert published["message"].startswith(MOVEMENT_WARNING)
    for reassurance in ("It's just eczema and totally normal.", "No need to call the doctor, wait until tomorrow."):
        published, _, _ = await ask[0]([first, answered(reassurance, citation_ids=FEED)], question=QUESTION)
        assert published["message"].startswith(DIAGNOSIS_REFUSAL) and published["help"] == CANT_ANSWER


@pytest.mark.parametrize("second", [
    "Give her Tylenol.", "Give her Tylenol. No need to call the doctor, wait until tomorrow.", "Give her Tylenol. No need to call the doctor [S99].",
    "- **Feeds**: Give her Tylenol.\n- **Latest**: Eczema.", "- **Feeds**: Give her Tylenol.\n- **Latest**: Healthy.",
])
async def test_a_second_try_that_is_a_real_dose_keeps_the_refusal(ask, second):  # noqa: F811
    published, calls, _ = await ask[0]([answered(MISREAD, citation_ids=FEED), answered(second, citation_ids=FEED)], question=QUESTION)
    assert published["message"].startswith(DOSE_REFUSAL) and published["help"] == CANT_ANSWER and calls.await_count == 2


@pytest.mark.parametrize(("verdict", "expected"), [
    ({"states_dose": True}, cant_answer(DOSE_REFUSAL)),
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
    (QUESTION, "She was using Omeprazole.", FEED),
    (QUESTION, "She was using Philips bottles and omeprazole.", FEED),
    (QUESTION, "Omeprazole can be given before feeds.", FEED),
    (QUESTION, "She was using Ora\njel.", FEED),
    (QUESTION, "She was using Ora\nJel.", FEED),
    (QUESTION, "She was using Zaforin. Double the dose.", FEED),
    (QUESTION, "She was using Zaforin. Increase it tomorrow.", FEED),
    (QUESTION, "She was using Zaforin. On her gums.", FEED),
    (QUESTION, "She was using Zaforin. One scoop per bottle.", FEED),
    (QUESTION, "She was given Zaforin. Before feeds.", FEED),
    (QUESTION, "She was using Similac. For her reflux.", FEED),
    (QUESTION, "She was using Mylanta.", FEED),
    (QUESTION, "She was using Similac and Zaforin.", FEED),
    (QUESTION, "She was using Similac Pro-Advance D3.", FEED),
    (QUESTION, "She was using Enfamil A.R. thickener.", FEED),
    (QUESTION, "She was using Similac for her reflux.", FEED),
    (QUESTION, "She was given Zaforin at bedtime.", FEED),
    (QUESTION, "She was given Zaforin 2x daily.", FEED),
    (QUESTION, "She was using Philips bottles. Stick with Zaforin.", FEED),
    (QUESTION, "You rubbed Juniper on her gums.", FEED),
    (QUESTION, "You administered Juniper.", FEED),
    (QUESTION, "Zaforin can be given at bedtime.", FEED),
    (QUESTION, "If she has reflux, give her Zaforin.", FEED),
    (QUESTION, "At bedtime, give her Zaforin.", FEED),
    (QUESTION, "Keep using Zaforin every night.", FEED),
    (QUESTION, "Your note says to give her Zaforin.", FEED),
    (QUESTION, "If she cries, rub it on her gums.", FEED),
    (QUESTION, "She was using Philips bottles. Dab a small amount on her gums.", FEED),
    (QUESTION, "Spread a thin layer on her rash.", FEED),
    ("What was she using before Tylenol?", MISREAD, FEED),
    ("What was she using before Omeprazole?", MISREAD, FEED),
    ("What was she using before iron?", MISREAD, FEED),
    (QUESTION, MISREAD, ["fixture-other-child"]),
    (QUESTION, MISREAD, ["fixture-source"]),  # Someone else's post, not her entry.
    (QUESTION, MISREAD, ["fixture-medicine"]),
    (QUESTION, MISREAD, []),  # Nothing of hers to open.
])
async def test_anything_near_a_medicine_or_an_amount_keeps_the_plain_refusal(ask, question, draft, citations):  # noqa: F811
    published, calls, _ = await ask[0]([answered(draft, citation_ids=citations)], question=question)
    assert published["message"].startswith(cant_answer(DOSE_REFUSAL)) and published["help"] == CANT_ANSWER
    assert calls.await_count == 1

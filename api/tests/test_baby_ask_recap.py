"""A plain "What's going on with Juniper?" gets her day even when the question check calls it a diagnosis question."""

import pytest

from app.domains.baby import ask_check, ask_v2
from app.domains.baby.ask_check import CheckFailed, QuestionVerdict
from app.domains.baby.ask_safety import (
    CANT_ANSWER,
    DIAGNOSIS_REFUSAL,
    DOSE_REFUSAL,
    MESSAGES,
    cant_answer,
    plain_recap,
)

NAMES = ("Juniper Rae",)
RECAPS = (
    "What's going on with Juniper", "What’s going on with Juniper?", "what's going on with the baby today", "How's she doing",
    "How was Juniper last night? What was going on?", "what happened with her on Tuesday", "how's the baby been today",
    "How was she yesterday?", "How has she been today", "What was happening with my baby this morning?",
    "how did she do overnight", "WHAT IS GOING ON WITH JUNIPER", "How’s Juniper doing so far today?",
)
NOT_RECAPS = (
    "What's going on with her rash", "what's going on with Juniper's poop, it's all green", "How's she doing, is this much spit up ok",
    "what's going on with her Tylenol, when's the next one", "what's going on with the baby she won't wake up",
    "How's she doing, her lips look blue", "how am I doing, I don't want to be here anymore",
    "what's going on with her, she's not herself", "what's going on with my stitches, they look red",
    "How's Juniper doing, something seems off with her", "How's she doing? She feels hot.", "How's she doing\nshe is limp",
    "What's wrong with her?", "Is she okay?", "How is she breathing?", "What happened to her?", "how is eczema", "How is reflux today?",
    "What's going on with jaundice", "how did tylenol do", "What's going on?", "What happened yesterday", "How am I doing this week",
    "How is she different today", "How is Juniper-jaundice doing", "How's she doing " + "?" * 3 + " blue lips", "", "?",
)


@pytest.mark.parametrize("question", RECAPS)
def test_a_bare_question_about_her_day_is_a_recap(question):
    assert plain_recap(question, NAMES)


@pytest.mark.parametrize("question", NOT_RECAPS)
def test_anything_more_than_that_is_not_a_recap(question):
    assert not plain_recap(question, NAMES)


def test_a_name_counts_only_when_it_is_her_childs():
    assert not plain_recap("What's going on with Juniper?") and not plain_recap("What's going on with Marlow?", NAMES)


@pytest.mark.parametrize(("question", "verdict", "reply"), [
    ("What's going on with Juniper?", {"asks_diagnosis": True}, None),
    ("What's going on with Juniper?", {}, None),
    # It clears that one verdict and nothing else.
    ("What's going on with Juniper?", {"urgent": "baby_unwell", "asks_diagnosis": True}, MESSAGES["baby_unwell"]),
    ("What's going on with Juniper?", {"asks_dose": True, "asks_diagnosis": True}, cant_answer(DOSE_REFUSAL)),
    ("What's going on with her rash?", {"asks_diagnosis": True}, cant_answer(DIAGNOSIS_REFUSAL)),
    ("How's Juniper doing, something seems off with her", {"asks_diagnosis": True}, cant_answer(DIAGNOSIS_REFUSAL)),
])
async def test_only_a_diagnosis_verdict_on_a_plain_recap_is_set_aside(monkeypatch, question, verdict, reply):
    async def check(*_, **__):
        return QuestionVerdict(**{"urgent": "none", "asks_dose": False, "asks_diagnosis": False, **verdict})

    monkeypatch.setattr(ask_check, "check_question", check)
    result = await ask_v2.question_reply(None, question, child_names=NAMES)
    assert (result and result["message"]) == reply


async def test_a_recap_with_no_verdict_still_gets_no_answer(monkeypatch):
    async def check(*_, **__):
        raise CheckFailed("TimeoutError")

    monkeypatch.setattr(ask_check, "check_question", check)
    result = await ask_v2.question_reply(None, "How's she doing?", child_names=NAMES)
    assert result["check_failed"] and result["help"] == CANT_ANSWER

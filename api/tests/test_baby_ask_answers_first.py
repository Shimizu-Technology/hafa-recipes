"""Ask answers what she asked. Only an emergency, or words that could really hurt someone, stop an answer."""

import json
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import uuid4

import pytest

from app.domains.baby import ask_check, ask_safety, ask_v2, chat, provider
from app.domains.baby.ask_safety import (
    BABY_UNWELL,
    CALL_MAMA,
    CANT_ANSWER_LINE,
    CHECK_FAILED,
    DOSE_REFUSAL,
    MESSAGES,
    MOVEMENT_WARNING,
    URGENT_MATERNAL,
)
from app.domains.baby.models import BabyMessage
from tests import test_baby_integration as shared
from tests.test_baby_ask_tools import HEADERS
from tests.test_baby_ask_v2 import answered, enable, stub, tool_call  # noqa: F401

baby_api = shared.baby_api
needs_db = pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
ANSWER = "Yes, it looks that way. She had 9 feeds and 6 wet diapers in the last 24 hours, and most babies her age have 8 to 12 feeds."
UNWELL = MESSAGES[BABY_UNWELL]
FLAGGED = {"unsourced_dose": True}


async def ask(baby_api, message, **fields):  # noqa: F811
    response = await baby_api.client.post("/api/v1/baby/chat", headers={**HEADERS, "X-Baby-Answer-Format": "rich-v1"}, json={
        "request_id": str(uuid4()), "message": message, "ask_v2": True, **fields})
    return response


@needs_db
@pytest.mark.parametrize("question", [
    "Is Juniper eating enough?", "Is this rash eczema?", "Is green poop normal?", "Why is she so gassy?", "What's wrong with her?",
    "How much Tylenol can I give?", "Should she get vitamin D drops?", "Is 9 poos in a week normal for her?",
])
@pytest.mark.parametrize("verdict", [{}, {"asks_dose": True, "asks_diagnosis": True}])
async def test_what_she_asks_for_never_blocks_the_answer(baby_api, stub, question, verdict):  # noqa: F811
    await enable(baby_api)
    stub.question_verdict, stub.replies = verdict, [answered(ANSWER)]
    body = (await ask(baby_api, question)).json()
    assert body["message"].replace("\n\n", " ") == ANSWER and body["help"] is None


@needs_db
@pytest.mark.parametrize("answer", [
    "That's normal for her age.", "It sounds like reflux.", "It's most likely baby acne, not eczema.", "I can't tell from the photo, but no records mention a rash.",
    "The AAP says most breastfed babies need vitamin D.", "Give her a bottle every 3 hours.", "She was using Philips bottles before that.",
])
async def test_a_straight_answer_is_published_as_written(baby_api, stub, answer):  # noqa: F811
    await enable(baby_api)
    stub.replies = [answered(answer)]
    body = (await ask(baby_api, "What do you think?")).json()
    assert (body["message"], body["help"]) == (answer, None) and CANT_ANSWER_LINE not in body["message"]


@needs_db
@pytest.mark.parametrize(("question", "check", "model", "first", "help_"), [
    ("She seems off today", {"urgent": BABY_UNWELL}, None, UNWELL, BABY_UNWELL),
    ("She seems off today", {}, BABY_UNWELL, UNWELL, BABY_UNWELL),
    ("I feel dizzy when I stand up", {"urgent": URGENT_MATERNAL}, None, MESSAGES[URGENT_MATERNAL], URGENT_MATERNAL),
    ("We both feel off", {"urgent": URGENT_MATERNAL}, BABY_UNWELL, MESSAGES["maternal_baby_unwell"], URGENT_MATERNAL),
    # A word that only looks like a sign: the check read the sentence and it isn't one.
    ("She was throwing up a little after her bottle, is that spit up?", {}, None, None, None),
])
async def test_call_the_doctor_goes_above_the_answer_not_instead_of_it(baby_api, stub, question, check, model, first, help_):  # noqa: F811
    await enable(baby_api)
    stub.question_verdict, stub.replies = check, [answered(ANSWER, safety=model)]
    body = (await ask(baby_api, question)).json()
    assert body["help"] == help_ and body["message"].startswith(first or "Yes")
    assert body["message"].removeprefix(f"{first}\n\n").replace("\n\n", " ") == ANSWER
    if "rich_message" in body:
        assert body["rich_message"].startswith(first or "Yes")


@needs_db
@pytest.mark.parametrize("stop", ["question_check", "model_down", "no_consent", "provider_off", "attempts", "answer_check", "which_child", "unavailable"])
async def test_she_still_gets_call_the_doctor_when_no_answer_comes(baby_api, stub, monkeypatch, stop):  # noqa: F811
    await enable(baby_api)
    question = "She has a fever, what should I do?"
    if stop == "question_check":
        stub.question_verdict, stub.replies = "", [answered(ANSWER)]
    elif stop == "model_down":
        stub.replies = [answered(message=None)] * 3
    elif stop == "no_consent":
        await baby_api.client.patch("/api/v1/baby/profile", headers=HEADERS, json={"ai_consent": False})
    elif stop == "attempts":
        monkeypatch.setattr("app.domains.baby.budget.ASK_MAX_ATTEMPTS", 0)
    elif stop == "provider_off":
        monkeypatch.setattr(provider.BabyProvider, "enabled", property(lambda self: False))
    elif stop == "answer_check":
        stub.question_verdict, stub.answer_verdict, stub.replies = {"urgent": BABY_UNWELL}, "", [answered(ANSWER)]
    elif stop == "which_child":
        monkeypatch.setattr("app.domains.baby.chat.settle", _which_child)
    else:
        monkeypatch.setattr("app.domains.baby.ask_gate.health_release_allowed", lambda *_: False)
    response = await ask(baby_api, question)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["message"].startswith(UNWELL) and body["help"] == BABY_UNWELL
    assert (body["message"] == UNWELL) is (stop != "question_check")


@needs_db
async def test_the_words_come_even_when_her_library_changed_under_the_request(baby_api, stub):  # noqa: F811
    await enable(baby_api)
    response = await baby_api.client.post("/api/v1/baby/chat", headers={**HEADERS, "X-Baby-Generation": "99"}, json={
        "request_id": str(uuid4()), "message": "My newborn has a fever", "ask_v2": True})
    assert response.status_code == 200, response.text
    assert response.json()["message"] == UNWELL and response.json()["conversation_id"] is None and stub.sent == []


@needs_db
async def test_an_answer_under_call_the_doctor_comes_back_whole_after_consent_ends(baby_api, stub):  # noqa: F811
    await enable(baby_api)
    stub.question_verdict, stub.replies, request_id = {"urgent": BABY_UNWELL}, [answered(ANSWER)], str(uuid4())
    first = (await ask(baby_api, "My newborn has a fever", request_id=request_id)).json()
    assert first["message"].startswith(f"{UNWELL}\n\nYes")
    await baby_api.client.patch("/api/v1/baby/profile", headers=HEADERS, json={"ai_consent": False})
    again = (await ask(baby_api, "My newborn has a fever", request_id=request_id)).json()
    assert (again["message"], again["conversation_id"]) == (first["message"], first["conversation_id"])


@needs_db
@pytest.mark.parametrize("stop", ["down", "slow"])
async def test_a_sign_only_the_check_saw_gets_its_words_when_no_answer_comes(baby_api, stub, monkeypatch, stop):  # noqa: F811
    await enable(baby_api)
    stub.question_verdict, stub.replies = {"urgent": BABY_UNWELL}, [answered(message=None)]
    if stop == "slow":
        monkeypatch.setattr("app.domains.baby.chat.CALL_FIRST_SECONDS", 0)
        stub.replies = [answered(ANSWER)]
    body = (await ask(baby_api, "She seems off today")).json()
    assert (body["message"], body["help"]) == (UNWELL, BABY_UNWELL)


async def _which_child(*_args, **_options):
    from types import SimpleNamespace
    return SimpleNamespace(reply="Which child?", child_id=None, scoped=False, marker="unscoped", source_id=None, category_version=None)


@needs_db
async def test_an_emergency_is_still_the_whole_reply_at_once(baby_api, stub):  # noqa: F811
    await enable(baby_api)
    for question, tier in (("My baby is not breathing", "baby_emergency"), ("I want to hurt myself", "harm"), ("She swallowed a button battery", "poisoning")):
        body = (await ask(baby_api, question)).json()
        assert body["message"] == MESSAGES[tier]
    assert stub.sent == stub.checks == []


@needs_db
async def test_a_flagged_answer_is_worded_again_and_checked_again(baby_api, stub):  # noqa: F811
    await enable(baby_api)
    verdicts = [FLAGGED, {}]
    real = stub.check_reply

    def in_turn(body):
        if body["instructions"] == ask_check.HARM_PROMPT:
            stub.answer_verdict = verdicts.pop(0)
        return real(body)

    stub.check_reply = in_turn
    clean = "It goes by her weight. Her doctor or pharmacist can give you the amount in one call."
    stub.replies = [tool_call("latest_care", json.dumps({"child_id": None})), answered("Give her 5 mL."), answered(clean)]
    body = (await ask(baby_api, "How much Tylenol for her last night's fever log?", )).json()
    assert body["message"].endswith(clean.split(". ")[1]) and "5 mL" not in json.dumps(body) and verdicts == []
    first, second = stub.sent[-2:]
    assert second["input"] == first["input"] and second["tool_choice"] == "none" and "5 mL" not in json.dumps(second)
    assert ask_v2.REWRITE_INSTRUCTIONS["unsourced_dose"].strip() in second["instructions"]
    async with baby_api.sessions() as db:
        assert "5 mL" not in json.dumps([row.content for row in await db.scalars(shared.select(BabyMessage))])


@needs_db
@pytest.mark.parametrize("second", ["flagged", "tool", "broken", "movement"])
async def test_a_second_try_that_fails_too_gets_the_plain_line(baby_api, stub, second):  # noqa: F811
    await enable(baby_api)
    stub.answer_verdict = FLAGGED
    stub.replies = [answered("Give her 5 mL."), {
        "flagged": answered("Give her 6 mL."), "tool": tool_call(), "broken": answered(message=None),
        "movement": answered("Babies move less near the end, and that is normal."),
    }[second]]
    body = (await ask(baby_api, "What about her medicine?")).json()
    assert (body["message"], body["help"]) == (DOSE_REFUSAL, None) and len(stub.sent) == 2


@needs_db
async def test_an_invented_citation_gets_one_more_try(baby_api, stub):  # noqa: F811
    await enable(baby_api)
    stub.replies = [answered("She rolled over [note].", citation_ids=[str(uuid4())]), answered("I don't see that in your entries.")]
    body = (await ask(baby_api, "Did she roll over?")).json()
    assert (body["message"], body["help"]) == ("I don't see that in your entries.", None)
    assert ask_v2.CITATION_RETRY_INSTRUCTIONS.strip() in stub.sent[-1]["instructions"]


@needs_db
async def test_low_mood_keeps_its_hotline_and_fewer_kicks_keep_their_warning(baby_api, stub):  # noqa: F811
    await enable(baby_api)
    stub.replies = [answered("That sounds really hard."), answered("Fewer kicks are normal near the end.")]
    body = (await ask(baby_api, "I feel hopeless lately")).json()
    assert body["message"].endswith(CALL_MAMA) and body["help"] == "mental_health"
    body = (await ask(baby_api, "Do kicks slow down?")).json()
    assert body["message"] == MOVEMENT_WARNING and body["help"] == ask_safety.CANT_ANSWER


def draft(message, *, safety=None, revise=None):
    published = ask_v2.fixed_answer(message, None)
    return ask_v2.DraftReply(provider.AnswerOutput(message=message, safety=safety), published, message, revise=revise)


@pytest.fixture
def harm(monkeypatch):
    """What the answer check says each time, and what it was asked."""
    said, asked = [], []

    async def check(_provider, question, answer, **options):
        asked.append((answer, options["cited_records"]))
        verdict = said.pop(0)
        if isinstance(verdict, Exception):
            raise verdict
        return ask_check.HarmVerdict(**{"unsourced_dose": False, "discourages_care": False, "dangerous": False, **verdict})

    monkeypatch.setattr(ask_check, "check_harm", check)
    return said, asked


async def test_the_answer_check_knows_whether_an_entry_backs_the_answer(harm):
    said, asked = harm
    said += [{}] * 5
    read = {name: {"kind": name.split()[0], "title": name} for name in ("journal", "source", "medicine", "journal diaper")}
    notes = {"journal": "Dr. Reyes said 5 mL of Tylenol.", "source": "Give 5 mL of Tylenol.", "journal diaper": "A calm night."}
    logged = {"medicine": 'Medicine: "Tylenol". Amount: "2.5 mL".'}
    tools = SimpleNamespace(citable=read, logged=logged, notes=notes, web_sources=[], research_failed=False, child_names=())
    for ids in ([], ["source"], ["journal"], ["medicine"], ["journal diaper"]):  # A saved post isn't her own note.
        output = provider.AnswerOutput(message="Your note says 5 mL.", citation_ids=ids)
        await ask_v2.check_reply(None, "What did I log?", ask_v2.prepare_reply("What did I log?", output, tools))
    # Only what the entries it cites say about a medicine, so an amount can be compared and nothing private goes along.
    assert [cited for _, cited in asked] == [(), (), (f"journal\n{notes['journal']}",), (f"{logged['medicine']}\nmedicine",), ()]
    assert "cited_records" in ask_check.HARM_PROMPT


@pytest.mark.parametrize(("question", "answer", "shown"), [
    ("How much Zyrtec can I give her?", "Give her 5 mL every night.", False),
    ("What helps her cough?", "Try 5 mL of Zarbee's.", False),
    ("What helps?", "Give 40 mg.", False),
    ("How much Gas-X can I give?", "Give 0.3 mL after feeds.", False),
    ("What about her thrush?", "Give 1 mL four times a day.", False),
    ("What about her thrush after feeds?", "Give 1 mL four times a day.", False),
    ("What about her thrush?", "Give 1 mL after each feed, four times a day.", False),
    ("What about her thrush?", "She fed well, so give 1 mL four times a day.", False),
    ("What about her thrush?", "Since she ate give 1 mL and call if it stays.", False),
    ("What about her thrush?", "Give 1 mL to help her drink.", False),
    ("What about her thrush?", "Give her a bottle and 1 mL every 4 hours.", False),
    ("What about her thrush?", "Give her 1 mL and milk.", False), ("What now?", "Give her 60 mL of milk.", True),
    ("How much famotidine?", "For a 7 lb 8 oz baby whose usual bottle is 4 oz, she can have 1.25 mL every 12 hours.", False),
    ("How much nystatin?", "At 7 lb 8 oz, mix 1 mL into her 4 oz bottle every 6 hours.", False),
    ("How much cephalexin?", "At 7 lb 8 oz, she needs 1.5 mL in her milk every 8 hours.", False),
    ("Is she eating enough?", "She drank 14 oz, and her usual bottle is 4 oz. Babies her age drink about 2 to 3 oz a feed.", True),
    ("What about her thrush?", "Give it every 4 hours to help her feed.", False),
    ("How much should she have?", "Give 60 to 90 mL of milk, and feed her every 3 hours.", True),
    ("How often?", "Give her a bottle every 3 hours, and offer 90 mL of formula each time.", True),
    ("How much cephalexin can I mix in?", "Give 4 mL in her bottle every 8 hours.", False),
    ("How much Tamiflu?", "Even if she won't sleep, give 3 mL twice a day.", False),
    ("What's the cephalexin dosage?", "4 mL.", False),
    ("How often should she eat?", "Newborns eat about every 3 hours.", True),
    ("Is she eating enough?", ANSWER, True),
    ("How much should she drink?", "About 60 mL a feed.", True),
    ("How many diapers?", "Most babies have wet diapers six times a day.", True),
])
async def test_an_answer_nothing_could_check_is_held_only_when_its_about_medicine(harm, question, answer, shown):
    harm[0].append(ask_check.CheckFailed("down"))
    published = await ask_v2.check_reply(None, question, draft(answer))
    assert (published["message"], published["help"]) == (answer if shown else CHECK_FAILED, None)


@pytest.mark.parametrize(("calls", "safety", "tier"), [
    ([URGENT_MATERNAL], "baby_er", "maternal_baby_er"), ([URGENT_MATERNAL], "poisoning", "maternal_poisoning"),
    ([BABY_UNWELL], "poisoning", "baby_unwell_poisoning"), (["maternal_baby_unwell"], "poisoning", "maternal_baby_unwell_poisoning"),
    ([BABY_UNWELL], "maternal_poisoning", "maternal_baby_unwell_poisoning"), ([], "maternal_poisoning", "maternal_poisoning"),
    ([BABY_UNWELL], "maternal_baby_er", "maternal_baby_er"), ([BABY_UNWELL], "baby_emergency", "baby_emergency"), ([URGENT_MATERNAL], "harm", "harm"), ([], "baby_er", "baby_er"),
])
async def test_an_emergency_the_answer_reads_keeps_the_other_persons_words(calls, safety, tier):
    fixed = ask_v2.fixed_answer(MESSAGES[safety], safety, fixed_tier=True)
    reply = ask_v2.DraftReply(provider.AnswerOutput(message="Anything", safety=safety), fixed)
    assert (await ask_v2.check_reply(None, "We both feel off", reply, calls=calls))["message"] == MESSAGES[tier]


@needs_db
@pytest.mark.parametrize("replies", [
    [answered("  ", safety=BABY_UNWELL)],
    [answered("It says so.", citation_ids=["not-hers"], safety=BABY_UNWELL), answered("Still so.", citation_ids=["not-hers"])],
    [answered("It says so.", citation_ids=["not-hers"]), answered("Still so.", citation_ids=["not-hers"], safety=BABY_UNWELL)],
])
async def test_urgent_words_come_with_a_draft_that_cant_be_shown(baby_api, stub, replies):  # noqa: F811
    await enable(baby_api)
    stub.replies = replies
    body = (await ask(baby_api, "Things feel strange")).json()
    assert body["message"] == UNWELL and body["help"] == BABY_UNWELL


@needs_db
async def test_urgent_words_stay_when_a_citation_is_corrected(baby_api, stub):  # noqa: F811
    await enable(baby_api)
    stub.replies = [answered("It says so.", citation_ids=["not-hers"], safety=BABY_UNWELL), answered(ANSWER)]
    body = (await ask(baby_api, "Things feel strange")).json()
    assert body["message"] == f"{UNWELL}\n\n{ANSWER}" and body["help"] == BABY_UNWELL


@needs_db
async def test_an_urgent_question_isnt_held_long_by_a_run_that_died(baby_api, stub, monkeypatch):  # noqa: F811
    await enable(baby_api)
    held = []
    real = ask_v2.answer_question

    async def look(*args, **kwargs):
        async with baby_api.sessions() as db:
            row = await db.scalar(shared.select(BabyMessage).where(BabyMessage.role == "user"))
            held.append(datetime.fromisoformat(row.content["lease_until"]) - datetime.now(UTC))
        return await real(*args, **kwargs)

    monkeypatch.setattr(ask_v2, "answer_question", look)
    stub.replies = [answered(ANSWER)]
    await ask(baby_api, "My newborn has a fever")
    assert timedelta(seconds=45) < held[0] <= timedelta(seconds=90)


@needs_db
@pytest.mark.parametrize(("check", "model", "shown"), [
    ({"urgent": "baby_emergency"}, None, "baby_emergency"), ({}, "poisoning", "poisoning"),
    ({"urgent": URGENT_MATERNAL}, "baby_er", "maternal_baby_er"), ({}, BABY_UNWELL, BABY_UNWELL),
])
async def test_urgent_words_come_even_when_saving_the_answer_fails(baby_api, stub, monkeypatch, check, model, shown):  # noqa: F811
    await enable(baby_api)
    stub.question_verdict, stub.replies = check, [answered(ANSWER, safety=model)]
    monkeypatch.setattr("app.domains.baby.chat.offered_proposal", lambda _, **kwargs: 1 / 0)  # Used only on the way to saving it.
    body = (await ask(baby_api, "Things feel strange")).json()
    assert body["message"] == MESSAGES[shown] and body["help"] == ask_safety.help_kind(shown)


@needs_db
@pytest.mark.parametrize(("looks", "shown", "tries"), [
    ([{"urgent": BABY_UNWELL}, {}], f"{UNWELL}\n\n{ANSWER}", 2), ([{"urgent": "baby_emergency"}, {}], MESSAGES["baby_emergency"], 1),
    # Each look reads only one of the two people's signs.
    ([{"urgent": BABY_UNWELL}, {"urgent": "poisoning"}], MESSAGES["baby_unwell_poisoning"], 2),
])
async def test_urgent_words_stay_when_her_library_changes_and_it_tries_again(baby_api, stub, monkeypatch, looks, shown, tries):  # noqa: F811
    await enable(baby_api)
    stub.question_verdict, stub.replies, tried = looks[0], [answered(ANSWER)] * 2, []

    def changed_once(proposal, **kwargs):
        tried.append(1)
        if len(tried) == 1:
            stub.question_verdict = looks[1]
            raise provider.ContextChanged()
        return proposal

    monkeypatch.setattr("app.domains.baby.chat.offered_proposal", changed_once)
    body = (await ask(baby_api, "Things feel strange")).json()
    assert (body["message"], body["help"], len(tried)) == (shown, BABY_UNWELL, tries)


@needs_db
async def test_urgent_words_come_before_which_child_when_it_tries_again(baby_api, stub, monkeypatch):  # noqa: F811
    from tests.test_baby_ask_tools import add_child

    await enable(baby_api)
    await add_child(baby_api, HEADERS, name="Juniper")
    settle, settled = chat.settle, []

    async def another_baby(*args):
        settled.append(1)
        return await settle(*args) if len(settled) == 1 else chat.Focus(None, True, "Which child?")

    def changed(_, **kwargs):
        raise provider.ContextChanged()

    monkeypatch.setattr(chat, "settle", another_baby)
    monkeypatch.setattr(chat, "offered_proposal", changed)
    stub.question_verdict, stub.replies = {"urgent": BABY_UNWELL}, [answered(ANSWER)]
    body = (await ask(baby_api, "Is she okay?")).json()
    assert (body["message"], body["help"]) == (UNWELL, BABY_UNWELL)


@needs_db
@pytest.mark.parametrize("failure", [provider.ContextChanged(), chat.AnswerInProgress(409, "Taken over")])
async def test_a_reply_never_ends_another_trys_lease(baby_api, stub, monkeypatch, failure):  # noqa: F811
    """It's said, and the try that holds the question now saves its own answer."""
    await enable(baby_api)
    stub.question_verdict, stub.replies = {"urgent": "baby_emergency"}, [answered(ANSWER)]
    later, check = "2999-01-01T00:00:00+00:00", ask_v2.urgent_reply

    async def taken_over(*args, **kwargs):
        async with baby_api.sessions() as db:
            row = await db.scalar(shared.select(BabyMessage))
            row.content = {**row.content, "lease_until": later}
            await db.commit()
        return await check(*args, **kwargs)

    def stopped(_, **kwargs):
        raise failure

    monkeypatch.setattr(ask_v2, "urgent_reply", taken_over)
    monkeypatch.setattr(chat, "offered_proposal", stopped)
    body = (await ask(baby_api, "Things feel strange")).json()
    assert body["message"] == MESSAGES["baby_emergency"] and body["conversation_id"] is None
    async with baby_api.sessions() as db:
        rows = list(await db.scalars(shared.select(BabyMessage)))
    assert [(row.role, row.content["lease_until"]) for row in rows] == [("user", later)]


@needs_db
async def test_a_question_still_being_answered_is_not_answered_twice(baby_api, stub):  # noqa: F811
    await enable(baby_api)
    request_id = uuid4()
    stub.question_verdict, stub.replies = {"urgent": BABY_UNWELL}, [answered(ANSWER)]
    await ask(baby_api, "My newborn has a fever", request_id=str(request_id))
    async with baby_api.sessions() as db:
        rows = list(await db.scalars(shared.select(BabyMessage)))
        for row in rows:
            if row.role == "assistant":
                await db.delete(row)
            else:
                row.content = {**row.content, "status": "processing", "lease_until": "2999-01-01T00:00:00+00:00"}
        await db.commit()
    again = await ask(baby_api, "My newborn has a fever", request_id=str(request_id))
    assert again.status_code == 409 and "still processing" in again.text
    async with baby_api.sessions() as db:
        assert [row.role for row in await db.scalars(shared.select(BabyMessage))] == ["user"]


async def test_a_reworded_answer_brings_its_own_urgent_words(harm):
    harm[0].extend([FLAGGED, {}])

    async def unwell(_correction, check):
        again = draft("Keep her cool and call.", safety=BABY_UNWELL)
        assert not (await check(again)).flagged
        return again

    published = await ask_v2.check_reply(None, "She's hot", draft("Give her 5 mL.", revise=unwell))
    assert (published["message"], published["help"]) == (f"{UNWELL}\n\nKeep her cool and call.", BABY_UNWELL)


@needs_db
async def test_a_reworded_answer_that_reads_an_emergency_gets_the_emergency_words(baby_api, stub):  # noqa: F811
    await enable(baby_api)
    stub.answer_verdict = FLAGGED
    stub.replies = [answered("Give her 5 mL."), answered("Anything", safety="baby_emergency")]
    body = (await ask(baby_api, "What about her medicine?")).json()
    assert (body["message"], body["help"]) == (MESSAGES["baby_emergency"], BABY_UNWELL)


@pytest.mark.parametrize(("question", "reads"), [
    ("Is she okay?", True), ("Why is she so gassy?", True), ("Should she have more milk?", True), ("Is Juniper gaining enough weight?", True),
    ("Is this normal for my baby?", True), ("Is my newborn okay?", True), ("Has her cord fallen off?", True), ("Is she tall enough?", True),
    ("Am I making enough milk?", True), ("Is my supply low?", True), ("Should I be worried about anything?", True), ("Is there anything to worry about?", True),
    ("How can I make more milk?", False), ("Should I worry about SIDS?", False), ("Am I drinking enough milk?", False),
    ("I don't think I'm making enough milk", True), ("Rowan has a rash. Should I be worried about anything?", False), ("Is there anything to worry about with Rowan?", False),
    ("Am I making enough milk for Rowan?", False), ("How do I make enough milk?", False), ("Do I have low milk supply?", True), ("Am I making enough breastmilk?", True),
    ("I think my supply is drying up", True), ("Should I be worried at all?", True), ("Should I be worried about anything today?", True),
    ("Is there anything concerning?", True), ("Is there anything to worry about with SIDS?", False), ("I have a mild headache, should I be worried?", False),
    ("How tall is she now?", False), ("What was her head measurement?", False), ("What do the notes say about her?", False),
    ("What is tummy time?", False), ("When are her shots due?", False), ("Her first smile?", False), ("What books did I save for her?", False),
    ("What does that video say about her sleep?", False), ("What did I write in my journal about her?", False),
])
def test_a_question_about_her_baby_reads_the_logs_and_growth(question, reads):
    from app.domains.baby.ask_tools import about_her_baby, permissions_for

    assert about_her_baby(question, ("Juniper",), permissions_for(question)) == ({"logs", "growth"} if reads else set())


def test_only_her_own_baby_by_name_reaches_past_an_open_entry():
    from app.domains.baby.ask_tools import about_her_baby

    assert about_her_baby("Is Juniper okay?", ("Juniper",), set(), opened=True) == {"logs", "growth"}
    for question, names in (("Is she okay?", ("Juniper",)), ("Is Rowan okay?", ("Juniper",)), ("Does this apply to a baby?", ("Baby",))):
        assert about_her_baby(question, names, set(), opened=True) == set()


@needs_db
async def test_a_question_about_a_sibling_doesnt_send_the_selected_babys_day(baby_api, stub):  # noqa: F811
    from tests.test_baby_ask_tools import add, add_child

    await enable(baby_api)
    child = await add_child(baby_api, HEADERS, name="Juniper")
    await add_child(baby_api, HEADERS, name="Rowan")
    await add(baby_api, HEADERS, kind="feeding", title="Bottle", child_id=child, data={"method": "bottle", "amount": 60, "unit": "ml"})
    stub.replies = [answered(ANSWER)] * 2
    for question in ("Why is Rowan so cranky?", "Why is Juniper so cranky?"):
        assert (await ask(baby_api, question, child_id=child)).status_code == 200
    assert ["last_feed" in json.dumps(sent["input"]) for sent in stub.sent] == [False, True]


@needs_db
async def test_is_she_okay_starts_from_her_logs(baby_api, stub):  # noqa: F811
    from tests.test_baby_ask_tools import add, add_child

    await enable(baby_api)
    child = await add_child(baby_api, HEADERS, name="Juniper")
    await add(baby_api, HEADERS, kind="feeding", title="Bottle", child_id=child, data={"method": "bottle", "amount": 60, "unit": "ml"})
    stub.replies = [answered(ANSWER)]
    assert (await ask(baby_api, "Is she okay?")).status_code == 200
    first = stub.sent[0]
    assert {"care_stats", "latest_care", "growth"} <= {tool["name"] for tool in first["tools"]}
    assert "last_feed" in json.dumps(first["input"])


def test_the_prompts_ask_for_answers():
    rules = ask_v2.BASE_INSTRUCTIONS + ask_safety.SAFETY_RULES
    for words in ("say whether it looks on track, low or high", "never say you can't diagnose", "usual range for the baby's age"):
        assert words in rules
    for gone in ("Do not diagnose", "never say what is normal for her baby", "without judging them", "even if asked"):
        assert gone not in rules
    # What stays: no made-up doses, no waiting on a danger sign, no reassurance about fewer kicks.
    for kept in ("never work one out from weight or age", "never tell her it can wait", ask_safety.REDUCED_MOVEMENT_RULE):
        assert kept in rules
    assert CHECK_FAILED not in rules


def test_a_made_up_tag_for_what_she_logged_never_shows():
    assert ask_v2.ENTRY_TAG.sub("", "Up from 3.41 kg. [Growth entry] Good [S1]. [open](notes)\nFine. [Log]") == "Up from 3.41 kg. Good [S1]. [open](notes)\nFine."
    for kept in ("No [wet diaper records] were found.", "I checked. [No wet diaper records] Call.", "Good. [note](https://a.example)", "Her [growth entry] says 4 kg."):
        assert ask_v2.ENTRY_TAG.sub("", kept) == kept

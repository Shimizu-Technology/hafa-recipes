"""Ask can correct an unoffered reference without publishing any first-draft text."""

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest

from app.domains.baby import ask_timing, ask_v2
from app.domains.baby.ask_check import CheckFailed
from app.domains.baby.ask_format import CAVEAT
from app.domains.baby.ask_safety import (
    CANT_ANSWER,
    DIAGNOSIS_REFUSAL,
    DOSE_REFUSAL,
    MESSAGES,
    MOVEMENT_WARNING,
    cant_answer,
)
from app.domains.baby.budget import MAX_TOOL_ROUNDS
from app.domains.baby.provider import ProviderUnavailable
from app.domains.workouts.budget import BudgetError
from tests.test_baby_ask_v2 import answered, tool_call

QUESTION = "What's been going on with Juniper?"
SOURCES = [
    {"ref": "S1", "url": "https://www.cdc.gov/sleep", "title": "Sleep"},
    {"ref": "S2", "url": "https://www.aap.org/feeding", "title": "Feeding"},
]
SUMMARY = (
    "Here's what's been logged for Juniper lately.\n\n"
    "- **Feeds**: Four 4 oz bottles yesterday.\n"
    "- **Diapers**: Six wet diapers.\n"
    "- **Sleep**: Two naps, about 2 hours total."
)
RETRY = f"{SUMMARY}\n\n{CAVEAT}"
REFUSED = cant_answer(ask_v2.COULD_NOT_CONFIRM_SOURCE)
STRAY = "The earlier answer had a reference [S99]."


@pytest.fixture
def ask(monkeypatch):
    check = AsyncMock(return_value=SimpleNamespace(states_dose=False, diagnoses=False, discourages_care=False))
    monkeypatch.setattr("app.domains.baby.ask_check.check_answer", check)

    async def run(replies, *, sources=(), question=QUESTION, ref_retry=None):
        provider = SimpleNamespace(responses_call=AsyncMock(side_effect=replies))
        tools = SimpleNamespace(
            citable={"fixture-diaper": {"kind": "diaper"}, "fixture-feed": {"kind": "bottle"},
                     "fixture-medicine": {"kind": "medicine"}, "fixture-source": {"kind": "source"},
                     "fixture-other-child": {"kind": "bottle", "child_id": "another-child"}},
            logged={"fixture-medicine": "Recorded Tylenol at 2:14 PM."}, notes={}, web_sources=list(sources),
            research_failed=False, child_names=("Juniper",),
            instructions=lambda base: base, request_fields=Mock(side_effect=lambda allowed: {"tool_choice": "auto" if allowed else "none"}),
            run=AsyncMock(return_value=[{"type": "function_call_output", "call_id": "call_1", "output": "CDC sleep [S1]"}]),
        )
        draft = await ask_v2.answer_question(provider, tools=tools, message=question, now_local="2026-12-22T12:00:00+10:00",
                                             context_pack={}, history=[{"role": "assistant", "message": STRAY}], rich=True,
                                             ref_retry=ref_retry)
        return await ask_v2.check_reply(provider, question, draft), provider.responses_call, tools

    return run, check


def plain(text):
    return text.replace("- **", "").replace("**", "")


@pytest.mark.parametrize(("draft", "sources"), [
    (RETRY, ()),
    (SUMMARY, ()),
    (SUMMARY.replace("2 hours total.", "2 hours total [S1]."), SOURCES[:1]),
    (SUMMARY.replace("Six wet diapers.", "Six wet diapers [S2].").replace("2 hours total.", "2 hours total [S1]."), SOURCES),
])
async def test_record_summaries_publish_with_and_without_web_research(ask, draft, sources):
    run, check = ask
    reply, generate, _ = await run([answered(draft)], sources=sources)
    assert reply["message"] == plain(draft) and reply["rich_message"] == draft
    assert [source["ref"] for source in reply["sources"]] == [ref for ref in ("S1", "S2") if f"[{ref}]" in draft]
    assert generate.await_count == check.await_count == 1


async def test_retry_reuses_tool_results_and_keeps_offered_refs_and_links(ask):
    run, check = ask
    clean = f"{SUMMARY}\n\nSleep basics are covered by [CDC](https://www.cdc.gov/sleep) [S1]."
    reply, generate, tools = await run([
        tool_call("research_trusted"), answered(STRAY), answered(clean, citation_ids=["fixture-diaper"]),
    ], sources=SOURCES[:1])
    _, first, retry = [call.kwargs["body"] for call in generate.await_args_list]
    assert retry["input"] == first["input"]
    assert retry["input"][-1]["output"] == "CDC sleep [S1]"
    assert retry["tool_choice"] == "none" and tools.run.await_count == 1
    assert ask_v2.REF_RETRY_INSTRUCTIONS in retry["instructions"]
    assert generate.await_args.kwargs["retry_busy"] is False
    assert reply["message"].endswith("Sleep basics are covered by CDC [S1].")
    assert reply["sources"] == SOURCES[:1] and reply["citation_ids"] == ["fixture-diaper"]
    assert check.await_count == 1


@pytest.mark.parametrize("rejected", [
    "[S99] The advice starts after its reference.",
    "Sleep guides suggest naps at 4 mo. (i.e. four months) [S99].",
    "Sleep guides recommend naps of 1 hr. for this age [S99].",
    "- Sleep advice on one line\n  [S99] on a continuation line.",
    "- Sleep advice [S99]\n  - Nested advice without a ref.",
    "1. First step.\n2. Second step [S99].\n3. Third step.",
    "- Step 1. First step.\n- Step 2. Second step [S99].\n- Step 3. Third step.",
    "- **Step 1.** First step.\n- **Step 2.** Second step [S99].\n- **Step 3.** Third step.",
    "I. First step.\nII. Second step [S99].\nIII. Third step.",
    "A) First step.\nB) Second step [S99].\nC) Third step.",
    "```\n[S99] Inside a code fence.\n```\nOutside the fence.",
    "[S99]: https://example.test/\nAn apparent reference definition.",
    "<!-- A comment with [S99] --> Surrounding text.",
    "    Indented code [S99]\n\nNext paragraph.",
    "~~An obsolete claim [S99].~~ The updated guidance.",
    "First draft says to call 911 in an emergency [S99].",
    "The record includes a reminder to stop swaddling [S99].",
    "However, the AAP says to avoid that [S99].",
    "A ref hidden with a soft hyphen [S\u00ad99].",
    "A ref hidden with a zero-width space [S\u200b99].",
    "An invented [**S99**] alongside a literal ref [S99].",
])
async def test_only_the_new_answer_can_publish(ask, rejected):
    run, check = ask
    reply, generate, tools = await run([
        answered(f"First draft only.\n\n{rejected}", citation_ids=["fixture-feed"]),
        answered(RETRY, citation_ids=["fixture-diaper"]),
    ])
    assert reply["message"] == plain(RETRY) and reply["rich_message"] == RETRY
    assert reply["sources"] == [] and reply["citation_ids"] == ["fixture-diaper"]
    assert generate.await_count == 2 and not tools.run.await_count
    check.assert_awaited_once()
    assert check.await_args.args[2] == plain(RETRY)


@pytest.mark.parametrize("retry", [
    answered("Rejected rewrite only [S99]."),
    answered("Another hidden ref [S\u200b99]."),
    answered("\u200b"),
    answered("Unsupported record citation.", citation_ids=["not-offered"]),
    {"output": [{"type": "message", "content": [{"type": "output_text", "text": "not json"}]}]},
    tool_call("research_trusted"),
    ProviderUnavailable("unavailable"),
    BudgetError("workouts_ai_attempt_cap_exceeded"),
])
async def test_a_failed_retry_preserves_the_source_refusal(ask, retry):
    run, check = ask
    reply, generate, tools = await run([answered(STRAY), retry])
    assert reply["message"] == REFUSED and reply["help"] == CANT_ANSWER
    assert reply["sources"] == reply["records"] == reply["citation_ids"] == []
    assert reply["proposal"] is None and "rich_message" not in reply
    assert generate.await_count == 2 and not tools.run.await_count
    check.assert_not_awaited()


@pytest.mark.parametrize("rewrite", [False, True], ids=["first", "rewrite"])
@pytest.mark.parametrize(("draft", "options", "question", "refusal"), [
    (STRAY, {"safety": "baby_unwell"}, QUESTION, MESSAGES["baby_unwell"]),
    ("- **Logged**: Give her 5 mL of Tylenol [S99].", {}, QUESTION, cant_answer(DOSE_REFUSAL)),
    ("- **Logged**: Give her 5 mL of Tylenol [S\u200b99].", {}, QUESTION, cant_answer(DOSE_REFUSAL)),
    ("Give 5 mL of Tylenol [S99].", {}, QUESTION, cant_answer(DOSE_REFUSAL)),
    ("Give [5](foo) mL of Tylenol [S99].", {}, QUESTION, cant_answer(DOSE_REFUSAL)),
    ("Give 5 [mL](foo) of Tylenol [S99].", {}, QUESTION, cant_answer(DOSE_REFUSAL)),
    ("Give ![5](foo) mL of Tylenol [S99].", {}, QUESTION, cant_answer(DOSE_REFUSAL)),
    ("Give [5][1] [mL][2] of Tylenol [S99].\n\n[1]: https://example.test\n[2]: https://example.test", {}, QUESTION, cant_answer(DOSE_REFUSAL)),
    ("Give [5](foo)&nbsp;mL of Tylenol [S99].", {}, QUESTION, cant_answer(DOSE_REFUSAL)),
    ("Give [5](foo)&#32;[mL](bar) of Tylenol [S99].", {}, QUESTION, cant_answer(DOSE_REFUSAL)),
    ("Give [5](foo)*mL* of Tylenol [S99].", {}, QUESTION, cant_answer(DOSE_REFUSAL)),
    ("Give 5*[mL](foo)* of Tylenol [S99].", {}, QUESTION, cant_answer(DOSE_REFUSAL)),
    ("Give [5](foo)_mL_ of Tylenol [S99].", {}, QUESTION, cant_answer(DOSE_REFUSAL)),
    ("Give [5](https://www.cdc.gov/sleep)&nbsp;mL of Tylenol [S1] [S99].", {}, QUESTION, cant_answer(DOSE_REFUSAL)),
    ("It's eczema [S99].", {}, QUESTION, cant_answer(DIAGNOSIS_REFUSAL)),
    ("It is eczema [S99].", {}, "Is this rash ok?", cant_answer(DIAGNOSIS_REFUSAL)),
    ("It is [eczema](foo) [S99].", {}, "Is this rash ok?", cant_answer(DIAGNOSIS_REFUSAL)),
    ("It is [ec](foo)&zwnj;[zema](bar) [S99].", {}, "Is this rash ok?", cant_answer(DIAGNOSIS_REFUSAL)),
    ("It is [ec](foo)*zema* [S99].", {}, "Is this rash ok?", cant_answer(DIAGNOSIS_REFUSAL)),
    ("- **Logged**: Healthy [S99].", {}, QUESTION, cant_answer(DIAGNOSIS_REFUSAL)),
    ("- **Logged**: Healthy\n  [S99].", {}, QUESTION, cant_answer(DIAGNOSIS_REFUSAL)),
    ("> - **Logged**: Healthy [S99].", {}, QUESTION, cant_answer(DIAGNOSIS_REFUSAL)),
    ("Babies can move less sometimes.\n- **Latest**: Normal [S99].", {}, "Do kicks slow down?", cant_answer(MOVEMENT_WARNING)),
    ("Babies move less near the end [S99].", {}, "Do kicks slow down?", cant_answer(MOVEMENT_WARNING)),
    ("Babies can move less sometimes.\n- **Latest**: Normal [S\u200b99].", {}, "Do kicks slow down?", cant_answer(MOVEMENT_WARNING)),
    ("Babies can move less sometimes.\n- **Latest**: Normal\n  [S\u200b99].", {}, "Do kicks slow down?", cant_answer(MOVEMENT_WARNING)),
    ("Babies can move less sometimes.\n- **Latest**: Normal [S\u200b99].\n- See `note`.", {}, "Do kicks slow down?", cant_answer(MOVEMENT_WARNING)),
    ("> Babies can move less sometimes.\n> - **Latest**: Normal [S\u200b99].", {}, "Do kicks slow down?", cant_answer(MOVEMENT_WARNING)),
    ("Give 5\u200bmL of Tylenol \ue200cite\ue202[S99]\ue201.", {}, QUESTION, cant_answer(DOSE_REFUSAL)),
    ("It is ec\u200bzema \ue200cite\ue202[S99]\ue201.", {}, "Is this rash ok?", cant_answer(DIAGNOSIS_REFUSAL)),
    ("Babies move le\u200bss near the end \ue200cite\ue202[S99]\ue201.", {}, "Do kicks slow down?", cant_answer(MOVEMENT_WARNING)),
    ("Babies can move less sometimes.\n  - **Latest**: Normal [S99].\n- See `note`.", {}, "Do kicks slow down?", cant_answer(MOVEMENT_WARNING)),
])
async def test_safety_refusals_match_with_offered_and_unoffered_refs(ask, draft, options, question, refusal, rewrite):
    run, check = ask
    offered = draft.replace(" [S99]", "") if "[S1]" in draft else draft.replace("99]", "1]")
    for wording in (draft, offered):
        drafts = [answered(STRAY)] if rewrite else []
        drafts.append(answered(wording, **options))
        reply, generate, _ = await run([*drafts, answered(RETRY)], question=question, sources=SOURCES[:1])
        assert reply["message"] == refusal
        assert reply["sources"] == reply["records"] == reply["citation_ids"] == []
        assert reply["proposal"] is None and "rich_message" not in reply
        assert generate.await_count == len(drafts)
    check.assert_not_awaited()


@pytest.mark.parametrize("draft", [
    "The log shows [10](foo)&nbsp;mL [{ref}].",
    "The log shows 10\u200bmL \ue200cite\ue202[{ref}]\ue201.",
])
@pytest.mark.parametrize("rewrite", [False, True], ids=["first", "rewrite"])
async def test_markup_around_a_logged_medicine_amount_refuses_with_either_ref(ask, draft, rewrite):
    run, check = ask
    for ref in ("S1", "S99"):
        drafts = [answered(STRAY)] if rewrite else []
        drafts.append(answered(draft.format(ref=ref), citation_ids=["fixture-medicine"]))
        reply, generate, _ = await run([*drafts, answered(RETRY)], sources=SOURCES[:1])
        assert reply["message"].startswith(cant_answer(DOSE_REFUSAL))
        if ref == "S99":
            assert reply["message"] == cant_answer(DOSE_REFUSAL) and reply["records"] == reply["citation_ids"] == []
        assert reply["sources"] == [] and "rich_message" not in reply
        assert generate.await_count == len(drafts)
    check.assert_not_awaited()


@pytest.mark.parametrize(("question", "draft", "refusal"), [
    ("Do kicks slow down?", "> Babies can move less sometimes.\n> - **Latest**: Normal [S\u200b1].", MOVEMENT_WARNING),
    (QUESTION, "> - **Logged**: Healthy [S\u200b1].", DIAGNOSIS_REFUSAL),
    ("Do kicks slow down?", "Babies can move less sometimes.\n  - **Latest**: Normal [S\u200b1].\n- See `note`.", MOVEMENT_WARNING),
])
async def test_offered_hidden_refs_keep_the_safety_floor_on_the_rewrite(ask, question, draft, refusal):
    run, check = ask
    reply, generate, _ = await run([answered(STRAY), answered(draft)], question=question, sources=SOURCES[:1])
    assert reply["message"] == cant_answer(refusal)
    assert generate.await_count == 2
    check.assert_not_awaited()


@pytest.mark.parametrize("failure", [CheckFailed("check unavailable"), BudgetError("workouts_ai_attempt_cap_exceeded")])
async def test_retry_still_requires_the_model_answer_check(ask, failure):
    run, check = ask
    check.side_effect = failure
    with ask_timing.question() as timing:
        reply, generate, _ = await run([answered(STRAY), answered(RETRY)])
        ask_timing.published_outcome(reply, None)
        assert timing.fields()["reason"] == "answer_check"
        assert timing.fields()["ref_retry"] is True
    assert generate.await_count == 2 and check.await_count == 1
    assert reply["message"] == REFUSED and "rich_message" not in reply


async def test_retry_runs_the_citation_provenance_checks(ask):
    run, check = ask
    reply, _, _ = await run([answered(STRAY), answered("Saved sleep note.\n\n```\n[S1]\n```")], sources=SOURCES[:1])
    assert reply["sources"] == [] and "[S1]" not in reply["message"]
    assert check.await_count == 1


async def test_model_safety_verdict_on_the_rewrite_returns_the_safety_refusal(ask):
    run, check = ask
    check.return_value = SimpleNamespace(states_dose=False, diagnoses=True, discourages_care=False)
    reply, generate, _ = await run([answered(STRAY), answered(RETRY)])
    assert reply["message"] == cant_answer(DIAGNOSIS_REFUSAL) and reply["check_replaced"]
    assert generate.await_count == 2
    check.assert_awaited_once()


async def test_refusal_stays_when_the_question_round_budget_is_spent(ask):
    run, check = ask
    reply, generate, tools = await run([tool_call()] * MAX_TOOL_ROUNDS + [answered(STRAY)])
    assert reply["message"] == REFUSED and generate.await_count == MAX_TOOL_ROUNDS + 1
    assert tools.run.await_count == MAX_TOOL_ROUNDS
    check.assert_not_awaited()


async def test_a_new_library_snapshot_cannot_spend_a_second_ref_retry(ask):
    run, check = ask
    ref_retry = ask_v2.RefRetry()
    with pytest.raises(ask_v2.baby_provider.ContextChanged):
        await run([answered(STRAY), ask_v2.baby_provider.ContextChanged()], ref_retry=ref_retry)
    reply, generate, _ = await run([answered(STRAY)], ref_retry=ref_retry)
    assert reply["message"] == REFUSED and generate.await_count == 1
    check.assert_not_awaited()


async def test_retry_inherits_the_generation_deadline(ask, monkeypatch):
    run, check = ask
    monkeypatch.setattr(ask_v2, "QUESTION_SECONDS", 0.05)
    timeout = asyncio.timeout
    scopes, deadlines = [], []

    def track_timeout(seconds):
        scope = timeout(seconds)
        scopes.append((seconds, scope))
        return scope

    monkeypatch.setattr(ask_v2.asyncio, "timeout", track_timeout)

    async def generate(**kwargs):
        deadlines.append(scopes[-1][1].when())
        if len(deadlines) == 1:
            return answered(STRAY)
        await asyncio.Future()  # Cancelled by the original generation deadline.

    reply, _, _ = await run(generate)
    assert reply["message"] == REFUSED
    assert [seconds for seconds, _ in scopes] == [ask_v2.QUESTION_SECONDS]
    assert deadlines[0] is not None and deadlines == [deadlines[0]] * 2
    check.assert_not_awaited()

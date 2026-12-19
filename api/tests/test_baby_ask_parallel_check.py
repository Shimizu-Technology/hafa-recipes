"""The question check runs beside the first answer round, and nothing from that round is used until the check passes.

No paid call: the stub answers at the HTTP layer, and each call here waits for its cue, so the order is the test's.
"""

import asyncio
import json
import logging

import httpx
import pytest
from sqlalchemy import select

from app.domains.baby import ask_check, ask_timing, provider
from app.domains.baby.ask_safety import (
    CANT_ANSWER,
    CHECK_FAILED,
    DIAGNOSIS_REFUSAL,
    DOSE_REFUSAL,
    cant_answer,
)
from app.domains.baby.models import BabyAIAdmission, BabyMessage
from app.models.ai import AIInvocation
from tests import test_baby_ask_v2 as v2_tests
from tests import test_baby_integration as shared

baby_api, stub = shared.baby_api, v2_tests.stub
HEADERS, answered, enable, question = v2_tests.HEADERS, v2_tests.answered, v2_tests.enable, v2_tests.question
stub_tool, tool_call = v2_tests.stub_tool, v2_tests.tool_call
pytestmark = pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
KINDS = ("check", "round", "answer_check")


class Paced:
    """The stub's endpoints, but each kind of call first awaits its cue, and every start, end and cancel is written down."""

    def __init__(self, stub, monkeypatch):
        self.stub, self.events, self.cues = stub, [], {}
        self.started = {kind: asyncio.Event() for kind in KINDS}
        self.ended = {kind: asyncio.Event() for kind in KINDS}
        self.reservations = []
        monkeypatch.setattr(httpx, "AsyncHTTPTransport", lambda retries=0: httpx.MockTransport(self.handle))
        reserve = provider.reserve_ask

        async def recorded(*args, **kwargs):
            self.reservations.append(await reserve(*args, **kwargs))
            return self.reservations[-1]

        monkeypatch.setattr(provider, "reserve_ask", recorded)

    async def handle(self, request):
        body = json.loads(request.content)
        kind = "round"
        if body.get("text", {}).get("format", {}).get("name") == ask_check.CHECK_FORMAT:
            kind = "check" if body["instructions"] == ask_check.QUESTION_PROMPT else "answer_check"
        self.events.append(("start", kind))
        self.started[kind].set()
        try:
            if kind in self.cues:
                await self.cues[kind]()
            return self.stub.handler(request)
        except asyncio.CancelledError:
            self.events.append(("cancelled", kind))
            raise
        finally:
            self.events.append(("end", kind))
            self.ended[kind].set()

    def after(self, events, kind, *, then=0):
        async def cue():
            await asyncio.wait_for(events[kind].wait(), 3)
            await asyncio.sleep(then)
        return cue


async def ask(baby_api, **fields):
    body = question(**fields)
    # A round that is never cancelled would hang here, so a broken gate fails instead.
    response = await asyncio.wait_for(baby_api.client.post("/api/v1/baby/chat", headers=HEADERS, json=body), 15)
    assert response.status_code == 200, response.text
    return body, response.json()


async def saved(baby_api, body):
    async with baby_api.sessions() as db:
        prior = await db.get(BabyMessage, body["request_id"])
        answers = list(await db.scalars(select(BabyMessage).where(BabyMessage.role == "assistant")))
        admissions = {row.id: (row.capability, row.reserved_microusd) for row in await db.scalars(select(BabyAIAdmission))}
        invocations = [(row.capability, row.status, row.error_code) for row in await db.scalars(select(AIInvocation))]
    return prior, answers, admissions, invocations


def assert_ledger_matches(paced, admissions):
    """One row per reservation, none released as free and none left over: a cancelled call keeps its whole amount."""
    assert set(admissions) == {reservation.id for reservation in paced.reservations}
    for reservation in paced.reservations:
        assert 0 < admissions[reservation.id][1] <= reservation.amount


async def test_the_check_and_the_first_round_both_start_before_either_finishes(baby_api, stub, monkeypatch):
    await enable(baby_api)
    paced = Paced(stub, monkeypatch)
    # Each waits for the other to start: run one after the other, the check gets no verdict and Ask doesn't answer.
    paced.cues = {"check": paced.after(paced.started, "round"), "round": paced.after(paced.started, "check")}
    _, reply = await ask(baby_api)
    assert reply["message"] == "Stub answer"
    assert sorted(paced.events[:2]) == [("start", "check"), ("start", "round")]


async def test_a_flag_while_the_round_runs_cancels_it_and_saves_only_the_fixed_reply(baby_api, stub, monkeypatch, caplog):
    caplog.set_level(logging.WARNING, logger=ask_timing.__name__)
    await enable(baby_api)
    stub.question_verdict = {"asks_dose": True}
    paced = Paced(stub, monkeypatch)
    paced.cues = {"round": asyncio.Event().wait, "check": paced.after(paced.started, "round")}
    body, reply = await ask(baby_api)
    # Exactly what a flagged question got before the check ran beside the round.
    assert (reply["message"], reply["help"], reply["sources"], reply["citations"]) == (cant_answer(DOSE_REFUSAL), CANT_ANSWER, [], [])
    assert ("cancelled", "round") in paced.events and not paced.started["answer_check"].is_set()
    prior, answers, admissions, invocations = await saved(baby_api, body)
    assert prior.content["status"] == "ready" and prior.content["lease_until"] is None
    assert [answer.content["message"] for answer in answers] == [cant_answer(DOSE_REFUSAL)]
    assert answers[0].content["help"] == CANT_ANSWER and answers[0].content["citations"] == []
    # The cancelled round is on the ledger once, at its whole reservation, and in usage as cancelled.
    assert sorted(capability for capability, _ in admissions.values()) == ["baby_ask", "baby_safety"]
    assert_ledger_matches(paced, admissions)
    cancelled = next(r for r in paced.reservations if admissions[r.id][0] == "baby_ask")
    assert admissions[cancelled.id][1] == cancelled.amount
    assert ("baby_ask", "failed", "cancelled") in invocations
    line = json.loads(next(r for r in caplog.records if r.name == ask_timing.__name__).getMessage().split(" ", 1)[1])
    assert (line["outcome"], line["reason"], line["rounds"]) == ("refused", "question_check", 1)


@pytest.mark.parametrize("first", ["tool_call", "answer"])
async def test_a_flag_after_the_round_finished_runs_no_tool_and_uses_nothing_from_it(baby_api, stub, monkeypatch, first):
    calls = stub_tool(monkeypatch)
    await enable(baby_api)
    stub.question_verdict = {"asks_diagnosis": True}
    stub.replies = [tool_call() if first == "tool_call" else answered("UNCHECKED_ANSWER"), answered("UNCHECKED_ANSWER")]
    paced = Paced(stub, monkeypatch)
    # The round has finished, and asked for a tool, well before the check says no.
    paced.cues = {"check": paced.after(paced.ended, "round", then=0.3)}
    body, reply = await ask(baby_api)
    assert (reply["message"], reply["help"]) == (cant_answer(DIAGNOSIS_REFUSAL), CANT_ANSWER)
    assert calls == [] and len(stub.sent) == 1 and ("cancelled", "round") not in paced.events
    prior, answers, admissions, _ = await saved(baby_api, body)
    assert "UNCHECKED_ANSWER" not in json.dumps([answer.content for answer in answers]) + json.dumps(reply)
    assert [answer.content["message"] for answer in answers] == [cant_answer(DIAGNOSIS_REFUSAL)]
    assert sorted(capability for capability, _ in admissions.values()) == ["baby_ask", "baby_safety"]
    assert_ledger_matches(paced, admissions)


@pytest.mark.parametrize("failure", ["error", "timeout"])
async def test_a_check_that_fails_after_the_round_asked_for_a_tool_still_answers_nothing(baby_api, stub, monkeypatch, failure):
    calls = stub_tool(monkeypatch)
    await enable(baby_api)
    stub.replies = [tool_call(), answered("UNCHECKED_ANSWER")]
    paced = Paced(stub, monkeypatch)
    if failure == "error":
        stub.question_verdict = httpx.Response(500, text="down")
        paced.cues = {"check": paced.after(paced.ended, "round", then=0.3)}
    else:
        monkeypatch.setattr(ask_check, "CHECK_SECONDS", 0.5)
        paced.cues = {"check": paced.after(paced.ended, "round", then=5)}
    body, reply = await ask(baby_api)
    assert (reply["message"], reply["help"]) == (cant_answer(CHECK_FAILED), CANT_ANSWER)
    assert calls == [] and len(stub.sent) == 1
    _, answers, admissions, _ = await saved(baby_api, body)
    assert [answer.content["message"] for answer in answers] == [cant_answer(CHECK_FAILED)]
    assert_ledger_matches(paced, admissions)


async def test_the_timing_line_shows_the_check_and_the_round_overlapping(baby_api, stub, monkeypatch, caplog):
    caplog.set_level(logging.WARNING, logger=ask_timing.__name__)
    await enable(baby_api)
    paced = Paced(stub, monkeypatch)
    paced.cues = {"check": paced.after(paced.started, "round", then=0.3), "round": paced.after(paced.started, "check", then=0.3)}
    await ask(baby_api)
    lines = [r for r in caplog.records if r.name == ask_timing.__name__]
    assert len(lines) == 1
    line = json.loads(lines[0].getMessage().split(" ", 1)[1])
    assert (line["outcome"], line["rounds"], line["model_calls"]) == ("answered", 1, 3)
    check, round_ms = line["question_check_ms"], line["round_ms"][0]
    assert check >= 300 and round_ms >= 300 and line["pre_model_ms"] < check
    # Wall-clock total: the two ran at once, so it is less than their sum.
    assert max(check, round_ms) <= line["total_ms"] < check + round_ms

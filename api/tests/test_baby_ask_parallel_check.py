"""The question check runs beside the first answer round, and nothing from that round is used until the check passes.

No paid call: the stub answers at the HTTP layer, and each call here waits for its cue, so the order is the test's.
"""

import asyncio
import contextlib
import gc
import json
import logging
import time
import types
from uuid import uuid4

import anyio
import httpx
import pytest
from fastapi import HTTPException
from sqlalchemy import select, text

from app import ai_governance
from app.domains.baby import ask_check, ask_timing, ask_v2, budget, provider
from app.domains.baby.ask_safety import (
    CANT_ANSWER,
    CHECK_FAILED,
    DIAGNOSIS_REFUSAL,
    DOSE_REFUSAL,
    cant_answer,
)
from app.domains.baby.models import BabyAIAdmission, BabyMessage
from app.domains.baby.provider import ContextChanged
from app.domains.workouts.budget import BudgetError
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
        self.reservations, self.capabilities = [], {}
        monkeypatch.setattr(httpx, "AsyncHTTPTransport", lambda retries=0: httpx.MockTransport(self.handle))
        reserve = provider.reserve_ask

        async def recorded(capability, *args, **kwargs):
            self.reservations.append(await reserve(capability, *args, **kwargs))
            self.capabilities[self.reservations[-1].id] = capability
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


    def reservation(self, capability):
        return next(r for r in self.reservations if self.capabilities[r.id] == capability)


def hold_bookkeeping(monkeypatch, paced, where):
    """The round's paid reply has come back, and its settlement or its invocation record waits for release.

    So a cancel can land inside that write, where a real one is a database transaction it would roll back.
    """
    inside, release = asyncio.Event(), asyncio.Event()
    if where == "settle":
        real_settle = provider.record_settlement

        async def held(reservation, *args, **kwargs):
            if paced.capabilities.get(reservation.id) == "baby_ask":
                inside.set()
                await release.wait()
            return await real_settle(reservation, *args, **kwargs)

        monkeypatch.setattr(provider, "record_settlement", held)
    else:
        real_record = ai_governance.record_ai_invocation

        async def held(**kwargs):
            if kwargs["capability"] == "baby_ask":
                inside.set()
                await release.wait()
            return await real_record(**kwargs)

        monkeypatch.setattr(ai_governance, "record_ai_invocation", held)
    return inside, release


@pytest.fixture
async def loop_errors():
    """What the event loop reports on its own, such as "Task exception was never retrieved"."""
    loop = asyncio.get_running_loop()
    errors, previous = [], loop.get_exception_handler()
    loop.set_exception_handler(lambda _, context: errors.append(context.get("message")))
    yield errors
    loop.set_exception_handler(previous)


async def reported(loop_errors):
    gc.collect()  # An unretrieved task exception is reported when the task is collected.
    await asyncio.sleep(0)
    return loop_errors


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
    body, reply = await ask(baby_api)
    assert reply["message"] == "Stub answer"
    assert sorted(paced.events[:2]) == [("start", "check"), ("start", "round")]
    # Every finished call settled its metered usage, below what it reserved.
    _, _, admissions, _ = await saved(baby_api, body)
    assert sorted(paced.capabilities.values()) == ["baby_ask", "baby_safety", "baby_safety"]
    assert all(0 < admissions[r.id][1] < r.amount for r in paced.reservations)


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
    # Once both have started, each waits another second: they are in flight together for at least that second.
    paced.cues = {"check": paced.after(paced.started, "round", then=1), "round": paced.after(paced.started, "check", then=1)}
    await ask(baby_api)
    lines = [r for r in caplog.records if r.name == ask_timing.__name__]
    assert len(lines) == 1
    line = json.loads(lines[0].getMessage().split(" ", 1)[1])
    assert (line["outcome"], line["rounds"], line["model_calls"]) == ("answered", 1, 3)
    check, round_ms = line["question_check_ms"], line["round_ms"][0]
    assert check >= 1000 and round_ms >= 1000
    # Wall-clock time from the first model call to the answer check: the other timed phases are taken out, whatever
    # they cost under load. Run one after the other, the check and the round would take at least their sum. Together,
    # they overlap by at least the cues' second, so the window is at least that much less, give or take the small
    # untimed steps between phases; half of it is left for those.
    others = sum(line[f"{phase}_ms"] or 0 for phase in ("pre_model", "answer_check", "publish"))
    window = line["total_ms"] - others
    # Each figure is rounded to whole milliseconds on its own, so the lower bound allows a few of them.
    assert max(check, round_ms) - 5 <= window < check + round_ms - 500


@pytest.mark.parametrize("where", ["settle", "record"])
async def test_a_flag_while_the_round_records_its_paid_reply_lets_both_writes_finish(baby_api, stub, monkeypatch, where):
    await enable(baby_api)
    stub.question_verdict = {"asks_dose": True}
    paced = Paced(stub, monkeypatch)
    inside, release = hold_bookkeeping(monkeypatch, paced, where)

    async def flag_once_the_round_is_writing():
        await asyncio.wait_for(inside.wait(), 3)
        # Released after the flag has had the round cancelled, so the cancel arrives inside the write.
        asyncio.get_running_loop().call_later(0.3, release.set)

    paced.cues = {"check": flag_once_the_round_is_writing}
    body, reply = await ask(baby_api)
    assert (reply["message"], reply["help"]) == (cant_answer(DOSE_REFUSAL), CANT_ANSWER)
    _, answers, admissions, invocations = await saved(baby_api, body)
    assert [answer.content["message"] for answer in answers] == [cant_answer(DOSE_REFUSAL)]
    # The round was paid for: it settled its metered usage and it is in the invocation log.
    paid = paced.reservation("baby_ask")
    assert 0 < admissions[paid.id][1] < paid.amount
    assert ("baby_ask", "success", None) in invocations
    assert_ledger_matches(paced, admissions)
    # The reply waited for the write: the cancel arrived inside it, after the HTTP reply.
    assert ("cancelled", "round") not in paced.events and release.is_set()


async def test_at_the_attempt_limit_the_check_holds_the_last_slot_before_the_round_starts(baby_api, stub, monkeypatch):
    await enable(baby_api)
    stub.question_verdict = {"asks_dose": True}
    paced = Paced(stub, monkeypatch)
    monkeypatch.setattr(budget, "ASK_MAX_ATTEMPTS", 1)
    reserve = provider.reserve_ask

    async def slow_check(capability, *args, **kwargs):
        if capability == "baby_safety":
            await asyncio.sleep(0.3)  # A round that didn't wait for the check would take the only slot first.
        return await reserve(capability, *args, **kwargs)

    monkeypatch.setattr(provider, "reserve_ask", slow_check)
    body, reply = await ask(baby_api)
    # The flagged question's fixed reply, as when the check ran first, and not a 429.
    assert (reply["message"], reply["help"]) == (cant_answer(DOSE_REFUSAL), CANT_ANSWER)
    assert stub.sent == [] and sorted(paced.capabilities.values()) == ["baby_safety"]
    _, _, admissions, _ = await saved(baby_api, body)
    assert_ledger_matches(paced, admissions)


@pytest.mark.parametrize("failure, status", [
    (lambda: BudgetError("workouts_ai_budget_exceeded"), 429),
    (lambda: HTTPException(403, "AI permission changed"), 403),
    (lambda: ContextChanged(), 409),
], ids=["budget", "forbidden", "context_changed"])
async def test_a_check_that_raises_while_the_round_runs_raises_as_before(
    baby_api, stub, monkeypatch, loop_errors, failure, status,
):
    calls = stub_tool(monkeypatch)
    await enable(baby_api)
    paced = Paced(stub, monkeypatch)
    paced.cues = {"check": paced.after(paced.started, "round"), "round": asyncio.Event().wait}
    real = ask_check.check_question

    async def raising(*args, **kwargs):
        await real(*args, **kwargs)  # A real check: it holds its slot, and the round runs beside it.
        raise failure()

    monkeypatch.setattr(ask_check, "check_question", raising)
    body = question()
    response = await asyncio.wait_for(baby_api.client.post("/api/v1/baby/chat", headers=HEADERS, json=body), 15)
    assert response.status_code == status, response.text
    assert ("cancelled", "round") in paced.events and not paced.started["answer_check"].is_set() and calls == []
    prior, answers, admissions, invocations = await saved(baby_api, body)
    assert answers == [] and prior.content["status"] == "failed" and prior.content["lease_until"] is None
    assert ("baby_ask", "failed", "cancelled") in invocations
    assert_ledger_matches(paced, admissions)
    assert await reported(loop_errors) == []


async def test_a_round_that_fails_before_the_check_flags_still_gets_the_fixed_reply(baby_api, stub, monkeypatch, loop_errors):
    await enable(baby_api)
    stub.question_verdict = {"asks_diagnosis": True}
    stub.replies = [httpx.Response(400, json={"error": {"message": "bad request"}})]
    paced = Paced(stub, monkeypatch)
    paced.cues = {"check": paced.after(paced.ended, "round", then=0.3)}
    body, reply = await ask(baby_api)
    assert (reply["message"], reply["help"]) == (cant_answer(DIAGNOSIS_REFUSAL), CANT_ANSWER)
    assert len(stub.sent) == 1  # One try: a 400 is not retried.
    _, answers, admissions, invocations = await saved(baby_api, body)
    assert [answer.content["message"] for answer in answers] == [cant_answer(DIAGNOSIS_REFUSAL)]
    assert ("baby_ask", "failed", "baby_provider_failed") in invocations
    assert_ledger_matches(paced, admissions)
    assert await reported(loop_errors) == []


async def test_a_client_that_leaves_cancels_both_and_the_paid_round_still_settles(baby_api, stub, monkeypatch, loop_errors):
    await enable(baby_api)
    paced = Paced(stub, monkeypatch)
    inside, release = hold_bookkeeping(monkeypatch, paced, "settle")
    paced.cues = {"check": asyncio.Event().wait}  # The check is still waiting for its verdict when the client leaves.
    body = question()
    request = asyncio.create_task(baby_api.client.post("/api/v1/baby/chat", headers=HEADERS, json=body))
    await asyncio.wait_for(inside.wait(), 5)
    request.cancel()
    asyncio.get_running_loop().call_later(0.3, release.set)
    with pytest.raises(asyncio.CancelledError):
        await asyncio.wait_for(request, 5)
    # Both tasks are over: the check was cancelled in flight, and the round's paid reply settled and was recorded.
    _, answers, admissions, invocations = await saved(baby_api, body)
    assert answers == []
    paid = paced.reservation("baby_ask")
    assert 0 < admissions[paid.id][1] < paid.amount
    assert ("baby_ask", "success", None) in invocations and ("baby_safety", "failed", "cancelled") in invocations
    assert_ledger_matches(paced, admissions)
    assert ("cancelled", "check") in paced.events and paced.ended["check"].is_set() and release.is_set()
    assert await reported(loop_errors) == []


@contextlib.contextmanager
def loop_ticks():
    """How many times the event loop runs its ready callbacks: a task that is woken again and again shows here."""
    loop = asyncio.get_running_loop()
    real, ticks = loop._run_once, [0]

    def counted():
        ticks[0] += 1
        real()

    loop._run_once = counted
    try:
        yield ticks
    finally:
        del loop._run_once


async def slow_write(written, name, seconds=0.2):
    await asyncio.sleep(seconds)  # A settlement or an invocation record, as long as a slow database makes it.
    written.append(name)
    return name


# Each of these takes 200 ms of waiting. A task woken on every tick of the loop takes hundreds; an idle one, a few.
TICKS_WHILE_WAITING = 40


@pytest.mark.parametrize("how", ["cancel", "move_on_after"])
async def test_an_anyio_cancel_during_the_bookkeeping_write_ends_its_own_scope_without_spinning(how):
    written, leaked = [], None
    with loop_ticks() as ticks:
        try:
            with anyio.move_on_after(0.05) if how == "move_on_after" else anyio.CancelScope() as scope:
                if how == "cancel":
                    asyncio.get_running_loop().call_later(0.05, scope.cancel)
                await provider.finish_uncancelled(slow_write(written, "settle"))
                pytest.fail("The cancel was lost")
        except asyncio.CancelledError as raw:
            leaked = raw
    # The scope took back its own cancel: nothing raw got past it, as it would through Starlette's task group.
    assert leaked is None and scope.cancelled_caught
    assert written == ["settle"] and ticks[0] < TICKS_WHILE_WAITING


@pytest.mark.parametrize("when", ["while_the_check_runs", "while_the_round_is_joined"])
async def test_an_anyio_cancel_through_the_question_check_joins_both_writes_and_ends_its_scope(monkeypatch, when):
    """A client that leaves (Starlette cancels the request's scope): while both calls are in flight, or while the
    coordinator's finally is joining the round a flag cancelled."""
    monkeypatch.setattr(ask_v2, "room_beside_check", lambda reservation: True)
    written, leaked, at_return = [], None, None
    held = budget.Reservation(uuid4(), "owner", 1, "gpt-6-luna")

    async def paid_call(name, reply_after):
        try:
            await asyncio.sleep(reply_after)
        finally:
            await provider.finish_uncancelled(slow_write(written, name))  # Its bookkeeping, whatever ended it.

    async def check():
        provider.ask_call_admitted.get()(held)
        if when == "while_the_check_runs":
            await paid_call("check", 10)
        await asyncio.sleep(0.02)
        return {"message": "fixed reply"}

    async def answer(checked):
        await paid_call("round", 10)

    with loop_ticks() as ticks:
        try:
            with anyio.CancelScope() as scope:
                asyncio.get_running_loop().call_later(0.08, scope.cancel)
                try:
                    await ask_v2.alongside_question_check(check, answer)
                finally:
                    at_return = sorted(written)
                pytest.fail("The cancel was lost")
        except asyncio.CancelledError as raw:
            leaked = raw
    assert leaked is None and scope.cancelled_caught
    # Both calls' writes were over before it returned.
    assert at_return == (["check", "round"] if when == "while_the_check_runs" else ["round"])
    assert ticks[0] < TICKS_WHILE_WAITING


@pytest.mark.parametrize("how", ["task_cancel", "asyncio_timeout", "anyio_scope"])
async def test_a_stalled_bookkeeping_write_is_cut_off_and_the_cancel_still_propagates(monkeypatch, how):
    monkeypatch.setattr(provider, "BOOKKEEPING_SECONDS", 0.3)
    abandoned, write_cancelled = [], asyncio.Event()

    async def stalled_write():
        try:
            await asyncio.Event().wait()  # A database that never answers, a pool with no connection, a held lock.
        except asyncio.CancelledError:
            write_cancelled.set()
            raise

    def bookkeeping():
        return provider.finish_uncancelled(stalled_write(), abandoned=lambda: abandoned.append(True))

    async def call():
        if how == "asyncio_timeout":
            async with asyncio.timeout(0.05):
                await bookkeeping()
        elif how == "anyio_scope":
            with anyio.CancelScope() as scope:
                asyncio.get_running_loop().call_later(0.05, scope.cancel)
                await bookkeeping()
            return scope.cancelled_caught
        else:
            await bookkeeping()

    started = time.monotonic()
    task = asyncio.create_task(call())
    if how == "task_cancel":
        asyncio.get_running_loop().call_later(0.05, task.cancel)
    done, _ = await asyncio.wait({task}, timeout=3)
    assert task in done, "The stalled write held the cancel past its bound"
    assert time.monotonic() - started < 2
    # The cancel still came out as itself.
    if how == "task_cancel":
        assert task.cancelled()
    elif how == "asyncio_timeout":
        assert isinstance(task.exception(), TimeoutError)
    else:
        assert task.result() is True
    await asyncio.wait_for(write_cancelled.wait(), 1)
    assert abandoned == [True]


def contend_settle(monkeypatch, paced, baby_api, *, holding=4):
    """While the round settles, another transaction holds the budget lock, for ``holding`` seconds or until the
    settlement gives up. Returns (inside, released)."""
    inside, released = asyncio.Event(), asyncio.Event()
    real_settle = provider.record_settlement

    async def contended(reservation, *args, **kwargs):
        if paced.capabilities.get(reservation.id) != "baby_ask":
            return await real_settle(reservation, *args, **kwargs)
        try:
            async with baby_api.sessions() as other:
                await other.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": budget.LOCK_ID})
                settling = asyncio.ensure_future(real_settle(reservation, *args, **kwargs))
                inside.set()
                try:
                    await asyncio.wait({settling}, timeout=holding)
                except asyncio.CancelledError:
                    settling.cancel()  # Cut off: the settlement goes with it, before the lock is free.
                    raise
                finally:
                    await other.rollback()
                return await settling
        finally:
            released.set()

    monkeypatch.setattr(provider, "record_settlement", contended)
    return inside, released


async def test_a_settlement_behind_a_held_lock_gives_up_and_keeps_the_reservation(baby_api, stub, monkeypatch):
    await enable(baby_api)
    monkeypatch.setattr(budget, "SETTLE_LOCK_TIMEOUT", "200ms")
    paced = Paced(stub, monkeypatch)
    paced.cues = {"round": paced.after(paced.ended, "check", then=0.2)}
    _, released = contend_settle(monkeypatch, paced, baby_api)
    started = time.monotonic()
    body, reply = await ask(baby_api)
    assert reply["message"] == "Stub answer"
    assert time.monotonic() - started < 3  # Not the 4 s the other transaction holds the lock.
    await asyncio.wait_for(released.wait(), 3)
    _, _, admissions, _ = await saved(baby_api, body)
    paid = paced.reservation("baby_ask")
    assert admissions[paid.id][1] == paid.amount  # Not settled, so not released: the whole reservation stays.
    assert_ledger_matches(paced, admissions)


@pytest.mark.parametrize("where", ["settle", "record"])
async def test_a_flag_while_the_rounds_write_is_stalled_cuts_the_write_off_and_still_replies(
    baby_api, stub, monkeypatch, caplog, where,
):
    caplog.set_level(logging.WARNING)
    await enable(baby_api)
    monkeypatch.setattr(provider, "BOOKKEEPING_SECONDS", 0.3)
    stub.question_verdict = {"asks_dose": True}
    paced = Paced(stub, monkeypatch)
    if where == "settle":
        inside, released = contend_settle(monkeypatch, paced, baby_api)
    else:
        inside, _ = hold_bookkeeping(monkeypatch, paced, "record")  # Never released.

    async def flag_once_the_round_is_writing():
        await asyncio.wait_for(inside.wait(), 3)

    paced.cues = {"check": flag_once_the_round_is_writing}
    started = time.monotonic()
    body, reply = await ask(baby_api)
    assert (reply["message"], reply["help"]) == (cant_answer(DOSE_REFUSAL), CANT_ANSWER)
    assert time.monotonic() - started < 3
    _, answers, admissions, invocations = await saved(baby_api, body)
    assert [answer.content["message"] for answer in answers] == [cant_answer(DOSE_REFUSAL)]
    paid = paced.reservation("baby_ask")
    messages = [record.getMessage() for record in caplog.records]
    if where == "settle":
        await asyncio.wait_for(released.wait(), 3)
        _, _, admissions, _ = await saved(baby_api, body)
        assert admissions[paid.id][1] == paid.amount  # Cut off before it settled: the whole reservation stays.
        assert "baby_ai_settle_abandoned" in messages and ("baby_ask", "success", None) in invocations
    else:
        assert 0 < admissions[paid.id][1] < paid.amount  # Settled before the record stalled.
        assert not any(capability == "baby_ask" for capability, _, _ in invocations)
        assert any('"event":"ai_provenance_write_failed"' in message for message in messages)
    assert_ledger_matches(paced, admissions)


async def test_with_room_only_for_the_checks_retry_it_runs_first_and_a_flag_is_not_a_429(baby_api, stub, monkeypatch):
    await enable(baby_api)
    monkeypatch.setattr(budget, "ASK_MAX_ATTEMPTS", 2)
    stub.question_verdict = {"asks_dose": True}
    paced = Paced(stub, monkeypatch)
    tries, real_reply = [], stub.check_reply

    def busy_first(body):
        if body["instructions"] == ask_check.QUESTION_PROMPT and not tries:
            tries.append("busy")
            return httpx.Response(503, text="busy")
        return real_reply(body)

    monkeypatch.setattr(stub, "check_reply", busy_first)

    async def first_try_waits_for_a_round():
        if not tries:  # A round started beside the check would hold the second slot by the time the 503 comes back.
            waiting = asyncio.ensure_future(paced.started["round"].wait())
            await asyncio.wait({waiting}, timeout=0.3)
            waiting.cancel()

    paced.cues = {"check": first_try_waits_for_a_round}
    body, reply = await ask(baby_api)
    # The flagged question's fixed reply, as when the check ran first, and not a 429.
    assert (reply["message"], reply["help"]) == (cant_answer(DOSE_REFUSAL), CANT_ANSWER)
    assert tries == ["busy"] and stub.sent == [] and sorted(paced.capabilities.values()) == ["baby_safety", "baby_safety"]
    _, _, admissions, _ = await saved(baby_api, body)
    assert_ledger_matches(paced, admissions)


async def test_waiting_only_for_the_checks_verdict_does_not_count_against_the_answers_limit(baby_api, stub, monkeypatch):
    """Scaled down from 130 s: round 1 is back at once, the check passes a second later, and the two later rounds
    take 1.2 s. Run one after the other, the answer's limit started after the check, so they fit in 2 s."""
    calls = stub_tool(monkeypatch)
    await enable(baby_api)
    monkeypatch.setattr(ask_v2, "QUESTION_SECONDS", 2)
    stub.replies = [tool_call(), tool_call(call_id="call_2"), answered()]
    paced = Paced(stub, monkeypatch)
    rounds = []

    async def later_rounds_take_time():
        rounds.append(None)
        if len(rounds) > 1:
            await asyncio.sleep(0.6)

    paced.cues = {"check": paced.after(paced.ended, "round", then=1), "round": later_rounds_take_time}
    body, reply = await ask(baby_api)
    assert reply["message"] == "Stub answer"
    assert len(rounds) == 3 and len(calls) == 2
    # The first round really was back before the verdict, so its wait was the check's alone.
    assert paced.events.index(("end", "round")) < paced.events.index(("end", "check"))


async def test_a_round_whose_room_was_taken_after_the_check_was_admitted_waits_for_the_verdict(baby_api, stub, monkeypatch):
    await enable(baby_api)
    paced = Paced(stub, monkeypatch)
    reserve, taken = provider.reserve_ask, []

    async def someone_else_spends_first(capability, *args, **kwargs):
        if capability == "baby_ask" and not taken:
            # Another person's call, admitted between the check's snapshot and this round: the day keeps room for
            # this round's own tries, but no longer for the check's retries beside them.
            async with baby_api.sessions() as db:
                total, _, _ = await budget.spent(db, None, BabyAIAdmission.capability.in_(budget.ASK_CAPABILITIES))
                row = BabyAIAdmission(app_user_id=None, generation=1, capability="baby_ask",
                                      reserved_microusd=budget.GLOBAL_DAILY_CAP - total - 2 * ask_v2._round_bound(),
                                      created_at=budget.now())
                db.add(row)
                await db.commit()
                taken.append(row.id)
        return await reserve(capability, *args, **kwargs)

    monkeypatch.setattr(provider, "reserve_ask", someone_else_spends_first)

    async def check_waits_a_little_for_a_round():
        waiting = asyncio.ensure_future(paced.started["round"].wait())
        await asyncio.wait({waiting}, timeout=0.3)
        waiting.cancel()

    paced.cues = {"check": check_waits_a_little_for_a_round}
    body, reply = await ask(baby_api)
    assert reply["message"] == "Stub answer" and taken
    # Kept sequential, as when there wasn't room to begin with: the round went out once the check was done.
    assert paced.events.index(("start", "round")) > paced.events.index(("end", "check"))
    _, _, admissions, _ = await saved(baby_api, body)
    # Nothing was reserved up front for the round that waited: one row per call that went out.
    del admissions[taken[0]]
    assert sorted(paced.capabilities.values()) == ["baby_ask", "baby_safety", "baby_safety"]
    assert_ledger_matches(paced, admissions)


async def test_an_overrun_is_rejected_even_when_its_settlement_write_is_cut_off(baby_api, stub, monkeypatch, caplog):
    caplog.set_level(logging.WARNING)
    await enable(baby_api)
    monkeypatch.setattr(provider, "BOOKKEEPING_SECONDS", 0.3)
    overrun = answered()
    overrun["usage"] = {**overrun["usage"], "input_tokens": 1_000_000}  # Far past what the round reserved.
    stub.replies = [overrun]
    paced = Paced(stub, monkeypatch)
    hold_bookkeeping(monkeypatch, paced, "settle")  # Never released: the write is cut off at the bound.
    body = question()
    started = time.monotonic()
    response = await asyncio.wait_for(baby_api.client.post("/api/v1/baby/chat", headers=HEADERS, json=body), 15)
    assert time.monotonic() - started < 5
    assert response.status_code != 200, response.text
    _, answers, admissions, _ = await saved(baby_api, body)
    assert answers == []
    messages = [record.getMessage() for record in caplog.records]
    assert "baby_ai_settle_abandoned" in messages
    assert any(message.startswith("baby_ai_reservation_overrun") for message in messages)
    paid = paced.reservation("baby_ask")
    assert admissions[paid.id][1] == paid.amount  # Cut off: the whole reservation stays.


def held(amount, room):
    return budget.Reservation(uuid4(), "owner", amount, "gpt-6-luna", room=room)


@pytest.mark.parametrize("attempts, owner_microusd, global_microusd, expected", [
    (5, 0, 0, True),  # Exactly enough: two retries and three calls beside, need = 2 * 100 + 3 * 1000.
    (4, 0, 0, False),
    (5, -1, 0, False),
    (5, 0, -1, False),
], ids=["exact", "one_attempt_short", "owner_one_short", "global_one_short"])
def test_leaves_room_at_its_exact_boundaries(attempts, owner_microusd, global_microusd, expected):
    need = 2 * 100 + 3 * 1000
    reservation = held(100, (attempts, need + owner_microusd, need + global_microusd))
    assert budget.leaves_room(reservation, retries=2, beside=[1000] * 3) is expected


@pytest.mark.parametrize("attempts, owner_microusd, global_microusd, expected", [
    (5, 0, 0, True),
    (4, 0, 0, False),
    (5, -1, 0, False),
    (5, 0, -1, False),
], ids=["exact", "one_attempt_short", "owner_one_short", "global_one_short"])
def test_room_beside_check_at_its_exact_boundaries(monkeypatch, attempts, owner_microusd, global_microusd, expected):
    settings = types.SimpleNamespace(baby_ask_model="gpt-6-luna", ai_model_pricing={
        "gpt-6-luna": {"input_per_million": 0.10, "cached_input_per_million": 0.01, "output_per_million": 0.50},
    })
    monkeypatch.setattr(ask_v2, "get_settings", lambda: settings)
    monkeypatch.setattr(budget, "get_settings", lambda: settings)
    bound = ask_v2._round_bound()
    assert bound and len(provider.RETRY_DELAYS) == 2
    need = 2 * 100 + 3 * bound  # The check's two retries and the round's three tries, each at its largest.
    assert ask_v2.room_beside_check(held(100, (attempts, need + owner_microusd, need + global_microusd))) is expected
    assert ask_v2.room_beside_check(held(100, None)) is False

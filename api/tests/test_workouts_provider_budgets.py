"""Provider-boundary budgets; all transports/audio are fake, never paid."""

# ruff: noqa: F811 -- imported isolated PostgreSQL fixtures
import asyncio
import json
import logging

import httpx
import pytest
from fastapi import HTTPException
from pydantic import SecretStr
from sqlalchemy import select

from app import ai_governance, config, db
from app.ai_governance import AIInvocationTracker, ai_usage_metrics
from app.domains.workouts import coach, extraction
from app.domains.workouts.budget import BudgetGuard
from app.domains.workouts.budget_models import WorkoutsAIAdmission
from app.domains.workouts.coach import CoachFailure, ProductionCoachProvider
from app.domains.workouts.extraction import (
    ExtractionFailure,
    ProductionExtractionProvider,
    SourceBundle,
    SourceMetadata,
    SourcePart,
)
from app.models.ai import AIInvocation
from app.services.video import video_service
from tests.test_workout_extraction import TEXT, FakeAcquirer, complete_workout, evidence
from tests.test_workouts_ai_budget import LUNA, budget_api, policy  # noqa: F401
from tests.test_workouts_data_integration import DATABASE_URL, data_api, settings  # noqa: F401
from tests.workouts_provider_fakes import FakeBudget


class Tracker:
    async def mark_dispatched(self, request, **kwargs):
        pass

    selected_model = None
    attempts = []

    def __init__(self, **values):
        self.model = self.selected_model or values["primary_model"]
        self.status = None
        self.values = values
        self.attempts.append(self)

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return False

    def succeed(self, response=None):
        self.status = "success"

    def fail(self, code, response=None):
        self.status = code


@pytest.fixture
async def provider_environment(monkeypatch):
    configured = settings(workouts_imports_enabled=True, workouts_ai_enabled=True).model_copy(
        update={
            "environment": "development",
            "allow_paid_ai_in_development": True,
            "workout_extraction_model": "gpt-5.6-luna",
            "workout_extraction_fallback_model": "gpt-5.6-terra",
            "workout_coach_model": "gpt-5.6-luna",
            "transcription_model": "whisper-1",
        }
    )
    monkeypatch.setattr(config, "get_settings", lambda: configured)
    monkeypatch.setattr(coach, "get_settings", lambda: configured)
    monkeypatch.setattr(ai_governance, "AIInvocationTracker", Tracker)
    Tracker.attempts, Tracker.selected_model = [], None
    return configured


@pytest.mark.parametrize("kind", ["extraction", "coach"])
async def test_configured_development_key_is_used_in_transport(
    provider_environment, monkeypatch, kind
):
    configured = provider_environment.model_copy(
        update={
            "openai_api_key": "synthetic-shared-key",
            "workouts_development_ai_api_key": SecretStr("synthetic-workouts-development-key"),
        }
    )
    monkeypatch.setattr(config, "get_settings", lambda: configured)
    monkeypatch.setattr(coach, "get_settings", lambda: configured)
    assert "synthetic-workouts-development-key" not in repr(configured)
    calls = []

    class Client:
        def __init__(self, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def post(self, url, **kwargs):
            assert kwargs["headers"]["Authorization"] == "Bearer synthetic-workouts-development-key"
            calls.append(url)
            return Response(completion() if kind == "extraction" else coach_response())

    monkeypatch.setattr(extraction.httpx, "AsyncClient", Client)
    if kind == "extraction":
        await ProductionExtractionProvider(budget_guard=FakeBudget()).extract(source())
    else:
        await ProductionCoachProvider(budget_guard=FakeBudget()).respond([], tools=[])
    assert len(calls) == 1


@pytest.mark.parametrize("kind", ["extraction", "coach"])
async def test_missing_development_key_cannot_borrow_shared_key(
    provider_environment, monkeypatch, kind
):
    calls = install_http(monkeypatch)
    assert provider_environment.workouts_development_ai_api_key is None
    if kind == "extraction":
        with pytest.raises(ExtractionFailure, match="paid_provider_disabled"):
            await ProductionExtractionProvider(budget_guard=FakeBudget()).extract(source())
    else:
        with pytest.raises(CoachFailure, match="provider_disabled"):
            await ProductionCoachProvider(budget_guard=FakeBudget()).respond([], tools=[])
    assert calls == []


def source():
    return SourceBundle(SourceMetadata(), [SourcePart("provided_text", TEXT)])


class Response:
    status_code = 200
    content = b"synthetic"

    def __init__(self, data):
        self.data = data

    def json(self):
        return self.data


def completion(value=None):
    return {
        "choices": [
            {
                "finish_reason": "stop",
                "message": {
                    "content": json.dumps(value if value is not None else complete_workout())
                },
            }
        ],
        "usage": {"prompt_tokens": 1, "completion_tokens": 1},
    }


def coach_response():
    return {
        "id": "fake",
        "status": "completed",
        "usage": {"input_tokens": 2, "output_tokens": 1},
        "output": [
            {"type": "message", "content": [{"type": "output_text", "text": "Synthetic reply"}]}
        ],
    }


def install_http(monkeypatch, *, values=None, callback=None):
    captured = []

    class Transport:
        def __init__(self, *, retries):
            assert retries == 0
            self.retries = retries

    monkeypatch.setattr(extraction.httpx, "AsyncHTTPTransport", Transport)

    class Client:
        def __init__(self, **kwargs):
            self.values = kwargs
            assert kwargs["transport"].retries == 0

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def post(self, url, **kwargs):
            captured.append((url, kwargs["json"]))
            if callback:
                return await callback(captured)
            value = values[len(captured) - 1] if values else completion()
            return Response(value)

    monkeypatch.setattr(extraction.httpx, "AsyncClient", Client)
    return captured


@pytest.mark.parametrize("optional", ["zero_load", "load", "reversed_reps", "both"])
async def test_optional_dependencies_preserve_all_source_exercises(
    provider_environment, monkeypatch, optional
):
    raw = complete_workout()
    item = raw["blocks"][0]["exercises"][0]
    item["duration_seconds"] = 20
    item["evidence"].append(evidence("duration_seconds", "20 seconds"))
    if optional in {"zero_load", "load", "both"}:
        item.update(load=0 if optional == "zero_load" else 20, load_unit="kg", load_convention=None)
        item["evidence"].append(evidence("load", "20kg"))
    if optional in {"reversed_reps", "both"}:
        item.update(reps_min=12, reps_max=8)
    raw["blocks"][0]["exercises"] = [json.loads(json.dumps(item)) for _ in range(6)]
    calls = install_http(monkeypatch, values=[completion(raw)])
    guard = FakeBudget()
    bundle = SourceBundle(
        SourceMetadata(
            url="https://www.instagram.com/reel/DecwoqXS9ts/",
            title="Source workout",
            creator="Creator",
        ),
        [SourcePart("provided_text", TEXT + "\n20 seconds; creator uses 20kg.")],
    )
    provider = ProductionExtractionProvider(budget_guard=guard, development_api_key="synthetic")
    result = await extraction.WorkoutExtractor(provider, FakeAcquirer(bundle)).extract(
        extraction.ExtractionRequest(kind="url", source_url=bundle.metadata.url, ai_consent=True)
    )
    assert result.status == "incomplete" and result.error_code is None
    assert result.workout.source_creator == "Creator"
    exercises = result.workout.blocks[0].exercises
    assert len(exercises) == 6
    assert all(
        item.name == "Squat" and item.duration_seconds == 20 and item.sets == 3
        for item in exercises
    )
    if optional in {"zero_load", "load", "both"}:
        assert all(
            item.load is item.load_unit is item.load_convention is None for item in exercises
        )
        assert any(entry.field == "load" and entry.wording == "20kg" for entry in result.evidence)
    if optional in {"reversed_reps", "both"}:
        assert all(item.reps_min is item.reps_max is None for item in exercises)
    assert len(result.warnings) == (12 if optional == "both" else 6)
    assert len(calls) == len(guard.reservations) == 1 and guard.outcomes == ["success"]


@pytest.mark.parametrize(
    "invalid", [{"name": ""}, {"sets": "invalid"}, {"load": -1}, {"unknown": 1}]
)
async def test_optional_repairs_do_not_hide_strict_invalid_fields(
    provider_environment, monkeypatch, invalid
):
    raw = complete_workout()
    raw["blocks"][0]["exercises"][0].update(
        {"load": 20, "load_unit": None, "load_convention": None} | invalid
    )
    calls = install_http(monkeypatch, values=[completion(raw), completion(raw)])
    bundle, guard = source(), FakeBudget()
    with pytest.raises(ExtractionFailure, match="provider_invalid_response"):
        await ProductionExtractionProvider(
            budget_guard=guard, development_api_key="synthetic"
        ).extract(bundle)
    assert len(calls) == len(guard.reservations) == 2
    assert guard.outcomes == ["failed", "failed"] and bundle.warnings == []


async def test_denied_fallback_preserves_primary_validation_failure(
    provider_environment, monkeypatch
):
    calls = install_http(monkeypatch, values=[completion({"ingredients": []})])
    bundle, guard = source(), FakeBudget(deny_at=2)
    with pytest.raises(ExtractionFailure, match="provider_invalid_response"):
        await ProductionExtractionProvider(
            budget_guard=guard, development_api_key="synthetic"
        ).extract(bundle)
    assert len(calls) == 1 and len(guard.reservations) == 2
    assert bundle.metadata.coverage_notes == [
        "Fallback extraction was not called: workouts_ai_budget_exceeded."
    ]
    assert Tracker.attempts[-1].status == "workouts_ai_budget_exceeded"


@pytest.mark.parametrize("kind", ["extraction", "coach"])
async def test_denied_admission_means_zero_http_calls(provider_environment, monkeypatch, kind):
    calls = install_http(monkeypatch)
    guard = FakeBudget(deny_at=1)
    if kind == "extraction":
        with pytest.raises(ExtractionFailure) as caught:
            await ProductionExtractionProvider(
                development_api_key="fake", budget_guard=guard
            ).extract(source())
        assert caught.value.code == "workouts_ai_budget_exceeded"
    else:
        with pytest.raises(CoachFailure) as caught:
            await ProductionCoachProvider(development_api_key="fake", budget_guard=guard).respond(
                [], tools=[]
            )
        assert str(caught.value) == "workouts_ai_budget_exceeded"
    assert calls == [] and guard.outcomes == []
    assert Tracker.attempts[0].status == "workouts_ai_budget_exceeded"


async def test_each_fallback_has_separate_selected_model_envelope(
    provider_environment, monkeypatch
):
    calls = install_http(monkeypatch, values=[completion({"ingredients": []}), completion()])
    guard = FakeBudget()
    await ProductionExtractionProvider(development_api_key="fake", budget_guard=guard).extract(
        source()
    )
    assert [model for _, model, _ in guard.reservations] == ["gpt-5.6-luna", "gpt-5.6-terra"]
    assert guard.outcomes == ["failed", "success"]
    for (_, payload), (_, model, envelope) in zip(calls, guard.reservations):
        assert payload["model"] == model
        assert payload["max_completion_tokens"] == envelope.max_output_tokens == 6000
        assert payload["service_tier"] == envelope.service_tier == "default"
        assert payload["store"] is False and envelope.sdk_max_retries == 0


async def test_denied_fallback_does_not_send_second_http_call(provider_environment, monkeypatch):
    calls = install_http(monkeypatch, values=[completion({"ingredients": []})])
    guard = FakeBudget(deny_at=2)
    with pytest.raises(ExtractionFailure, match="provider_invalid_response"):
        await ProductionExtractionProvider(development_api_key="fake", budget_guard=guard).extract(
            source()
        )
    assert len(calls) == 1 and guard.outcomes == ["failed"]


async def test_canary_selected_model_is_reserved_and_sent(provider_environment, monkeypatch):
    Tracker.selected_model = "gpt-5.6-terra"
    calls = install_http(monkeypatch)
    guard = FakeBudget()
    await ProductionExtractionProvider(development_api_key="fake", budget_guard=guard).extract(
        source()
    )
    assert calls[0][1]["model"] == guard.reservations[0][1] == Tracker.selected_model


async def test_real_guard_denies_terra_before_database_or_transport(
    provider_environment, monkeypatch
):
    def no_sessions():
        raise AssertionError("Over-cap Terra admission incorrectly connected")

    Tracker.selected_model = "gpt-5.6-terra"
    calls = install_http(monkeypatch)
    guard = BudgetGuard(policy(), session_factory=no_sessions)
    with pytest.raises(ExtractionFailure, match="workouts_ai_attempt_cap_exceeded"):
        await ProductionExtractionProvider(development_api_key="fake", budget_guard=guard).extract(
            source()
        )
    assert calls == []
    assert len(Tracker.attempts) == 1
    assert Tracker.attempts[0].status == "workouts_ai_attempt_cap_exceeded"


async def test_each_coach_round_has_own_envelope_and_standard_tier(
    provider_environment, monkeypatch
):
    calls = install_http(monkeypatch, values=[coach_response(), coach_response()])
    guard = FakeBudget()
    provider = ProductionCoachProvider(development_api_key="fake", budget_guard=guard)
    tools = [{"type": "function", "name": "synthetic", "parameters": {}}]
    await provider.respond([], tools=tools)
    await provider.respond([], tools=[])
    assert len(calls) == len(guard.reservations) == 2
    assert guard.outcomes == ["success", "success"]
    for (_, payload), (capability, model, envelope) in zip(calls, guard.reservations):
        assert capability == "workout_coach" and model == payload["model"]
        assert envelope.endpoint == "responses"
        assert payload["max_output_tokens"] == envelope.max_output_tokens == 1800
        assert envelope.function_tools is bool(payload["tools"])
        assert payload["service_tier"] == envelope.service_tier == "default"
        assert payload["store"] is False and envelope.sdk_max_retries == 0


@pytest.mark.parametrize("kind", ["extraction", "coach"])
async def test_provider_cancellation_records_consumed_cancelled_outcome(
    provider_environment, monkeypatch, kind
):
    async def cancel(_):
        raise asyncio.CancelledError()

    calls = install_http(monkeypatch, callback=cancel)
    guard = FakeBudget()
    with pytest.raises(asyncio.CancelledError):
        if kind == "extraction":
            await ProductionExtractionProvider(
                development_api_key="fake", budget_guard=guard
            ).extract(source())
        else:
            await ProductionCoachProvider(development_api_key="fake", budget_guard=guard).respond(
                [], tools=[]
            )
    assert len(calls) == 1 and guard.outcomes == ["cancelled"]
    assert Tracker.attempts[0].status == "cancelled"


def install_audio(monkeypatch, *, value="Synthetic transcript", error=None):
    import openai

    calls, clients = [], []

    class Client:
        def __init__(self, **kwargs):
            clients.append(kwargs)
            self.audio = self
            self.transcriptions = self

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def create(self, **kwargs):
            calls.append(kwargs)
            if error:
                raise error
            return value

    monkeypatch.setattr(openai, "AsyncOpenAI", Client)
    return clients, calls


@pytest.mark.parametrize("duration", [None, 0, -1, True, float("nan"), float("inf"), 1801])
async def test_invalid_independent_audio_probe_means_no_provider(
    provider_environment, monkeypatch, tmp_path, duration
):
    async def probe(_):
        return duration

    monkeypatch.setattr(video_service, "_get_media_duration", probe)
    clients, calls = install_audio(monkeypatch)
    guard = FakeBudget()
    with pytest.raises(ExtractionFailure, match="audio_duration_unverified"):
        await ProductionExtractionProvider(
            development_api_key="fake", budget_guard=guard
        ).transcribe(str(tmp_path / "not-required.mp3"))
    assert clients == calls == guard.reservations == []


async def test_probe_failure_is_safe_and_prevents_audio_call(
    provider_environment, monkeypatch, tmp_path
):
    async def probe(_):
        raise RuntimeError("PRIVATE PATH")

    monkeypatch.setattr(video_service, "_get_media_duration", probe)
    clients, calls = install_audio(monkeypatch)
    with pytest.raises(ExtractionFailure, match="audio_duration_unverified"):
        await ProductionExtractionProvider(
            development_api_key="fake", budget_guard=FakeBudget()
        ).transcribe(str(tmp_path / "missing"))
    assert clients == calls == []


async def test_audio_reserves_verified_rounded_bound_and_no_sdk_retry(
    provider_environment, monkeypatch, tmp_path
):
    path = tmp_path / "bounded.mp3"
    path.write_bytes(b"synthetic-not-real-audio")
    observed = []

    async def probe(value):
        observed.append(value)
        return 61.25

    monkeypatch.setattr(video_service, "_get_media_duration", probe)
    clients, calls = install_audio(monkeypatch)
    guard = FakeBudget()
    assert (
        await ProductionExtractionProvider(
            development_api_key="fake", budget_guard=guard
        ).transcribe(str(path))
        == "Synthetic transcript"
    )
    assert observed == [str(path)]
    capability, model, envelope = guard.reservations[0]
    assert capability == "workout_transcription" and model == calls[0]["model"] == "whisper-1"
    assert envelope.audio_duration_verified and envelope.audio_seconds_upper_bound == 62
    assert clients[0]["max_retries"] == envelope.sdk_max_retries == 0
    assert clients[0]["base_url"] == "https://api.openai.com/v1"
    assert guard.outcomes == ["success"]


async def test_audio_budget_denial_creates_no_sdk_client(
    provider_environment, monkeypatch, tmp_path
):
    async def probe(_):
        return 45.0

    monkeypatch.setattr(video_service, "_get_media_duration", probe)
    clients, calls = install_audio(monkeypatch)
    with pytest.raises(ExtractionFailure, match="workouts_ai_budget_exceeded"):
        await ProductionExtractionProvider(
            development_api_key="fake", budget_guard=FakeBudget(deny_at=1)
        ).transcribe(str(tmp_path / "not-opened"))
    assert clients == calls == []


@pytest.mark.parametrize(
    "error", [asyncio.CancelledError(), RuntimeError("PRIVATE PROVIDER AUDIO DETAILS")]
)
async def test_audio_failure_or_cancellation_never_refunds(
    provider_environment, monkeypatch, tmp_path, error
):
    async def probe(_):
        return 40.0

    monkeypatch.setattr(video_service, "_get_media_duration", probe)
    path = tmp_path / "bounded.mp3"
    path.write_bytes(b"synthetic")
    _, calls = install_audio(monkeypatch, error=error)
    guard = FakeBudget()
    with pytest.raises(
        asyncio.CancelledError if isinstance(error, asyncio.CancelledError) else ExtractionFailure
    ):
        await ProductionExtractionProvider(
            development_api_key="fake", budget_guard=guard
        ).transcribe(str(path))
    assert len(calls) == 1
    assert guard.outcomes == [
        "cancelled" if isinstance(error, asyncio.CancelledError) else "failed"
    ]
    assert Tracker.attempts[0].status in {"cancelled", "transcription_failed"}


async def test_opt_in_unconfigured_guard_prevents_http_without_database(
    provider_environment, monkeypatch
):
    provider_environment.workouts_ai_budget_enforced = True
    calls = install_http(monkeypatch)
    with pytest.raises(ExtractionFailure, match="workouts_ai_budget_unconfigured"):
        await ProductionExtractionProvider(development_api_key="fake").extract(source())
    assert calls == []


@pytest.mark.skipif(not DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_durable_reservation_exists_before_transport_and_denies_next_call(
    budget_api, provider_environment, monkeypatch
):
    guard = BudgetGuard(policy(budget=LUNA), session_factory=budget_api.sessions)

    async def respond(_):
        async with budget_api.sessions() as db:
            row = await db.scalar(select(WorkoutsAIAdmission))
            assert row and row.outcome == "unknown" and row.finished_at is None
        return Response(completion())

    calls = install_http(monkeypatch, callback=respond)
    provider = ProductionExtractionProvider(development_api_key="fake", budget_guard=guard)
    await provider.extract(source())
    with pytest.raises(ExtractionFailure, match="workouts_ai_budget_exceeded"):
        await provider.extract(source())
    assert len(calls) == 1
    async with budget_api.sessions() as db:
        row = await db.scalar(select(WorkoutsAIAdmission))
        assert row.outcome == "success"


@pytest.mark.skipif(not DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_real_guard_denies_terra_fallback_and_keeps_failed_luna_reservation(
    budget_api, provider_environment, monkeypatch
):
    calls = install_http(monkeypatch, values=[completion({"ingredients": []})])
    guard = BudgetGuard(policy(), session_factory=budget_api.sessions)
    with pytest.raises(ExtractionFailure, match="provider_invalid_response"):
        await ProductionExtractionProvider(development_api_key="fake", budget_guard=guard).extract(
            source()
        )
    assert len(calls) == 1 and calls[0][1]["model"] == "gpt-5.6-luna"
    assert [attempt.status for attempt in Tracker.attempts] == [
        "provider_invalid_response",
        "workouts_ai_attempt_cap_exceeded",
    ]
    async with budget_api.sessions() as db:
        rows = (await db.scalars(select(WorkoutsAIAdmission))).all()
        assert len(rows) == 1
        assert rows[0].model == "gpt-5.6-luna"
        assert rows[0].outcome == "failed" and rows[0].admitted_microusd == LUNA


@pytest.mark.skipif(not DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_unknown_canary_model_and_hosted_tools_fail_before_provider(
    budget_api, provider_environment, monkeypatch
):
    calls = install_http(monkeypatch)
    guard = BudgetGuard(policy(), session_factory=budget_api.sessions)
    Tracker.selected_model = "unpriced-canary"
    with pytest.raises(ExtractionFailure, match="workouts_ai_model_unpriced"):
        await ProductionExtractionProvider(development_api_key="fake", budget_guard=guard).extract(
            source()
        )
    Tracker.selected_model = None
    with pytest.raises(CoachFailure, match="workouts_ai_envelope_unsupported"):
        await ProductionCoachProvider(development_api_key="fake", budget_guard=guard).respond(
            [], tools=[{"type": "web_search"}]
        )
    assert calls == []


@pytest.mark.parametrize("failure", ["denied_budget", "failed_provider"])
async def test_provider_failure_returns_only_nonusable_manual_draft(
    provider_environment, monkeypatch, failure
):
    calls = install_http(
        monkeypatch, values=[completion({"ingredients": []}), completion({"ingredients": []})]
    )
    guard = FakeBudget(deny_at=1 if failure == "denied_budget" else None)
    provider = ProductionExtractionProvider(development_api_key="fake", budget_guard=guard)
    result = await extraction.WorkoutExtractor(provider).extract(
        extraction.ExtractionRequest(kind="text", text=TEXT, ai_consent=True)
    )
    assert result.status == "incomplete" and result.workout is not None
    assert result.workout.blocks == []
    assert result.error_code == (
        "workouts_ai_budget_exceeded" if failure == "denied_budget" else "provider_invalid_response"
    )
    assert len(calls) == (0 if failure == "denied_budget" else 2)


async def test_remote_coach_stop_closes_http_context_and_retains_admitted_budget(
    provider_environment, monkeypatch
):
    from app.domains.workouts.coach_control import respond_while_current

    entered, closed = asyncio.Event(), asyncio.Event()

    class Client:
        def __init__(self, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            closed.set()
            return False

        async def post(self, *args, **kwargs):
            entered.set()
            await asyncio.Event().wait()

    class StoppedSession:
        async def __aenter__(self):
            await entered.wait()
            raise HTTPException(409, "This coach request is no longer active")

        async def __aexit__(self, *args):
            return False

    monkeypatch.setattr(coach.httpx, "AsyncClient", Client)
    budget = FakeBudget()
    provider = ProductionCoachProvider(development_api_key="fake", budget_guard=budget)
    with pytest.raises(HTTPException) as error:
        await respond_while_current(
            provider, StoppedSession, "owner", 1, None, "token", None, [],
            tools=[], poll_seconds=0,
        )
    assert error.value.status_code == 409
    assert closed.is_set()
    assert len(budget.reservations) == 1 and budget.outcomes == ["cancelled"]
    assert Tracker.attempts[0].status == "cancelled"


async def test_normal_provider_calls_are_not_blocked_by_legacy_allocation(provider_environment, monkeypatch):
    # No authority connection or admission rows: defaults still validate the
    # transport, and the tracker records every success/failure as before.
    calls = install_http(monkeypatch)
    provider = ProductionExtractionProvider(development_api_key="fake")
    for _ in range(12):
        await provider.extract(source())
    assert len(calls) == 12
    assert all(attempt.status == "success" for attempt in Tracker.attempts)


async def test_normal_provider_can_dispatch_terra_without_beta_attempt_cap(provider_environment, monkeypatch):
    Tracker.selected_model = "gpt-5.6-terra"
    calls = install_http(monkeypatch)
    await ProductionExtractionProvider(development_api_key="fake").extract(source())
    assert len(calls) == 1
    assert Tracker.attempts[0].model == "gpt-5.6-terra"
    assert Tracker.attempts[0].status == "success"


async def test_normal_coach_dispatch_without_legacy_authority(provider_environment, monkeypatch):
    calls = install_http(monkeypatch, values=[coach_response()])
    await ProductionCoachProvider(development_api_key="fake").respond([], tools=[])
    assert len(calls) == 1 and Tracker.attempts[-1].status == "success"


async def test_normal_transcription_dispatch_without_legacy_authority(provider_environment, monkeypatch, tmp_path):
    async def probe(_):
        return 61.1

    monkeypatch.setattr(video_service, "_get_media_duration", probe)
    _, calls = install_audio(monkeypatch)
    path = tmp_path / "bounded.mp3"
    path.write_bytes(b"synthetic audio")
    text = await ProductionExtractionProvider(development_api_key="fake").transcribe(str(path))
    assert text and len(calls) == 1 and Tracker.attempts[-1].status == "success"


@pytest.fixture
def usage_accounting(data_api, provider_environment, monkeypatch):
    # Exercise the actual tracker and database writer using the disposable fixture.
    monkeypatch.setattr(ai_governance, "AIInvocationTracker", AIInvocationTracker)
    monkeypatch.setattr(ai_governance, "get_settings", lambda: provider_environment)
    monkeypatch.setattr(db, "AsyncSessionLocal", data_api.sessions)
    return data_api.sessions


def mock_http_transport(monkeypatch, handler):
    class Client(httpx.AsyncClient):
        def __init__(self, **kwargs):
            super().__init__(**(kwargs | {"transport": httpx.MockTransport(handler)}))

    monkeypatch.setattr(httpx, "AsyncClient", Client)


@pytest.mark.skipif(not DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_rejected_output_keeps_usage_for_each_model(usage_accounting, monkeypatch):
    refused = completion()
    refused["choices"][0]["message"]["refusal"] = "Private refusal"
    replies = iter([
        refused | {"model": "gpt-5.6-luna"},
        completion({"ingredients": []}) | {"model": "gpt-5.6-terra"},
    ])
    mock_http_transport(monkeypatch, lambda _: httpx.Response(200, json=next(replies)))
    provider = ProductionExtractionProvider(development_api_key="fake", budget_guard=FakeBudget())
    with pytest.raises(ExtractionFailure, match="provider_invalid_response"):
        await provider.extract(source())

    async with usage_accounting() as session:
        rows = (await session.scalars(select(AIInvocation).order_by(AIInvocation.created_at))).all()
    assert [(row.status, row.error_code, row.input_tokens, row.output_tokens,
             row.estimated_cost_microusd) for row in rows] == [
        ("failed", "provider_incomplete_response", 1, 1, 1),
        ("failed", "provider_invalid_response", 1, 1, 14),
    ]


@pytest.mark.skipif(not DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_rejected_class_transcript_keeps_usage(usage_accounting, monkeypatch):
    reply = completion() | {"model": "gpt-5.6-luna"}
    reply["choices"][0]["finish_reason"] = "length"
    mock_http_transport(monkeypatch, lambda _: httpx.Response(200, json=reply))
    provider = ProductionExtractionProvider(development_api_key="fake", budget_guard=FakeBudget())
    with pytest.raises(ExtractionFailure, match="provider_incomplete_response"):
        await provider.transcribe_class(source())

    async with usage_accounting() as session:
        row = (await session.scalars(select(AIInvocation))).one()
    assert (row.status, row.error_code, row.input_tokens, row.output_tokens,
            row.estimated_cost_microusd) == ("failed", "provider_incomplete_response", 1, 1, 1)


@pytest.mark.skipif(not DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
@pytest.mark.parametrize("status", ["failed", "incomplete"])
async def test_failed_coach_stream_keeps_usage(usage_accounting, monkeypatch, status):
    frame = {
        "type": f"response.{status}",
        "response": coach_response() | {"model": "gpt-5.6-luna", "status": status},
    }
    mock_http_transport(monkeypatch, lambda _: httpx.Response(
        200, headers={"content-type": "text/event-stream"},
        content=f"data: {json.dumps(frame)}\n\n".encode(),
    ))

    async def receive(_delta):
        pytest.fail("A failed response may not emit final text")

    provider = ProductionCoachProvider(development_api_key="fake", budget_guard=FakeBudget())
    with pytest.raises(CoachFailure, match="provider_unavailable"):
        await provider.respond([], tools=[], on_text_delta=receive)

    async with usage_accounting() as session:
        row = (await session.scalars(select(AIInvocation))).one()
    assert (row.status, row.provider_request_id, row.input_tokens, row.output_tokens,
            row.estimated_cost_microusd) == ("failed", "fake", 2, 1, 2)


@pytest.mark.skipif(not DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_workouts_model_price_and_missing_usage(usage_accounting, monkeypatch):
    priced = coach_response() | {"model": "gpt-5.6-luna"}
    replies = iter([
        priced | {"usage": None},
        priced | {"usage": {"input_tokens": 2}},
        coach_response(),
        priced | {"model": "  gpt-5.6-luna-2026-08-07  "},
        priced | {"model": "gpt-5.6-terra"},
        priced | {"model": "unregistered-model"},
        priced | {"model": "-2026-08-07"},
        priced | {"model": "x" * 97},
        priced | {"usage": {"input_tokens": 0, "output_tokens": 0}},
    ])
    mock_http_transport(monkeypatch, lambda _: httpx.Response(200, json=next(replies)))
    provider = ProductionCoachProvider(development_api_key="fake", budget_guard=FakeBudget())
    for _ in range(9):
        await provider.respond([], tools=[])
    async with usage_accounting() as session:
        metrics = await ai_usage_metrics(session)
        rows = (await session.scalars(select(AIInvocation).order_by(AIInvocation.created_at))).all()
    assert metrics["attempts"] == 9 and metrics["unknown_costs"] == 5
    assert [
        (row.model, row.input_tokens, row.output_tokens, row.estimated_cost_microusd)
        for row in rows
    ] == [
        ("gpt-5.6-luna", None, None, None),
        ("gpt-5.6-luna", 2, None, None),
        ("gpt-5.6-luna", 2, 1, 2),
        ("gpt-5.6-luna-2026-08-07", 2, 1, 2),
        ("gpt-5.6-terra", 2, 1, 16),
        ("unregistered-model", 2, 1, None),
        ("-2026-08-07", 2, 1, None),
        ("gpt-5.6-luna", 2, 1, None),
        ("gpt-5.6-luna", 0, 0, 0),
    ]


@pytest.mark.skipif(not DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
@pytest.mark.parametrize("cancelled", [False, True])
async def test_coach_rejection_or_cancellation_preserves_known_usage(
    usage_accounting, monkeypatch, cancelled
):
    reply = coach_response() | {
        "output": [{"type": "message", "content": [{"type": "refusal", "refusal": "Synthetic"}]}],
    }
    if cancelled:
        def cancel_after_response(*args, **kwargs):
            raise asyncio.CancelledError

        monkeypatch.setattr(coach, "response_parts", cancel_after_response)

    mock_http_transport(monkeypatch, lambda _: httpx.Response(200, json=reply))
    provider = ProductionCoachProvider(development_api_key="fake", budget_guard=FakeBudget())
    with pytest.raises(asyncio.CancelledError if cancelled else CoachFailure):
        await provider.respond([], tools=[])

    async with usage_accounting() as session:
        row = (await session.scalars(select(AIInvocation))).one()
    assert row.status == "failed"
    assert row.error_code == ("cancelled" if cancelled else "provider_unavailable")
    assert (row.input_tokens, row.output_tokens, row.estimated_cost_microusd) == (2, 1, 2)


@pytest.mark.skipif(not DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
@pytest.mark.parametrize(("rate", "expected_cost"), [(0.012, 12_250), (None, None)])
async def test_audio_accounts_for_exact_probed_duration_at_dispatch(
    usage_accounting, provider_environment, monkeypatch, tmp_path, caplog, rate, expected_cost
):
    async def probe(_):
        return 61.25

    if rate is None:
        del provider_environment.ai_model_pricing["whisper-1"]
    else:
        # A different rate proves that pricing comes from the registry.
        provider_environment.ai_model_pricing["whisper-1"] = {"audio_per_minute": rate}
    monkeypatch.setattr(video_service, "_get_media_duration", probe)
    path = tmp_path / "synthetic.mp3"
    path.write_bytes(b"synthetic audio")
    sent = []

    def transcribe(request):
        sent.append(request.url.path)
        return httpx.Response(200, headers={"content-type": "text/plain"}, text="Synthetic transcript")

    mock_http_transport(monkeypatch, transcribe)
    guard = FakeBudget()
    provider = ProductionExtractionProvider(development_api_key="fake", budget_guard=guard)

    # The guard admits this request, but file opening fails before transport.
    with pytest.raises(ExtractionFailure, match="transcription_failed"):
        await provider.transcribe(str(tmp_path / "missing.mp3"))
    assert len(guard.reservations) == 1 and sent == []
    async with usage_accounting() as session:
        assert (await ai_usage_metrics(session))["attempts"] == 0

    with caplog.at_level(logging.INFO, logger="hafa.ai"):
        assert await provider.transcribe(str(path)) == "Synthetic transcript"
    assert sent == ["/v1/audio/transcriptions"]
    async with usage_accounting() as session:
        row = (await session.scalars(select(AIInvocation))).one()
        metrics = await ai_usage_metrics(session)
    assert row.estimated_cost_microusd == expected_cost and row.input_tokens is None
    assert metrics["unknown_costs"] == int(rate is None)
    [record] = [json.loads(record.message) for record in caplog.records if record.name == "hafa.ai"]
    assert record["audio_duration_seconds"] == 61.25
    assert "Synthetic transcript" not in caplog.text

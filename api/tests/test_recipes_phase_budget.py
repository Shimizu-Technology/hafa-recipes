"""Zero-provider-call tests for the $10 phase-wide Recipes evaluation budget cap."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest

from evals.phase_budget import (
    PHASE_HARD_CAP_MICROUSD,
    BudgetCapExceededError,
    BudgetPricingError,
    BudgetRecordError,
    CallBudgetSpec,
    PhaseBudgetLedger,
    RunEstimate,
    actual_model_call_microusd,
    actual_transcription_call_microusd,
    worst_case_model_call_microusd,
    worst_case_transcription_call_microusd,
)
from evals.run_real_import_eval import BudgetedExtractorGuard, _BudgetStopSignal


def test_ledger_rejects_cap_above_phase_ten_dollar_limit(tmp_path: Path):
    with pytest.raises(ValueError, match="hard_cap_microusd"):
        PhaseBudgetLedger(tmp_path / "budget.json", hard_cap_microusd=PHASE_HARD_CAP_MICROUSD + 1)

    with pytest.raises(ValueError, match="hard_cap_microusd"):
        PhaseBudgetLedger(tmp_path / "budget.json", hard_cap_microusd=0)


def test_worst_case_reservations_cover_model_vision_transcription_retries_and_frames():
    text_single = worst_case_model_call_microusd(
        "gpt-5.6-luna", text_input_bytes=4_000, max_output_tokens=4_000, retries=0
    )
    text_retried = worst_case_model_call_microusd(
        "gpt-5.6-luna", text_input_bytes=4_000, max_output_tokens=4_000, retries=2
    )
    assert text_retried == text_single * 3

    vision_8 = worst_case_model_call_microusd(
        "gpt-5.6-luna",
        text_input_bytes=4_000,
        max_output_tokens=5_000,
        image_count=8,
        retries=0,
    )
    vision_12 = worst_case_model_call_microusd(
        "gpt-5.6-luna",
        text_input_bytes=4_000,
        max_output_tokens=5_000,
        image_count=12,
        retries=0,
    )
    assert vision_12 > vision_8 > text_single

    # 61 seconds rounds up to 2 minutes at $0.006/min = $0.012 = 12,000 microUSD.
    whisper_single = worst_case_transcription_call_microusd(
        "whisper-1", audio_seconds=61.0, retries=0
    )
    whisper_retried = worst_case_transcription_call_microusd(
        "whisper-1", audio_seconds=61.0, retries=2
    )
    assert whisper_single == 12_000
    assert whisper_retried == 36_000


def test_pre_run_estimate_recorded_and_refused_when_exceeding_remaining_headroom(tmp_path: Path):
    ledger_path = tmp_path / "budget.json"
    ledger = PhaseBudgetLedger(ledger_path, hard_cap_microusd=50_000)

    small_estimate = RunEstimate(
        entry_point="recipe_golden_eval",
        cases_count=5,
        models=("gpt-5.6-luna",),
        estimated_typical_microusd=5_000,
        estimated_worst_case_microusd=20_000,
    )
    rec1 = ledger.record_pre_run_estimate(small_estimate, dry_run=False)
    assert rec1["remaining_headroom_before_microusd"] == 50_000
    assert rec1["fits_headroom"] is True
    ledger.require_estimate_fits_headroom(rec1)

    too_big = RunEstimate(
        entry_point="recipe_real_import_eval",
        cases_count=20,
        models=("gpt-5.6-luna", "gpt-5.6-terra", "whisper-1"),
        estimated_typical_microusd=15_000,
        estimated_worst_case_microusd=50_001,
        max_frame_count=8,
        includes_transcription=True,
        includes_vision=True,
        includes_retries=True,
    )
    rec2 = ledger.record_pre_run_estimate(too_big, dry_run=False)
    assert rec2["fits_headroom"] is False
    with pytest.raises(BudgetCapExceededError, match="Pre-run worst-case estimate"):
        ledger.require_estimate_fits_headroom(rec2)

    snap = ledger.snapshot()
    assert snap.runs_recorded == 2
    assert snap.effective_committed_microusd == 0


@pytest.mark.asyncio
async def test_carry_over_across_runs_and_entry_points_stops_with_zero_extra_calls(tmp_path: Path):
    ledger_path = tmp_path / "shared-phase-budget.json"
    spec = CallBudgetSpec(
        kind="model",
        model="gpt-5.6-luna",
        text_input_bytes=4_000,
        max_output_tokens=4_000,
        retries=0,
        case_id="case_1",
    )
    worst = spec.worst_case_microusd()  # 6,000 microUSD
    # Cap allows two settled calls (at 5,000 each = 10,000), leaving 4,000 (< 6,000 worst case).
    cap = 10_000 + worst - 1_000
    provider_calls = 0

    # Run 1 from golden eval entry point
    ledger_run1 = PhaseBudgetLedger(ledger_path, hard_cap_microusd=cap)
    async with ledger_run1.guarded_call(spec, run_id="run-1", entry_point="recipe_golden_eval") as lease:
        provider_calls += 1
        lease.settle_actual(5_000)

    # Run 2 from a brand-new ledger instance (real-import entry point) reading same file.
    # Also verifies a second run cannot raise the ledger's stored cap.
    ledger_run2 = PhaseBudgetLedger(ledger_path, hard_cap_microusd=PHASE_HARD_CAP_MICROUSD)
    snap_mid = ledger_run2.snapshot()
    assert snap_mid.hard_cap_microusd == cap
    assert snap_mid.settled_microusd == 5_000
    assert snap_mid.remaining_microusd == cap - 5_000

    async with ledger_run2.guarded_call(spec, run_id="run-2", entry_point="recipe_real_import_eval") as lease:
        provider_calls += 1
        lease.settle_actual(5_000)

    # Run 3: remaining headroom is worst - 1_000, so next call MUST be refused BEFORE provider call.
    ledger_run3 = PhaseBudgetLedger(ledger_path, hard_cap_microusd=PHASE_HARD_CAP_MICROUSD)
    with pytest.raises(BudgetCapExceededError, match="exceeds remaining balance"):
        async with ledger_run3.guarded_call(spec, run_id="run-3", entry_point="recipe_golden_eval"):
            provider_calls += 1  # pragma: no cover

    assert provider_calls == 2
    final_snap = ledger_run3.snapshot()
    assert final_snap.settled_microusd == 10_000
    assert final_snap.reserved_microusd == 0
    assert final_snap.remaining_microusd == cap - 10_000


@pytest.mark.asyncio
async def test_unresolved_charges_stay_reserved_across_runs(tmp_path: Path):
    ledger_path = tmp_path / "unresolved-budget.json"
    spec = CallBudgetSpec(
        kind="vision",
        model="gpt-5.6-luna",
        text_input_bytes=4_000,
        max_output_tokens=5_000,
        image_count=8,
        retries=0,
        case_id="vision_case",
    )
    worst = spec.worst_case_microusd()
    # Cap fits exactly 1 call, not 2.
    cap = worst + 100

    ledger1 = PhaseBudgetLedger(ledger_path, hard_cap_microusd=cap)
    with pytest.raises(RuntimeError, match="simulated network timeout"):
        async with ledger1.guarded_call(spec, run_id="run-fail", entry_point="recipe_real_import_eval"):
            raise RuntimeError("simulated network timeout")

    # Separate run loads the same ledger: unresolved charge MUST still be reserved.
    ledger2 = PhaseBudgetLedger(ledger_path, hard_cap_microusd=cap)
    snap = ledger2.snapshot()
    assert snap.settled_microusd == 0
    assert snap.reserved_microusd == worst
    assert snap.unresolved_charges == 1
    assert snap.remaining_microusd == 100

    called = False
    with pytest.raises(BudgetCapExceededError):
        async with ledger2.guarded_call(spec, run_id="run-next", entry_point="recipe_golden_eval"):
            called = True  # pragma: no cover
    assert called is False


@pytest.mark.asyncio
async def test_unsettled_exit_marks_unresolved_and_raises_pricing_error(tmp_path: Path):
    ledger = PhaseBudgetLedger(tmp_path / "unsettled.json", hard_cap_microusd=100_000)
    spec = CallBudgetSpec(
        kind="model",
        model="gpt-5.6-luna",
        text_input_bytes=1_000,
        max_output_tokens=1_000,
    )
    worst = spec.worst_case_microusd()
    with pytest.raises(BudgetPricingError, match="exited without settling"):
        async with ledger.guarded_call(spec, run_id="r1", entry_point="recipe_golden_eval"):
            pass

    snap = ledger.snapshot()
    assert snap.unresolved_charges == 1
    assert snap.reserved_microusd == worst


@pytest.mark.asyncio
async def test_stops_before_provider_when_model_cannot_be_priced(tmp_path: Path):
    ledger = PhaseBudgetLedger(tmp_path / "unpriced.json")
    spec = CallBudgetSpec(
        kind="model",
        model="gpt-unknown-unpriced",
        text_input_bytes=1_000,
        max_output_tokens=1_000,
    )
    called = False
    with pytest.raises(BudgetPricingError, match="no configured pricing"):
        async with ledger.guarded_call(spec, run_id="r1", entry_point="recipe_golden_eval"):
            called = True  # pragma: no cover

    assert called is False
    assert ledger.snapshot().effective_committed_microusd == 0


def test_actual_pricing_fails_closed_on_missing_usage_or_invalid_duration():
    with pytest.raises(BudgetPricingError):
        actual_model_call_microusd(
            "gpt-5.6-luna", input_tokens=None, cached_input_tokens=0, output_tokens=100
        )
    with pytest.raises(BudgetPricingError):
        actual_model_call_microusd(
            "gpt-unknown-model", input_tokens=100, cached_input_tokens=0, output_tokens=100
        )
    with pytest.raises(BudgetPricingError):
        actual_transcription_call_microusd("whisper-1", audio_seconds=0)
    with pytest.raises(BudgetPricingError):
        actual_transcription_call_microusd("whisper-unknown", audio_seconds=30)


@pytest.mark.asyncio
async def test_stops_before_provider_when_ledger_corrupt_or_unwritable(tmp_path: Path):
    corrupt_path = tmp_path / "corrupt.json"
    corrupt_path.write_text("{not valid json", encoding="utf-8")
    ledger = PhaseBudgetLedger(corrupt_path)
    spec = CallBudgetSpec(
        kind="model",
        model="gpt-5.6-luna",
        text_input_bytes=1_000,
        max_output_tokens=1_000,
    )
    called = False
    with pytest.raises(BudgetRecordError):
        async with ledger.guarded_call(spec, run_id="r1", entry_point="recipe_golden_eval"):
            called = True  # pragma: no cover
    assert called is False

    # Unwritable path (parent path is a regular file, not a directory).
    blocker = tmp_path / "not-a-dir"
    blocker.write_text("file", encoding="utf-8")
    unwritable_ledger = PhaseBudgetLedger(blocker / "budget.json")
    with pytest.raises(BudgetRecordError):
        async with unwritable_ledger.guarded_call(spec, run_id="r1", entry_point="recipe_golden_eval"):
            called = True  # pragma: no cover
    assert called is False


@pytest.mark.asyncio
async def test_budgeted_extractor_guard_stops_retries_and_holds_unresolved_charges(tmp_path: Path):
    ledger_path = tmp_path / "guard.json"
    # Reserve enough for exactly one luna attempt, not a second retry.
    single_attempt = worst_case_model_call_microusd(
        "gpt-5.6-luna", text_input_bytes=200, max_output_tokens=4_000, retries=0
    )
    ledger = PhaseBudgetLedger(ledger_path, hard_cap_microusd=single_attempt + 500)
    guard = BudgetedExtractorGuard(ledger, run_id="r-guard")
    guard.reset_case_metrics("real_01")

    sent = 0

    async def fake_post(url: str, *, json: dict, **_kwargs) -> httpx.Response:
        nonlocal sent
        sent += 1
        return httpx.Response(500, request=httpx.Request("POST", url))

    payload = {
        "model": "gpt-5.6-luna",
        "messages": [{"role": "user", "content": "Extract recipe"}],
        "max_completion_tokens": 4_000,
    }
    # First attempt gets HTTP 500 -> stays reserved as unresolved.
    resp = await guard.execute_chat_post(
        fake_post, "https://api.openai.com/v1/chat/completions", payload=payload, kwargs={}
    )
    assert resp.status_code == 500
    assert sent == 1
    assert ledger.snapshot().unresolved_charges == 1

    # Second attempt (retry) MUST halt with _BudgetStopSignal(BudgetCapExceededError) and 0 HTTP calls.
    with pytest.raises(_BudgetStopSignal) as exc_info:
        await guard.execute_chat_post(
            fake_post, "https://api.openai.com/v1/chat/completions", payload=payload, kwargs={}
        )
    assert isinstance(exc_info.value.error, BudgetCapExceededError)
    assert sent == 1


@pytest.mark.asyncio
async def test_budgeted_extractor_guard_stops_when_transcription_cannot_be_priced(tmp_path: Path):
    ledger = PhaseBudgetLedger(tmp_path / "whisper.json")

    def broken_probe(_path: str) -> float:
        raise BudgetPricingError("ffprobe unavailable")

    guard = BudgetedExtractorGuard(
        ledger, run_id="r-whisper", audio_duration_probe=broken_probe
    )
    guard.reset_case_metrics("real_02")

    transcribe_mock = AsyncMock(return_value=SimpleNamespace(success=True, text="hi"))
    with pytest.raises(_BudgetStopSignal) as exc_info:
        await guard.execute_transcription(transcribe_mock, "/tmp/fake.mp3", model="whisper-1")
    assert isinstance(exc_info.value.error, BudgetPricingError)
    assert transcribe_mock.await_count == 0
    assert ledger.snapshot().effective_committed_microusd == 0


@pytest.mark.asyncio
async def test_budgeted_extractor_guard_blocks_models_outside_estimated_set(tmp_path: Path):
    ledger = PhaseBudgetLedger(tmp_path / "allowed.json")
    guard = BudgetedExtractorGuard(
        ledger,
        run_id="r-allowed",
        allowed_models=frozenset({"gpt-5.6-luna", "whisper-1"}),
    )
    guard.reset_case_metrics("real_03")

    post_mock = AsyncMock()
    payload = {
        "model": "gpt-5.6-terra",
        "messages": [{"role": "user", "content": "Extract"}],
        "max_completion_tokens": 4_000,
    }
    with pytest.raises(_BudgetStopSignal) as exc_info:
        await guard.execute_chat_post(
            post_mock, "https://api.openai.com/v1/chat/completions", payload=payload, kwargs={}
        )
    assert isinstance(exc_info.value.error, BudgetPricingError)
    assert post_mock.await_count == 0
    assert ledger.snapshot().effective_committed_microusd == 0

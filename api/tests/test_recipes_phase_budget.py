"""Zero-provider-call tests for the $10 phase-wide Recipes evaluation budget cap."""

from __future__ import annotations

import base64
import io
import json
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest
from PIL import Image

from evals import phase_budget
from evals.phase_budget import (
    LEDGER_ENV_VAR,
    PHASE_HARD_CAP_MICROUSD,
    BudgetCapExceededError,
    BudgetHaltedError,
    BudgetOverrunError,
    BudgetPricingError,
    BudgetRecordError,
    CallBudgetSpec,
    ImageBudgetSpec,
    PhaseBudgetLedger,
    RunEstimate,
    actual_model_call_microusd,
    actual_transcription_call_microusd,
    default_ledger_path,
    estimate_chat_request_budget_inputs,
    worst_case_model_call_microusd,
    worst_case_transcription_call_microusd,
)
from evals.run_real_import_eval import (
    BudgetedExtractorGuard,
    RealImportRuntimeConfig,
    _BudgetStopSignal,
)


def _init_ledger(path: Path, *, hard_cap_microusd: int = PHASE_HARD_CAP_MICROUSD) -> PhaseBudgetLedger:
    ledger = PhaseBudgetLedger(path, hard_cap_microusd=hard_cap_microusd)
    ledger.init_ledger()
    return ledger


def _png_data_url(width: int, height: int) -> str:
    image = Image.new("RGB", (width, height), "white")
    buf = io.BytesIO()
    image.save(buf, format="PNG")
    encoded = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:image/png;base64,{encoded}"


def test_ledger_rejects_cap_above_phase_ten_dollar_limit(tmp_path: Path):
    with pytest.raises(ValueError, match="hard_cap_microusd"):
        PhaseBudgetLedger(tmp_path / "budget.json", hard_cap_microusd=PHASE_HARD_CAP_MICROUSD + 1)

    with pytest.raises(ValueError, match="hard_cap_microusd"):
        PhaseBudgetLedger(tmp_path / "budget.json", hard_cap_microusd=0)


def test_canonical_ledger_rejects_relative_paths_and_missing_ledger_and_reinit(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    with pytest.raises(BudgetRecordError, match="absolute path"):
        PhaseBudgetLedger(Path("relative/budget.json"))

    monkeypatch.setenv(LEDGER_ENV_VAR, "relative-worktree-budget.json")
    with pytest.raises(BudgetRecordError, match="absolute path"):
        default_ledger_path()
    monkeypatch.delenv(LEDGER_ENV_VAR)

    missing_path = tmp_path / "missing-ledger.json"
    ledger = PhaseBudgetLedger(missing_path)
    spec = CallBudgetSpec(
        kind="model",
        model="gpt-5.6-luna",
        text_input_bytes=1_000,
        max_output_tokens=1_000,
    )

    # Missing ledger refuses snapshot, estimate, and reservation (never silently starts at $0).
    with pytest.raises(BudgetRecordError, match="missing"):
        ledger.snapshot()
    with pytest.raises(BudgetRecordError, match="missing"):
        ledger.reserve_call(spec, run_id="r1", entry_point="recipe_golden_eval")
    assert not missing_path.exists()

    # One-time init succeeds once and refuses reinitialization.
    snap = ledger.init_ledger()
    assert snap.remaining_microusd == PHASE_HARD_CAP_MICROUSD
    assert snap.halted is False
    with pytest.raises(BudgetRecordError, match="already exists"):
        ledger.init_ledger()


def test_ledger_fsyncs_parent_directory_and_verifies_totals_against_charges(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    fsynced_dirs: list[Path] = []
    real_fsync_dir = phase_budget._fsync_directory

    def spy_fsync_dir(directory: Path) -> None:
        fsynced_dirs.append(directory)
        real_fsync_dir(directory)

    monkeypatch.setattr(phase_budget, "_fsync_directory", spy_fsync_dir)

    ledger_path = tmp_path / "canonical.json"
    ledger = _init_ledger(ledger_path, hard_cap_microusd=100_000)
    assert fsynced_dirs == [tmp_path.resolve()]

    spec = CallBudgetSpec(
        kind="model",
        model="gpt-5.6-luna",
        text_input_bytes=1_000,
        max_output_tokens=1_000,
    )
    reservation = ledger.reserve_call(spec, run_id="r1", entry_point="recipe_golden_eval")
    ledger.settle_call(reservation, actual_microusd=1_000)
    assert len(fsynced_dirs) == 3

    # Corrupt stored totals by dropping a charge while leaving valid JSON -> must fail closed.
    raw = json.loads(ledger_path.read_text(encoding="utf-8"))
    raw["charges"] = []
    ledger_path.write_text(json.dumps(raw, indent=2), encoding="utf-8")
    with pytest.raises(BudgetRecordError, match="integrity mismatch"):
        ledger.snapshot()


def test_parallel_processes_on_one_ledger_never_exceed_cap(tmp_path: Path):
    ledger_path = tmp_path / "parallel-ledger.json"
    spec = CallBudgetSpec(
        kind="model",
        model="gpt-5.6-luna",
        text_input_bytes=1_000,
        max_output_tokens=4_000,
    )
    single_worst = spec.worst_case_microusd()
    # Cap fits exactly 3 reservations, never 4.
    cap = single_worst * 3 + 10
    _init_ledger(ledger_path, hard_cap_microusd=cap)

    worker_code = (
        "import json, sys\n"
        "from pathlib import Path\n"
        "from evals.phase_budget import BudgetCapExceededError, CallBudgetSpec, PhaseBudgetLedger\n"
        "ledger = PhaseBudgetLedger(Path(sys.argv[1]), hard_cap_microusd=int(sys.argv[2]))\n"
        "spec = CallBudgetSpec(kind='model', model='gpt-5.6-luna', text_input_bytes=1000, max_output_tokens=4000)\n"
        "try:\n"
        "    res = ledger.reserve_call(spec, run_id=sys.argv[3], entry_point='parallel_test')\n"
        "    print(json.dumps({'admitted': True, 'charge_id': res.charge_id}))\n"
        "except BudgetCapExceededError:\n"
        "    print(json.dumps({'admitted': False}))\n"
    )
    api_dir = Path(__file__).resolve().parents[1]
    procs = [
        subprocess.Popen(
            [sys.executable, "-c", worker_code, str(ledger_path), str(cap), f"proc-{idx}"],
            cwd=str(api_dir),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        for idx in range(8)
    ]

    admitted = 0
    denied = 0
    for proc in procs:
        stdout, stderr = proc.communicate(timeout=30)
        assert proc.returncode == 0, stderr
        outcome = json.loads(stdout.strip())
        if outcome["admitted"]:
            admitted += 1
        else:
            denied += 1

    assert admitted == 3
    assert denied == 5
    final_snap = PhaseBudgetLedger(ledger_path).snapshot()
    assert final_snap.active_reservations == 3
    assert final_snap.effective_committed_microusd == single_worst * 3
    assert final_snap.effective_committed_microusd <= cap
    assert final_snap.remaining_microusd == 10


@pytest.mark.asyncio
async def test_settling_above_reservation_persists_actual_halts_phase_even_with_headroom(
    tmp_path: Path,
):
    # Case 1: Plenty of headroom remains, yet actual > reservation MUST halt the phase.
    ledger_path = tmp_path / "overrun-headroom.json"
    ledger = _init_ledger(ledger_path, hard_cap_microusd=PHASE_HARD_CAP_MICROUSD)
    spec = CallBudgetSpec(
        kind="model",
        model="gpt-5.6-luna",
        text_input_bytes=500,
        max_output_tokens=1_000,
    )
    res = ledger.reserve_call(spec, run_id="r-overrun", entry_point="recipe_golden_eval")
    actual_over = res.reserved_microusd + 5_000

    with pytest.raises(BudgetOverrunError, match="exceeding reservation"):
        ledger.settle_call(res, actual_microusd=actual_over)

    snap = ledger.snapshot()
    assert snap.halted is True
    assert snap.halt_reason is not None
    assert snap.settled_microusd == actual_over
    assert snap.reserved_microusd == 0

    # Any subsequent call or paid pre-run estimate MUST be refused with zero provider calls.
    called = False
    with pytest.raises(BudgetHaltedError, match="halted"):
        async with ledger.guarded_call(spec, run_id="r-after", entry_point="recipe_golden_eval"):
            called = True  # pragma: no cover
    assert called is False

    # Case 2: Near-cap overrun ($9.90 committed, <=$0.10 reserved, settles at $0.12 -> $10.02 + halted).
    near_cap_path = tmp_path / "overrun-cap.json"
    near_cap_ledger = _init_ledger(near_cap_path, hard_cap_microusd=10_000_000)
    # Each call reserves exact $1.00 (20k input * $10/M + 16k output * $50/M = $1.00).
    one_dollar_spec = CallBudgetSpec(
        kind="model",
        model="gpt-6-astra",
        text_input_bytes=18_000,
        max_output_tokens=16_000,
        retries=0,
    )
    for idx in range(9):
        r = near_cap_ledger.reserve_call(
            one_dollar_spec, run_id=f"r1-{idx}", entry_point="recipe_golden_eval"
        )
        near_cap_ledger.settle_call(r, actual_microusd=1_000_000)
    r_last = near_cap_ledger.reserve_call(
        one_dollar_spec, run_id="r1-9", entry_point="recipe_golden_eval"
    )
    near_cap_ledger.settle_call(r_last, actual_microusd=900_000)

    small_spec = CallBudgetSpec(
        kind="model",
        model="gpt-5.6-terra",
        text_input_bytes=10_000,
        max_output_tokens=4_000,
    )
    r2 = near_cap_ledger.reserve_call(small_spec, run_id="r2", entry_point="recipe_golden_eval")
    assert r2.reserved_microusd <= 100_000
    with pytest.raises(BudgetOverrunError):
        near_cap_ledger.settle_call(r2, actual_microusd=120_000)

    cap_snap = near_cap_ledger.snapshot()
    assert cap_snap.settled_microusd == 10_020_000
    assert cap_snap.remaining_microusd == 0
    assert cap_snap.halted is True


def test_worst_case_reservations_cover_schema_dimensions_detail_cache_write_and_audio():
    text_single = worst_case_model_call_microusd(
        "gpt-5.6-luna", text_input_bytes=4_000, max_output_tokens=4_000, retries=0
    )
    text_with_schema = worst_case_model_call_microusd(
        "gpt-5.6-luna",
        text_input_bytes=4_000,
        schema_input_bytes=6_000,
        max_output_tokens=4_000,
        retries=0,
    )
    text_retried = worst_case_model_call_microusd(
        "gpt-5.6-luna", text_input_bytes=4_000, max_output_tokens=4_000, retries=2
    )
    assert text_with_schema > text_single
    assert text_retried == text_single * 3

    # Image dimensions and detail materially affect worst-case vision tokens.
    small_low = worst_case_model_call_microusd(
        "gpt-5.6-luna",
        text_input_bytes=4_000,
        max_output_tokens=5_000,
        image_specs=(ImageBudgetSpec(width=1200, height=1600, detail="low"),),
    )
    small_high = worst_case_model_call_microusd(
        "gpt-5.6-luna",
        text_input_bytes=4_000,
        max_output_tokens=5_000,
        image_specs=(ImageBudgetSpec(width=1200, height=1600, detail="high"),),
    )
    large_high = worst_case_model_call_microusd(
        "gpt-5.6-luna",
        text_input_bytes=4_000,
        max_output_tokens=5_000,
        image_specs=(ImageBudgetSpec(width=3200, height=3200, detail="high"),),
    )
    assert large_high > small_high > small_low > text_single

    # Cache-write rates are priced in both worst-case (Anthropic 2x) and actual settlement.
    claude_actual_no_cw = actual_model_call_microusd(
        "claude-haiku-5-5",
        input_tokens=10_000,
        cached_input_tokens=0,
        output_tokens=1_000,
        cache_write_input_tokens=0,
    )
    claude_actual_with_cw = actual_model_call_microusd(
        "claude-haiku-5-5",
        input_tokens=10_000,
        cached_input_tokens=0,
        output_tokens=1_000,
        cache_write_input_tokens=10_000,
    )
    assert claude_actual_with_cw > claude_actual_no_cw

    # Non-standard billing tier fails closed.
    with pytest.raises(BudgetPricingError, match="billing tier"):
        worst_case_model_call_microusd(
            "gpt-5.6-luna",
            text_input_bytes=1_000,
            max_output_tokens=1_000,
            billing_tier="priority",
        )

    # 61 seconds rounds up to 2 minutes worst-case ($0.012 = 12,000 microUSD);
    # actual bills by whole seconds ceiling (61s -> 6,100 microUSD).
    whisper_single = worst_case_transcription_call_microusd(
        "whisper-1", audio_seconds=61.0, retries=0
    )
    whisper_retried = worst_case_transcription_call_microusd(
        "whisper-1", audio_seconds=61.0, retries=2
    )
    assert whisper_single == 12_000
    assert whisper_retried == 36_000
    assert actual_transcription_call_microusd("whisper-1", audio_seconds=60.2) == 6_100


def test_chat_request_budget_inputs_inspect_images_schema_and_reject_unpinned_or_remote():
    img_url = _png_data_url(800, 1200)
    messages = [
        {"role": "system", "content": "Extract recipe"},
        {
            "role": "user",
            "content": [
                {"type": "text", "text": "Slide 1"},
                {"type": "image_url", "image_url": {"url": img_url, "detail": "high"}},
            ],
        },
    ]
    parsed = estimate_chat_request_budget_inputs(
        messages,
        response_format={"type": "json_schema", "json_schema": {"name": "r", "schema": {}}},
    )
    assert parsed.schema_input_bytes > 0
    assert parsed.image_specs == (ImageBudgetSpec(width=800, height=1200, detail="high"),)

    # Unpinned detail rejected.
    unpinned = [
        {
            "role": "user",
            "content": [{"type": "image_url", "image_url": {"url": img_url}}],
        }
    ]
    with pytest.raises(BudgetPricingError, match="detail"):
        estimate_chat_request_budget_inputs(unpinned)

    # Remote uninspectable URL rejected.
    remote = [
        {
            "role": "user",
            "content": [
                {"type": "image_url", "image_url": {"url": "https://example.invalid/a.png", "detail": "high"}}
            ],
        }
    ]
    with pytest.raises(BudgetPricingError, match="data:image"):
        estimate_chat_request_budget_inputs(remote)


def test_pre_run_estimate_recorded_and_refused_when_exceeding_remaining_headroom(tmp_path: Path):
    ledger_path = tmp_path / "budget.json"
    ledger = _init_ledger(ledger_path, hard_cap_microusd=50_000)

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
    worst = spec.worst_case_microusd()
    cap = 10_000 + worst - 1_000
    provider_calls = 0

    ledger_run1 = _init_ledger(ledger_path, hard_cap_microusd=cap)
    async with ledger_run1.guarded_call(spec, run_id="run-1", entry_point="recipe_golden_eval") as lease:
        provider_calls += 1
        lease.settle_actual(5_000)

    ledger_run2 = PhaseBudgetLedger(ledger_path, hard_cap_microusd=PHASE_HARD_CAP_MICROUSD)
    snap_mid = ledger_run2.snapshot()
    assert snap_mid.hard_cap_microusd == cap
    assert snap_mid.settled_microusd == 5_000
    assert snap_mid.remaining_microusd == cap - 5_000

    async with ledger_run2.guarded_call(spec, run_id="run-2", entry_point="recipe_real_import_eval") as lease:
        provider_calls += 1
        lease.settle_actual(5_000)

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
    cap = worst + 100

    ledger1 = _init_ledger(ledger_path, hard_cap_microusd=cap)
    with pytest.raises(RuntimeError, match="simulated network timeout"):
        async with ledger1.guarded_call(spec, run_id="run-fail", entry_point="recipe_real_import_eval"):
            raise RuntimeError("simulated network timeout")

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
async def test_unsettled_exit_marks_unresolved_halts_phase_and_raises_pricing_error(tmp_path: Path):
    ledger = _init_ledger(tmp_path / "unsettled.json", hard_cap_microusd=100_000)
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
    assert snap.halted is True


@pytest.mark.asyncio
async def test_stops_before_provider_when_model_cannot_be_priced(tmp_path: Path):
    ledger = _init_ledger(tmp_path / "unpriced.json")
    spec = CallBudgetSpec(
        kind="model",
        model="gpt-unknown-unpriced",
        text_input_bytes=1_000,
        max_output_tokens=1_000,
    )
    called = False
    with pytest.raises(BudgetPricingError, match="supported phase-2 pricing catalog"):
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
    single_attempt = worst_case_model_call_microusd(
        "gpt-5.6-luna", text_input_bytes=200, max_output_tokens=4_000, retries=0
    )
    ledger = _init_ledger(ledger_path, hard_cap_microusd=single_attempt + 500)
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
    resp = await guard.execute_chat_post(
        fake_post, "https://api.openai.com/v1/chat/completions", payload=payload, kwargs={}
    )
    assert resp.status_code == 500
    assert sent == 1
    assert ledger.snapshot().unresolved_charges == 1

    with pytest.raises(_BudgetStopSignal) as exc_info:
        await guard.execute_chat_post(
            fake_post, "https://api.openai.com/v1/chat/completions", payload=payload, kwargs={}
        )
    assert isinstance(exc_info.value.error, BudgetCapExceededError)
    assert sent == 1


@pytest.mark.asyncio
async def test_failed_unresolved_write_halts_production_retry_and_fallback_loop(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    """First HTTP request fails + mark_unresolved write fails -> terminal halt, zero retries/fallbacks."""

    from app.services import llm_client

    ledger = _init_ledger(tmp_path / "unresolved-write-fail.json")

    def broken_mark_unresolved(*_args, **_kwargs):
        raise BudgetRecordError("disk full during mark_unresolved")

    monkeypatch.setattr(ledger, "mark_unresolved", broken_mark_unresolved)

    transport_calls: list[str] = []

    async def failing_transport_post(self, url, *args, **kwargs):
        transport_calls.append(str(url))
        return httpx.Response(500, request=httpx.Request("POST", str(url)))

    # Patch httpx.AsyncClient.post BEFORE guard.patch_services() wraps it so super().post hits spy.
    monkeypatch.setattr(llm_client.httpx.AsyncClient, "post", failing_transport_post)
    monkeypatch.setattr(llm_client.asyncio, "sleep", AsyncMock())
    monkeypatch.setattr(llm_client.llm_service, "openai_api_key", "test-only-never-dispatched")

    runtime_config = RealImportRuntimeConfig(
        primary_model="gpt-5.6-luna",
        fallback_model="gpt-5.6-terra",
        allow_fallback=True,
        primary_retries=2,
        fallback_retries=1,
    )
    guard = BudgetedExtractorGuard(ledger, run_id="r-spy", runtime_config=runtime_config)
    guard.reset_case_metrics("retry_spy_case")

    with guard.patch_services():
        with pytest.raises(_BudgetStopSignal) as exc_info:
            await llm_client.llm_service.extract_recipe(
                source_url="https://example.invalid/source",
                content="2 cups flour, 1 cup water, bake 20 min",
                location="Guam",
                use_fallback=True,
            )

    assert isinstance(exc_info.value.error, BudgetRecordError)
    # Exactly 1 HTTP dispatch: production retry (2) and Terra fallback (2) were NEVER called.
    assert len(transport_calls) == 1


@pytest.mark.asyncio
async def test_budgeted_extractor_guard_pins_vision_detail_before_dispatch(tmp_path: Path):
    ledger = _init_ledger(tmp_path / "vision-pin.json")
    guard = BudgetedExtractorGuard(ledger, run_id="r-vision", vision_detail="low")
    guard.reset_case_metrics("vision_pin_case")

    captured_payloads: list[dict] = []

    async def fake_post(url: str, *, json: dict, **_kwargs) -> httpx.Response:
        captured_payloads.append(json)
        return httpx.Response(
            200,
            json={
                "model": "gpt-5.6-luna",
                "choices": [{"message": {"content": "{}"}}],
                "usage": {"prompt_tokens": 500, "completion_tokens": 50},
            },
            request=httpx.Request("POST", url),
        )

    payload = {
        "model": "gpt-5.6-luna",
        "messages": [
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": "Extract"},
                    {"type": "image_url", "image_url": {"url": _png_data_url(1200, 1600)}},
                ],
            }
        ],
        "max_completion_tokens": 2_000,
    }
    resp = await guard.execute_chat_post(
        fake_post, "https://api.openai.com/v1/chat/completions", payload=payload, kwargs={}
    )
    assert resp.status_code == 200
    assert captured_payloads[0]["messages"][0]["content"][1]["image_url"]["detail"] == "low"

    # Explicit "original" detail is rejected with zero provider calls.
    original_payload = {
        "model": "gpt-5.6-luna",
        "messages": [
            {
                "role": "user",
                "content": [
                    {
                        "type": "image_url",
                        "image_url": {"url": _png_data_url(1200, 1600), "detail": "original"},
                    }
                ],
            }
        ],
        "max_completion_tokens": 2_000,
    }
    with pytest.raises(_BudgetStopSignal) as exc_info:
        await guard.execute_chat_post(
            fake_post,
            "https://api.openai.com/v1/chat/completions",
            payload=original_payload,
            kwargs={},
        )
    assert isinstance(exc_info.value.error, BudgetPricingError)
    assert len(captured_payloads) == 1


@pytest.mark.asyncio
async def test_transcription_canary_blocked_at_sdk_dispatch_and_disabled_by_runtime_config(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    from app import ai_governance
    from app.services import openai_client

    audio_file = tmp_path / "sample.mp3"
    audio_file.write_bytes(b"ID3fake-audio-bytes")

    # Configure a 100% transcription canary pointing to an unpriced model.
    fake_settings = SimpleNamespace(
        transcription_model="whisper-1",
        ai_canary_models={"transcription": "unpriced-canary-transcribe"},
        ai_canary_percentages={"transcription": 100},
        is_ai_capability_enabled=lambda _cap: True,
    )
    monkeypatch.setattr(openai_client, "settings", fake_settings)
    monkeypatch.setattr(ai_governance, "get_settings", lambda: fake_settings)

    sdk_create_spy = AsyncMock(return_value="2 cups flour")
    monkeypatch.setattr(
        openai_client.openai_service.client.audio.transcriptions,
        "create",
        sdk_create_spy,
    )

    # 1. Even if canaries are NOT disabled, the SDK dispatch guard intercepts invocation.model
    # and halts with _BudgetStopSignal(BudgetPricingError) BEFORE any SDK call.
    ledger1 = _init_ledger(tmp_path / "canary-block.json")
    guard_unpinned = BudgetedExtractorGuard(
        ledger1,
        run_id="r-canary-block",
        audio_duration_probe=lambda _p: 45.0,
        allowed_models=frozenset({"whisper-1", "gpt-5.6-luna"}),
    )
    guard_unpinned.reset_case_metrics("canary_case")

    with guard_unpinned.patch_services():
        with pytest.raises(_BudgetStopSignal) as exc_info:
            await openai_client.openai_service.transcribe_audio(str(audio_file))
    assert isinstance(exc_info.value.error, BudgetPricingError)
    assert sdk_create_spy.await_count == 0
    assert ledger1.snapshot().effective_committed_microusd == 0

    # 2. With RealImportRuntimeConfig(disable_canaries=True), canary routing is disabled so
    # SDK dispatch receives pinned "whisper-1" and settles cleanly on billed-second rules.
    ledger2 = _init_ledger(tmp_path / "canary-pinned.json")
    runtime_config = RealImportRuntimeConfig(
        transcription_model="whisper-1",
        disable_canaries=True,
    )
    guard_pinned = BudgetedExtractorGuard(
        ledger2,
        run_id="r-canary-pinned",
        audio_duration_probe=lambda _p: 45.0,
        runtime_config=runtime_config,
    )
    guard_pinned.reset_case_metrics("canary_pinned_case")

    with guard_pinned.patch_services():
        result = await openai_client.openai_service.transcribe_audio(str(audio_file))

    assert result.success is True
    assert sdk_create_spy.await_count == 1
    assert sdk_create_spy.await_args.kwargs["model"] == "whisper-1"
    assert ledger2.snapshot().settled_microusd == actual_transcription_call_microusd(
        "whisper-1", audio_seconds=45.0
    )


@pytest.mark.asyncio
async def test_budgeted_extractor_guard_stops_when_transcription_cannot_be_priced(tmp_path: Path):
    ledger = _init_ledger(tmp_path / "whisper.json")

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
    ledger = _init_ledger(tmp_path / "allowed.json")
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

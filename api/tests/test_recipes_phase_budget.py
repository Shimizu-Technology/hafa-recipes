"""Zero-provider-call tests for the $20 phase-wide Recipes evaluation budget cap."""

from __future__ import annotations

import base64
import io
import json
import os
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
    BudgetModelMismatchError,
    BudgetOverrunError,
    BudgetPricingError,
    BudgetReconciliationError,
    BudgetRecordError,
    CallBudgetSpec,
    ImageBudgetSpec,
    PhaseBudgetLedger,
    RunEstimate,
    actual_model_call_microusd,
    actual_transcription_call_microusd,
    assert_safe_report_output_path,
    default_ledger_path,
    estimate_chat_request_budget_inputs,
    worst_case_model_call_microusd,
    worst_case_transcription_call_microusd,
)
from evals.run_real_import_eval import (
    BudgetedExtractorGuard,
    RealImportRuntimeConfig,
    _BudgetStopSignal,
    case_image_ceiling,
)


def _init_ledger(path: Path, *, hard_cap_microusd: int = PHASE_HARD_CAP_MICROUSD) -> PhaseBudgetLedger:
    ledger = PhaseBudgetLedger(
        hard_cap_microusd=hard_cap_microusd,
        _test_ledger_path=path,
    )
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
        PhaseBudgetLedger(
            hard_cap_microusd=PHASE_HARD_CAP_MICROUSD + 1,
            _test_ledger_path=tmp_path / "budget.json",
        )

    with pytest.raises(ValueError, match="hard_cap_microusd"):
        PhaseBudgetLedger(
            hard_cap_microusd=0,
            _test_ledger_path=tmp_path / "budget.json",
        )


def test_canonical_ledger_rejects_relative_paths_and_missing_ledger_and_reinit(
    tmp_path: Path,
):
    with pytest.raises(BudgetRecordError, match="absolute path"):
        PhaseBudgetLedger(_test_ledger_path=Path("relative/budget.json"))

    missing_path = tmp_path / "missing-ledger.json"
    ledger = PhaseBudgetLedger(_test_ledger_path=missing_path)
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
    assert snap.phase_id is not None
    with pytest.raises(BudgetRecordError, match="already exists"):
        ledger.init_ledger()


def test_two_env_paths_cannot_create_two_budgets_and_reports_cannot_target_control_files(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    path_a = tmp_path / "budget-a.json"
    path_b = tmp_path / "budget-b.json"

    monkeypatch.setenv(LEDGER_ENV_VAR, str(path_a))
    resolved_a = default_ledger_path()
    with pytest.raises(BudgetRecordError, match=LEDGER_ENV_VAR):
        PhaseBudgetLedger()

    monkeypatch.setenv(LEDGER_ENV_VAR, str(path_b))
    resolved_b = default_ledger_path()
    with pytest.raises(BudgetRecordError, match=LEDGER_ENV_VAR):
        PhaseBudgetLedger()

    # Even changing HOME cannot split the canonical path on POSIX.
    monkeypatch.delenv(LEDGER_ENV_VAR)
    monkeypatch.setenv("HOME", str(tmp_path / "fake-home-1"))
    home_a = default_ledger_path()
    monkeypatch.setenv("HOME", str(tmp_path / "fake-home-2"))
    home_b = default_ledger_path()

    assert resolved_a == resolved_b == home_a == home_b
    assert resolved_a.parts[-4:] == (".local", "state", "hafa-recipes", "recipes-p2-eval-budget.json")
    assert not path_a.exists()
    assert not path_b.exists()

    # CLI report output paths must never target the ledger, control files, or canonical state dir.
    ledger = _init_ledger(tmp_path / "protected-ledger.json")
    for forbidden in ledger.protected_paths():
        with pytest.raises(BudgetRecordError, match="Refusing to write report"):
            assert_safe_report_output_path(forbidden, ledger)
    with pytest.raises(BudgetRecordError, match="protected phase budget state directory"):
        assert_safe_report_output_path(default_ledger_path().parent / "report.json", ledger)
    # Normal report path outside protected targets is allowed.
    safe_report = tmp_path / "reports" / "eval.json"
    assert assert_safe_report_output_path(safe_report, ledger) == safe_report.resolve(strict=False)


def test_rename_or_replace_ledger_refuses_reinit_and_halts_for_reconciliation(tmp_path: Path):
    ledger_path = tmp_path / "canonical.json"
    ledger = _init_ledger(ledger_path, hard_cap_microusd=100_000)
    spec = CallBudgetSpec(
        kind="model",
        model="gpt-5.6-luna",
        text_input_bytes=1_000,
        max_output_tokens=1_000,
    )
    res = ledger.reserve_call(spec, run_id="r1", entry_point="recipe_golden_eval")
    ledger.settle_call(res, actual_microusd=500)

    # Rename spent ledger out of the way: write-once provisioning record survives.
    renamed = tmp_path / "canonical.spent.bak.json"
    ledger_path.rename(renamed)

    # Re-running --init-ledger MUST fail because the provisioning record exists.
    fresh = PhaseBudgetLedger(_test_ledger_path=ledger_path)
    with pytest.raises(BudgetRecordError, match="already exists"):
        fresh.init_ledger()
    assert not ledger_path.exists()

    # Attempting to inspect or reserve against missing ledger with existing record halts for reconciliation.
    with pytest.raises(BudgetReconciliationError, match="manual reconciliation"):
        fresh.reserve_call(spec, run_id="r2", entry_point="recipe_golden_eval")

    # Control record durably records the halt.
    control_data = json.loads(fresh._control_path.read_text(encoding="utf-8"))
    assert control_data["halted"] is True

    # Replacing with a freshly initialized ledger from elsewhere fails checksum/phase_id verification.
    other_path = tmp_path / "other.json"
    _init_ledger(other_path, hard_cap_microusd=100_000)
    ledger_path.write_bytes(other_path.read_bytes())
    with pytest.raises(BudgetReconciliationError, match="integrity mismatch"):
        fresh.reserve_call(spec, run_id="r3", entry_point="recipe_golden_eval")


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
    assert len(fsynced_dirs) >= 3
    assert all(d == tmp_path.resolve() for d in fsynced_dirs)
    after_init = len(fsynced_dirs)

    spec = CallBudgetSpec(
        kind="model",
        model="gpt-5.6-luna",
        text_input_bytes=1_000,
        max_output_tokens=1_000,
    )
    reservation = ledger.reserve_call(spec, run_id="r1", entry_point="recipe_golden_eval")
    assert len(fsynced_dirs) > after_init
    after_reserve = len(fsynced_dirs)

    ledger.settle_call(reservation, actual_microusd=1_000)
    assert len(fsynced_dirs) > after_reserve

    # Corrupt stored totals by dropping a charge while leaving valid JSON -> must fail closed.
    raw = json.loads(ledger_path.read_text(encoding="utf-8"))
    raw["charges"] = []
    ledger_path.write_text(json.dumps(raw, indent=2), encoding="utf-8")
    with pytest.raises(BudgetRecordError, match="integrity mismatch"):
        ledger.snapshot()


def test_parallel_processes_on_one_ledger_enforce_inflight_barrier_and_cap(tmp_path: Path):
    ledger_path = tmp_path / "parallel-ledger.json"
    spec = CallBudgetSpec(
        kind="model",
        model="gpt-5.6-luna",
        text_input_bytes=1_000,
        max_output_tokens=4_000,
    )
    single_worst = spec.worst_case_microusd()
    # Cap fits 3 charges, while the cross-process in-flight barrier allows only 1 unsettled reservation.
    cap = single_worst * 3 + 10
    _init_ledger(ledger_path, hard_cap_microusd=cap)

    worker_code = (
        "import json, sys\n"
        "from pathlib import Path\n"
        "from evals.phase_budget import (\n"
        "    BudgetCapExceededError, BudgetReconciliationError, CallBudgetSpec, PhaseBudgetLedger,\n"
        ")\n"
        "ledger = PhaseBudgetLedger(hard_cap_microusd=int(sys.argv[2]), _test_ledger_path=Path(sys.argv[1]))\n"
        "spec = CallBudgetSpec(kind='model', model='gpt-5.6-luna', text_input_bytes=1000, max_output_tokens=4000)\n"
        "try:\n"
        "    res = ledger.reserve_call(spec, run_id=sys.argv[3], entry_point='parallel_test')\n"
        "    print(json.dumps({'status': 'admitted', 'charge_id': res.charge_id}))\n"
        "except BudgetReconciliationError:\n"
        "    print(json.dumps({'status': 'blocked_inflight'}))\n"
        "except BudgetCapExceededError:\n"
        "    print(json.dumps({'status': 'cap_exceeded'}))\n"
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
        for idx in range(6)
    ]

    statuses: list[str] = []
    for proc in procs:
        stdout, stderr = proc.communicate(timeout=30)
        assert proc.returncode == 0, stderr
        statuses.append(json.loads(stdout.strip())["status"])

    # Exactly 1 process wins the in-flight barrier; all other concurrent processes are blocked.
    assert statuses.count("admitted") == 1
    assert statuses.count("blocked_inflight") == 5
    final_snap = PhaseBudgetLedger(_test_ledger_path=ledger_path).snapshot()
    assert final_snap.in_flight_reservations == 1
    assert final_snap.reconciliation_required is True
    assert final_snap.effective_committed_microusd == single_worst


def test_crash_leaves_inflight_entry_that_blocks_fresh_process(tmp_path: Path):
    ledger_path = tmp_path / "crash-ledger.json"
    _init_ledger(ledger_path, hard_cap_microusd=PHASE_HARD_CAP_MICROUSD)
    api_dir = Path(__file__).resolve().parents[1]

    # Process 1 reserves and exits abruptly without settling or marking unresolved (crash simulation).
    crash_worker = (
        "import sys\n"
        "from pathlib import Path\n"
        "from evals.phase_budget import CallBudgetSpec, PhaseBudgetLedger\n"
        "ledger = PhaseBudgetLedger(_test_ledger_path=Path(sys.argv[1]))\n"
        "spec = CallBudgetSpec(kind='model', model='gpt-5.6-luna', text_input_bytes=500, max_output_tokens=1000)\n"
        "ledger.reserve_call(spec, run_id='crashed-run', entry_point='recipe_real_import_eval')\n"
    )
    p1 = subprocess.run(
        [sys.executable, "-c", crash_worker, str(ledger_path)],
        cwd=str(api_dir),
        capture_output=True,
        text=True,
        timeout=30,
        check=True,
    )
    assert p1.returncode == 0

    # Fresh process 2 MUST be blocked on both paid pre-run estimate and call reservation.
    fresh_worker = (
        "import json, sys\n"
        "from pathlib import Path\n"
        "from evals.phase_budget import (\n"
        "    BudgetHaltedError, BudgetReconciliationError, CallBudgetSpec, PhaseBudgetLedger, RunEstimate,\n"
        ")\n"
        "ledger = PhaseBudgetLedger(_test_ledger_path=Path(sys.argv[1]))\n"
        "snap = ledger.snapshot()\n"
        "spec = CallBudgetSpec(kind='model', model='gpt-5.6-luna', text_input_bytes=500, max_output_tokens=1000)\n"
        "res_blocked = False\n"
        "est_blocked = False\n"
        "try:\n"
        "    ledger.reserve_call(spec, run_id='fresh-run', entry_point='recipe_golden_eval')\n"
        "except BudgetReconciliationError:\n"
        "    res_blocked = True\n"
        "try:\n"
        "    ledger.record_pre_run_estimate(\n"
        "        RunEstimate('recipe_golden_eval', 1, ('gpt-5.6-luna',), 100, 1000), dry_run=False\n"
        "    )\n"
        "except BudgetHaltedError:\n"
        "    est_blocked = True\n"
        "print(json.dumps({'in_flight': snap.in_flight_reservations, 'recon': snap.reconciliation_required, 'res_blocked': res_blocked, 'est_blocked': est_blocked}))\n"
    )
    p2 = subprocess.run(
        [sys.executable, "-c", fresh_worker, str(ledger_path)],
        cwd=str(api_dir),
        capture_output=True,
        text=True,
        timeout=30,
        check=True,
    )
    result = json.loads(p2.stdout.strip())
    assert result == {
        "in_flight": 1,
        "recon": True,
        "res_blocked": True,
        "est_blocked": True,
    }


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

    ledger_run2 = PhaseBudgetLedger(
        hard_cap_microusd=PHASE_HARD_CAP_MICROUSD,
        _test_ledger_path=ledger_path,
    )
    snap_mid = ledger_run2.snapshot()
    assert snap_mid.hard_cap_microusd == cap
    assert snap_mid.settled_microusd == 5_000
    assert snap_mid.remaining_microusd == cap - 5_000

    async with ledger_run2.guarded_call(spec, run_id="run-2", entry_point="recipe_real_import_eval") as lease:
        provider_calls += 1
        lease.settle_actual(5_000)

    ledger_run3 = PhaseBudgetLedger(
        hard_cap_microusd=PHASE_HARD_CAP_MICROUSD,
        _test_ledger_path=ledger_path,
    )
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

    ledger2 = PhaseBudgetLedger(hard_cap_microusd=cap, _test_ledger_path=ledger_path)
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
    _init_ledger(corrupt_path)
    corrupt_path.write_text("{not valid json", encoding="utf-8")
    ledger = PhaseBudgetLedger(_test_ledger_path=corrupt_path)
    spec = CallBudgetSpec(
        kind="model",
        model="gpt-5.6-luna",
        text_input_bytes=1_000,
        max_output_tokens=1_000,
    )
    called = False
    with pytest.raises(BudgetReconciliationError):
        async with ledger.guarded_call(spec, run_id="r1", entry_point="recipe_golden_eval"):
            called = True  # pragma: no cover
    assert called is False
    control_data = json.loads(ledger._control_path.read_text(encoding="utf-8"))
    assert control_data["halted"] is True

    blocker = tmp_path / "not-a-dir"
    blocker.write_text("file", encoding="utf-8")
    unwritable_ledger = PhaseBudgetLedger(_test_ledger_path=blocker / "budget.json")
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
    # Pre-dispatch pricing/allowlist failure persists halt when state is writable.
    assert ledger.snapshot().halted is True


@pytest.mark.asyncio
async def test_failed_halt_write_raises_terminal_and_inflight_entry_still_blocks(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    # Case 1: HTTP 500 + both mark_unresolved AND halt_phase fail -> raises terminal error,
    # and a fresh PhaseBudgetLedger instance is STILL blocked by the durable in-flight entry.
    ledger_path = tmp_path / "failed-halt.json"
    ledger = _init_ledger(ledger_path)
    monkeypatch.setattr(
        ledger,
        "mark_unresolved",
        lambda *_a, **_kw: (_ for _ in ()).throw(BudgetRecordError("disk full on mark_unresolved")),
    )
    monkeypatch.setattr(
        ledger,
        "halt_phase",
        lambda *_a, **_kw: (_ for _ in ()).throw(BudgetRecordError("disk full on halt_phase")),
    )

    guard = BudgetedExtractorGuard(ledger, run_id="r-fail-halt")
    guard.reset_case_metrics("fail_halt_case")

    async def fake_500(url: str, *, json: dict, **_kwargs) -> httpx.Response:
        return httpx.Response(500, request=httpx.Request("POST", url))

    payload = {
        "model": "gpt-5.6-luna",
        "messages": [{"role": "user", "content": "Extract recipe"}],
        "max_completion_tokens": 1_000,
    }
    with pytest.raises(_BudgetStopSignal) as exc_info:
        await guard.execute_chat_post(
            fake_500, "https://api.openai.com/v1/chat/completions", payload=payload, kwargs={}
        )
    assert isinstance(exc_info.value.error, BudgetRecordError)
    assert "halt write failed" in str(exc_info.value.error)

    # Fresh ledger instance sees the leftover in-flight entry and blocks every later reservation.
    fresh_ledger = PhaseBudgetLedger(_test_ledger_path=ledger_path)
    assert fresh_ledger.snapshot().in_flight_reservations == 1
    assert fresh_ledger.snapshot().reconciliation_required is True
    with pytest.raises(BudgetReconciliationError, match="still in-flight"):
        fresh_ledger.reserve_call(
            CallBudgetSpec(
                kind="model",
                model="gpt-5.6-luna",
                text_input_bytes=100,
                max_output_tokens=500,
            ),
            run_id="r-after-fail",
            entry_point="recipe_golden_eval",
        )

    # Case 2: Settlement pricing failure when mark_unresolved halt write fails -> error is NOT
    # discarded, raises terminal BudgetRecordError, and in-flight entry blocks a fresh ledger.
    ledger2_path = tmp_path / "failed-settlement-halt.json"
    ledger2 = _init_ledger(ledger2_path)
    monkeypatch.setattr(
        ledger2,
        "mark_unresolved",
        lambda *_a, **_kw: (_ for _ in ()).throw(BudgetRecordError("unwritable during settlement halt")),
    )
    guard2 = BudgetedExtractorGuard(ledger2, run_id="r-settle-fail")
    guard2.reset_case_metrics("settle_fail_case")

    async def fake_missing_usage(url: str, *, json: dict, **_kwargs) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "model": "gpt-5.6-luna",
                "choices": [{"message": {"content": "{}"}}],
                "usage": {},
            },
            request=httpx.Request("POST", url),
        )

    with pytest.raises(_BudgetStopSignal) as exc_info2:
        await guard2.execute_chat_post(
            fake_missing_usage,
            "https://api.openai.com/v1/chat/completions",
            payload=payload,
            kwargs={},
        )
    assert isinstance(exc_info2.value.error, BudgetRecordError)
    assert "failed to persist pricing halt" in str(exc_info2.value.error)

    fresh_ledger2 = PhaseBudgetLedger(_test_ledger_path=ledger2_path)
    with pytest.raises(BudgetReconciliationError, match="still in-flight"):
        fresh_ledger2.reserve_call(
            CallBudgetSpec(
                kind="model",
                model="gpt-5.6-luna",
                text_input_bytes=100,
                max_output_tokens=500,
            ),
            run_id="r-after-settle-fail",
            entry_point="recipe_golden_eval",
        )


@pytest.mark.asyncio
async def test_served_model_and_tier_mismatch_settle_at_worst_case_and_halt(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    # Case 1: Fake Terra request reporting Luna (even though Luna IS in the pricing catalog)
    # MUST settle at Terra's reserved worst case, persist halt, and raise terminal.
    ledger_path = tmp_path / "mismatch.json"
    ledger = _init_ledger(ledger_path)
    guard = BudgetedExtractorGuard(
        ledger,
        run_id="r-mismatch",
        allowed_models=frozenset({"gpt-5.6-terra"}),
    )
    guard.reset_case_metrics("mismatch_case")

    async def fake_terra_returns_luna(url: str, *, json: dict, **_kwargs) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "model": "gpt-5.6-luna",
                "service_tier": "default",
                "choices": [{"message": {"content": "{}"}}],
                "usage": {"prompt_tokens": 20, "completion_tokens": 10},
            },
            request=httpx.Request("POST", url),
        )

    terra_payload = {
        "model": "gpt-5.6-terra",
        "messages": [{"role": "user", "content": "Extract recipe"}],
        "max_completion_tokens": 2_000,
    }
    expected_worst = worst_case_model_call_microusd(
        "gpt-5.6-terra",
        text_input_bytes=len(b"Extract recipe"),
        max_output_tokens=2_000,
    )
    with pytest.raises(_BudgetStopSignal) as exc_info:
        await guard.execute_chat_post(
            fake_terra_returns_luna,
            "https://api.openai.com/v1/chat/completions",
            payload=terra_payload,
            kwargs={},
        )
    assert isinstance(exc_info.value.error, BudgetModelMismatchError)

    snap = PhaseBudgetLedger(_test_ledger_path=ledger_path).snapshot()
    assert snap.halted is True
    assert snap.settled_microusd == expected_worst
    assert snap.reserved_microusd == 0
    assert snap.in_flight_reservations == 0

    # Subsequent reservation on fresh ledger instance is refused because phase is halted.
    with pytest.raises(BudgetHaltedError, match="halted"):
        PhaseBudgetLedger(_test_ledger_path=ledger_path).reserve_call(
            CallBudgetSpec(
                kind="model",
                model="gpt-5.6-terra",
                text_input_bytes=100,
                max_output_tokens=500,
            ),
            run_id="r-after-mismatch",
            entry_point="recipe_real_import_eval",
        )

    # Case 2: Tier mismatch (priority returned on standard route) settles at worst case and halts.
    tier_path = tmp_path / "tier-mismatch.json"
    tier_ledger = _init_ledger(tier_path)
    tier_guard = BudgetedExtractorGuard(tier_ledger, run_id="r-tier")
    tier_guard.reset_case_metrics("tier_case")

    async def fake_priority_tier(url: str, *, json: dict, **_kwargs) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "model": "gpt-5.6-luna-2026-08-01",
                "service_tier": "priority",
                "choices": [{"message": {"content": "{}"}}],
                "usage": {"prompt_tokens": 50, "completion_tokens": 20},
            },
            request=httpx.Request("POST", url),
        )

    luna_payload = {
        "model": "gpt-5.6-luna",
        "messages": [{"role": "user", "content": "Extract recipe"}],
        "max_completion_tokens": 1_000,
    }
    expected_luna_worst = worst_case_model_call_microusd(
        "gpt-5.6-luna",
        text_input_bytes=len(b"Extract recipe"),
        max_output_tokens=1_000,
    )
    with pytest.raises(_BudgetStopSignal) as tier_exc:
        await tier_guard.execute_chat_post(
            fake_priority_tier,
            "https://api.openai.com/v1/chat/completions",
            payload=luna_payload,
            kwargs={},
        )
    assert isinstance(tier_exc.value.error, BudgetModelMismatchError)
    tier_snap = PhaseBudgetLedger(_test_ledger_path=tier_path).snapshot()
    assert tier_snap.halted is True
    assert tier_snap.settled_microusd == expected_luna_worst

    # Case 3: Documented alias reserves at worst destination and accepts dated snapshots of targets.
    monkeypatch.setitem(
        phase_budget.DOCUMENTED_MODEL_ALIASES,
        "recipe-alias-test",
        ("gpt-5.6-luna", "gpt-5.6-terra"),
    )
    alias_ledger = _init_ledger(tmp_path / "alias-ok.json")
    alias_spec = CallBudgetSpec(
        kind="model",
        model="recipe-alias-test",
        text_input_bytes=100,
        max_output_tokens=1_000,
    )
    assert alias_spec.worst_case_microusd() == worst_case_model_call_microusd(
        "gpt-5.6-terra", text_input_bytes=100, max_output_tokens=1_000
    )
    async with alias_ledger.guarded_call(
        alias_spec, run_id="r-alias", entry_point="recipe_golden_eval"
    ) as lease:
        cost = lease.settle_model_usage(
            "gpt-5.6-luna-2026-08-01",
            input_tokens=100,
            cached_input_tokens=0,
            output_tokens=50,
            billing_tier="default",
        )
    assert cost == actual_model_call_microusd(
        "gpt-5.6-luna", input_tokens=100, cached_input_tokens=0, output_tokens=50
    )
    assert alias_ledger.snapshot().halted is False


@pytest.mark.asyncio
async def test_estimate_dispatch_ceiling_mismatch_is_refused_with_zero_provider_calls(
    tmp_path: Path,
):
    img = _png_data_url(320, 320)

    def _vision_payload(num_images: int) -> dict:
        return {
            "model": "gpt-5.6-luna",
            "messages": [
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": "Extract"},
                        *[
                            {"type": "image_url", "image_url": {"url": img, "detail": "low"}}
                            for _ in range(num_images)
                        ],
                    ],
                }
            ],
            "max_completion_tokens": 1_000,
        }

    # 1. Slideshow estimated at 8 slides refuses a 9-slide dispatch before provider call.
    slide_cfg = RealImportRuntimeConfig(max_slide_count=8, video_frame_extraction_enabled=False)
    slide_case = {"id": "slide_8", "category": "caption_slideshow", "max_slide_count": 8}
    assert case_image_ceiling(slide_case, slide_cfg) == 8

    slide_ledger = _init_ledger(tmp_path / "slide-ceiling.json")
    slide_guard = BudgetedExtractorGuard(slide_ledger, run_id="r-slide", runtime_config=slide_cfg)
    slide_guard.reset_case_metrics("slide_8", max_images=case_image_ceiling(slide_case, slide_cfg))
    post_spy = AsyncMock()
    with pytest.raises(_BudgetStopSignal) as slide_exc:
        await slide_guard.execute_chat_post(
            post_spy,
            "https://api.openai.com/v1/chat/completions",
            payload=_vision_payload(9),
            kwargs={},
        )
    assert isinstance(slide_exc.value.error, BudgetPricingError)
    assert "exceeds estimated ceiling" in str(slide_exc.value.error)
    assert post_spy.await_count == 0
    assert slide_ledger.snapshot().halted is True

    # 2. Video case estimated at the runtime ceiling (12) refuses a 13-frame dispatch.
    frame_cfg = RealImportRuntimeConfig(video_frame_extraction_enabled=True, max_frame_count=12)
    frame_case = {"id": "video_12", "category": "on_screen_text"}
    assert case_image_ceiling(frame_case, frame_cfg) == 12
    # A lower per-case ceiling than the sampler's runtime ceiling is refused before paid work.
    with pytest.raises(ValueError, match="must equal the runtime ceiling"):
        case_image_ceiling({"id": "video_6", "category": "on_screen_text", "max_frame_count": 6}, frame_cfg)

    frame_ledger = _init_ledger(tmp_path / "frame-ceiling.json")
    frame_guard = BudgetedExtractorGuard(frame_ledger, run_id="r-frame", runtime_config=frame_cfg)
    frame_guard.reset_case_metrics("video_12", max_images=case_image_ceiling(frame_case, frame_cfg))
    with pytest.raises(_BudgetStopSignal) as frame_exc:
        await frame_guard.execute_chat_post(
            post_spy,
            "https://api.openai.com/v1/chat/completions",
            payload=_vision_payload(13),
            kwargs={},
        )
    assert isinstance(frame_exc.value.error, BudgetPricingError)
    assert "exceeds estimated ceiling" in str(frame_exc.value.error)
    assert post_spy.await_count == 0
    with pytest.raises(ValueError, match="must equal the runtime ceiling"):
        case_image_ceiling({"id": "slide_6", "category": "caption_slideshow", "max_slide_count": 6}, slide_cfg)

    # 3. Case exceeding runtime config ceiling or below sampler minimum is refused at estimation time.
    with pytest.raises(ValueError, match="must equal the runtime ceiling"):
        case_image_ceiling(
            {"id": "slide_over", "category": "caption_slideshow", "max_slide_count": 12},
            slide_cfg,
        )
    with pytest.raises(ValueError, match="max_frame_count must be between 6 and 12"):
        RealImportRuntimeConfig(video_frame_extraction_enabled=True, max_frame_count=1)
    with pytest.raises(ValueError, match="max_frame_count must be an integer in \\[6, 12\\]"):
        case_image_ceiling(
            {"id": "video_too_low", "category": "on_screen_text", "max_frame_count": 1},
            frame_cfg,
        )


def test_snapshot_suffix_only_strips_real_past_dates():
    from evals.phase_budget import _strip_snapshot, alias_destinations

    assert _strip_snapshot("gpt-5.6-terra-2026-01-15") == "gpt-5.6-terra"
    assert _strip_snapshot("gpt-5.6-terra-9999-99-99") == "gpt-5.6-terra-9999-99-99"
    assert _strip_snapshot("gpt-5.6-terra-2026-02-30") == "gpt-5.6-terra-2026-02-30"
    assert _strip_snapshot("gpt-5.6-terra-2999-01-01") == "gpt-5.6-terra-2999-01-01"
    assert alias_destinations("gpt-5.6-terra-9999-99-99") == ("gpt-5.6-terra-9999-99-99",)


def test_os_home_dir_fails_closed_on_posix_lookup_failure_and_ignores_home_env(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    import pwd

    from evals.phase_budget import _os_home_dir

    expected_home = Path(pwd.getpwuid(os.getuid()).pw_dir)
    monkeypatch.setenv("HOME", str(tmp_path / "override-home"))
    assert _os_home_dir() == expected_home

    def _boom(_uid: int):
        raise KeyError("uid not found")

    monkeypatch.setattr(pwd, "getpwuid", _boom)
    with pytest.raises(BudgetRecordError, match="Could not resolve OS home directory"):
        _os_home_dir()


def test_ledger_leaf_symlink_replacement_keeps_canonical_sidecars_and_halts(tmp_path: Path):
    canonical_dir = tmp_path / "canonical"
    other_dir = tmp_path / "other"
    canonical_ledger_path = canonical_dir / "recipes-p2-eval-budget.json"
    other_ledger_path = other_dir / "recipes-p2-eval-budget.json"

    _init_ledger(canonical_ledger_path, hard_cap_microusd=100_000)
    _init_ledger(other_ledger_path, hard_cap_microusd=100_000)

    # Back up the original ledger and replace the canonical leaf with a symlink to the copy.
    backup_bytes = canonical_ledger_path.read_bytes()
    canonical_ledger_path.unlink()
    canonical_ledger_path.symlink_to(other_ledger_path)

    # Sidecars must remain anchored beside the canonical ledger name, not the symlink target.
    fresh = PhaseBudgetLedger(_test_ledger_path=canonical_ledger_path)
    assert fresh.path == canonical_dir.resolve() / "recipes-p2-eval-budget.json"
    assert fresh._control_path.parent == canonical_dir.resolve()
    assert fresh._provision_path.parent == canonical_dir.resolve()

    spec = CallBudgetSpec(
        kind="model",
        model="gpt-5.6-luna",
        text_input_bytes=500,
        max_output_tokens=500,
    )
    with pytest.raises(BudgetReconciliationError, match="symlink"):
        fresh.reserve_call(spec, run_id="r-symlink", entry_point="recipe_golden_eval")

    # Even if the original file is restored, the canonical control record stays halted.
    canonical_ledger_path.unlink()
    canonical_ledger_path.write_bytes(backup_bytes)
    with pytest.raises(BudgetHaltedError):
        PhaseBudgetLedger(_test_ledger_path=canonical_ledger_path).reserve_call(
            spec, run_id="r-after-restore", entry_point="recipe_golden_eval"
        )


def test_dated_snapshot_pricing_applied_in_both_reservation_and_settlement(tmp_path: Path):
    snapshot_model = "gpt-5.6-luna-2026-01-15"
    custom_pricing = {
        "gpt-5.6-luna": {
            "input_per_million": 0.20,
            "cached_input_per_million": 0.02,
            "output_per_million": 1.20,
        },
        snapshot_model: {
            "input_per_million": 1.50,
            "cached_input_per_million": 0.15,
            "output_per_million": 9.00,
        },
    }
    family_worst = worst_case_model_call_microusd(
        "gpt-5.6-luna",
        text_input_bytes=1_000,
        max_output_tokens=1_000,
        pricing=custom_pricing,
    )
    snapshot_worst = worst_case_model_call_microusd(
        snapshot_model,
        text_input_bytes=1_000,
        max_output_tokens=1_000,
        pricing=custom_pricing,
    )
    # A family reservation must cover any configured dated snapshot it could be served by.
    assert family_worst >= snapshot_worst

    ledger = _init_ledger(tmp_path / "snapshot-pricing.json")
    spec = CallBudgetSpec(
        kind="model",
        model=snapshot_model,
        text_input_bytes=1_000,
        max_output_tokens=1_000,
    )
    res = ledger.reserve_call(
        spec,
        run_id="r-snap",
        entry_point="recipe_golden_eval",
        pricing=custom_pricing,
    )
    assert res.reserved_microusd == snapshot_worst
    actual = ledger.settle_model_call(
        res,
        reported_model=snapshot_model,
        input_tokens=1_000,
        cached_input_tokens=0,
        output_tokens=1_000,
        reported_tier="default",
        pricing=custom_pricing,
    )
    expected_actual = actual_model_call_microusd(
        snapshot_model,
        input_tokens=1_000,
        cached_input_tokens=0,
        output_tokens=1_000,
        pricing=custom_pricing,
    )
    # 1000 * 1.50 + 1000 * 9.00 = 10_500 microUSD (vs 1_400 microUSD at family rate)
    assert actual == expected_actual == 10_500


def test_init_ledger_fsyncs_parent_of_every_newly_created_directory(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    from evals import phase_budget

    fsynced_dirs: list[Path] = []
    real_fsync_dir = phase_budget._fsync_directory

    def _recording_fsync_dir(directory: Path) -> None:
        fsynced_dirs.append(directory.resolve())
        real_fsync_dir(directory)

    monkeypatch.setattr(phase_budget, "_fsync_directory", _recording_fsync_dir)
    nested_ledger = tmp_path / "level1" / "level2" / "recipes-p2-eval-budget.json"
    PhaseBudgetLedger(_test_ledger_path=nested_ledger).init_ledger()

    assert tmp_path.resolve() in fsynced_dirs
    assert (tmp_path / "level1").resolve() in fsynced_dirs
    assert (tmp_path / "level1" / "level2").resolve() in fsynced_dirs


def test_write_once_json_completes_partial_writes_and_fails_on_zero_write(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    real_write = os.write

    # 1. Partial writes (16 bytes at a time) loop until the full record is written.
    def _chunked_write(fd: int, data: bytes | memoryview) -> int:
        chunk = bytes(data[:16])
        return real_write(fd, chunk)

    monkeypatch.setattr(os, "write", _chunked_write)
    ok_path = tmp_path / "chunked" / "budget.json"
    ledger = PhaseBudgetLedger(_test_ledger_path=ok_path)
    ledger.init_ledger()
    assert json.loads(ledger._provision_path.read_text(encoding="utf-8"))["phase"] == "recipes-p2"

    # 2. A zero-byte short write fails initialization cleanly instead of succeeding with truncated JSON.
    monkeypatch.setattr(os, "write", lambda _fd, _data: 0)
    bad_path = tmp_path / "short-write" / "budget.json"
    with pytest.raises(BudgetRecordError, match="Could not write provisioning record"):
        PhaseBudgetLedger(_test_ledger_path=bad_path).init_ledger()


def test_non_string_charge_status_triggers_reconciliation_halt(tmp_path: Path):
    ledger_path = tmp_path / "bad-status.json"
    ledger = _init_ledger(ledger_path)
    data = json.loads(ledger_path.read_text(encoding="utf-8"))
    data["charges"] = [
        {
            "charge_id": "c1",
            "status": [],
            "reserved_microusd": 100,
            "actual_microusd": None,
        }
    ]
    ledger_path.write_text(json.dumps(data), encoding="utf-8")

    with pytest.raises(BudgetReconciliationError):
        ledger.snapshot()
    control_data = json.loads(ledger._control_path.read_text(encoding="utf-8"))
    assert control_data["halted"] is True


def test_lower_instance_cap_does_not_overwrite_persisted_phase_cap(tmp_path: Path):
    ledger_path = tmp_path / "cap-preserve.json"
    full_ledger = _init_ledger(ledger_path, hard_cap_microusd=10_000_000)
    spec = CallBudgetSpec(
        kind="model",
        model="gpt-5.6-luna",
        text_input_bytes=1_000,
        max_output_tokens=1_000,
    )
    res = full_ledger.reserve_call(spec, run_id="r1", entry_point="recipe_golden_eval")
    # Settle $2.00? Reserve was smaller; use $0.0005 settled and $0.0002 lower cap instance.
    full_ledger.settle_call(res, actual_microusd=500)

    low_cap_ledger = PhaseBudgetLedger(_test_ledger_path=ledger_path, hard_cap_microusd=200)
    estimate = RunEstimate(
        entry_point="recipe_golden_eval",
        cases_count=1,
        models=("gpt-5.6-luna",),
        estimated_typical_microusd=100,
        estimated_worst_case_microusd=150,
    )
    rec = low_cap_ledger.record_pre_run_estimate(estimate, dry_run=True)
    assert rec["remaining_headroom_before_microusd"] == 0
    assert rec["fits_headroom"] is False

    # Persisted ledger must keep the original $10 cap and remain readable without halting.
    persisted = json.loads(ledger_path.read_text(encoding="utf-8"))
    assert persisted["hard_cap_microusd"] == 10_000_000
    assert persisted["remaining_microusd"] == 10_000_000 - 500
    snap = PhaseBudgetLedger(_test_ledger_path=ledger_path).snapshot()
    assert snap.halted is False
    assert snap.hard_cap_microusd == 10_000_000
    assert snap.remaining_microusd == 10_000_000 - 500


def test_post_replace_control_dir_fsync_failure_blocks_second_process_dispatch(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    from evals import phase_budget

    ledger_path = tmp_path / "post-replace-fail.json"
    ledger = _init_ledger(ledger_path, hard_cap_microusd=1_000_000)
    spec = CallBudgetSpec(
        kind="model",
        model="gpt-5.6-luna",
        text_input_bytes=1_000,
        max_output_tokens=1_000,
    )
    res = ledger.reserve_call(spec, run_id="r1", entry_point="recipe_golden_eval")

    # Let ledger write + control os.replace succeed, then fail only the control directory fsync.
    real_fsync_dir = phase_budget._fsync_directory
    fsync_calls = 0

    def _fail_second_fsync(directory: Path) -> None:
        nonlocal fsync_calls
        fsync_calls += 1
        if fsync_calls == 2:
            raise OSError("Simulated control directory fsync failure after os.replace")
        real_fsync_dir(directory)

    monkeypatch.setattr(phase_budget, "_fsync_directory", _fail_second_fsync)
    with pytest.raises(BudgetRecordError, match="fsync"):
        ledger.settle_call(res, actual_microusd=100)

    monkeypatch.setattr(phase_budget, "_fsync_directory", real_fsync_dir)

    # A fresh reader/process must NOT be able to reserve or dispatch from that state.
    second_process = PhaseBudgetLedger(_test_ledger_path=ledger_path)
    assert second_process.snapshot().halted is True
    with pytest.raises(BudgetHaltedError):
        second_process.reserve_call(spec, run_id="r2", entry_point="recipe_golden_eval")


def test_family_reservation_covers_higher_priced_dated_snapshot():
    from evals.phase_budget import resolve_model_pricing

    table = {
        "gpt-5.6-luna": {"input_per_million": 1.0, "output_per_million": 4.0},
        "gpt-5.6-luna-2026-01-15": {"input_per_million": 2.0, "output_per_million": 9.0},
    }
    family = resolve_model_pricing("gpt-5.6-luna", kind="model", pricing=table)
    snapshot = resolve_model_pricing("gpt-5.6-luna-2026-01-15", kind="model", pricing=table)
    assert family["input_per_million"] >= snapshot["input_per_million"]
    assert family["output_per_million"] >= snapshot["output_per_million"]


def test_family_reservation_settles_higher_priced_snapshot_within_reservation(tmp_path: Path):
    snapshot_model = "gpt-5.6-luna-2026-01-15"
    custom_pricing = {
        "gpt-5.6-luna": {"input_per_million": 0.20, "cached_input_per_million": 0.02, "output_per_million": 1.20},
        snapshot_model: {"input_per_million": 1.50, "cached_input_per_million": 0.15, "output_per_million": 9.00},
    }
    ledger = _init_ledger(tmp_path / "family-snapshot.json")
    res = ledger.reserve_call(
        CallBudgetSpec(kind="model", model="gpt-5.6-luna", text_input_bytes=1_000, max_output_tokens=1_000),
        run_id="r-family",
        entry_point="recipe_golden_eval",
        pricing=custom_pricing,
    )
    actual = ledger.settle_model_call(
        res,
        reported_model=snapshot_model,
        input_tokens=1_000,
        cached_input_tokens=0,
        output_tokens=1_000,
        reported_tier="default",
        pricing=custom_pricing,
    )
    assert actual == 10_500
    assert actual <= res.reserved_microusd
    assert ledger.snapshot().halted is False


def test_phase_hard_cap_constant_is_twenty_dollars(tmp_path: Path):
    assert PHASE_HARD_CAP_MICROUSD == 20_000_000
    ledger = _init_ledger(tmp_path / "twenty.json", hard_cap_microusd=20_000_000)
    assert ledger.snapshot().hard_cap_microusd == 20_000_000
    with pytest.raises(ValueError, match="hard_cap_microusd"):
        PhaseBudgetLedger(
            hard_cap_microusd=20_000_001,
            _test_ledger_path=tmp_path / "over-twenty.json",
        )


def test_raise_cap_preserves_charges_hash_chain_and_legacy_provisioned_ledger(tmp_path: Path):
    import hashlib

    ledger_path = tmp_path / "legacy-p2-budget.json"
    ledger = _init_ledger(ledger_path, hard_cap_microusd=10_000_000)
    spec = CallBudgetSpec(
        kind="model",
        model="gpt-5.6-terra",
        text_input_bytes=10_000,
        max_output_tokens=16_000,
    )
    ledger.record_pre_run_estimate(
        RunEstimate(
            entry_point="recipe_real_import_eval",
            cases_count=4,
            models=("gpt-5.6-luna",),
            estimated_typical_microusd=100_000,
            estimated_worst_case_microusd=500_000,
        ),
        run_id="prior-run",
    )
    r1 = ledger.reserve_call(spec, run_id="prior-run", entry_point="recipe_real_import_eval")
    ledger.settle_call(r1, actual_microusd=110_000)
    r2 = ledger.reserve_call(spec, run_id="prior-run", entry_point="recipe_real_import_eval")
    ledger.settle_call(r2, actual_microusd=100_000)

    # Simulate exact pre-PR live ledger state: no cap_adjustments key in ledger, no provision_sha256 in control.
    legacy_data = json.loads(ledger_path.read_text(encoding="utf-8"))
    legacy_data.pop("cap_adjustments", None)
    legacy_payload = json.dumps(legacy_data, indent=2, sort_keys=True) + "\n"
    ledger_path.write_text(legacy_payload, encoding="utf-8")
    pre_raise_sha = hashlib.sha256(legacy_payload.encode("utf-8")).hexdigest()

    legacy_control = json.loads(ledger._control_path.read_text(encoding="utf-8"))
    legacy_control.pop("provision_sha256", None)
    legacy_control["ledger_sha256"] = pre_raise_sha
    ledger._control_path.write_text(
        json.dumps(legacy_control, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )

    prov_bytes_before = ledger._provision_path.read_bytes()
    pre_seq = legacy_data["sequence"]
    pre_charges = list(legacy_data["charges"])
    pre_runs = list(legacy_data["runs"])

    # Before raising, a $15 worst-case estimate does not fit $9.79 headroom.
    before_snap = PhaseBudgetLedger(_test_ledger_path=ledger_path).snapshot()
    assert before_snap.hard_cap_microusd == 10_000_000
    assert before_snap.settled_microusd == 210_000
    assert before_snap.remaining_microusd == 9_790_000

    # Apply the audited cap raise.
    capped_snap = ledger.raise_cap(20_000_000, reason="Leon round-2 Q2, Dec 5 2026")
    # An explicitly $10-capped process keeps its own limit after raising the persisted cap.
    assert ledger.hard_cap_microusd == 10_000_000
    assert capped_snap.hard_cap_microusd == 10_000_000
    raised_snap = PhaseBudgetLedger(_test_ledger_path=ledger_path).snapshot()
    assert raised_snap.hard_cap_microusd == 20_000_000
    assert raised_snap.settled_microusd == 210_000
    assert raised_snap.reserved_microusd == 0
    assert raised_snap.effective_committed_microusd == 210_000
    assert raised_snap.remaining_microusd == 19_790_000
    assert raised_snap.settled_charges == 2
    assert raised_snap.cap_adjustments_count == 1
    assert raised_snap.halted is False

    # Write-once provisioning record is completely untouched.
    assert ledger._provision_path.read_bytes() == prov_bytes_before
    assert json.loads(prov_bytes_before.decode("utf-8"))["hard_cap_microusd"] == 10_000_000

    # Ledger preserves all prior charges/runs and records the audited cap adjustment.
    post_bytes = ledger_path.read_bytes()
    post_data = json.loads(post_bytes.decode("utf-8"))
    assert post_data["hard_cap_microusd"] == 20_000_000
    assert post_data["sequence"] == pre_seq + 1
    assert post_data["settled_microusd"] == 210_000
    assert post_data["effective_committed_microusd"] == 210_000
    assert post_data["remaining_microusd"] == 19_790_000
    assert post_data["charges"] == pre_charges
    assert post_data["runs"] == pre_runs
    assert len(post_data["cap_adjustments"]) == 1
    adj = post_data["cap_adjustments"][0]
    assert adj["old_cap_microusd"] == 10_000_000
    assert adj["new_cap_microusd"] == 20_000_000
    assert adj["reason"] == "Leon round-2 Q2, Dec 5 2026"
    assert adj["sequence"] == pre_seq + 1
    assert isinstance(adj["raised_at"], str) and adj["raised_at"].strip()

    # Control hash chain advances cleanly and pins provision_sha256.
    post_control = json.loads(ledger._control_path.read_text(encoding="utf-8"))
    assert post_control["prev_ledger_sha256"] == pre_raise_sha
    assert post_control["ledger_sha256"] == hashlib.sha256(post_bytes).hexdigest()
    assert post_control["sequence"] == pre_seq + 1
    assert post_control["charge_count"] == 2
    assert post_control["provision_sha256"] == hashlib.sha256(prov_bytes_before).hexdigest()

    # Fresh reader accepts the raised ledger, allows a $15 estimate, and records new spend cumulatively.
    fresh = PhaseBudgetLedger(_test_ledger_path=ledger_path)
    est = fresh.record_pre_run_estimate(
        RunEstimate(
            entry_point="recipe_real_import_eval",
            cases_count=12,
            models=("gpt-5.6-terra",),
            estimated_typical_microusd=4_000_000,
            estimated_worst_case_microusd=15_000_000,
        ),
        run_id="ticket-803-run",
    )
    assert est["fits_headroom"] is True
    fresh.require_estimate_fits_headroom(est)

    r3 = fresh.reserve_call(spec, run_id="ticket-803-run", entry_point="recipe_real_import_eval")
    final_snap = fresh.settle_call(r3, actual_microusd=50_000)
    assert final_snap.settled_microusd == 260_000
    assert final_snap.remaining_microusd == 20_000_000 - 260_000
    assert final_snap.settled_charges == 3
    assert final_snap.halted is False


def test_raise_cap_cli_subcommand_and_stepwise_raises(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
):
    ledger_path = tmp_path / "cli-raise.json"
    ledger = _init_ledger(ledger_path, hard_cap_microusd=10_000_000)
    spec = CallBudgetSpec(
        kind="model",
        model="gpt-5.6-luna",
        text_input_bytes=1_000,
        max_output_tokens=1_000,
    )
    res = ledger.reserve_call(spec, run_id="r1", entry_point="recipe_golden_eval")
    ledger.settle_call(res, actual_microusd=1_000)

    phase_budget._cli(
        ["raise-cap", "--new-cap-microusd", "15000000", "--reason", "Interim bump"],
        _test_ledger_path=ledger_path,
    )
    out1 = capsys.readouterr().out
    assert "$15.000000" in out1
    assert "Interim bump" in out1

    phase_budget._cli(
        [
            "raise-cap",
            "--new-cap-microusd",
            "20000000",
            "--reason",
            "Leon round-2 Q2, Dec 5 2026",
        ],
        _test_ledger_path=ledger_path,
    )
    out2 = capsys.readouterr().out
    assert "$20.000000" in out2
    assert "adjustments=2" in out2

    snap = PhaseBudgetLedger(_test_ledger_path=ledger_path).snapshot()
    assert snap.hard_cap_microusd == 20_000_000
    assert snap.settled_microusd == 1_000
    assert snap.remaining_microusd == 20_000_000 - 1_000
    assert snap.cap_adjustments_count == 2

    # CLI rejects mixing raise-cap with top-level --init-ledger, --status, or --hard-cap-microusd.
    with pytest.raises(SystemExit):
        phase_budget._cli(
            [
                "--init-ledger",
                "raise-cap",
                "--new-cap-microusd",
                "20000000",
                "--reason",
                "invalid mix",
            ],
            _test_ledger_path=ledger_path,
        )
    with pytest.raises(SystemExit):
        phase_budget._cli(
            [
                "--hard-cap-microusd",
                "10000000",
                "raise-cap",
                "--new-cap-microusd",
                "20000000",
                "--reason",
                "invalid mix",
            ],
            _test_ledger_path=ledger_path,
        )


def test_raise_cap_refuses_invalid_amounts_reasons_halted_and_inflight(tmp_path: Path):
    # Uninitialized ledger is refused.
    missing = PhaseBudgetLedger(_test_ledger_path=tmp_path / "missing.json")
    with pytest.raises(BudgetRecordError, match="missing"):
        missing.raise_cap(20_000_000, reason="Leon round-2 Q2, Dec 5 2026")

    ledger_path = tmp_path / "validation.json"
    ledger = _init_ledger(ledger_path, hard_cap_microusd=10_000_000)

    # Above code constant is refused.
    with pytest.raises(ValueError, match="new_cap_microusd"):
        ledger.raise_cap(PHASE_HARD_CAP_MICROUSD + 1, reason="too high")
    # Zero, negative, and bool are refused.
    for bad_cap in (0, -100, True):
        with pytest.raises(ValueError, match="new_cap_microusd"):
            ledger.raise_cap(bad_cap, reason="bad cap")  # type: ignore[arg-type]
    # Equal (no-op) and lower caps are refused.
    with pytest.raises(ValueError, match="strictly greater"):
        ledger.raise_cap(10_000_000, reason="no-op")
    with pytest.raises(ValueError, match="strictly greater"):
        ledger.raise_cap(9_000_000, reason="lowering")
    # Empty, whitespace, and oversized reasons are refused.
    with pytest.raises(ValueError, match="reason"):
        ledger.raise_cap(20_000_000, reason="")
    with pytest.raises(ValueError, match="reason"):
        ledger.raise_cap(20_000_000, reason="   ")
    with pytest.raises(ValueError, match="500"):
        ledger.raise_cap(20_000_000, reason="x" * 501)

    # Ledger state remained completely unchanged after all rejected attempts.
    assert ledger.snapshot().hard_cap_microusd == 10_000_000
    assert ledger.snapshot().cap_adjustments_count == 0

    # Refused while an in-flight reservation exists.
    inflight_path = tmp_path / "inflight.json"
    inflight_ledger = _init_ledger(inflight_path, hard_cap_microusd=10_000_000)
    spec = CallBudgetSpec(
        kind="model",
        model="gpt-5.6-luna",
        text_input_bytes=1_000,
        max_output_tokens=1_000,
    )
    inflight_ledger.reserve_call(spec, run_id="r-inflight", entry_point="recipe_golden_eval")
    with pytest.raises(BudgetReconciliationError, match="in-flight"):
        inflight_ledger.raise_cap(20_000_000, reason="Leon round-2 Q2, Dec 5 2026")

    # Refused on a halted ledger.
    halted_path = tmp_path / "halted.json"
    halted_ledger = _init_ledger(halted_path, hard_cap_microusd=10_000_000)
    halted_ledger.halt_phase("manual stop")
    with pytest.raises(BudgetHaltedError, match="halted"):
        halted_ledger.raise_cap(20_000_000, reason="Leon round-2 Q2, Dec 5 2026")


def test_tampered_provisioned_file_is_detected_before_and_after_cap_raise(tmp_path: Path):
    import hashlib

    def _tamper_json(path: Path, mutator) -> None:
        os.chmod(path, 0o600)
        obj = json.loads(path.read_text(encoding="utf-8"))
        mutator(obj)
        path.write_text(json.dumps(obj, indent=2, sort_keys=True) + "\n", encoding="utf-8")
        os.chmod(path, 0o444)

    # 1. Pre-PR ledger (without provision_sha256 in control): editing provisioned hard_cap_microusd is detected.
    legacy_path = tmp_path / "tamper-legacy.json"
    legacy_ledger = _init_ledger(legacy_path, hard_cap_microusd=10_000_000)
    legacy_control = json.loads(legacy_ledger._control_path.read_text(encoding="utf-8"))
    legacy_control.pop("provision_sha256", None)
    legacy_ledger._control_path.write_text(
        json.dumps(legacy_control, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    _tamper_json(legacy_ledger._provision_path, lambda p: p.__setitem__("hard_cap_microusd", 20_000_000))
    with pytest.raises(BudgetReconciliationError, match="integrity mismatch"):
        legacy_ledger.snapshot()
    assert json.loads(legacy_ledger._control_path.read_text(encoding="utf-8"))["halted"] is True

    # 2. Raised ledger: editing provisioned hard_cap_microusd after raise is detected and halts control.
    raised_path = tmp_path / "tamper-after-raise.json"
    raised_ledger = _init_ledger(raised_path, hard_cap_microusd=10_000_000)
    raised_ledger.raise_cap(20_000_000, reason="Leon round-2 Q2, Dec 5 2026")
    _tamper_json(raised_ledger._provision_path, lambda p: p.__setitem__("hard_cap_microusd", 20_000_000))
    with pytest.raises(BudgetReconciliationError):
        PhaseBudgetLedger(_test_ledger_path=raised_path).snapshot()
    assert json.loads(raised_ledger._control_path.read_text(encoding="utf-8"))["halted"] is True

    # 3. Raised ledger: editing a non-cap field in provisioned file is detected via provision_sha256.
    meta_path = tmp_path / "tamper-meta.json"
    meta_ledger = _init_ledger(meta_path, hard_cap_microusd=10_000_000)
    meta_ledger.raise_cap(20_000_000, reason="Leon round-2 Q2, Dec 5 2026")
    _tamper_json(meta_ledger._provision_path, lambda p: p.__setitem__("initial_ledger_sha256", "0" * 64))
    with pytest.raises(BudgetReconciliationError, match="checksum mismatch"):
        PhaseBudgetLedger(_test_ledger_path=meta_path).snapshot()
    assert json.loads(meta_ledger._control_path.read_text(encoding="utf-8"))["halted"] is True

    # 4. Provisioned hard_cap_microusd above PHASE_HARD_CAP_MICROUSD is detected and halts control.
    over_path = tmp_path / "tamper-over-cap.json"
    over_ledger = _init_ledger(over_path, hard_cap_microusd=10_000_000)
    _tamper_json(
        over_ledger._provision_path,
        lambda p: p.__setitem__("hard_cap_microusd", PHASE_HARD_CAP_MICROUSD + 1),
    )
    with pytest.raises(BudgetReconciliationError, match="hard_cap_microusd"):
        PhaseBudgetLedger(_test_ledger_path=over_path).raise_cap(20_000_000, reason="should fail")
    assert json.loads(over_ledger._control_path.read_text(encoding="utf-8"))["halted"] is True

    # 5. Hand-editing ledger hard_cap_microusd + forging control ledger_sha256 without valid cap_adjustments is detected.
    forged_path = tmp_path / "hand-edited.json"
    forged_ledger = _init_ledger(forged_path, hard_cap_microusd=10_000_000)
    forged_data = json.loads(forged_path.read_text(encoding="utf-8"))
    forged_data["hard_cap_microusd"] = 20_000_000
    forged_data["remaining_microusd"] = 20_000_000
    forged_data["sequence"] += 1
    forged_payload = json.dumps(forged_data, indent=2, sort_keys=True) + "\n"
    forged_path.write_text(forged_payload, encoding="utf-8")
    forged_ctrl = json.loads(forged_ledger._control_path.read_text(encoding="utf-8"))
    forged_ctrl["sequence"] = forged_data["sequence"]
    forged_ctrl["ledger_sha256"] = hashlib.sha256(forged_payload.encode("utf-8")).hexdigest()
    forged_ledger._control_path.write_text(
        json.dumps(forged_ctrl, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    with pytest.raises(BudgetReconciliationError, match="integrity mismatch"):
        PhaseBudgetLedger(_test_ledger_path=forged_path).snapshot()
    assert json.loads(forged_ledger._control_path.read_text(encoding="utf-8"))["halted"] is True

    # 6. Replacing provisioned file with a symlink is detected and halts control.
    sym_path = tmp_path / "tamper-symlink.json"
    sym_ledger = _init_ledger(sym_path, hard_cap_microusd=10_000_000)
    decoy_path = tmp_path / "decoy.provisioned.json"
    decoy_path.write_bytes(sym_ledger._provision_path.read_bytes())
    os.chmod(sym_ledger._provision_path, 0o600)
    sym_ledger._provision_path.unlink()
    sym_ledger._provision_path.symlink_to(decoy_path)
    with pytest.raises(BudgetReconciliationError, match="symlink"):
        PhaseBudgetLedger(_test_ledger_path=sym_path).snapshot()
    assert json.loads(sym_ledger._control_path.read_text(encoding="utf-8"))["halted"] is True


def test_legacy_first_save_pins_validated_provision_bytes_without_rereading(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    import hashlib

    ledger_path = tmp_path / "legacy-pin-budget.json"
    ledger = _init_ledger(ledger_path, hard_cap_microusd=10_000_000)
    legacy_control = json.loads(ledger._control_path.read_text(encoding="utf-8"))
    legacy_control.pop("provision_sha256", None)
    ledger._control_path.write_text(
        json.dumps(legacy_control, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )
    validated_sha = hashlib.sha256(ledger._provision_path.read_bytes()).hexdigest()

    real_load = ledger._load_locked
    original_read_bytes = Path.read_bytes

    def load_then_block_provision_reads():
        loaded = real_load()

        def guarded_read_bytes(self: Path) -> bytes:
            if self == ledger._provision_path:
                raise OSError("provisioning record unreadable after load")
            return original_read_bytes(self)

        monkeypatch.setattr(Path, "read_bytes", guarded_read_bytes)
        return loaded

    monkeypatch.setattr(ledger, "_load_locked", load_then_block_provision_reads)
    ledger.raise_cap(20_000_000, reason="Leon round-2 Q2, Dec 5 2026")
    monkeypatch.undo()

    control = json.loads(ledger._control_path.read_text(encoding="utf-8"))
    assert control["provision_sha256"] == validated_sha
    assert control["sequence"] == json.loads(ledger_path.read_text(encoding="utf-8"))["sequence"]
    assert PhaseBudgetLedger(_test_ledger_path=ledger_path).snapshot().hard_cap_microusd == 20_000_000

"""Run quantity scoring on a local, uncommitted set of permissioned real imports.

Real import URLs, downloaded media, and provider outputs stay strictly local and are
never written to git, stdout logs, or reports. Every paid model, transcription, and
vision call shares the phase-wide $10 cumulative budget ledger in evals/phase_budget.py.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import subprocess
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Iterator
from urllib.parse import urlsplit

import httpx

from evals.phase_budget import (
    PHASE_HARD_CAP_MICROUSD,
    BudgetPricingError,
    CallBudgetSpec,
    PhaseBudgetError,
    PhaseBudgetLedger,
    RunEstimate,
    actual_model_call_microusd,
    actual_transcription_call_microusd,
    estimate_messages_budget_inputs,
    format_usd,
)
from evals.run_recipe_model_eval import (
    _resolve_local_openai_key,
    print_estimate,
    score_recipe,
    summarize,
)

ROOT = Path(__file__).resolve().parent
DEFAULT_LOCAL_DIR = ROOT / "local"
DEFAULT_MANIFEST = DEFAULT_LOCAL_DIR / "real_imports_v1.json"
ENTRY_POINT = "recipe_real_import_eval"
REQUIRED_REAL_CATEGORIES = frozenset({"music_only", "on_screen_text", "caption_slideshow"})
ALLOWED_REAL_CATEGORIES = REQUIRED_REAL_CATEGORIES | {"video_transcript", "website_text"}

# Conservative text prompt byte ceilings for pre-run estimation of real extraction calls.
TEXT_EXTRACTION_WORST_CASE_BYTES = 24_000
TEXT_EXTRACTION_TYPICAL_INPUT_TOKENS = 2_400
TEXT_EXTRACTION_MAX_OUTPUT_TOKENS = 4_000
VISION_EXTRACTION_WORST_CASE_BYTES = 28_000
VISION_EXTRACTION_TYPICAL_TEXT_TOKENS = 3_000
VISION_EXTRACTION_MAX_OUTPUT_TOKENS = 5_000
TYPICAL_OUTPUT_TOKENS = 900
DEFAULT_PRIMARY_RETRIES = 2
DEFAULT_FALLBACK_RETRIES = 1
DEFAULT_MAX_AUDIO_SECONDS = 600
DEFAULT_TYPICAL_AUDIO_SECONDS = 90
DEFAULT_MAX_FRAME_COUNT = 8


class _BudgetStopSignal(BaseException):
    """Non-Exception halt signal so production retry loops cannot swallow a budget stop."""

    def __init__(self, error: PhaseBudgetError) -> None:
        super().__init__(str(error))
        self.error = error


def validate_real_import_manifest(
    manifest: dict[str, Any],
    *,
    require_all_categories: bool = True,
) -> None:
    """Validate local permissioned real-import manifest without logging URLs."""

    if not isinstance(manifest, dict):
        raise ValueError("Real-import manifest must be a JSON object")
    if manifest.get("local_only") is not True:
        raise ValueError("Real-import manifest must declare local_only: true")
    if not str(manifest.get("dataset_version") or "").strip():
        raise ValueError("Real-import manifest requires dataset_version")
    cases = manifest.get("cases")
    if not isinstance(cases, list) or not cases:
        raise ValueError("Real-import manifest must contain a non-empty cases list")

    seen_ids: set[str] = set()
    categories: set[str] = set()
    for case in cases:
        if not isinstance(case, dict):
            raise ValueError("Each real-import case must be an object")
        case_id = case.get("id")
        if not isinstance(case_id, str) or not case_id.strip():
            raise ValueError("Each real-import case requires a non-empty string id")
        if "://" in case_id:
            raise ValueError("Case id must be an opaque label, never a URL")
        if case_id in seen_ids:
            raise ValueError(f"Duplicate case id: {case_id}")
        seen_ids.add(case_id)

        category = case.get("category")
        if category not in ALLOWED_REAL_CATEGORIES:
            raise ValueError(f"{case_id}: unsupported category {category!r}")
        categories.add(category)

        if case.get("permissioned") is not True:
            raise ValueError(f"{case_id}: real-import cases must explicitly set permissioned: true")
        if not str(case.get("permission_source") or "").strip():
            raise ValueError(f"{case_id}: missing permission_source provenance")

        source_url = case.get("source_url")
        if not isinstance(source_url, str) or not source_url.strip():
            raise ValueError(f"{case_id}: missing source_url")
        scheme = urlsplit(source_url).scheme.lower()
        if scheme not in {"https", "synthetic"}:
            raise ValueError(f"{case_id}: source_url must use https:// (or synthetic:// in tests)")

        max_audio = case.get("max_audio_seconds")
        if max_audio is not None and (
            isinstance(max_audio, bool) or type(max_audio) not in {int, float} or max_audio <= 0
        ):
            raise ValueError(f"{case_id}: max_audio_seconds must be a positive number")

        expected = case.get("expected")
        if not isinstance(expected, dict):
            raise ValueError(f"{case_id}: missing expected block")
        quantities = expected.get("quantities")
        if not isinstance(quantities, list) or not quantities:
            raise ValueError(f"{case_id}: expected.quantities must be a non-empty list")
        for entry in quantities:
            if not isinstance(entry, dict) or not str(entry.get("ingredient") or "").strip():
                raise ValueError(f"{case_id}: each expected.quantities entry needs an ingredient")
            if entry.get("quantity") is not None and not isinstance(entry.get("quantity"), str):
                raise ValueError(f"{case_id}: expected quantity must be a string or null")
            if entry.get("unit") is not None and not isinstance(entry.get("unit"), str):
                raise ValueError(f"{case_id}: expected unit must be a string or null")

    if require_all_categories and not REQUIRED_REAL_CATEGORIES.issubset(categories):
        missing = sorted(REQUIRED_REAL_CATEGORIES - categories)
        raise ValueError(f"Real-import manifest is missing required categories: {missing}")


def estimate_real_import_run(
    manifest: dict[str, Any],
    *,
    primary_model: str = "gpt-5.6-luna",
    fallback_model: str | None = "gpt-5.6-terra",
    ocr_model: str = "gpt-5.6-luna",
    ocr_fallback_model: str | None = "gpt-5.6-terra",
    transcription_model: str = "whisper-1",
    video_frame_extraction_enabled: bool = False,
    max_frame_count: int = DEFAULT_MAX_FRAME_COUNT,
    primary_retries: int = DEFAULT_PRIMARY_RETRIES,
    fallback_retries: int = DEFAULT_FALLBACK_RETRIES,
    transcription_retries: int = 0,
    default_max_audio_seconds: float = DEFAULT_MAX_AUDIO_SECONDS,
    pricing: dict[str, dict[str, float]] | None = None,
) -> RunEstimate:
    """Compute pre-run estimate covering model, transcription, vision, retries, and max frames."""

    model_worst = 0
    vision_worst = 0
    transcription_worst = 0
    typical_total = 0
    includes_transcription = False
    includes_vision = False
    max_images_seen = 0

    for case in manifest["cases"]:
        category = case["category"]
        case_id = str(case["id"])

        if category == "caption_slideshow":
            slide_count = int(case.get("max_slide_count") or max_frame_count)
            max_images_seen = max(max_images_seen, slide_count)
            includes_vision = True
            vision_worst += CallBudgetSpec(
                kind="vision",
                model=ocr_model,
                text_input_bytes=VISION_EXTRACTION_WORST_CASE_BYTES,
                max_output_tokens=VISION_EXTRACTION_MAX_OUTPUT_TOKENS,
                image_count=slide_count,
                retries=primary_retries,
                case_id=case_id,
            ).worst_case_microusd(pricing=pricing)
            if ocr_fallback_model:
                vision_worst += CallBudgetSpec(
                    kind="vision",
                    model=ocr_fallback_model,
                    text_input_bytes=VISION_EXTRACTION_WORST_CASE_BYTES,
                    max_output_tokens=VISION_EXTRACTION_MAX_OUTPUT_TOKENS,
                    image_count=slide_count,
                    retries=fallback_retries,
                    case_id=case_id,
                ).worst_case_microusd(pricing=pricing)
            typical_total += actual_model_call_microusd(
                ocr_model,
                input_tokens=VISION_EXTRACTION_TYPICAL_TEXT_TOKENS + slide_count * 1_600,
                cached_input_tokens=0,
                output_tokens=TYPICAL_OUTPUT_TOKENS,
                pricing=pricing,
            )
            continue

        if category != "website_text":
            includes_transcription = True
            audio_max = float(case.get("max_audio_seconds") or default_max_audio_seconds)
            audio_typical = min(audio_max, float(case.get("typical_audio_seconds") or DEFAULT_TYPICAL_AUDIO_SECONDS))
            transcription_worst += CallBudgetSpec(
                kind="transcription",
                model=transcription_model,
                audio_seconds=audio_max,
                retries=transcription_retries,
                case_id=case_id,
            ).worst_case_microusd(pricing=pricing)
            typical_total += actual_transcription_call_microusd(
                transcription_model,
                audio_seconds=audio_typical,
                pricing=pricing,
            )

        model_worst += CallBudgetSpec(
            kind="model",
            model=primary_model,
            text_input_bytes=TEXT_EXTRACTION_WORST_CASE_BYTES,
            max_output_tokens=TEXT_EXTRACTION_MAX_OUTPUT_TOKENS,
            retries=primary_retries,
            case_id=case_id,
        ).worst_case_microusd(pricing=pricing)
        if fallback_model:
            model_worst += CallBudgetSpec(
                kind="model",
                model=fallback_model,
                text_input_bytes=TEXT_EXTRACTION_WORST_CASE_BYTES,
                max_output_tokens=TEXT_EXTRACTION_MAX_OUTPUT_TOKENS,
                retries=fallback_retries,
                case_id=case_id,
            ).worst_case_microusd(pricing=pricing)
        typical_total += actual_model_call_microusd(
            primary_model,
            input_tokens=TEXT_EXTRACTION_TYPICAL_INPUT_TOKENS,
            cached_input_tokens=0,
            output_tokens=TYPICAL_OUTPUT_TOKENS,
            pricing=pricing,
        )

        if video_frame_extraction_enabled and category != "website_text":
            includes_vision = True
            frame_cap = int(case.get("max_frame_count") or max_frame_count)
            max_images_seen = max(max_images_seen, frame_cap)
            vision_worst += CallBudgetSpec(
                kind="vision",
                model=ocr_model,
                text_input_bytes=VISION_EXTRACTION_WORST_CASE_BYTES,
                max_output_tokens=VISION_EXTRACTION_MAX_OUTPUT_TOKENS,
                image_count=frame_cap,
                retries=primary_retries,
                case_id=case_id,
            ).worst_case_microusd(pricing=pricing)
            if ocr_fallback_model:
                vision_worst += CallBudgetSpec(
                    kind="vision",
                    model=ocr_fallback_model,
                    text_input_bytes=VISION_EXTRACTION_WORST_CASE_BYTES,
                    max_output_tokens=VISION_EXTRACTION_MAX_OUTPUT_TOKENS,
                    image_count=frame_cap,
                    retries=fallback_retries,
                    case_id=case_id,
                ).worst_case_microusd(pricing=pricing)
            typical_total += actual_model_call_microusd(
                ocr_model,
                input_tokens=VISION_EXTRACTION_TYPICAL_TEXT_TOKENS + frame_cap * 1_600,
                cached_input_tokens=0,
                output_tokens=TYPICAL_OUTPUT_TOKENS,
                pricing=pricing,
            )

    models_used = list(
        dict.fromkeys(
            item
            for item in (
                primary_model,
                fallback_model,
                ocr_model if includes_vision else None,
                ocr_fallback_model if includes_vision else None,
                transcription_model if includes_transcription else None,
            )
            if item
        )
    )
    return RunEstimate(
        entry_point=ENTRY_POINT,
        cases_count=len(manifest["cases"]),
        models=tuple(models_used),
        estimated_typical_microusd=typical_total,
        estimated_worst_case_microusd=model_worst + vision_worst + transcription_worst,
        max_frame_count=max_images_seen,
        includes_transcription=includes_transcription,
        includes_vision=includes_vision,
        includes_retries=primary_retries > 0 or fallback_retries > 0 or transcription_retries > 0,
        breakdown_microusd={
            "model_microusd": model_worst,
            "vision_microusd": vision_worst,
            "transcription_microusd": transcription_worst,
        },
    )


def probe_audio_duration_seconds(audio_file_path: str) -> float:
    """Measure local audio duration with ffprobe before a Whisper call is admitted."""

    try:
        completed = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
                audio_file_path,
            ],
            capture_output=True,
            text=True,
            timeout=15,
            check=False,
        )
    except (OSError, subprocess.SubprocessError) as exc:
        raise BudgetPricingError("Could not probe audio duration before transcription") from exc
    if completed.returncode != 0:
        raise BudgetPricingError("ffprobe failed to determine audio duration")
    try:
        duration = float(completed.stdout.strip())
    except ValueError as exc:
        raise BudgetPricingError("ffprobe returned a non-numeric audio duration") from exc
    if duration <= 0:
        raise BudgetPricingError("Audio duration must be positive")
    return duration


class BudgetedExtractorGuard:
    """Enforce PhaseBudgetLedger across every model, vision, and transcription call in RecipeExtractor."""

    def __init__(
        self,
        ledger: PhaseBudgetLedger,
        *,
        run_id: str,
        entry_point: str = ENTRY_POINT,
        pricing: dict[str, dict[str, float]] | None = None,
        audio_duration_probe: Callable[[str], float] = probe_audio_duration_seconds,
        allowed_models: frozenset[str] | None = None,
    ) -> None:
        self.ledger = ledger
        self.run_id = run_id
        self.entry_point = entry_point
        self.pricing = pricing
        self.audio_duration_probe = audio_duration_probe
        self.allowed_models = allowed_models
        self.current_case_id: str | None = None
        self.case_cost_microusd: int = 0
        self.case_input_tokens: int = 0
        self.case_output_tokens: int = 0
        self.case_reasoning_tokens: int = 0
        self.case_calls: int = 0
        self.halted_error: PhaseBudgetError | None = None

    def reset_case_metrics(self, case_id: str) -> None:
        self.current_case_id = case_id
        self.case_cost_microusd = 0
        self.case_input_tokens = 0
        self.case_output_tokens = 0
        self.case_reasoning_tokens = 0
        self.case_calls = 0

    def _check_not_halted(self) -> None:
        if self.halted_error is not None:
            raise _BudgetStopSignal(self.halted_error)

    def _halt(self, error: PhaseBudgetError) -> _BudgetStopSignal:
        self.halted_error = error
        return _BudgetStopSignal(error)

    async def execute_chat_post(
        self,
        send_post: Callable[..., Any],
        url: str,
        *,
        payload: dict[str, Any] | None,
        kwargs: dict[str, Any],
    ) -> httpx.Response:
        from app.ai_governance import extract_token_usage

        self._check_not_halted()
        if not isinstance(payload, dict):
            raise self._halt(BudgetPricingError("Provider chat request payload must be a dict"))
        model = payload.get("model")
        messages = payload.get("messages")
        max_output = payload.get("max_completion_tokens") or payload.get("max_tokens")
        try:
            if not isinstance(model, str) or not isinstance(messages, list):
                raise BudgetPricingError("Provider chat request missing model or messages")
            if self.allowed_models is not None and model not in self.allowed_models:
                raise BudgetPricingError(f"Model {model!r} is outside the pre-run estimated model set")
            text_bytes, image_count = estimate_messages_budget_inputs(messages)
            spec = CallBudgetSpec(
                kind="vision" if image_count > 0 else "model",
                model=model,
                text_input_bytes=text_bytes,
                max_output_tokens=max_output,
                image_count=image_count,
                retries=0,
                case_id=self.current_case_id,
            )
            reservation = self.ledger.reserve_call(
                spec,
                run_id=self.run_id,
                entry_point=self.entry_point,
                pricing=self.pricing,
            )
        except PhaseBudgetError as exc:
            raise self._halt(exc) from exc

        self.case_calls += 1
        try:
            response = await send_post(url, json=payload, **kwargs)
        except BaseException as exc:
            self.ledger.mark_unresolved(reservation, error_code=type(exc).__name__)
            raise

        if response.status_code != 200:
            self.ledger.mark_unresolved(reservation, error_code=f"provider_http_{response.status_code}")
            return response

        try:
            body = response.json()
            usage = extract_token_usage(body)
            reported_model = body.get("model") if isinstance(body, dict) and body.get("model") else model
            actual = actual_model_call_microusd(
                reported_model,
                input_tokens=usage["input_tokens"],
                cached_input_tokens=usage["cached_input_tokens"],
                output_tokens=usage["output_tokens"],
                pricing=self.pricing,
            )
            self.ledger.settle_call(reservation, actual_microusd=actual)
        except PhaseBudgetError as exc:
            try:
                self.ledger.mark_unresolved(reservation, error_code=type(exc).__name__)
            except PhaseBudgetError:
                pass
            raise self._halt(exc) from exc
        except Exception as exc:
            self.ledger.mark_unresolved(reservation, error_code=type(exc).__name__)
            raise self._halt(
                BudgetPricingError(f"Could not parse provider usage for settlement: {type(exc).__name__}")
            ) from exc

        self.case_cost_microusd += actual
        self.case_input_tokens += usage["input_tokens"] or 0
        self.case_output_tokens += usage["output_tokens"] or 0
        self.case_reasoning_tokens += usage["reasoning_tokens"] or 0
        return response

    async def execute_transcription(
        self,
        original_transcribe: Callable[[str], Any],
        audio_file_path: str,
        *,
        model: str,
    ) -> Any:
        self._check_not_halted()
        try:
            duration = self.audio_duration_probe(audio_file_path)
            spec = CallBudgetSpec(
                kind="transcription",
                model=model,
                audio_seconds=duration,
                retries=0,
                case_id=self.current_case_id,
            )
            reservation = self.ledger.reserve_call(
                spec,
                run_id=self.run_id,
                entry_point=self.entry_point,
                pricing=self.pricing,
            )
        except PhaseBudgetError as exc:
            raise self._halt(exc) from exc

        self.case_calls += 1
        try:
            result = await original_transcribe(audio_file_path)
        except BaseException as exc:
            self.ledger.mark_unresolved(reservation, error_code=type(exc).__name__)
            raise

        if not getattr(result, "success", False):
            self.ledger.mark_unresolved(reservation, error_code="transcription_failed")
            return result

        try:
            actual = actual_transcription_call_microusd(
                model,
                audio_seconds=duration,
                pricing=self.pricing,
            )
            self.ledger.settle_call(reservation, actual_microusd=actual)
        except PhaseBudgetError as exc:
            try:
                self.ledger.mark_unresolved(reservation, error_code=type(exc).__name__)
            except PhaseBudgetError:
                pass
            raise self._halt(exc) from exc

        self.case_cost_microusd += actual
        return result

    @contextmanager
    def patch_services(self) -> Iterator[None]:
        """Intercept llm_client HTTP calls, Whisper transcription, and DB provenance writes."""

        from app import ai_governance
        from app.config import get_settings
        from app.services import llm_client, openai_client

        guard = self
        real_async_client = llm_client.httpx.AsyncClient
        real_transcribe = openai_client.openai_service.transcribe_audio
        real_record_invocation = ai_governance.record_ai_invocation
        transcription_model = get_settings().transcription_model

        class _GuardedAsyncClient(real_async_client):
            async def post(self, url, *args, **kwargs):
                if "/chat/completions" in str(url):
                    payload = kwargs.pop("json", None)
                    return await guard.execute_chat_post(
                        super().post,
                        str(url),
                        payload=payload,
                        kwargs=kwargs,
                    )
                return await super().post(url, *args, **kwargs)

        async def _guarded_transcribe(audio_file_path: str):
            return await guard.execute_transcription(
                real_transcribe,
                audio_file_path,
                model=transcription_model,
            )

        async def _noop_record_invocation(**_kwargs):
            return None

        llm_client.httpx.AsyncClient = _GuardedAsyncClient
        openai_client.openai_service.transcribe_audio = _guarded_transcribe
        ai_governance.record_ai_invocation = _noop_record_invocation
        try:
            yield
        finally:
            llm_client.httpx.AsyncClient = real_async_client
            openai_client.openai_service.transcribe_audio = real_transcribe
            ai_governance.record_ai_invocation = real_record_invocation


async def evaluate_real_import_case(
    extractor: Any,
    case: dict[str, Any],
    *,
    guard: BudgetedExtractorGuard,
) -> dict[str, Any]:
    """Run one local permissioned import through RecipeExtractor without retaining outputs or URLs."""

    guard.reset_case_metrics(str(case["id"]))
    started = time.perf_counter()
    try:
        extraction = await extractor.extract(
            url=case["source_url"],
            location=case.get("location", "Guam"),
            notes=case.get("notes", ""),
            fast_mode=bool(case.get("fast_mode", False)),
        )
    except _BudgetStopSignal as signal:
        raise signal.error from None

    latency_ms = round((time.perf_counter() - started) * 1000)
    recipe = extraction.recipe if extraction and extraction.success else None
    scores = score_recipe(case, recipe)
    return {
        "case_id": case["id"],
        "category": case["category"],
        "extraction_method": getattr(extraction, "extraction_method", None),
        "extraction_success": bool(getattr(extraction, "success", False)),
        "low_confidence": bool(getattr(extraction, "low_confidence", False)),
        "error_code": None if getattr(extraction, "success", False) else getattr(extraction, "error_code", "extraction_failed"),
        "latency_ms": latency_ms,
        "provider_calls": guard.case_calls,
        "input_tokens": guard.case_input_tokens,
        "cached_input_tokens": 0,
        "output_tokens": guard.case_output_tokens,
        "reasoning_tokens": guard.case_reasoning_tokens,
        "estimated_cost_microusd": guard.case_cost_microusd,
        **scores,
    }


def summarize_by_category(results: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """Compute privacy-safe quantity and missing-amount summaries per import category."""

    by_category: dict[str, dict[str, Any]] = {}
    for category in sorted({row["category"] for row in results}):
        subset = [row for row in results if row["category"] == category]
        agg = summarize(category, subset)
        by_category[category] = {
            "cases": agg["cases"],
            "task_success_rate": agg["task_success_rate"],
            "total_ingredients": agg["total_ingredients"],
            "total_missing_source_quantities": agg["total_missing_source_quantities"],
            "missing_amount_rate": agg["missing_amount_rate"],
            "evidence_missing_quantity_rate": agg["evidence_missing_quantity_rate"],
            "quantity_match_rate": agg["quantity_match_rate"],
            "expected_missing_amount_rate": agg["expected_missing_amount_rate"],
            "estimated_total_cost_microusd": agg["estimated_total_cost_microusd"],
        }
    return by_category


async def run(args: argparse.Namespace) -> Path | None:
    """Validate local real-import manifest, estimate cost, and optionally execute under the $10 cap."""

    if not args.manifest.exists():
        raise FileNotFoundError(
            f"Local permissioned real-import manifest not found at {args.manifest}. "
            "Real inputs stay local and uncommitted."
        )
    manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
    validate_real_import_manifest(
        manifest,
        require_all_categories=not args.allow_partial_categories,
    )

    ledger = PhaseBudgetLedger(
        path=args.budget_file,
        hard_cap_microusd=args.hard_cap_microusd,
    )
    estimate = estimate_real_import_run(
        manifest,
        primary_model=args.primary_model,
        fallback_model=None if args.no_fallback else args.fallback_model,
        ocr_model=args.ocr_model,
        ocr_fallback_model=None if args.no_fallback else args.ocr_fallback_model,
        transcription_model=args.transcription_model,
        video_frame_extraction_enabled=args.video_frames,
        max_frame_count=args.max_frame_count,
    )
    snap_before = ledger.snapshot()
    print_estimate(estimate, snap_before.remaining_microusd)

    if args.dry_run:
        if args.record_estimate:
            ledger.record_pre_run_estimate(estimate, dry_run=True)
        print(
            f"Validated {len(manifest['cases'])} local permissioned real-import cases "
            f"(video_frames={args.video_frames}, max_frame_count={args.max_frame_count})"
        )
        return None

    estimate_record = ledger.record_pre_run_estimate(estimate, dry_run=False)
    ledger.require_estimate_fits_headroom(estimate_record)

    api_key = _resolve_local_openai_key(args.env_file)
    if not api_key:
        raise ValueError(
            "No live local OPENAI_API_KEY configured (placeholder or unset). "
            "Pass --env-file pointing to a local eval env file or set OPENAI_API_KEY."
        )

    os.environ["OPENAI_API_KEY"] = api_key
    os.environ["ALLOW_PAID_AI_IN_DEVELOPMENT"] = "true"
    os.environ["VIDEO_FRAME_EXTRACTION_ENABLED"] = "true" if args.video_frames else "false"
    os.environ["VIDEO_FRAME_MAX_COUNT"] = str(args.max_frame_count)
    os.environ.setdefault(
        "DATABASE_URL",
        "postgresql://evaluation:evaluation@localhost/hafa_evaluation",
    )
    os.environ.setdefault("DATABASE_USE_SSL", "false")

    from app.config import get_settings

    get_settings.cache_clear()
    fresh_settings = get_settings()
    from openai import AsyncOpenAI

    from app.services import extractor as extractor_mod
    from app.services import llm_client, openai_client

    extractor_mod.settings = fresh_settings
    llm_client.settings = fresh_settings
    llm_client.llm_service.openai_api_key = api_key
    openai_client.settings = fresh_settings
    openai_client.openai_service.client = AsyncOpenAI(api_key=api_key, max_retries=0)

    allowed_models = (
        frozenset({args.primary_model, args.ocr_model, args.transcription_model})
        if args.no_fallback
        else None
    )
    guard = BudgetedExtractorGuard(
        ledger,
        run_id=estimate_record["run_id"],
        allowed_models=allowed_models,
    )
    extractor = extractor_mod.RecipeExtractor()
    results: list[dict[str, Any]] = []
    with guard.patch_services():
        for case in manifest["cases"]:
            results.append(await evaluate_real_import_case(extractor, case, guard=guard))

    overall = summarize(args.label or args.primary_model, results)
    snap_after = ledger.snapshot()
    report = {
        "report_version": "hafa-real-import-eval-v1",
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "dataset_version": manifest["dataset_version"],
        "local_only": True,
        "video_frame_extraction_enabled": args.video_frames,
        "max_frame_count": args.max_frame_count,
        "budget": {
            "run_id": estimate_record["run_id"],
            "hard_cap_microusd": snap_after.hard_cap_microusd,
            "pre_run_estimate_worst_case_microusd": estimate.estimated_worst_case_microusd,
            "pre_run_estimate_typical_microusd": estimate.estimated_typical_microusd,
            "phase_settled_microusd": snap_after.settled_microusd,
            "phase_reserved_microusd": snap_after.reserved_microusd,
            "phase_remaining_microusd": snap_after.remaining_microusd,
        },
        "summary": overall,
        "by_category": summarize_by_category(results),
        "contains_provider_outputs": False,
        "contains_source_urls": False,
    }
    DEFAULT_LOCAL_DIR.mkdir(parents=True, exist_ok=True)
    output = (
        args.output
        or DEFAULT_LOCAL_DIR
        / f"real-import-eval-{datetime.now(timezone.utc):%Y%m%dT%H%M%SZ}.json"
    )
    output.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print(f"Wrote privacy-bounded local real-import report: {output}")
    print(
        f"Phase budget after run: settled={format_usd(snap_after.settled_microusd)} "
        f"reserved={format_usd(snap_after.reserved_microusd)} "
        f"remaining={format_usd(snap_after.remaining_microusd)}"
    )
    return output


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--manifest", type=Path, default=DEFAULT_MANIFEST)
    parser.add_argument("--primary-model", default="gpt-5.6-luna")
    parser.add_argument("--fallback-model", default="gpt-5.6-terra")
    parser.add_argument("--ocr-model", default="gpt-5.6-luna")
    parser.add_argument("--ocr-fallback-model", default="gpt-5.6-terra")
    parser.add_argument("--transcription-model", default="whisper-1")
    parser.add_argument("--no-fallback", action="store_true")
    parser.add_argument("--video-frames", action="store_true")
    parser.add_argument(
        "--max-frame-count",
        type=int,
        default=int(os.environ.get("VIDEO_FRAME_MAX_COUNT", DEFAULT_MAX_FRAME_COUNT)),
    )
    parser.add_argument("--label", default="")
    parser.add_argument("--output", type=Path)
    parser.add_argument("--env-file", type=Path)
    parser.add_argument("--budget-file", type=Path)
    parser.add_argument("--hard-cap-microusd", type=int, default=PHASE_HARD_CAP_MICROUSD)
    parser.add_argument("--allow-partial-categories", action="store_true")
    parser.add_argument("--record-estimate", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    return parser.parse_args()


if __name__ == "__main__":
    asyncio.run(run(parse_args()))

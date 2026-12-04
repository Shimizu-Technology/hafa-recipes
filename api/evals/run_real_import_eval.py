"""Run quantity scoring on a local, uncommitted set of permissioned real imports.

Real import URLs, downloaded media, and provider outputs stay strictly local and are
never written to git, stdout/stderr logs, subprocess output, or reports. Every paid
model, transcription, and vision call shares the single canonical phase-wide $10
cumulative budget ledger in evals/phase_budget.py.
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import io
import json
import logging
import os
import re
import subprocess
import time
from contextlib import contextmanager, redirect_stderr, redirect_stdout
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Iterator, Literal
from urllib.parse import urlsplit

import httpx

from evals.phase_budget import (
    ALLOWED_VISION_DETAILS,
    DEFAULT_EVAL_IMAGE_SIZE,
    MAX_IMAGES_PER_CALL,
    PHASE_HARD_CAP_MICROUSD,
    BudgetOverrunError,
    BudgetPricingError,
    BudgetRecordError,
    CallBudgetSpec,
    ChargeReservation,
    PhaseBudgetError,
    PhaseBudgetLedger,
    RunEstimate,
    actual_model_call_microusd,
    actual_transcription_call_microusd,
    estimate_chat_request_budget_inputs,
    format_usd,
    serialized_json_bytes,
)
from evals.run_recipe_model_eval import (
    _ensure_eval_settings_env,
    _extract_cache_write_tokens,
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
MAX_SLIDESHOW_IMAGES = MAX_IMAGES_PER_CALL  # Matches app.services.photo_posts.MAX_PHOTO_IMAGES (35)

_SAFE_TOKEN_RE = re.compile(r"^[A-Za-z0-9_.+-]{1,64}$")
_MANIFEST_FINGERPRINT_RE = re.compile(r"^sha256:[0-9a-f]{64}$")
_PROVIDER_API_HOSTS = frozenset({"api.openai.com", "api.anthropic.com"})


class _BudgetStopSignal(BaseException):
    """Non-Exception halt signal so production retry/fallback loops cannot swallow a budget stop."""

    def __init__(self, error: PhaseBudgetError) -> None:
        super().__init__(str(error))
        self.error = error


@dataclass(frozen=True)
class RealImportRuntimeConfig:
    """Single pinned runtime configuration shared by both pre-run estimation and dispatch."""

    primary_model: str = "gpt-5.6-luna"
    fallback_model: str | None = "gpt-5.6-terra"
    ocr_model: str = "gpt-5.6-luna"
    ocr_fallback_model: str | None = "gpt-5.6-terra"
    transcription_model: str = "whisper-1"
    allow_fallback: bool = True
    disable_canaries: bool = True
    video_frame_extraction_enabled: bool = False
    max_frame_count: int = DEFAULT_MAX_FRAME_COUNT
    max_slide_count: int = MAX_SLIDESHOW_IMAGES
    vision_detail: Literal["low", "high"] = "high"
    max_image_dimension: int = DEFAULT_EVAL_IMAGE_SIZE[0]
    primary_retries: int = DEFAULT_PRIMARY_RETRIES
    fallback_retries: int = DEFAULT_FALLBACK_RETRIES
    transcription_retries: int = 0
    default_max_audio_seconds: float = DEFAULT_MAX_AUDIO_SECONDS
    billing_tier: str = "standard"

    def __post_init__(self) -> None:
        if self.vision_detail not in ALLOWED_VISION_DETAILS:
            raise ValueError(
                f"vision_detail must be one of {sorted(ALLOWED_VISION_DETAILS)}, got {self.vision_detail!r}"
            )
        if not 1 <= self.max_frame_count <= 12:
            raise ValueError("max_frame_count must be between 1 and 12")
        if not 1 <= self.max_slide_count <= MAX_SLIDESHOW_IMAGES:
            raise ValueError(f"max_slide_count must be between 1 and {MAX_SLIDESHOW_IMAGES}")
        if not 1 <= self.max_image_dimension <= 4_096:
            raise ValueError("max_image_dimension must be between 1 and 4096")

    @property
    def effective_fallback_model(self) -> str | None:
        return self.fallback_model if self.allow_fallback else None

    @property
    def effective_ocr_fallback_model(self) -> str | None:
        return self.ocr_fallback_model if self.allow_fallback else None

    @property
    def allowed_models(self) -> frozenset[str]:
        """Exact allowlist enforced on every chat and transcription dispatch."""

        models = {self.primary_model, self.ocr_model, self.transcription_model}
        if self.effective_fallback_model:
            models.add(self.effective_fallback_model)
        if self.effective_ocr_fallback_model:
            models.add(self.effective_ocr_fallback_model)
        return frozenset(models)

    def to_report_dict(self) -> dict[str, Any]:
        return {
            "primary_model": self.primary_model,
            "fallback_model": self.effective_fallback_model,
            "ocr_model": self.ocr_model,
            "ocr_fallback_model": self.effective_ocr_fallback_model,
            "transcription_model": self.transcription_model,
            "allow_fallback": self.allow_fallback,
            "disable_canaries": self.disable_canaries,
            "video_frame_extraction_enabled": self.video_frame_extraction_enabled,
            "max_frame_count": self.max_frame_count,
            "max_slide_count": self.max_slide_count,
            "vision_detail": self.vision_detail,
            "max_image_dimension": self.max_image_dimension,
            "primary_retries": self.primary_retries,
            "fallback_retries": self.fallback_retries,
            "transcription_retries": self.transcription_retries,
            "billing_tier": self.billing_tier,
        }


def _sanitize_token(value: object, default: str) -> str:
    if isinstance(value, str):
        cleaned = value.strip()
        if _SAFE_TOKEN_RE.fullmatch(cleaned):
            return cleaned
    return default


def _recipe_schema_bytes() -> int:
    _ensure_eval_settings_env()
    from app.services.prompts import RECIPE_RESPONSE_FORMAT

    return serialized_json_bytes(RECIPE_RESPONSE_FORMAT, name="RECIPE_RESPONSE_FORMAT")


def compute_manifest_fingerprint(manifest: dict[str, Any]) -> str:
    """Compute a stable SHA-256 fingerprint over local manifest identity, sources, and expectations."""

    canonical_cases = []
    for case in sorted(manifest["cases"], key=lambda item: str(item["id"])):
        canonical_cases.append(
            {
                "id": str(case["id"]),
                "category": case["category"],
                "permissioned": bool(case.get("permissioned")),
                "source_url": case["source_url"],
                "location": case.get("location", "Guam"),
                "notes": case.get("notes", ""),
                "fast_mode": bool(case.get("fast_mode", False)),
                "max_audio_seconds": case.get("max_audio_seconds"),
                "max_slide_count": case.get("max_slide_count"),
                "max_frame_count": case.get("max_frame_count"),
                "expected": case["expected"],
            }
        )
    payload = {
        "dataset_version": str(manifest["dataset_version"]),
        "local_only": bool(manifest.get("local_only")),
        "cases": canonical_cases,
    }
    encoded = json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode(
        "utf-8"
    )
    return f"sha256:{hashlib.sha256(encoded).hexdigest()}"


def _validate_fingerprint_value(value: object, label: str) -> str:
    if not isinstance(value, str) or not _MANIFEST_FINGERPRINT_RE.fullmatch(value):
        raise ValueError(f"{label} is missing a valid sha256 manifest_fingerprint")
    return value


def compare_real_import_reports(
    baseline_report: dict[str, Any],
    candidate_report: dict[str, Any],
    *,
    expected_manifest_fingerprint: str | None = None,
) -> dict[str, Any]:
    """Compare two real-import reports only when their local manifest fingerprints match."""

    baseline_fp = _validate_fingerprint_value(
        baseline_report.get("manifest_fingerprint"), "Baseline report"
    )
    candidate_fp = _validate_fingerprint_value(
        candidate_report.get("manifest_fingerprint"), "Candidate report"
    )
    if expected_manifest_fingerprint is not None:
        expected_fp = _validate_fingerprint_value(
            expected_manifest_fingerprint, "Current manifest"
        )
        if baseline_fp != expected_fp:
            raise ValueError(
                "Manifest fingerprint mismatch between baseline report and current manifest; "
                "refusing comparison"
            )
        if candidate_fp != expected_fp:
            raise ValueError(
                "Manifest fingerprint mismatch between candidate report and current manifest; "
                "refusing comparison"
            )
    if baseline_fp != candidate_fp:
        raise ValueError(
            "Manifest fingerprint mismatch between baseline and candidate reports; refusing comparison"
        )
    if baseline_report.get("dataset_version") != candidate_report.get("dataset_version"):
        raise ValueError(
            "dataset_version mismatch between baseline and candidate reports; refusing comparison"
        )

    def _delta(base: object, cand: object) -> float | None:
        if isinstance(base, (int, float)) and isinstance(cand, (int, float)):
            return round(float(cand) - float(base), 4)
        return None

    base_summary = baseline_report.get("summary") or {}
    cand_summary = candidate_report.get("summary") or {}
    base_cats = baseline_report.get("by_category") or {}
    cand_cats = candidate_report.get("by_category") or {}
    by_category_deltas: dict[str, dict[str, float | None]] = {}
    for category in sorted(set(base_cats) | set(cand_cats)):
        b_cat = base_cats.get(category) or {}
        c_cat = cand_cats.get(category) or {}
        by_category_deltas[category] = {
            "missing_amount_rate_delta": _delta(
                b_cat.get("missing_amount_rate"), c_cat.get("missing_amount_rate")
            ),
            "estimated_amount_rate_delta": _delta(
                b_cat.get("estimated_amount_rate"), c_cat.get("estimated_amount_rate")
            ),
            "quantity_match_rate_delta": _delta(
                b_cat.get("quantity_match_rate"), c_cat.get("quantity_match_rate")
            ),
            "task_success_rate_delta": _delta(
                b_cat.get("task_success_rate"), c_cat.get("task_success_rate")
            ),
        }

    return {
        "manifest_fingerprint": candidate_fp,
        "dataset_version": candidate_report["dataset_version"],
        "baseline_generated_at": baseline_report.get("generated_at"),
        "candidate_generated_at": candidate_report.get("generated_at"),
        "missing_amount_rate_delta": _delta(
            base_summary.get("missing_amount_rate"), cand_summary.get("missing_amount_rate")
        ),
        "estimated_amount_rate_delta": _delta(
            base_summary.get("estimated_amount_rate"), cand_summary.get("estimated_amount_rate")
        ),
        "source_missing_amount_rate_delta": _delta(
            base_summary.get("source_missing_amount_rate"),
            cand_summary.get("source_missing_amount_rate"),
        ),
        "quantity_match_rate_delta": _delta(
            base_summary.get("quantity_match_rate"), cand_summary.get("quantity_match_rate")
        ),
        "task_success_rate_delta": _delta(
            base_summary.get("task_success_rate"), cand_summary.get("task_success_rate")
        ),
        "by_category_deltas": by_category_deltas,
    }


@contextmanager
def sanitized_eval_logging_boundary() -> Iterator[None]:
    """Eval-only isolation boundary preventing URLs, locations, or provider text from leaking.

    Suppresses Python stdout/stderr writes, Python logging handlers, and inherited
    subprocess stdout/stderr streams while preserving explicit PIPE captures needed by
    internal media tools (ffprobe/ffmpeg/yt-dlp).
    """

    real_popen = subprocess.Popen
    real_async_exec = asyncio.create_subprocess_exec
    real_async_shell = asyncio.create_subprocess_shell
    prev_logging_disable = logging.root.manager.disable

    class _SanitizedPopen(real_popen):  # type: ignore[misc,valid-type]
        def __init__(self, *args, **kwargs):
            if kwargs.get("stdout") is None:
                kwargs["stdout"] = subprocess.DEVNULL
            if kwargs.get("stderr") is None:
                kwargs["stderr"] = subprocess.DEVNULL
            super().__init__(*args, **kwargs)

    async def _sanitized_async_exec(*args, **kwargs):
        if kwargs.get("stdout") is None:
            kwargs["stdout"] = asyncio.subprocess.DEVNULL
        if kwargs.get("stderr") is None:
            kwargs["stderr"] = asyncio.subprocess.DEVNULL
        return await real_async_exec(*args, **kwargs)

    async def _sanitized_async_shell(*args, **kwargs):
        if kwargs.get("stdout") is None:
            kwargs["stdout"] = asyncio.subprocess.DEVNULL
        if kwargs.get("stderr") is None:
            kwargs["stderr"] = asyncio.subprocess.DEVNULL
        return await real_async_shell(*args, **kwargs)

    sink_out = io.StringIO()
    sink_err = io.StringIO()
    logging.disable(logging.CRITICAL)
    subprocess.Popen = _SanitizedPopen  # type: ignore[misc]
    asyncio.create_subprocess_exec = _sanitized_async_exec
    asyncio.create_subprocess_shell = _sanitized_async_shell
    try:
        with redirect_stdout(sink_out), redirect_stderr(sink_err):
            yield
    finally:
        subprocess.Popen = real_popen  # type: ignore[misc]
        asyncio.create_subprocess_exec = real_async_exec
        asyncio.create_subprocess_shell = real_async_shell
        logging.disable(prev_logging_disable)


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

        max_slides = case.get("max_slide_count")
        if max_slides is not None and (
            type(max_slides) is not int or not 1 <= max_slides <= MAX_SLIDESHOW_IMAGES
        ):
            raise ValueError(
                f"{case_id}: max_slide_count must be an integer in [1, {MAX_SLIDESHOW_IMAGES}]"
            )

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
    config: RealImportRuntimeConfig | None = None,
    primary_model: str = "gpt-5.6-luna",
    fallback_model: str | None = "gpt-5.6-terra",
    ocr_model: str = "gpt-5.6-luna",
    ocr_fallback_model: str | None = "gpt-5.6-terra",
    transcription_model: str = "whisper-1",
    video_frame_extraction_enabled: bool = False,
    max_frame_count: int = DEFAULT_MAX_FRAME_COUNT,
    max_slide_count: int = MAX_SLIDESHOW_IMAGES,
    vision_detail: Literal["low", "high"] = "high",
    primary_retries: int = DEFAULT_PRIMARY_RETRIES,
    fallback_retries: int = DEFAULT_FALLBACK_RETRIES,
    transcription_retries: int = 0,
    default_max_audio_seconds: float = DEFAULT_MAX_AUDIO_SECONDS,
    pricing: dict[str, dict[str, Any]] | None = None,
) -> RunEstimate:
    """Compute pre-run estimate from one pinned runtime config, covering all extraction branches."""

    cfg = config or RealImportRuntimeConfig(
        primary_model=primary_model,
        fallback_model=fallback_model,
        ocr_model=ocr_model,
        ocr_fallback_model=ocr_fallback_model,
        transcription_model=transcription_model,
        allow_fallback=bool(fallback_model or ocr_fallback_model),
        video_frame_extraction_enabled=video_frame_extraction_enabled,
        max_frame_count=max_frame_count,
        max_slide_count=max_slide_count,
        vision_detail=vision_detail,
        primary_retries=primary_retries,
        fallback_retries=fallback_retries,
        transcription_retries=transcription_retries,
        default_max_audio_seconds=default_max_audio_seconds,
    )
    schema_bytes = _recipe_schema_bytes()
    image_size = (cfg.max_image_dimension, cfg.max_image_dimension)
    typical_per_image = 400 if cfg.vision_detail == "low" else 1_600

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
            # Production photo_posts downloads up to 35 slides and can also fall back to
            # caption text extraction via llm_service.extract_recipe when images fail.
            slide_count = int(case.get("max_slide_count") or cfg.max_slide_count)
            max_images_seen = max(max_images_seen, slide_count)
            includes_vision = True
            vision_worst += CallBudgetSpec(
                kind="vision",
                model=cfg.ocr_model,
                text_input_bytes=VISION_EXTRACTION_WORST_CASE_BYTES,
                schema_input_bytes=schema_bytes,
                max_output_tokens=VISION_EXTRACTION_MAX_OUTPUT_TOKENS,
                image_count=slide_count,
                default_image_size=image_size,
                vision_detail=cfg.vision_detail,
                billing_tier=cfg.billing_tier,
                retries=cfg.primary_retries,
                case_id=case_id,
            ).worst_case_microusd(pricing=pricing)
            if cfg.effective_ocr_fallback_model:
                vision_worst += CallBudgetSpec(
                    kind="vision",
                    model=cfg.effective_ocr_fallback_model,
                    text_input_bytes=VISION_EXTRACTION_WORST_CASE_BYTES,
                    schema_input_bytes=schema_bytes,
                    max_output_tokens=VISION_EXTRACTION_MAX_OUTPUT_TOKENS,
                    image_count=slide_count,
                    default_image_size=image_size,
                    vision_detail=cfg.vision_detail,
                    billing_tier=cfg.billing_tier,
                    retries=cfg.fallback_retries,
                    case_id=case_id,
                ).worst_case_microusd(pricing=pricing)

            # Caption fallback branch (extractor._extract_from_tiktok_photo lines 915-918).
            model_worst += CallBudgetSpec(
                kind="model",
                model=cfg.primary_model,
                text_input_bytes=TEXT_EXTRACTION_WORST_CASE_BYTES,
                schema_input_bytes=schema_bytes,
                max_output_tokens=TEXT_EXTRACTION_MAX_OUTPUT_TOKENS,
                billing_tier=cfg.billing_tier,
                retries=cfg.primary_retries,
                case_id=case_id,
            ).worst_case_microusd(pricing=pricing)
            if cfg.effective_fallback_model:
                model_worst += CallBudgetSpec(
                    kind="model",
                    model=cfg.effective_fallback_model,
                    text_input_bytes=TEXT_EXTRACTION_WORST_CASE_BYTES,
                    schema_input_bytes=schema_bytes,
                    max_output_tokens=TEXT_EXTRACTION_MAX_OUTPUT_TOKENS,
                    billing_tier=cfg.billing_tier,
                    retries=cfg.fallback_retries,
                    case_id=case_id,
                ).worst_case_microusd(pricing=pricing)

            typical_total += actual_model_call_microusd(
                cfg.ocr_model,
                input_tokens=(
                    VISION_EXTRACTION_TYPICAL_TEXT_TOKENS
                    + schema_bytes // 4
                    + slide_count * typical_per_image
                ),
                cached_input_tokens=0,
                output_tokens=TYPICAL_OUTPUT_TOKENS,
                billing_tier=cfg.billing_tier,
                pricing=pricing,
            )
            continue

        if category != "website_text":
            includes_transcription = True
            audio_max = float(case.get("max_audio_seconds") or cfg.default_max_audio_seconds)
            audio_typical = min(
                audio_max,
                float(case.get("typical_audio_seconds") or DEFAULT_TYPICAL_AUDIO_SECONDS),
            )
            transcription_worst += CallBudgetSpec(
                kind="transcription",
                model=cfg.transcription_model,
                audio_seconds=audio_max,
                billing_tier=cfg.billing_tier,
                retries=cfg.transcription_retries,
                case_id=case_id,
            ).worst_case_microusd(pricing=pricing)
            typical_total += actual_transcription_call_microusd(
                cfg.transcription_model,
                audio_seconds=audio_typical,
                billing_tier=cfg.billing_tier,
                pricing=pricing,
            )

        model_worst += CallBudgetSpec(
            kind="model",
            model=cfg.primary_model,
            text_input_bytes=TEXT_EXTRACTION_WORST_CASE_BYTES,
            schema_input_bytes=schema_bytes,
            max_output_tokens=TEXT_EXTRACTION_MAX_OUTPUT_TOKENS,
            billing_tier=cfg.billing_tier,
            retries=cfg.primary_retries,
            case_id=case_id,
        ).worst_case_microusd(pricing=pricing)
        if cfg.effective_fallback_model:
            model_worst += CallBudgetSpec(
                kind="model",
                model=cfg.effective_fallback_model,
                text_input_bytes=TEXT_EXTRACTION_WORST_CASE_BYTES,
                schema_input_bytes=schema_bytes,
                max_output_tokens=TEXT_EXTRACTION_MAX_OUTPUT_TOKENS,
                billing_tier=cfg.billing_tier,
                retries=cfg.fallback_retries,
                case_id=case_id,
            ).worst_case_microusd(pricing=pricing)
        typical_total += actual_model_call_microusd(
            cfg.primary_model,
            input_tokens=TEXT_EXTRACTION_TYPICAL_INPUT_TOKENS + schema_bytes // 4,
            cached_input_tokens=0,
            output_tokens=TYPICAL_OUTPUT_TOKENS,
            billing_tier=cfg.billing_tier,
            pricing=pricing,
        )

        if cfg.video_frame_extraction_enabled and category != "website_text":
            includes_vision = True
            frame_cap = int(case.get("max_frame_count") or cfg.max_frame_count)
            max_images_seen = max(max_images_seen, frame_cap)
            vision_worst += CallBudgetSpec(
                kind="vision",
                model=cfg.ocr_model,
                text_input_bytes=VISION_EXTRACTION_WORST_CASE_BYTES,
                schema_input_bytes=schema_bytes,
                max_output_tokens=VISION_EXTRACTION_MAX_OUTPUT_TOKENS,
                image_count=frame_cap,
                default_image_size=image_size,
                vision_detail=cfg.vision_detail,
                billing_tier=cfg.billing_tier,
                retries=cfg.primary_retries,
                case_id=case_id,
            ).worst_case_microusd(pricing=pricing)
            if cfg.effective_ocr_fallback_model:
                vision_worst += CallBudgetSpec(
                    kind="vision",
                    model=cfg.effective_ocr_fallback_model,
                    text_input_bytes=VISION_EXTRACTION_WORST_CASE_BYTES,
                    schema_input_bytes=schema_bytes,
                    max_output_tokens=VISION_EXTRACTION_MAX_OUTPUT_TOKENS,
                    image_count=frame_cap,
                    default_image_size=image_size,
                    vision_detail=cfg.vision_detail,
                    billing_tier=cfg.billing_tier,
                    retries=cfg.fallback_retries,
                    case_id=case_id,
                ).worst_case_microusd(pricing=pricing)
            typical_total += actual_model_call_microusd(
                cfg.ocr_model,
                input_tokens=(
                    VISION_EXTRACTION_TYPICAL_TEXT_TOKENS
                    + schema_bytes // 4
                    + frame_cap * typical_per_image
                ),
                cached_input_tokens=0,
                output_tokens=TYPICAL_OUTPUT_TOKENS,
                billing_tier=cfg.billing_tier,
                pricing=pricing,
            )

    models_used = list(
        dict.fromkeys(
            item
            for item in (
                cfg.primary_model,
                cfg.effective_fallback_model,
                cfg.ocr_model if includes_vision else None,
                cfg.effective_ocr_fallback_model if includes_vision else None,
                cfg.transcription_model if includes_transcription else None,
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
        includes_retries=(
            cfg.primary_retries > 0 or cfg.fallback_retries > 0 or cfg.transcription_retries > 0
        ),
        breakdown_microusd={
            "model_microusd": model_worst,
            "vision_microusd": vision_worst,
            "transcription_microusd": transcription_worst,
        },
    )


def probe_audio_duration_seconds(audio_file_path: str) -> float:
    """Measure local audio duration with ffprobe before a transcription call is admitted."""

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


def _pin_vision_detail_in_payload(
    payload: dict[str, Any],
    *,
    vision_detail: Literal["low", "high"],
) -> dict[str, Any]:
    """Return a shallow-cloned payload with every image_url explicitly pinned to eval vision_detail."""

    messages = payload.get("messages")
    if not isinstance(messages, list):
        return payload

    cloned_messages: list[Any] = []
    for message in messages:
        if not isinstance(message, dict) or not isinstance(message.get("content"), list):
            cloned_messages.append(message)
            continue
        cloned_parts: list[Any] = []
        for part in message["content"]:
            if not isinstance(part, dict) or part.get("type") != "image_url":
                cloned_parts.append(part)
                continue
            image_obj = part.get("image_url")
            if not isinstance(image_obj, dict):
                cloned_parts.append(part)
                continue
            raw_detail = image_obj.get("detail")
            if raw_detail not in {None, "auto", *ALLOWED_VISION_DETAILS}:
                raise BudgetPricingError(
                    f"Unsupported vision detail {raw_detail!r}; evals forbid 'original' or unknown tiers"
                )
            pinned_detail = vision_detail if raw_detail in {None, "auto"} else raw_detail
            cloned_image = {**image_obj, "detail": pinned_detail}
            cloned_parts.append({**part, "image_url": cloned_image})
        cloned_messages.append({**message, "content": cloned_parts})
    return {**payload, "messages": cloned_messages}


class BudgetedExtractorGuard:
    """Enforce PhaseBudgetLedger across every model, vision, and transcription SDK call."""

    def __init__(
        self,
        ledger: PhaseBudgetLedger,
        *,
        run_id: str,
        entry_point: str = ENTRY_POINT,
        pricing: dict[str, dict[str, Any]] | None = None,
        audio_duration_probe: Callable[[str], float] = probe_audio_duration_seconds,
        allowed_models: frozenset[str] | None = None,
        runtime_config: RealImportRuntimeConfig | None = None,
        vision_detail: Literal["low", "high"] | None = None,
    ) -> None:
        self.ledger = ledger
        self.run_id = run_id
        self.entry_point = entry_point
        self.pricing = pricing
        self.audio_duration_probe = audio_duration_probe
        self.runtime_config = runtime_config
        self.allowed_models = (
            allowed_models
            if allowed_models is not None
            else (runtime_config.allowed_models if runtime_config is not None else None)
        )
        self.vision_detail: Literal["low", "high"] = (
            vision_detail
            or (runtime_config.vision_detail if runtime_config is not None else "high")
        )
        if self.vision_detail not in ALLOWED_VISION_DETAILS:
            raise ValueError(f"vision_detail must be one of {sorted(ALLOWED_VISION_DETAILS)}")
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

    def _mark_unresolved_or_halt(
        self,
        reservation: ChargeReservation,
        *,
        error_code: str,
        halt_phase_reason: str | None = None,
    ) -> None:
        """Persist unresolved reservation; any bookkeeping failure halts via terminal signal."""

        try:
            self.ledger.mark_unresolved(
                reservation,
                error_code=error_code,
                halt_reason=halt_phase_reason,
            )
        except PhaseBudgetError as exc:
            raise self._halt(exc) from exc
        except Exception as exc:
            raise self._halt(
                BudgetRecordError(
                    f"Bookkeeping failed while marking charge unresolved: {type(exc).__name__}"
                )
            ) from exc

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
                raise BudgetPricingError(
                    f"Model {model!r} is outside the pinned eval model allowlist"
                )
            pinned_payload = _pin_vision_detail_in_payload(
                payload,
                vision_detail=self.vision_detail,
            )
            request_inputs = estimate_chat_request_budget_inputs(
                pinned_payload["messages"],
                response_format=pinned_payload.get("response_format"),
                tools=pinned_payload.get("tools"),
                functions=pinned_payload.get("functions"),
                service_tier=pinned_payload.get("service_tier"),
                n=pinned_payload.get("n"),
            )
            spec = CallBudgetSpec(
                kind="vision" if request_inputs.image_count > 0 else "model",
                model=model,
                text_input_bytes=request_inputs.text_input_bytes,
                schema_input_bytes=request_inputs.schema_input_bytes,
                max_output_tokens=max_output,
                image_count=request_inputs.image_count,
                image_specs=request_inputs.image_specs,
                vision_detail=self.vision_detail,
                billing_tier=request_inputs.billing_tier,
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
        except Exception as exc:
            raise self._halt(
                BudgetRecordError(f"Pre-call budget reservation failed: {type(exc).__name__}")
            ) from exc

        self.case_calls += 1
        try:
            response = await send_post(url, json=pinned_payload, **kwargs)
        except _BudgetStopSignal:
            raise
        except BaseException as exc:
            self._mark_unresolved_or_halt(reservation, error_code=type(exc).__name__)
            raise

        if response.status_code != 200:
            self._mark_unresolved_or_halt(
                reservation,
                error_code=f"provider_http_{response.status_code}",
            )
            return response

        try:
            body = response.json()
            usage = extract_token_usage(body)
            reported_model = (
                body.get("model") if isinstance(body, dict) and body.get("model") else model
            )
            reported_tier = body.get("service_tier") if isinstance(body, dict) else None
            actual = actual_model_call_microusd(
                reported_model,
                input_tokens=usage["input_tokens"],
                cached_input_tokens=usage["cached_input_tokens"],
                output_tokens=usage["output_tokens"],
                cache_write_input_tokens=_extract_cache_write_tokens(body),
                billing_tier=reported_tier,
                pricing=self.pricing,
            )
            self.ledger.settle_call(reservation, actual_microusd=actual)
        except PhaseBudgetError as exc:
            if not isinstance(exc, BudgetOverrunError):
                try:
                    self.ledger.mark_unresolved(
                        reservation,
                        error_code=type(exc).__name__,
                        halt_reason=str(exc),
                    )
                except PhaseBudgetError:
                    pass
            raise self._halt(exc) from exc
        except Exception as exc:
            pricing_error = BudgetPricingError(
                f"Could not parse provider usage for settlement: {type(exc).__name__}"
            )
            self._mark_unresolved_or_halt(
                reservation,
                error_code=type(exc).__name__,
                halt_phase_reason=str(pricing_error),
            )
            raise self._halt(pricing_error) from exc

        self.case_cost_microusd += actual
        self.case_input_tokens += usage["input_tokens"] or 0
        self.case_output_tokens += usage["output_tokens"] or 0
        self.case_reasoning_tokens += usage["reasoning_tokens"] or 0
        return response

    async def execute_transcription(
        self,
        original_transcribe: Callable[..., Any],
        audio_file_path: str,
        *,
        model: str,
        call_kwargs: dict[str, Any] | None = None,
    ) -> Any:
        self._check_not_halted()
        try:
            if not isinstance(model, str) or not model.strip():
                raise BudgetPricingError("Transcription dispatch missing model")
            if self.allowed_models is not None and model not in self.allowed_models:
                raise BudgetPricingError(
                    f"Transcription model {model!r} is outside the pinned eval model allowlist"
                )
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
        except Exception as exc:
            raise self._halt(
                BudgetRecordError(
                    f"Pre-call transcription reservation failed: {type(exc).__name__}"
                )
            ) from exc

        self.case_calls += 1
        try:
            if call_kwargs is not None:
                result = await original_transcribe(**call_kwargs)
            else:
                result = await original_transcribe(audio_file_path)
        except _BudgetStopSignal:
            raise
        except BaseException as exc:
            self._mark_unresolved_or_halt(reservation, error_code=type(exc).__name__)
            raise

        # When called via wrapper around TranscriptionResult, failed results stay unresolved.
        if hasattr(result, "success") and not getattr(result, "success", False):
            self._mark_unresolved_or_halt(reservation, error_code="transcription_failed")
            return result

        try:
            actual = actual_transcription_call_microusd(
                model,
                audio_seconds=duration,
                pricing=self.pricing,
            )
            self.ledger.settle_call(reservation, actual_microusd=actual)
        except PhaseBudgetError as exc:
            if not isinstance(exc, BudgetOverrunError):
                try:
                    self.ledger.mark_unresolved(
                        reservation,
                        error_code=type(exc).__name__,
                        halt_reason=str(exc),
                    )
                except PhaseBudgetError:
                    pass
            raise self._halt(exc) from exc
        except Exception as exc:
            pricing_error = BudgetPricingError(
                f"Could not settle transcription call: {type(exc).__name__}"
            )
            self._mark_unresolved_or_halt(
                reservation,
                error_code=type(exc).__name__,
                halt_phase_reason=str(pricing_error),
            )
            raise self._halt(pricing_error) from exc

        self.case_cost_microusd += actual
        return result

    @contextmanager
    def patch_services(self) -> Iterator[None]:
        """Intercept actual chat HTTP dispatch, SDK transcription dispatch, and pin runtime routing."""

        from app import ai_governance
        from app.services import llm_client, openai_client

        guard = self
        real_async_client = llm_client.httpx.AsyncClient
        real_sdk_transcribe_create = openai_client.openai_service.client.audio.transcriptions.create
        real_record_invocation = ai_governance.record_ai_invocation
        real_select_ai_model = ai_governance.select_ai_model

        real_primary_cfg = llm_client.LLMService.PRIMARY_CONFIG
        real_fallback_cfg = llm_client.LLMService.FALLBACK_CONFIG
        real_primary_vision_cfg = llm_client.LLMService.PRIMARY_VISION_CONFIG
        real_fallback_vision_cfg = llm_client.LLMService.FALLBACK_VISION_CONFIG

        real_llm_methods: dict[str, Any] = {}
        cfg = self.runtime_config

        class _GuardedAsyncClient(real_async_client):
            async def post(self, url, *args, **kwargs):
                url_str = str(url)
                parsed = urlsplit(url_str)
                if "/chat/completions" in parsed.path:
                    payload = kwargs.pop("json", None)
                    return await guard.execute_chat_post(
                        super().post,
                        url_str,
                        payload=payload,
                        kwargs=kwargs,
                    )
                if (parsed.hostname or "").lower() in _PROVIDER_API_HOSTS:
                    raise guard._halt(
                        BudgetPricingError(
                            f"Refusing unbudgeted AI provider endpoint: {parsed.path or '/'}"
                        )
                    )
                return await super().post(url, *args, **kwargs)

        async def _guarded_sdk_transcriptions_create(*args, **kwargs):
            if args:
                raise guard._halt(
                    BudgetPricingError("Unexpected positional arguments in transcription SDK call")
                )
            audio_file = kwargs.get("file")
            dispatched_model = kwargs.get("model")
            audio_path = getattr(audio_file, "name", None)
            if not isinstance(audio_path, (str, Path)) or not str(audio_path).strip():
                raise guard._halt(
                    BudgetPricingError(
                        "Transcription SDK call must supply a local file with a readable path"
                    )
                )
            return await guard.execute_transcription(
                real_sdk_transcribe_create,
                str(audio_path),
                model=dispatched_model,
                call_kwargs=kwargs,
            )

        async def _noop_record_invocation(**_kwargs):
            return None

        def _pinned_select_ai_model(capability: str, primary_model: str):
            return ai_governance.ModelSelection(primary_model, "primary", 0)

        llm_client.httpx.AsyncClient = _GuardedAsyncClient
        openai_client.openai_service.client.audio.transcriptions.create = (
            _guarded_sdk_transcriptions_create
        )
        ai_governance.record_ai_invocation = _noop_record_invocation

        if cfg is not None:
            if cfg.disable_canaries:
                ai_governance.select_ai_model = _pinned_select_ai_model
            llm_client.LLMService.PRIMARY_CONFIG = {
                **real_primary_cfg,
                "name": cfg.primary_model,
                "model": cfg.primary_model,
                "max_retries": cfg.primary_retries,
                "allow_canary": not cfg.disable_canaries,
            }
            llm_client.LLMService.FALLBACK_CONFIG = {
                **real_fallback_cfg,
                "name": cfg.effective_fallback_model or cfg.primary_model,
                "model": cfg.effective_fallback_model or cfg.primary_model,
                "max_retries": cfg.fallback_retries,
                "allow_canary": False,
            }
            llm_client.LLMService.PRIMARY_VISION_CONFIG = {
                **real_primary_vision_cfg,
                "name": cfg.ocr_model,
                "model": cfg.ocr_model,
                "max_retries": cfg.primary_retries,
                "allow_canary": not cfg.disable_canaries,
            }
            llm_client.LLMService.FALLBACK_VISION_CONFIG = {
                **real_fallback_vision_cfg,
                "name": cfg.effective_ocr_fallback_model or cfg.ocr_model,
                "model": cfg.effective_ocr_fallback_model or cfg.ocr_model,
                "max_retries": cfg.fallback_retries,
                "allow_canary": False,
            }
            if not cfg.allow_fallback:
                for method_name in (
                    "extract_recipe",
                    "extract_from_text",
                    "extract_from_image",
                    "extract_from_images",
                    "extract_from_tiktok_slideshow",
                    "extract_from_video_frames",
                ):
                    orig = getattr(llm_client.llm_service, method_name)
                    real_llm_methods[method_name] = orig

                    async def _no_fallback_wrapper(*m_args, _orig=orig, **m_kwargs):
                        m_kwargs["use_fallback"] = False
                        return await _orig(*m_args, **m_kwargs)

                    setattr(llm_client.llm_service, method_name, _no_fallback_wrapper)

        try:
            yield
        finally:
            llm_client.httpx.AsyncClient = real_async_client
            openai_client.openai_service.client.audio.transcriptions.create = (
                real_sdk_transcribe_create
            )
            ai_governance.record_ai_invocation = real_record_invocation
            ai_governance.select_ai_model = real_select_ai_model
            llm_client.LLMService.PRIMARY_CONFIG = real_primary_cfg
            llm_client.LLMService.FALLBACK_CONFIG = real_fallback_cfg
            llm_client.LLMService.PRIMARY_VISION_CONFIG = real_primary_vision_cfg
            llm_client.LLMService.FALLBACK_VISION_CONFIG = real_fallback_vision_cfg
            for method_name, orig in real_llm_methods.items():
                setattr(llm_client.llm_service, method_name, orig)


async def evaluate_real_import_case(
    extractor: Any,
    case: dict[str, Any],
    *,
    guard: BudgetedExtractorGuard,
) -> dict[str, Any]:
    """Run one local permissioned import inside a sanitized boundary without retaining outputs or URLs."""

    guard.reset_case_metrics(str(case["id"]))
    started = time.perf_counter()
    extraction = None
    unexpected_error_code: str | None = None
    with sanitized_eval_logging_boundary():
        try:
            extraction = await extractor.extract(
                url=case["source_url"],
                location=case.get("location", "Guam"),
                notes=case.get("notes", ""),
                fast_mode=bool(case.get("fast_mode", False)),
            )
        except _BudgetStopSignal as signal:
            raise signal.error from None
        except PhaseBudgetError:
            raise
        except Exception as exc:
            unexpected_error_code = _sanitize_token(type(exc).__name__, "extraction_error")

    latency_ms = round((time.perf_counter() - started) * 1000)
    success = bool(extraction and getattr(extraction, "success", False))
    recipe = extraction.recipe if success else None
    scores = score_recipe(case, recipe)
    raw_error_code = (
        None
        if success
        else (
            unexpected_error_code
            or _sanitize_token(getattr(extraction, "error_code", None), "extraction_failed")
        )
    )
    raw_method = getattr(extraction, "extraction_method", None) if extraction is not None else None
    return {
        "case_id": case["id"],
        "category": case["category"],
        "extraction_method": _sanitize_token(raw_method, "unknown") if raw_method else None,
        "extraction_success": success,
        "low_confidence": bool(getattr(extraction, "low_confidence", False)) if extraction else False,
        "error_code": raw_error_code,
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
            "total_evidence_missing_quantities": agg["total_evidence_missing_quantities"],
            "total_estimated_quantities": agg["total_estimated_quantities"],
            "total_missing_source_quantities": agg["total_missing_source_quantities"],
            "missing_amount_rate": agg["missing_amount_rate"],
            "evidence_missing_quantity_rate": agg["evidence_missing_quantity_rate"],
            "estimated_amount_rate": agg["estimated_amount_rate"],
            "source_missing_amount_rate": agg["source_missing_amount_rate"],
            "quantity_match_rate": agg["quantity_match_rate"],
            "expected_missing_amount_rate": agg["expected_missing_amount_rate"],
            "estimated_total_cost_microusd": agg["estimated_total_cost_microusd"],
        }
    return by_category


def _runtime_config_from_args(args: argparse.Namespace) -> RealImportRuntimeConfig:
    allow_fallback = not bool(getattr(args, "no_fallback", False))
    return RealImportRuntimeConfig(
        primary_model=args.primary_model,
        fallback_model=args.fallback_model if allow_fallback else None,
        ocr_model=args.ocr_model,
        ocr_fallback_model=args.ocr_fallback_model if allow_fallback else None,
        transcription_model=args.transcription_model,
        allow_fallback=allow_fallback,
        disable_canaries=True,
        video_frame_extraction_enabled=bool(args.video_frames),
        max_frame_count=int(args.max_frame_count),
        max_slide_count=int(getattr(args, "max_slide_count", MAX_SLIDESHOW_IMAGES)),
        vision_detail=getattr(args, "vision_detail", "high"),
    )


async def run(args: argparse.Namespace) -> Path | None:
    """Validate local real-import manifest, provision ledger once, estimate, and optionally execute."""

    ledger = PhaseBudgetLedger(hard_cap_microusd=args.hard_cap_microusd)
    if getattr(args, "init_ledger", False):
        snap = ledger.init_ledger()
        print(
            f"Initialized canonical phase budget ledger at {snap.ledger_path} "
            f"(hard_cap={format_usd(snap.hard_cap_microusd)})"
        )
        return None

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
    manifest_fingerprint = compute_manifest_fingerprint(manifest)

    baseline_report: dict[str, Any] | None = None
    compare_baseline_path = getattr(args, "compare_baseline", None)
    if compare_baseline_path is not None:
        baseline_report = json.loads(Path(compare_baseline_path).read_text(encoding="utf-8"))
        baseline_fp = _validate_fingerprint_value(
            baseline_report.get("manifest_fingerprint"), "Baseline report"
        )
        if baseline_fp != manifest_fingerprint:
            raise ValueError(
                "Manifest fingerprint mismatch between baseline report and current manifest; "
                "refusing run before any provider call"
            )
        if baseline_report.get("dataset_version") != manifest["dataset_version"]:
            raise ValueError(
                "dataset_version mismatch between baseline report and current manifest; "
                "refusing run before any provider call"
            )

    save_baseline_path = getattr(args, "save_baseline", None)
    if save_baseline_path is not None and Path(save_baseline_path).exists():
        raise FileExistsError(
            f"Baseline report already exists at {save_baseline_path}; refusing to overwrite"
        )

    runtime_config = _runtime_config_from_args(args)
    estimate = estimate_real_import_run(manifest, config=runtime_config)
    snap_before = ledger.snapshot()
    print_estimate(estimate, snap_before.remaining_microusd)

    if args.dry_run:
        if args.record_estimate:
            ledger.record_pre_run_estimate(estimate, dry_run=True)
        print(
            f"Validated {len(manifest['cases'])} local permissioned real-import cases "
            f"(manifest_fingerprint={manifest_fingerprint}, "
            f"video_frames={runtime_config.video_frame_extraction_enabled}, "
            f"max_frame_count={runtime_config.max_frame_count}, "
            f"max_slide_count={runtime_config.max_slide_count}, "
            f"vision_detail={runtime_config.vision_detail})"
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
    os.environ["RECIPE_EXTRACTION_MODEL"] = runtime_config.primary_model
    os.environ["RECIPE_EXTRACTION_FALLBACK_MODEL"] = (
        runtime_config.effective_fallback_model or runtime_config.primary_model
    )
    os.environ["OCR_MODEL"] = runtime_config.ocr_model
    os.environ["OCR_FALLBACK_MODEL"] = (
        runtime_config.effective_ocr_fallback_model or runtime_config.ocr_model
    )
    os.environ["TRANSCRIPTION_MODEL"] = runtime_config.transcription_model
    os.environ["AI_CANARY_MODELS"] = "{}"
    os.environ["AI_CANARY_PERCENTAGES"] = "{}"
    os.environ["VIDEO_FRAME_EXTRACTION_ENABLED"] = (
        "true" if runtime_config.video_frame_extraction_enabled else "false"
    )
    os.environ["VIDEO_FRAME_MAX_COUNT"] = str(runtime_config.max_frame_count)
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

    guard = BudgetedExtractorGuard(
        ledger,
        run_id=estimate_record["run_id"],
        runtime_config=runtime_config,
    )
    extractor = extractor_mod.RecipeExtractor()
    results: list[dict[str, Any]] = []
    with guard.patch_services():
        for case in manifest["cases"]:
            results.append(await evaluate_real_import_case(extractor, case, guard=guard))

    overall = summarize(args.label or runtime_config.primary_model, results)
    snap_after = ledger.snapshot()
    report: dict[str, Any] = {
        "report_version": "hafa-real-import-eval-v2",
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "dataset_version": manifest["dataset_version"],
        "manifest_fingerprint": manifest_fingerprint,
        "local_only": True,
        "runtime_config": runtime_config.to_report_dict(),
        "video_frame_extraction_enabled": runtime_config.video_frame_extraction_enabled,
        "max_frame_count": runtime_config.max_frame_count,
        "max_slide_count": runtime_config.max_slide_count,
        "budget": {
            "run_id": estimate_record["run_id"],
            "hard_cap_microusd": snap_after.hard_cap_microusd,
            "pre_run_estimate_worst_case_microusd": estimate.estimated_worst_case_microusd,
            "pre_run_estimate_typical_microusd": estimate.estimated_typical_microusd,
            "phase_settled_microusd": snap_after.settled_microusd,
            "phase_reserved_microusd": snap_after.reserved_microusd,
            "phase_remaining_microusd": snap_after.remaining_microusd,
            "halted": snap_after.halted,
        },
        "summary": overall,
        "by_category": summarize_by_category(results),
        "contains_provider_outputs": False,
        "contains_source_urls": False,
    }
    if baseline_report is not None:
        report["baseline_comparison"] = compare_real_import_reports(
            baseline_report,
            report,
            expected_manifest_fingerprint=manifest_fingerprint,
        )

    DEFAULT_LOCAL_DIR.mkdir(parents=True, exist_ok=True)
    output = (
        args.output
        or DEFAULT_LOCAL_DIR
        / f"real-import-eval-{datetime.now(timezone.utc):%Y%m%dT%H%M%SZ}.json"
    )
    rendered = json.dumps(report, indent=2, sort_keys=True) + "\n"
    output.write_text(rendered, encoding="utf-8")
    if save_baseline_path is not None:
        Path(save_baseline_path).parent.mkdir(parents=True, exist_ok=True)
        Path(save_baseline_path).write_text(rendered, encoding="utf-8")
        print(f"Saved local baseline report: {save_baseline_path}")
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
    parser.add_argument("--max-slide-count", type=int, default=MAX_SLIDESHOW_IMAGES)
    parser.add_argument("--vision-detail", choices=sorted(ALLOWED_VISION_DETAILS), default="high")
    parser.add_argument("--label", default="")
    parser.add_argument("--output", type=Path)
    parser.add_argument("--save-baseline", type=Path)
    parser.add_argument("--compare-baseline", type=Path)
    parser.add_argument("--env-file", type=Path)
    parser.add_argument("--hard-cap-microusd", type=int, default=PHASE_HARD_CAP_MICROUSD)
    parser.add_argument(
        "--init-ledger",
        action="store_true",
        help="Provision the single canonical phase budget ledger once (refuses if it already exists).",
    )
    parser.add_argument("--allow-partial-categories", action="store_true")
    parser.add_argument("--record-estimate", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    return parser.parse_args()


if __name__ == "__main__":
    asyncio.run(run(parse_args()))

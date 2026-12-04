"""Model rollout, privacy-bounded provenance, and AI usage accounting."""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import math
import re
import time
from contextlib import contextmanager, nullcontext
from contextvars import ContextVar
from dataclasses import dataclass, replace
from decimal import Decimal
from typing import TYPE_CHECKING, Any, Iterator
from uuid import UUID, uuid4

from sqlalchemy import select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.public_identity import public_contributor_id

if TYPE_CHECKING:
    from app.domains.workouts import spend

logger = logging.getLogger("hafa.ai")

PROMPT_VERSIONS = {
    "recipe_extraction": "recipe-extraction-v4",
    "pasted_text": "recipe-pasted-text-v3",
    "ocr": "recipe-ocr-v4",
    "tiktok_slideshow": "recipe-tiktok-slideshow-v3",
    "video_frames": "recipe-video-frames-v3",
    "image_classification": "recipe-image-classification-v1",
    "cover_selection": "recipe-cover-v1",
    "recipe_chat": "recipe-chat-library-v4",
    "cooking_chat": "cooking-chat-library-v4",
    "enrichment_tags": "recipe-tags-v1",
    "enrichment_nutrition": "recipe-nutrition-v1",
    "enrichment": "recipe-enrichment-v1",
    "transcription": "audio-transcription-v1",
    "tts": "cook-mode-tts-v1",
}
RECIPE_SCHEMA_VERSION = "recipe-components-v3-estimates"


@dataclass(frozen=True)
class AIRequestContext:
    request_id: str
    user_id: str | None = None
    job_id: str | None = None
    route: str | None = None


@dataclass(frozen=True)
class ModelSelection:
    model: str
    variant: str
    rollout_percentage: int


_context: ContextVar[AIRequestContext | None] = ContextVar(
    "ai_request_context",
    default=None,
)


def current_ai_context() -> AIRequestContext:
    """Return the active request context or create an anonymous one."""

    return _context.get() or AIRequestContext(request_id=uuid4().hex)


_UNSET_JOB_ID = object()


@contextmanager
def ai_request_context(
    *,
    request_id: str | None = None,
    user_id: str | None = None,
    job_id: str | None | object = _UNSET_JOB_ID,
    route: str | None = None,
) -> Iterator[AIRequestContext]:
    """Add safe request/job identity to all nested AI calls."""

    existing = current_ai_context()
    merged = replace(
        existing,
        request_id=request_id or existing.request_id,
        user_id=user_id if user_id is not None else existing.user_id,
        job_id=existing.job_id if job_id is _UNSET_JOB_ID else job_id,
        route=route if route is not None else existing.route,
    )
    token = _context.set(merged)
    try:
        yield merged
    finally:
        _context.reset(token)


def select_ai_model(capability: str, primary_model: str) -> ModelSelection:
    """Deterministically route a configured percentage to a capability canary."""

    settings = get_settings()
    canary_model = settings.ai_canary_models.get(capability, "").strip()
    percentage = settings.ai_canary_percentages.get(capability, 0)
    if not canary_model or percentage <= 0:
        return ModelSelection(primary_model, "primary", 0)

    context = current_ai_context()
    stable_seed = context.job_id or context.request_id
    digest = hashlib.sha256(f"{capability}:{stable_seed}".encode()).digest()
    bucket = int.from_bytes(digest[:4], "big") % 100
    if bucket < percentage:
        return ModelSelection(canary_model, "canary", percentage)
    return ModelSelection(primary_model, "primary", percentage)


def _value(value: Any, key: str) -> Any:
    """Read one usage field from either a mapping or SDK object."""

    if value is None:
        return None
    if isinstance(value, dict):
        return value.get(key)
    return getattr(value, key, None)


def extract_token_usage(response: Any) -> dict[str, int | None]:
    """Normalize Chat Completions or Responses usage without response content."""

    usage = _value(response, "usage")
    prompt_details = _value(usage, "prompt_tokens_details") or _value(usage, "input_tokens_details")
    completion_details = _value(usage, "completion_tokens_details") or _value(
        usage, "output_tokens_details"
    )
    input_tokens = _value(usage, "prompt_tokens")
    output_tokens = _value(usage, "completion_tokens")
    return {
        "input_tokens": input_tokens if input_tokens is not None else _value(usage, "input_tokens"),
        "cached_input_tokens": _value(prompt_details, "cached_tokens"),
        "output_tokens": output_tokens
        if output_tokens is not None
        else _value(usage, "output_tokens"),
        "reasoning_tokens": _value(completion_details, "reasoning_tokens"),
    }


def estimate_cost_microusd(
    model: str,
    *,
    input_tokens: int | None,
    cached_input_tokens: int | None,
    output_tokens: int | None,
) -> int | None:
    """Estimate cost from explicit configuration; unknown models stay unknown."""

    settings = get_settings()
    prices = settings.ai_model_pricing.get(model)
    if (
        not prices
        or not {"input_per_million", "output_per_million"} <= prices.keys()
        or input_tokens is None
        or output_tokens is None
    ):
        return None
    cached = min(cached_input_tokens or 0, input_tokens)
    uncached = input_tokens - cached
    input_cost = uncached * prices["input_per_million"]
    cached_cost = cached * prices.get(
        "cached_input_per_million",
        prices["input_per_million"],
    )
    output_cost = output_tokens * prices["output_per_million"]
    return round(input_cost + cached_cost + output_cost)


def _safe_job_id(value: str | None) -> UUID | None:
    """Parse a job identifier without letting invalid context break tracking."""

    try:
        return UUID(value) if value else None
    except ValueError:
        return None


def _workouts_audio_cost(model: str, duration_seconds: float) -> int | None:
    rate = get_settings().ai_model_pricing.get(model, {}).get("audio_per_minute")
    if rate is None or not math.isfinite(rate) or rate <= 0:
        return None
    return round(Decimal(str(duration_seconds)) * Decimal(str(rate)) * 1_000_000 / 60)


def _workouts_models(selected_model: str, response: Any) -> tuple[str, str | None]:
    reported = _value(response, "model")
    reported = reported.strip() if isinstance(reported, str) else ""
    if not reported:
        return selected_model, selected_model
    if len(reported) > 96:
        return selected_model, None
    if reported.startswith(selected_model):
        suffix = reported[len(selected_model):]
        if not suffix or re.fullmatch(r"-[0-9]{4}-[0-9]{2}-[0-9]{2}", suffix):
            return reported, selected_model
    return reported, reported


async def record_ai_invocation(
    *,
    capability: str,
    model: str,
    prompt_version: str,
    schema_version: str | None,
    rollout_variant: str,
    fallback_reason: str | None,
    status: str,
    error_code: str | None,
    latency_ms: int,
    response: Any = None,
    extra_cost_microusd: int = 0,
    invocation_id: UUID | None = None,
    workouts_usage: bool = False,
    audio_duration_seconds: float | None = None,
    spend_dispatch: spend.Dispatch | None = None,
) -> None:
    """Persist and log only allowlisted operational metadata."""

    from app.db import AsyncSessionLocal
    from app.models.ai import AIInvocation
    from app.models.identity import AppUser

    context = current_ai_context()
    usage = extract_token_usage(response)
    priced_model = model
    if workouts_usage and audio_duration_seconds is None:
        model, priced_model = _workouts_models(model, response)
        usage = {
            key: value if type(value) is int and 0 <= value <= 2_147_483_647 else None
            for key, value in usage.items()
        }
    cost = None
    if audio_duration_seconds is not None:
        cost = _workouts_audio_cost(model, audio_duration_seconds)
    elif priced_model:
        cost = estimate_cost_microusd(
            priced_model,
            input_tokens=usage["input_tokens"],
            cached_input_tokens=usage["cached_input_tokens"],
            output_tokens=usage["output_tokens"],
        )
    if cost is not None:
        cost += extra_cost_microusd  # Priced per call rather than per token, such as a web search.
    provider_request_id = _value(response, "id")
    values = dict(
        request_id=context.request_id,
        user_id=context.user_id,
        job_id=_safe_job_id(context.job_id),
        capability=capability,
        provider="openai",
        model=model,
        prompt_version=prompt_version,
        schema_version=schema_version,
        rollout_variant=rollout_variant,
        fallback_reason=fallback_reason,
        status=status,
        error_code=error_code,
        provider_request_id=str(provider_request_id)[:128] if provider_request_id else None,
        latency_ms=max(0, latency_ms),
        estimated_cost_microusd=cost,
        **usage,
    )
    safe_log = {
        "event": "ai_invocation",
        "request_id": context.request_id,
        "user": public_contributor_id(context.user_id),
        "job_id": context.job_id,
        "route": context.route,
        "capability": capability,
        "provider": "openai",
        "model": model,
        "prompt_version": prompt_version,
        "schema_version": schema_version,
        "rollout_variant": rollout_variant,
        "fallback_reason": fallback_reason,
        "status": status,
        "error_code": error_code,
        "latency_ms": max(0, latency_ms),
        **usage,
        "estimated_cost_microusd": cost,
    }
    if audio_duration_seconds is not None:
        safe_log["audio_duration_seconds"] = audio_duration_seconds
    saved = False
    if workouts_usage:
        from app.domains.workouts import (
            spend,  # Lazy, like app.db: importing this module needs no database.
        )
    timeout = asyncio.timeout(spend.WRITE_TIMEOUT) if workouts_usage else nullcontext()
    try:
        async with timeout, AsyncSessionLocal() as db:
            if workouts_usage and context.user_id and await db.scalar(
                select(AppUser.id).where(AppUser.id == context.user_id)
                .with_for_update(read=True, key_share=True)
            ) is None:
                values.update(user_id=None, job_id=None, request_id=str(uuid4()))
                safe_log.update(user=None, job_id=None, request_id=values["request_id"])
            if invocation_id is None:
                db.add(AIInvocation(**values))
            else:
                await db.execute(update(AIInvocation).where(
                    AIInvocation.id == invocation_id, AIInvocation.user_id == context.user_id,
                    AIInvocation.capability == capability, AIInvocation.status == "started",
                ).values(**values))
            await db.commit()
            saved = True
    except Exception as exc:
        logger.warning(
            json.dumps(
                {
                    "event": "ai_provenance_write_failed",
                    "request_id": values["request_id"],
                    "error_code": type(exc).__name__,
                },
                separators=(",", ":"),
                sort_keys=True,
            )
        )

    finally:
        if spend_dispatch:
            await spend_dispatch.settle(cost, provenance_saved=saved)
    logger.info(json.dumps(safe_log, separators=(",", ":"), sort_keys=True))


class AIInvocationTracker:
    """Record exactly one provider attempt after the caller validates its result."""

    def __init__(
        self,
        *,
        capability: str,
        primary_model: str,
        prompt_version: str,
        schema_version: str | None = None,
        fallback_reason: str | None = None,
        allow_canary: bool = True,
        rollout_variant: str | None = None,
        invocation_id: UUID | None = None,
        require_dispatch: bool = False,
        workouts_usage: bool = False,
    ):
        """Select the model and initialize a failure-safe attempt outcome."""

        selection = (
            select_ai_model(capability, primary_model)
            if allow_canary
            else ModelSelection(primary_model, rollout_variant or "fallback", 0)
        )
        self.capability = capability
        self.model = selection.model
        self.rollout_variant = rollout_variant or selection.variant
        self.prompt_version = prompt_version
        self.schema_version = schema_version
        self.fallback_reason = fallback_reason
        self.invocation_id = invocation_id
        self.status = "provider_error"
        self.error_code: str | None = "unclassified_provider_error"
        self.response: Any = None
        # Provider metadata observed before outcome validation can survive a failure.
        self.observed_response: Any = None
        self.extra_cost_microusd = 0
        self.require_dispatch = require_dispatch
        self.workouts_usage = workouts_usage
        self._spend_dispatch: spend.Dispatch | None = None
        self._dispatched = False
        self._audio_duration_seconds: float | None = None
        self._started = 0.0

    async def __aenter__(self) -> "AIInvocationTracker":
        """Start latency timing for this provider attempt."""

        self._started = time.perf_counter()
        return self

    async def mark_dispatched(self, _request, *, audio_duration_seconds: float | None = None) -> None:
        """HTTPX request hook, called after request preparation and before transport."""
        if self.workouts_usage and not self._dispatched:
            from app.domains.workouts import spend

            settings = get_settings()
            coverage_start = settings.workouts_spend_coverage_start
            dispatched_at = spend.now()
            if coverage_start is not None and dispatched_at >= coverage_start:
                self._spend_dispatch = spend.Dispatch(
                    self.capability, self.model, audio_duration_seconds, dispatched_at, coverage_start,
                    emit_marker=settings.workouts_spend_marker_enabled,
                )
                await self._spend_dispatch.mark()
        self._dispatched = True
        self._audio_duration_seconds = audio_duration_seconds

    def succeed(self, response: Any = None) -> None:
        """Mark the validated provider attempt successful."""

        self.response = response
        self.status = "success"
        self.error_code = None

    def fail(self, error_code: str, response: Any = None) -> None:
        """Mark the provider attempt as a bounded known failure."""

        self.response = response
        self.status = "failed"
        self.error_code = error_code[:64]

    def outcome(self, status: str, error_code: str | None, response: Any = None) -> None:
        """Record an explicit nonstandard terminal outcome."""

        self.response = response
        self.status = status[:32]
        self.error_code = error_code[:64] if error_code else None

    async def __aexit__(self, exc_type, exc, traceback) -> bool:
        """Persist privacy-safe provenance and never suppress caller errors."""

        if not self._dispatched and self._spend_dispatch:
            await self._spend_dispatch.retire()
        if self.require_dispatch and not self._dispatched:
            return False
        if exc is not None and self.error_code == "unclassified_provider_error":
            self.status = "provider_error"
            self.error_code = type(exc).__name__[:64]
        latency_ms = round((time.perf_counter() - self._started) * 1000)
        accounting = {}
        if self.workouts_usage:
            accounting = {
                "workouts_usage": True,
                "audio_duration_seconds": self._audio_duration_seconds,
                "spend_dispatch": self._spend_dispatch if self._dispatched else None,
            }
        await record_ai_invocation(
            capability=self.capability,
            model=self.model,
            prompt_version=self.prompt_version,
            schema_version=self.schema_version,
            rollout_variant=self.rollout_variant,
            fallback_reason=self.fallback_reason,
            status=self.status,
            error_code=self.error_code,
            latency_ms=latency_ms,
            response=self.response if self.response is not None else self.observed_response,
            extra_cost_microusd=self.extra_cost_microusd,
            invocation_id=self.invocation_id,
            **accounting,
        )
        return False


async def ai_usage_metrics(db: AsyncSession) -> dict[str, int]:
    """Return an admin-safe 24-hour usage summary."""

    row = (
        (
            await db.execute(
                text("""
            SELECT
                COUNT(*)::bigint AS attempts,
                COUNT(*) FILTER (WHERE status IN ('success', 'repaired'))::bigint AS successes,
                COUNT(*) FILTER (WHERE status = 'repaired')::bigint AS repaired,
                COUNT(*) FILTER (WHERE status NOT IN ('success', 'repaired'))::bigint AS failures,
                COUNT(*) FILTER (WHERE rollout_variant = 'fallback')::bigint AS fallbacks,
                COUNT(*) FILTER (WHERE estimated_cost_microusd IS NULL)::bigint AS unknown_costs,
                COALESCE(SUM(estimated_cost_microusd), 0)::bigint AS estimated_cost_microusd
            FROM ai_invocations
            WHERE created_at >= NOW() - INTERVAL '24 hours'
        """)
            )
        )
        .mappings()
        .one()
    )
    return {key: int(value or 0) for key, value in row.items()}


async def verify_ai_governance_schema(session_factory=None) -> None:
    """Fail startup if migration 021 did not install the provenance boundary."""

    if session_factory is None:
        from app.db import AsyncSessionLocal

        session_factory = AsyncSessionLocal
    async with session_factory() as db:
        ready = await db.scalar(
            text("""
            SELECT
                EXISTS (SELECT 1 FROM schema_migrations WHERE version = 21)
                AND to_regclass('public.ai_invocations') IS NOT NULL
                AND (
                    SELECT COUNT(*) = 21
                    FROM information_schema.columns
                    WHERE table_schema = 'public'
                      AND table_name = 'ai_invocations'
                      AND column_name = ANY (ARRAY[
                          'id', 'request_id', 'user_id', 'job_id', 'capability',
                          'provider', 'model', 'prompt_version', 'schema_version',
                          'rollout_variant', 'fallback_reason', 'status',
                          'error_code', 'provider_request_id', 'latency_ms',
                          'input_tokens', 'cached_input_tokens', 'output_tokens',
                          'reasoning_tokens', 'estimated_cost_microusd', 'created_at'
                      ])
                )
                AND EXISTS (
                    SELECT 1
                    FROM pg_constraint c
                    JOIN pg_attribute a
                      ON a.attrelid = c.conrelid
                     AND a.attnum = c.conkey[1]
                    WHERE c.conrelid = to_regclass('public.ai_invocations')
                      AND c.contype = 'p'
                      AND cardinality(c.conkey) = 1
                      AND a.attname = 'id'
                )
                AND EXISTS (
                    SELECT 1
                    FROM pg_constraint c
                    JOIN pg_attribute a
                      ON a.attrelid = c.conrelid
                     AND a.attnum = c.conkey[1]
                    WHERE c.conrelid = to_regclass('public.ai_invocations')
                      AND c.contype = 'f'
                      AND cardinality(c.conkey) = 1
                      AND a.attname = 'user_id'
                      AND c.confrelid = to_regclass('public.app_users')
                      AND c.confdeltype = 'c'
                      AND c.convalidated
                )
                AND EXISTS (
                    SELECT 1
                    FROM pg_constraint c
                    JOIN pg_attribute a
                      ON a.attrelid = c.conrelid
                     AND a.attnum = c.conkey[1]
                    WHERE c.conrelid = to_regclass('public.ai_invocations')
                      AND c.contype = 'f'
                      AND cardinality(c.conkey) = 1
                      AND a.attname = 'job_id'
                      AND c.confrelid = to_regclass('public.extraction_jobs')
                      AND c.confdeltype = 'n'
                      AND c.convalidated
                )
        """)
        )
        if not ready:
            raise RuntimeError("Database migration 021 is missing or incomplete")

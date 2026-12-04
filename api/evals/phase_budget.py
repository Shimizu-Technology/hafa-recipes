"""Cumulative $10 phase-wide hard cap and reservation ledger for Recipes Phase 2 evals.

Every phase-2 evaluation entry point shares one lock-protected, atomically persisted
ledger file (defaulting to ~/.local/state/hafa-recipes/recipes-p2-eval-budget.json).
Before any paid provider call, its worst-case cost (including retries, transcription
duration, vision images, and maximum configured frame count) is durably reserved.
Unresolved or failed calls keep their reservation against the remaining balance, and
any call that cannot be priced or recorded stops the run immediately.
"""

from __future__ import annotations

import fcntl
import json
import math
import os
import re
import tempfile
from contextlib import asynccontextmanager, contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timezone
from decimal import ROUND_CEILING, Decimal, InvalidOperation
from pathlib import Path
from typing import Any, AsyncIterator, Iterator, Literal, Mapping
from uuid import uuid4

PHASE_NAME = "recipes-p2"
LEDGER_SCHEMA_VERSION = 1
PHASE_HARD_CAP_MICROUSD = 10_000_000  # $10.00 hard cap across all phase-2 eval runs
DEFAULT_LEDGER_PATH = (
    Path.home() / ".local" / "state" / "hafa-recipes" / "recipes-p2-eval-budget.json"
)
LEDGER_ENV_VAR = "RECIPES_PHASE2_BUDGET_PATH"

FRAMING_TOKENS = 2_000
VISION_TOKENS_PER_IMAGE = 3_001  # High-detail vision upper bound (<=2500 patches * 1.2 + 1)
LONG_CONTEXT_TOKENS = 272_000
MAX_INPUT_TOKENS = 1_050_000
MAX_OUTPUT_TOKENS = 16_000
MAX_IMAGES_PER_CALL = 35
MAX_AUDIO_SECONDS = 3_600
MAX_RETRIES_PER_CALL = 10

# Reference pricing floors matching Settings.ai_model_pricing (USD per 1M tokens or per audio minute).
# A stale or empty operator config can never underprice these models; unknown models fail closed.
DEFAULT_MODEL_PRICING: dict[str, dict[str, Decimal]] = {
    "whisper-1": {"audio_per_minute": Decimal("0.006")},
    "gpt-5.6-luna": {
        "input_per_million": Decimal("0.20"),
        "cached_input_per_million": Decimal("0.02"),
        "output_per_million": Decimal("1.20"),
    },
    "gpt-5.6-terra": {
        "input_per_million": Decimal("2.00"),
        "cached_input_per_million": Decimal("0.20"),
        "output_per_million": Decimal("12.00"),
    },
    "gpt-6-luna": {
        "input_per_million": Decimal("0.10"),
        "cached_input_per_million": Decimal("0.01"),
        "output_per_million": Decimal("0.50"),
    },
    "gpt-6.1-terra": {
        "input_per_million": Decimal("1.00"),
        "cached_input_per_million": Decimal("0.05"),
        "output_per_million": Decimal("5.00"),
    },
    "gpt-6-astra": {
        "input_per_million": Decimal("10.00"),
        "cached_input_per_million": Decimal("1.00"),
        "output_per_million": Decimal("50.00"),
    },
    "claude-haiku-5-5": {
        "input_per_million": Decimal("0.10"),
        "cached_input_per_million": Decimal("0.01"),
        "output_per_million": Decimal("0.50"),
    },
}

_DATE_SNAPSHOT_SUFFIX = re.compile(r"-[0-9]{4}-[0-9]{2}-[0-9]{2}$")
_ALLOWED_KINDS = frozenset({"model", "vision", "transcription"})
_ALLOWED_STATUSES = frozenset({"reserved", "settled", "unresolved"})


class PhaseBudgetError(RuntimeError):
    """Base error for phase-wide evaluation budget enforcement."""


class BudgetCapExceededError(PhaseBudgetError):
    """Raised when a pre-run estimate or per-call reservation exceeds remaining headroom."""


class BudgetPricingError(PhaseBudgetError):
    """Raised when a paid call cannot be priced reliably."""


class BudgetRecordError(PhaseBudgetError):
    """Raised when the cumulative spend/reservation ledger cannot be read, locked, or written."""


def format_usd(microusd: int) -> str:
    """Format integer microUSD with six decimal places for exact reporting."""

    sign = "-" if microusd < 0 else ""
    return f"{sign}${abs(microusd) / 1_000_000:.6f}"


def default_ledger_path() -> Path:
    """Resolve the shared phase-2 ledger path across worktrees and entry points."""

    override = os.environ.get(LEDGER_ENV_VAR, "").strip()
    return Path(override).expanduser() if override else DEFAULT_LEDGER_PATH


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _strict_non_negative_int(value: object, name: str) -> int:
    if type(value) is not int or value < 0:
        raise BudgetPricingError(f"{name} must be a non-negative integer")
    return value


def _strict_positive_decimal(value: object, name: str) -> Decimal:
    if isinstance(value, bool) or value is None:
        raise BudgetPricingError(f"{name} must be a positive number")
    try:
        parsed = Decimal(str(value))
    except (InvalidOperation, ValueError) as exc:
        raise BudgetPricingError(f"{name} is not a valid decimal") from exc
    if not parsed.is_finite() or parsed <= 0:
        raise BudgetPricingError(f"{name} must be finite and positive")
    return parsed


def _strict_non_negative_decimal(value: object, name: str) -> Decimal:
    if isinstance(value, bool) or value is None:
        raise BudgetPricingError(f"{name} must be a non-negative number")
    try:
        parsed = Decimal(str(value))
    except (InvalidOperation, ValueError) as exc:
        raise BudgetPricingError(f"{name} is not a valid decimal") from exc
    if not parsed.is_finite() or parsed < 0:
        raise BudgetPricingError(f"{name} must be finite and non-negative")
    return parsed


def _configured_model_pricing() -> Mapping[str, Mapping[str, float]]:
    """Read pricing from app settings when available; otherwise fall back to reference defaults."""

    try:
        from app.config import get_settings

        return get_settings().ai_model_pricing
    except Exception:
        return {}


def _lookup_pricing_entry(
    model: str,
    table: Mapping[str, Mapping[str, Any]],
) -> tuple[str, Mapping[str, Any]] | None:
    if model in table:
        return model, table[model]
    stripped = _DATE_SNAPSHOT_SUFFIX.sub("", model)
    if stripped != model and stripped in table:
        return stripped, table[stripped]
    return None


def resolve_model_pricing(
    model: str,
    *,
    kind: Literal["model", "vision", "transcription"],
    pricing: Mapping[str, Mapping[str, float | Decimal]] | None = None,
) -> dict[str, Decimal]:
    """Resolve and validate pricing rates for one model; unknown models fail closed."""

    if type(model) is not str or not model.strip():
        raise BudgetPricingError("Model name must be a non-empty string")
    if kind not in _ALLOWED_KINDS:
        raise BudgetPricingError(f"Unsupported budget call kind: {kind!r}")

    normalized = model.strip()
    source_table = pricing if pricing is not None else _configured_model_pricing()
    configured_match = _lookup_pricing_entry(normalized, source_table)
    floor_match = _lookup_pricing_entry(normalized, DEFAULT_MODEL_PRICING)

    if configured_match is None and (pricing is not None or floor_match is None):
        raise BudgetPricingError(f"Model {normalized!r} has no configured pricing")

    configured = configured_match[1] if configured_match is not None else {}
    floor = floor_match[1] if floor_match is not None else {}

    if kind == "transcription":
        if "audio_per_minute" not in configured and "audio_per_minute" not in floor:
            raise BudgetPricingError(f"Transcription model {normalized!r} has no audio_per_minute rate")
        rates: list[Decimal] = []
        if "audio_per_minute" in configured:
            rates.append(_strict_positive_decimal(configured["audio_per_minute"], "audio_per_minute"))
        if "audio_per_minute" in floor:
            rates.append(_strict_positive_decimal(floor["audio_per_minute"], "audio_per_minute"))
        return {"audio_per_minute": max(rates)}

    if not ({"input_per_million", "output_per_million"} <= configured.keys()) and not (
        {"input_per_million", "output_per_million"} <= floor.keys()
    ):
        raise BudgetPricingError(f"Model {normalized!r} is missing required token rates")

    input_candidates: list[Decimal] = []
    output_candidates: list[Decimal] = []
    cached_candidates: list[Decimal] = []
    for table_entry in (configured, floor):
        if "input_per_million" in table_entry:
            input_candidates.append(
                _strict_positive_decimal(table_entry["input_per_million"], "input_per_million")
            )
        if "output_per_million" in table_entry:
            output_candidates.append(
                _strict_positive_decimal(table_entry["output_per_million"], "output_per_million")
            )
        if "cached_input_per_million" in table_entry and table_entry["cached_input_per_million"] is not None:
            cached_candidates.append(
                _strict_non_negative_decimal(
                    table_entry["cached_input_per_million"], "cached_input_per_million"
                )
            )
    input_rate = max(input_candidates)
    output_rate = max(output_candidates)
    cached_rate = max(cached_candidates) if cached_candidates else input_rate
    return {
        "input_per_million": input_rate,
        "cached_input_per_million": cached_rate,
        "output_per_million": output_rate,
    }


def worst_case_model_call_microusd(
    model: str,
    *,
    text_input_bytes: int,
    max_output_tokens: int,
    image_count: int = 0,
    retries: int = 0,
    pricing: Mapping[str, Mapping[str, float | Decimal]] | None = None,
) -> int:
    """Compute a conservative worst-case reservation for a model or vision call."""

    text_bytes = _strict_non_negative_int(text_input_bytes, "text_input_bytes")
    out_tokens = _strict_non_negative_int(max_output_tokens, "max_output_tokens")
    images = _strict_non_negative_int(image_count, "image_count")
    retry_count = _strict_non_negative_int(retries, "retries")

    if not 1 <= out_tokens <= MAX_OUTPUT_TOKENS:
        raise BudgetPricingError(f"max_output_tokens must be between 1 and {MAX_OUTPUT_TOKENS}")
    if images > MAX_IMAGES_PER_CALL:
        raise BudgetPricingError(f"image_count must be <= {MAX_IMAGES_PER_CALL}")
    if retry_count > MAX_RETRIES_PER_CALL:
        raise BudgetPricingError(f"retries must be <= {MAX_RETRIES_PER_CALL}")

    kind: Literal["model", "vision"] = "vision" if images > 0 else "model"
    rates = resolve_model_pricing(model, kind=kind, pricing=pricing)
    input_tokens = text_bytes + FRAMING_TOKENS + images * VISION_TOKENS_PER_IMAGE
    if input_tokens > MAX_INPUT_TOKENS:
        raise BudgetPricingError(f"Worst-case input tokens ({input_tokens}) exceed model bound")

    is_long_context = input_tokens > LONG_CONTEXT_TOKENS
    input_rate = max(rates["input_per_million"], rates["cached_input_per_million"]) * (
        Decimal("2") if is_long_context else Decimal("1")
    )
    output_rate = rates["output_per_million"] * (
        Decimal("1.5") if is_long_context else Decimal("1")
    )
    per_attempt = int(
        (Decimal(input_tokens) * input_rate + Decimal(out_tokens) * output_rate).to_integral_value(
            rounding=ROUND_CEILING
        )
    )
    if per_attempt <= 0:
        raise BudgetPricingError("Computed worst-case reservation must be positive")
    return per_attempt * (1 + retry_count)


def worst_case_transcription_call_microusd(
    model: str,
    *,
    audio_seconds: float,
    retries: int = 0,
    pricing: Mapping[str, Mapping[str, float | Decimal]] | None = None,
) -> int:
    """Compute worst-case Whisper transcription cost (rounded up to whole minutes, plus retries)."""

    if isinstance(audio_seconds, bool) or type(audio_seconds) not in {int, float}:
        raise BudgetPricingError("audio_seconds must be a finite positive number")
    if not math.isfinite(audio_seconds) or not 0 < audio_seconds <= MAX_AUDIO_SECONDS:
        raise BudgetPricingError(f"audio_seconds must be in (0, {MAX_AUDIO_SECONDS}]")
    retry_count = _strict_non_negative_int(retries, "retries")
    if retry_count > MAX_RETRIES_PER_CALL:
        raise BudgetPricingError(f"retries must be <= {MAX_RETRIES_PER_CALL}")

    rates = resolve_model_pricing(model, kind="transcription", pricing=pricing)
    billed_minutes = math.ceil(audio_seconds / 60)
    per_attempt = int(
        (Decimal(billed_minutes) * rates["audio_per_minute"] * Decimal(1_000_000)).to_integral_value(
            rounding=ROUND_CEILING
        )
    )
    if per_attempt <= 0:
        raise BudgetPricingError("Computed transcription reservation must be positive")
    return per_attempt * (1 + retry_count)


def actual_model_call_microusd(
    model: str,
    *,
    input_tokens: int | None,
    cached_input_tokens: int | None,
    output_tokens: int | None,
    pricing: Mapping[str, Mapping[str, float | Decimal]] | None = None,
) -> int:
    """Price completed model/vision token usage; fail closed when usage is absent or invalid."""

    inp = _strict_non_negative_int(input_tokens, "input_tokens")
    out = _strict_non_negative_int(output_tokens, "output_tokens")
    cached_raw = 0 if cached_input_tokens is None else _strict_non_negative_int(
        cached_input_tokens, "cached_input_tokens"
    )
    cached = min(cached_raw, inp)
    uncached = inp - cached

    rates = resolve_model_pricing(model, kind="model", pricing=pricing)
    is_long_context = inp > LONG_CONTEXT_TOKENS
    input_multiplier = Decimal("2") if is_long_context else Decimal("1")
    output_multiplier = Decimal("1.5") if is_long_context else Decimal("1")

    cost = (
        Decimal(uncached) * rates["input_per_million"] * input_multiplier
        + Decimal(cached) * rates["cached_input_per_million"] * input_multiplier
        + Decimal(out) * rates["output_per_million"] * output_multiplier
    )
    return int(cost.to_integral_value(rounding=ROUND_CEILING))


def actual_transcription_call_microusd(
    model: str,
    *,
    audio_seconds: float | None,
    pricing: Mapping[str, Mapping[str, float | Decimal]] | None = None,
) -> int:
    """Price completed audio transcription from verified duration; fail closed if unknown."""

    if isinstance(audio_seconds, bool) or type(audio_seconds) not in {int, float}:
        raise BudgetPricingError("audio_seconds must be a finite positive number")
    if not math.isfinite(audio_seconds) or not 0 < audio_seconds <= MAX_AUDIO_SECONDS:
        raise BudgetPricingError(f"audio_seconds must be in (0, {MAX_AUDIO_SECONDS}]")
    rates = resolve_model_pricing(model, kind="transcription", pricing=pricing)
    cost = (
        Decimal(str(audio_seconds)) * rates["audio_per_minute"] * Decimal(1_000_000) / Decimal(60)
    )
    return int(cost.to_integral_value(rounding=ROUND_CEILING))


def estimate_messages_budget_inputs(messages: list[dict[str, Any]]) -> tuple[int, int]:
    """Count non-base64 text UTF-8 bytes and image parts in a chat completions payload."""

    text_bytes = 0
    image_count = 0
    for message in messages:
        if not isinstance(message, dict):
            raise BudgetPricingError("Each message must be a dict")
        content = message.get("content")
        if isinstance(content, str):
            text_bytes += len(content.encode("utf-8"))
        elif isinstance(content, list):
            for part in content:
                if not isinstance(part, dict):
                    raise BudgetPricingError("Each content part must be a dict")
                part_type = part.get("type")
                if part_type == "text":
                    text = part.get("text")
                    if not isinstance(text, str):
                        raise BudgetPricingError("Text content part must contain string text")
                    text_bytes += len(text.encode("utf-8"))
                elif part_type == "image_url":
                    image_count += 1
                else:
                    raise BudgetPricingError(f"Unsupported content part type: {part_type!r}")
        else:
            raise BudgetPricingError("Message content must be a string or content-part list")
    return text_bytes, image_count


@dataclass(frozen=True)
class CallBudgetSpec:
    """Description of one paid provider call (or bounded retry unit) before dispatch."""

    kind: Literal["model", "vision", "transcription"]
    model: str
    text_input_bytes: int = 0
    max_output_tokens: int = 0
    image_count: int = 0
    audio_seconds: float | None = None
    retries: int = 0
    case_id: str | None = None

    def worst_case_microusd(
        self,
        pricing: Mapping[str, Mapping[str, float | Decimal]] | None = None,
    ) -> int:
        if self.kind == "transcription":
            if self.audio_seconds is None:
                raise BudgetPricingError("Transcription call requires audio_seconds")
            return worst_case_transcription_call_microusd(
                self.model,
                audio_seconds=self.audio_seconds,
                retries=self.retries,
                pricing=pricing,
            )
        if self.kind == "vision" and self.image_count <= 0:
            raise BudgetPricingError("Vision call requires image_count > 0")
        return worst_case_model_call_microusd(
            self.model,
            text_input_bytes=self.text_input_bytes,
            max_output_tokens=self.max_output_tokens,
            image_count=self.image_count,
            retries=self.retries,
            pricing=pricing,
        )


@dataclass(frozen=True)
class RunEstimate:
    """Pre-run cost estimate recorded against remaining phase headroom."""

    entry_point: str
    cases_count: int
    models: tuple[str, ...]
    estimated_typical_microusd: int
    estimated_worst_case_microusd: int
    max_frame_count: int = 0
    includes_transcription: bool = False
    includes_vision: bool = False
    includes_retries: bool = False
    breakdown_microusd: dict[str, int] = field(default_factory=dict)

    def to_record(self, *, run_id: str, remaining_before_microusd: int, dry_run: bool) -> dict[str, Any]:
        fits = self.estimated_worst_case_microusd <= remaining_before_microusd
        return {
            "run_id": run_id,
            "entry_point": self.entry_point,
            "recorded_at": _utc_now(),
            "dry_run": dry_run,
            "cases_count": self.cases_count,
            "models": list(self.models),
            "max_frame_count": self.max_frame_count,
            "includes_transcription": self.includes_transcription,
            "includes_vision": self.includes_vision,
            "includes_retries": self.includes_retries,
            "estimated_typical_microusd": self.estimated_typical_microusd,
            "estimated_worst_case_microusd": self.estimated_worst_case_microusd,
            "breakdown_microusd": dict(self.breakdown_microusd),
            "remaining_headroom_before_microusd": remaining_before_microusd,
            "fits_headroom": fits,
        }


@dataclass(frozen=True)
class ChargeReservation:
    """Durable pre-call reservation handle."""

    charge_id: str
    run_id: str
    entry_point: str
    spec: CallBudgetSpec
    reserved_microusd: int


@dataclass(frozen=True)
class BudgetSnapshot:
    """Current cumulative phase spend and remaining headroom."""

    ledger_path: str
    hard_cap_microusd: int
    settled_microusd: int
    reserved_microusd: int
    effective_committed_microusd: int
    remaining_microusd: int
    settled_charges: int
    unresolved_charges: int
    active_reservations: int
    runs_recorded: int


class _CallLease:
    """Handle yielded by PhaseBudgetLedger.guarded_call for settling actual cost."""

    def __init__(
        self,
        ledger: PhaseBudgetLedger,
        reservation: ChargeReservation,
        pricing: Mapping[str, Mapping[str, float | Decimal]] | None,
    ) -> None:
        self._ledger = ledger
        self.reservation = reservation
        self._pricing = pricing
        self.settled = False
        self.actual_microusd: int | None = None

    def settle_actual(self, actual_microusd: int) -> int:
        if self.settled:
            raise BudgetRecordError("Charge was already settled")
        self._ledger.settle_call(self.reservation, actual_microusd=actual_microusd)
        self.settled = True
        self.actual_microusd = actual_microusd
        return actual_microusd

    def settle_model_usage(
        self,
        model: str,
        *,
        input_tokens: int | None,
        cached_input_tokens: int | None,
        output_tokens: int | None,
    ) -> int:
        cost = actual_model_call_microusd(
            model,
            input_tokens=input_tokens,
            cached_input_tokens=cached_input_tokens,
            output_tokens=output_tokens,
            pricing=self._pricing,
        )
        return self.settle_actual(cost)

    def settle_transcription_usage(self, model: str, *, audio_seconds: float | None) -> int:
        cost = actual_transcription_call_microusd(
            model,
            audio_seconds=audio_seconds,
            pricing=self._pricing,
        )
        return self.settle_actual(cost)


class PhaseBudgetLedger:
    """Lock-protected cumulative spend and reservation ledger shared by all phase-2 evals."""

    def __init__(
        self,
        path: Path | None = None,
        *,
        hard_cap_microusd: int = PHASE_HARD_CAP_MICROUSD,
    ) -> None:
        if type(hard_cap_microusd) is not int or not 1 <= hard_cap_microusd <= PHASE_HARD_CAP_MICROUSD:
            raise ValueError(
                f"hard_cap_microusd must be an integer in [1, {PHASE_HARD_CAP_MICROUSD}]"
            )
        self.path = Path(path).expanduser() if path is not None else default_ledger_path()
        self.hard_cap_microusd = hard_cap_microusd

    @property
    def _lock_path(self) -> Path:
        return self.path.with_name(f"{self.path.name}.lock")

    @contextmanager
    def _locked(self) -> Iterator[None]:
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            lock_fd = os.open(self._lock_path, os.O_CREAT | os.O_RDWR, 0o600)
        except OSError as exc:
            raise BudgetRecordError(f"Could not open budget lock file: {exc}") from exc
        try:
            try:
                fcntl.flock(lock_fd, fcntl.LOCK_EX)
            except OSError as exc:
                raise BudgetRecordError(f"Could not lock budget ledger: {exc}") from exc
            yield
        finally:
            try:
                fcntl.flock(lock_fd, fcntl.LOCK_UN)
            finally:
                os.close(lock_fd)

    def _empty_ledger(self) -> dict[str, Any]:
        return {
            "schema_version": LEDGER_SCHEMA_VERSION,
            "phase": PHASE_NAME,
            "hard_cap_microusd": self.hard_cap_microusd,
            "settled_microusd": 0,
            "reserved_microusd": 0,
            "effective_committed_microusd": 0,
            "remaining_microusd": self.hard_cap_microusd,
            "runs": [],
            "charges": [],
        }

    def _validate_ledger(self, data: object) -> dict[str, Any]:
        if not isinstance(data, dict):
            raise BudgetRecordError("Budget ledger root must be a JSON object")
        if data.get("schema_version") != LEDGER_SCHEMA_VERSION:
            raise BudgetRecordError("Unsupported budget ledger schema_version")
        if data.get("phase") != PHASE_NAME:
            raise BudgetRecordError("Budget ledger phase mismatch")
        stored_cap = data.get("hard_cap_microusd")
        if type(stored_cap) is not int or not 1 <= stored_cap <= PHASE_HARD_CAP_MICROUSD:
            raise BudgetRecordError("Budget ledger hard_cap_microusd is invalid")
        charges = data.get("charges")
        runs = data.get("runs")
        if not isinstance(charges, list) or not isinstance(runs, list):
            raise BudgetRecordError("Budget ledger charges and runs must be lists")
        for charge in charges:
            if not isinstance(charge, dict):
                raise BudgetRecordError("Budget ledger charge entry must be an object")
            status = charge.get("status")
            if status not in _ALLOWED_STATUSES:
                raise BudgetRecordError(f"Invalid charge status: {status!r}")
            reserved = charge.get("reserved_microusd")
            if type(reserved) is not int or reserved <= 0:
                raise BudgetRecordError("Charge reserved_microusd must be a positive integer")
            actual = charge.get("actual_microusd")
            if status == "settled":
                if type(actual) is not int or actual < 0:
                    raise BudgetRecordError("Settled charge actual_microusd must be a non-negative integer")
            elif actual is not None:
                raise BudgetRecordError("Unsettled charge must not have actual_microusd")
        return data

    def _load_locked(self) -> dict[str, Any]:
        if not self.path.exists():
            return self._empty_ledger()
        try:
            raw = self.path.read_text(encoding="utf-8")
            parsed = json.loads(raw)
        except (OSError, json.JSONDecodeError) as exc:
            raise BudgetRecordError(f"Could not read budget ledger: {exc}") from exc
        return self._validate_ledger(parsed)

    def _compute_snapshot(self, data: dict[str, Any]) -> BudgetSnapshot:
        effective_cap = min(data["hard_cap_microusd"], self.hard_cap_microusd)
        settled = 0
        reserved = 0
        settled_count = 0
        unresolved_count = 0
        active_count = 0
        for charge in data["charges"]:
            status = charge["status"]
            if status == "settled":
                settled += charge["actual_microusd"]
                settled_count += 1
            elif status == "unresolved":
                reserved += charge["reserved_microusd"]
                unresolved_count += 1
            else:
                reserved += charge["reserved_microusd"]
                active_count += 1
        effective_committed = settled + reserved
        remaining = max(0, effective_cap - effective_committed)
        return BudgetSnapshot(
            ledger_path=str(self.path),
            hard_cap_microusd=effective_cap,
            settled_microusd=settled,
            reserved_microusd=reserved,
            effective_committed_microusd=effective_committed,
            remaining_microusd=remaining,
            settled_charges=settled_count,
            unresolved_charges=unresolved_count,
            active_reservations=active_count,
            runs_recorded=len(data["runs"]),
        )

    def _save_locked(self, data: dict[str, Any]) -> BudgetSnapshot:
        snap = self._compute_snapshot(data)
        data["hard_cap_microusd"] = snap.hard_cap_microusd
        data["settled_microusd"] = snap.settled_microusd
        data["reserved_microusd"] = snap.reserved_microusd
        data["effective_committed_microusd"] = snap.effective_committed_microusd
        data["remaining_microusd"] = snap.remaining_microusd
        payload = json.dumps(data, indent=2, sort_keys=True) + "\n"
        tmp_path: Path | None = None
        try:
            with tempfile.NamedTemporaryFile(
                mode="w",
                encoding="utf-8",
                dir=self.path.parent,
                prefix=f".{self.path.name}.",
                suffix=".tmp",
                delete=False,
            ) as tmp:
                tmp_path = Path(tmp.name)
                tmp.write(payload)
                tmp.flush()
                os.fsync(tmp.fileno())
            os.replace(tmp_path, self.path)
            tmp_path = None
        except OSError as exc:
            if tmp_path is not None:
                try:
                    tmp_path.unlink(missing_ok=True)
                except OSError:
                    pass
            raise BudgetRecordError(f"Could not persist budget ledger: {exc}") from exc
        return snap

    def snapshot(self) -> BudgetSnapshot:
        """Read current cumulative spend, active/unresolved reservations, and remaining headroom."""

        with self._locked():
            data = self._load_locked()
            return self._compute_snapshot(data)

    def record_pre_run_estimate(
        self,
        estimate: RunEstimate,
        *,
        run_id: str | None = None,
        dry_run: bool = False,
    ) -> dict[str, Any]:
        """Record a run's pre-run estimate against remaining phase headroom."""

        if type(estimate.estimated_worst_case_microusd) is not int or estimate.estimated_worst_case_microusd < 0:
            raise BudgetPricingError("estimated_worst_case_microusd must be a non-negative integer")
        if type(estimate.estimated_typical_microusd) is not int or estimate.estimated_typical_microusd < 0:
            raise BudgetPricingError("estimated_typical_microusd must be a non-negative integer")

        resolved_run_id = run_id or uuid4().hex
        with self._locked():
            data = self._load_locked()
            snap = self._compute_snapshot(data)
            record = estimate.to_record(
                run_id=resolved_run_id,
                remaining_before_microusd=snap.remaining_microusd,
                dry_run=dry_run,
            )
            data["runs"].append(record)
            self._save_locked(data)
            return record

    def require_estimate_fits_headroom(self, estimate_record: dict[str, Any]) -> None:
        """Stop before any paid call if the recorded pre-run estimate exceeds remaining headroom."""

        if not estimate_record.get("fits_headroom"):
            worst = int(estimate_record["estimated_worst_case_microusd"])
            remaining = int(estimate_record["remaining_headroom_before_microusd"])
            raise BudgetCapExceededError(
                f"Pre-run worst-case estimate ({format_usd(worst)}) exceeds remaining "
                f"phase headroom ({format_usd(remaining)}); refusing to start paid run."
            )

    def reserve_call(
        self,
        spec: CallBudgetSpec,
        *,
        run_id: str,
        entry_point: str,
        pricing: Mapping[str, Mapping[str, float | Decimal]] | None = None,
    ) -> ChargeReservation:
        """Durably reserve worst-case cost before a provider call or fail closed."""

        reserved_microusd = spec.worst_case_microusd(pricing=pricing)
        with self._locked():
            data = self._load_locked()
            snap = self._compute_snapshot(data)
            if snap.effective_committed_microusd + reserved_microusd > snap.hard_cap_microusd:
                raise BudgetCapExceededError(
                    f"Refusing {spec.kind} call ({spec.model}): worst-case reservation "
                    f"{format_usd(reserved_microusd)} exceeds remaining balance "
                    f"{format_usd(snap.remaining_microusd)} "
                    f"(committed {format_usd(snap.effective_committed_microusd)} / "
                    f"cap {format_usd(snap.hard_cap_microusd)})."
                )
            charge_id = uuid4().hex
            now = _utc_now()
            data["charges"].append(
                {
                    "charge_id": charge_id,
                    "run_id": run_id,
                    "entry_point": entry_point,
                    "case_id": spec.case_id,
                    "kind": spec.kind,
                    "model": spec.model,
                    "status": "reserved",
                    "reserved_microusd": reserved_microusd,
                    "actual_microusd": None,
                    "attempts_reserved": 1 + spec.retries,
                    "frame_count": spec.image_count,
                    "audio_seconds": spec.audio_seconds,
                    "created_at": now,
                    "updated_at": now,
                    "error_code": None,
                }
            )
            self._save_locked(data)
            return ChargeReservation(
                charge_id=charge_id,
                run_id=run_id,
                entry_point=entry_point,
                spec=spec,
                reserved_microusd=reserved_microusd,
            )

    def settle_call(self, reservation: ChargeReservation, *, actual_microusd: int) -> BudgetSnapshot:
        """Replace a pre-call reservation with exact observed billable cost."""

        if type(actual_microusd) is not int or actual_microusd < 0:
            self.mark_unresolved(reservation, error_code="invalid_actual_cost")
            raise BudgetPricingError("actual_microusd must be a non-negative integer")
        with self._locked():
            data = self._load_locked()
            target = next(
                (item for item in data["charges"] if item.get("charge_id") == reservation.charge_id),
                None,
            )
            if target is None or target.get("status") != "reserved":
                raise BudgetRecordError(
                    f"Cannot settle unknown or already-finalized charge {reservation.charge_id}"
                )
            target["status"] = "settled"
            target["actual_microusd"] = actual_microusd
            target["updated_at"] = _utc_now()
            target["error_code"] = None
            return self._save_locked(data)

    def mark_unresolved(
        self,
        reservation: ChargeReservation,
        *,
        error_code: str,
    ) -> BudgetSnapshot:
        """Keep a failed or unpriceable call's worst-case reservation permanently committed."""

        with self._locked():
            data = self._load_locked()
            target = next(
                (item for item in data["charges"] if item.get("charge_id") == reservation.charge_id),
                None,
            )
            if target is None:
                raise BudgetRecordError(
                    f"Cannot mark unknown charge {reservation.charge_id} unresolved"
                )
            if target.get("status") == "reserved":
                target["status"] = "unresolved"
                target["error_code"] = (error_code or "unresolved")[:64]
                target["updated_at"] = _utc_now()
            return self._save_locked(data)

    @asynccontextmanager
    async def guarded_call(
        self,
        spec: CallBudgetSpec,
        *,
        run_id: str,
        entry_point: str,
        pricing: Mapping[str, Mapping[str, float | Decimal]] | None = None,
    ) -> AsyncIterator[_CallLease]:
        """Reserve worst-case cost before dispatch, settle on exact usage, or hold unresolved."""

        reservation = self.reserve_call(
            spec,
            run_id=run_id,
            entry_point=entry_point,
            pricing=pricing,
        )
        lease = _CallLease(self, reservation, pricing)
        try:
            yield lease
        except BaseException as exc:
            if not lease.settled:
                try:
                    self.mark_unresolved(reservation, error_code=type(exc).__name__)
                except BudgetRecordError:
                    if not isinstance(exc, BudgetRecordError):
                        raise
            raise
        if not lease.settled:
            self.mark_unresolved(reservation, error_code="unsettled_charge")
            raise BudgetPricingError(
                f"Provider call {reservation.charge_id} exited without settling actual cost"
            )

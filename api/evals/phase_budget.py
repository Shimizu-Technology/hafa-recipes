"""Cumulative $10 phase-wide hard cap and reservation ledger for Recipes Phase 2 evals.

Every phase-2 evaluation entry point shares one canonical, lock-protected, atomically
persisted ledger file (defaulting to ~/.local/state/hafa-recipes/recipes-p2-eval-budget.json).
The ledger must be explicitly provisioned once via ``--init-ledger``; missing, corrupt,
or integrity-mismatched ledgers fail closed before any paid call is dispatched.

Before any paid provider call, its worst-case cost (including full prompt, structured
output schema, actual image dimensions and detail, cache-write ceiling, retries,
transcription duration, and max configured frames/slides) is durably reserved and
fsynced (file and parent directory). Any accounting surprise—including settling above a
reservation—persists the observed cost plus a phase-wide halt flag and raises a terminal
error.
"""

from __future__ import annotations

import argparse
import base64
import binascii
import fcntl
import io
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
from typing import Any, AsyncIterator, Iterator, Literal, Mapping, Sequence
from uuid import uuid4

from PIL import Image, UnidentifiedImageError

PHASE_NAME = "recipes-p2"
LEDGER_SCHEMA_VERSION = 2
PHASE_HARD_CAP_MICROUSD = 10_000_000  # $10.00 hard cap across all phase-2 eval runs
DEFAULT_LEDGER_PATH = (
    Path.home() / ".local" / "state" / "hafa-recipes" / "recipes-p2-eval-budget.json"
)
LEDGER_ENV_VAR = "RECIPES_PHASE2_BUDGET_PATH"

FRAMING_TOKENS = 2_000
DEFAULT_VISION_PATCH_MULTIPLIER = Decimal("2.5")
DEFAULT_EVAL_IMAGE_SIZE = (1600, 1600)
MAX_EVAL_IMAGE_DIMENSION = 4_096
MAX_IMAGE_PATCHES = 30_000
LONG_CONTEXT_TOKENS = 272_000
MAX_INPUT_TOKENS = 1_050_000
MAX_OUTPUT_TOKENS = 16_000
MAX_IMAGES_PER_CALL = 35
MAX_AUDIO_SECONDS = 3_600
MAX_RETRIES_PER_CALL = 10

SUPPORTED_BILLING_TIERS = frozenset({"standard", "default"})
ALLOWED_VISION_DETAILS = frozenset({"low", "high"})

# Reference pricing floors bound to standard billing tier (USD per 1M tokens or per audio minute).
# A stale or lower operator config can never underprice these models; unknown models or
# non-standard billing tiers fail closed.
DEFAULT_MODEL_PRICING: dict[str, dict[str, Any]] = {
    "whisper-1": {
        "billing_tier": "standard",
        "audio_per_minute": Decimal("0.006"),
    },
    "gpt-5.6-luna": {
        "billing_tier": "standard",
        "input_per_million": Decimal("0.20"),
        "cached_input_per_million": Decimal("0.02"),
        "cache_write_per_million": Decimal("0.20"),
        "output_per_million": Decimal("1.20"),
        "vision_patch_multiplier": Decimal("2.5"),
    },
    "gpt-5.6-terra": {
        "billing_tier": "standard",
        "input_per_million": Decimal("2.00"),
        "cached_input_per_million": Decimal("0.20"),
        "cache_write_per_million": Decimal("2.00"),
        "output_per_million": Decimal("12.00"),
        "vision_patch_multiplier": Decimal("2.5"),
    },
    "gpt-6-luna": {
        "billing_tier": "standard",
        "input_per_million": Decimal("0.10"),
        "cached_input_per_million": Decimal("0.01"),
        "cache_write_per_million": Decimal("0.10"),
        "output_per_million": Decimal("0.50"),
        "vision_patch_multiplier": Decimal("2.5"),
    },
    "gpt-6.1-terra": {
        "billing_tier": "standard",
        "input_per_million": Decimal("1.00"),
        "cached_input_per_million": Decimal("0.05"),
        "cache_write_per_million": Decimal("1.00"),
        "output_per_million": Decimal("5.00"),
        "vision_patch_multiplier": Decimal("2.5"),
    },
    "gpt-6-astra": {
        "billing_tier": "standard",
        "input_per_million": Decimal("10.00"),
        "cached_input_per_million": Decimal("1.00"),
        "cache_write_per_million": Decimal("10.00"),
        "output_per_million": Decimal("50.00"),
        "vision_patch_multiplier": Decimal("2.5"),
    },
    "claude-haiku-5-5": {
        "billing_tier": "standard",
        "input_per_million": Decimal("0.10"),
        "cached_input_per_million": Decimal("0.01"),
        # Anthropic ephemeral cache write can bill up to 2x base input (1h TTL; 5m is 1.25x).
        "cache_write_per_million": Decimal("0.20"),
        "output_per_million": Decimal("0.50"),
        "vision_patch_multiplier": Decimal("2.5"),
    },
}

_DATE_SNAPSHOT_SUFFIX = re.compile(r"-[0-9]{4}-[0-9]{2}-[0-9]{2}$")
_DATA_IMAGE_URL_PATTERN = re.compile(r"^data:image/[a-zA-Z0-9.+-]+;base64,(.+)$", re.DOTALL)
_ALLOWED_KINDS = frozenset({"model", "vision", "transcription"})
_ALLOWED_STATUSES = frozenset({"reserved", "settled", "unresolved"})


class PhaseBudgetError(RuntimeError):
    """Base error for phase-wide evaluation budget enforcement."""


class BudgetCapExceededError(PhaseBudgetError):
    """Raised when a pre-run estimate or per-call reservation exceeds remaining headroom."""


class BudgetHaltedError(PhaseBudgetError):
    """Raised when the phase ledger has been halted due to an accounting surprise."""


class BudgetOverrunError(BudgetHaltedError, BudgetCapExceededError):
    """Raised when a completed call settles above its pre-call reservation or phase cap."""


class BudgetPricingError(PhaseBudgetError):
    """Raised when a paid call cannot be priced reliably."""


class BudgetRecordError(PhaseBudgetError):
    """Raised when the cumulative spend/reservation ledger is missing, corrupt, or unwritable."""


def format_usd(microusd: int) -> str:
    """Format integer microUSD with six decimal places for exact reporting."""

    sign = "-" if microusd < 0 else ""
    return f"{sign}${abs(microusd) / 1_000_000:.6f}"


def _resolve_absolute_ledger_path(raw: str | Path, *, source: str) -> Path:
    candidate = Path(raw).expanduser()
    if not candidate.is_absolute():
        raise BudgetRecordError(
            f"{source} must be an absolute path so all worktrees share one canonical ledger"
        )
    return candidate.resolve(strict=False)


def default_ledger_path() -> Path:
    """Resolve the single canonical phase-2 ledger path across worktrees and entry points."""

    override = os.environ.get(LEDGER_ENV_VAR, "").strip()
    if override:
        return _resolve_absolute_ledger_path(override, source=LEDGER_ENV_VAR)
    return DEFAULT_LEDGER_PATH.resolve(strict=False)


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _fsync_directory(directory: Path) -> None:
    dir_fd = os.open(directory, os.O_RDONLY)
    try:
        os.fsync(dir_fd)
    finally:
        os.close(dir_fd)


def _strict_non_negative_int(value: object, name: str) -> int:
    if type(value) is not int or value < 0:
        raise BudgetPricingError(f"{name} must be a non-negative integer")
    return value


def _strict_positive_int(value: object, name: str) -> int:
    if type(value) is not int or value <= 0:
        raise BudgetPricingError(f"{name} must be a positive integer")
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


def _validate_billing_tier(billing_tier: object) -> str:
    if billing_tier is None:
        return "standard"
    if type(billing_tier) is not str:
        raise BudgetPricingError(f"Unsupported billing tier: {billing_tier!r}")
    normalized = billing_tier.strip().lower()
    if normalized not in SUPPORTED_BILLING_TIERS:
        raise BudgetPricingError(
            f"Unsupported billing tier {billing_tier!r}; evals bind strictly to standard pricing"
        )
    return "standard"


def _configured_model_pricing() -> Mapping[str, Mapping[str, Any]]:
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
    billing_tier: str | None = "standard",
    pricing: Mapping[str, Mapping[str, Any]] | None = None,
) -> dict[str, Decimal]:
    """Resolve and validate pricing rates for one supported model; unknown models/tiers fail closed."""

    if type(model) is not str or not model.strip():
        raise BudgetPricingError("Model name must be a non-empty string")
    if kind not in _ALLOWED_KINDS:
        raise BudgetPricingError(f"Unsupported budget call kind: {kind!r}")
    _validate_billing_tier(billing_tier)

    normalized = model.strip()
    source_table = pricing if pricing is not None else _configured_model_pricing()
    configured_match = _lookup_pricing_entry(normalized, source_table)
    floor_match = _lookup_pricing_entry(normalized, DEFAULT_MODEL_PRICING)

    if pricing is None and floor_match is None:
        raise BudgetPricingError(
            f"Model {normalized!r} is not in the supported phase-2 pricing catalog"
        )
    if configured_match is None and (pricing is not None or floor_match is None):
        raise BudgetPricingError(f"Model {normalized!r} has no configured pricing")

    configured = configured_match[1] if configured_match is not None else {}
    floor = floor_match[1] if floor_match is not None else {}

    if "billing_tier" in configured:
        _validate_billing_tier(configured["billing_tier"])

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
    cache_write_candidates: list[Decimal] = []
    vision_multiplier_candidates: list[Decimal] = []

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
        if "cache_write_per_million" in table_entry and table_entry["cache_write_per_million"] is not None:
            cache_write_candidates.append(
                _strict_positive_decimal(
                    table_entry["cache_write_per_million"], "cache_write_per_million"
                )
            )
        if (
            "vision_patch_multiplier" in table_entry
            and table_entry["vision_patch_multiplier"] is not None
        ):
            vision_multiplier_candidates.append(
                _strict_positive_decimal(
                    table_entry["vision_patch_multiplier"], "vision_patch_multiplier"
                )
            )

    input_rate = max(input_candidates)
    output_rate = max(output_candidates)
    cached_rate = max(cached_candidates) if cached_candidates else input_rate
    cache_write_rate = max(cache_write_candidates) if cache_write_candidates else input_rate
    vision_multiplier = (
        max(vision_multiplier_candidates)
        if vision_multiplier_candidates
        else DEFAULT_VISION_PATCH_MULTIPLIER
    )
    return {
        "input_per_million": input_rate,
        "cached_input_per_million": cached_rate,
        "cache_write_per_million": max(cache_write_rate, input_rate),
        "output_per_million": output_rate,
        "vision_patch_multiplier": vision_multiplier,
    }


@dataclass(frozen=True)
class ImageBudgetSpec:
    """Verified dimensions and explicit detail level for one vision image input."""

    width: int
    height: int
    detail: Literal["low", "high"]

    def __post_init__(self) -> None:
        w = _strict_positive_int(self.width, "image.width")
        h = _strict_positive_int(self.height, "image.height")
        if w > MAX_EVAL_IMAGE_DIMENSION or h > MAX_EVAL_IMAGE_DIMENSION:
            raise BudgetPricingError(
                f"Image dimensions ({w}x{h}) exceed eval limit ({MAX_EVAL_IMAGE_DIMENSION}px)"
            )
        if self.detail not in ALLOWED_VISION_DETAILS:
            raise BudgetPricingError(
                f"Vision image detail must be explicit 'low' or 'high', got {self.detail!r}"
            )


def _tile_vision_tokens(width: int, height: int, detail: Literal["low", "high"]) -> int:
    """Upper bound under OpenAI's 512x512 tile vision formula."""

    if detail == "low":
        return 85
    scaled_w, scaled_h = float(width), float(height)
    max_side = max(scaled_w, scaled_h)
    if max_side > 2048:
        scale = 2048.0 / max_side
        scaled_w *= scale
        scaled_h *= scale
    min_side = min(scaled_w, scaled_h)
    if min_side > 768:
        scale = 768.0 / min_side
        scaled_w *= scale
        scaled_h *= scale
    tiles = math.ceil(scaled_w / 512.0) * math.ceil(scaled_h / 512.0)
    return tiles * 170 + 85


def estimate_image_tokens(
    width: int,
    height: int,
    *,
    detail: str,
    model_multiplier: Decimal = DEFAULT_VISION_PATCH_MULTIPLIER,
) -> int:
    """Conservative upper bound on vision input tokens from actual image dimensions and detail."""

    w = _strict_positive_int(width, "width")
    h = _strict_positive_int(height, "height")
    if w > MAX_EVAL_IMAGE_DIMENSION or h > MAX_EVAL_IMAGE_DIMENSION:
        raise BudgetPricingError(
            f"Image dimensions ({w}x{h}) exceed eval limit ({MAX_EVAL_IMAGE_DIMENSION}px)"
        )
    if detail not in ALLOWED_VISION_DETAILS:
        raise BudgetPricingError(
            f"Vision detail must be explicit 'low' or 'high' (never auto/original), got {detail!r}"
        )
    multiplier = _strict_positive_decimal(model_multiplier, "model_multiplier")
    raw_patches = math.ceil(w / 32) * math.ceil(h / 32)
    if raw_patches > MAX_IMAGE_PATCHES:
        raise BudgetPricingError(
            f"Image patch count ({raw_patches}) exceeds bound ({MAX_IMAGE_PATCHES})"
        )
    if detail == "low":
        # Low-detail images are downscaled to <=1,024 patches (or 85 tokens for tile models).
        patches = min(raw_patches, 1_024)
        patch_tokens = int(
            (Decimal(patches) * multiplier).to_integral_value(rounding=ROUND_CEILING)
        ) + 85
        return max(patch_tokens, _tile_vision_tokens(w, h, "low"))

    # High-detail images price actual 32x32 patches (never silently capping downward) and tiles.
    patch_tokens = int(
        (Decimal(raw_patches) * multiplier).to_integral_value(rounding=ROUND_CEILING)
    ) + 85
    return max(patch_tokens, _tile_vision_tokens(w, h, "high"))


def inspect_image_data_url(url: object) -> tuple[int, int]:
    """Decode inline base64 data URL header to measure actual image dimensions before dispatch."""

    if not isinstance(url, str):
        raise BudgetPricingError("image_url.url must be a string")
    match = _DATA_IMAGE_URL_PATTERN.match(url.strip())
    if not match:
        raise BudgetPricingError(
            "Vision image_url must use an inline base64 data:image/... URL so dimensions can be priced"
        )
    try:
        raw_bytes = base64.b64decode(match.group(1), validate=True)
    except (binascii.Error, ValueError) as exc:
        raise BudgetPricingError("Vision image_url contains invalid base64 image data") from exc
    try:
        with Image.open(io.BytesIO(raw_bytes)) as img:
            width, height = img.size
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise BudgetPricingError("Could not decode vision image dimensions before dispatch") from exc
    if (
        width <= 0
        or height <= 0
        or width > MAX_EVAL_IMAGE_DIMENSION
        or height > MAX_EVAL_IMAGE_DIMENSION
    ):
        raise BudgetPricingError(
            f"Decoded image dimensions ({width}x{height}) exceed eval limit ({MAX_EVAL_IMAGE_DIMENSION}px)"
        )
    return int(width), int(height)


def serialized_json_bytes(value: object, *, name: str) -> int:
    """Measure canonical UTF-8 byte length of a JSON payload field such as response_format."""

    if value is None:
        return 0
    try:
        encoded = json.dumps(value, separators=(",", ":"), sort_keys=True, ensure_ascii=False)
    except (TypeError, ValueError) as exc:
        raise BudgetPricingError(f"{name} is not JSON-serializable for budget pricing") from exc
    return len(encoded.encode("utf-8"))


@dataclass(frozen=True)
class ChatRequestBudgetInputs:
    """Complete pre-dispatch request budget inputs for one Chat Completions call."""

    text_input_bytes: int
    schema_input_bytes: int
    image_specs: tuple[ImageBudgetSpec, ...]
    billing_tier: str = "standard"

    @property
    def image_count(self) -> int:
        return len(self.image_specs)


def estimate_chat_request_budget_inputs(
    messages: list[dict[str, Any]],
    *,
    response_format: object = None,
    tools: object = None,
    functions: object = None,
    service_tier: object = None,
    n: object = None,
) -> ChatRequestBudgetInputs:
    """Measure text bytes, schema/tool bytes, billing tier, and exact image specs."""

    tier = _validate_billing_tier(service_tier)
    if n is not None and (type(n) is not int or n != 1):
        raise BudgetPricingError(f"Unsupported completion count n={n!r}; evals require n=1")

    text_bytes = 0
    image_specs: list[ImageBudgetSpec] = []
    if not isinstance(messages, list) or not messages:
        raise BudgetPricingError("messages must be a non-empty list")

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
                    image_obj = part.get("image_url")
                    if not isinstance(image_obj, dict):
                        raise BudgetPricingError("image_url content part must contain an image_url object")
                    detail = image_obj.get("detail")
                    if detail not in ALLOWED_VISION_DETAILS:
                        raise BudgetPricingError(
                            f"Vision image_url must explicitly pin detail to 'low' or 'high', got {detail!r}"
                        )
                    width, height = inspect_image_data_url(image_obj.get("url"))
                    image_specs.append(ImageBudgetSpec(width=width, height=height, detail=detail))
                else:
                    raise BudgetPricingError(f"Unsupported content part type: {part_type!r}")
        else:
            raise BudgetPricingError("Message content must be a string or content-part list")

    schema_bytes = (
        serialized_json_bytes(response_format, name="response_format")
        + serialized_json_bytes(tools, name="tools")
        + serialized_json_bytes(functions, name="functions")
    )
    return ChatRequestBudgetInputs(
        text_input_bytes=text_bytes,
        schema_input_bytes=schema_bytes,
        image_specs=tuple(image_specs),
        billing_tier=tier,
    )


def estimate_messages_budget_inputs(
    messages: list[dict[str, Any]],
    *,
    response_format: object = None,
) -> tuple[int, int]:
    """Compatibility helper returning total (text + schema) bytes and verified image count."""

    parsed = estimate_chat_request_budget_inputs(messages, response_format=response_format)
    return parsed.text_input_bytes + parsed.schema_input_bytes, parsed.image_count


def worst_case_model_call_microusd(
    model: str,
    *,
    text_input_bytes: int,
    max_output_tokens: int,
    schema_input_bytes: int = 0,
    image_count: int = 0,
    image_specs: Sequence[ImageBudgetSpec] | None = None,
    default_image_size: tuple[int, int] = DEFAULT_EVAL_IMAGE_SIZE,
    vision_detail: Literal["low", "high"] = "high",
    billing_tier: str | None = "standard",
    retries: int = 0,
    pricing: Mapping[str, Mapping[str, Any]] | None = None,
) -> int:
    """Compute a conservative worst-case reservation for a model or vision call."""

    text_bytes = _strict_non_negative_int(text_input_bytes, "text_input_bytes")
    schema_bytes = _strict_non_negative_int(schema_input_bytes, "schema_input_bytes")
    out_tokens = _strict_non_negative_int(max_output_tokens, "max_output_tokens")
    retry_count = _strict_non_negative_int(retries, "retries")

    if image_specs is not None:
        specs = tuple(image_specs)
        if image_count not in {0, len(specs)}:
            raise BudgetPricingError("image_count does not match len(image_specs)")
        images = len(specs)
    else:
        specs = None
        images = _strict_non_negative_int(image_count, "image_count")

    if not 1 <= out_tokens <= MAX_OUTPUT_TOKENS:
        raise BudgetPricingError(f"max_output_tokens must be between 1 and {MAX_OUTPUT_TOKENS}")
    if images > MAX_IMAGES_PER_CALL:
        raise BudgetPricingError(f"image_count must be <= {MAX_IMAGES_PER_CALL}")
    if retry_count > MAX_RETRIES_PER_CALL:
        raise BudgetPricingError(f"retries must be <= {MAX_RETRIES_PER_CALL}")

    kind: Literal["model", "vision"] = "vision" if images > 0 else "model"
    rates = resolve_model_pricing(
        model,
        kind=kind,
        billing_tier=billing_tier,
        pricing=pricing,
    )
    multiplier = rates["vision_patch_multiplier"]
    if specs is not None:
        image_tokens = sum(
            estimate_image_tokens(
                spec.width,
                spec.height,
                detail=spec.detail,
                model_multiplier=multiplier,
            )
            for spec in specs
        )
    elif images > 0:
        per_image_tokens = estimate_image_tokens(
            default_image_size[0],
            default_image_size[1],
            detail=vision_detail,
            model_multiplier=multiplier,
        )
        image_tokens = images * per_image_tokens
    else:
        image_tokens = 0

    input_tokens = text_bytes + schema_bytes + FRAMING_TOKENS + image_tokens
    if input_tokens > MAX_INPUT_TOKENS:
        raise BudgetPricingError(f"Worst-case input tokens ({input_tokens}) exceed model bound")

    is_long_context = input_tokens > LONG_CONTEXT_TOKENS
    input_rate = max(
        rates["input_per_million"],
        rates["cached_input_per_million"],
        rates["cache_write_per_million"],
    ) * (Decimal("2") if is_long_context else Decimal("1"))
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
    billing_tier: str | None = "standard",
    retries: int = 0,
    pricing: Mapping[str, Mapping[str, Any]] | None = None,
) -> int:
    """Compute worst-case transcription cost (rounded up to whole minutes, plus retries)."""

    if isinstance(audio_seconds, bool) or type(audio_seconds) not in {int, float}:
        raise BudgetPricingError("audio_seconds must be a finite positive number")
    if not math.isfinite(audio_seconds) or not 0 < audio_seconds <= MAX_AUDIO_SECONDS:
        raise BudgetPricingError(f"audio_seconds must be in (0, {MAX_AUDIO_SECONDS}]")
    retry_count = _strict_non_negative_int(retries, "retries")
    if retry_count > MAX_RETRIES_PER_CALL:
        raise BudgetPricingError(f"retries must be <= {MAX_RETRIES_PER_CALL}")

    rates = resolve_model_pricing(
        model,
        kind="transcription",
        billing_tier=billing_tier,
        pricing=pricing,
    )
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
    cache_write_input_tokens: int | None = None,
    billing_tier: str | None = "standard",
    pricing: Mapping[str, Mapping[str, Any]] | None = None,
) -> int:
    """Price completed model/vision token usage including cache writes; fail closed if invalid."""

    inp = _strict_non_negative_int(input_tokens, "input_tokens")
    out = _strict_non_negative_int(output_tokens, "output_tokens")
    cached_raw = (
        0
        if cached_input_tokens is None
        else _strict_non_negative_int(cached_input_tokens, "cached_input_tokens")
    )
    cache_write_raw = (
        0
        if cache_write_input_tokens is None
        else _strict_non_negative_int(cache_write_input_tokens, "cache_write_input_tokens")
    )
    if cached_raw + cache_write_raw > inp:
        raise BudgetPricingError(
            "cached_input_tokens + cache_write_input_tokens cannot exceed input_tokens"
        )
    uncached = inp - cached_raw - cache_write_raw

    rates = resolve_model_pricing(
        model,
        kind="model",
        billing_tier=billing_tier,
        pricing=pricing,
    )
    is_long_context = inp > LONG_CONTEXT_TOKENS
    input_multiplier = Decimal("2") if is_long_context else Decimal("1")
    output_multiplier = Decimal("1.5") if is_long_context else Decimal("1")

    cost = (
        Decimal(uncached) * rates["input_per_million"] * input_multiplier
        + Decimal(cached_raw) * rates["cached_input_per_million"] * input_multiplier
        + Decimal(cache_write_raw) * rates["cache_write_per_million"] * input_multiplier
        + Decimal(out) * rates["output_per_million"] * output_multiplier
    )
    return int(cost.to_integral_value(rounding=ROUND_CEILING))


def actual_transcription_call_microusd(
    model: str,
    *,
    audio_seconds: float | None,
    billing_tier: str | None = "standard",
    pricing: Mapping[str, Mapping[str, Any]] | None = None,
) -> int:
    """Price completed audio transcription on OpenAI's billed-second ceiling rule."""

    if isinstance(audio_seconds, bool) or type(audio_seconds) not in {int, float}:
        raise BudgetPricingError("audio_seconds must be a finite positive number")
    if not math.isfinite(audio_seconds) or not 0 < audio_seconds <= MAX_AUDIO_SECONDS:
        raise BudgetPricingError(f"audio_seconds must be in (0, {MAX_AUDIO_SECONDS}]")
    rates = resolve_model_pricing(
        model,
        kind="transcription",
        billing_tier=billing_tier,
        pricing=pricing,
    )
    billed_seconds = max(1, math.ceil(audio_seconds))
    cost = (
        Decimal(billed_seconds) * rates["audio_per_minute"] * Decimal(1_000_000) / Decimal(60)
    )
    return int(cost.to_integral_value(rounding=ROUND_CEILING))


@dataclass(frozen=True)
class CallBudgetSpec:
    """Description of one paid provider call (or bounded retry unit) before dispatch."""

    kind: Literal["model", "vision", "transcription"]
    model: str
    text_input_bytes: int = 0
    schema_input_bytes: int = 0
    max_output_tokens: int = 0
    image_count: int = 0
    image_specs: tuple[ImageBudgetSpec, ...] | None = None
    default_image_size: tuple[int, int] = DEFAULT_EVAL_IMAGE_SIZE
    vision_detail: Literal["low", "high"] = "high"
    billing_tier: str = "standard"
    audio_seconds: float | None = None
    retries: int = 0
    case_id: str | None = None

    def worst_case_microusd(
        self,
        pricing: Mapping[str, Mapping[str, Any]] | None = None,
    ) -> int:
        if self.kind == "transcription":
            if self.audio_seconds is None:
                raise BudgetPricingError("Transcription call requires audio_seconds")
            return worst_case_transcription_call_microusd(
                self.model,
                audio_seconds=self.audio_seconds,
                billing_tier=self.billing_tier,
                retries=self.retries,
                pricing=pricing,
            )
        effective_images = len(self.image_specs) if self.image_specs is not None else self.image_count
        if self.kind == "vision" and effective_images <= 0:
            raise BudgetPricingError("Vision call requires image_count > 0")
        return worst_case_model_call_microusd(
            self.model,
            text_input_bytes=self.text_input_bytes,
            schema_input_bytes=self.schema_input_bytes,
            max_output_tokens=self.max_output_tokens,
            image_count=effective_images,
            image_specs=self.image_specs,
            default_image_size=self.default_image_size,
            vision_detail=self.vision_detail,
            billing_tier=self.billing_tier,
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

    def to_record(
        self,
        *,
        run_id: str,
        remaining_before_microusd: int,
        halted: bool,
        dry_run: bool,
    ) -> dict[str, Any]:
        fits = (not halted) and (self.estimated_worst_case_microusd <= remaining_before_microusd)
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
            "halted": halted,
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
    """Current cumulative phase spend, halt state, and remaining headroom."""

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
    halted: bool = False
    halt_reason: str | None = None


class _CallLease:
    """Handle yielded by PhaseBudgetLedger.guarded_call for settling actual cost."""

    def __init__(
        self,
        ledger: PhaseBudgetLedger,
        reservation: ChargeReservation,
        pricing: Mapping[str, Mapping[str, Any]] | None,
    ) -> None:
        self._ledger = ledger
        self.reservation = reservation
        self._pricing = pricing
        self.settled = False
        self.actual_microusd: int | None = None

    def settle_actual(self, actual_microusd: int) -> int:
        if self.settled:
            raise BudgetRecordError("Charge was already settled")
        try:
            self._ledger.settle_call(self.reservation, actual_microusd=actual_microusd)
        except BudgetOverrunError:
            self.settled = True
            self.actual_microusd = actual_microusd
            raise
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
        cache_write_input_tokens: int | None = None,
        billing_tier: str | None = "standard",
    ) -> int:
        cost = actual_model_call_microusd(
            model,
            input_tokens=input_tokens,
            cached_input_tokens=cached_input_tokens,
            output_tokens=output_tokens,
            cache_write_input_tokens=cache_write_input_tokens,
            billing_tier=billing_tier,
            pricing=self._pricing,
        )
        return self.settle_actual(cost)

    def settle_transcription_usage(
        self,
        model: str,
        *,
        audio_seconds: float | None,
        billing_tier: str | None = "standard",
    ) -> int:
        cost = actual_transcription_call_microusd(
            model,
            audio_seconds=audio_seconds,
            billing_tier=billing_tier,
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
        self.path = (
            _resolve_absolute_ledger_path(path, source="budget ledger path")
            if path is not None
            else default_ledger_path()
        )
        self.hard_cap_microusd = hard_cap_microusd

    @property
    def _lock_path(self) -> Path:
        return self.path.with_name(f"{self.path.name}.lock")

    @contextmanager
    def _locked(self, *, create_parent: bool = False) -> Iterator[None]:
        try:
            if create_parent:
                self.path.parent.mkdir(parents=True, exist_ok=True)
            elif not self.path.parent.is_dir():
                raise BudgetRecordError(
                    f"Budget ledger directory does not exist at {self.path.parent}; "
                    "initialize the canonical ledger once with --init-ledger"
                )
            lock_fd = os.open(self._lock_path, os.O_CREAT | os.O_RDWR, 0o600)
        except BudgetRecordError:
            raise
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
            "halted": False,
            "halt_reason": None,
            "halted_at": None,
            "charge_count": 0,
            "settled_microusd": 0,
            "reserved_microusd": 0,
            "effective_committed_microusd": 0,
            "remaining_microusd": self.hard_cap_microusd,
            "runs": [],
            "charges": [],
        }

    def init_ledger(self) -> BudgetSnapshot:
        """Explicit one-time provisioning for the canonical phase ledger; refuses if one exists."""

        with self._locked(create_parent=True):
            if self.path.exists():
                raise BudgetRecordError(
                    f"Budget ledger already exists at {self.path}; refusing to reinitialize"
                )
            data = self._empty_ledger()
            return self._save_locked(data)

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

        halted = data.get("halted")
        if type(halted) is not bool:
            raise BudgetRecordError("Budget ledger halted flag must be a boolean")
        halt_reason = data.get("halt_reason")
        halted_at = data.get("halted_at")
        if halted:
            if not isinstance(halt_reason, str) or not halt_reason.strip():
                raise BudgetRecordError("Halted budget ledger must include a non-empty halt_reason")
            if not isinstance(halted_at, str) or not halted_at.strip():
                raise BudgetRecordError("Halted budget ledger must include halted_at")
        else:
            if halt_reason is not None or halted_at is not None:
                raise BudgetRecordError("Non-halted budget ledger must not carry halt metadata")

        for field_name in (
            "charge_count",
            "settled_microusd",
            "reserved_microusd",
            "effective_committed_microusd",
            "remaining_microusd",
        ):
            val = data.get(field_name)
            if type(val) is not int or val < 0:
                raise BudgetRecordError(f"Budget ledger {field_name} must be a non-negative integer")

        charges = data.get("charges")
        runs = data.get("runs")
        if not isinstance(charges, list) or not isinstance(runs, list):
            raise BudgetRecordError("Budget ledger charges and runs must be lists")

        seen_charge_ids: set[str] = set()
        recomputed_settled = 0
        recomputed_reserved = 0
        for charge in charges:
            if not isinstance(charge, dict):
                raise BudgetRecordError("Budget ledger charge entry must be an object")
            charge_id = charge.get("charge_id")
            if not isinstance(charge_id, str) or not charge_id.strip():
                raise BudgetRecordError("Charge entry must have a non-empty charge_id")
            if charge_id in seen_charge_ids:
                raise BudgetRecordError(f"Duplicate charge_id in budget ledger: {charge_id}")
            seen_charge_ids.add(charge_id)

            status = charge.get("status")
            if status not in _ALLOWED_STATUSES:
                raise BudgetRecordError(f"Invalid charge status: {status!r}")
            reserved = charge.get("reserved_microusd")
            if type(reserved) is not int or reserved <= 0:
                raise BudgetRecordError("Charge reserved_microusd must be a positive integer")
            actual = charge.get("actual_microusd")
            if status == "settled":
                if type(actual) is not int or actual < 0:
                    raise BudgetRecordError(
                        "Settled charge actual_microusd must be a non-negative integer"
                    )
                recomputed_settled += actual
            else:
                if actual is not None:
                    raise BudgetRecordError("Unsettled charge must not have actual_microusd")
                recomputed_reserved += reserved

        recomputed_effective = recomputed_settled + recomputed_reserved
        recomputed_remaining = max(0, stored_cap - recomputed_effective)

        if data["charge_count"] != len(charges):
            raise BudgetRecordError(
                "Budget ledger integrity mismatch: charge_count does not match charge records"
            )
        if data["settled_microusd"] != recomputed_settled:
            raise BudgetRecordError(
                "Budget ledger integrity mismatch: settled_microusd does not match charge records"
            )
        if data["reserved_microusd"] != recomputed_reserved:
            raise BudgetRecordError(
                "Budget ledger integrity mismatch: reserved_microusd does not match charge records"
            )
        if data["effective_committed_microusd"] != recomputed_effective:
            raise BudgetRecordError(
                "Budget ledger integrity mismatch: effective_committed_microusd does not match charge records"
            )
        if data["remaining_microusd"] != recomputed_remaining:
            raise BudgetRecordError(
                "Budget ledger integrity mismatch: remaining_microusd does not match charge records"
            )
        if recomputed_effective > stored_cap and not halted:
            raise BudgetRecordError(
                "Budget ledger integrity mismatch: committed spend exceeds cap without halt flag"
            )
        return data

    def _load_locked(self) -> dict[str, Any]:
        if not self.path.exists():
            raise BudgetRecordError(
                f"Budget ledger missing at {self.path}; initialize it once with --init-ledger "
                "before running evals"
            )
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
            halted=bool(data.get("halted", False)),
            halt_reason=data.get("halt_reason"),
        )

    def _save_locked(self, data: dict[str, Any]) -> BudgetSnapshot:
        snap = self._compute_snapshot(data)
        data["hard_cap_microusd"] = snap.hard_cap_microusd
        data["charge_count"] = len(data["charges"])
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
            _fsync_directory(self.path.parent)
        except OSError as exc:
            if tmp_path is not None:
                try:
                    tmp_path.unlink(missing_ok=True)
                except OSError:
                    pass
            raise BudgetRecordError(f"Could not persist budget ledger: {exc}") from exc
        return snap

    def snapshot(self) -> BudgetSnapshot:
        """Read current cumulative spend, active/unresolved reservations, halt state, and headroom."""

        with self._locked():
            data = self._load_locked()
            return self._compute_snapshot(data)

    def halt_phase(self, reason: str) -> BudgetSnapshot:
        """Durably halt the entire phase budget ledger after an accounting surprise."""

        with self._locked():
            data = self._load_locked()
            now = _utc_now()
            data["halted"] = True
            data["halt_reason"] = (reason or "accounting_halt")[:500]
            data["halted_at"] = data.get("halted_at") or now
            return self._save_locked(data)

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
            if not dry_run and data["halted"]:
                raise BudgetHaltedError(
                    f"Phase budget ledger is halted ({data['halt_reason']}); refusing to start paid run."
                )
            snap = self._compute_snapshot(data)
            record = estimate.to_record(
                run_id=resolved_run_id,
                remaining_before_microusd=snap.remaining_microusd,
                halted=snap.halted,
                dry_run=dry_run,
            )
            data["runs"].append(record)
            self._save_locked(data)
            return record

    def require_estimate_fits_headroom(self, estimate_record: dict[str, Any]) -> None:
        """Stop before any paid call if the phase is halted or the estimate exceeds headroom."""

        if estimate_record.get("halted"):
            raise BudgetHaltedError(
                "Phase budget ledger is halted; refusing to start paid run."
            )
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
        pricing: Mapping[str, Mapping[str, Any]] | None = None,
    ) -> ChargeReservation:
        """Durably reserve worst-case cost before a provider call or fail closed."""

        reserved_microusd = spec.worst_case_microusd(pricing=pricing)
        with self._locked():
            data = self._load_locked()
            if data["halted"]:
                raise BudgetHaltedError(
                    f"Refusing {spec.kind} call ({spec.model}): phase budget ledger is halted "
                    f"({data['halt_reason']})."
                )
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
            effective_images = (
                len(spec.image_specs) if spec.image_specs is not None else spec.image_count
            )
            data["charges"].append(
                {
                    "charge_id": charge_id,
                    "run_id": run_id,
                    "entry_point": entry_point,
                    "case_id": spec.case_id,
                    "kind": spec.kind,
                    "model": spec.model,
                    "billing_tier": spec.billing_tier,
                    "status": "reserved",
                    "reserved_microusd": reserved_microusd,
                    "actual_microusd": None,
                    "attempts_reserved": 1 + spec.retries,
                    "frame_count": effective_images,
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
        """Replace a pre-call reservation with exact observed billable cost; halt on any overrun."""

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

            now = _utc_now()
            if type(actual_microusd) is not int or actual_microusd < 0:
                target["status"] = "unresolved"
                target["error_code"] = "invalid_actual_cost"
                target["updated_at"] = now
                data["halted"] = True
                data["halt_reason"] = f"Invalid actual cost for charge {reservation.charge_id}"
                data["halted_at"] = data.get("halted_at") or now
                self._save_locked(data)
                raise BudgetPricingError("actual_microusd must be a non-negative integer")

            reserved_microusd = target["reserved_microusd"]
            target["status"] = "settled"
            target["actual_microusd"] = actual_microusd
            target["updated_at"] = now
            snap_after = self._compute_snapshot(data)

            over_reservation = actual_microusd > reserved_microusd
            over_cap = snap_after.effective_committed_microusd > snap_after.hard_cap_microusd
            if over_reservation or over_cap:
                target["error_code"] = "reservation_overrun" if over_reservation else "cap_overrun"
                reason = (
                    f"Charge {reservation.charge_id} settled at {format_usd(actual_microusd)}, "
                    f"exceeding reservation {format_usd(reserved_microusd)} "
                    f"(committed {format_usd(snap_after.effective_committed_microusd)} / "
                    f"cap {format_usd(snap_after.hard_cap_microusd)})"
                )
                data["halted"] = True
                data["halt_reason"] = reason
                data["halted_at"] = data.get("halted_at") or now
                self._save_locked(data)
                raise BudgetOverrunError(reason)

            target["error_code"] = None
            snap_saved = self._save_locked(data)
            if data["halted"]:
                raise BudgetHaltedError(
                    f"Phase budget ledger is halted ({data['halt_reason']})"
                )
            return snap_saved

    def mark_unresolved(
        self,
        reservation: ChargeReservation,
        *,
        error_code: str,
        halt_reason: str | None = None,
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
            now = _utc_now()
            if target.get("status") == "reserved":
                target["status"] = "unresolved"
                target["error_code"] = (error_code or "unresolved")[:64]
                target["updated_at"] = now
            if halt_reason:
                data["halted"] = True
                data["halt_reason"] = halt_reason[:500]
                data["halted_at"] = data.get("halted_at") or now
            return self._save_locked(data)

    @asynccontextmanager
    async def guarded_call(
        self,
        spec: CallBudgetSpec,
        *,
        run_id: str,
        entry_point: str,
        pricing: Mapping[str, Mapping[str, Any]] | None = None,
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
                halt_reason = (
                    str(exc)
                    if isinstance(exc, (BudgetPricingError, BudgetHaltedError))
                    else None
                )
                try:
                    self.mark_unresolved(
                        reservation,
                        error_code=type(exc).__name__,
                        halt_reason=halt_reason,
                    )
                except BudgetRecordError:
                    if not isinstance(exc, BudgetRecordError):
                        raise
            raise
        if not lease.settled:
            reason = f"Provider call {reservation.charge_id} exited without settling actual cost"
            self.mark_unresolved(
                reservation,
                error_code="unsettled_charge",
                halt_reason=reason,
            )
            raise BudgetPricingError(reason)


def _cli() -> None:
    parser = argparse.ArgumentParser(description="Manage the canonical Recipes Phase 2 eval budget ledger.")
    parser.add_argument(
        "--init-ledger",
        action="store_true",
        help="Initialize the canonical phase budget ledger once (refuses if it already exists).",
    )
    parser.add_argument(
        "--status",
        action="store_true",
        help="Print current cumulative spend, reservations, halt state, and remaining headroom.",
    )
    parser.add_argument(
        "--hard-cap-microusd",
        type=int,
        default=PHASE_HARD_CAP_MICROUSD,
    )
    args = parser.parse_args()
    ledger = PhaseBudgetLedger(hard_cap_microusd=args.hard_cap_microusd)
    if args.init_ledger:
        snap = ledger.init_ledger()
        print(
            f"Initialized canonical phase budget ledger at {snap.ledger_path} "
            f"(hard_cap={format_usd(snap.hard_cap_microusd)})"
        )
        return
    snap = ledger.snapshot()
    print(
        f"Phase budget [{snap.ledger_path}]: cap={format_usd(snap.hard_cap_microusd)} "
        f"settled={format_usd(snap.settled_microusd)} reserved={format_usd(snap.reserved_microusd)} "
        f"remaining={format_usd(snap.remaining_microusd)} halted={snap.halted}"
    )


if __name__ == "__main__":
    _cli()

"""Cumulative $20 phase-wide hard cap and reservation ledger for Recipes Phase 2 evals.

Every phase-2 evaluation entry point shares one hard-coded canonical, lock-protected,
atomically persisted ledger under ``~/.local/state/hafa-recipes/`` (never overridable
through environment variables or CLI flags for paid runs; tests inject a path strictly
via the test-only ``_test_ledger_path`` constructor argument).

Three durable files live side-by-side in the state directory:
1. ``recipes-p2-eval-budget.json`` — the cumulative ledger of runs, charges, and any
   audited cap adjustments.
2. ``recipes-p2-eval-budget.json.provisioned.json`` — a write-once provisioning record
   (phase id, created_at, initial cap, initial checksum) created with ``O_CREAT | O_EXCL``.
   Once it exists, ``--init-ledger`` refuses to run again even if the ledger is missing or
   renamed, and the record is never modified in place.
3. ``recipes-p2-eval-budget.json.control.json`` — a durable checksum chain, provisioning
   record hash, halt flag, and cross-process in-flight barrier. Every reservation writes an
   in-flight entry before provider dispatch and clears it only on durable
   settlement/unresolved completion.

Audited cap raises (never lowering or resetting):
An existing provisioned ledger's cap may be raised up to ``PHASE_HARD_CAP_MICROUSD`` via
``PhaseBudgetLedger.raise_cap(...)`` or ``python -m evals.phase_budget raise-cap``. Raises
keep ``.provisioned.json``, the hash chain, and all settled/reserved charges intact while
recording ``old_cap_microusd``, ``new_cap_microusd``, ``raised_at``, ``reason``, and
``sequence`` in ``cap_adjustments``.

Before raising, stop every phase-2 eval process and update every worktree that uses the
canonical ledger to code that knows the new cap. Older code rejects the raised persisted
cap and halts the shared control record, even from ``--status``, so only updated code may
open the ledger after a raise.

Legacy ledgers created before ``provision_sha256`` existed acquire that pin on their first
successful save after this change. The pin uses the provisioning bytes validated by that
same load (format, phase, cap and ledger path), so it trusts the provisioning record as it
exists at that moment; tampering after the pin is detected and fails closed.

Manual reconciliation (never automatic reset):
If the ledger is missing/replaced while a provisioning record exists, if a checksum/phase
mismatch is detected, if a leftover in-flight entry remains after a crash or failed write,
or if the phase is halted, all paid dispatches fail closed. To reconcile manually:
1. Inspect ``recipes-p2-eval-budget.json.provisioned.json``, ``*.control.json``, and any
   remaining ledger copy alongside the provider billing dashboard for the same time window.
2. Account for all billed and unresolved spend against the $20 phase cap.
3. Never delete, move or archive the canonical ledger, provisioning or control files:
   re-initializing after removing them would restore the full $20 and lose recorded spend.
4. A reconciled stop is terminal for paid phase-2 runs. There is no supported resume
   path that preserves cumulative spend, so paid evals for this phase end there unless a
   future reviewed tool carries the reconciled cumulative spend forward.
"""

from __future__ import annotations

import argparse
import base64
import binascii
import fcntl
import hashlib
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
LEDGER_SCHEMA_VERSION = 3
PROVISION_SCHEMA_VERSION = 1
CONTROL_SCHEMA_VERSION = 1
PHASE_HARD_CAP_MICROUSD = 20_000_000  # $20.00 hard cap across all phase-2 eval runs
LEDGER_FILENAME = "recipes-p2-eval-budget.json"
LEDGER_ENV_VAR = "RECIPES_PHASE2_BUDGET_PATH"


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


class _PostReplaceFsyncError(BudgetRecordError):
    """Internal signal that os.replace published a file before its directory fsync failed."""


class BudgetReconciliationError(BudgetHaltedError, BudgetRecordError):
    """Raised when durable budget state is missing, replaced, tampered, or still in-flight."""


class BudgetModelMismatchError(BudgetHaltedError, BudgetPricingError):
    """Raised when the provider's served model or billing tier does not match the reserved route."""


def _os_home_dir() -> Path:
    """Resolve the OS user home directory without honoring HOME overrides on POSIX."""

    try:
        import pwd
    except ImportError:
        return Path.home()
    try:
        pw_dir = pwd.getpwuid(os.getuid()).pw_dir
    except Exception as exc:
        raise BudgetRecordError(
            f"Could not resolve OS home directory for uid {os.getuid()}: {exc}"
        ) from exc
    if not isinstance(pw_dir, str) or not pw_dir.strip():
        raise BudgetRecordError(
            f"OS account entry for uid {os.getuid()} returned an empty home directory"
        )
    return Path(pw_dir)


def _canonicalize_ledger_path(candidate: Path) -> Path:
    """Resolve parent directories without following a symlink on the ledger leaf itself."""

    return candidate.parent.resolve(strict=False) / candidate.name


def default_ledger_path() -> Path:
    """Return the single hard-coded canonical phase-2 ledger path across all worktrees."""

    return _canonicalize_ledger_path(_os_home_dir() / ".local" / "state" / "hafa-recipes" / LEDGER_FILENAME)


DEFAULT_LEDGER_PATH = default_ledger_path()
DEFAULT_STATE_DIR = DEFAULT_LEDGER_PATH.parent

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

# Explicit map of documented model aliases -> canonical destination model IDs.
# Dated snapshots (`<canonical>-YYYY-MM-DD`) also normalize explicitly to `<canonical>`.
DOCUMENTED_MODEL_ALIASES: dict[str, tuple[str, ...]] = {}

_DATE_SNAPSHOT_SUFFIX = re.compile(r"-[0-9]{4}-[0-9]{2}-[0-9]{2}$")


def _strip_snapshot(model: str) -> str:
    """Strip a dated snapshot suffix only when it is a real past calendar date.

    Malformed or future dates (for example ``-9999-99-99``) stay attached, so the
    identifier matches no pricing entry or reserved route and the call is refused.
    """

    match = _DATE_SNAPSHOT_SUFFIX.search(model)
    if not match:
        return model
    try:
        snapshot = datetime.strptime(match.group(0)[1:], "%Y-%m-%d").replace(tzinfo=timezone.utc)
    except ValueError:
        return model
    if snapshot > datetime.now(timezone.utc):
        return model
    return model[: match.start()]
_DATA_IMAGE_URL_PATTERN = re.compile(r"^data:image/[a-zA-Z0-9.+-]+;base64,(.+)$", re.DOTALL)
_SHA256_HEX_RE = re.compile(r"^[0-9a-f]{64}$")
_ALLOWED_KINDS = frozenset({"model", "vision", "transcription"})
_ALLOWED_STATUSES = frozenset({"reserved", "settled", "unresolved"})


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
    return _canonicalize_ledger_path(candidate)


def assert_safe_report_output_path(
    output_path: Path,
    ledger: PhaseBudgetLedger | None = None,
) -> Path:
    """Refuse CLI report paths that target the canonical state directory or ledger/control files."""

    resolved = Path(output_path).expanduser().resolve(strict=False)
    canonical_dir = default_ledger_path().parent.resolve(strict=False)
    if resolved == canonical_dir or canonical_dir in resolved.parents:
        raise BudgetRecordError(
            f"Refusing to write report inside protected phase budget state directory ({canonical_dir})"
        )
    protected: list[Path] = []
    if ledger is not None:
        protected.extend(ledger.protected_paths())
    else:
        canon = default_ledger_path()
        protected.extend(
            (
                canon,
                canon.with_name(f"{canon.name}.lock"),
                canon.with_name(f"{canon.name}.provisioned.json"),
                canon.with_name(f"{canon.name}.control.json"),
            )
        )
    for target in protected:
        resolved_target = target.resolve(strict=False)
        if resolved == resolved_target:
            raise BudgetRecordError(
                f"Refusing to write report over protected budget path ({resolved_target})"
            )
    if ledger is not None:
        ledger_parent = ledger.path.parent.resolve(strict=False)
        if resolved.parent == ledger_parent and resolved.name.startswith(f"{ledger.path.name}"):
            raise BudgetRecordError(
                f"Refusing to write report to budget control namespace ({resolved})"
            )
    return resolved


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _fsync_directory(directory: Path) -> None:
    dir_fd = os.open(directory, os.O_RDONLY)
    try:
        os.fsync(dir_fd)
    finally:
        os.close(dir_fd)


def _mkdir_parents_durable(directory: Path) -> None:
    """Create missing directories and fsync each newly created directory's parent."""

    missing: list[Path] = []
    current = directory
    while not current.exists():
        missing.append(current)
        parent = current.parent
        if parent == current:
            break
        current = parent
    for path_to_create in reversed(missing):
        path_to_create.mkdir(exist_ok=True)
        _fsync_directory(path_to_create.parent)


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


def alias_destinations(
    model: str,
    *,
    aliases: Mapping[str, tuple[str, ...] | str] | None = None,
) -> tuple[str, ...]:
    """Resolve a model or documented alias to its canonical destination model IDs."""

    if type(model) is not str or not model.strip():
        raise BudgetPricingError("Model name must be a non-empty string")
    cleaned = model.strip()
    alias_table = DOCUMENTED_MODEL_ALIASES if aliases is None else aliases
    if cleaned in alias_table:
        raw_targets = alias_table[cleaned]
        targets = (raw_targets,) if isinstance(raw_targets, str) else tuple(raw_targets)
        normalized_targets: list[str] = []
        for target in targets:
            if type(target) is not str or not target.strip():
                raise BudgetPricingError(f"Invalid alias destination for {cleaned!r}")
            normalized_targets.append(_strip_snapshot(target.strip()))
        if not normalized_targets:
            raise BudgetPricingError(f"Alias {cleaned!r} has no destinations")
        return tuple(dict.fromkeys(normalized_targets))
    stripped = _strip_snapshot(cleaned)
    if not stripped:
        raise BudgetPricingError(f"Invalid model identifier: {model!r}")
    if stripped in alias_table:
        return alias_destinations(stripped, aliases=alias_table)
    return (stripped,)


def normalize_model_identity(
    model: object,
    *,
    aliases: Mapping[str, tuple[str, ...] | str] | None = None,
) -> str:
    """Normalize a concrete or dated-snapshot served model ID to a single canonical identity."""

    if type(model) is not str or not model.strip():
        raise BudgetPricingError("Served model name must be a non-empty string")
    destinations = alias_destinations(model, aliases=aliases)
    if len(destinations) != 1:
        raise BudgetPricingError(
            f"Served model {model!r} maps to multiple ambiguous destinations: {destinations}"
        )
    return destinations[0]


def verify_served_route(
    reserved_model: str,
    reserved_tier: str | None,
    *,
    reported_model: object,
    reported_tier: object,
    aliases: Mapping[str, tuple[str, ...] | str] | None = None,
) -> tuple[str, str]:
    """Verify the provider's returned model and billing tier match the reserved route."""

    expected_tier = _validate_billing_tier(reserved_tier)
    try:
        served_tier = _validate_billing_tier(reported_tier)
    except BudgetPricingError as exc:
        raise BudgetModelMismatchError(
            f"Served billing tier {reported_tier!r} does not match reserved tier {expected_tier!r}"
        ) from exc
    if served_tier != expected_tier:
        raise BudgetModelMismatchError(
            f"Served billing tier {served_tier!r} does not match reserved tier {expected_tier!r}"
        )

    if type(reported_model) is not str or not reported_model.strip():
        raise BudgetModelMismatchError(
            f"Provider response omitted served model for reserved route {reserved_model!r}"
        )

    reserved_clean = reserved_model.strip()
    reported_clean = reported_model.strip()
    alias_table = DOCUMENTED_MODEL_ALIASES if aliases is None else aliases

    # If the caller explicitly pinned a dated snapshot, require that exact snapshot back.
    if _DATE_SNAPSHOT_SUFFIX.search(reserved_clean) and reserved_clean not in alias_table:
        if reported_clean != reserved_clean:
            raise BudgetModelMismatchError(
                f"Served model {reported_clean!r} does not match pinned snapshot {reserved_clean!r}"
            )
        return _strip_snapshot(reported_clean), served_tier

    allowed_destinations = set(alias_destinations(reserved_clean, aliases=alias_table))
    served_destinations = set(alias_destinations(reported_clean, aliases=alias_table))
    if len(served_destinations) != 1 or not served_destinations.issubset(allowed_destinations):
        raise BudgetModelMismatchError(
            f"Served model {reported_clean!r} does not match reserved route {reserved_clean!r} "
            f"(allowed: {sorted(allowed_destinations)})"
        )
    served_canonical = next(iter(served_destinations))
    return served_canonical, served_tier


def _lookup_pricing_entry(
    model: str,
    table: Mapping[str, Mapping[str, Any]],
) -> tuple[str, Mapping[str, Any]] | None:
    if model in table:
        return model, table[model]
    stripped = _strip_snapshot(model)
    if stripped != model and stripped in table:
        return stripped, table[stripped]
    return None


def _resolve_single_model_pricing(
    normalized: str,
    *,
    kind: Literal["model", "vision", "transcription"],
    pricing: Mapping[str, Mapping[str, Any]] | None = None,
) -> dict[str, Decimal]:
    source_table = pricing if pricing is not None else _configured_model_pricing()
    exact_configured = source_table.get(normalized)
    stripped = _strip_snapshot(normalized)
    family_configured = source_table.get(stripped) if stripped != normalized else None
    floor_match = _lookup_pricing_entry(normalized, DEFAULT_MODEL_PRICING)

    if pricing is None and floor_match is None:
        raise BudgetPricingError(
            f"Model {normalized!r} is not in the supported phase-2 pricing catalog"
        )
    if (
        exact_configured is None
        and family_configured is None
        and (pricing is not None or floor_match is None)
    ):
        raise BudgetPricingError(f"Model {normalized!r} has no configured pricing")

    configured_entries = [entry for entry in (exact_configured, family_configured) if entry is not None]
    if stripped == normalized:
        # A family-model request can be served by any dated snapshot of that family, and
        # settlement prices the served snapshot, so reserve against the highest of them.
        configured_entries.extend(
            entry
            for key, entry in source_table.items()
            if key != normalized and _strip_snapshot(key) == normalized and isinstance(entry, Mapping)
        )
    floor = floor_match[1] if floor_match is not None else {}

    for entry in configured_entries:
        if "billing_tier" in entry:
            _validate_billing_tier(entry["billing_tier"])

    if kind == "transcription":
        if not any("audio_per_minute" in entry for entry in (*configured_entries, floor)):
            raise BudgetPricingError(f"Transcription model {normalized!r} has no audio_per_minute rate")
        rates: list[Decimal] = []
        for entry in (*configured_entries, floor):
            if "audio_per_minute" in entry:
                rates.append(_strict_positive_decimal(entry["audio_per_minute"], "audio_per_minute"))
        return {"audio_per_minute": max(rates)}

    if not any(
        {"input_per_million", "output_per_million"} <= entry.keys()
        for entry in (*configured_entries, floor)
    ):
        raise BudgetPricingError(f"Model {normalized!r} is missing required token rates")

    input_candidates: list[Decimal] = []
    output_candidates: list[Decimal] = []
    cached_candidates: list[Decimal] = []
    cache_write_candidates: list[Decimal] = []
    vision_multiplier_candidates: list[Decimal] = []

    for table_entry in (*configured_entries, floor):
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


def resolve_model_pricing(
    model: str,
    *,
    kind: Literal["model", "vision", "transcription"],
    billing_tier: str | None = "standard",
    pricing: Mapping[str, Mapping[str, Any]] | None = None,
) -> dict[str, Decimal]:
    """Resolve pricing rates for a model or documented alias (max across alias destinations)."""

    if type(model) is not str or not model.strip():
        raise BudgetPricingError("Model name must be a non-empty string")
    if kind not in _ALLOWED_KINDS:
        raise BudgetPricingError(f"Unsupported budget call kind: {kind!r}")
    _validate_billing_tier(billing_tier)

    cleaned = model.strip()
    destinations = alias_destinations(cleaned)
    lookup_targets = (
        (cleaned,)
        if len(destinations) == 1
        and cleaned != destinations[0]
        and cleaned not in DOCUMENTED_MODEL_ALIASES
        else destinations
    )
    resolved_list = [
        _resolve_single_model_pricing(dest, kind=kind, pricing=pricing) for dest in lookup_targets
    ]
    if len(resolved_list) == 1:
        return resolved_list[0]
    if kind == "transcription":
        return {"audio_per_minute": max(r["audio_per_minute"] for r in resolved_list)}
    return {
        "input_per_million": max(r["input_per_million"] for r in resolved_list),
        "cached_input_per_million": max(r["cached_input_per_million"] for r in resolved_list),
        "cache_write_per_million": max(r["cache_write_per_million"] for r in resolved_list),
        "output_per_million": max(r["output_per_million"] for r in resolved_list),
        "vision_patch_multiplier": max(r["vision_patch_multiplier"] for r in resolved_list),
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
    """Current cumulative phase spend, halt state, in-flight barrier, and remaining headroom."""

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
    in_flight_reservations: int = 0
    reconciliation_required: bool = False
    phase_id: str | None = None
    cap_adjustments_count: int = 0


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
        model: object,
        *,
        input_tokens: int | None,
        cached_input_tokens: int | None,
        output_tokens: int | None,
        cache_write_input_tokens: int | None = None,
        billing_tier: object = None,
    ) -> int:
        if self.settled:
            raise BudgetRecordError("Charge was already settled")
        try:
            cost = self._ledger.settle_model_call(
                self.reservation,
                reported_model=model,
                input_tokens=input_tokens,
                cached_input_tokens=cached_input_tokens,
                output_tokens=output_tokens,
                cache_write_input_tokens=cache_write_input_tokens,
                reported_tier=billing_tier,
                pricing=self._pricing,
            )
        except BudgetModelMismatchError:
            self.settled = True
            self.actual_microusd = self.reservation.reserved_microusd
            raise
        except BudgetOverrunError:
            self.settled = True
            raise
        except BudgetPricingError:
            self.settled = True
            raise
        self.settled = True
        self.actual_microusd = cost
        return cost

    def settle_transcription_usage(
        self,
        model: object,
        *,
        audio_seconds: float | None,
        billing_tier: object = None,
    ) -> int:
        if self.settled:
            raise BudgetRecordError("Charge was already settled")
        try:
            cost = self._ledger.settle_transcription_call(
                self.reservation,
                reported_model=model,
                audio_seconds=audio_seconds,
                reported_tier=billing_tier,
                pricing=self._pricing,
            )
        except BudgetModelMismatchError:
            self.settled = True
            self.actual_microusd = self.reservation.reserved_microusd
            raise
        except BudgetOverrunError:
            self.settled = True
            raise
        except BudgetPricingError:
            self.settled = True
            raise
        self.settled = True
        self.actual_microusd = cost
        return cost


class PhaseBudgetLedger:
    """Lock-protected cumulative spend, provisioning record, and cross-process barrier."""

    def __init__(
        self,
        *,
        hard_cap_microusd: int = PHASE_HARD_CAP_MICROUSD,
        _test_ledger_path: Path | None = None,
    ) -> None:
        if type(hard_cap_microusd) is not int or not 1 <= hard_cap_microusd <= PHASE_HARD_CAP_MICROUSD:
            raise ValueError(
                f"hard_cap_microusd must be an integer in [1, {PHASE_HARD_CAP_MICROUSD}]"
            )
        if _test_ledger_path is not None:
            self.path = _resolve_absolute_ledger_path(
                _test_ledger_path, source="_test_ledger_path"
            )
        else:
            if os.environ.get(LEDGER_ENV_VAR, "").strip():
                raise BudgetRecordError(
                    f"{LEDGER_ENV_VAR} is not allowed; paid evals always use the single canonical "
                    f"phase ledger at {default_ledger_path()}"
                )
            self.path = default_ledger_path()
        self.hard_cap_microusd = hard_cap_microusd

    @property
    def _lock_path(self) -> Path:
        return self.path.with_name(f"{self.path.name}.lock")

    @property
    def _provision_path(self) -> Path:
        return self.path.with_name(f"{self.path.name}.provisioned.json")

    @property
    def _control_path(self) -> Path:
        return self.path.with_name(f"{self.path.name}.control.json")

    def protected_paths(self) -> tuple[Path, ...]:
        """Return every ledger and control path that reports must never target."""

        return (self.path, self._lock_path, self._provision_path, self._control_path)

    @contextmanager
    def _locked(self, *, create_parent: bool = False) -> Iterator[None]:
        try:
            if create_parent:
                _mkdir_parents_durable(self.path.parent)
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

    def _atomic_write_text(
        self,
        target: Path,
        payload: str,
        *,
        fsync_parent: bool = True,
    ) -> None:
        tmp_path: Path | None = None
        try:
            with tempfile.NamedTemporaryFile(
                mode="w",
                encoding="utf-8",
                dir=target.parent,
                prefix=f".{target.name}.",
                suffix=".tmp",
                delete=False,
            ) as tmp:
                tmp_path = Path(tmp.name)
                tmp.write(payload)
                tmp.flush()
                os.fsync(tmp.fileno())
            os.replace(tmp_path, target)
            tmp_path = None
        except OSError as exc:
            if tmp_path is not None:
                try:
                    tmp_path.unlink(missing_ok=True)
                except OSError:
                    pass
            raise BudgetRecordError(f"Could not persist budget file {target.name}: {exc}") from exc
        if fsync_parent:
            try:
                _fsync_directory(target.parent)
            except OSError as exc:
                raise _PostReplaceFsyncError(
                    f"Could not fsync directory for budget file {target.name}: {exc}"
                ) from exc

    def _write_once_json(self, target: Path, obj: dict[str, Any]) -> str:
        payload = (json.dumps(obj, indent=2, sort_keys=True) + "\n").encode("utf-8")
        try:
            fd = os.open(target, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o444)
        except FileExistsError as exc:
            raise BudgetRecordError(
                f"Durable provisioning record already exists at {target}; refusing to reinitialize. "
                "Perform explicit manual reconciliation before starting a new phase."
            ) from exc
        except OSError as exc:
            raise BudgetRecordError(f"Could not create provisioning record: {exc}") from exc
        try:
            view = memoryview(payload)
            written = 0
            while written < len(view):
                chunk = os.write(fd, view[written:])
                if chunk <= 0:
                    raise OSError("Short write while creating provisioning record")
                written += chunk
            os.fsync(fd)
        except OSError as exc:
            raise BudgetRecordError(f"Could not write provisioning record: {exc}") from exc
        finally:
            os.close(fd)
        try:
            _fsync_directory(target.parent)
        except OSError as exc:
            raise BudgetRecordError(f"Could not fsync provisioning directory: {exc}") from exc
        return hashlib.sha256(payload).hexdigest()

    def _empty_ledger(self, *, phase_id: str, created_at: str) -> dict[str, Any]:
        return {
            "schema_version": LEDGER_SCHEMA_VERSION,
            "phase": PHASE_NAME,
            "phase_id": phase_id,
            "created_at": created_at,
            "sequence": 0,
            "hard_cap_microusd": self.hard_cap_microusd,
            "halted": False,
            "halt_reason": None,
            "halted_at": None,
            "charge_count": 0,
            "settled_microusd": 0,
            "reserved_microusd": 0,
            "effective_committed_microusd": 0,
            "remaining_microusd": self.hard_cap_microusd,
            "cap_adjustments": [],
            "runs": [],
            "charges": [],
        }

    def init_ledger(self) -> BudgetSnapshot:
        """Explicit one-time provisioning for the canonical phase ledger; refuses once provisioned."""

        with self._locked(create_parent=True):
            for existing in (self._provision_path, self.path, self._control_path):
                if existing.exists() or existing.is_symlink():
                    raise BudgetRecordError(
                        f"Budget state already exists at {existing}; refusing to reinitialize. "
                        "If the ledger was renamed or removed, perform explicit manual "
                        "reconciliation against provider billing."
                    )
            phase_id = uuid4().hex
            created_at = _utc_now()
            data = self._empty_ledger(phase_id=phase_id, created_at=created_at)
            ledger_payload = json.dumps(data, indent=2, sort_keys=True) + "\n"
            ledger_sha256 = hashlib.sha256(ledger_payload.encode("utf-8")).hexdigest()

            provision_record = {
                "schema_version": PROVISION_SCHEMA_VERSION,
                "phase": PHASE_NAME,
                "phase_id": phase_id,
                "ledger_path": str(self.path),
                "hard_cap_microusd": self.hard_cap_microusd,
                "created_at": created_at,
                "initial_ledger_sha256": ledger_sha256,
            }
            prov_sha256 = self._write_once_json(self._provision_path, provision_record)
            self._atomic_write_text(self.path, ledger_payload)
            control = {
                "schema_version": CONTROL_SCHEMA_VERSION,
                "phase": PHASE_NAME,
                "phase_id": phase_id,
                "created_at": created_at,
                "sequence": 0,
                "charge_count": 0,
                "ledger_sha256": ledger_sha256,
                "prev_ledger_sha256": None,
                "provision_sha256": prov_sha256,
                "halted": False,
                "halt_reason": None,
                "halted_at": None,
                "in_flight": {},
            }
            try:
                self._atomic_write_text(
                    self._control_path,
                    json.dumps(control, indent=2, sort_keys=True) + "\n",
                )
            except _PostReplaceFsyncError:
                halted_control = {
                    **control,
                    "halted": True,
                    "halt_reason": "Control directory fsync failed during ledger initialization",
                    "halted_at": _utc_now(),
                }
                try:
                    self._atomic_write_text(
                        self._control_path,
                        json.dumps(halted_control, indent=2, sort_keys=True) + "\n",
                        fsync_parent=False,
                    )
                except BudgetRecordError:
                    pass
                raise
            return self._compute_snapshot(data, control)

    def _validate_provision(self, prov: object) -> dict[str, Any]:
        if not isinstance(prov, dict):
            raise BudgetReconciliationError("Provisioning record root must be a JSON object")
        if prov.get("schema_version") != PROVISION_SCHEMA_VERSION:
            raise BudgetReconciliationError("Unsupported provisioning record schema_version")
        if prov.get("phase") != PHASE_NAME:
            raise BudgetReconciliationError("Provisioning record phase mismatch")
        phase_id = prov.get("phase_id")
        if not isinstance(phase_id, str) or not phase_id.strip():
            raise BudgetReconciliationError("Provisioning record missing phase_id")
        ledger_path = prov.get("ledger_path")
        if not isinstance(ledger_path, str) or not ledger_path.strip() or not Path(ledger_path).is_absolute():
            raise BudgetReconciliationError("Provisioning record ledger_path is invalid")
        stored_cap = prov.get("hard_cap_microusd")
        if type(stored_cap) is not int or not 1 <= stored_cap <= PHASE_HARD_CAP_MICROUSD:
            raise BudgetReconciliationError("Provisioning record hard_cap_microusd is invalid")
        created_at = prov.get("created_at")
        if not isinstance(created_at, str) or not created_at.strip():
            raise BudgetReconciliationError("Provisioning record missing created_at")
        initial_sha = prov.get("initial_ledger_sha256")
        if not isinstance(initial_sha, str) or not _SHA256_HEX_RE.fullmatch(initial_sha):
            raise BudgetReconciliationError("Provisioning record initial_ledger_sha256 is invalid")
        return prov

    def _validate_control(self, control: object, *, expected_phase_id: str) -> dict[str, Any]:
        if not isinstance(control, dict):
            raise BudgetReconciliationError("Budget control record root must be a JSON object")
        if control.get("schema_version") != CONTROL_SCHEMA_VERSION:
            raise BudgetReconciliationError("Unsupported budget control schema_version")
        if control.get("phase") != PHASE_NAME:
            raise BudgetReconciliationError("Budget control record phase mismatch")
        if control.get("phase_id") != expected_phase_id:
            raise BudgetReconciliationError(
                "Budget control record phase_id mismatch; explicit manual reconciliation required"
            )
        created_at = control.get("created_at")
        if not isinstance(created_at, str) or not created_at.strip():
            raise BudgetReconciliationError("Budget control record missing created_at")
        for field_name in ("sequence", "charge_count"):
            val = control.get(field_name)
            if type(val) is not int or val < 0:
                raise BudgetReconciliationError(
                    f"Budget control {field_name} must be a non-negative integer"
                )
        ledger_sha = control.get("ledger_sha256")
        if not isinstance(ledger_sha, str) or not _SHA256_HEX_RE.fullmatch(ledger_sha):
            raise BudgetReconciliationError("Budget control ledger_sha256 is invalid")
        if "provision_sha256" in control:
            prov_sha = control.get("provision_sha256")
            if not isinstance(prov_sha, str) or not _SHA256_HEX_RE.fullmatch(prov_sha):
                raise BudgetReconciliationError("Budget control provision_sha256 is invalid")
        halted = control.get("halted")
        if type(halted) is not bool:
            raise BudgetReconciliationError("Budget control halted flag must be a boolean")
        in_flight = control.get("in_flight")
        if not isinstance(in_flight, dict):
            raise BudgetReconciliationError("Budget control in_flight must be a JSON object")
        return control

    def _persist_control_halt_locked(self, control: dict[str, Any] | None, reason: str) -> None:
        if control is None or not self._control_path.exists() or self._control_path.is_symlink():
            return
        now = _utc_now()
        updated = dict(control)
        updated["halted"] = True
        updated["halt_reason"] = (reason or "reconciliation_halt")[:500]
        updated["halted_at"] = updated.get("halted_at") or now
        self._atomic_write_text(
            self._control_path,
            json.dumps(updated, indent=2, sort_keys=True) + "\n",
        )

    def _try_halt_control_locked(self, reason: str) -> None:
        if not self._control_path.exists() or self._control_path.is_symlink():
            return
        try:
            raw_control = json.loads(self._control_path.read_text(encoding="utf-8"))
        except (OSError, UnicodeDecodeError, json.JSONDecodeError):
            return
        if isinstance(raw_control, dict):
            self._persist_control_halt_locked(raw_control, reason)

    def _validate_ledger(self, data: object) -> dict[str, Any]:
        if not isinstance(data, dict):
            raise BudgetRecordError("Budget ledger root must be a JSON object")
        if data.get("schema_version") != LEDGER_SCHEMA_VERSION:
            raise BudgetRecordError("Unsupported budget ledger schema_version")
        if data.get("phase") != PHASE_NAME:
            raise BudgetRecordError("Budget ledger phase mismatch")
        phase_id = data.get("phase_id")
        if not isinstance(phase_id, str) or not phase_id.strip():
            raise BudgetRecordError("Budget ledger missing phase_id")
        created_at = data.get("created_at")
        if not isinstance(created_at, str) or not created_at.strip():
            raise BudgetRecordError("Budget ledger missing created_at")
        seq = data.get("sequence")
        if type(seq) is not int or seq < 0:
            raise BudgetRecordError("Budget ledger sequence must be a non-negative integer")
        stored_cap = data.get("hard_cap_microusd")
        if type(stored_cap) is not int or not 1 <= stored_cap <= PHASE_HARD_CAP_MICROUSD:
            raise BudgetRecordError("Budget ledger hard_cap_microusd is invalid")

        if "cap_adjustments" in data:
            raw_adjustments = data["cap_adjustments"]
            if not isinstance(raw_adjustments, list):
                raise BudgetRecordError("Budget ledger cap_adjustments must be a list")
            prev_new_cap: int | None = None
            prev_seq = 0
            for entry in raw_adjustments:
                if not isinstance(entry, dict):
                    raise BudgetRecordError("Budget ledger cap adjustment must be an object")
                old_cap = entry.get("old_cap_microusd")
                new_cap = entry.get("new_cap_microusd")
                if type(old_cap) is not int or not 1 <= old_cap <= PHASE_HARD_CAP_MICROUSD:
                    raise BudgetRecordError("Cap adjustment old_cap_microusd is invalid")
                if type(new_cap) is not int or not 1 <= new_cap <= PHASE_HARD_CAP_MICROUSD:
                    raise BudgetRecordError("Cap adjustment new_cap_microusd is invalid")
                if new_cap <= old_cap:
                    raise BudgetRecordError(
                        "Cap adjustment new_cap_microusd must be greater than old_cap_microusd"
                    )
                raised_at = entry.get("raised_at")
                if not isinstance(raised_at, str) or not raised_at.strip():
                    raise BudgetRecordError("Cap adjustment must include a non-empty raised_at")
                adj_reason = entry.get("reason")
                if not isinstance(adj_reason, str) or not adj_reason.strip():
                    raise BudgetRecordError("Cap adjustment must include a non-empty reason")
                adj_seq = entry.get("sequence")
                if type(adj_seq) is not int or adj_seq <= prev_seq or adj_seq > seq:
                    raise BudgetRecordError("Cap adjustment sequence is invalid or out of order")
                if prev_new_cap is not None and old_cap != prev_new_cap:
                    raise BudgetRecordError(
                        "Cap adjustment chain is discontinuous"
                    )
                prev_new_cap = new_cap
                prev_seq = adj_seq
            if raw_adjustments and prev_new_cap != stored_cap:
                raise BudgetRecordError(
                    "Budget ledger hard_cap_microusd does not match last cap adjustment"
                )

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
            if type(status) is not str or status not in _ALLOWED_STATUSES:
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

    def _load_locked(self) -> tuple[dict[str, Any], dict[str, Any]]:
        ledger_exists = self.path.exists()
        prov_exists = self._provision_path.exists()
        control_exists = self._control_path.exists()

        if (
            not ledger_exists
            and not self.path.is_symlink()
            and not prov_exists
            and not self._provision_path.is_symlink()
            and not control_exists
            and not self._control_path.is_symlink()
        ):
            raise BudgetRecordError(
                f"Budget ledger missing at {self.path}; initialize it once with --init-ledger "
                "before running evals"
            )

        if self._provision_path.is_symlink():
            reason = (
                f"Provisioning record at {self._provision_path} was replaced with a symlink; "
                "phase halted pending explicit manual reconciliation"
            )
            self._try_halt_control_locked(reason)
            raise BudgetReconciliationError(reason)

        if not prov_exists:
            raise BudgetRecordError(
                f"Durable provisioning record missing at {self._provision_path} for existing "
                "budget state; explicit manual reconciliation required"
            )

        try:
            prov_bytes = self._provision_path.read_bytes()
            actual_prov_sha256 = hashlib.sha256(prov_bytes).hexdigest()
            prov = self._validate_provision(json.loads(prov_bytes.decode("utf-8")))
        except BudgetReconciliationError as exc:
            self._try_halt_control_locked(str(exc))
            raise
        except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
            reason = f"Could not read provisioning record: {exc}"
            self._try_halt_control_locked(reason)
            raise BudgetReconciliationError(reason) from exc

        if self._control_path.is_symlink():
            raise BudgetReconciliationError(
                f"Budget control record at {self._control_path} was replaced with a symlink; "
                "explicit manual reconciliation required"
            )

        control: dict[str, Any] | None = None
        if control_exists:
            raw_control_obj: object = None
            try:
                raw_control_obj = json.loads(self._control_path.read_text(encoding="utf-8"))
                control = self._validate_control(
                    raw_control_obj,
                    expected_phase_id=prov["phase_id"],
                )
            except BudgetReconciliationError as exc:
                if isinstance(raw_control_obj, dict):
                    self._persist_control_halt_locked(raw_control_obj, str(exc))
                raise
            except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
                raise BudgetReconciliationError(
                    f"Could not read budget control record: {exc}"
                ) from exc

        if control is not None and "provision_sha256" in control:
            if control["provision_sha256"] != actual_prov_sha256:
                reason = (
                    "Provisioning record checksum mismatch against durable control record "
                    "(provisioning record modified out-of-band); "
                    "phase halted pending explicit manual reconciliation"
                )
                self._persist_control_halt_locked(control, reason)
                raise BudgetReconciliationError(reason)

        if self.path.is_symlink():
            reason = (
                f"Budget ledger at {self.path} was replaced with a symlink "
                f"(phase_id={prov['phase_id']}); phase halted pending explicit manual reconciliation"
            )
            self._persist_control_halt_locked(control, reason)
            raise BudgetReconciliationError(reason)

        if not ledger_exists:
            reason = (
                f"Budget ledger missing at {self.path} while provisioning record exists "
                f"(phase_id={prov['phase_id']}); phase halted pending explicit manual reconciliation"
            )
            self._persist_control_halt_locked(control, reason)
            raise BudgetReconciliationError(reason)

        if control is None:
            raise BudgetReconciliationError(
                f"Budget control record missing at {self._control_path} while provisioning record "
                "exists; phase halted pending explicit manual reconciliation"
            )

        try:
            raw_bytes = self.path.read_bytes()
            actual_sha256 = hashlib.sha256(raw_bytes).hexdigest()
            parsed = json.loads(raw_bytes.decode("utf-8"))
            data = self._validate_ledger(parsed)
        except (OSError, UnicodeDecodeError, json.JSONDecodeError, BudgetRecordError) as exc:
            reason = (
                f"Budget ledger integrity mismatch or unreadable state ({exc}); "
                "phase halted pending explicit manual reconciliation"
            )
            self._persist_control_halt_locked(control, reason)
            raise BudgetReconciliationError(reason) from exc

        cap_adjustments = data.get("cap_adjustments") or []
        expected_initial_cap = (
            cap_adjustments[0]["old_cap_microusd"]
            if cap_adjustments
            else data["hard_cap_microusd"]
        )
        if (
            data["phase_id"] != prov["phase_id"]
            or data["created_at"] != prov["created_at"]
            or control["created_at"] != prov["created_at"]
            or _canonicalize_ledger_path(Path(prov["ledger_path"])) != self.path
            or prov["hard_cap_microusd"] != expected_initial_cap
            or (data["sequence"] == 0 and actual_sha256 != prov["initial_ledger_sha256"])
            or data["sequence"] != control["sequence"]
            or data["charge_count"] != control["charge_count"]
            or actual_sha256 != control["ledger_sha256"]
        ):
            reason = (
                "Budget ledger integrity mismatch against durable provisioning/control record "
                "(ledger replaced, rolled back, or modified out-of-band); "
                "phase halted pending explicit manual reconciliation"
            )
            self._persist_control_halt_locked(control, reason)
            raise BudgetReconciliationError(reason)

        if control["halted"] and not data["halted"]:
            data["halted"] = True
            data["halt_reason"] = control.get("halt_reason") or "control_halt"
            data["halted_at"] = control.get("halted_at") or _utc_now()

        if "provision_sha256" not in control:
            # Legacy control record: pin exactly the provisioning bytes validated above.
            control["provision_sha256"] = actual_prov_sha256

        return data, control

    def _compute_snapshot(
        self,
        data: dict[str, Any],
        control: dict[str, Any] | None = None,
    ) -> BudgetSnapshot:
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
        in_flight_count = len((control or {}).get("in_flight") or {})
        halted = bool(data.get("halted", False) or (control or {}).get("halted", False))
        halt_reason = (control or {}).get("halt_reason") or data.get("halt_reason")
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
            halted=halted,
            halt_reason=halt_reason,
            in_flight_reservations=in_flight_count,
            reconciliation_required=halted or in_flight_count > 0,
            phase_id=data.get("phase_id"),
            cap_adjustments_count=len(data.get("cap_adjustments") or []),
        )

    def _save_locked(self, data: dict[str, Any], control: dict[str, Any]) -> BudgetSnapshot:
        snap = self._compute_snapshot(data, control)
        stored_cap = data["hard_cap_microusd"]
        data["charge_count"] = len(data["charges"])
        data["settled_microusd"] = snap.settled_microusd
        data["reserved_microusd"] = snap.reserved_microusd
        data["effective_committed_microusd"] = snap.effective_committed_microusd
        data["remaining_microusd"] = max(0, stored_cap - snap.effective_committed_microusd)
        payload = json.dumps(data, indent=2, sort_keys=True) + "\n"
        new_sha256 = hashlib.sha256(payload.encode("utf-8")).hexdigest()

        updated_control = dict(control)
        if "provision_sha256" not in updated_control:
            raise BudgetRecordError(
                "Control record has no validated provisioning checksum; refusing to save"
            )

        self._atomic_write_text(self.path, payload)

        updated_control["prev_ledger_sha256"] = control.get("ledger_sha256")
        updated_control["ledger_sha256"] = new_sha256
        updated_control["sequence"] = data["sequence"]
        updated_control["charge_count"] = data["charge_count"]
        updated_control["halted"] = bool(data["halted"] or control.get("halted", False))
        updated_control["halt_reason"] = data.get("halt_reason") or control.get("halt_reason")
        updated_control["halted_at"] = data.get("halted_at") or control.get("halted_at")
        try:
            self._atomic_write_text(
                self._control_path,
                json.dumps(updated_control, indent=2, sort_keys=True) + "\n",
            )
        except _PostReplaceFsyncError:
            if not updated_control["halted"]:
                halted_control = dict(updated_control)
                halted_control["halted"] = True
                halted_control["halt_reason"] = (
                    f"Control directory fsync failed after publishing sequence {data['sequence']}"
                )
                halted_control["halted_at"] = halted_control.get("halted_at") or _utc_now()
                try:
                    self._atomic_write_text(
                        self._control_path,
                        json.dumps(halted_control, indent=2, sort_keys=True) + "\n",
                        fsync_parent=False,
                    )
                except BudgetRecordError:
                    pass
            raise
        control.clear()
        control.update(updated_control)
        return self._compute_snapshot(data, control)

    def _persist_halt_if_initialized(self, reason: str) -> None:
        """Persist a phase halt when budget state is already provisioned and writable."""

        if not self._provision_path.exists() and not self._control_path.exists():
            return
        self.halt_phase(reason)

    def snapshot(self) -> BudgetSnapshot:
        """Read current cumulative spend, reservations, in-flight barrier, halt state, and headroom."""

        with self._locked():
            data, control = self._load_locked()
            return self._compute_snapshot(data, control)

    def raise_cap(
        self,
        new_cap_microusd: int,
        *,
        reason: str,
    ) -> BudgetSnapshot:
        """Auditably raise the persisted hard cap on an existing provisioned ledger.

        Preserves the write-once provisioning record, hash chain, sequence history, and all
        recorded charges and runs. Only strictly upward raises up to PHASE_HARD_CAP_MICROUSD
        with an explicit non-empty reason are accepted.
        """

        if type(new_cap_microusd) is not int or not 1 <= new_cap_microusd <= PHASE_HARD_CAP_MICROUSD:
            raise ValueError(
                f"new_cap_microusd must be an integer in [1, {PHASE_HARD_CAP_MICROUSD}]"
            )
        if not isinstance(reason, str) or not reason.strip():
            raise ValueError(
                "reason must be a non-empty string documenting approval for the cap raise"
            )
        cleaned_reason = reason.strip()
        if len(cleaned_reason) > 500:
            raise ValueError("reason must be at most 500 characters")

        with self._locked():
            data, control = self._load_locked()
            if control["in_flight"]:
                pending = ", ".join(sorted(control["in_flight"]))
                raise BudgetReconciliationError(
                    f"Previous reservation(s) still in-flight ({pending}); refusing to raise cap "
                    "until explicit manual reconciliation."
                )
            if data["halted"] or control["halted"]:
                halt_reason = control.get("halt_reason") or data.get("halt_reason")
                raise BudgetHaltedError(
                    f"Phase budget ledger is halted ({halt_reason}); refusing to raise cap."
                )
            old_cap = data["hard_cap_microusd"]
            if new_cap_microusd <= old_cap:
                raise ValueError(
                    f"new_cap_microusd ({format_usd(new_cap_microusd)}) must be strictly greater "
                    f"than current persisted cap ({format_usd(old_cap)})"
                )
            now = _utc_now()
            next_sequence = data["sequence"] + 1
            adjustments = list(data.get("cap_adjustments") or [])
            adjustments.append(
                {
                    "old_cap_microusd": old_cap,
                    "new_cap_microusd": new_cap_microusd,
                    "raised_at": now,
                    "reason": cleaned_reason,
                    "sequence": next_sequence,
                }
            )
            data["cap_adjustments"] = adjustments
            data["hard_cap_microusd"] = new_cap_microusd
            data["sequence"] = next_sequence
            return self._save_locked(data, control)

    def halt_phase(self, reason: str) -> BudgetSnapshot:
        """Durably halt the entire phase budget ledger and control record."""

        cleaned_reason = (reason or "accounting_halt")[:500]
        with self._locked():
            try:
                data, control = self._load_locked()
            except BudgetReconciliationError:
                # If control exists while ledger is missing/tampered, still persist halt in control.
                if self._control_path.exists():
                    raw_control = json.loads(self._control_path.read_text(encoding="utf-8"))
                    if isinstance(raw_control, dict):
                        self._persist_control_halt_locked(raw_control, cleaned_reason)
                raise
            now = _utc_now()
            data["sequence"] += 1
            data["halted"] = True
            data["halt_reason"] = cleaned_reason
            data["halted_at"] = data.get("halted_at") or now
            control["halted"] = True
            control["halt_reason"] = cleaned_reason
            control["halted_at"] = control.get("halted_at") or now
            return self._save_locked(data, control)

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
            data, control = self._load_locked()
            if not dry_run and control["in_flight"]:
                pending = ", ".join(sorted(control["in_flight"]))
                raise BudgetReconciliationError(
                    f"Previous reservation(s) still in-flight ({pending}); refusing to start paid run "
                    "until explicit manual reconciliation."
                )
            if not dry_run and (data["halted"] or control["halted"]):
                reason = control.get("halt_reason") or data.get("halt_reason")
                raise BudgetHaltedError(
                    f"Phase budget ledger is halted ({reason}); refusing to start paid run."
                )
            snap = self._compute_snapshot(data, control)
            record = estimate.to_record(
                run_id=resolved_run_id,
                remaining_before_microusd=snap.remaining_microusd,
                halted=snap.halted or snap.in_flight_reservations > 0,
                dry_run=dry_run,
            )
            data["runs"].append(record)
            data["sequence"] += 1
            self._save_locked(data, control)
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
        """Durably write a reservation and in-flight barrier before provider dispatch."""

        try:
            reserved_microusd = spec.worst_case_microusd(pricing=pricing)
        except BudgetPricingError as exc:
            self._persist_halt_if_initialized(f"Pricing failure before dispatch: {exc}")
            raise

        with self._locked():
            data, control = self._load_locked()
            if control["in_flight"]:
                pending = ", ".join(sorted(control["in_flight"]))
                raise BudgetReconciliationError(
                    f"Refusing {spec.kind} call ({spec.model}): previous reservation(s) still "
                    f"in-flight ({pending}); explicit manual reconciliation required."
                )
            if data["halted"] or control["halted"]:
                reason = control.get("halt_reason") or data.get("halt_reason")
                raise BudgetHaltedError(
                    f"Refusing {spec.kind} call ({spec.model}): phase budget ledger is halted "
                    f"({reason})."
                )
            snap = self._compute_snapshot(data, control)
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
            data["sequence"] += 1
            control["in_flight"] = {
                **control["in_flight"],
                charge_id: {
                    "charge_id": charge_id,
                    "run_id": run_id,
                    "entry_point": entry_point,
                    "kind": spec.kind,
                    "model": spec.model,
                    "reserved_microusd": reserved_microusd,
                    "pid": os.getpid(),
                    "created_at": now,
                },
            }
            self._save_locked(data, control)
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
            data, control = self._load_locked()
            target = next(
                (item for item in data["charges"] if item.get("charge_id") == reservation.charge_id),
                None,
            )
            if target is None or target.get("status") != "reserved":
                raise BudgetRecordError(
                    f"Cannot settle unknown or already-finalized charge {reservation.charge_id}"
                )
            if reservation.charge_id not in control["in_flight"]:
                raise BudgetReconciliationError(
                    f"Missing in-flight barrier entry for charge {reservation.charge_id}; "
                    "explicit manual reconciliation required"
                )

            now = _utc_now()
            if type(actual_microusd) is not int or actual_microusd < 0:
                target["status"] = "unresolved"
                target["error_code"] = "invalid_actual_cost"
                target["updated_at"] = now
                data["sequence"] += 1
                data["halted"] = True
                data["halt_reason"] = f"Invalid actual cost for charge {reservation.charge_id}"
                data["halted_at"] = data.get("halted_at") or now
                control["in_flight"].pop(reservation.charge_id, None)
                self._save_locked(data, control)
                raise BudgetPricingError("actual_microusd must be a non-negative integer")

            reserved_microusd = target["reserved_microusd"]
            target["status"] = "settled"
            target["actual_microusd"] = actual_microusd
            target["updated_at"] = now
            data["sequence"] += 1
            snap_after = self._compute_snapshot(data, control)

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
                control["in_flight"].pop(reservation.charge_id, None)
                self._save_locked(data, control)
                raise BudgetOverrunError(reason)

            target["error_code"] = None
            control["in_flight"].pop(reservation.charge_id, None)
            snap_saved = self._save_locked(data, control)
            if data["halted"] or control["halted"]:
                reason = control.get("halt_reason") or data.get("halt_reason")
                raise BudgetHaltedError(f"Phase budget ledger is halted ({reason})")
            return snap_saved

    def _settle_mismatch_at_worst_case(
        self,
        reservation: ChargeReservation,
        *,
        reason: str,
        error_code: str = "served_route_mismatch",
    ) -> None:
        """Settle a mismatched route at its reserved worst case, persist halt, and clear barrier."""

        with self._locked():
            data, control = self._load_locked()
            target = next(
                (item for item in data["charges"] if item.get("charge_id") == reservation.charge_id),
                None,
            )
            if target is None or target.get("status") != "reserved":
                raise BudgetRecordError(
                    f"Cannot finalize mismatched charge {reservation.charge_id}"
                )
            if reservation.charge_id not in control["in_flight"]:
                raise BudgetReconciliationError(
                    f"Missing in-flight barrier entry for charge {reservation.charge_id}; "
                    "explicit manual reconciliation required"
                )
            now = _utc_now()
            target["status"] = "settled"
            target["actual_microusd"] = target["reserved_microusd"]
            target["error_code"] = error_code[:64]
            target["updated_at"] = now
            data["sequence"] += 1
            data["halted"] = True
            data["halt_reason"] = reason[:500]
            data["halted_at"] = data.get("halted_at") or now
            control["halted"] = True
            control["halt_reason"] = reason[:500]
            control["halted_at"] = control.get("halted_at") or now
            control["in_flight"].pop(reservation.charge_id, None)
            self._save_locked(data, control)

    def settle_model_call(
        self,
        reservation: ChargeReservation,
        *,
        reported_model: object,
        input_tokens: int | None,
        cached_input_tokens: int | None,
        output_tokens: int | None,
        cache_write_input_tokens: int | None = None,
        reported_tier: object = None,
        pricing: Mapping[str, Mapping[str, Any]] | None = None,
    ) -> int:
        """Verify served model/tier identity against the reserved route, then settle exact usage."""

        try:
            served_model, served_tier = verify_served_route(
                reservation.spec.model,
                reservation.spec.billing_tier,
                reported_model=reported_model,
                reported_tier=reported_tier,
            )
        except BudgetModelMismatchError as exc:
            try:
                self._settle_mismatch_at_worst_case(reservation, reason=str(exc))
            except PhaseBudgetError as write_exc:
                raise BudgetRecordError(
                    f"{exc}; failed to persist mismatch settlement/halt: {write_exc}"
                ) from exc
            raise

        pricing_model = (
            reported_model.strip()
            if isinstance(reported_model, str) and reported_model.strip()
            else served_model
        )
        try:
            actual = actual_model_call_microusd(
                pricing_model,
                input_tokens=input_tokens,
                cached_input_tokens=cached_input_tokens,
                output_tokens=output_tokens,
                cache_write_input_tokens=cache_write_input_tokens,
                billing_tier=served_tier,
                pricing=pricing,
            )
        except BudgetPricingError as exc:
            try:
                self.mark_unresolved(
                    reservation,
                    error_code=type(exc).__name__,
                    halt_reason=str(exc),
                )
            except PhaseBudgetError as write_exc:
                raise BudgetRecordError(
                    f"{exc}; failed to persist pricing halt: {write_exc}"
                ) from exc
            raise

        self.settle_call(reservation, actual_microusd=actual)
        return actual

    def settle_transcription_call(
        self,
        reservation: ChargeReservation,
        *,
        audio_seconds: float | None,
        reported_model: object = None,
        reported_tier: object = None,
        pricing: Mapping[str, Mapping[str, Any]] | None = None,
    ) -> int:
        """Verify served transcription model/tier (when reported) and settle billed-second cost."""

        effective_reported = (
            reservation.spec.model if reported_model is None else reported_model
        )
        try:
            served_model, served_tier = verify_served_route(
                reservation.spec.model,
                reservation.spec.billing_tier,
                reported_model=effective_reported,
                reported_tier=reported_tier,
            )
        except BudgetModelMismatchError as exc:
            try:
                self._settle_mismatch_at_worst_case(reservation, reason=str(exc))
            except PhaseBudgetError as write_exc:
                raise BudgetRecordError(
                    f"{exc}; failed to persist mismatch settlement/halt: {write_exc}"
                ) from exc
            raise

        pricing_model = (
            effective_reported.strip()
            if isinstance(effective_reported, str) and effective_reported.strip()
            else served_model
        )
        try:
            actual = actual_transcription_call_microusd(
                pricing_model,
                audio_seconds=audio_seconds,
                billing_tier=served_tier,
                pricing=pricing,
            )
        except BudgetPricingError as exc:
            try:
                self.mark_unresolved(
                    reservation,
                    error_code=type(exc).__name__,
                    halt_reason=str(exc),
                )
            except PhaseBudgetError as write_exc:
                raise BudgetRecordError(
                    f"{exc}; failed to persist pricing halt: {write_exc}"
                ) from exc
            raise

        self.settle_call(reservation, actual_microusd=actual)
        return actual

    def mark_unresolved(
        self,
        reservation: ChargeReservation,
        *,
        error_code: str,
        halt_reason: str | None = None,
    ) -> BudgetSnapshot:
        """Keep a failed or unpriceable call's worst-case reservation permanently committed."""

        with self._locked():
            data, control = self._load_locked()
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
                control["halted"] = True
                control["halt_reason"] = halt_reason[:500]
                control["halted_at"] = control.get("halted_at") or now
            data["sequence"] += 1
            control["in_flight"].pop(reservation.charge_id, None)
            return self._save_locked(data, control)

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
                    if isinstance(exc, (BudgetPricingError, BudgetHaltedError, BudgetRecordError))
                    else None
                )
                try:
                    self.mark_unresolved(
                        reservation,
                        error_code=type(exc).__name__,
                        halt_reason=halt_reason,
                    )
                except BaseException as record_exc:
                    raise BudgetRecordError(
                        f"Failed to record charge {reservation.charge_id} after "
                        f"{type(exc).__name__}: {record_exc}"
                    ) from exc
            raise
        if not lease.settled:
            reason = f"Provider call {reservation.charge_id} exited without settling actual cost"
            self.mark_unresolved(
                reservation,
                error_code="unsettled_charge",
                halt_reason=reason,
            )
            raise BudgetPricingError(reason)


def _cli(
    argv: Sequence[str] | None = None,
    *,
    _test_ledger_path: Path | None = None,
) -> None:
    parser = argparse.ArgumentParser(description="Manage the canonical Recipes Phase 2 eval budget ledger.")
    parser.add_argument(
        "--init-ledger",
        action="store_true",
        help="Initialize the canonical phase budget ledger once (refuses if already provisioned).",
    )
    parser.add_argument(
        "--status",
        action="store_true",
        help="Print current cumulative spend, reservations, in-flight barrier, halt state, and headroom.",
    )
    parser.add_argument(
        "--hard-cap-microusd",
        type=int,
        default=None,
        help=f"Optional hard cap in micro-USD (default: {PHASE_HARD_CAP_MICROUSD}).",
    )
    subparsers = parser.add_subparsers(dest="command")
    raise_parser = subparsers.add_parser(
        "raise-cap",
        help="Auditably raise the persisted hard cap on the existing canonical phase ledger.",
    )
    raise_parser.add_argument(
        "--new-cap-microusd",
        type=int,
        required=True,
        help=f"New hard cap in micro-USD (must be strictly greater than current cap and <= {PHASE_HARD_CAP_MICROUSD}).",
    )
    raise_parser.add_argument(
        "--reason",
        type=str,
        required=True,
        help="Non-empty approval reason recorded in the ledger audit trail.",
    )
    args = parser.parse_args(argv)
    if args.command == "raise-cap":
        if args.init_ledger or args.status or args.hard_cap_microusd is not None:
            parser.error("raise-cap cannot be combined with --init-ledger, --status, or --hard-cap-microusd")
        ledger = PhaseBudgetLedger(_test_ledger_path=_test_ledger_path)
        snap = ledger.raise_cap(args.new_cap_microusd, reason=args.reason)
        print(
            f"Raised canonical phase budget cap at {snap.ledger_path} "
            f"(phase_id={snap.phase_id}, hard_cap={format_usd(snap.hard_cap_microusd)}, "
            f"settled={format_usd(snap.settled_microusd)}, reserved={format_usd(snap.reserved_microusd)}, "
            f"remaining={format_usd(snap.remaining_microusd)}, adjustments={snap.cap_adjustments_count}, "
            f"reason={args.reason.strip()!r})"
        )
        return
    cap = PHASE_HARD_CAP_MICROUSD if args.hard_cap_microusd is None else args.hard_cap_microusd
    ledger = PhaseBudgetLedger(hard_cap_microusd=cap, _test_ledger_path=_test_ledger_path)
    if args.init_ledger:
        snap = ledger.init_ledger()
        print(
            f"Initialized canonical phase budget ledger at {snap.ledger_path} "
            f"(phase_id={snap.phase_id}, hard_cap={format_usd(snap.hard_cap_microusd)})"
        )
        return
    snap = ledger.snapshot()
    print(
        f"Phase budget [{snap.ledger_path}]: cap={format_usd(snap.hard_cap_microusd)} "
        f"settled={format_usd(snap.settled_microusd)} reserved={format_usd(snap.reserved_microusd)} "
        f"remaining={format_usd(snap.remaining_microusd)} in_flight={snap.in_flight_reservations} "
        f"halted={snap.halted} reconciliation_required={snap.reconciliation_required}"
    )


if __name__ == "__main__":
    _cli()

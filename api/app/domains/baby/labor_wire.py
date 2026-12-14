"""Pure canonical pre-normalization wire envelopes, legacy operation IDs, and HMAC key validation for Håfa Baby labor (#1114).

This module is intentionally side-effect free and decoupled from database models,
routes, and runtime startup:
- Request envelopes preserve the original create/patch/delete wire meaning before
  normalization (e.g. before family->personal space rehoming, child_id nulling,
  or attachment rehoming) so a future receipt HMAC binds retries to what the
  client actually sent.
- Legacy operation IDs are deterministic, <=128-character, content-free tokens
  keyed by operation, record ID, and base revision within the receipt table's
  ``(app_user_id, generation, operation_id)`` scope. Changed payloads at the same
  base revision intentionally collide on operation ID and diverge in the envelope.
- HMAC key decoding fails closed on missing or malformed keys (requiring strict
  32-byte urlsafe base64) without ever logging, printing, or echoing key material.
"""

from __future__ import annotations

import base64
import json
import math
import re
from collections.abc import Mapping
from datetime import date, datetime
from typing import Any, Literal, get_args
from uuid import UUID

from pydantic import SecretStr

from app.domains.baby.schemas import Kind, RecordCreate, RecordPatch

WIRE_ENVELOPE_VERSION = 1
LEGACY_OPERATION_ID_PREFIX = "legacy:v1"
MAX_OPERATION_ID_LENGTH = 128
MAX_REVISION = 2_147_483_647
LABOR_HMAC_KEY_BYTES = 32

WireOperation = Literal["create", "update", "delete"]
WIRE_OPERATIONS = frozenset({"create", "update", "delete"})
VALID_RECORD_KINDS = frozenset(get_args(Kind))
PATCH_ENVELOPE_FIELDS = ("title", "body", "child_id", "occurred_at", "data")

_STRICT_URLSAFE_B64_RE = re.compile(r"^[A-Za-z0-9_-]{43}=?$")


class LaborHmacKeyError(ValueError):
    """Raised when the dedicated Baby labor receipt HMAC key is missing or malformed.

    Error messages intentionally never include key material or derived fragments.
    """


def decode_labor_hmac_key(secret: SecretStr | str | None) -> bytes:
    """Decode and strictly validate a 32-byte urlsafe base64 Baby labor HMAC key.

    Fails closed on ``None``, blank values, whitespace, standard base64 characters
    (``+`` or ``/``), wrong decoded length, invalid padding, or non-canonical
    trailing bits. Accepts canonical 43-character unpadded (e.g.
    ``secrets.token_urlsafe(32)``) and 44-character ``=``-padded encodings.
    """
    if secret is None:
        raise LaborHmacKeyError("Baby labor receipt HMAC key is not configured")
    if isinstance(secret, SecretStr):
        raw = secret.get_secret_value()
    elif isinstance(secret, str):
        raw = secret
    else:
        raise LaborHmacKeyError("Baby labor receipt HMAC key is invalid")

    if not raw or not raw.strip():
        raise LaborHmacKeyError("Baby labor receipt HMAC key is not configured")
    if not raw.isascii() or _STRICT_URLSAFE_B64_RE.fullmatch(raw) is None:
        raise LaborHmacKeyError("Baby labor receipt HMAC key must be strict 32-byte urlsafe base64")

    padded = raw if len(raw) == 44 else f"{raw}="
    try:
        decoded = base64.urlsafe_b64decode(padded.encode("ascii"))
    except (ValueError, TypeError) as exc:
        raise LaborHmacKeyError(
            "Baby labor receipt HMAC key must be strict 32-byte urlsafe base64"
        ) from exc

    if len(decoded) != LABOR_HMAC_KEY_BYTES:
        raise LaborHmacKeyError("Baby labor receipt HMAC key must decode to exactly 32 bytes")
    if base64.urlsafe_b64encode(decoded).decode("ascii") != padded:
        raise LaborHmacKeyError("Baby labor receipt HMAC key must be canonical urlsafe base64")
    return decoded


def labor_hmac_key_from_settings(settings: Any) -> bytes:
    """Return the validated 32-byte labor HMAC key from a Settings-like object."""
    return decode_labor_hmac_key(getattr(settings, "baby_labor_receipt_hmac_key", None))


def labor_writes_enabled(settings: Any) -> bool:
    """Require explicit opt-in and a usable key. Callers must also verify storage and access."""
    if getattr(settings, "baby_labor_private_creates_required", False) is not True:
        return False
    if getattr(settings, "baby_labor_writes_enabled", False) is not True:
        return False
    try:
        labor_hmac_key_from_settings(settings)
    except LaborHmacKeyError:
        return False
    return True


def _validate_uuid(value: Any, *, field_name: str) -> str:
    if not isinstance(value, UUID):
        raise ValueError(f"{field_name} must be a UUID")
    return str(value)


def _validate_actor_id(actor_id: Any) -> str:
    if not isinstance(actor_id, str):
        raise ValueError("actor_id must be a non-empty string")
    cleaned = actor_id.strip()
    if not cleaned or cleaned != actor_id or len(cleaned) > 64:
        raise ValueError("actor_id must be 1..64 non-whitespace characters without surrounding spaces")
    return cleaned


def _validate_positive_int(value: Any, *, field_name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 1 or value > MAX_REVISION:
        raise ValueError(f"{field_name} must be an integer between 1 and {MAX_REVISION}")
    return value


def _validate_kind(kind: Any, *, required: bool) -> str | None:
    if kind is None:
        if required:
            raise ValueError("kind is required")
        return None
    if not isinstance(kind, str) or kind not in VALID_RECORD_KINDS:
        raise ValueError(f"Unsupported Baby record kind: {kind!r}")
    return kind


def _canonicalize_datetime(value: datetime) -> str:
    if value.tzinfo is None or value.utcoffset() is None:
        raise ValueError("Wire envelope timestamps must be timezone-aware")
    iso = value.isoformat()
    if iso.endswith("+00:00"):
        return f"{iso[:-6]}Z"
    return iso


def _canonicalize_value(value: Any) -> Any:
    """Recursively convert wire values into deterministic JSON-compatible primitives.

    Preserves explicit ``None`` entries in mappings so omitted PATCH keys and
    explicit ``null`` keys remain distinct at every nesting level.
    """
    if value is None or isinstance(value, (bool, str)):
        return value
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError("Wire envelope cannot contain NaN or infinite floats")
        return value
    if isinstance(value, UUID):
        return str(value)
    if isinstance(value, datetime):
        return _canonicalize_datetime(value)
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, Mapping):
        result: dict[str, Any] = {}
        for key in sorted(value.keys()):
            if not isinstance(key, str):
                raise ValueError("Wire envelope mapping keys must be strings")
            result[key] = _canonicalize_value(value[key])
        return result
    if isinstance(value, (list, tuple)):
        return [_canonicalize_value(item) for item in value]
    raise TypeError(f"Unsupported value type in labor wire envelope: {type(value).__name__}")


def build_create_request_envelope(
    submitted: Mapping[str, Any],
    *,
    actor_id: str,
    space_id: UUID,
    generation: int,
) -> dict[str, Any]:
    """Build the canonical pre-normalization envelope for ``POST /records``."""
    if not isinstance(submitted, Mapping) or "id" not in submitted:
        raise ValueError("A legacy create requires the original request with a stable id")
    # RecordCreate replaces nested data with defaults and drops explicit nulls.
    # Snapshot the submitted values first, then validate independently.
    fields = _canonicalize_value({
        name: value for name, value in submitted.items() if name not in ("id", "kind")
    })
    body = RecordCreate.model_validate(dict(submitted))
    return {
        "actor_id": _validate_actor_id(actor_id),
        "expected_revision": None,
        "fields": fields,
        "generation": _validate_positive_int(generation, field_name="generation"),
        "kind": _validate_kind(body.kind, required=True),
        "operation": "create",
        "record_id": _validate_uuid(body.id, field_name="record_id"),
        "space_id": _validate_uuid(space_id, field_name="space_id"),
        "version": WIRE_ENVELOPE_VERSION,
    }


def build_patch_request_envelope(
    body: RecordPatch,
    *,
    record_id: UUID,
    actor_id: str,
    space_id: UUID,
    generation: int,
    kind: Kind | None = None,
) -> dict[str, Any]:
    """Build the canonical pre-normalization envelope for ``PATCH /records/{id}``.

    Only fields present in ``body.model_fields_set`` are recorded in ``fields``,
    distinguishing omitted PATCH fields from explicit ``null`` values both at
    the top level and recursively inside ``data``.
    """
    if not isinstance(body, RecordPatch):
        raise TypeError("body must be a RecordPatch instance")
    fields: dict[str, Any] = {}
    for field_name in sorted(PATCH_ENVELOPE_FIELDS):
        if field_name in body.model_fields_set:
            fields[field_name] = _canonicalize_value(getattr(body, field_name))
    return {
        "actor_id": _validate_actor_id(actor_id),
        "expected_revision": _validate_positive_int(body.revision, field_name="expected_revision"),
        "fields": fields,
        "generation": _validate_positive_int(generation, field_name="generation"),
        "kind": _validate_kind(kind, required=False),
        "operation": "update",
        "record_id": _validate_uuid(record_id, field_name="record_id"),
        "space_id": _validate_uuid(space_id, field_name="space_id"),
        "version": WIRE_ENVELOPE_VERSION,
    }


def build_delete_request_envelope(
    *,
    record_id: UUID,
    expected_revision: int,
    actor_id: str,
    space_id: UUID,
    generation: int,
    kind: Kind | None = None,
) -> dict[str, Any]:
    """Build the canonical pre-normalization envelope for ``DELETE /records/{id}?revision=...``."""
    return {
        "actor_id": _validate_actor_id(actor_id),
        "expected_revision": _validate_positive_int(
            expected_revision, field_name="expected_revision"
        ),
        "fields": {},
        "generation": _validate_positive_int(generation, field_name="generation"),
        "kind": _validate_kind(kind, required=False),
        "operation": "delete",
        "record_id": _validate_uuid(record_id, field_name="record_id"),
        "space_id": _validate_uuid(space_id, field_name="space_id"),
        "version": WIRE_ENVELOPE_VERSION,
    }


def canonical_envelope_json(envelope: Mapping[str, Any]) -> str:
    """Serialize a canonical request envelope to deterministic compact JSON."""
    return json.dumps(envelope, sort_keys=True, separators=(",", ":"), allow_nan=False)


def legacy_operation_id(
    operation: WireOperation,
    *,
    record_id: UUID,
    base_revision: int | None = None,
) -> str:
    """Derive a deterministic <=128-char content-free operation ID for legacy retries.

    Scoped by the receipt table's ``(app_user_id, generation, operation_id)``
    uniqueness key for family-addressed private create/edit/delete requests that
    arrive without a client-supplied operation ID. Intentionally excludes payload
    content so altered retries at the same base revision hit the same operation ID
    and are rejected via envelope/fingerprint mismatch.
    """
    if operation not in WIRE_OPERATIONS:
        raise ValueError(f"Unsupported legacy wire operation: {operation!r}")
    normalized_record_id = _validate_uuid(record_id, field_name="record_id")
    if operation == "create":
        if base_revision is not None:
            raise ValueError("create legacy operation IDs must not specify base_revision")
        token = f"{LEGACY_OPERATION_ID_PREFIX}:create:{normalized_record_id}:base0"
    else:
        rev = _validate_positive_int(base_revision, field_name="base_revision")
        token = f"{LEGACY_OPERATION_ID_PREFIX}:{operation}:{normalized_record_id}:rev{rev}"
    if len(token) > MAX_OPERATION_ID_LENGTH:
        raise ValueError("Derived legacy operation ID exceeds 128 characters")
    return token

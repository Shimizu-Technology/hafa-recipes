"""Pure input validation and request fingerprint for a capable client's private Check create (#1114).

``POST /labor/checks`` validates with this before any lock; nothing here reads or writes storage. A capable
client (``X-Baby-Labor: 1``) saves a new private check as one request with four parts:

- ``operation_id``: an explicit client UUID, stable across retries of this one save;
- ``event_timezone``: the IANA zone for the event. Persist this with the personal history independently
  of the child association. A database timestamp alone preserves the instant but loses the zone;
- ``record``: the personal journal original, a ``check`` birth step with its stable ``id``. It holds no
  child, visit, event, file or sharing link. ``just_me`` may be omitted or ``true`` and is always forced on;
- ``association``: the selected child, its space and generation, an optional explicit arrival
  ``visit_id``, and an explicit labor ``phase`` and ``time_precision``. This single-timestamp contract
  accepts exact and approximate times. Ranges need both bounds and unknown times need a local date
  without an invented clock time before they can be saved.

``parse_labor_check_create`` validates all three, refuses files, event references, sharing and any detail
outside the check allowlist, and returns the normalized personal record, the separate association and the
original request fingerprint. The fingerprint is an HMAC over the request as sent, before normalization:
actor, personal space and generation, every original record field (omitted and ``null`` stay distinct), the
operation ID and the association. Its domain prefix and contract differ from the generic and Build 85 create
fingerprints, so the same body can never replay a legacy receipt.

The caller is responsible, in one transaction, for:
- confirming the capability header, ``labor_writes_enabled`` and ``labor_storage_available``;
- passing the actor's live personal space and generation, locked with ``access_for`` ordering;
- rechecking the actor's live parent grant on ``child_space_id`` at ``child_generation``, and that the child
  is live there; ``visit_id``, when given, must be an immutable shared arrival for that child, space and
  generation, or the save is refused. Never substitute another visit or leave the child unchecked;
- looking up the receipt by ``(actor, personal_generation, operation_id)`` and comparing fingerprints with
  ``classify_receipt_replay``, after the access and deletion checks, before inserting anything;
- inserting the record, ``upsert_labor_association``, the revision and the receipt together.
"""

from __future__ import annotations

import hashlib
import hmac
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, Literal
from uuid import UUID
from zoneinfo import ZoneInfo

from pydantic import Field, StrictInt, field_validator

from app.domains.baby.labor_storage import canonical_digest, validate_association_fields
from app.domains.baby.labor_wire import MAX_REVISION, build_create_request_envelope
from app.domains.baby.schemas import DomainModel, Profile, RecordCreate

LABOR_CHECK_CREATE_CONTRACT = "labor_check_create_v1"
REQUEST_FIELDS = frozenset({"operation_id", "event_timezone", "record", "association"})
RECORD_FIELDS = frozenset({"id", "kind", "title", "body", "occurred_at", "data", "child_id"})
CHECK_DATA_FIELDS = frozenset({"birth_step", "check", "just_me", "attachment_ids", "provenance"})
# Links into another record or space. The association carries the child and visit instead.
UNSAFE_LINKS = ("event_id", "own_event_id")

CheckInputRejectReason = Literal["malformed", "not_check", "unsafe_reference", "files", "sharing", "unsupported_detail"]


class LaborCheckInputRejected(ValueError):
    """A private check create that must not be saved. ``reason`` picks the route's answer; no content is echoed."""

    def __init__(self, reason: CheckInputRejectReason, message: str):
        super().__init__(message)
        self.reason = reason


class LaborCheckAssociationInput(DomainModel):
    """The explicit association a capable client sends beside the personal original."""

    child_id: UUID
    child_space_id: UUID
    child_generation: StrictInt = Field(ge=1, le=MAX_REVISION)
    visit_id: UUID | None = None
    phase: str
    time_precision: str


class _OperationInput(DomainModel):
    operation_id: UUID
    event_timezone: str = Field(min_length=1, max_length=80)

    @field_validator("event_timezone")
    @classmethod
    def known_zone(cls, value):
        if value in {"localtime", "posixrules"} or value.startswith(("posix/", "right/")):
            raise ValueError("Choose a named event timezone")
        return Profile.timezone_known(value)


@dataclass(frozen=True)
class LaborCheckCreateInput:
    """The validated personal original, its separate association, and the original request fingerprint."""

    operation_id: str
    event_timezone: str
    record: RecordCreate
    association: LaborCheckAssociationInput
    request_fingerprint: str


def _reject_record_links(record: Mapping[str, Any]) -> None:
    unknown = set(record) - RECORD_FIELDS
    if unknown:
        raise LaborCheckInputRejected("malformed", "A private check has unsupported record fields")
    for name in ("id", "kind", "title", "occurred_at", "data"):
        if name not in record:
            raise LaborCheckInputRejected("malformed", f"A private check needs an explicit {name}")
    if record.get("child_id") is not None:
        raise LaborCheckInputRejected("unsafe_reference", "The child goes in the association, not the journal")
    if record["kind"] != "journal":
        raise LaborCheckInputRejected("not_check", "A private check is a journal birth step")
    data = record["data"]
    if not isinstance(data, Mapping):
        raise LaborCheckInputRejected("malformed", "Check data must be an object")
    if data.get("birth_step") != "check" or not isinstance(data.get("check"), Mapping):
        raise LaborCheckInputRejected("not_check", "Only a check step with check details is accepted")
    if any(data.get(link) is not None for link in UNSAFE_LINKS):
        raise LaborCheckInputRejected("unsafe_reference", "A private check cannot link to another record")
    if data.get("attachment_ids"):
        raise LaborCheckInputRejected("files", "A private check with files needs the private upload path")
    if "just_me" in data and data["just_me"] is not True:
        raise LaborCheckInputRejected("sharing", "A private check is always just for its author")
    if set(data) - CHECK_DATA_FIELDS - set(UNSAFE_LINKS):
        raise LaborCheckInputRejected("unsupported_detail", "A private check holds only check details")


def labor_check_create_fingerprint(
    submitted: Mapping[str, Any],
    *,
    actor_id: str,
    personal_space_id: UUID,
    personal_generation: int,
    key: bytes,
) -> str:
    """HMAC the original request before normalization. Validate it first with ``parse_labor_check_create``."""
    if not key:
        raise ValueError("A server fingerprint key is required")
    envelope = build_create_request_envelope(
        submitted["record"], actor_id=actor_id, space_id=personal_space_id, generation=personal_generation)
    digest = canonical_digest({
        "association": dict(submitted["association"]),
        "contract": LABOR_CHECK_CREATE_CONTRACT,
        "envelope": envelope,
        "operation_id": submitted["operation_id"],
        "event_timezone": submitted["event_timezone"],
    })
    message = (f"baby-labor-check-create-v1:{envelope['actor_id']}:{personal_space_id}:"
               f"{personal_generation}:{envelope['record_id']}:{digest}")
    return hmac.new(key, message.encode("utf-8"), hashlib.sha256).hexdigest()


def parse_labor_check_create(
    submitted: Mapping[str, Any],
    *,
    actor_id: str,
    personal_space_id: UUID,
    personal_generation: int,
    key: bytes,
) -> LaborCheckCreateInput:
    """Validate a capable client's file-free private check create. Pure; no reads or writes."""
    if isinstance(personal_generation, bool) or not isinstance(personal_generation, int) or personal_generation < 1:
        raise ValueError("personal_generation must be the caller's live positive generation")
    if not isinstance(submitted, Mapping) or set(submitted) != REQUEST_FIELDS:
        raise LaborCheckInputRejected("malformed", "Send operation_id, event_timezone, record and association only")
    record, raw_association = submitted["record"], submitted["association"]
    if not isinstance(record, Mapping) or not isinstance(raw_association, Mapping):
        raise LaborCheckInputRejected("malformed", "record and association must be objects")
    _reject_record_links(record)

    operation = _OperationInput.model_validate({
        "operation_id": submitted["operation_id"], "event_timezone": submitted["event_timezone"],
    })
    association = LaborCheckAssociationInput.model_validate(dict(raw_association))
    try:
        validate_association_fields(
            phase=association.phase, time_precision=association.time_precision,
            personal_generation=personal_generation, child_generation=association.child_generation,
        )
    except ValueError as exc:
        raise LaborCheckInputRejected("malformed", "Choose a known labor phase and time precision") from exc
    if association.time_precision not in {"exact", "approximate"}:
        raise LaborCheckInputRejected("malformed", "This check requires an exact or approximate time")
    original = RecordCreate.model_validate(dict(record))
    if "\x00" in original.title or "\x00" in original.body:
        raise LaborCheckInputRejected("malformed", "Check text contains an unsupported character")
    if association.visit_id == original.id:
        raise LaborCheckInputRejected("unsafe_reference", "A check cannot be its own visit")

    fingerprint = labor_check_create_fingerprint(
        submitted, actor_id=actor_id, personal_space_id=personal_space_id,
        personal_generation=personal_generation, key=key)
    data = {"birth_step": "check", "check": original.data["check"], "just_me": True}
    if "provenance" in record["data"]:
        data["provenance"] = original.data["provenance"]
    try:
        local_time = original.occurred_at.astimezone(ZoneInfo(operation.event_timezone))
    except OverflowError:
        raise LaborCheckInputRejected("malformed", "Choose a representable event date") from None
    normalized = RecordCreate.model_validate({
        "id": original.id,
        "kind": "journal",
        "title": original.title,
        "body": original.body,
        "child_id": None,
        "occurred_at": local_time,
        "data": data,
    })
    return LaborCheckCreateInput(
        operation_id=str(operation.operation_id), event_timezone=operation.event_timezone,
        record=normalized, association=association, request_fingerprint=fingerprint)

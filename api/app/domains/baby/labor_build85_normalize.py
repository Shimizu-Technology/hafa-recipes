"""Pure normalization of a Build 85 private family create into its personal journal record (#1114).

Build 85 saves every birth-day step into the baby's family space. A check, water event, labor
onset, ``other`` step or sent_home step, and any milestone with additions, starts author-only, so the server keeps it as the
author's personal journal record under the same ID. Nothing here is wired to a route yet.

The caller first locks and validates the family and personal grants and the submitted child
(``lock_build85_create`` with ``build85_original_create_hmac``), and resolves every submitted file
to an explicit private copy, then calls ``normalize_build85_private_create`` with the original
wire body. This module only shapes data:
- The create request HMAC binds the original wire, before any normalization, through
  ``build_create_request_envelope`` and ``build85_create_request_hmac``.
- The personal record keeps the ID, kind, title, body, time and details; ``child_id`` becomes
  null, ``just_me`` true and each file ID its private copy. The child is returned separately.
- It fails closed: a different child than the validated one, any ``event_id`` or
  ``own_event_id`` link, a file without a translation, an unused or reused translation, or a
  translation that keeps the family asset ID is refused. Nothing falls back to a shared write.

Bare logistics steps (left_home, checked_in, admitted) and additions to an existing shared step
are not handled here.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, Literal
from uuid import UUID

from app.domains.baby.labor_build85_mapping import build85_create_request_hmac
from app.domains.baby.labor_wire import build_create_request_envelope
from app.domains.baby.schemas import RecordCreate, water_step

Build85PrivateStep = Literal["check", "water", "labor", "other", "sent_home", "left_home", "checked_in", "admitted"]
LOGISTICS_TITLES = {
    "left_home": "Left for the hospital",
    "checked_in": "Checked in",
    "admitted": "Staying (admitted)",
}
# Only these defaults can accompany the milestone label and time on a shared create.
BARE_DEFAULTS = {"attachment_ids": [], "provenance": "caregiver_observation", "just_me": False}
BUILD85_PRIVATE_BIRTH_STEPS = frozenset({"check", "labor", "other", "sent_home"})
# Links into another space. A personal original never holds one; a visit goes in the association.
BUILD85_UNSAFE_DATA_LINKS = ("event_id", "own_event_id")

NormalizeRejectReason = Literal["not_private_step", "child_mismatch", "unsafe_reference", "asset_translation"]


class Build85NormalizeRejected(ValueError):
    """A Build 85 family create that must not become a personal record. ``reason`` picks the route's answer."""

    def __init__(self, reason: NormalizeRejectReason, message: str):
        super().__init__(message)
        self.reason = reason


@dataclass(frozen=True)
class Build85PrivateCreate:
    """The personal record to insert, the child it was logged for, and the original request HMAC."""

    record: RecordCreate
    step: Build85PrivateStep
    child_id: UUID | None
    create_request_hmac: str


def build85_private_step(kind: str, title: str, data: Mapping[str, Any], *, body: str) -> Build85PrivateStep | None:
    """Which private-default step a validated create is, or None for anything else.

    Water follows the app's ``isWaterStep``, so a logistics step carrying ``water`` is a water event.
    """
    if kind != "journal":
        return None
    step = data.get("birth_step")
    if not step:
        return None
    details = {key: value for key, value in data.items() if key != "birth_step" and value is not None}
    if water_step(title, {"birth_step": step, **details}):
        return "water"
    if step in LOGISTICS_TITLES:
        if title != LOGISTICS_TITLES[step] or body.strip():
            return step
        if any(value != BARE_DEFAULTS.get(key) for key, value in details.items()):
            return step
        return None
    return step if step in BUILD85_PRIVATE_BIRTH_STEPS else None


def _translate_attachments(source_ids: list[str], translations: Mapping[UUID, UUID]) -> list[str]:
    if any(not isinstance(key, UUID) or not isinstance(value, UUID) for key, value in translations.items()):
        raise Build85NormalizeRejected("asset_translation", "Private file translations must be UUIDs")
    sources = {str(key) for key in translations}
    targets = [str(value) for value in translations.values()]
    if len(set(targets)) != len(targets):
        raise Build85NormalizeRejected("asset_translation", "Two files cannot share one private copy")
    if sources & set(targets):
        raise Build85NormalizeRejected("asset_translation", "A family file cannot be reused as a private copy")
    if set(source_ids) != sources:
        raise Build85NormalizeRejected("asset_translation", "Every file needs exactly one private copy")
    by_source = {str(key): str(value) for key, value in translations.items()}
    return [by_source[value] for value in source_ids]


def build85_original_create_hmac(
    submitted: Mapping[str, Any],
    *,
    actor_id: str,
    family_space_id: UUID,
    family_generation: int,
    key: bytes,
) -> str:
    """The create request HMAC over the original wire, for ``lock_build85_create`` before any file is copied."""
    envelope = build_create_request_envelope(
        submitted, actor_id=actor_id, space_id=family_space_id, generation=family_generation)
    return build85_create_request_hmac(
        envelope, key=key, app_user_id=actor_id, family_space_id=family_space_id,
        family_generation=family_generation, record_id=UUID(envelope["record_id"]))


def normalize_build85_private_create(
    submitted: Mapping[str, Any],
    *,
    actor_id: str,
    family_space_id: UUID,
    family_generation: int,
    key: bytes,
    validated_child_id: UUID | None,
    private_assets: Mapping[UUID, UUID] | None = None,
) -> Build85PrivateCreate:
    """Shape a Build 85 family create into the author's personal record. Pure; no reads or writes.

    ``submitted`` is the original ``POST /records`` body. ``validated_child_id`` is the child the
    caller checked under lock. ``private_assets`` maps each submitted file ID to its private copy.
    """
    request_hmac = build85_original_create_hmac(
        submitted, actor_id=actor_id, family_space_id=family_space_id, family_generation=family_generation, key=key)
    body = RecordCreate.model_validate(dict(submitted))

    step = build85_private_step(body.kind, body.title, body.data, body=body.body)
    if step is None:
        raise Build85NormalizeRejected("not_private_step", "Only a private-default birth-day step is normalized")
    if body.child_id != validated_child_id:
        raise Build85NormalizeRejected("child_mismatch", "The child was not the one checked for this save")
    if any(body.data.get(link) is not None for link in BUILD85_UNSAFE_DATA_LINKS):
        raise Build85NormalizeRejected("unsafe_reference", "A private step cannot link into the family space")

    data = dict(body.data)
    data["just_me"] = True
    data["attachment_ids"] = _translate_attachments(list(data.get("attachment_ids") or []), private_assets or {})
    record = RecordCreate.model_validate({
        "id": body.id,
        "kind": body.kind,
        "title": body.title,
        "body": body.body,
        "child_id": None,
        "occurred_at": body.occurred_at,
        "data": data,
    })
    return Build85PrivateCreate(record=record, step=step, child_id=body.child_id, create_request_hmac=request_hmac)

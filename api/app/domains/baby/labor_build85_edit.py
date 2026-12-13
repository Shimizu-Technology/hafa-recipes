"""Locked edit of a Build 85 mapped private family step through its author's personal original (#1114).

No route calls this yet. A future ``PATCH /records/{id}`` branch for an old Build 85 family save calls
``access_for(db, actor, client="3", space_id=family, generation=..., write=True)`` and then
``edit_build85_private_record`` in the same transaction, before generic moved handling, commits on
success, and rolls back and answers from the rejection's ``reason`` otherwise. Nothing falls back to
a shared write. The reply projects ``revision`` as the mapping's ``wire_revision`` and ``child_id`` as
the association's child, the way Build 85 first saw the step, for an edit and a replay alike.

In one caller-owned transaction it:
- refuses, before any lock, a file or a link into another space on the wire;
- takes ``lock_build85_mapped_write``'s locks, which check both grants, the exact wire revision the
  client sent and the personal revision the mapping acknowledged;
- keeps what Build 85 leaves out as the generic edit does: omitted top-level fields, and omitted
  journal additions inside ``data``;
- accepts the child only as the one the association already holds, and keeps the original
  childless, author-only and file-free, with its association and lifecycle untouched;
- advances the mapping, then the original's revision and the personal feed, together;
- records a content-free 074 receipt under the actor, family generation and ``legacy_operation_id``
  for the wire revision, fingerprinting the original PATCH envelope as Build 85 sent it.

A retry after a lost reply carries the old wire revision, so the guard first finds it ``stale``. Only
then is the receipt read. It must be live, for this record, family, lifecycle and wire revision, with
the same fingerprint, and the guard must pass again at the receipt's result revision: both grants,
the mapping, the original's revision, its association and child, all locked. That returns the same
acknowledgement and writes nothing. Matching content alone never counts. A different PATCH at the old
revision, or any later edit, delete, restore, leave or newer-phone write, leaves the retry ``stale``
or ``tombstoned``, and Build 85 has to reread the step. Files, a changed child and a changed step wait
for an updated client.
"""

from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass
from typing import Literal
from uuid import UUID

from app.domains.baby.access import touch
from app.domains.baby.labor_build85_guard import Build85WriteRejected, lock_build85_mapped_write
from app.domains.baby.labor_build85_mapping import BabyLaborBuild85Mapping, advance_build85_mapping
from app.domains.baby.labor_build85_normalize import (
    BUILD85_UNSAFE_DATA_LINKS,
    Build85NormalizeRejected,
    build85_private_step,
)
from app.domains.baby.labor_storage import (
    BabyLaborAssociation,
    classify_receipt_replay,
    find_operation_receipt,
    labor_storage_available,
    record_operation_receipt,
    request_fingerprint,
)
from app.domains.baby.labor_wire import build_patch_request_envelope, legacy_operation_id
from app.domains.baby.lifecycle import now
from app.domains.baby.models import BabyRecord
from app.domains.baby.schemas import RecordCreate, RecordPatch


@dataclass(frozen=True)
class Build85PrivateEdited:
    """The edited personal original and its advanced mapping, now or by the replayed PATCH; the association is unchanged."""

    original: BabyRecord
    mapping: BabyLaborBuild85Mapping
    association: BabyLaborAssociation | None
    child_id: UUID | None
    outcome: Literal["edited", "replay"] = "edited"


def _refuse_unsafe_wire(data) -> None:
    if not isinstance(data, dict):
        return
    if data.get("attachment_ids"):
        raise Build85NormalizeRejected("asset_translation", "Build 85 private edits with files are not supported yet")
    if any(data.get(link) is not None for link in BUILD85_UNSAFE_DATA_LINKS):
        raise Build85NormalizeRejected("unsafe_reference", "A private step cannot link into the family space")


def _edited(original: BabyRecord, body: RecordPatch, linked_child: UUID | None) -> RecordCreate:
    # Here, not at the top, so the PATCH route can import this module once it's wired.
    from app.domains.baby.router import PATCH_ADDITIONS, kept_additions

    sent = body.model_fields_set
    if "child_id" in sent and body.child_id != linked_child:
        # Moving or detaching the child would change the association's lifecycle. Build 85 can't ask for that safely.
        raise Build85NormalizeRejected("child_mismatch", "The child of a Build 85 private step can't change here")
    if original.data.get("attachment_ids"):
        raise Build85NormalizeRejected("asset_translation", "This step has files that Build 85 can't keep")
    values = {key: deepcopy(getattr(original, key)) for key in RecordCreate.model_fields}
    values.update(body.model_dump(exclude_unset=True, exclude={"revision", "child_id"}))
    if isinstance(body.data, dict):
        values["data"] = kept_additions(original.data, body.data, (*PATCH_ADDITIONS["journal"], "provenance"))
        # A personal space has no caregivers to show it to, and the step stays the author's own.
        values["data"].pop("caregivers", None)
        values["data"]["just_me"] = True
    values["child_id"] = None
    edited = RecordCreate.model_validate(values)
    if edited.data.get("attachment_ids") or any(edited.data.get(link) is not None for link in BUILD85_UNSAFE_DATA_LINKS):
        raise Build85NormalizeRejected("unsafe_reference", "A private step keeps no files or links")
    step = build85_private_step(original.kind, original.title, original.data, body=original.body)
    # Water can accompany several milestones, so its classification alone cannot identify the step.
    if (step is None or original.data.get("birth_step") != edited.data.get("birth_step")
            or build85_private_step(edited.kind, edited.title, edited.data, body=edited.body) != step):
        raise Build85NormalizeRejected("not_private_step", "A Build 85 private step can't change what step it is")
    return edited


async def _replayed(db, access, record_id: UUID, body: RecordPatch, fingerprint: str, operation_id: str, *,
                    family_space_id: UUID, family_generation: int) -> Build85PrivateEdited | None:
    """The earlier acknowledgement of this exact PATCH, if it is still the step's latest; None otherwise."""
    receipt = await find_operation_receipt(
        db, app_user_id=access.actor, generation=family_generation, operation_id=operation_id)
    if (receipt is None or receipt.operation_kind != "update" or receipt.space_id != family_space_id
            or receipt.record_id != record_id or receipt.source_revision != body.revision):
        return None
    # The guard rereads every grant and row under lock, and passes only if nothing moved since this receipt.
    try:
        locked = await lock_build85_mapped_write(
            db, access, family_space_id=family_space_id, family_generation=family_generation,
            record_id=record_id, expected_wire_revision=receipt.result_revision)
    except Build85WriteRejected as rejected:
        if rejected.reason == "stale":
            return None
        raise
    decision = classify_receipt_replay(
        receipt, request_fingerprint=fingerprint, operation_kind="update",
        active_lifecycle_id=locked.mapping.lifecycle_id, record_deleted=False)
    if decision.outcome != "replay":
        return None
    association = locked.association
    return Build85PrivateEdited(locked.original, locked.mapping, association,
                                association.child_id if association else None, "replay")


async def edit_build85_private_record(
    db,
    access,
    record_id: UUID,
    body: RecordPatch,
    *,
    family_space_id: UUID,
    family_generation: int,
    key: bytes,
) -> Build85PrivateEdited:
    """Apply, or replay after a lost reply, a Build 85 family ``PATCH /records/{id}`` on the mapped personal original."""
    if not isinstance(body, RecordPatch):
        raise TypeError("body must be a RecordPatch instance")
    _refuse_unsafe_wire(body.data)
    # Bind the wire before anything is normalized.
    envelope = build_patch_request_envelope(
        body, record_id=record_id, actor_id=access.actor, space_id=family_space_id, generation=family_generation)
    fingerprint = request_fingerprint(envelope, key=key, space_id=family_space_id)
    operation_id = legacy_operation_id("update", record_id=record_id, base_revision=body.revision)
    if not await labor_storage_available(db):
        raise Build85WriteRejected("storage_unavailable", "Build 85 private checks need migration 074")
    try:
        locked = await lock_build85_mapped_write(
            db, access, family_space_id=family_space_id, family_generation=family_generation,
            record_id=record_id, expected_wire_revision=body.revision)
    except Build85WriteRejected as rejected:
        if rejected.reason != "stale":
            raise
        replayed = await _replayed(db, access, record_id, body, fingerprint, operation_id,
                                   family_space_id=family_space_id, family_generation=family_generation)
        if replayed is None:
            raise
        return replayed
    original, mapping, association, personal = locked.original, locked.mapping, locked.association, locked.personal
    linked_child = association.child_id if association else None
    edited = _edited(original, body, linked_child)
    if await find_operation_receipt(db, app_user_id=access.actor, generation=family_generation,
                                    operation_id=operation_id) is not None:
        # This revision was acknowledged before, so the step can't be back at it honestly.
        raise Build85WriteRejected("conflict", "This Build 85 edit was already recorded")

    try:
        mapping = await advance_build85_mapping(
            db, app_user_id=access.actor, family_space_id=family_space_id, family_generation=family_generation,
            record_id=record_id, personal_space_id=personal.id, personal_generation=personal.generation,
            expected_lifecycle_id=mapping.lifecycle_id, expected_wire_revision=mapping.wire_revision,
            expected_personal_revision=original.revision)
    except ValueError:
        raise Build85WriteRejected("stale", "This Build 85 check changed since it was read") from None
    for key in ("title", "body", "child_id", "occurred_at", "data"):
        setattr(original, key, getattr(edited, key))
    original.revision, original.updated_at = original.revision + 1, now()
    await touch(original, personal)
    await db.flush()
    await record_operation_receipt(
        db, app_user_id=access.actor, space_id=family_space_id, generation=family_generation,
        operation_id=operation_id, operation_kind="update", fingerprint=fingerprint, record_id=record_id,
        lifecycle_id=mapping.lifecycle_id, source_revision=body.revision, result_revision=mapping.wire_revision)
    return Build85PrivateEdited(original, mapping, association, linked_child)

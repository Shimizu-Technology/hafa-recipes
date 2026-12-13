"""Reusable batched author-only read resolver for Baby labor associations (#1114).

Resolves separate top-level ``labor_association`` projections for live personal
labor journal originals without mutating ``BabyRecord`` rows or their ``data``.

Contract invariants:
- Gated on additive ``X-Baby-Labor: 1``, ``X-Baby-Client: 3``, enabled family
  spaces, active personal parent scope, and available migration 074 storage.
- Fails closed on stale grants, demotion to caregiver, revocation, stale
  personal or child generations, deleted/mismatched children, non-null
  ``child_id`` on a personal original targeting a family child, or unrelated
  actors.
- Validates any ``visit_id`` anchor against a live same-child arrival
  (``left_home``, ``checked_in``, ``admitted``) in the exact child space and
  generation. Disappeared or invalid anchors project as ``visit_id: None``
  without ever guessing another visit.
- Executes a bounded O(1) number of batched queries regardless of batch size
  (no N+1).
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import replace
from typing import Any, NamedTuple
from uuid import UUID

from sqlalchemy import select

from app.domains.baby.access import is_labor_record
from app.domains.baby.labor_storage import (
    LABOR_PHASES,
    LABOR_TIME_PRECISIONS,
    BabyLaborAssociation,
    labor_capability_requested,
    labor_storage_available,
    project_association,
)
from app.domains.baby.lifecycle import readable_journal_children, readable_visit_events
from app.domains.baby.models import BabyChild, BabyRecord

LABOR_ASSOCIATION_FIELD = "labor_association"
LABOR_ARRIVAL_STEPS = frozenset({"left_home", "checked_in", "admitted"})


def _is_positive_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value > 0


def _active_personal_grant(access: Any) -> Any | None:
    """Return the live personal-space parent grant for a capable ``X-Baby-Client: 3`` reader."""
    if getattr(access, "enabled", False) is not True:
        return None
    if getattr(access, "client", None) != "3":
        return None
    actor = getattr(access, "actor", None)
    if not isinstance(actor, str) or not actor.strip() or actor != actor.strip():
        return None
    member = getattr(access, "member", None)
    if member is None or getattr(member, "status", None) != "active":
        return None
    personal_space_id = getattr(access, "personal_space_id", None)
    if not isinstance(personal_space_id, UUID):
        return None

    for grant in getattr(access, "spaces", ()) or ():
        space = getattr(grant, "space", None)
        if space is None:
            continue
        if grant.id != personal_space_id:
            continue
        if getattr(space, "kind", None) != "personal":
            continue
        if getattr(space, "status", None) != "active":
            continue
        if getattr(space, "created_by", None) != actor:
            continue
        if getattr(grant, "role", None) != "parent":
            continue
        if not _is_positive_int(getattr(grant, "generation", None)):
            continue
        if not _is_positive_int(getattr(grant, "access_version", None)):
            continue
        if getattr(member, "generation", None) != grant.generation:
            continue
        return grant
    return None


def _active_parent_grants(access: Any, personal_grant: Any) -> dict[UUID, Any]:
    """Return live ``parent`` space grants keyed by ``space_id``."""
    grants: dict[UUID, Any] = {}
    for grant in getattr(access, "spaces", ()) or ():
        space = getattr(grant, "space", None)
        if space is None:
            continue
        if getattr(grant, "role", None) != "parent":
            continue
        if getattr(space, "status", None) != "active":
            continue
        if not _is_positive_int(getattr(grant, "generation", None)):
            continue
        if not _is_positive_int(getattr(grant, "access_version", None)):
            continue
        kind = getattr(space, "kind", None)
        if kind == "family" or (kind == "personal" and grant.id == personal_grant.id):
            grants[grant.id] = grant
    return grants


def can_resolve_labor_associations(
    access: Any,
    headers: Mapping[str, str] | None,
) -> bool:
    """Return True when the reader requested ``X-Baby-Labor: 1`` and holds an active personal scope."""
    return labor_capability_requested(headers) and _active_personal_grant(access) is not None


def _is_eligible_personal_original(
    row: Any,
    *,
    actor: str,
    personal_space_id: UUID,
    personal_generation: int,
) -> bool:
    """True when ``row`` is a live personal labor journal original owned by ``actor``."""
    if row is None:
        return False
    if not isinstance(getattr(row, "id", None), UUID):
        return False
    if getattr(row, "deleted_at", None) is not None:
        return False
    if getattr(row, "app_user_id", None) != actor:
        return False
    if getattr(row, "space_id", None) != personal_space_id:
        return False
    if getattr(row, "generation", None) != personal_generation:
        return False
    return is_labor_record(row)


def is_valid_labor_arrival(
    arrival: Any,
    *,
    child_id: UUID,
    child_space_id: UUID,
    child_generation: int,
    is_family_space: bool,
    exclude_record_id: UUID | None = None,
) -> bool:
    """Validate that ``arrival`` is a live same-child arrival step in the exact child scope."""
    if arrival is None:
        return False
    arrival_id = getattr(arrival, "id", None)
    if not isinstance(arrival_id, UUID):
        return False
    if exclude_record_id is not None and arrival_id == exclude_record_id:
        return False
    if getattr(arrival, "deleted_at", None) is not None:
        return False
    if getattr(arrival, "kind", None) != "journal":
        return False
    data = getattr(arrival, "data", None)
    if not isinstance(data, Mapping):
        return False
    if data.get("birth_step") not in LABOR_ARRIVAL_STEPS:
        return False
    if is_family_space and data.get("just_me") is True:
        return False
    if getattr(arrival, "child_id", None) != child_id:
        return False
    if getattr(arrival, "space_id", None) != child_space_id:
        return False
    if getattr(arrival, "generation", None) != child_generation:
        return False
    return True


def _association_row_valid(
    assoc: BabyLaborAssociation,
    original: Any,
    *,
    actor: str,
    personal_grant: Any,
    child_grant: Any,
    child: Any,
) -> bool:
    if assoc.record_id != original.id:
        return False
    if assoc.app_user_id != actor or original.app_user_id != actor:
        return False
    if assoc.personal_space_id != personal_grant.id:
        return False
    if assoc.personal_generation != personal_grant.generation:
        return False
    if assoc.child_space_id != child_grant.id:
        return False
    if assoc.child_generation != child_grant.generation:
        return False
    if assoc.phase not in LABOR_PHASES or assoc.time_precision not in LABOR_TIME_PRECISIONS:
        return False
    if not _is_positive_int(assoc.revision):
        return False

    if child is None or getattr(child, "deleted_at", None) is not None:
        return False
    if getattr(child, "id", None) != assoc.child_id:
        return False
    if getattr(child, "space_id", None) != child_grant.id:
        return False
    if getattr(child, "generation", None) != child_grant.generation:
        return False

    # Cross-space child_id on a personal original targeting a family child must stay NULL.
    if getattr(child_grant.space, "kind", None) == "family":
        if getattr(original, "child_id", None) is not None:
            return False
    else:
        original_child_id = getattr(original, "child_id", None)
        if original_child_id is not None and original_child_id != assoc.child_id:
            return False
    return True


async def resolve_labor_associations(
    db: Any,
    rows: Iterable[Any],
    access: Any,
    *,
    headers: Mapping[str, str] | None = None,
    storage_available: bool | None = None,
) -> dict[UUID, dict[str, Any]]:
    """Batch-resolve author-only ``labor_association`` projections for ``rows``.

    Returns a mapping of ``record_id -> projection dict`` for eligible live
    personal labor journal originals. Never mutates ``rows`` or ORM instances,
    never guesses a replacement visit when an arrival anchor disappears, and
    executes at most one batched query per table (associations, children,
    arrivals).
    """
    if not labor_capability_requested(headers):
        return {}
    personal_grant = _active_personal_grant(access)
    if personal_grant is None:
        return {}

    actor: str = access.actor
    eligible_originals: dict[UUID, Any] = {}
    for row in rows:
        if _is_eligible_personal_original(
            row,
            actor=actor,
            personal_space_id=personal_grant.id,
            personal_generation=personal_grant.generation,
        ):
            eligible_originals[row.id] = row
    if not eligible_originals:
        return {}

    parent_grants = _active_parent_grants(access, personal_grant)
    if not parent_grants:
        return {}

    available = await labor_storage_available(db) if storage_available is None else bool(storage_available)
    if not available:
        return {}

    assoc_rows = list(
        await db.scalars(
            select(BabyLaborAssociation).where(
                BabyLaborAssociation.record_id.in_(eligible_originals.keys()),
                BabyLaborAssociation.app_user_id == actor,
                BabyLaborAssociation.personal_space_id == personal_grant.id,
                BabyLaborAssociation.personal_generation == personal_grant.generation,
                BabyLaborAssociation.child_space_id.in_(parent_grants.keys()),
            )
        )
    )
    if not assoc_rows:
        return {}

    candidate_assocs: list[tuple[BabyLaborAssociation, Any, Any]] = []
    for assoc in assoc_rows:
        original = eligible_originals.get(assoc.record_id)
        child_grant = parent_grants.get(assoc.child_space_id)
        if original is None or child_grant is None:
            continue
        if assoc.app_user_id != actor:
            continue
        if assoc.personal_space_id != personal_grant.id or assoc.personal_generation != personal_grant.generation:
            continue
        if assoc.child_generation != child_grant.generation:
            continue
        candidate_assocs.append((assoc, original, child_grant))
    if not candidate_assocs:
        return {}

    candidate_child_ids = {assoc.child_id for assoc, _, _ in candidate_assocs}
    child_rows = list(
        await db.scalars(
            select(BabyChild).where(
                BabyChild.id.in_(candidate_child_ids),
                BabyChild.deleted_at.is_(None),
                access.condition(BabyChild),
            )
        )
    )
    children_by_id = {child.id: child for child in child_rows}

    valid_assocs: list[tuple[BabyLaborAssociation, Any]] = []
    for assoc, original, child_grant in candidate_assocs:
        child = children_by_id.get(assoc.child_id)
        if _association_row_valid(
            assoc,
            original,
            actor=actor,
            personal_grant=personal_grant,
            child_grant=child_grant,
            child=child,
        ):
            valid_assocs.append((assoc, child_grant))
    if not valid_assocs:
        return {}

    candidate_visit_ids = {
        assoc.visit_id
        for assoc, _ in valid_assocs
        if assoc.visit_id is not None and assoc.visit_id != assoc.record_id
    }
    arrivals_by_id: dict[UUID, Any] = {}
    if candidate_visit_ids:
        arrival_rows = list(
            await db.scalars(
                select(BabyRecord).where(
                    BabyRecord.id.in_(candidate_visit_ids),
                    BabyRecord.deleted_at.is_(None),
                    BabyRecord.kind == "journal",
                    access.condition(BabyRecord),
                )
            )
        )
        arrivals_by_id = {arrival.id: arrival for arrival in arrival_rows}

    projections: dict[UUID, dict[str, Any]] = {}
    for assoc, child_grant in valid_assocs:
        resolved_visit_id: UUID | None = None
        if assoc.visit_id is not None and assoc.visit_id != assoc.record_id:
            arrival = arrivals_by_id.get(assoc.visit_id)
            if is_valid_labor_arrival(
                arrival,
                child_id=assoc.child_id,
                child_space_id=assoc.child_space_id,
                child_generation=assoc.child_generation,
                is_family_space=getattr(child_grant.space, "kind", None) == "family",
                exclude_record_id=assoc.record_id,
            ):
                resolved_visit_id = arrival.id
        projected = project_association(assoc, access_version=child_grant.access_version)
        if resolved_visit_id is None and projected["visit_id"] is not None:
            projected = {**projected, "visit_id": None}
        projections[assoc.record_id] = projected
    return projections


def attach_labor_association(
    result: Mapping[str, Any],
    row: Any,
    projections: Mapping[UUID, Mapping[str, Any]] | None,
) -> dict[str, Any]:
    """Attach a separate top-level ``labor_association`` without mutating ``result`` or ``row``."""
    projected = projections.get(getattr(row, "id", None)) if projections else None
    if projected is None:
        return {key: value for key, value in result.items() if key != LABOR_ASSOCIATION_FIELD}
    return {**result, LABOR_ASSOCIATION_FIELD: dict(projected)}


class LaborLinks(NamedTuple):
    """Legacy ``child_id`` and ``data.own_event_id`` links current parent grants keep on labor originals."""

    ids: frozenset[UUID] = frozenset()
    children: frozenset[UUID] = frozenset()
    visits: frozenset[UUID] = frozenset()


async def parent_labor_links(
    db: Any,
    rows: Iterable[Any],
    access: Any,
    headers: Mapping[str, str] | None,
) -> LaborLinks:
    """Batch-check a capable author's legacy links on her live personal labor originals against parent grants only.

    Ordinary Journal keeps #1027 caregiver links, and readers without ``X-Baby-Labor: 1`` are untouched. Uses the
    caller's locked grant snapshot and at most one query each for children and visits, whatever the batch size.
    """
    if not labor_capability_requested(headers):
        return LaborLinks()
    personal_grant = _active_personal_grant(access)
    if personal_grant is None:
        return LaborLinks()
    labor = [
        row
        for row in rows
        if _is_eligible_personal_original(
            row,
            actor=access.actor,
            personal_space_id=personal_grant.id,
            personal_generation=personal_grant.generation,
        )
    ]
    if not labor:
        return LaborLinks()
    ids = frozenset(row.id for row in labor)
    if not any(row.child_id or row.data.get("own_event_id") for row in labor):
        return LaborLinks(ids)
    parents = tuple(grant for grant in access.spaces if grant.role == "parent")
    link_access = replace(access, spaces=parents, member_spaces=parents)
    return LaborLinks(
        ids,
        frozenset(await readable_journal_children(db, labor, link_access)),
        frozenset(await readable_visit_events(db, labor, link_access)),
    )


def narrow_labor_links(result: Mapping[str, Any], row: Any, links: LaborLinks) -> Mapping[str, Any]:
    """Clear links on a labor original that ``links`` no longer authorizes. Never adds one back."""
    if getattr(row, "id", None) not in links.ids:
        return result
    narrowed = dict(result)
    if row.child_id not in links.children:
        narrowed["child_id"] = None
    data = narrowed.get("data")
    if isinstance(data, dict) and "own_event_id" in data and row.id not in links.visits:
        narrowed["data"] = {key: value for key, value in data.items() if key != "own_event_id"}
    return narrowed

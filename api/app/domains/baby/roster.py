"""Proof of the family roster a parent reviewed before adding a child (#1203).

Two phones adding the same missing child with different ids and nicknames must not both land. `GET /children/roster`
answers the target space's active children with an opaque value bound to that exact snapshot: the actor, their
access version there, the space, its generation and change sequence, and each active child's id and revision. A new
family create sends it back as `roster`, and the server recomputes it under the space write lock it already holds for
the save. Any write in the space since, a child landing or leaving, a return to an empty list, or a change of access,
changes the value, so the second save is refused and its parent reviews the roster again.

The value is a comparison, not a credential: it grants nothing, and access is checked as for any other write.

Enforcement (`baby_child_roster_review_enforced`) refuses a new family create without a roster, which is how build 88
and older phones save. It is read after the write lock is taken, so the linearization point is the space lock: a
request already holding it in a process that doesn't enforce may still land, and every request that takes it after
in an enforcing process is checked. Activate only after routing stops to processes that don't enforce and every
request they hold or wait on has finished or aborted. Rollback keeps enforcement on even with the new client flow off.
A roster sent while enforcement is off is still checked.
"""

from fastapi import HTTPException
from sqlalchemy import and_, select

from app.domains.baby.lifecycle import digest
from app.domains.baby.models import BabyChild, BabySpace, BabySpaceMember
from app.domains.baby.security import get_settings

ROSTER_REVIEW_REQUIRED = "roster_review_required"
ROSTER_CHANGED = "roster_changed"


def roster_review_enforced():
    return getattr(get_settings(), "baby_child_roster_review_enforced", False)


def roster_create_enabled():
    """Whether updated phones may offer the reviewed family add (#1204): only once enforcement and its own switch are on.

    A phone that doesn't see this as true, including from an API before it, adds no family child: closed by default.
    """
    return roster_review_enforced() and getattr(get_settings(), "baby_child_roster_review_ui_enabled", False)


async def roster_snapshot(db, access):
    """The target's active children and their proof, read in one statement so both come from the same snapshot."""
    target = access.target
    found = (await db.execute(
        select(BabySpace.change_seq, BabySpace.generation, BabyChild)
        .join(BabySpaceMember, BabySpaceMember.space_id == BabySpace.id)
        .where(BabySpaceMember.app_user_id == access.actor, BabySpaceMember.status == "active",
               BabySpaceMember.role == "parent", BabySpaceMember.access_version == target.access_version)
        .outerjoin(BabyChild, and_(
            BabyChild.space_id == BabySpace.id, BabyChild.generation == BabySpace.generation,
            BabyChild.deleted_at.is_(None)))
        .where(BabySpace.id == target.id, BabySpace.status == "active")
        .execution_options(populate_existing=True)
    )).all()
    if not found or found[0].generation != target.generation:
        raise HTTPException(409, "Baby data changed; refresh before saving")
    children = sorted((row.BabyChild for row in found if row.BabyChild is not None), key=lambda child: str(child.id))
    proof = digest({
        "v": 1, "actor": access.actor, "space": str(target.id), "generation": target.generation,
        "access_version": target.access_version, "seq": found[0].change_seq,
        "children": [[str(child.id), child.revision] for child in children],
    })
    return children, proof


async def check_roster(db, access, roster):
    """Before a new child lands: the roster this parent reviewed must be the one there now. Call under the write lock."""
    if roster is None:
        if access.target.space.kind != "family" or not roster_review_enforced():
            return
        raise HTTPException(409, {"code": ROSTER_REVIEW_REQUIRED,
                                  "message": "Check the family's children, then save again"})
    _, current = await roster_snapshot(db, access)
    if roster != current:
        raise HTTPException(409, {"code": ROSTER_CHANGED,
                                  "message": "The family's children changed. Check them, then save again"})

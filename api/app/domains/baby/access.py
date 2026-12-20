"""Space access and commit-ordered stamps. Call before locking records or assets."""

from dataclasses import dataclass, field
from types import SimpleNamespace
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import String, Text, and_, case, cast, func, literal_column, or_, select, update
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import aliased

from app.domains.baby.lifecycle import membership_for
from app.domains.baby.models import (
    BabyAttachment,
    BabyImport,
    BabyMembership,
    BabyRecord,
    BabySpace,
    BabySpaceMember,
)
from app.domains.baby.schemas import caregiver_child_details
from app.domains.baby.security import get_settings
from app.domains.baby.share_models import BabyShareCapture
from app.models.identity import AppUser

CAREGIVER_KINDS = frozenset({
    "feeding", "sleep", "diaper", "routine", "event", "contraction", "kick_session",
    "pumping", "medicine", "temperature", "growth", "milestone", "custom", "spit_up",
})
# A caregiver reads a diaper's or spit-up's log but never its photos, which can be intimate or clinical (#977), nor an event's
# papers and photos, which are checkup summaries and vaccine cards (#987). A milestone's photos and a moment are the
# family's, and reach a caregiver only on the entries a parent also shows them (#988). A bottle's photos are the parents',
# as a diaper's are, until a later choice shows them (#1242).
CAREGIVER_PHOTO_KINDS = CAREGIVER_KINDS - {"diaper", "spit_up", "event", "milestone", "feeding"}
HIDDEN_PHOTO_KINDS = CAREGIVER_KINDS - CAREGIVER_PHOTO_KINDS


# Existing labor keys on journal entries whose media stays out of Photos & papers, Today and caregiver views (#1111).
# Aligned with Ask #1128 (3059ca565): any non-null, non-empty-string value counts as labor (including false, 0, whitespace, {}).
LABOR_JOURNAL_KEYS = ("birth_step", "check", "water", "sent_home")


def _has_labor_value(value) -> bool:
    return value not in (None, "")


def is_labor_record(row) -> bool:
    """Whether a record is a labor/birth-day journal entry (has a non-null, non-empty-string labor key)."""
    if getattr(row, "kind", None) != "journal":
        return False
    data = getattr(row, "data", None)
    return isinstance(data, dict) and any(_has_labor_value(data.get(key)) for key in LABOR_JOURNAL_KEYS)


def labor_media_ids(row):
    return set(map(str, row.data.get("attachment_ids") or [])) if is_labor_record(row) else set()


async def refresh_labor_media_access(db, row, previous=frozenset()):
    # A caregiver cannot see the journal change that hides (or releases) a file on another entry.
    if row.space_id and labor_media_ids(row) != previous:
        await db.execute(update(BabySpaceMember).where(
            BabySpaceMember.space_id == row.space_id,
            BabySpaceMember.role == "caregiver",
            BabySpaceMember.status == "active",
        ).values(access_version=BabySpaceMember.access_version + 1))


def _labor_key_condition(data_column, key: str):
    return and_(
        data_column[key].astext.is_not(None),
        data_column[key].astext != "",
    )


def labor_record_condition(model=BabyRecord):
    """`is_labor_record` in SQL for JSONB `data`."""
    return and_(
        model.kind == "journal",
        or_(*(_labor_key_condition(model.data, key) for key in LABOR_JOURNAL_KEYS)),
    )


def same_attachment_scope(attachment_model, record_model=BabyRecord):
    return and_(
        record_model.generation == attachment_model.generation,
        or_(
            and_(attachment_model.space_id.is_not(None), record_model.space_id == attachment_model.space_id),
            and_(attachment_model.space_id.is_(None), record_model.app_user_id == attachment_model.app_user_id),
        ),
    )


def labor_linked_attachment(attachment_model=BabyAttachment):
    """Whether an attachment is referenced by any live labor journal entry in its own space/generation.

    Uses an aliased BabyRecord and correlates only `attachment_model` so outer queries that also join
    BabyRecord (e.g. today.usable) keep an independent FROM clause inside EXISTS.
    """
    labor_record = aliased(BabyRecord)
    return (
        select(labor_record.id)
        .where(
            same_attachment_scope(attachment_model, labor_record),
            labor_record.deleted_at.is_(None),
            labor_record_condition(labor_record),
            labor_record.data["attachment_ids"].contains(func.jsonb_build_array(cast(attachment_model.id, String))),
        )
        .correlate(attachment_model)
        .exists()
    )


def has_non_labor_attachment(record_model=BabyRecord):
    """Whether `record_model` has at least one attachment ID not referenced by any live labor entry in its scope."""
    ids = record_model.data["attachment_ids"]
    safe_ids = case((func.jsonb_typeof(ids) == "array", ids), else_=literal_column("'[]'::jsonb"))
    elem = func.jsonb_array_elements_text(safe_ids).table_valued("value").alias("non_labor_att")
    labor_record = aliased(BabyRecord)
    scope = and_(
        labor_record.generation == record_model.generation,
        or_(
            and_(record_model.space_id.is_not(None), labor_record.space_id == record_model.space_id),
            and_(record_model.space_id.is_(None), labor_record.app_user_id == record_model.app_user_id),
        ),
    )
    linked = (
        select(labor_record.id)
        .where(
            scope,
            labor_record.deleted_at.is_(None),
            labor_record_condition(labor_record),
            labor_record.data["attachment_ids"].contains(func.jsonb_build_array(elem.c.value)),
        )
        .correlate(record_model, elem)
        .exists()
    )
    return select(elem.c.value).where(~linked).correlate(record_model).exists()


async def caregiver_labor_attachments(db, rows, access) -> frozenset[str]:
    """Labor-linked attachment IDs present on rows being serialized for a caregiver."""
    if not getattr(access, "enabled", False):
        return frozenset()
    candidate_ids = [
        str(identifier)
        for row in rows
        if caregiving(row, access) and isinstance(getattr(row, "data", None), dict)
        for identifier in row.data.get("attachment_ids") or []
        if identifier
    ]
    if not candidate_ids:
        return frozenset()
    return frozenset(await labor_linked_ids(db, access, access.member.generation, candidate_ids))


async def is_labor_linked_attachment(db, row) -> bool:
    """Whether this attachment row is linked to any live labor journal entry in its own space/generation."""
    scope = (
        and_(BabyRecord.space_id == row.space_id, BabyRecord.generation == row.generation)
        if row.space_id is not None
        else and_(BabyRecord.app_user_id == row.app_user_id, BabyRecord.generation == row.generation)
    )
    found = await db.scalar(select(BabyRecord.id).where(
        scope,
        BabyRecord.deleted_at.is_(None),
        labor_record_condition(BabyRecord),
        BabyRecord.data["attachment_ids"].contains([str(row.id)]),
    ).limit(1))
    return found is not None


async def labor_linked_ids(db, access, generation, ids) -> set[str]:
    """Subset of `ids` referenced by any live labor journal entry in spaces this reader belongs to (regardless of role)."""
    wanted = sorted({str(value) for value in ids if value})
    if not wanted:
        return set()
    if getattr(access, "enabled", False):
        if not access.spaces:
            return set()
        scope = or_(*(and_(BabyRecord.space_id == grant.id, BabyRecord.generation == grant.generation)
                      for grant in access.spaces))
    else:
        scope = and_(BabyRecord.app_user_id == access.actor, BabyRecord.generation == generation)
    rows = await db.scalars(select(BabyRecord.data["attachment_ids"]).where(
        scope,
        BabyRecord.deleted_at.is_(None),
        labor_record_condition(BabyRecord),
        BabyRecord.data["attachment_ids"].op("?|")(cast(wanted, ARRAY(Text))),
    ))
    wanted_set = set(wanted)
    return {str(identifier) for value in rows if isinstance(value, list) for identifier in value if str(identifier) in wanted_set}


def shown_to_caregivers(row):
    data = getattr(row, "data", None) or {}
    if is_labor_record(row):
        return False
    return data.get("caregivers") is True and (row.kind == "milestone" or (row.kind == "journal" and data.get("moment") is True))


def shown_condition(model):
    """`shown_to_caregivers` in SQL, for the rows a caregiver may read beyond their kinds, or open the photos of."""
    return or_(and_(model.kind == "milestone", model.data.contains({"caregivers": True})),
               and_(model.kind == "journal", model.data.contains({"moment": True, "caregivers": True}), ~labor_record_condition(model)))


VISIT_PRIVATE_FIELDS = frozenset({"results", "result_status", "follow_up", "paste_origin", "clinician_age", "due_date_snapshot", "doctor", "provider_default", "provider_default_at", "for_member", "from_visit"})

# A follow-up is a reminder, not an appointment, so the visit it came from marks it as one.
VISIT_SIGNAL_FIELDS = ("results", "result_status", "follow_up", "clinician_age", "due_date_snapshot", "provider_default_at", "from_visit")
# Links a caregiver never reads on any row: which visit a number or shot was taken at, and whose visit it is. Only a
# parent sets them.
CAREGIVER_HIDDEN_LINKS = frozenset({"event_id", "for_member"})
VISIT_LINKS = ("for_member", "from_visit")


def medical_visit(data):
    """Category edits cannot declassify prior medical visit content. The birth record is the parents' too (#986)."""
    return data.get("category") == "appointment" or data.get("medical_visit") is True or data.get("birth_record") is True or any(
        data.get(key) is not None for key in VISIT_SIGNAL_FIELDS
    )


def caregiver_visit(row, access):
    return (getattr(access, "enabled", False) and getattr(row, "kind", None) == "event"
            and medical_visit(row.data or {}) and access.grant(row).role == "caregiver")


PARENTS_VISIT = "Only parents can change their own visits"


def an_appointment(data):
    """A doctor's appointment, or a series with a date that one date's change made one (a cancelled date isn't one)."""
    return data.get("category") == "appointment" or any(
        isinstance(item, dict) and not item.get("cancelled") and (item.get("overrides") or {}).get("category") == "appointment"
        for item in data.get("exceptions") or [])


def parents_visit(row, access, data=None, child_id=None):
    """A parent's own doctor visit as a caregiver reads it: there on the calendar, and never theirs to change (Dec 10).

    A family's appointment for no baby is a parent's (D3b): whoever it names, or with nobody named, whoever booked it.
    One a caregiver booked for nobody stays theirs. Pass `data` and `child_id` to ask it of an edit's result instead.
    """
    data, child_id = (row.data, row.child_id) if data is None else (data, child_id)
    if getattr(row, "kind", None) != "event" or not isinstance(data, dict) or not an_appointment(data) or child_id is not None:
        return False
    return (data.get("for_member") or row.app_user_id) != access.actor and caregiving(row, access)


def caregiver_hidden_photos(row, access):
    """A caregiver's row whose photos stay the parents': a diaper, an event's papers, or a milestone not shown to them."""
    return (getattr(access, "enabled", False) and getattr(row, "kind", None) in HIDDEN_PHOTO_KINDS
            and not shown_to_caregivers(row) and access.grant(row).role == "caregiver")


def caregiving(row, access):
    return getattr(access, "enabled", False) and access.grant(row, kinds=False).role == "caregiver"


def visit_response(row, result, access, hidden_attachments=frozenset()):
    if caregiver_visit(row, access):
        result = {**result, "body": "", "data": {key: value for key, value in result["data"].items() if key not in VISIT_PRIVATE_FIELDS}}
    if (isinstance(result.get("data"), dict) and CAREGIVER_HIDDEN_LINKS & result["data"].keys()
            and getattr(row, "kind", None) and caregiving(row, access)):
        result = {**result, "data": {key: value for key, value in result["data"].items() if key not in CAREGIVER_HIDDEN_LINKS}}
    if hidden_attachments and isinstance(result.get("data"), dict) and "attachment_ids" in result["data"] and caregiving(row, access):
        kept = [value for value in result["data"].get("attachment_ids") or [] if str(value) not in hidden_attachments]
        data = {key: value for key, value in result["data"].items() if key != "attachment_ids"}
        result = {**result, "data": {**data, "attachment_ids": kept} if kept else data}
    if caregiver_hidden_photos(row, access) and isinstance(result.get("data"), dict):
        # A caregiver still sees the photos they added themselves; the parents' stay theirs until shown.
        data = {key: value for key, value in result["data"].items() if key != "attachment_ids"}
        # Only on a milestone does a caregiver add photos, so only there are any of them hers to see.
        own = [value for value in result["data"].get("attachment_ids") or []
               if row.kind == "milestone" and str(value) in access.own_assets and str(value) not in hidden_attachments]
        result = {**result, "data": {**data, "attachment_ids": own} if own else data}
    if (getattr(access, "enabled", False) and getattr(row, "kind", None) in HIDDEN_PHOTO_KINDS
            and isinstance(result.get("data"), dict) and access.grant(row).role == "caregiver"):
        # Which of these photos are the caregiver's own uploads, so a phone that didn't upload them (her second one)
        # knows to keep them rather than take them for parents' photos it was left holding (#988).
        result = {**result, "own_attachment_ids": [value for value in result["data"].get("attachment_ids") or []
                                                   if str(value) in access.own_assets and str(value) not in hidden_attachments]}
    if getattr(row, "kind", None) == "event" and isinstance(result.get("data"), dict) and caregiving(row, access):
        # Whether it's a parent's own visit, worked out from who it's for, which a caregiver doesn't read: so her phone
        # shows no Edit on one, without being told whose it is (Dec 10).
        result = {**result, "parents_visit": parents_visit(row, access)}
    return result


def visit_for_reader(row, access, visit_links=frozenset()):
    """The row as Ask reads it. Her own link to a family visit stays only where `readable_visit_events` kept it."""
    if isinstance(row.data, dict) and "own_event_id" in row.data and row.id not in visit_links:
        row = SimpleNamespace(**{**row.__dict__, "data": {key: value for key, value in row.data.items() if key != "own_event_id"}})
    hidden = isinstance(row.data, dict) and CAREGIVER_HIDDEN_LINKS & row.data.keys() and caregiving(row, access)
    if not (hidden or caregiver_visit(row, access) or caregiver_hidden_photos(row, access)):
        return row
    return SimpleNamespace(**{**row.__dict__, **visit_response(row, {"body": row.body, "data": row.data}, access)})


def family_enabled():
    return getattr(get_settings(), "baby_family_enabled", False)


def family_open_to(actor):
    """BABY_FAMILY_TEST_USERS, a rollout gate for the rehearsal. Unset or blank is open to everyone."""
    listed = {item.strip() for item in (getattr(get_settings(), "baby_family_test_users", "") or "").split(",")}
    listed.discard("")
    return not listed or actor in listed


class AccessChanged(HTTPException):
    def __init__(self):
        super().__init__(409, "Baby access changed; retry before saving")


@dataclass(frozen=True)
class SpaceAccess:
    space: BabySpace
    role: str
    access_version: int
    db: object
    transaction: object = None

    @property
    def id(self):
        return self.space.id

    @property
    def generation(self):
        return self.space.generation


@dataclass(frozen=True)
class BabyAccess:
    actor: str
    member: BabyMembership
    spaces: tuple[SpaceAccess, ...]
    target: SpaceAccess | None
    enabled: bool
    client: str | None
    member_spaces: tuple[SpaceAccess, ...] = ()
    locked_spaces: tuple[SpaceAccess, ...] = ()
    # A caregiver's own uploads in the families they help in, which they always see on a record (#988).
    own_assets: frozenset[str] = frozenset()
    # Rolling back a savepoint releases locks acquired inside it even if the outer transaction survives.
    lock_savepoint: object = None
    # A caregiver's revisions of records whose parents changed only photos hidden from them (viewer_revisions.py).
    viewer_revisions: dict = field(default_factory=dict, compare=False)

    @property
    def personal_space_id(self):
        return self.member.personal_space_id

    def check_generation(self, generation):
        expected = self.target.generation if self.enabled else self.member.generation
        if generation != expected:
            raise HTTPException(409, "Baby data changed; refresh before saving")

    def condition(self, model, *, photos=False):
        """Rows this reader may see. With `photos`, only the records whose attachments it may open."""
        if not self.enabled:
            return and_(model.app_user_id == self.actor, model.generation == self.member.generation)
        conditions = []
        for grant in self.spaces:
            condition = and_(model.space_id == grant.id, model.generation == grant.generation)
            if grant.role == "caregiver" and hasattr(model, "kind"):
                condition = and_(condition, or_(model.kind.in_(CAREGIVER_PHOTO_KINDS if photos else CAREGIVER_KINDS), shown_condition(model)))
            if grant.role == "caregiver" and model in (BabyImport, BabyShareCapture):
                condition = and_(condition, model.app_user_id == self.actor)
            conditions.append(condition)
        return or_(*conditions) if conditions else False

    def grant(self, row, *, kinds=True):
        for grant in self.spaces:
            if row.space_id == grant.id and row.generation == grant.generation:
                if grant.role == "caregiver" and isinstance(row, (BabyImport, BabyShareCapture)) and row.app_user_id != self.actor:
                    continue
                if not kinds or grant.role != "caregiver" or not hasattr(row, "kind") or row.kind in CAREGIVER_KINDS or shown_to_caregivers(row):
                    return grant
        raise HTTPException(404, "Item unavailable")

    async def row(self, db, model, identifier, *, write=False):
        query = select(model).where(model.id == identifier, self.condition(model))
        if write:
            query = query.with_for_update()
        row = await db.scalar(query.execution_options(populate_existing=True))
        if row is None or getattr(row, "deleted_at", None) is not None:
            raise HTTPException(404, "Item unavailable")
        if write and self.enabled and hasattr(row, "kind") and row.kind not in CAREGIVER_KINDS and self.grant(row).role == "caregiver":
            # A moment a parent shows a caregiver is theirs to see, not to change.
            raise HTTPException(403, "Only a parent can change this")
        if write and self.enabled and row.space_id != self.target.id:
            from fastapi.encoders import jsonable_encoder

            details = {"code": "moved", "space_id": str(row.space_id),
                       "generation": row.generation, "revision": getattr(row, "revision", None)}
            details["record"] = jsonable_encoder({key: getattr(row, key) for key in (
                "id", "kind", "title", "body", "child_id", "occurred_at", "data", "revision",
                "created_at", "updated_at", "space_id", "generation", "name", "birth_date", "due_date", "details") if hasattr(row, key)})
            stored = details["record"].get("details")
            if isinstance(stored, dict) and (shown := caregiver_child_details(stored)) != stored:
                # A baby's hospital papers and doctor's after-hours number stay the parents', in this answer as in every
                # other (#986, #893).
                try:
                    caregiving = self.grant(row, kinds=False).role == "caregiver"
                except HTTPException:
                    caregiving = True
                if caregiving:
                    details["record"]["details"] = shown
            if hasattr(row, "kind"):
                # The same reader's view as any other answer: a caregiver's visit without its private fields or a
                # number's visit link, and a caregiver's diaper or unshown milestone without its photos.
                hidden_attachments = await caregiver_labor_attachments(db, [row], self)
                from app.domains.baby.lifecycle import readable_visit_events
                from app.domains.baby.viewer_revisions import load, translated

                await load(db, self, [row])
                visible = visit_response(row, details["record"], self, hidden_attachments)
                details["record"] = jsonable_encoder(translated(visible, row, self))
                details["revision"] = details["record"].get("revision")

                if isinstance(details["record"].get("data"), dict) and "own_event_id" in details["record"]["data"] and row.id not in await readable_visit_events(db, [row], self):
                    details["record"]["data"] = {key: value for key, value in details["record"]["data"].items() if key != "own_event_id"}
            if getattr(row, "kind", None) == "journal" and row.child_id:
                from app.domains.baby.models import BabyChild

                readable = await db.scalar(select(BabyChild.id).where(
                    BabyChild.id == row.child_id, self.condition(BabyChild),
                    BabyChild.deleted_at.is_(None)))
                if readable is None:
                    details["record"]["child_id"] = None
            raise HTTPException(409, details)
        return row


async def _spaces(db, actor, inactive_personal=None):
    return list((await db.execute(
        select(BabySpace, BabySpaceMember.role, BabySpaceMember.access_version)
        .join(BabySpaceMember, BabySpaceMember.space_id == BabySpace.id)
        .where(BabySpaceMember.app_user_id == actor, BabySpaceMember.status == "active",
               or_(BabySpace.status == "active", BabySpace.id == inactive_personal))
        .order_by(BabySpace.id)
        .execution_options(populate_existing=True)
    )).all())


def _snapshot(rows):
    return tuple((space.id, space.generation, role, version) for space, role, version in rows)


async def access_for(db, actor, *, client=None, space_id=None, stored_space_id=None,
                     generation=None, write=False, bootstrap=False, actor_ids=(), active=True, extra_space_ids=(), poll=False, personal_refresh=False):
    """Discover, lock users ascending, lock spaces ascending, then recheck access.

    Workers and capabilities pass their stored destination; request headers cannot
    redirect them. Callers discovering other affected actors pass all actor_ids
    before taking any lock. Record/asset discovery must also be rechecked by callers.
    """
    if not family_enabled():
        member = await membership_for(db, actor, generation=generation, write=write, active=active)
        return BabyAccess(actor, member, (), None, False, client)
    member = await membership_for(db, actor, active=active)
    discovered = await _spaces(db, actor, member.personal_space_id if not active else None)
    locked = []
    if write:
        # Extra destinations come only from server-discovered actor-owned capabilities.
        personal_id = None
        if member.personal_space_id is None:
            personal_id = await db.scalar(select(BabySpace.id).where(
                BabySpace.created_by == actor, BabySpace.kind == "personal"))
        lock_ids = sorted({space.id for space, _, _ in discovered} | set(extra_space_ids)
                          | ({personal_id} if personal_id is not None else set()))
        # All writers in this domain use this order, including short worker claims.
        affected = set(await db.scalars(select(BabySpaceMember.app_user_id).where(
            BabySpaceMember.space_id.in_(lock_ids))))
        if personal_refresh:
            # Match Python's sorted user IDs even on a locale-aware database.
            # Keep the two lock stages separate and include former members.
            users = {actor, *actor_ids, *affected}
            found = set(await db.scalars(
                select(AppUser.id).where(AppUser.id.in_(users))
                .order_by(AppUser.id.collate("C")).with_for_update(key_share=poll)
            ))
            if actor not in found:
                raise HTTPException(404, "Account unavailable")
            if found != users:
                raise AccessChanged()
            spaces = await db.scalars(
                select(BabySpace).where(BabySpace.id.in_(lock_ids))
                .order_by(BabySpace.id).with_for_update()
            )
            locked.extend(SpaceAccess(space, "internal", 0, db, db.get_transaction()) for space in spaces)
        else:
            for identifier in sorted({actor, *actor_ids, *affected}):
                if await db.scalar(select(AppUser.id).where(AppUser.id == identifier).with_for_update(key_share=poll)) is None:
                    if identifier == actor:
                        raise HTTPException(404, "Account unavailable")
                    raise AccessChanged()
            for identifier in lock_ids:
                space = await db.scalar(select(BabySpace).where(BabySpace.id == identifier).with_for_update())
                if space is not None:
                    locked.append(SpaceAccess(space, "internal", 0, db, db.get_transaction()))
        affected_after = set(await db.scalars(select(BabySpaceMember.app_user_id).where(
            BabySpaceMember.space_id.in_(lock_ids))))
        if affected_after != affected:
            raise AccessChanged()
        before = _snapshot(discovered)
        member = await membership_for(db, actor, active=active)
        provisioned = None
        if member.personal_space_id is None:
            # A read that settles queued IDs cannot rely on a space created
            # inside its own rollback-only transaction.
            if personal_refresh:
                raise HTTPException(409, "Open Baby to initialize your personal space")
            from app.domains.baby.spaces import ensure_personal_space

            provisioned = await ensure_personal_space(db, member)
            if provisioned.id not in {grant.id for grant in locked}:
                locked.append(SpaceAccess(provisioned, "internal", 0, db, db.get_transaction()))
        discovered = await _spaces(db, actor, member.personal_space_id if not active else None)
        after = _snapshot(discovered)
        if provisioned is not None:
            before = tuple(value for value in before if value[0] != provisioned.id)
            after = tuple(value for value in after if value[0] != provisioned.id)
        if before != after:
            raise AccessChanged()
        member = await membership_for(db, actor, active=active)
    try:
        requested = UUID(str(space_id)) if space_id is not None else None
        stored = UUID(str(stored_space_id)) if stored_space_id is not None else None
    except ValueError:
        raise HTTPException(422, "Choose a valid Baby space") from None
    if stored is not None:
        if requested is not None and requested != stored:
            raise HTTPException(409, "Baby space does not match the stored destination")
        destination = stored
    elif client == "3":
        if write and not bootstrap and requested is None:
            raise HTTPException(422, "X-Baby-Space is required")
        destination = requested if not bootstrap else None
    else:
        destination = member.personal_space_id
        if requested is not None and requested != destination:
            raise HTTPException(403, "This client can only use its personal space")
    grants = tuple(SpaceAccess(space, role, version, db, db.get_transaction() if write else None)
                   for space, role, version in discovered)
    member_spaces = grants
    if stored is not None or client != "3":
        grants = tuple(grant for grant in grants if grant.id == destination)
    target = next((grant for grant in grants if grant.id == destination), None)
    if destination is not None and target is None:
        raise HTTPException(403, "Baby space unavailable")
    if write and not bootstrap and target is None:
        raise HTTPException(409, "Open Baby to initialize your personal space")
    if write and target is not None and target.space.kind == "personal" and target.id != member.personal_space_id:
        raise HTTPException(403, "Another person's personal space cannot be changed")
    if generation is not None:
        if target is None:
            raise HTTPException(422, "Choose a Baby space before checking its generation")
        if generation != target.generation:
            raise HTTPException(409, "Baby data changed; refresh before saving")
    if write:
        db.info["baby_family_write"] = True
    # Personal refresh only serializes originals in the actor’s personal space.
    helping = [] if personal_refresh else [grant.id for grant in grants if grant.role == "caregiver"]
    own_assets = frozenset(str(value) for value in await db.scalars(select(BabyAttachment.id).where(
        BabyAttachment.app_user_id == actor, BabyAttachment.space_id.in_(helping),
        BabyAttachment.state == "ready",
        ~labor_linked_attachment(BabyAttachment)))) if helping else frozenset()
    return BabyAccess(actor, member, grants, target, True, client, member_spaces, tuple(locked), own_assets,
                      lock_savepoint=db.get_nested_transaction() if write else None)


async def touch(row, space):
    """Stamp a changed row while retaining its space lock until commit/rollback.

    A disabled gate supplies None. Sequence updates use UPDATE ... RETURNING,
    never an in-memory counter that could race or be reused after rollback.
    """
    if space is None:
        return
    if space.transaction is None or space.db.get_transaction() is not space.transaction:
        raise RuntimeError("touch requires the current access_for write transaction")
    if row.generation != space.generation:
        raise RuntimeError("touch destination does not match the row")
    await _stamp(row, space)


async def _stamp(row, space):
    """Stamp recovery rows even when their stored generation has been retired."""
    db = space.db
    if space.transaction is None or db.get_transaction() is not space.transaction:
        raise RuntimeError("touch requires the current access_for write transaction")
    if row is not space.space and row.space_id != space.id:
        raise RuntimeError("touch destination does not match the row")
    with db.no_autoflush:
        row.change_seq = await db.scalar(update(BabySpace).where(BabySpace.id == space.id)
                                         .values(change_seq=BabySpace.change_seq + 1)
                                         .returning(BabySpace.change_seq))
    db.add(row)
    db.info.setdefault("baby_touched_rows", {})[id(row)] = db.sync_session.get_transaction()

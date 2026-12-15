"""Hashed, single-use family invitations. No token is stored or returned on list."""
import hashlib
import logging
import secrets
from datetime import datetime, timedelta
from typing import Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.encoders import jsonable_encoder
from pydantic import Field
from sqlalchemy import func, select, text
from sqlalchemy.exc import SQLAlchemyError

from app.domains.baby import security
from app.domains.baby.access import SpaceAccess, access_for, family_enabled, family_open_to, touch
from app.domains.baby.dependencies import Database, Generation, User
from app.domains.baby.family_router import FamilyAccess, require_family_client
from app.domains.baby.lifecycle import now
from app.domains.baby.models import BabyMembership, BabySpaceInvite, BabySpaceMember
from app.domains.baby.moves import create_family, require_contract, rotate_credentials
from app.domains.baby.schemas import DomainModel
from app.domains.baby.share_models import BabyShareCredential

logger = logging.getLogger(__name__)
DISCLOSURE_VERSION = 3
# Version 3 is for #989, where a parent's new entries start shared. A build that doesn't ask for 3 keeps version 2's words.
DISCLOSURES = {
    2: "Shared family entries are available to every parent and to each parent’s Ask when AI is enabled. Your own journal and anything marked Just me stay private.",
    3: "Shared family entries are available to every parent and to each parent’s Ask when AI is enabled. A parent’s new entries start shared with the family. Each parent can change that for themselves in Settings → Sharing → “New entries start as”, and any note, post, question or event can be marked Just me when it’s written. Anything marked Just me stays private.",
}


def shown(version):
    """The words a build sending this version shows. 1 is a build from before version 2, which shows the API's words."""
    return min(max(version, 2), DISCLOSURE_VERSION)


class InviteRoute(security.BabyRoute):
    def get_route_handler(self):
        original = super().get_route_handler()
        async def handler(request):
            if not family_enabled():
                raise HTTPException(404, "Not found")
            if request.method == "POST" and not getattr(security.get_settings(), "baby_invites_enabled", False):
                raise HTTPException(404, "Not found")
            if request.headers.get("X-Baby-Client") != "3":
                raise HTTPException(403, "Update Baby before using family invitations")
            return await original(request)
        return handler


router = APIRouter(tags=["baby"], route_class=InviteRoute)


async def invites_open(user: User):
    """Someone outside BABY_FAMILY_TEST_USERS gets what invites off gives everyone."""
    if not family_open_to(user.id):
        raise HTTPException(404, "Not found")


LISTED_ONLY = [Depends(invites_open)]


class InviteCreate(DomainModel):
    role: Literal["parent", "caregiver"] = "parent"
    publish_shared: bool = False
    # A build that doesn't say gets version 2's words, the newest from before 3.
    disclosure_version: Literal[1, 2, 3] = 2


class InviteCode(DomainModel):
    code: str = Field(min_length=16, max_length=100)


class InviteAccept(InviteCode):
    disclosure_version: Literal[1, 2, 3]


def token_hash(code):
    return hashlib.sha256(code.encode()).hexdigest()


def available(invite):
    if invite is None or invite.revoked_at is not None or invite.used_at is not None or invite.expires_at <= now():
        raise HTTPException(409, "This invitation is unavailable; ask for a new one")


def parent_space(access, space_id):
    require_family_client(access)
    grant = next((g for g in access.spaces if g.id == space_id and g.space.kind == "family"), None)
    if grant is None:
        raise HTTPException(404, "Family unavailable")
    if grant.role != "parent":
        raise HTTPException(403, "Only parents can manage invitations")
    if access.target is not None and access.target.id != space_id:
        raise HTTPException(409, "Baby space does not match the stored destination")
    return grant


async def record_disclosure(db, access, invite, version, *, action):
    entry = {"invite_id": str(invite.id), "space_id": str(invite.space_id), "version": shown(version),
             "accepted_at": now().isoformat(), "role": invite.role, "action": action}
    access.member.profile = {**access.member.profile,
        "family_disclosures": [*access.member.profile.get("family_disclosures", []), entry]}
    personal = next(g for g in access.spaces if g.id == access.personal_space_id)
    await touch(personal.space, personal)


MEMBERSHIP_KEY_DOMAIN = b"hafa-baby/family-membership-key/v1"


def membership_key(actor, space_id, family_generation, account_generation, disclosures):
    """An opaque name for one stretch of this person's parent membership of one family (#1114).

    A phone tells a leave and rejoin from an ordinary access_version change with it, so it holds through those
    changes and differs after a rejoin, even into the same generation. A rejoin always appends an accept disclosure
    in the transaction that reactivates the link, so the newest one for this family marks it. A creator, or a
    member from before disclosures, has none until their first rejoin. The account generation moves with an erase,
    which clears the profile, so an erased-then-rejoined account never repeats an earlier key. None when the newest
    entry can't be read. It's a hint for the phone's drafts, never an authorization.
    """
    if disclosures is not None and not isinstance(disclosures, list):
        return None
    anchor = "origin"
    for entry in reversed(disclosures or []):
        if isinstance(entry, dict) and entry.get("action") == "accept" and entry.get("space_id") == str(space_id):
            try:
                anchor = f"invite:{UUID(str(entry.get('invite_id')))}"
            except ValueError:
                return None
            break
    parts = (actor, str(space_id), str(family_generation), str(account_generation), anchor)
    return "mk1_" + hashlib.sha256(b"\0".join([MEMBERSHIP_KEY_DOMAIN, *(part.encode() for part in parts)])).hexdigest()


async def membership_keys(db, access):
    """Keys for the caller's active parent grants in families, read in one statement with their links.

    One statement sees the profile and the link at one moment, so a concurrent rejoin can't pair an old key with the
    new access_version. A grant whose link has moved on since `access` read it gets no key, and the phone falls back
    to treating its access_version as the membership.
    """
    families = {g.id: g for g in access.spaces if g.space.kind == "family" and g.role == "parent"}
    if not families:
        return {}
    rows = await db.execute(select(BabySpaceMember.space_id, BabySpaceMember.access_version, BabyMembership.generation,
                                   BabyMembership.profile["family_disclosures"])
        .join(BabyMembership, BabyMembership.app_user_id == BabySpaceMember.app_user_id)
        .where(BabySpaceMember.app_user_id == access.actor, BabySpaceMember.space_id.in_(families),
               BabySpaceMember.status == "active", BabySpaceMember.role == "parent"))
    keys = {}
    for space_id, version, account_generation, disclosures in rows:
        grant = families[space_id]
        if version == grant.access_version and (key := membership_key(
                access.actor, space_id, grant.generation, account_generation, disclosures)):
            keys[space_id] = key
    return keys


def summary(row):
    return {"id": row.id, "role": row.role, "expires_at": row.expires_at,
            "used_at": row.used_at, "revoked_at": row.revoked_at}


MAX_PHONES = 16
CREDENTIAL_DAYS = 30
# How long a sighting of an older client holds up Create family, unless she's answered it.
OLDER_CLIENT_DAYS = 14
OLDER_CLIENT_NOTE_EVERY = timedelta(hours=1)


def note_phone_ready(member, installation):
    """This installation asked for its credential as client 3, so it's updated and rebound."""
    phones = {**member.profile.get("family_phones", {}), installation: now().isoformat()}
    newest = sorted(phones, key=phones.get)[-MAX_PHONES:]
    member.profile = {**member.profile, "family_phones": {key: phones[key] for key in newest}}


async def note_older_client(db, member):
    """This account was just seen on a client below 3: at a POST bootstrap or a credential request.

    It takes back any readiness and any answer she gave, since neither can speak for a phone seen
    since. It asks every 15 seconds, so an unchanged sighting is only written hourly. Callers hold the
    owner lock, so a racing profile edit can't lose the note. A failure here mustn't cost her the
    request, and the phone will be seen again on its next one.
    """
    profile, stamp = member.profile, now()
    seen = profile.get("older_client_at")
    if (seen and datetime.fromisoformat(seen) > stamp - OLDER_CLIENT_NOTE_EVERY
            and not profile.get("family_phones") and not profile.get("older_client_confirmed_at")):
        return
    try:
        async with db.begin_nested():
            await db.execute(text("UPDATE baby_memberships SET profile = (profile - 'family_phones' - 'older_client_confirmed_at')"
                                  " || jsonb_build_object('older_client_at', cast(:stamp as text)) WHERE app_user_id = :actor"),
                             {"stamp": stamp.isoformat(), "actor": member.app_user_id})
    except SQLAlchemyError:
        logger.warning("Couldn't note an older Baby client", exc_info=False)


def recent_older_client(profile):
    """When an older client was last seen, if that's recent and she hasn't answered it since."""
    seen, confirmed = profile.get("older_client_at"), profile.get("older_client_confirmed_at")
    if not seen or datetime.fromisoformat(seen) <= now() - timedelta(days=OLDER_CLIENT_DAYS):
        return None
    return None if confirmed and datetime.fromisoformat(confirmed) >= datetime.fromisoformat(seen) else seen


async def family_readiness(db, access, installation=None):
    """Whether this account's phones can follow its baby into a family.

    The API can't see sessions, but it can see clients. A client below 3 seen in the last two weeks
    blocks, by any bootstrap or credential request, until she answers it. Separately, every iOS build
    asks for a share credential when it opens: one that hasn't asked as client 3 is outdated, and one
    whose credential expired hasn't opened in a month, so nobody can say. Either blocks too. This can't
    prove every phone is updated, so F10 still has a person check: both phones, by eye.
    """
    rows = await db.scalars(select(BabyShareCredential).where(
        BabyShareCredential.app_user_id == access.actor, BabyShareCredential.revoked_at.is_(None)))
    profile = access.member.profile
    ready = profile.get("family_phones", {})
    phones = [{"id": str(row.id), "state": "unknown" if row.expires_at <= now() else "ready" if row.installation_hash in ready else "outdated",
               "last_seen": row.expires_at - timedelta(days=CREDENTIAL_DAYS),
               "this_phone": row.installation_hash == installation} for row in rows]
    older = recent_older_client(profile)
    return {"ready": not older and all(phone["state"] == "ready" for phone in phones), "phones": phones, "older_client_at": older}


async def check_invite_creation(db, access, body, generation):
    """Run cheap admission before staging and again under the write locks."""
    access.check_generation(generation)
    await require_contract(db)
    existing = [g for g in access.spaces if g.space.kind == "family"]
    if not existing and not body.publish_shared:
        raise HTTPException(422, "Review what becomes shared before creating your family")
    if not existing:
        state = await family_readiness(db, access)
        if not state["ready"]:
            raise HTTPException(409, jsonable_encoder({"code": "phones_not_ready", **state}))
    return existing


@router.post("/family/invites", status_code=201, dependencies=LISTED_ONLY)
async def create_invite(body: InviteCreate, user: User, db: Database, generation: Generation,
                        access: FamilyAccess = None, disclosure_version: int | None = Query(None, ge=1, le=DISCLOSURE_VERSION)):
    """A build from version 3 on says its version in the query, which an API from before it ignores, so the body stays valid there."""
    version = shown(body.disclosure_version if disclosure_version is None else disclosure_version)
    existing = await check_invite_creation(db, access, body, generation)
    space = await create_family(db, access)
    # create_family enforces parent access, including first-invite replay.
    pending = await db.scalar(select(func.count()).select_from(BabySpaceInvite).where(
        BabySpaceInvite.space_id == space.id, BabySpaceInvite.used_at.is_(None),
        BabySpaceInvite.revoked_at.is_(None), BabySpaceInvite.expires_at > now()))
    if pending >= 10:
        raise HTTPException(429, "Revoke an unused invitation before creating another")
    code = "hfbi_v1." + secrets.token_urlsafe(24)
    row = BabySpaceInvite(id=uuid4(), space_id=space.id, created_by=user.id,
        token_hash=token_hash(code), role=body.role, expires_at=now() + timedelta(days=7))
    db.add(row)
    if not existing:
        await record_disclosure(db, access, row, version, action="create")
    await touch(space, SpaceAccess(space, "parent", 1, db, db.get_transaction()))
    await db.commit()
    return {**summary(row), "space_id": space.id, "generation": space.generation, "code": code,
            "disclosure_version": version, "disclosure": DISCLOSURES[version]}


@router.get("/family/readiness")
async def readiness(user: User, db: Database, access: FamilyAccess = None, installation_id: UUID | None = None):
    require_family_client(access)
    from app.domains.baby.share_router import token_hash as installation_hash

    return await family_readiness(db, access, installation_hash(str(installation_id)) if installation_id else None)


class PhonesConfirmed(DomainModel):
    installation_id: UUID | None = None


@router.post("/family/phones/confirm", dependencies=LISTED_ONLY)
async def confirm_phones(body: PhonesConfirmed, user: User, db: Database, access: FamilyAccess = None):
    """She says the older phone is updated or gone. Its credential stops, and so does the sighting, until a new one."""
    require_family_client(access)
    from app.domains.baby.share_router import token_hash as installation_hash

    here = installation_hash(str(body.installation_id)) if body.installation_id else None
    ready = access.member.profile.get("family_phones", {})
    for row in await db.scalars(select(BabyShareCredential).where(BabyShareCredential.app_user_id == access.actor,
            BabyShareCredential.revoked_at.is_(None))):
        if row.installation_hash != here and (row.installation_hash not in ready or row.expires_at <= now()):
            row.revoked_at = now()
            await touch(row, next(g for g in access.locked_spaces + access.spaces if g.id == row.space_id))
    access.member.profile = {**access.member.profile, "older_client_confirmed_at": now().isoformat()}
    await db.commit()
    return {"confirmed": True}


@router.post("/family/invites/preview", dependencies=LISTED_ONLY)
async def preview_invite(body: InviteCode, user: User, db: Database, disclosure_version: int = 1):
    """A build asks for the words it shows in the query, which an API from before version 3 ignores."""
    row = await db.scalar(select(BabySpaceInvite).where(BabySpaceInvite.token_hash == token_hash(body.code)))
    available(row)
    name = await db.scalar(select(BabyMembership.profile["display_name"].as_string())
                           .where(BabyMembership.app_user_id == row.created_by)) if row.created_by else None
    name = (name or "").strip()
    return {"role": row.role, "expires_at": row.expires_at,
            "invitation": f"{name} invited you to their family." if name else "You’ve been invited to a family.",
            "disclosure_version": shown(disclosure_version), "disclosure": DISCLOSURES[shown(disclosure_version)]}


@router.post("/family/invites/accept", dependencies=LISTED_ONLY)
async def accept_invite(body: InviteAccept, request: Request, user: User, db: Database, generation: Generation):
    row = await db.scalar(select(BabySpaceInvite).where(BabySpaceInvite.token_hash == token_hash(body.code)))
    available(row)
    identifier, family_id = row.id, row.space_id
    extra = set(await db.scalars(select(BabyShareCredential.space_id).where(
        BabyShareCredential.app_user_id == user.id, BabyShareCredential.revoked_at.is_(None))))
    access = await access_for(db, user.id, client="3", space_id=request.headers.get("X-Baby-Space"),
        generation=generation, write=True, extra_space_ids={family_id, *extra} - {None})
    await require_contract(db)
    if access.target.id != access.personal_space_id:
        raise HTTPException(422, "Accept an invitation from your personal space")
    if any(g.space.kind == "family" for g in access.spaces):
        raise HTTPException(409, "Leave your current family before joining another")
    state = await family_readiness(db, access)
    if not state["ready"]:
        raise HTTPException(409, jsonable_encoder({"code": "phones_not_ready", **state}))
    row = await db.get(BabySpaceInvite, identifier, populate_existing=True, with_for_update=True)
    available(row)
    family = next((g for g in access.locked_spaces if g.id == family_id and g.space.status == "active"), None)
    if family is None:
        raise HTTPException(409, "This family is unavailable")
    link = await db.get(BabySpaceMember, (family_id, user.id))
    if link is None:
        link = BabySpaceMember(space_id=family_id, app_user_id=user.id, role=row.role, status="active", access_version=1)
        db.add(link)
    else:
        if link.role != row.role:
            from app.domains.baby.viewer_revisions import forget_role

            await forget_role(db, family_id, user.id)
        link.role, link.status, link.access_version = row.role, "active", link.access_version + 1
    row.used_at = now()
    await record_disclosure(db, access, row, body.disclosure_version, action="accept")
    await rotate_credentials(db, access)
    await touch(family.space, family)
    await db.commit()
    return {"space_id": family_id, "generation": family.generation, "role": link.role,
            "access_version": link.access_version}


@router.get("/family/{space_id}/invites")
async def list_invites(space_id: UUID, user: User, db: Database, access: FamilyAccess = None):
    parent_space(access, space_id)
    rows = await db.scalars(select(BabySpaceInvite).where(BabySpaceInvite.space_id == space_id)
                           .order_by(BabySpaceInvite.expires_at.desc()).limit(100))
    return {"items": [summary(row) for row in rows]}


@router.delete("/family/{space_id}/invites/{identifier}")
async def revoke_invite(space_id: UUID, identifier: UUID, user: User, db: Database,
                        generation: Generation, access: FamilyAccess = None):
    grant = parent_space(access, space_id)
    access.check_generation(generation)
    row = await db.get(BabySpaceInvite, identifier, populate_existing=True, with_for_update=True)
    if row is None or row.space_id != space_id:
        raise HTTPException(404, "Invitation unavailable")
    if row.used_at is None and row.revoked_at is None:
        row.revoked_at = now()
        await touch(grant.space, grant)
    await db.commit()
    return {"revoked": True}


@router.get("/family/{space_id}/members")
async def list_members(space_id: UUID, user: User, db: Database, access: FamilyAccess = None):
    parent_space(access, space_id)
    rows = await db.execute(select(BabySpaceMember, BabyMembership.profile["display_name"].as_string())
        .join(BabyMembership, BabyMembership.app_user_id == BabySpaceMember.app_user_id)
        .where(BabySpaceMember.space_id == space_id).order_by(BabySpaceMember.app_user_id).limit(100))
    return {"items": [{"app_user_id": member.app_user_id, "role": member.role, "status": member.status,
        "access_version": member.access_version, "display_name": name or ""} for member, name in rows]}

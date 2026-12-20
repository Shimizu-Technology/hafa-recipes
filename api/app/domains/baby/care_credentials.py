"""Baby care tokens: what a widget or Live Activity on one phone may do without a Clerk session.

A token (hfbc_v1.<credential id>.<secret>) is bound to one person, one installation, one space, one child and that
space's generation. The API keeps only a namespaced sha256 of the secret. Every use checks it again: a revoked or
expired token answers 401, and so does an ended membership, a changed generation or a removed child, which also
revoke it, and so do removing or moving the child. The token authenticates only routes that ask for it with
care_token(scope), and a Clerk session never stands in for it there. Sign-out revokes it from the app: the exact
credential, with the token itself (DELETE /credentials/self), so a late one can't revoke a secret issued since; and by
installation, with Clerk, which builds before #936 use.
"""

import hashlib
import secrets
from dataclasses import dataclass
from datetime import timedelta
from typing import Annotated
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import delete, func, or_, select, text, update

from app.domains.baby.access import (
    CAREGIVER_KINDS,
    AccessChanged,
    BabyAccess,
    access_for,
    family_enabled,
)
from app.domains.baby.dependencies import Database, Generation, User
from app.domains.baby.lifecycle import now
from app.domains.baby.live_activities import drop_installations, drop_tokens
from app.domains.baby.models import BabyChild
from app.domains.baby.schemas import DomainModel
from app.domains.baby.security import BabyRoute
from app.domains.baby.sessions import SESSION_KINDS
from app.domains.baby.share_models import BabyCareCredential, BabyLiveActivityToken
from app.models.identity import AppUser

TOKEN_PREFIX = "hfbc_v1"
TOKEN_HASH_NAMESPACE = b"hafa:baby-care-token:v1\0"
INSTALLATION_HASH_NAMESPACE = b"hafa:baby-care-installation:v1\0"
CREDENTIAL_TTL = timedelta(days=30)
LAST_USED_INTERVAL = timedelta(minutes=15)
MAX_INSTALLATIONS_PER_USER = 5
# Each scope and the record kinds it reaches. Nothing here reads Journal, Library or Ask. The only delete is the
# widget's Undo (care:log): an unedited diaper the same person logged from the widget under 15 minutes ago.
CARE_SCOPES = {
    # Contractions for the expecting widget's "Contractions · last 2m ago": their times only.
    "care:read_glance": frozenset({"feeding", "diaper", "sleep", "contraction"}),
    "care:log": frozenset({"feeding", "diaper"}),
    "care:feed_action": frozenset({"feeding"}),
    "care:session_action": frozenset(SESSION_KINDS),
    "care:sleep_finish": frozenset({"sleep"}),
}
# A caregiver gets exactly the scopes whose kinds the API already lets a caregiver write.
ROLE_SCOPES = {
    "parent": tuple(CARE_SCOPES),
    "caregiver": tuple(scope for scope, kinds in CARE_SCOPES.items() if kinds <= CAREGIVER_KINDS),
}

router = APIRouter(prefix="/api/v1/baby/care", tags=["baby"], route_class=BabyRoute)
security = HTTPBearer(auto_error=False)


def token_hash(secret):
    return hashlib.sha256(TOKEN_HASH_NAMESPACE + secret.encode("ascii")).hexdigest()


def installation_hash(installation_id):
    return hashlib.sha256(INSTALLATION_HASH_NAMESPACE + str(installation_id).encode("ascii")).hexdigest()


def parse_token(token):
    """Only this versioned shape. A Clerk JWT, or another capability's token, is never one."""
    try:
        if not token or len(token) > 256:
            return None
        prefix, identifier, secret = token.split(".", 2)
        if prefix != TOKEN_PREFIX or not 40 <= len(secret) <= 128:
            return None
        if not all(c.isascii() and (c.isalnum() or c in "-_") for c in secret):
            return None
        return UUID(identifier), token_hash(secret)
    except (ValueError, TypeError):
        return None


def scopes_for(role):
    return ROLE_SCOPES.get(role, ())


def unauthorized():
    return HTTPException(401, "Reconnect the widget in Håfa Baby", headers={"WWW-Authenticate": "Bearer"})


async def care_schema_available(db):
    return bool(await db.scalar(text("SELECT to_regclass('public.baby_care_credentials') IS NOT NULL")))


async def require_schema(db):
    if not await care_schema_available(db):
        raise HTTPException(503, "Widgets are being prepared; use the app for now")


async def revoke_care_credentials(db, *conditions):
    """Retire matching live tokens in the caller's transaction. Safe before migration 068."""
    if await care_schema_available(db):
        await _revoke(db, *conditions)


async def _revoke(db, *conditions):
    """Retire matching live tokens, once the table is known to be there, and their phones' Live Activity push tokens."""
    retired = await db.execute(update(BabyCareCredential).where(BabyCareCredential.revoked_at.is_(None), *conditions)
                               .values(revoked_at=now())
                               .returning(BabyCareCredential.app_user_id, BabyCareCredential.installation_hash)
                               .execution_options(synchronize_session=False))
    await drop_installations(db, [tuple(row) for row in retired])


async def erase_care_credentials(db, owner):
    if await care_schema_available(db):
        await db.execute(delete(BabyCareCredential).where(BabyCareCredential.app_user_id == owner)
                         .execution_options(synchronize_session=False))
    await drop_tokens(db, BabyLiveActivityToken.app_user_id == owner)


def _valid(row, presented):
    return (row is not None and secrets.compare_digest(row.token_hash, presented)
            and row.revoked_at is None and row.expires_at > now())


async def _presented(db, bearer):
    parsed = parse_token(bearer.credentials) if bearer else None
    if parsed is None:
        raise unauthorized()
    await require_schema(db)
    row = await db.get(BabyCareCredential, parsed[0])
    if not _valid(row, parsed[1]):
        raise unauthorized()
    return row, parsed[1]


async def _reread(db, identifier, presented, *, lock=True):
    """Read again, locked for writes, so a revocation that committed meanwhile wins.

    A glance read takes no row lock: it holds no user lock to order it after, and must not block a revocation.
    """
    query = select(BabyCareCredential).where(BabyCareCredential.id == identifier)
    row = await db.scalar((query.with_for_update() if lock else query).execution_options(populate_existing=True))
    if not _valid(row, presented):
        raise unauthorized()
    return row


async def _retire(db, identifier, presented):
    """Retire only the secret this request validated: a renewal since then keeps the ID but not the secret."""
    await revoke_care_credentials(db, BabyCareCredential.id == identifier, BabyCareCredential.token_hash == presented)
    await db.commit()
    return unauthorized()


async def revoke_for_children(db, child_ids):
    """In the transaction that removes or moves these children, so a dead binding never holds one of the 5 slots."""
    if child_ids:
        await revoke_care_credentials(db, BabyCareCredential.child_id.in_(list(child_ids)))
        await drop_tokens(db, BabyLiveActivityToken.child_id.in_(list(child_ids)))


@dataclass(frozen=True)
class CareContext:
    """A live care token, the access it runs as, and the scopes its holder's role still grants."""
    credential: BabyCareCredential
    access: BabyAccess
    scopes: frozenset


def care_token(scope):
    """The dependency A2's care routes use. It reads only the Authorization header; space headers never redirect it."""
    if scope not in CARE_SCOPES:
        raise ValueError(scope)

    async def dependency(db: Database,
                         bearer: Annotated[HTTPAuthorizationCredentials | None, Depends(security)]) -> CareContext:
        row, presented = await _presented(db, bearer)
        if not family_enabled():
            raise unauthorized()
        identifier, actor, space_id, generation = row.id, row.app_user_id, row.space_id, row.generation
        write = scope != "care:read_glance"
        try:
            access = await access_for(db, actor, stored_space_id=space_id, write=write)
            access.check_generation(generation)
        except AccessChanged:
            raise
        except HTTPException:
            # The membership ended, the space is gone, or its generation moved on: this token is done.
            raise await _retire(db, identifier, presented) from None
        child = await db.scalar(select(BabyChild.id).where(
            BabyChild.id == row.child_id, BabyChild.space_id == space_id, access.condition(BabyChild),
            BabyChild.deleted_at.is_(None)))
        if child is None:
            raise await _retire(db, identifier, presented)
        row = await _reread(db, identifier, presented, lock=write)
        granted = frozenset(row.scope.split()) & frozenset(scopes_for(access.target.role))
        if scope not in granted:
            raise HTTPException(403, "The widget can't do that; open Håfa Baby")
        stamp = now()
        if row.last_used_at is None or stamp - row.last_used_at >= LAST_USED_INTERVAL:
            row.last_used_at = stamp
        return CareContext(row, access, granted)

    return dependency


class IssueRequest(DomainModel):
    installation_id: UUID
    child_id: UUID


@router.post("/credentials", status_code=201)
async def issue(body: IssueRequest, request: Request, user: User, db: Database, generation: Generation):
    """Issue or renew this installation's token. Renewal keeps the credential ID and rotates the secret."""
    if not family_enabled():
        raise HTTPException(404, "Not found")
    if request.headers.get("X-Baby-Client") != "3":
        raise HTTPException(403, "Update Baby before adding widgets")
    await require_schema(db)
    access = await access_for(db, user.id, client="3", space_id=request.headers.get("X-Baby-Space"),
                              generation=generation, write=True)
    scopes = scopes_for(access.target.role)
    if not scopes:
        raise HTTPException(403, "This role can't use widgets")
    child = await db.scalar(select(BabyChild.id).where(
        BabyChild.id == body.child_id, BabyChild.space_id == access.target.id,
        BabyChild.generation == access.target.generation, BabyChild.deleted_at.is_(None)))
    if child is None:
        raise HTTPException(404, "Child unavailable")
    issued, installation = now(), installation_hash(body.installation_id)
    # access_for holds this person's row lock, so issuing for one person runs one at a time.
    cleared = await db.execute(delete(BabyCareCredential).where(
        BabyCareCredential.app_user_id == user.id,
        or_(BabyCareCredential.revoked_at.is_not(None), BabyCareCredential.expires_at <= issued),
    ).returning(BabyCareCredential.installation_hash, BabyCareCredential.space_id, BabyCareCredential.child_id,
                BabyCareCredential.generation).execution_options(synchronize_session=False))
    binding = (access.target.id, body.child_id, access.target.generation)
    # Those phones' cards go with their care tokens; this phone's stay when it renews for the same baby.
    await drop_installations(db, [(user.id, hashed) for hashed, *bound in cleared
                                  if hashed != installation or tuple(bound) != binding])
    row = await db.scalar(select(BabyCareCredential).where(
        BabyCareCredential.app_user_id == user.id, BabyCareCredential.installation_hash == installation,
    ).with_for_update().execution_options(populate_existing=True))
    if row is None:
        count = await db.scalar(select(func.count()).select_from(BabyCareCredential)
                                .where(BabyCareCredential.app_user_id == user.id))
        if count >= MAX_INSTALLATIONS_PER_USER:
            raise HTTPException(409, "Widgets are on too many phones; sign out of Håfa Baby on one first")
        row = BabyCareCredential(id=uuid4(), app_user_id=user.id, installation_hash=installation)
        db.add(row)
    elif (row.space_id, row.child_id, row.generation) != binding:
        # This phone follows another baby now, so its old cards get no more pushes.
        await drop_installations(db, [(user.id, installation)])
    secret = secrets.token_urlsafe(32)
    row.space_id, row.child_id, row.generation = access.target.id, body.child_id, access.target.generation
    row.token_hash, row.scope = token_hash(secret), " ".join(scopes)
    row.issued_at, row.expires_at, row.last_used_at, row.revoked_at = issued, issued + CREDENTIAL_TTL, None, None
    await db.commit()
    return {
        "credential_id": str(row.id),
        "token": f"{TOKEN_PREFIX}.{row.id}.{secret}",
        "scopes": list(scopes),
        "space_id": str(row.space_id),
        "child_id": str(row.child_id),
        "generation": row.generation,
        "issued_at": row.issued_at,
        "expires_at": row.expires_at,
    }


@router.delete("/credentials/self", status_code=204)
async def revoke_self(db: Database, bearer: Annotated[HTTPAuthorizationCredentials | None, Depends(security)]):
    """Revoke the token presented, and only it (#936): its credential ID and this secret, so a renewal since then keeps
    its new secret. The token is the proof, not a Clerk session, so the app can revoke one it holds for an account
    that's no longer signed in on the phone. Declared before /credentials/{installation_id}, which "self" isn't."""
    # _presented has already required the table.
    row, presented = await _presented(db, bearer)
    await _revoke(db, BabyCareCredential.id == row.id, BabyCareCredential.token_hash == presented)
    await db.commit()
    return Response(status_code=204)


@router.delete("/credentials/{installation_id}", status_code=204)
async def revoke_installation(installation_id: UUID, user: User, db: Database):
    """Sign-out from a build before #936, and erase. Idempotent, and it works whatever the person's family access is now."""
    await require_schema(db)
    await db.scalar(select(AppUser.id).where(AppUser.id == user.id).with_for_update())
    hashed = installation_hash(installation_id)
    await revoke_care_credentials(db, BabyCareCredential.app_user_id == user.id,
                                  BabyCareCredential.installation_hash == hashed)
    await drop_installations(db, [(user.id, hashed)])
    await db.commit()
    return Response(status_code=204)


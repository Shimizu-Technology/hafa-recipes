"""Baby care tokens (A1): issuance, renewal, scopes, every revocation path, and where they're refused."""
import hashlib
import importlib
import re
from datetime import timedelta
from types import SimpleNamespace
from typing import Annotated
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi import APIRouter, Depends
from pydantic import SecretStr
from sqlalchemy import func, select, text, update

from app.auth import get_current_user
from app.domains.baby import care_credentials as care
from app.domains.baby.access import CAREGIVER_KINDS
from app.domains.baby.lifecycle import now
from app.domains.baby.models import BabyChild, BabyMembership, BabySpace, BabySpaceMember
from app.domains.baby.share_models import BabyCareCredential
from app.models.identity import AppUser
from app.share_credentials import parse_token as parse_recipe_share_token
from app.widget_credentials import parse_widget_token
from tests import test_baby_access as foundation
from tests import test_baby_family_records as records
from tests import test_baby_moves as moves
from tests import test_baby_privacy_integration as privacy
from tests import test_baby_share_integration as native

baby_api, family, privacy_api, enabled = foundation.baby_api, foundation.family, privacy.privacy_api, moves.enabled
pytestmark = [foundation.pytestmark, pytest.mark.parametrize("baby_api", [68], indirect=True)]
API = "/api/v1/baby"
CARE = API + "/care"
migration = importlib.import_module("migrations.068_add_baby_care_credentials")

probe = APIRouter(prefix=CARE + "/probe")


@probe.get("/glance")
async def glance(context: Annotated[care.CareContext, Depends(care.care_token("care:read_glance"))]):
    return {"actor": context.credential.app_user_id, "space_id": str(context.access.target.id),
            "child_id": str(context.credential.child_id), "scopes": sorted(context.scopes)}


@probe.post("/log")
async def log(context: Annotated[care.CareContext, Depends(care.care_token("care:log"))]):
    return {"actor": context.credential.app_user_id, "space_id": str(context.access.target.id)}


@pytest.fixture
async def widget(baby_api, family):
    """A family with a child, the care routes mounted, and helpers to issue and use a token."""
    app = baby_api.client._transport.app
    app.include_router(care.router)
    app.include_router(probe)
    child = await baby_api.client.post(API + "/children", headers=records.headers(family), json={"name": "Baby"})
    assert child.status_code == 200, child.text

    async def issue(owner="owner", installation=None, child_id=None, **extra):
        body = {"installation_id": str(installation or uuid4()), "child_id": child_id or child.json()["id"]}
        return await baby_api.client.post(CARE + "/credentials", headers={**records.headers(family, owner), **extra},
                                          json=body)

    async def use(token, path="/glance", **headers):
        method = baby_api.client.get if path == "/glance" else baby_api.client.post
        return await method(CARE + "/probe" + path, headers={"Authorization": "Bearer " + token, **headers})

    return SimpleNamespace(api=baby_api, family=family, child=child.json(), issue=issue, use=use)


async def stored(api, credential_id):
    async with api.sessions() as db:
        return await db.get(BabyCareCredential, UUID(credential_id))


async def test_issue_returns_a_scoped_token_and_stores_only_digests(widget):
    installation = uuid4()
    result = await widget.issue(installation=installation)
    assert result.status_code == 201, result.text
    assert result.headers["cache-control"] == "private, no-store"
    body = result.json()
    assert set(body) == {"credential_id", "token", "scopes", "space_id", "child_id", "generation",
                         "issued_at", "expires_at"}
    prefix, identifier, secret = body["token"].split(".", 2)
    assert prefix == "hfbc_v1" and identifier == body["credential_id"] and len(secret) >= 43
    assert body["scopes"] == ["care:read_glance", "care:log", "care:feed_action", "care:session_action",
                              "care:sleep_finish"]
    assert body["space_id"] == str(widget.family) and body["child_id"] == widget.child["id"] and body["generation"] == 7
    row = await stored(widget.api, body["credential_id"])
    assert row.token_hash == hashlib.sha256(b"hafa:baby-care-token:v1\0" + secret.encode()).hexdigest()
    assert row.installation_hash != str(installation) and str(installation) not in row.installation_hash
    assert secret not in (row.token_hash, row.installation_hash, row.scope)
    assert row.expires_at - row.issued_at == timedelta(days=30)
    used = await widget.use(body["token"])
    assert used.status_code == 200, used.text
    assert used.json() == {"actor": "owner", "space_id": str(widget.family), "child_id": widget.child["id"],
                           "scopes": sorted(body["scopes"])}
    assert body["token"] not in used.text and secret not in used.text


async def test_issue_needs_the_family_gate_client_3_a_live_generation_and_a_child_in_the_space(widget):
    api = widget.api
    assert (await widget.issue(**{"X-Baby-Client": "2"})).status_code == 403
    assert (await widget.issue(**{"X-Baby-Generation": "1"})).status_code == 409
    async with api.sessions() as db:
        personal = (await db.get(BabyMembership, "owner")).personal_space_id
    elsewhere = await api.client.post(API + "/children", headers=records.headers(personal, generation=1),
                                      json={"name": "Elsewhere"})
    assert elsewhere.status_code == 200
    assert (await widget.issue(child_id=elsewhere.json()["id"])).status_code == 404
    assert (await widget.issue(child_id=str(uuid4()))).status_code == 404
    api.settings.baby_family_enabled = False
    assert (await widget.issue()).status_code == 404
    api.settings.baby_family_enabled = True
    async with api.sessions() as db:
        assert await db.scalar(select(func.count()).select_from(BabyCareCredential)) == 0


async def test_issue_and_revoke_need_clerk(widget):
    app = widget.api.client._transport.app
    token = (await widget.issue()).json()["token"]
    override = app.dependency_overrides.pop(get_current_user)
    try:
        for headers in ({}, {"Authorization": "Bearer " + token}):
            assert (await widget.issue(**headers)).status_code == 401
            assert (await widget.api.client.delete(f"{CARE}/credentials/{uuid4()}", headers=headers)).status_code == 401
    finally:
        app.dependency_overrides[get_current_user] = override


async def test_renewal_is_idempotent_per_installation_and_capped_at_five(widget):
    installation = uuid4()
    first = (await widget.issue(installation=installation)).json()
    again = (await widget.issue(installation=installation)).json()
    assert again["credential_id"] == first["credential_id"] and again["token"] != first["token"]
    # The renewed secret replaces the old one.
    assert (await widget.use(first["token"])).status_code == 401
    assert (await widget.use(again["token"])).status_code == 200
    others = [uuid4() for _ in range(4)]
    for other in others:
        assert (await widget.issue(installation=other)).status_code == 201
    assert (await widget.issue()).status_code == 409
    # Renewing one of the five still works at the cap.
    assert (await widget.issue(installation=installation)).status_code == 201
    revoked = await widget.api.client.delete(f"{CARE}/credentials/{others[0]}", headers=records.headers(widget.family))
    assert revoked.status_code == 204
    assert (await widget.issue()).status_code == 201
    async with widget.api.sessions() as db:
        assert await db.scalar(select(func.count()).select_from(BabyCareCredential)) == 5


async def test_scopes_follow_the_role_now_and_at_issue(widget, monkeypatch):
    assert set(care.ROLE_SCOPES["parent"]) == set(care.CARE_SCOPES)
    for scope in care.ROLE_SCOPES["caregiver"]:
        assert care.CARE_SCOPES[scope] <= CAREGIVER_KINDS
    parent = (await widget.issue(owner="other")).json()
    # If caregivers could only read, a caregiver gets only that, and a parent turned caregiver loses the rest.
    monkeypatch.setitem(care.ROLE_SCOPES, "caregiver", ("care:read_glance",))
    async with widget.api.sessions() as db:
        (await db.get(BabySpaceMember, (widget.family, "other"))).role = "caregiver"
        await db.commit()
    assert (await widget.use(parent["token"], "/log")).status_code == 403
    assert (await widget.use(parent["token"])).json()["scopes"] == ["care:read_glance"]
    caregiver = await widget.issue(owner="other")
    assert caregiver.status_code == 201 and caregiver.json()["scopes"] == ["care:read_glance"]
    assert (await widget.use(caregiver.json()["token"], "/log")).status_code == 403
    monkeypatch.setitem(care.ROLE_SCOPES, "caregiver", ())
    assert (await widget.issue(owner="other")).status_code == 403


async def test_writes_run_as_the_token_user_in_its_stored_space_whatever_the_headers(widget):
    token = (await widget.issue(owner="other")).json()["token"]
    async with widget.api.sessions() as db:
        personal = (await db.get(BabyMembership, "owner")).personal_space_id
    result = await widget.use(token, "/log", **{"X-Test-Owner": "owner", "X-Baby-Space": str(personal),
                                                "X-Baby-Generation": "1", "X-Baby-Client": "3"})
    assert result.status_code == 200, result.text
    assert result.json() == {"actor": "other", "space_id": str(widget.family)}


@pytest.mark.parametrize("bearer", [
    None,
    "eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1c2VyIn0.c2lnbmF0dXJl",
    "hfbs_v1.{id}." + "a" * 43,
    "hfw_v1.{id}." + "a" * 43,
    "hfbc_v1.{id}." + "a" * 43,
    "hfbc_v1.not-a-uuid." + "a" * 43,
    "hfbc_v1.{id}.short",
    "hfbc_v1.{id}." + "a" * 42 + "!",
])
async def test_a_clerk_session_or_any_other_credential_is_refused_where_a_care_token_is_expected(widget, bearer):
    real = (await widget.issue()).json()
    headers = {"X-Test-Owner": "owner", "X-Baby-Client": "3", "X-Baby-Space": str(widget.family),
               "X-Baby-Generation": "7"}
    if bearer is not None:
        headers["Authorization"] = "Bearer " + bearer.format(id=real["credential_id"])
    for method, path in (("GET", "/probe/glance"), ("POST", "/probe/log")):
        result = await widget.api.client.request(method, CARE + path, headers=headers)
        assert result.status_code == 401, (bearer, path, result.text)
        assert result.headers["www-authenticate"] == "Bearer"


async def test_a_care_token_authenticates_only_care_token_routes(widget, privacy_api):
    """Every route on the app (Baby, share, care, account) refuses it, apart from the care_token(scope) probes and the
    token's own revoke, which goes last since it ends the token."""
    api = widget.api
    app = api.client._transport.app
    app.include_router(native.router)
    # Every feature gate open, so each route reaches its authenticator instead of a 404.
    api.settings.baby_invites_enabled = api.settings.baby_new_kinds_enabled = api.settings.baby_push_enabled = True
    token = (await widget.issue()).json()["token"]
    capability = {**records.headers(widget.family), "Authorization": "Bearer " + token}
    assert parse_widget_token(token) is None and parse_recipe_share_token(token) is None
    from app.domains.workouts.share_router import parse_token as parse_workouts_share_token

    assert parse_workouts_share_token(token) is None
    # Clerk verification itself, not the test identity, decides the ordinary routes.
    override = app.dependency_overrides.pop(get_current_user)
    swept, accepted = set(), set()
    # The live OpenAPI inventory, as in the privacy matrix: included routers aren't flat in app.routes.
    app.openapi_schema = None
    revoke = ("DELETE", CARE + "/credentials/self")
    inventory = sorted(((method.upper(), template) for template, methods in app.openapi()["paths"].items()
                        for method in methods if method in {"get", "post", "patch", "put", "delete"}),
                       key=lambda route: (route == revoke, route))
    try:
        for method, template in inventory:
            result = await api.client.request(method, re.sub(r"\{[^}]+\}", str(uuid4()), template), headers=capability)
            if template.startswith(CARE + "/probe") or (method, template) == revoke:
                assert result.status_code == (204 if (method, template) == revoke else 200), (method, template, result.text)
                accepted.add((method, template))
            else:
                assert result.status_code == 401, (method, template, result.status_code, result.text[:200])
                swept.add((method, template))
    finally:
        app.dependency_overrides[get_current_user] = override
    assert accepted == {("GET", CARE + "/probe/glance"), ("POST", CARE + "/probe/log"), revoke}
    assert {("POST", CARE + "/credentials"), ("DELETE", CARE + "/credentials/{installation_id}"),
            ("POST", API + "/share/captures"), ("POST", API + "/dictation"), ("DELETE", "/api/users/me")} <= swept
    assert not any(path == CARE + "/session" for _, path in swept)
    assert len(swept) > 60, len(swept)


# Production routes that authenticate nobody, so a care token gains nothing there. Each says why it's public.
PUBLIC_ROUTES = {
    ("GET", "/"): "API name, version and links for released clients",
    ("GET", "/health"): "liveness probe",
    ("GET", "/up"): "Render health check",
    ("GET", "/release"): "deployed commit for release verification",
    ("GET", "/sentry-debug"): "error-reporting check, 404 outside development",
    ("GET", "/openapi.json"): "API schema (FastAPI built-in)",
    ("GET", "/docs"): "API docs page (FastAPI built-in)",
    ("GET", "/docs/oauth2-redirect"): "API docs sign-in redirect (FastAPI built-in)",
    ("GET", "/redoc"): "API docs page (FastAPI built-in)",
    ("HEAD", "/openapi.json"): "API schema (FastAPI built-in, Starlette adds HEAD)",
    ("HEAD", "/docs"): "API docs page (FastAPI built-in, Starlette adds HEAD)",
    ("HEAD", "/docs/oauth2-redirect"): "API docs sign-in redirect (FastAPI built-in, Starlette adds HEAD)",
    ("HEAD", "/redoc"): "API docs page (FastAPI built-in, Starlette adds HEAD)",
    ("GET", "/api/v1/platform"): "public product registry",
    ("GET", "/api/locations"): "static grocery price locations",
    ("GET", "/api/tts/voices"): "static voice list",
    ("GET", "/api/v1/workouts/shared/{token}"): "public share link: the path token is the capability, no bearer is read",
}
# Routes whose own credential check refuses a care token with a status other than 401 or 403.
OTHER_REFUSALS = {
    ("POST", "/api/auth/clerk-transition/redeem"): 410,  # a migration grant must match cmg_…; anything else is gone
}
# Bodies that let a route get past body validation to its credential check.
REQUEST_BODIES = {
    ("POST", "/api/auth/clerk-transition/onboard"): {"installation_id": "cmi_" + "a" * 40, "intent": "create_account"},
}
# Production routes that read a care token: the widget's care routes (A2), built on care_token(scope), and the token's
# own revoke (#936).
CARE_TOKEN_ROUTES = {
    ("DELETE", CARE + "/credentials/self"),
    ("GET", CARE + "/snapshot"),
    ("POST", CARE + "/records"),
    ("POST", CARE + "/records/{identifier}/feed-action"),
    ("POST", CARE + "/records/{identifier}/session-action"),
    ("POST", CARE + "/records/{identifier}/undo"),
    ("PUT", CARE + "/live-activities/{record_id}"),
    ("DELETE", CARE + "/live-activities/{record_id}"),
}


async def test_the_production_app_refuses_a_care_token_on_every_route(widget, monkeypatch):
    """The real app's full route tree, hidden routes and every registered method too. A new route fails until it's
    classified.

    Refused at the credential boundary means the live token is indistinguishable from an invalid credential: the same
    status and body as the same credential ID with a wrong secret, and as a bearer that is no credential at all. A route
    that took the token as its principal and then denied on a permission check would answer the live token differently.
    And no swept route ever reaches the care-token validator.
    """
    from fastapi.routing import iter_route_contexts

    from app.config import get_settings
    from app.db import get_db
    from app.domains.workouts import share_router as workouts_share
    from app.domains.workouts.export_response_gate import ExportReadRoute
    from app.main import app as production
    from app.routers import clerk_transition

    api = widget.api
    api.settings.baby_invites_enabled = api.settings.baby_new_kinds_enabled = api.settings.baby_push_enabled = True
    # Every product gate open, so each route reaches its credential check instead of a 404 or 503.
    configured = get_settings()
    for flag in ("workouts_api_enabled", "workouts_health_sync_enabled", "workouts_ai_enabled"):
        monkeypatch.setattr(configured, flag, True)
    monkeypatch.setattr(type(configured), "is_ai_capability_enabled", lambda self, capability: True)
    for secret in ("import_health_token", "workouts_spend_check_token"):
        monkeypatch.setattr(configured, secret, SecretStr("internal-test-secret"))
    monkeypatch.setattr(clerk_transition, "_production_environment",
                        lambda: SimpleNamespace(issuer="https://clerk.production.example", secret_key="unused"))

    async def share_tables_ready(db):
        return None

    monkeypatch.setattr(workouts_share, "require_share_schema", share_tables_ready)
    token = (await widget.issue()).json()["token"]
    prefix, identifier, secret = token.split(".", 2)
    forged = f"{prefix}.{identifier}.{'A' * len(secret)}"
    validated = []
    presented = care._presented

    async def spy(db, bearer):
        validated.append(bearer.credentials if bearer else None)
        return await presented(db, bearer)

    monkeypatch.setattr(care, "_presented", spy)

    async def database():
        async with api.sessions() as db:
            yield db

    monkeypatch.setitem(production.dependency_overrides, get_db, database)
    # The export read route holds its own session factory from import time; give it this test's database.
    monkeypatch.setattr(ExportReadRoute, "session_factory", api.sessions)
    inventory = {}
    for context in iter_route_contexts(production.routes):
        methods = getattr(context, "methods", None)
        assert methods, ("unclassifiable route", type(context.route).__name__, context.path)
        for method in methods:
            inventory[(method, context.path)] = context
    for listed in (set(PUBLIC_ROUTES), set(OTHER_REFUSALS), set(REQUEST_BODIES), CARE_TOKEN_ROUTES):
        assert listed <= set(inventory), listed - set(inventory)
    unrefused = []
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=production), base_url="http://test") as client:
        for key in sorted(inventory):
            if key in PUBLIC_ROUTES or key in CARE_TOKEN_ROUTES:
                continue
            method, template = key
            path = re.sub(r"\{[^}]+\}", str(uuid4()), template)
            answers = []
            for bearer in (token, forged, "not-a-credential"):
                result = await client.request(method, path, json=REQUEST_BODIES.get(key), headers={
                    **records.headers(widget.family), "Authorization": "Bearer " + bearer})
                answers.append((result.status_code, result.content))
            live, *invalid = answers
            expected = {OTHER_REFUSALS[key]} if key in OTHER_REFUSALS else {401, 403}
            if live[0] not in expected or any(answer != live for answer in invalid):
                unrefused.append((method, template, [(code, body[:80]) for code, body in answers]))
    assert not unrefused, "\n".join(map(repr, unrefused))
    assert not validated, validated
    assert len(inventory) > 300, len(inventory)
    # And each care-token route reads the token: the live one gets past it, a forged one is refused there. The revoke
    # goes last, since it ends the live one.
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=production), base_url="http://test") as client:
        for method, template in sorted(CARE_TOKEN_ROUTES, key=lambda route: (route[1].endswith("/self"), route)):
            path = re.sub(r"\{[^}]+\}", str(uuid4()), template)
            live, invalid = [await client.request(method, path, headers={"Authorization": "Bearer " + bearer})
                             for bearer in (token, forged)]
            assert invalid.status_code == 401 and live.status_code in {200, 204, 404, 422}, (method, template, live.text)
    assert len(validated) == 2 * len(CARE_TOKEN_ROUTES)


async def test_sign_out_revokes_from_the_app_with_clerk(widget):
    installation = uuid4()
    from_app = (await widget.issue(installation=installation)).json()
    signed_out = await widget.api.client.delete(f"{CARE}/credentials/{installation}", headers=records.headers(widget.family))
    assert signed_out.status_code == 204
    assert (await widget.use(from_app["token"])).status_code == 401
    assert (await stored(widget.api, from_app["credential_id"])).revoked_at is not None
    # Idempotent, and another person's installation ID touches nothing of theirs.
    assert (await widget.api.client.delete(f"{CARE}/credentials/{installation}",
                                           headers=records.headers(widget.family))).status_code == 204
    theirs = (await widget.issue(owner="other", installation=installation)).json()
    assert (await widget.api.client.delete(f"{CARE}/credentials/{installation}",
                                           headers=records.headers(widget.family))).status_code == 204
    assert (await widget.use(theirs["token"])).status_code == 200
    # No other path revokes with the token: only /credentials/self.
    assert (await widget.api.client.delete(CARE + "/session",
                                           headers={"Authorization": "Bearer " + theirs["token"]})).status_code == 404
    assert (await widget.use(theirs["token"])).status_code == 200


async def test_sign_out_revokes_its_own_credential_so_a_late_one_spares_the_next_sign_in(widget):
    """#936: a sign-out's revoke still in flight when the same person signs back in on that phone. By installation it
    would revoke the new token; by the token itself it revokes only the secret it was sent with."""
    installation = uuid4()
    signed_out = (await widget.issue(installation=installation)).json()
    signed_in = (await widget.issue(installation=installation)).json()
    assert signed_in["credential_id"] == signed_out["credential_id"] and signed_in["token"] != signed_out["token"]
    late = await widget.api.client.delete(CARE + "/credentials/self", headers={"Authorization": "Bearer " + signed_out["token"]})
    assert late.status_code == 401
    assert (await widget.use(signed_in["token"])).status_code == 200
    assert (await stored(widget.api, signed_in["credential_id"])).revoked_at is None
    # On time, it revokes that token and nothing else of hers.
    other_phone = (await widget.issue()).json()
    revoked = await widget.api.client.delete(CARE + "/credentials/self", headers={"Authorization": "Bearer " + signed_in["token"]})
    assert revoked.status_code == 204, revoked.text
    assert (await widget.use(signed_in["token"])).status_code == 401
    assert (await stored(widget.api, signed_in["credential_id"])).revoked_at is not None
    assert (await widget.use(other_phone["token"])).status_code == 200
    # Sent again, it's refused like any token that's done.
    again = await widget.api.client.delete(CARE + "/credentials/self", headers={"Authorization": "Bearer " + signed_in["token"]})
    assert again.status_code == 401


async def test_the_token_revokes_itself_for_an_account_no_longer_signed_in(widget):
    """#936: after signing in as someone else, the phone still holds the previous account's token. It's revoked with
    that token, whoever is signed in now, and a Clerk session alone revokes nothing there."""
    evicted = (await widget.issue(owner="other")).json()
    path = CARE + "/credentials/self"
    assert (await widget.api.client.delete(path, headers=records.headers(widget.family))).status_code == 401
    prefix, identifier, secret = evicted["token"].split(".", 2)
    for bearer in (f"{prefix}.{identifier}.{'A' * len(secret)}", "not-a-credential"):
        assert (await widget.api.client.delete(path, headers={"Authorization": "Bearer " + bearer})).status_code == 401
    assert (await widget.use(evicted["token"])).status_code == 200
    revoked = await widget.api.client.delete(path, headers={**records.headers(widget.family), "Authorization": "Bearer " + evicted["token"]})
    assert revoked.status_code == 204, revoked.text
    assert (await widget.use(evicted["token"])).status_code == 401
    assert (await stored(widget.api, evicted["credential_id"])).revoked_at is not None


@pytest.mark.parametrize("action", ["leave", "remove", "account"])
async def test_ending_the_membership_revokes_the_token(widget, privacy_api, action):
    api, family = widget.api, widget.family
    token = (await widget.issue(owner="other")).json()
    if action == "leave":
        result = await api.client.post(f"{API}/family/{family}/leave", headers=records.headers(family, "other"))
    elif action == "remove":
        result = await api.client.delete(f"{API}/family/{family}/members/other", headers=records.headers(family))
    else:
        result = await api.client.delete("/api/users/me", headers={"X-Test-Owner": "other"})
    assert result.status_code in {200, 202}, result.text
    row = await stored(api, token["credential_id"])
    assert row is None if action == "account" else row.revoked_at is not None
    assert (await widget.use(token["token"])).status_code == 401


async def test_use_revokes_after_membership_generation_or_child_change(widget):
    api, family = widget.api, widget.family
    left = (await widget.issue(owner="other")).json()
    async with api.sessions() as db:
        (await db.get(BabySpaceMember, (family, "other"))).status = "left"
        await db.commit()
    assert (await widget.use(left["token"], "/log")).status_code == 401
    assert (await stored(api, left["credential_id"])).revoked_at is not None

    moved_on = (await widget.issue()).json()
    async with api.sessions() as db:
        await db.execute(update(BabySpace).where(BabySpace.id == family).values(generation=8))
        await db.commit()
    assert (await widget.use(moved_on["token"])).status_code == 401
    assert (await stored(api, moved_on["credential_id"])).revoked_at is not None
    async with api.sessions() as db:
        await db.execute(update(BabySpace).where(BabySpace.id == family).values(generation=7))
        await db.commit()
    # Coming back to the old generation doesn't bring a revoked token back.
    assert (await widget.use(moved_on["token"])).status_code == 401

    childless = (await widget.issue()).json()
    removed = await api.client.delete(f"{API}/children/{widget.child['id']}?revision=1", headers=records.headers(family))
    assert removed.status_code == 204, removed.text
    assert (await widget.use(childless["token"])).status_code == 401
    assert (await stored(api, childless["credential_id"])).revoked_at is not None


async def test_a_stale_retirement_never_revokes_the_renewed_secret(widget, monkeypatch):
    installation = uuid4()
    stale = (await widget.issue(installation=installation)).json()
    second = await widget.api.client.post(API + "/children", headers=records.headers(widget.family), json={"name": "Second"})
    renewed, real = {}, care.access_for

    async def interleaved(db, actor, **kwargs):
        if not renewed and not kwargs.get("write"):
            renewed["at"] = now()
            # This glance already validated the old secret. Now the app renews onto another child, keeping the ID,
            # and then the first child goes, which this glance will see through the binding it read.
            result = await widget.issue(installation=installation, child_id=second.json()["id"])
            assert result.status_code == 201, result.text
            renewed["token"] = result.json()
            removed = await widget.api.client.delete(f"{API}/children/{widget.child['id']}?revision=1",
                                                     headers=records.headers(widget.family))
            assert removed.status_code == 204, removed.text
        return await real(db, actor, **kwargs)

    monkeypatch.setattr(care, "access_for", interleaved)
    assert (await widget.use(stale["token"])).status_code == 401
    monkeypatch.setattr(care, "access_for", real)
    assert renewed["token"]["credential_id"] == stale["credential_id"]
    row = await stored(widget.api, stale["credential_id"])
    assert row.revoked_at is None and row.child_id == UUID(second.json()["id"])
    assert (await widget.use(renewed["token"]["token"])).status_code == 200


async def test_removing_a_child_revokes_its_tokens_at_once_and_frees_their_slots(widget):
    api = widget.api
    second = await api.client.post(API + "/children", headers=records.headers(widget.family), json={"name": "Second"})
    bound = [(await widget.issue()).json() for _ in range(4)]
    bound.append((await widget.issue(owner="other")).json())
    kept = (await widget.issue(child_id=second.json()["id"])).json()
    assert (await widget.issue(child_id=second.json()["id"])).status_code == 409
    removed = await api.client.delete(f"{API}/children/{widget.child['id']}?revision=1", headers=records.headers(widget.family))
    assert removed.status_code == 204, removed.text
    # Revoked in that same transaction, before any token is presented.
    for token in bound:
        assert (await stored(api, token["credential_id"])).revoked_at is not None
    assert (await stored(api, kept["credential_id"])).revoked_at is None
    assert (await widget.issue(child_id=second.json()["id"])).status_code == 201
    assert (await widget.use(kept["token"])).status_code == 200


async def test_creating_a_family_revokes_tokens_bound_to_the_children_it_moves(baby_api, enabled):
    c, h = baby_api.client, records.headers(enabled, generation=1)
    c._transport.app.include_router(care.router)
    child = await c.post(API + "/children", headers=h, json={"name": "Moving"})
    assert child.status_code == 200, child.text
    issued = await c.post(CARE + "/credentials", headers=h,
                          json={"installation_id": str(uuid4()), "child_id": child.json()["id"]})
    assert issued.status_code == 201, issued.text
    assert (await stored(baby_api, issued.json()["credential_id"])).revoked_at is None
    family_id = await moves.family_for(baby_api, enabled)
    async with baby_api.sessions() as db:
        assert (await db.get(BabyChild, UUID(child.json()["id"]))).space_id == family_id
    assert (await stored(baby_api, issued.json()["credential_id"])).revoked_at is not None


async def test_expired_tokens_and_a_disabled_family_gate_are_refused(widget):
    token = (await widget.issue()).json()
    widget.api.settings.baby_family_enabled = False
    assert (await widget.use(token["token"])).status_code == 401
    widget.api.settings.baby_family_enabled = True
    assert (await widget.use(token["token"])).status_code == 200
    async with widget.api.sessions() as db:
        row = await db.get(BabyCareCredential, UUID(token["credential_id"]))
        row.issued_at, row.expires_at = now() - timedelta(days=31), now() - timedelta(seconds=1)
        await db.commit()
    assert (await widget.use(token["token"])).status_code == 401


async def test_an_expired_token_cant_revoke_itself(widget):
    """It's refused like any token that's done, and nothing about the row changes."""
    token = (await widget.issue()).json()
    async with widget.api.sessions() as db:
        row = await db.get(BabyCareCredential, UUID(token["credential_id"]))
        row.issued_at, row.expires_at = now() - timedelta(days=31), now() - timedelta(seconds=1)
        await db.commit()
    refused = await widget.api.client.delete(CARE + "/credentials/self", headers={"Authorization": "Bearer " + token["token"]})
    assert refused.status_code == 401 and refused.headers["www-authenticate"] == "Bearer", refused.text
    assert (await stored(widget.api, token["credential_id"])).revoked_at is None


async def test_export_carries_no_care_credential(widget):
    token = (await widget.issue()).json()
    async with widget.api.sessions() as db:
        row = await db.get(BabyCareCredential, UUID(token["credential_id"]))
    for owner in ("owner", "other"):
        exported = await widget.api.client.get(API + "/export", headers=records.headers(widget.family, owner))
        assert exported.status_code == 200
        for secret in (token["token"], token["token"].rsplit(".", 1)[1], token["credential_id"], row.token_hash,
                       row.installation_hash):
            assert secret not in exported.text


async def test_an_older_clients_erase_revokes_tokens_in_the_family_it_keeps(widget):
    api, family = widget.api, widget.family
    token = (await widget.issue()).json()
    async with api.sessions() as db:
        generation = (await db.get(BabyMembership, "owner")).generation
    # An older client's erase deletes the personal space and keeps the family, child and family generation.
    legacy = {"X-Test-Owner": "owner", "X-Baby-Generation": str(generation)}
    erased = await api.client.delete(f"{API}/data?generation={generation}", headers=legacy)
    assert erased.status_code == 200, erased.text
    # Revoked in the erasure itself: a widget offline right now never gets to present the token first.
    assert (await stored(api, token["credential_id"])).revoked_at is not None
    enrolled = await api.client.post(API + "/enroll", headers={"X-Test-Owner": "owner",
                                                               "X-Baby-Generation": str(erased.json()["generation"])})
    assert enrolled.status_code == 200, enrolled.text
    async with api.sessions() as db:
        assert (await db.get(BabySpaceMember, (family, "owner"))).status == "active"
        assert (await db.get(BabySpace, family)).generation == 7
        assert (await db.get(BabyChild, UUID(widget.child["id"]))).deleted_at is None
    assert (await widget.use(token["token"])).status_code == 401
    assert (await widget.use(token["token"], "/log")).status_code == 401


async def test_account_erasure_deletes_every_care_credential(widget):
    from app.domains.baby.lifecycle import erase_account_data

    await widget.issue()
    # Erasure removes the children this person added, and with them every token bound to one.
    theirs = await widget.api.client.post(API + "/children", headers=records.headers(widget.family, "other"),
                                          json={"name": "Second"})
    assert (await widget.issue(owner="other")).status_code == 201
    assert (await widget.issue(owner="other", child_id=theirs.json()["id"])).status_code == 201
    async with widget.api.sessions() as db:
        await db.scalar(select(AppUser.id).where(AppUser.id == "owner").with_for_update())
        await erase_account_data(db, "owner")
        await db.commit()
        owners = list(await db.scalars(select(BabyCareCredential.app_user_id)))
    assert owners == ["other"]


async def test_migration_is_idempotent_guarded_and_reversible(widget):
    engine, settings = widget.api.engine, widget.api.settings
    await migration.run_migration(configured=settings, migration_engine=engine)
    async with engine.begin() as connection:
        assert await connection.scalar(text("SELECT count(*) FROM schema_migrations WHERE version=68")) == 1
        await connection.execute(text("DROP TABLE baby_care_credentials"))
        await connection.execute(text("DELETE FROM schema_migrations WHERE version=68"))
    # With the table gone the app keeps working; issuing a token waits for the migration.
    assert (await widget.issue()).status_code == 503
    assert (await widget.api.client.post(f"{API}/family/{widget.family}/leave",
                                         headers=records.headers(widget.family, "other"))).status_code == 200
    production = SimpleNamespace(**{**vars(settings), "environment": "production"})
    with pytest.raises(RuntimeError, match="MIGRATION_068_RESTORE_POINT"):
        await migration.run_migration(configured=production, migration_engine=engine)
    await migration.run_migration(configured=settings, migration_engine=engine)
    assert (await widget.issue()).status_code == 201
    async with engine.begin() as connection:
        await connection.execute(text("ALTER TABLE baby_care_credentials DROP CONSTRAINT ck_baby_care_credential_expiry"))
    with pytest.raises(RuntimeError, match="Baby schema drift"):
        await migration.run_migration(configured=settings, migration_engine=engine)


async def test_migration_requires_its_predecessor(widget):
    engine, settings = widget.api.engine, widget.api.settings
    async with engine.begin() as connection:
        await connection.execute(text("DELETE FROM schema_migrations WHERE version IN (61, 68)"))
    with pytest.raises(RuntimeError, match="Baby061 must precede Baby068"):
        await migration.run_migration(configured=settings, migration_engine=engine)

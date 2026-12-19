"""Reviewed record changes from Ask have their own permission (#1214), separate from answers. All synthetic."""

from types import SimpleNamespace

import pytest
from sqlalchemy import update

from app.domains.baby import ask_gate, provider
from app.domains.baby.ask_gate import (
    ASK_ACTIONS_CONSENT_VERSION,
    ASK_ACTIONS_KEY,
    ASK_ACTIONS_REVIEW_VERSION,
    ASK_CONSENT_VERSION,
    HEALTH_REVIEW_VERSION,
    ask_actions_allowed,
    ask_actions_granted,
    ask_actions_on,
    ask_v2_allowed,
)
from app.domains.baby.models import BabyMembership
from tests import test_baby_access as foundation
from tests import test_baby_integration as shared

baby_api = shared.baby_api
family = foundation.family
needs_database = pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
BASE = "/api/v1/baby"
GEN = shared.GEN
NEW = {**GEN, "X-Baby-Client": "3", "X-Baby-Ask-Actions": "1"}
BUILD_88 = {**GEN, "X-Baby-Client": "3"}
ON = dict(baby_ask_v2_enabled=True, baby_ask_actions_enabled=True,
          baby_ask_actions_reviewed_version=ASK_ACTIONS_REVIEW_VERSION, baby_ask_actions_users="owner")


def settings(**changes):
    return SimpleNamespace(**{"baby_health_private_users": "owner,other", "baby_health_release_audience": "private_family",
                              "baby_health_reviewed_version": HEALTH_REVIEW_VERSION, **ON, **changes})


def asked(headers):
    return SimpleNamespace(headers=SimpleNamespace(getlist=lambda name: headers.get(name, [])))


def member(**grant):
    stored = {"version": ASK_ACTIONS_CONSENT_VERSION, "consent_epoch": 3, "generation": 2, **grant}
    return SimpleNamespace(consent_epoch=3, generation=2, profile={
        "ai_consent": True, "ai_consent_version": ASK_CONSENT_VERSION, ASK_ACTIONS_KEY: stored})


@pytest.mark.parametrize(("changes", "expected"), [
    ({}, True),
    ({"baby_ask_actions_enabled": False}, False),
    ({"baby_ask_actions_reviewed_version": ""}, False),
    ({"baby_ask_actions_reviewed_version": "baby-ask-actions-older"}, False),
    ({"baby_ask_actions_users": ""}, False),
    ({"baby_ask_actions_users": "other"}, False),
    # Answers off is actions off.
    ({"baby_ask_v2_enabled": False}, False),
    ({"baby_health_release_audience": "disabled"}, False),
])
def test_actions_need_their_own_decision_on_top_of_answers(monkeypatch, changes, expected):
    monkeypatch.setattr(ask_gate, "get_settings", lambda: settings(**changes))
    assert ask_actions_on("owner") is expected


@pytest.mark.parametrize(("grant", "profile", "expected"), [
    ({}, {}, True),
    ({"version": ASK_ACTIONS_CONSENT_VERSION + 1}, {}, False),
    ({"version": ASK_CONSENT_VERSION - 1}, {}, False),
    # AI turned off and on again, in this release or one rolled back to.
    ({"consent_epoch": 2}, {}, False),
    ({"generation": 1}, {}, False),
    ({}, {"ai_consent": False}, False),
    ({}, {"ai_consent_version": 0}, False),
])
def test_a_grant_counts_only_for_this_disclosure_ai_permission_and_generation(grant, profile, expected):
    row = member(**grant)
    row.profile.update(profile)
    assert ask_actions_granted(row) is expected


@pytest.mark.parametrize(("headers", "provider_on", "expected"), [
    ({"X-Baby-Ask-Actions": ["1"]}, True, True),
    ({"X-Baby-Ask-Actions": ["1"]}, False, False),
    ({}, True, False),
    ({"X-Baby-Client": ["3"]}, True, False),
    ({"X-Baby-Ask-Actions": ["2"]}, True, False),
    ({"X-Baby-Ask-Actions": ["1", "1"]}, True, False),
])
def test_every_write_rechecks_the_phone_and_whether_ai_is_on(monkeypatch, headers, provider_on, expected):
    monkeypatch.setattr(ask_gate, "get_settings", lambda: settings())
    monkeypatch.setattr(provider.BabyProvider, "enabled", property(lambda self: provider_on))
    assert ask_actions_allowed(member(), "owner", asked(headers)) is expected


def test_a_grant_is_bound_to_the_state_its_disclosure_opened_against(monkeypatch):
    """#1214 review: a delayed PUT after a revoke (even with nothing granted), or AI off and on, can't grant."""
    monkeypatch.setattr(ask_gate, "get_settings", lambda: settings())
    phone = asked({"X-Baby-Ask-Actions": ["1"]})
    row = member()
    row.profile.pop(ASK_ACTIONS_KEY)
    opened = ask_gate.ask_actions_review_state(row)
    assert ask_gate.ask_actions_grant_refusal(row, "owner", phone, ASK_ACTIONS_CONSENT_VERSION, opened) is None
    # Taken back on another phone with nothing granted: still a change the open disclosure didn't see.
    row.profile = ask_gate.ask_actions_revoked(row.profile)
    assert ASK_ACTIONS_KEY not in row.profile
    assert ask_gate.ask_actions_grant_refusal(row, "owner", phone, ASK_ACTIONS_CONSENT_VERSION, opened)[0] == 409
    # AI turned off and on, answers accepted again: the same profile, a later consent_epoch.
    opened = ask_gate.ask_actions_review_state(row)
    row.consent_epoch += 2
    assert ask_gate.ask_actions_grant_refusal(row, "owner", phone, ASK_ACTIONS_CONSENT_VERSION, opened)[0] == 409
    opened = ask_gate.ask_actions_review_state(row)
    row.generation += 1
    assert ask_gate.ask_actions_grant_refusal(row, "owner", phone, ASK_ACTIONS_CONSENT_VERSION, opened)[0] == 409
    # Granting raises it too, so the same request can't be replayed over a revoke and back.
    opened = ask_gate.ask_actions_review_state(row)
    row.profile = ask_gate.ask_actions_with_grant(row)
    assert ask_actions_granted(row)
    assert ask_gate.ask_actions_grant_refusal(row, "owner", phone, ASK_ACTIONS_CONSENT_VERSION, opened)[0] == 409


@pytest.mark.parametrize("revision", [None, -1, True, "4", 2.5])
def test_a_malformed_revision_reads_as_none_and_still_rises(revision):
    profile = {ASK_ACTIONS_KEY: {"version": 1}, ask_gate.ASK_ACTIONS_REVISION_KEY: revision}
    assert ask_gate.ask_actions_revoked(profile) == {ask_gate.ASK_ACTIONS_REVISION_KEY: 1}


@pytest.mark.parametrize(("sent", "shown", "capable"), [
    ({"X-Baby-Ask-Actions": [str(ASK_ACTIONS_CONSENT_VERSION)]}, ASK_ACTIONS_CONSENT_VERSION, True),
    # Wording this API doesn't record, newer or older: it may take a grant back, never give one.
    ({"X-Baby-Ask-Actions": [str(ASK_ACTIONS_CONSENT_VERSION + 1)]}, ASK_ACTIONS_CONSENT_VERSION + 1, False),
    ({"X-Baby-Ask-Actions": ["0"]}, None, False),
    ({"X-Baby-Ask-Actions": ["1" * 4301]}, None, False),
    ({"X-Baby-Ask-Actions": ["01x"]}, None, False),
    ({"X-Baby-Ask-Actions": ["\u0661"]}, None, False),
    ({"X-Baby-Ask-Actions": ["1", "1"]}, None, False),
    ({}, None, False),
])
def test_the_capability_names_the_bundled_wording(monkeypatch, sent, shown, capable):
    monkeypatch.setattr(ask_gate, "get_settings", lambda: settings())
    phone = asked(sent)
    assert ask_gate.ask_actions_shown_version(phone) == shown
    assert ask_gate.ask_actions_capable(phone) is capable
    refusal = ask_gate.ask_actions_grant_refusal(member(), "owner", phone, ASK_ACTIONS_CONSENT_VERSION,
                                                 ask_gate.ask_actions_review_state(member()))
    assert (refusal is None) is capable


@pytest.mark.parametrize(("changes", "headers"), [
    ({"baby_ask_actions_enabled": False}, ["1"]),
    ({"baby_ask_actions_users": ""}, ["1"]),
    ({"baby_ask_actions_reviewed_version": "baby-ask-actions-older"}, ["1"]),
    ({}, [str(ASK_ACTIONS_CONSENT_VERSION + 1)]),
])
def test_a_saved_grant_shows_for_withdrawal_but_is_never_offered_while_off(monkeypatch, changes, headers):
    monkeypatch.setattr(ask_gate, "get_settings", lambda: settings(**changes))
    phone = asked({"X-Baby-Ask-Actions": headers})
    shown = ask_gate.ask_actions_state(member(), "owner", phone)
    assert shown["granted"] is True and shown["offered"] is False
    assert ask_gate.ask_actions_grant_refusal(member(), "owner", phone, ASK_ACTIONS_CONSENT_VERSION, shown["state"])[0] == 403
    # Nothing saved: nothing to show, and still nothing to accept.
    none = member()
    none.profile.pop(ASK_ACTIONS_KEY)
    assert ask_gate.ask_actions_state(none, "owner", phone) is None
    # Builds 32 and 88 never read it, saved or not.
    assert ask_gate.ask_actions_state(member(), "owner", asked({"X-Baby-Client": ["3"]})) is None


async def stored(baby_api):
    async with baby_api.sessions() as db:
        return await db.get(BabyMembership, "owner", populate_existing=True)


def turn_on(baby_api, **changes):
    for name, value in {**ON, **changes}.items():
        setattr(baby_api.settings, name, value)


async def phones(c):
    """Builds 32 and 88 and the new one, each as it sends writes. A client-3 phone names its space with family on."""
    boot = (await c.get(f"{BASE}/bootstrap", headers={"X-Baby-Client": "3"})).json()
    space = {"X-Baby-Space": boot["personal_space_id"]} if boot.get("personal_space_id") else {}
    return SimpleNamespace(old=GEN, b88={**BUILD_88, **space}, new={**NEW, **space})


async def answers_on(c, headers=GEN):
    response = await c.patch(f"{BASE}/profile", headers=headers,
                             json={"ai_consent": True, "acknowledge_ai_consent_version": ASK_CONSENT_VERSION})
    assert response.status_code == 200, response.text


async def opened(c):
    """What a capable phone reads when it opens the disclosure, as the app captures it."""
    return (await c.get(f"{BASE}/bootstrap", headers=NEW)).json().get("ask_actions", {}).get("state", "none")


async def grant(c, version=ASK_ACTIONS_CONSENT_VERSION, headers=None, state=None):
    headers = headers or (await phones(c)).new
    state = state or await opened(c)
    return await c.put(f"{BASE}/ask/actions/consent", headers=headers, json={"acknowledge_version": version, "state": state})


async def bootstrap(c, headers=NEW):
    response = await c.get(f"{BASE}/bootstrap", headers=headers)
    assert response.status_code == 200, response.text
    return response


@needs_database
async def test_only_a_capable_phone_with_actions_on_hears_about_them(baby_api):
    c = baby_api.client
    await answers_on(c)
    # Off by default: nobody hears about it, capable or not.
    for headers in (GEN, BUILD_88, NEW):
        assert "ask_actions" not in (await bootstrap(c, headers)).text
    turn_on(baby_api)
    # Builds 32 and 88 never read the disclosure, and it is never ask_consent_version.
    for headers in (GEN, BUILD_88):
        body = (await bootstrap(c, headers)).json()
        assert "ask_actions" not in str(body) and body["ask_consent_version"] == ASK_CONSENT_VERSION
    shown = (await bootstrap(c)).json()["ask_actions"]
    assert {k: shown[k] for k in ("consent_version", "granted", "offered")} == {
        "consent_version": ASK_ACTIONS_CONSENT_VERSION, "granted": False, "offered": True}
    assert "ask_actions" not in (await bootstrap(c, {**NEW, "X-Test-Owner": "other"})).text


@needs_database
@pytest.mark.parametrize(("phone", "version", "status"), [
    ("old", ASK_ACTIONS_CONSENT_VERSION, 403),
    ("b88", ASK_ACTIONS_CONSENT_VERSION, 403),
    ("unknown", ASK_ACTIONS_CONSENT_VERSION, 403),
    ("new", ASK_ACTIONS_CONSENT_VERSION + 1, 422),
    ("new", 0, 422),
])
async def test_an_old_phone_or_stale_acknowledgment_cannot_grant(baby_api, phone, version, status):
    c = baby_api.client
    turn_on(baby_api)
    await answers_on(c)
    h = await phones(c)
    headers = {**h.new, "X-Baby-Ask-Actions": "2"} if phone == "unknown" else getattr(h, phone)
    assert (await grant(c, version, headers)).status_code == status
    assert ASK_ACTIONS_KEY not in (await stored(baby_api)).profile


@needs_database
async def test_actions_need_answers_consent_and_an_echo_never_grants(baby_api):
    c = baby_api.client
    turn_on(baby_api)
    assert (await grant(c)).status_code == 422
    await c.patch(f"{BASE}/profile", headers=GEN, json={"ai_consent": True})
    assert (await grant(c)).status_code == 422
    # Neither a cached profile, the answers acknowledgment, nor a guessed key gives it.
    h = await phones(c)
    sent = {"ai_consent": True, "display_name": "", "ai_consent_version": ASK_CONSENT_VERSION}
    assert (await c.patch(f"{BASE}/profile", headers=h.new, json=sent)).status_code == 200
    await answers_on(c, h.new)
    refused = await c.patch(f"{BASE}/profile", headers=h.new, json={ASK_ACTIONS_KEY: {"version": 1}})
    assert refused.status_code == 422
    assert not ask_actions_granted(await stored(baby_api))
    assert (await bootstrap(c)).json()["ask_actions"]["granted"] is False


@needs_database
async def test_granting_then_old_settings_and_chat_consent(baby_api):
    c = baby_api.client
    turn_on(baby_api)
    await answers_on(c)
    response = await grant(c)
    assert response.status_code == 200
    assert {k: response.json()[k] for k in ("consent_version", "granted", "offered")} == {
        "consent_version": 1, "granted": True, "offered": True}
    # Every reply the app keeps leaves it out: profile saves and exports.
    h = await phones(c)
    saved = await c.patch(f"{BASE}/profile", headers=h.b88, json={"display_name": "A", "ai_consent": True,
                                                                    "ai_consent_version": 0})
    assert saved.status_code == 200 and "ask_actions" not in saved.text
    assert "ask_actions" not in (await c.get(f"{BASE}/export", headers=BUILD_88)).text
    # An ordinary save from an old phone neither grants nor takes it back.
    assert (await bootstrap(c)).json()["ask_actions"]["granted"] is True
    # Old Settings (or chat's consent prompt, the same save) turns AI off: actions stop with it.
    await c.patch(f"{BASE}/profile", headers=GEN, json={"ai_consent": False, "auto_process_shares": False})
    assert ASK_ACTIONS_KEY not in (await stored(baby_api)).profile
    # Turning AI back on and accepting answers again does not bring actions back.
    await answers_on(c, h.b88)
    row = await stored(baby_api)
    assert ask_v2_allowed(row.profile, "owner") and not ask_actions_granted(row)
    assert (await bootstrap(c)).json()["ask_actions"]["granted"] is False
    assert (await grant(c)).json()["granted"] is True


@needs_database
async def test_revoking_actions_leaves_answers_and_manual_logging(baby_api):
    c = baby_api.client
    turn_on(baby_api)
    await answers_on(c)
    await grant(c)
    # Taking it back works from any phone, even one that never showed the disclosure.
    response = await c.delete(f"{BASE}/ask/actions/consent", headers=GEN)
    assert response.status_code == 200 and response.json() == {"granted": False}
    row = await stored(baby_api)
    assert ASK_ACTIONS_KEY not in row.profile and ask_v2_allowed(row.profile, "owner")
    assert (await bootstrap(c)).json()["ask_actions"]["granted"] is False
    logged = await c.post(f"{BASE}/records", headers=GEN, json=shared.payload())
    assert logged.status_code == 200, logged.text


@needs_database
async def test_disabling_or_rolling_back_stops_actions_without_touching_answers(baby_api):
    c = baby_api.client
    turn_on(baby_api)
    await answers_on(c)
    await grant(c)
    for changes in ({"baby_ask_actions_enabled": False}, {"baby_ask_actions_reviewed_version": "older"},
                    {"baby_ask_actions_users": "other"}):
        turn_on(baby_api, **changes)
        # The saved permission still shows on a capable phone, to be taken back, never offered.
        shown = (await bootstrap(c)).json()["ask_actions"]
        assert shown["granted"] is True and shown["offered"] is False
        assert "ask_actions" not in (await bootstrap(c, BUILD_88)).text
        assert (await grant(c)).status_code == 403
        assert not ask_actions_on("owner") and ask_v2_allowed((await stored(baby_api)).profile, "owner")
    # Revoking still works while off, and then there's nothing left to show.
    assert (await c.delete(f"{BASE}/ask/actions/consent", headers=(await phones(c)).new)).json() == {"granted": False}
    assert "ask_actions" not in (await bootstrap(c)).text
    turn_on(baby_api)
    await grant(c)
    # A release rolled back to turns AI off and on without knowing the grant: it no longer counts.
    async with baby_api.sessions() as db:
        await db.execute(update(BabyMembership).where(BabyMembership.app_user_id == "owner")
                         .values(consent_epoch=BabyMembership.consent_epoch + 2))
        await db.commit()
    assert (await bootstrap(c)).json()["ask_actions"]["granted"] is False


@needs_database
async def test_a_delayed_grant_after_a_revoke_or_ai_off_and_on_is_refused(baby_api):
    """#1214 review: the grant is bound to the state its disclosure opened against, checked under the lock."""
    c = baby_api.client
    turn_on(baby_api)
    await answers_on(c)
    h = await phones(c)
    # Opened, then taken back on another phone though nothing was granted: the delayed Allow can't land.
    before = await opened(c)
    assert (await c.delete(f"{BASE}/ask/actions/consent", headers=GEN)).json() == {"granted": False}
    refused = await grant(c, state=before)
    assert refused.status_code == 409 and refused.json()["detail"]["code"] == "ask_actions_changed"
    assert ASK_ACTIONS_KEY not in (await stored(baby_api)).profile
    # Opened, then AI turned off and on with answers accepted again.
    before = await opened(c)
    await c.patch(f"{BASE}/profile", headers=GEN, json={"ai_consent": False})
    await answers_on(c, h.b88)
    assert (await grant(c, state=before)).status_code == 409
    assert not ask_actions_granted(await stored(baby_api))
    # Granted elsewhere then revoked: the first phone's old Allow doesn't come back either.
    before = await opened(c)
    assert (await grant(c, state=before)).status_code == 200
    await c.delete(f"{BASE}/ask/actions/consent", headers=GEN)
    assert (await grant(c, state=before)).status_code == 409
    # Only a fresh look grants.
    assert (await grant(c)).status_code == 200


@needs_database
async def test_the_revision_survives_older_saves_and_no_phone_can_set_it(baby_api):
    c = baby_api.client
    turn_on(baby_api)
    await answers_on(c)
    await c.delete(f"{BASE}/ask/actions/consent", headers=GEN)
    before = await opened(c)
    revision = (await stored(baby_api)).profile[ask_gate.ASK_ACTIONS_REVISION_KEY]
    h = await phones(c)
    # An older build's whole-profile save keeps it, and nothing it sends can move it back.
    saved = await c.patch(f"{BASE}/profile", headers=h.b88, json={"display_name": "B", "ai_consent": True})
    assert saved.status_code == 200 and "ask_actions" not in saved.text
    for key in (ask_gate.ASK_ACTIONS_REVISION_KEY, ASK_ACTIONS_KEY):
        assert (await c.patch(f"{BASE}/profile", headers=h.new, json={key: 0})).status_code == 422
    assert (await stored(baby_api)).profile[ask_gate.ASK_ACTIONS_REVISION_KEY] == revision
    assert await opened(c) == before
    assert "ask_actions" not in (await c.get(f"{BASE}/export", headers=GEN)).text


@needs_database
async def test_other_wording_can_take_back_but_never_grant(baby_api):
    c = baby_api.client
    turn_on(baby_api)
    await answers_on(c)
    h = await phones(c)
    other = {**h.new, "X-Baby-Ask-Actions": str(ASK_ACTIONS_CONSENT_VERSION + 1)}
    assert "ask_actions" not in (await bootstrap(c, other)).text
    assert (await grant(c, headers=other)).status_code == 403
    await grant(c)
    shown = (await bootstrap(c, other)).json()["ask_actions"]
    assert shown["granted"] is True and shown["offered"] is False
    assert (await c.delete(f"{BASE}/ask/actions/consent", headers=other)).json() == {"granted": False}
    assert not ask_actions_granted(await stored(baby_api))


@needs_database
async def test_family_generation_cannot_grant_or_revoke_personal_permission(baby_api, family):
    c = baby_api.client
    turn_on(baby_api)
    await answers_on(c)
    headers = {**NEW, "X-Baby-Space": str(family), "X-Baby-Generation": "7"}
    state = await opened(c)
    assert (await grant(c, headers=headers, state=state)).status_code == 403
    assert (await grant(c, state=state)).status_code == 200
    assert (await c.delete(f"{BASE}/ask/actions/consent", headers=headers)).status_code == 403
    assert ask_actions_granted(await stored(baby_api))

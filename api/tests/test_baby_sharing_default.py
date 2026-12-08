"""Where a parent's new entries start (#989): a per-account profile setting, shared with the family unless she says Just me."""

import pytest

from app.domains.baby.models import BabyMembership
from tests import test_baby_integration as shared

baby_api = shared.baby_api
pytestmark = pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
PROFILE = "/api/v1/baby/profile"


async def test_new_entries_start_shared_until_she_chooses_just_me(baby_api):
    boot = (await baby_api.client.post("/api/v1/baby/bootstrap")).json()
    assert boot["profile"]["new_entries_shared"] is True
    response = await baby_api.client.patch(PROFILE, headers=shared.GEN, json={"new_entries_shared": False})
    assert response.status_code == 200, response.text
    assert response.json()["new_entries_shared"] is False
    async with baby_api.sessions() as db:
        assert (await db.get(BabyMembership, "owner")).profile["new_entries_shared"] is False
    boot = (await baby_api.client.post("/api/v1/baby/bootstrap")).json()
    assert boot["profile"]["new_entries_shared"] is False


async def test_an_older_build_that_never_sends_it_keeps_her_choice(baby_api):
    # Build 61 sends only what a screen changes, and never this key.
    assert (await baby_api.client.patch(PROFILE, headers=shared.GEN, json={"new_entries_shared": False})).status_code == 200
    for body in ({"display_name": "Kami"}, {"timezone": "Pacific/Guam"}, {"ai_consent": False}):
        response = await baby_api.client.patch(PROFILE, headers=shared.GEN, json=body)
        assert response.status_code == 200, response.text
        assert response.json()["new_entries_shared"] is False


@pytest.mark.parametrize("value", [None, "no", 0])
async def test_only_true_or_false_is_taken(baby_api, value):
    response = await baby_api.client.patch(PROFILE, headers=shared.GEN, json={"new_entries_shared": value})
    assert response.status_code == 422
    async with baby_api.sessions() as db:
        assert (await db.get(BabyMembership, "owner")).profile.get("new_entries_shared", True) is True

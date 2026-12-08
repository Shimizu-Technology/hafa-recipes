"""The photos she chose for Today's strip: kept per account in her profile, ids only, at most 12."""

import pytest

from app.domains.baby.models import BabyMembership
from tests import test_baby_integration as shared

baby_api = shared.baby_api
pytestmark = pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
PROFILE = "/api/v1/baby/profile"
CHOSEN = [{"id": "photo-1", "child": "mia"}, {"id": "photo-2", "child": "mia"}]


async def test_none_until_she_chooses_and_kept_in_her_order(baby_api):
    boot = (await baby_api.client.post("/api/v1/baby/bootstrap")).json()
    assert boot["profile"]["today_photos"] == []
    response = await baby_api.client.patch(PROFILE, headers=shared.GEN, json={"today_photos": CHOSEN[::-1]})
    assert response.status_code == 200, response.text
    assert response.json()["today_photos"] == CHOSEN[::-1]
    async with baby_api.sessions() as db:
        assert (await db.get(BabyMembership, "owner")).profile["today_photos"] == CHOSEN[::-1]
    boot = (await baby_api.client.post("/api/v1/baby/bootstrap")).json()
    assert boot["profile"]["today_photos"] == CHOSEN[::-1]
    # Another screen's save, or an older build's, leaves them.
    response = await baby_api.client.patch(PROFILE, headers=shared.GEN, json={"display_name": "Kami"})
    assert response.json()["today_photos"] == CHOSEN[::-1]
    response = await baby_api.client.patch(PROFILE, headers=shared.GEN, json={"today_photos": []})
    assert response.json()["today_photos"] == []


@pytest.mark.parametrize("value", [None, "photo-1", [{"id": "photo-1"}], [{"id": "../x", "child": "mia"}],
                                   [{"id": f"p{n}", "child": "mia"} for n in range(13)]])
async def test_only_a_short_list_of_ids_is_taken(baby_api, value):
    response = await baby_api.client.patch(PROFILE, headers=shared.GEN, json={"today_photos": value})
    assert response.status_code == 422
    async with baby_api.sessions() as db:
        assert (await db.get(BabyMembership, "owner")).profile.get("today_photos", []) == []


async def test_each_account_keeps_its_own(baby_api):
    other = {**shared.GEN, "X-Test-Owner": "other"}
    assert (await baby_api.client.patch(PROFILE, headers=shared.GEN, json={"today_photos": CHOSEN})).status_code == 200
    assert (await baby_api.client.post("/api/v1/baby/bootstrap", headers={"X-Test-Owner": "other"})).json()["profile"]["today_photos"] == []
    response = await baby_api.client.patch(PROFILE, headers=other, json={"today_photos": CHOSEN[:1]})
    assert response.status_code == 200, response.text
    assert (await baby_api.client.post("/api/v1/baby/bootstrap")).json()["profile"]["today_photos"] == CHOSEN


async def test_it_and_the_sharing_default_leave_each_other_alone(baby_api):
    c = baby_api.client
    assert (await c.patch(PROFILE, headers=shared.GEN, json={"new_entries_shared": False})).status_code == 200
    response = await c.patch(PROFILE, headers=shared.GEN, json={"today_photos": CHOSEN})
    assert response.json()["new_entries_shared"] is False
    response = await c.patch(PROFILE, headers=shared.GEN, json={"new_entries_shared": True})
    assert response.json()["today_photos"] == CHOSEN
    async with baby_api.sessions() as db:
        profile = (await db.get(BabyMembership, "owner")).profile
        assert profile["today_photos"] == CHOSEN and profile["new_entries_shared"] is True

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


async def test_two_phones_saving_for_different_babies_keep_each_others_choices(baby_api):
    """#1021: each phone sends only the baby it changed, and the API merges it into what's stored."""
    c = baby_api.client
    leo = [{"id": "leo-1", "child": "leo"}]
    assert (await c.patch(PROFILE, headers=shared.GEN, json={"today_photos": CHOSEN + leo})).status_code == 200
    # One phone, which read all of that, changes Leo's.
    first = await c.patch(PROFILE, headers=shared.GEN, json={"today_photos_by_child": {"leo": ["leo-2", "leo-1"]}})
    assert first.status_code == 200, first.text
    assert first.json()["today_photos"] == [*CHOSEN, {"id": "leo-2", "child": "leo"}, {"id": "leo-1", "child": "leo"}]
    # The other read it before that, and changes Mia's: Leo's new choice stays.
    second = await c.patch(PROFILE, headers=shared.GEN, json={"today_photos_by_child": {"mia": ["photo-2", "photo-3", "photo-2"]}})
    assert second.status_code == 200, second.text
    expected = [{"id": "leo-2", "child": "leo"}, {"id": "leo-1", "child": "leo"},
                {"id": "photo-2", "child": "mia"}, {"id": "photo-3", "child": "mia"}]
    assert second.json()["today_photos"] == expected
    assert "today_photos_by_child" not in second.json()
    async with baby_api.sessions() as db:
        profile = (await db.get(BabyMembership, "owner")).profile
        assert profile["today_photos"] == expected and "today_photos_by_child" not in profile
    # An empty list takes one baby's off.
    cleared = await c.patch(PROFILE, headers=shared.GEN, json={"today_photos_by_child": {"leo": []}})
    assert cleared.json()["today_photos"] == expected[2:]


async def test_a_save_by_baby_that_no_longer_fits_keeps_none_of_it(baby_api):
    """CodeRabbit on #1053: her other phone filled Today since this one read it. Keeping only some of what she sent
    would say they're on Today when they aren't, so none is kept, and the app tells her Today is full."""
    c = baby_api.client
    others = [{"id": f"leo-{n}", "child": "leo"} for n in range(11)]
    assert (await c.patch(PROFILE, headers=shared.GEN, json={"today_photos": others})).status_code == 200
    refused = await c.patch(PROFILE, headers=shared.GEN, json={"today_photos_by_child": {"mia": ["photo-1", "photo-2"]}})
    assert refused.status_code == 422
    assert refused.json()["detail"] == "Today shows up to 12 photos. Take one off in Photos for Today first"
    async with baby_api.sessions() as db:
        assert (await db.get(BabyMembership, "owner")).profile["today_photos"] == others
    # One fits.
    one = await c.patch(PROFILE, headers=shared.GEN, json={"today_photos_by_child": {"mia": ["photo-1"]}})
    assert one.status_code == 200 and one.json()["today_photos"] == [*others, {"id": "photo-1", "child": "mia"}]


@pytest.mark.parametrize("value", [
    {"today_photos_by_child": {"mia": "photo-1"}},
    {"today_photos_by_child": {"../x": ["photo-1"]}},
    {"today_photos_by_child": {"mia": ["../x"]}},
    {"today_photos_by_child": {"mia": [f"p{n}" for n in range(13)]}},
    {"today_photos_by_child": {f"c{n}": [] for n in range(13)}},
    {"today_photos_by_child": {"mia": ["photo-1"]}, "today_photos": CHOSEN},
    {"today_photos_by_child": None},
    {"today_photos_by_child": None, "today_photos": CHOSEN},
    {"today_photos_by_child": {"mia": ["photo-1"]}, "today_photos": None},
])
async def test_by_baby_takes_only_short_lists_of_ids_and_not_with_the_whole_list(baby_api, value):
    response = await baby_api.client.patch(PROFILE, headers=shared.GEN, json=value)
    assert response.status_code == 422
    async with baby_api.sessions() as db:
        assert (await db.get(BabyMembership, "owner")).profile.get("today_photos", []) == []

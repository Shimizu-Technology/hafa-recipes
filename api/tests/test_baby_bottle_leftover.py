"""Bottle good for (Dec 19): the usual bottle size rides with the baby, and a formula feed can say how much was made or
which bottle it came from. Older builds can't lose either, and totals still count what she drank."""
from uuid import UUID, uuid4

import pytest
from pydantic import ValidationError

from app.domains.baby.ask_care import feed_details
from app.domains.baby.models import BabyChild, BabyRecord
from app.domains.baby.schemas import RecordCreate
from app.domains.baby.stats import rolling_24h, summarize
from tests import test_baby_child_details as details
from tests import test_baby_integration as shared
from tests import test_baby_stats as stats

baby_api = shared.baby_api
needs_database = pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
API, CHILDREN = "/api/v1/baby", details.CHILDREN
MADE = {"amount": 60, "unit": "ml"}


def feed(**data):
    return RecordCreate.model_validate({"kind": "feeding", "title": "Feed", "occurred_at": "2026-12-19T08:00:00+10:00",
                                        "data": {"method": "bottle", "amount": 35, "unit": "ml", "contents": "formula", **data}}).data


def test_a_new_formula_bottle_keeps_what_was_made_and_a_leftover_feed_its_bottle():
    assert feed(made=MADE)["made"] == MADE
    assert feed(made={"amount": 2, "unit": "oz"})["made"] == {"amount": 2, "unit": "oz"}
    source = str(uuid4())
    assert feed(from_bottle=source)["from_bottle"] == source
    # Unset, neither is on the wire, so a create from before this hashes as it did.
    plain = feed()
    assert "made" not in plain and "from_bottle" not in plain


@pytest.mark.parametrize("bad", [
    {"made": {"amount": 0, "unit": "ml"}}, {"made": {"amount": 60}}, {"made": {"amount": 60, "unit": "cup"}},
    {"made": {"amount": 60, "unit": "ml", "scoops": 1}}, {"made": 60}, {"made": {"amount": 10001, "unit": "ml"}},
    {"from_bottle": "not-an-id"}, {"made": MADE, "from_bottle": str(uuid4())},
])
def test_a_bottle_that_cant_be_read_is_refused(bad):
    with pytest.raises(ValidationError):
        feed(**bad)


@pytest.mark.parametrize("change", [{"contents": "breast_milk"}, {"contents": None}, {"method": "breast", "amount": None, "unit": None}])
def test_only_a_formula_bottle_keeps_them(change):
    for extra in ({"made": MADE}, {"from_bottle": str(uuid4())}):
        data = feed(**extra, **change)
        assert "made" not in data and "from_bottle" not in data


def test_totals_and_ask_count_what_she_drank_not_what_was_made():
    rows = [stats.row("feeding", stats.guam(11, 4, 18), method="bottle", amount=35, unit="ml", contents="formula", made=MADE),
            stats.row("feeding", stats.guam(11, 4, 18, 30), method="bottle", amount=25, unit="ml", contents="formula",
                      from_bottle=str(uuid4()))]
    feeding = summarize(rows, rolling_24h(stats.GUAM, stats.AT), stats.GUAM)["feeding"]
    assert feeding["bottle_count"] == 2 and feeding["bottle_ml"] == 60
    assert feeding["bottle_contents"]["formula"] == {"count": 2, "ml": 60, "oz": 0}
    assert feed_details(rows[0].data) == {"method": "bottle", "amount": 35, "unit": "ml", "contents": "formula"}


@needs_database
async def test_older_edits_keep_a_bottles_made_and_link_and_a_change_of_milk_drops_them(baby_api):
    c = baby_api.client
    made = shared.payload("feeding", data={"method": "bottle", "amount": 35, "unit": "ml", "contents": "formula", "made": MADE})
    rest = shared.payload("feeding", data={"method": "bottle", "amount": 25, "unit": "ml", "contents": "formula", "from_bottle": made["id"]})
    for body in (made, rest):
        saved = await c.post(f"{API}/records", headers=shared.GEN, json=body)
        assert saved.status_code == 200, saved.text
        assert saved.json()["data"].items() >= body["data"].items()

    async def patched(body, revision, data, headers=shared.GEN):
        response = await c.patch(f"{API}/records/{body['id']}", headers=headers, json={"revision": revision, "data": data})
        assert response.status_code == 200, response.text
        async with baby_api.sessions() as db:
            assert (await db.get(BabyRecord, UUID(body["id"]))).data == response.json()["data"]
        return response.json()["data"]

    # A build from before this sends only what it knows: the amount she drank changes, the bottle stays.
    for headers in (shared.GEN, {**shared.GEN, "X-Baby-Client": "2"}):
        revision = 1 if headers is shared.GEN else 2
        assert (await patched(made, revision, {"method": "bottle", "amount": 40, "unit": "ml"}, headers))["made"] == MADE
        assert (await patched(rest, revision, {"method": "bottle", "amount": 20, "unit": "ml"}, headers))["from_bottle"] == made["id"]
    # Breast milk or nursing has no leftover to time.
    assert "made" not in await patched(made, 3, {"method": "bottle", "amount": 40, "unit": "ml", "contents": "breast_milk"})
    assert "from_bottle" not in await patched(rest, 3, {"method": "breast", "side": "left"})


@needs_database
async def test_usual_bottle_is_kept_replaced_whole_checked_and_cleared(baby_api):
    c, h = baby_api.client, shared.GEN
    identifier = await details.born_with_details(baby_api, h, {"sex": "girl", "bottle": MADE})
    async with baby_api.sessions() as db:
        assert (await db.get(BabyChild, UUID(identifier))).details == {"sex": "girl", "bottle": MADE}
    # A build that doesn't know it, saving the rest of the profile, can't lose it.
    kept = await c.patch(f"{CHILDREN}/{identifier}", headers=h, json={"revision": 1, "details": {"sex": "boy", "feeding": "bottle"}})
    assert kept.status_code == 200 and kept.json()["details"]["bottle"] == MADE
    changed = await c.patch(f"{CHILDREN}/{identifier}", headers=h, json={"revision": 2, "details": {"bottle": {"amount": 2.5, "unit": "oz"}}})
    assert changed.status_code == 200 and changed.json()["details"]["bottle"] == {"amount": 2.5, "unit": "oz"}
    for bad in ({"amount": 0, "unit": "ml"}, {"amount": 60}, {"amount": 60, "unit": "cup"}, {"amount": 60, "unit": "ml", "x": 1}, "60 mL"):
        refused = await c.patch(f"{CHILDREN}/{identifier}", headers=h, json={"revision": 3, "details": {"bottle": bad}})
        assert refused.status_code == 422, bad
        assert refused.json()["detail"] == "Enter how much you make per bottle, in mL or oz"
    cleared = await c.patch(f"{CHILDREN}/{identifier}", headers=h, json={"revision": 3, "details": {"bottle": None}})
    assert cleared.status_code == 200 and "bottle" not in cleared.json()["details"]

"""#990: one "Photos & papers" list per baby. `files=true` lists only records holding a file this reader may open."""
import pytest

from tests import test_baby_access as foundation
from tests import test_baby_family_recheck as recheck
from tests import test_baby_family_records as records
from tests.test_baby_birth_papers import birth_record
from tests.test_baby_care_kinds import allow_new_kinds
from tests.test_baby_diaper_photos import make_caregiver
from tests.test_baby_family_attachments import upload  # noqa: F401 - a fixture
from tests.test_baby_good_moments import save, show

baby_api, family, pytestmark = foundation.baby_api, foundation.family, foundation.pytestmark
API = "/api/v1/baby"


@pytest.fixture(autouse=True)
async def new_kinds(baby_api):
    await allow_new_kinds(baby_api)
    baby_api.settings.baby_new_kinds_enabled = True


async def every_kind(c, family, upload):  # noqa: F811
    """One record of each kind that holds a file, and one that holds none. Returns {name: (record id, file id)}."""
    mine, made = records.headers(family), {}
    for name, kind, data in (
        ("diaper", "diaper", {"type": "dirty"}),
        ("concern", "journal", {"concern": True}),
        ("journal", "journal", {}),
        ("moment", "journal", {"moment": True}),
        ("milestone", "milestone", {"milestone_id": "2m-social-1"}),
        ("first", "milestone", {}),
        ("visit", "event", {"category": "appointment", "timezone": "Pacific/Guam"}),
    ):
        photo = await upload()
        made[name] = ((await save(c, mine, kind, name, {**data, "attachment_ids": [photo]}))["id"], photo)
    paper = await upload()
    birth = birth_record([paper])
    assert (await c.post(f"{API}/records", headers=mine, json=birth)).status_code == 200
    made["birth"] = (birth["id"], paper)
    await save(c, mine, "diaper", "No photo", {"type": "wet"})
    return made


async def listed(c, headers):
    page = await c.get(f"{API}/records", headers=headers, params={"files": "true", "limit": 100})
    assert page.status_code == 200, page.text
    return {row["id"]: row["data"].get("attachment_ids") for row in page.json()["items"]}


async def test_a_parent_lists_every_record_with_a_file_and_nothing_else(baby_api, family, upload):  # noqa: F811
    c = baby_api.client
    made = await every_kind(c, family, upload)
    for who in ("owner", "other"):
        assert await listed(c, records.headers(family, who)) == {record: [photo] for record, photo in made.values()}


async def test_a_caregiver_lists_only_what_they_may_open(baby_api, family, upload):  # noqa: F811
    c, theirs = baby_api.client, records.headers(family, "other")
    made = await every_kind(c, family, upload)
    await make_caregiver(baby_api, family)
    # Nothing is shown to caregivers yet: no diaper, concern, visit, birth paper, journal, moment or milestone photo.
    assert await listed(c, theirs) == {}
    for name in ("moment", "milestone"):
        current = (await c.get(f"{API}/records/{made[name][0]}", headers=records.headers(family))).json()
        await show(c, family, current, True)
    # Their own photo on a first of theirs, and on the parents' unshown first beside the parents' photo.
    own = await recheck.upload(baby_api, family, "other", records.headers(family)["X-Baby-Generation"])
    mine = await save(c, theirs, "milestone", "First tooth", {"attachment_ids": [own]})
    first = (await c.get(f"{API}/records/{made['first'][0]}", headers=records.headers(family))).json()
    edited = await c.patch(f"{API}/records/{first['id']}", headers=theirs,
                           json={"revision": first["revision"], "data": {"milestone_id": None, "attachment_ids": [own]}})
    assert edited.status_code == 200, edited.text
    # Their own upload put on a parent's diaper stays off their list, as the diaper's answer leaves it off (visit_response).
    diaper = await save(c, records.headers(family), "diaper", "With theirs", {"type": "wet", "attachment_ids": [own]})
    assert "attachment_ids" not in (await c.get(f"{API}/records/{diaper['id']}", headers=theirs)).json()["data"]
    found = await listed(c, theirs)
    assert found == {made["moment"][0]: [made["moment"][1]], made["milestone"][0]: [made["milestone"][1]],
                     mine["id"]: [own], first["id"]: [own]}
    # Every file listed opens, and none of the hidden ones does.
    for files in found.values():
        for photo in files:
            assert (await c.get(f"{API}/attachments/{photo}", headers=theirs)).status_code == 200
    for name in ("diaper", "concern", "journal", "first", "visit", "birth"):
        assert (await c.get(f"{API}/attachments/{made[name][1]}", headers=theirs)).status_code == 404

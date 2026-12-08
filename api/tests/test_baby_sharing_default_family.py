"""#989 with families on: choosing Just me for new entries stops every family share credential of hers, on every phone."""
from uuid import uuid4

from app.domains.baby.models import BabyMembership
from app.domains.baby.share_models import BabyShareCredential
from tests import test_baby_access as foundation
from tests import test_baby_family_records as records
from tests import test_baby_share_integration as native

baby_api, family, pytestmark = foundation.baby_api, foundation.family, foundation.pytestmark
PROFILE = "/api/v1/baby/profile"


async def provision(c, headers):
    result = await c.post("/api/v1/baby/share/session", headers=headers, json={"installation_id": str(uuid4())})
    assert result.status_code == 201, result.text
    return result.json()["credential_id"], {"Authorization": "Bearer " + result.json()["token"]}


async def test_just_me_stops_a_family_share_credential_and_keeps_her_own(baby_api, family):
    c = baby_api.client
    c._transport.app.include_router(native.router)
    async with baby_api.sessions() as db:
        personal = (await db.get(BabyMembership, "owner")).personal_space_id
    # Another phone, which hasn't opened Baby since: its share extension still holds the family credential.
    family_id, to_family = await provision(c, records.headers(family))
    _, to_her = await provision(c, records.headers(personal, generation=1))
    assert (await c.post("/api/v1/baby/share/captures", headers=to_family, json=native.capture())).status_code == 202
    response = await c.patch(PROFILE, headers=records.headers(family), json={"new_entries_shared": False})
    assert response.status_code == 200, response.text
    assert (await c.post("/api/v1/baby/share/captures", headers=to_family, json=native.capture())).status_code == 401
    assert (await c.post("/api/v1/baby/share/captures", headers=to_her, json=native.capture())).status_code == 202
    async with baby_api.sessions() as db:
        row = await db.get(BabyShareCredential, family_id)
        assert row.revoked_at is not None and row.change_seq > 0


async def test_only_the_flip_to_just_me_stops_credentials(baby_api, family):
    c = baby_api.client
    c._transport.app.include_router(native.router)
    _, to_family = await provision(c, records.headers(family))
    for body in ({"new_entries_shared": True}, {"display_name": "Kami"}):
        assert (await c.patch(PROFILE, headers=records.headers(family), json=body)).status_code == 200
    assert (await c.post("/api/v1/baby/share/captures", headers=to_family, json=native.capture())).status_code == 202
    assert (await c.patch(PROFILE, headers=records.headers(family), json={"new_entries_shared": False})).status_code == 200
    assert (await c.patch(PROFILE, headers=records.headers(family), json={"new_entries_shared": True})).status_code == 200
    # Shared again: a phone asks for a new family credential when it opens; the old one stays stopped.
    assert (await c.post("/api/v1/baby/share/captures", headers=to_family, json=native.capture())).status_code == 401
    _, again = await provision(c, records.headers(family))
    assert (await c.post("/api/v1/baby/share/captures", headers=again, json=native.capture())).status_code == 202

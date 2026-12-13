"""A file a private labor original holds never reaches a family on another entry's move (#1114)."""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy import update

from app.domains.baby import moves as baby_moves
from app.domains.baby.access import access_for, touch
from app.domains.baby.attachments import attachment_prefix
from app.domains.baby.models import BabyAttachment, BabyRecord
from tests import test_baby_integration as shared
from tests.test_baby_labor_build85_create import _committed, _family, step_wire
from tests.test_baby_labor_private_move import _headers, _move, _no_staging, _personal, _state

baby_api = shared.baby_api
API = "/api/v1/baby"
NOW = datetime(2026, 12, 13, 14, 30, tzinfo=UTC)
SHARED = "This entry has a Birth day file. Remove it from this entry before sharing"


async def _entry(api, personal, generation, data, tag):
    async with api.sessions() as db:
        target = (await access_for(db, "owner", client="3", space_id=personal, write=True)).target
        row = BabyRecord(id=uuid4(), app_user_id="owner", space_id=personal, generation=generation,
                         kind="journal", title="Synthetic moment", body="", occurred_at=NOW, data=data,
                         creation_hash=f"private-move-media-{tag}")
        await touch(row, target)
        await db.commit()
    return row.id


async def _file(api, personal, generation):
    identifier = uuid4()
    async with api.sessions() as db:
        target = (await access_for(db, "owner", client="3", space_id=personal, write=True)).target
        photo = BabyAttachment(id=identifier, app_user_id="owner", space_id=personal, generation=generation,
                               name="synthetic.png", mime_type="image/png", size=10, state="ready", byte_hash="a" * 64,
                               object_key=attachment_prefix(identifier, "owner", generation) + "asset")
        await touch(photo, target)
        await db.commit()
    return str(identifier)


async def _held_with_file(api):
    """A private original back in Just me after its family is deleted, edited down to a plain moment with a photo."""
    family_id, child_id = await _family(api)
    original = uuid4()
    await _committed(api, family_id, step_wire(original, child_id=child_id))
    deleted = await api.client.delete(f"{API}/family/{family_id}", headers=_headers(family_id, 1))
    assert deleted.status_code == 200, deleted.text
    personal, generation = await _personal(api)
    photo = await _file(api, personal, generation)
    async with api.sessions() as db:
        await db.execute(update(BabyRecord).where(BabyRecord.id == original)
                         .values(data={"moment": True, "attachment_ids": [photo]}))
        await db.commit()
    destination, _ = await _family(api, partner=True)
    return destination, personal, generation, photo


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_db_an_entry_sharing_a_held_originals_file_is_refused_a_family(baby_api, monkeypatch):
    destination, personal, generation, photo = await _held_with_file(baby_api)
    ordinary = await _entry(baby_api, personal, generation, {"moment": True, "attachment_ids": [photo]}, "ordinary")

    before = await _state(baby_api, ordinary)
    staged = _no_staging(monkeypatch)
    refused = await _move(baby_api, ordinary, space=personal, generation=generation, to=destination,
                          revision=before.row[2])
    assert refused.status_code == 422, refused.text
    assert refused.json()["detail"] == SHARED
    assert staged == []
    assert await _state(baby_api, ordinary) == before
    seen = await baby_api.client.get(f"{API}/records/{ordinary}", headers=_headers(destination, 1, "other"))
    assert seen.status_code == 404, seen.text

    # The same check holds under the move's locks, for a marker that lands after the preflight.
    async with baby_api.sessions() as db:
        access = await access_for(db, "owner", client="3", space_id=personal, write=True)
        row = await db.get(BabyRecord, ordinary)
        grant = next(g for g in access.spaces if g.id == destination)
        with pytest.raises(HTTPException) as caught:
            await baby_moves.move_record(db, access, row, grant)
        await db.rollback()
    assert (caught.value.status_code, caught.value.detail) == (422, SHARED)
    assert await _state(baby_api, ordinary) == before


@pytest.mark.parametrize("baby_api", [73, 76], indirect=True)
@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_db_ordinary_entries_and_their_files_move_as_before(baby_api):
    destination, _ = await _family(baby_api, partner=True)
    personal, generation = await _personal(baby_api)
    photo = await _file(baby_api, personal, generation)
    first = await _entry(baby_api, personal, generation, {"moment": True, "attachment_ids": [photo]}, "first")
    await _entry(baby_api, personal, generation, {"moment": True, "attachment_ids": [photo]}, "second")
    async with baby_api.sessions() as db:
        access = await access_for(db, "owner", client="3", space_id=personal, write=True)
        grant = next(g for g in access.spaces if g.id == destination)
        # A file shared only with ordinary entries passes the guard, before 074 and after.
        await baby_moves.guard_family_media(db, access, await db.get(BabyRecord, first), grant)
        await db.rollback()

    solo = await _file(baby_api, personal, generation)
    alone = await _entry(baby_api, personal, generation, {"moment": True, "attachment_ids": [solo]}, "alone")
    moved = await _move(baby_api, alone, space=personal, generation=generation, to=destination, revision=1)
    assert moved.status_code == 200, moved.text
    seen = await baby_api.client.get(f"{API}/records/{alone}", headers=_headers(destination, 1, "other"))
    assert seen.status_code == 200, seen.text
    assert seen.json()["data"]["attachment_ids"] == [solo]

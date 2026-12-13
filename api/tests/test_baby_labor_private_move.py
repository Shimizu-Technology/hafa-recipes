"""A private labor original never reaches a family through a generic move or Create family (#1114)."""

from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy import delete, func, select, update

from app.domains.baby import moves as baby_moves
from app.domains.baby.access import access_for, touch
from app.domains.baby.labor_build85_mapping import BabyLaborBuild85Mapping
from app.domains.baby.labor_storage import BabyLaborAssociation, BabyLaborRevision
from app.domains.baby.models import (
    BabyAttachment,
    BabyMembership,
    BabyMovedOut,
    BabyRecord,
    BabySpace,
    BabySpaceMember,
)
from app.models.deletion import DeletionCleanupJob
from tests import test_baby_integration as shared
from tests.test_baby_labor_build85_create import _committed, _family, step_wire

baby_api = shared.baby_api
API = "/api/v1/baby"
NOW = datetime(2026, 12, 13, 14, 30, tzinfo=UTC)


def _row(kind="journal", **data):
    return SimpleNamespace(id=uuid4(), kind=kind, child_id=None, data=data)


def test_unit_a_held_original_stays_personal_with_its_files():
    held = _row(moment=True, attachment_ids=["file-a"])
    bare = _row(moment=True)
    sharing = _row(moment=True, attachment_ids=["file-a"])
    ordinary = _row(moment=True)
    assert baby_moves.family_candidates([held, bare, sharing, ordinary], {held.id, bare.id}) == [ordinary]
    # Without the marker, today's behavior is unchanged.
    assert baby_moves.family_candidates([held, bare, sharing, ordinary]) == [held, bare, sharing, ordinary]
    child_entry = SimpleNamespace(id=uuid4(), kind="milestone", child_id=uuid4(), data={"attachment_ids": ["file-a"]})
    with pytest.raises(HTTPException) as caught:
        baby_moves.family_candidates([held, child_entry], {held.id})
    assert caught.value.status_code == 422


@pytest.mark.asyncio
async def test_unit_before_074_no_labor_table_is_read():
    class Db:
        async def scalar(self, *_args, **_kwargs):
            return False

        async def scalars(self, *_args, **_kwargs):
            raise AssertionError("no labor table exists to read")

    assert await baby_moves.private_labor_originals(Db(), [uuid4()]) == set()
    assert await baby_moves.private_labor_originals(Db(), []) == set()


async def _personal(api, actor="owner"):
    async with api.sessions() as db:
        member = await db.get(BabyMembership, actor)
        return member.personal_space_id, member.generation


def _headers(space, generation, actor="owner"):
    return {"X-Test-Owner": actor, "X-Baby-Client": "3", "X-Baby-Space": str(space),
            "X-Baby-Generation": str(generation)}


async def _move(api, record_id, *, space, generation, to, revision, actor="owner"):
    return await api.client.post(f"{API}/records/{record_id}/move", headers=_headers(space, generation, actor),
                                 json={"revision": revision, "space_id": str(to)})


async def _state(api, record_id):
    """Everything a move could write: the entry, every feed and access version, moves out, staged files."""
    async with api.sessions() as db:
        row = await db.get(BabyRecord, record_id)
        return SimpleNamespace(
            row=(row.space_id, row.generation, row.revision, row.change_seq, row.child_id, row.data),
            spaces=dict((await db.execute(select(BabySpace.id, BabySpace.change_seq))).all()),
            versions=set((await db.execute(select(
                BabySpaceMember.space_id, BabySpaceMember.app_user_id, BabySpaceMember.access_version))).all()),
            moved_out=await db.scalar(select(func.count()).select_from(BabyMovedOut)),
            jobs=await db.scalar(select(func.count()).select_from(DeletionCleanupJob)),
            files=await db.scalar(select(func.count()).select_from(BabyAttachment)),
        )


def _no_staging(monkeypatch):
    staged = []
    original = baby_moves.prepare_move_files

    async def counted(*args, **kwargs):
        staged.append(args[3] if len(args) > 3 else kwargs.get("record_id"))
        return await original(*args, **kwargs)

    monkeypatch.setattr(baby_moves, "prepare_move_files", counted)
    return staged


async def _assert_refused(api, monkeypatch, record_id, family_id, personal, generation):
    before = await _state(api, record_id)
    staged = _no_staging(monkeypatch)
    refused = await _move(api, record_id, space=personal, generation=generation, to=family_id,
                          revision=before.row[2])
    assert refused.status_code == 422, refused.text
    assert refused.json()["detail"] == baby_moves.PRIVATE_LABOR
    assert staged == []
    assert await _state(api, record_id) == before
    seen = await api.client.get(f"{API}/records/{record_id}", headers=_headers(family_id, 1, "other"))
    assert seen.status_code == 404, seen.text


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_db_private_original_is_refused_a_family_before_and_after_its_link_is_gone(baby_api, monkeypatch):
    family_id, child_id = await _family(baby_api, partner=True)
    record_id = uuid4()
    await _committed(baby_api, family_id, step_wire(record_id, child_id=child_id))
    personal, generation = await _personal(baby_api)

    await _assert_refused(baby_api, monkeypatch, record_id, family_id, personal, generation)

    # Keeping it to herself in her own space still works and changes nothing.
    before = await _state(baby_api, record_id)
    kept = await _move(baby_api, record_id, space=personal, generation=generation, to=personal,
                       revision=before.row[2])
    assert kept.status_code == 200, kept.text
    assert kept.json()["data"]["just_me"] is True
    assert await _state(baby_api, record_id) == before

    # The child link goes and the mapping retires (as on a deleted child or a lost grant), and even its labor
    # details are gone: the original still can't be published.
    async with baby_api.sessions() as db:
        await db.execute(delete(BabyLaborAssociation).where(BabyLaborAssociation.record_id == record_id))
        await db.execute(update(BabyLaborBuild85Mapping).where(BabyLaborBuild85Mapping.record_id == record_id)
                         .values(deleted_at=func.now()))
        await db.execute(update(BabyRecord).where(BabyRecord.id == record_id).values(data={"moment": True}))
        await db.commit()
    await _assert_refused(baby_api, monkeypatch, record_id, family_id, personal, generation)


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_db_create_family_after_leaving_keeps_the_original_personal(baby_api):
    family_id, child_id = await _family(baby_api, partner=True)
    record_id = uuid4()
    await _committed(baby_api, family_id, step_wire(record_id, child_id=child_id))
    personal, generation = await _personal(baby_api)
    left = await baby_api.client.post(f"{API}/family/{family_id}/leave", headers=_headers(family_id, 1))
    assert left.status_code == 200, left.text
    async with baby_api.sessions() as db:
        assert await db.get(BabyLaborAssociation, record_id) is None
        mapping = await db.scalar(select(BabyLaborBuild85Mapping).where(BabyLaborBuild85Mapping.record_id == record_id))
        assert mapping.deleted_at is not None and mapping.personal_record_id == record_id
        # Edited down to a plain moment, which Create family would otherwise bring along.
        await db.execute(update(BabyRecord).where(BabyRecord.id == record_id).values(data={"moment": True}))
        personal_write = (await access_for(db, "owner", client="3", space_id=personal, write=True)).target
        moment = BabyRecord(id=uuid4(), app_user_id="owner", space_id=personal, generation=generation,
                            kind="journal", title="Synthetic moment", body="", occurred_at=NOW, data={"moment": True},
                            creation_hash="private-move-moment")
        await touch(moment, personal_write)
        await db.commit()

    async with baby_api.sessions() as db:
        access = await access_for(db, "owner", client="3", space_id=personal, write=True)
        space = await baby_moves.create_family(db, access)
        await db.commit()
    async with baby_api.sessions() as db:
        original = await db.get(BabyRecord, record_id)
        assert (original.space_id, original.child_id) == (personal, None)
        assert (await db.get(BabyRecord, moment.id)).space_id == space.id


@pytest.mark.parametrize("baby_api", [73, 76], indirect=True)
@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_db_a_legacy_personal_labor_entry_moves_as_before(baby_api):
    family_id, _ = await _family(baby_api, partner=True)
    personal, generation = await _personal(baby_api)
    async with baby_api.sessions() as db:
        target = (await access_for(db, "owner", client="3", space_id=personal, write=True)).target
        legacy = BabyRecord(id=uuid4(), app_user_id="owner", space_id=personal, generation=generation,
                            kind="journal", title="Check", body="", occurred_at=NOW, data={"birth_step": "check", "check": {}},
                            creation_hash="private-move-legacy")
        await touch(legacy, target)
        await db.commit()
    moved = await _move(baby_api, legacy.id, space=personal, generation=generation, to=family_id, revision=1)
    assert moved.status_code == 200, moved.text
    seen = await baby_api.client.get(f"{API}/records/{legacy.id}", headers=_headers(family_id, 1, "other"))
    assert seen.status_code == 200, seen.text


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.parametrize("linked", [True, False])
@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_db_family_deletion_cannot_make_a_private_original_shareable(baby_api, monkeypatch, linked):
    family_id, child_id = await _family(baby_api)
    record_id = uuid4()
    await _committed(baby_api, family_id, step_wire(record_id, child_id=child_id if linked else None))
    personal, generation = await _personal(baby_api)
    deleted = await baby_api.client.delete(f"{API}/family/{family_id}", headers=_headers(family_id, 1))
    assert deleted.status_code == 200, deleted.text
    async with baby_api.sessions() as db:
        history = (await db.scalars(select(BabyLaborRevision).where(BabyLaborRevision.record_id == record_id))).one()
        assert (history.space_id, history.generation, history.snapshot) == (personal, generation, {"just_me": True})
        assert not await db.scalar(select(BabyLaborBuild85Mapping).where(BabyLaborBuild85Mapping.record_id == record_id))
        assert await db.get(BabyLaborAssociation, record_id) is None
    destination, _ = await _family(baby_api, partner=True)
    await _assert_refused(baby_api, monkeypatch, record_id, destination, personal, generation)


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_create_family_lookup_exceeds_asyncpg_parameter_limit(baby_api):
    family_id, child_id = await _family(baby_api)
    record_id = uuid4()
    await _committed(baby_api, family_id, step_wire(record_id, child_id=child_id))
    # Both preflight and the locked pass look up every Journal ID, including ordinary entries.
    rows = [SimpleNamespace(id=UUID(int=i), kind="journal") for i in range(32767)]
    rows.append(SimpleNamespace(id=record_id, kind="journal"))
    async with baby_api.sessions() as db:
        assert await baby_moves.held_originals(db, rows) == {record_id}

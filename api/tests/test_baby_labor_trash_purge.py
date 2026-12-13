"""Expiry and Delete now purge a deleted personal labor original's history, keeping its retired fences (#1114)."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from sqlalchemy import func, select, text

from app.domains.baby import labor_build85_create as create_mod
from app.domains.baby import trash
from app.domains.baby.access import access_for, touch
from app.domains.baby.labor_build85_guard import Build85WriteRejected
from app.domains.baby.labor_build85_mapping import BabyLaborBuild85Mapping
from app.domains.baby.labor_storage import (
    BabyLaborAssociation,
    BabyLaborReceipt,
    BabyLaborRevision,
    append_labor_revision,
)
from app.domains.baby.models import BabyAttachment, BabyRecord
from app.domains.baby.trash import BabyTrash
from tests import test_baby_integration as shared
from tests.test_baby_labor_build85_create import KEY, _access, _committed, _family, step_wire
from tests.test_baby_labor_build85_edit import _edited, _refused, old_patch

pytestmark = pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
baby_api = shared.baby_api
API = "/api/v1/baby"
NOW = datetime(2026, 12, 13, 14, 30, tzinfo=UTC)


def _later():
    return datetime.now(UTC) + timedelta(days=trash.TRASH_DAYS + 1)


def _headers(personal, actor="owner"):
    return {"X-Baby-Client": "3", "X-Test-Owner": actor, "X-Baby-Space": str(personal), "X-Baby-Generation": "1"}


async def _personal(baby_api, actor="owner"):
    async with baby_api.sessions() as db:
        return (await access_for(db, actor, client="2", write=False)).member.personal_space_id


async def _labor(baby_api, record_id):
    """Everything 074 and the Build 85 mapping hold for one entry, read back from a fresh session."""
    async with baby_api.sessions() as db:
        record = await db.get(BabyRecord, record_id)
        link = await db.get(BabyLaborAssociation, record_id)
        return {
            "record": (record.space_id, record.revision, record.deleted_at, record.title, record.body, record.data),
            "revisions": [(row.audience, row.snapshot) for row in await db.scalars(
                select(BabyLaborRevision).where(BabyLaborRevision.record_id == record_id)
                .order_by(BabyLaborRevision.revision))],
            "link": None if link is None else (link.child_id, link.lifecycle_id, link.revision),
            "receipts": [(row.operation_id, row.operation_kind, row.request_fingerprint, row.lifecycle_id,
                          row.retired_at) for row in await db.scalars(
                select(BabyLaborReceipt).where(BabyLaborReceipt.record_id == record_id)
                .order_by(BabyLaborReceipt.operation_id))],
            "mappings": [(row.wire_revision, row.personal_revision, row.deleted_at) for row in await db.scalars(
                select(BabyLaborBuild85Mapping).where(BabyLaborBuild85Mapping.record_id == record_id))],
            "kept": await db.scalar(select(func.count()).select_from(BabyTrash).where(BabyTrash.record_id == record_id)),
        }


async def _others(baby_api, family_id, child_id):
    """A live original of hers, and her partner's own private original: neither may be touched."""
    mine = uuid4()
    await _committed(baby_api, family_id, step_wire(mine, child_id=child_id, title="Mine"))
    theirs = uuid4()
    async with baby_api.sessions() as db:
        await create_mod.create_build85_private_record(
            db, await _access(db, family_id, "other"), step_wire(theirs, child_id=child_id, title="Theirs"),
            family_space_id=family_id, family_generation=1, key=KEY, phase="unclassified", time_precision="exact")
        await db.commit()
    return mine, theirs


async def _kept(baby_api):
    """A Build 85 check with its personal-audience history (#1176) and a lost-reply edit receipt (#1175), then
    deleted from her personal Journal into Recently Deleted. Her live original and her partner's sit alongside."""
    family_id, child_id = await _family(baby_api, partner=True)
    record_id = uuid4()
    wire = step_wire(record_id, child_id=child_id)
    await _committed(baby_api, family_id, wire)
    patch = old_patch(wire, 1, data={"check": {"dilation_cm": 6}}, body="Synthetic note")
    await _edited(baby_api, family_id, record_id, patch)
    others = await _others(baby_api, family_id, child_id)
    personal = await _personal(baby_api)
    live = await _labor(baby_api, record_id)
    assert live["revisions"] == [("just_me", {"just_me": True})] and live["link"] is not None
    assert [receipt[1] for receipt in live["receipts"]] == ["update"]
    deleted = await baby_api.client.delete(f"{API}/records/{record_id}", params={"revision": 2},
                                           headers=_headers(personal))
    assert deleted.status_code == 204, deleted.text
    items = (await baby_api.client.get(f"{API}/trash", headers=_headers(personal))).json()["items"]
    assert [item["record_id"] for item in items] == [str(record_id)]
    return family_id, record_id, patch, personal, items[0]["id"], others


async def _bystanders(baby_api, others):
    return [await _labor(baby_api, record_id) for record_id in others]


async def _files(baby_api):
    async with baby_api.sessions() as db:
        return await db.scalar(select(func.count()).select_from(BabyAttachment))


async def _assert_purged(baby_api, family_id, record_id, patch, deleted):
    after = await _labor(baby_api, record_id)
    # The entry stays wiped and deleted; its history and child link are gone.
    assert after["record"] == deleted["record"] and after["record"][2] is not None
    assert after["record"][3:] == ("", "", {})
    assert after["revisions"] == [] and after["link"] is None and after["kept"] == 0
    # Its content-free fences stay retired, so the old edit still can't replay or revive it.
    assert after["receipts"] == deleted["receipts"] and all(receipt[-1] is not None for receipt in after["receipts"])
    assert after["mappings"] == deleted["mappings"] and after["mappings"][0][2] is not None
    await _refused(baby_api, family_id, record_id, patch, Build85WriteRejected, "tombstoned")
    assert await _labor(baby_api, record_id) == after


async def _expire(baby_api, at=None):
    async with baby_api.sessions() as db:
        return await trash.purge_due(db, at=at or _later())


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_expiry_purges_history_and_keeps_retired_fences(baby_api):
    family_id, record_id, patch, personal, _, others = await _kept(baby_api)
    deleted = await _labor(baby_api, record_id)
    # Deleting kept its history for a restore; only its receipts retired.
    assert deleted["revisions"] and deleted["link"] is not None and deleted["kept"] == 1
    assert all(receipt[-1] is not None for receipt in deleted["receipts"])
    around, files = await _bystanders(baby_api, others), await _files(baby_api)

    # Not yet due: nothing happens.
    assert await _expire(baby_api, at=datetime.now(UTC)) == 0
    assert await _labor(baby_api, record_id) == deleted

    assert await _expire(baby_api) == 1
    await _assert_purged(baby_api, family_id, record_id, patch, deleted)
    assert await _bystanders(baby_api, others) == around and await _files(baby_api) == files
    assert (await baby_api.client.get(f"{API}/trash", headers=_headers(personal))).json()["items"] == []
    assert await _expire(baby_api) == 0


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_delete_now_purges_history_and_keeps_retired_fences(baby_api):
    family_id, record_id, patch, personal, item_id, others = await _kept(baby_api)
    deleted = await _labor(baby_api, record_id)
    around = await _bystanders(baby_api, others)

    # Her partner can neither see nor erase it.
    refused = await baby_api.client.delete(f"{API}/trash/{item_id}", headers=_headers(await _personal(baby_api, "other"), "other"))
    assert refused.status_code == 404, refused.text
    assert await _labor(baby_api, record_id) == deleted

    erased = await baby_api.client.delete(f"{API}/trash/{item_id}", headers=_headers(personal))
    assert erased.status_code == 204, erased.text
    await _assert_purged(baby_api, family_id, record_id, patch, deleted)
    assert await _bystanders(baby_api, others) == around
    gone = await baby_api.client.post(f"{API}/trash/{item_id}/restore", headers=_headers(personal))
    assert gone.status_code == 404, gone.text


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_restored_or_live_entries_keep_their_history(baby_api):
    family_id, record_id, _, personal, item_id, others = await _kept(baby_api)
    restored = await baby_api.client.post(f"{API}/trash/{item_id}/restore", headers=_headers(personal))
    assert restored.status_code == 200, restored.text
    back = await _labor(baby_api, record_id)
    assert back["record"][2] is None and back["revisions"] and back["link"] is not None

    # A stale kept item for a live entry, a family Journal entry, and her live original: their items go, history stays.
    mine = others[0]
    family_record = uuid4()
    async with baby_api.sessions() as db:
        family = (await _access(db, family_id)).target
        row = BabyRecord(id=family_record, app_user_id="owner", space_id=family_id, generation=1, kind="journal",
                         title="", body="", occurred_at=NOW, data={}, deleted_at=NOW, creation_hash="purge-family")
        await touch(row, family)
        await db.flush()
        await append_labor_revision(
            db, record_id=family_record, app_user_id="owner", actor_user_id="owner", space_id=family_id,
            generation=1, lifecycle_id=uuid4(), revision=1, operation_id="purge-family", snapshot={"shared": True},
            audience="parents")
        for space_id, target in ((personal, record_id), (personal, mine), (family_id, family_record)):
            db.add(BabyTrash(id=uuid4(), space_id=space_id, generation=1, deleted_by="owner", kind="entry",
                             record_id=target, attachment_ids=[], snapshot={"kind": "journal", "title": "Stale"},
                             deleted_at=NOW, purge_after=NOW + timedelta(days=trash.TRASH_DAYS)))
        await db.commit()
    before = [await _labor(baby_api, value) for value in (record_id, mine, family_record, others[1])]
    assert await _expire(baby_api) == 3
    after = [await _labor(baby_api, value) for value in (record_id, mine, family_record, others[1])]
    assert [{**state, "kept": 0} for state in before] == after


async def _restore_in(db, item_id, personal):
    access = await access_for(db, "owner", client="3", space_id=personal, generation=1, write=True)
    return await trash.restore(item_id, None, db, 1, access)


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_a_restore_holding_the_item_wins_over_expiry(baby_api):
    _, record_id, _, personal, item_id, _ = await _kept(baby_api)
    deleted = await _labor(baby_api, record_id)
    async with baby_api.sessions() as holder:
        await holder.scalar(select(BabyTrash).where(BabyTrash.id == item_id).with_for_update())
        assert await asyncio.wait_for(_expire(baby_api), timeout=5) == 0
        await _restore_in(holder, item_id, personal)
    back = await _labor(baby_api, record_id)
    assert back["record"][2] is None and back["kept"] == 0
    assert (back["revisions"], back["link"], back["receipts"]) == (
        deleted["revisions"], deleted["link"], deleted["receipts"])


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_expiry_holding_the_item_wins_over_a_restore(baby_api, monkeypatch):
    family_id, record_id, patch, personal, item_id, _ = await _kept(baby_api)
    deleted = await _labor(baby_api, record_id)
    purged, go = asyncio.Event(), asyncio.Event()
    original = trash.purge_record_labor_state

    async def paused(db, *, record_id):
        await original(db, record_id=record_id)
        purged.set()
        await go.wait()

    monkeypatch.setattr(trash, "purge_record_labor_state", paused)
    async with asyncio.timeout(10), asyncio.TaskGroup() as tasks:
        expiry = tasks.create_task(_expire(baby_api))
        ready = tasks.create_task(purged.wait())
        try:
            await asyncio.wait((expiry, ready), return_when=asyncio.FIRST_COMPLETED)
            assert not expiry.done(), "Expiry finished without pausing at the purge"
            restore = tasks.create_task(baby_api.client.post(
                f"{API}/trash/{item_id}/restore", headers=_headers(personal)))
            await asyncio.sleep(0.3)
            assert not restore.done()
        finally:
            go.set()
        assert await expiry == 1
        assert (await restore).status_code == 404
    await _assert_purged(baby_api, family_id, record_id, patch, deleted)


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_a_failed_purge_rolls_back_with_the_item(baby_api, monkeypatch):
    family_id, record_id, patch, personal, item_id, _ = await _kept(baby_api)
    deleted = await _labor(baby_api, record_id)

    async def broken(db, *, record_id):
        await db.execute(text("SELECT 1"))
        raise RuntimeError("synthetic purge failure")

    with monkeypatch.context() as patched:
        patched.setattr(trash, "purge_record_labor_state", broken)
        with pytest.raises(RuntimeError):
            await _expire(baby_api)
        with pytest.raises(RuntimeError):
            await baby_api.client.delete(f"{API}/trash/{item_id}", headers=_headers(personal))
    assert await _labor(baby_api, record_id) == deleted
    assert await _expire(baby_api) == 1
    await _assert_purged(baby_api, family_id, record_id, patch, deleted)


@pytest.mark.parametrize("baby_api", [73], indirect=True)
@pytest.mark.asyncio
async def test_before_074_expiry_and_delete_now_work_as_before(baby_api):
    await _family(baby_api)
    personal = await _personal(baby_api)
    ids = [uuid4(), uuid4()]
    async with baby_api.sessions() as db:
        assert not await db.scalar(text("SELECT to_regclass('public.baby_labor_revisions') IS NOT NULL"))
        target = (await access_for(db, "owner", client="3", space_id=personal, write=True)).target
        for value in ids:
            row = BabyRecord(id=value, app_user_id="owner", space_id=personal, generation=1, kind="journal",
                             title="Check", body="", occurred_at=NOW, data={"birth_step": "check", "check": {}},
                             creation_hash=f"purge-legacy-{value}")
            await touch(row, target)
        await db.commit()
    for value in ids:
        deleted = await baby_api.client.delete(f"{API}/records/{value}", params={"revision": 1}, headers=_headers(personal))
        assert deleted.status_code == 204, deleted.text
    items = (await baby_api.client.get(f"{API}/trash", headers=_headers(personal))).json()["items"]
    assert len(items) == 2
    erased = await baby_api.client.delete(f"{API}/trash/{items[0]['id']}", headers=_headers(personal))
    assert erased.status_code == 204, erased.text
    assert await _expire(baby_api) == 1
    async with baby_api.sessions() as db:
        rows = list(await db.scalars(select(BabyRecord).where(BabyRecord.id.in_(ids))))
        assert len(rows) == 2 and all(row.deleted_at is not None for row in rows)
        assert not await db.scalar(select(func.count()).select_from(BabyTrash))


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.parametrize("held", [BabyRecord, BabyLaborAssociation])
@pytest.mark.asyncio
async def test_expiry_defers_busy_record_or_child_link(baby_api, held):
    family_id, record_id, patch, _, item_id, _ = await _kept(baby_api)
    deleted = await _labor(baby_api, record_id)
    async with baby_api.sessions() as holder:
        # File recovery holds the original before fetching its entry. Child deletion can
        # hold the association before updating records. Neither should wait on the sweep.
        assert await holder.get(held, record_id, with_for_update=True) is not None
        assert await asyncio.wait_for(_expire(baby_api), timeout=5) == 0
        assert await holder.get(BabyTrash, item_id, with_for_update={"nowait": True}) is not None
        await holder.rollback()
    assert await _labor(baby_api, record_id) == deleted
    assert await _expire(baby_api) == 1
    await _assert_purged(baby_api, family_id, record_id, patch, deleted)

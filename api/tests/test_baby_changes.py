"""R1 snapshots, cursors, commit order, worker writes and access fences."""
import asyncio
import importlib
import json
from contextlib import contextmanager
from types import SimpleNamespace
from uuid import uuid4

import pytest
from sqlalchemy import event, text

from app.domains.baby import changes as changes_module
from app.domains.baby.access import access_for, touch
from app.domains.baby.models import BabyRecord, BabySpaceMember
from app.domains.baby.runtime import BabyWorker
from tests import test_baby_family_records as records
from tests import test_baby_integration as shared
from tests import test_baby_moves as moves

baby_api, enabled, pytestmark = moves.baby_api, moves.enabled, moves.pytestmark


async def fetch(api, cursors=None, versions=None, *, actor="owner", limit=100):
    params = {"cursor": json.dumps(cursors or {}), "access_version": json.dumps(versions or {}), "limit": limit}
    result = await api.client.get("/api/v1/baby/changes", headers={"X-Baby-Client": "3", "X-Test-Owner": actor}, params=params)
    assert result.status_code == 200, result.text
    return result.json()


def items(page):
    return [item for space in page["spaces"] for item in space["items"]]


async def test_equal_timestamps_page_by_sequence_and_soft_delete(baby_api, enabled, monkeypatch):
    instant = shared.datetime(2026, 11, 5, tzinfo=shared.UTC)
    monkeypatch.setattr("app.domains.baby.router.now", lambda: instant)
    ids = []
    for _ in range(6):
        body = shared.payload()
        result = await baby_api.client.post("/api/v1/baby/records", headers=records.headers(enabled, generation=1), json=body)
        assert result.status_code == 200
        ids.append(body["id"])
    cursor, seen = {}, []
    for _ in range(4):
        page = await fetch(baby_api, cursor, limit=2)
        seen.extend(items(page))
        cursor = page["cursor"]
        if not page["has_more"]:
            break
    assert {item["id"] for item in seen} == set(ids) and len(seen) == 6
    assert len({item["updated_at"] for item in seen}) == 1
    assert [item["seq"] for item in seen] == sorted({item["seq"] for item in seen})
    assert (await baby_api.client.delete(f"/api/v1/baby/records/{ids[0]}?revision=1", headers=records.headers(enabled, generation=1))).status_code == 204
    removed = items(await fetch(baby_api, cursor))
    assert len(removed) == 1 and removed[0]["id"] == ids[0] and removed[0]["removed"] is True
    assert "body" not in removed[0] and "title" not in removed[0]


async def test_delayed_commit_cannot_be_skipped(baby_api, enabled):
    identifier = uuid4()
    async with baby_api.sessions() as db:
        access = await access_for(db, "owner", client="3", space_id=enabled, write=True)
        row = BabyRecord(id=identifier, app_user_id="owner", space_id=enabled, generation=1,
            kind="journal", title="Delayed", body="", data={}, occurred_at=shared.datetime.now(shared.UTC), creation_hash="x")
        await touch(row, access.target)
        pending = asyncio.create_task(fetch(baby_api))
        try:
            await asyncio.sleep(0.05)
            assert not pending.done()
            await db.commit()
            page = await asyncio.wait_for(pending, 5)
            assert str(identifier) in {item["id"] for item in items(page)}
            assert not items(await fetch(baby_api, page["cursor"]))
        finally:
            if not pending.done():
                pending.cancel()
                await asyncio.gather(pending, return_exceptions=True)


async def test_worker_updates_advance_the_cursor(baby_api, enabled):
    result = await baby_api.client.post("/api/v1/baby/imports", headers=records.headers(enabled, generation=1),
        json={"id": str(uuid4()), "text": "Synthetic original"})
    assert result.status_code == 200
    before = await fetch(baby_api)
    async def processor(*args, **kwargs):
        return {"title": "Organized", "data": {"status": "ready"}, "status": "ready"}
    assert await BabyWorker(baby_api.sessions, processor=processor).tick()
    delta = items(await fetch(baby_api, before["cursor"]))
    assert {item["id"] for item in delta} == {result.json()["id"], result.json()["record_id"]}
    assert next(item for item in delta if item["entity"] == "import")["status"] == "ready"
    assert next(item for item in delta if item["entity"] == "record")["title"] == "Organized"


async def test_move_has_old_space_tombstone_and_new_space_snapshot(baby_api, enabled):
    body = shared.payload("source")
    assert (await baby_api.client.post("/api/v1/baby/records", headers=records.headers(enabled, generation=1), json=body)).status_code == 200
    before = await fetch(baby_api)
    family = await moves.family_for(baby_api, enabled)
    after = await fetch(baby_api, before["cursor"])
    personal = next(space for space in after["spaces"] if space["id"] == str(enabled))
    shared_page = next(space for space in after["spaces"] if space["id"] == str(family))
    assert any(item["id"] == body["id"] and item.get("removed") for item in personal["items"])
    assert any(item["id"] == body["id"] and item.get("space_id") == str(family) for item in shared_page["items"])


async def test_access_change_between_pages_resets_and_removal_purges(baby_api, enabled):
    family = await moves.family_for(baby_api, enabled)
    async with baby_api.sessions() as db:
        db.add(BabySpaceMember(space_id=family, app_user_id="other", role="parent"))
        await db.commit()
    hidden = shared.payload("source", body="Hidden source words")
    for body in (hidden, shared.payload("diaper", data={"type": "wet"})):
        assert (await baby_api.client.post("/api/v1/baby/records", headers=records.headers(family, generation=1), json=body)).status_code == 200
    first = await fetch(baby_api, actor="other", limit=1)
    versions = {space["id"]: space["access_version"] for space in first["spaces"]}
    async with baby_api.sessions() as db:
        link = await db.get(BabySpaceMember, (family, "other"))
        link.role, link.access_version = "caregiver", 2
        await db.commit()
    second = await fetch(baby_api, first["cursor"], versions, actor="other", limit=1)
    assert next(space for space in second["spaces"] if space["id"] == str(family))["reset"] is True
    fresh = await fetch(baby_api, actor="other")
    assert hidden["id"] not in {item["id"] for item in items(fresh)}
    assert any(item.get("kind") == "diaper" for item in items(fresh))
    async with baby_api.sessions() as db:
        (await db.get(BabySpaceMember, (family, "other"))).status = "removed"
        await db.commit()
    removed = await fetch(baby_api, fresh["cursor"], actor="other")
    assert str(family) in removed["removed_space_ids"]
    assert not any(space["id"] == str(family) for space in removed["spaces"])


@pytest.mark.parametrize("cursor", ['[]', '{"invalid":1}', json.dumps({str(uuid4()): -1}), json.dumps({str(uuid4()): True})])
async def test_invalid_cursors_are_bounded(baby_api, enabled, cursor):
    result = await baby_api.client.get("/api/v1/baby/changes", headers={"X-Baby-Client": "3"}, params={"cursor": cursor})
    assert result.status_code == 422


async def test_changes_returns_404_with_flag_off(baby_api):
    baby_api.settings.baby_family_enabled = False
    assert (await baby_api.client.get("/api/v1/baby/changes", headers={"X-Baby-Client": "3"})).status_code == 404


async def test_hidden_upload_becomes_visible_after_reference(baby_api, enabled, monkeypatch, tmp_path):
    from io import BytesIO
    from types import SimpleNamespace

    from PIL import Image

    from app.domains.baby import storage

    monkeypatch.setattr(storage, "get_settings", lambda: SimpleNamespace(environment="test", baby_local_storage_dir=str(tmp_path)))
    family = await moves.family_for(baby_api, enabled)
    async with baby_api.sessions() as db:
        db.add(BabySpaceMember(space_id=family, app_user_id="other", role="parent"))
        await db.commit()
    image = BytesIO()
    Image.new("RGB", (16, 16), "white").save(image, "PNG")
    identifier = str(uuid4())
    h = records.headers(family, generation=1)
    result = await baby_api.client.post("/api/v1/baby/attachments", headers={**h, "Idempotency-Key": identifier},
        files={"file": ("test.png", image.getvalue(), "image/png")})
    assert result.status_code == 200, result.text
    first = await fetch(baby_api, actor="other")
    assert identifier not in {item["id"] for item in items(first)}
    result = await baby_api.client.post("/api/v1/baby/records", headers=h,
        json=shared.payload("source", data={"attachment_ids": [identifier]}))
    assert result.status_code == 200, result.text
    delta = items(await fetch(baby_api, first["cursor"], actor="other"))
    assert identifier in {item["id"] for item in delta if item["entity"] == "attachment"}


async def test_changes_releases_transaction_before_returning(baby_api, enabled):
    from app.domains.baby.changes import changes

    async with baby_api.sessions() as db:
        access = await access_for(db, "owner", client="3", write=True, bootstrap=True)
        result = await changes(db, access, cursor="{}", access_version="{}", limit=100)
        assert result["spaces"]
        assert not db.in_transaction()


@pytest.mark.parametrize("client", [None, "2"])
async def test_changes_requires_client_three(baby_api, enabled, client):
    headers = {"X-Baby-Client": client} if client else {}
    result = await baby_api.client.get("/api/v1/baby/changes", headers=headers)
    assert result.status_code == 403, result.text


async def test_poll_account_lock_allows_recipes_foreign_key_insert(baby_api, enabled):
    from app.models.recipe import Recipe

    async with baby_api.sessions() as db:
        await access_for(db, "owner", client="3", write=True, bootstrap=True, poll=True)
        async with baby_api.sessions() as other:
            other.add(Recipe(user_id="owner", source_url="manual://poll-lock-test", source_type="manual", extracted={"title": "Synthetic"}))
            await asyncio.wait_for(other.flush(), timeout=1)


# An idle poll reads access (up to 11 statements, with its locks) and membership
# keys (1), and nothing per space. The per-space path adds 9 for each space:
# 30 with two spaces.
IDLE_STATEMENTS = 12


@contextmanager
def counted(api):
    count = [0]

    def tick(*args, **kwargs):
        count[0] += 1

    event.listen(api.engine.sync_engine, "before_cursor_execute", tick)
    try:
        yield count
    finally:
        event.remove(api.engine.sync_engine, "before_cursor_execute", tick)


async def raw(api, cursors, versions, actor):
    params = {"cursor": json.dumps(cursors), "access_version": json.dumps(versions), "limit": 100}
    result = await api.client.get("/api/v1/baby/changes", headers={"X-Baby-Client": "3", "X-Test-Owner": actor}, params=params)
    assert result.status_code == 200, result.text
    return result.text


async def fast_and_slow(api, monkeypatch, cursors, versions=None, *, actor="owner"):
    """The same poll answered by the current code, then by the per-space path alone."""
    real, taken = changes_module.idle, []
    with monkeypatch.context() as patch:
        patch.setattr(changes_module, "idle", lambda *args: taken.append(real(*args)) or taken[-1])
        with counted(api) as fast_count:
            fast = await raw(api, cursors, versions or {}, actor)
    with monkeypatch.context() as patch:
        patch.setattr(changes_module, "idle", lambda *args: False)
        with counted(api) as slow_count:
            slow = await raw(api, cursors, versions or {}, actor)
    assert fast == slow  # byte for byte, key order included
    return json.loads(fast), taken[0], fast_count[0], slow_count[0]


def frontier(page):
    return page["cursor"], {space["id"]: space["access_version"] for space in page["spaces"]}


async def at_frontier(api, actor="owner"):
    page = await fetch(api, actor=actor)
    while page["has_more"]:
        page = await fetch(api, page["cursor"], actor=actor)
    return frontier(page)


async def test_idle_poll_skips_per_space_queries_with_the_same_answer(baby_api, enabled, monkeypatch):
    family = await moves.family_for(baby_api, enabled)
    for space in (enabled, family):
        result = await baby_api.client.post("/api/v1/baby/records", headers=records.headers(space, generation=1), json=shared.payload())
        assert result.status_code == 200, result.text
    cursors, versions = await at_frontier(baby_api)
    for sent in (versions, {}, {str(family): versions[str(family)]}):
        page, idle, fast, slow = await fast_and_slow(baby_api, monkeypatch, cursors, sent)
        assert idle is True
        assert fast <= IDLE_STATEMENTS < slow
        assert {space["id"] for space in page["spaces"]} == {str(enabled), str(family)}
        assert not items(page) and not page["has_more"] and page["removed_space_ids"] == []
        assert page["cursor"] == cursors


async def test_idle_poll_keeps_the_membership_key(baby_api, enabled, monkeypatch):
    family = await moves.family_for(baby_api, enabled)
    async with baby_api.sessions() as db:
        db.add(BabySpaceMember(space_id=family, app_user_id="other", role="parent"))
        await db.commit()
    cursors, versions = await at_frontier(baby_api, "other")
    page, idle, fast, _ = await fast_and_slow(baby_api, monkeypatch, cursors, versions, actor="other")
    assert idle is True and fast <= IDLE_STATEMENTS
    assert next(space for space in page["spaces"] if space["id"] == str(family))["membership_key"]


async def test_idle_caregiver_poll_with_viewer_revisions_matches(baby_api, enabled, monkeypatch, tmp_path):
    from io import BytesIO

    from PIL import Image

    from app.domains.baby import storage

    async with baby_api.sessions() as db:
        for ddl in importlib.import_module("migrations.077_add_baby_viewer_revisions").DDL:
            await db.execute(text(ddl))
        await db.commit()
    baby_api.settings.baby_viewer_revision_epoch = 1
    monkeypatch.setattr("app.domains.baby.viewer_revisions.get_settings", lambda: baby_api.settings)
    monkeypatch.setattr(storage, "get_settings", lambda: SimpleNamespace(environment="test", baby_local_storage_dir=str(tmp_path)))
    family = await moves.family_for(baby_api, enabled)
    async with baby_api.sessions() as db:
        db.add(BabySpaceMember(space_id=family, app_user_id="other", role="caregiver"))
        await db.commit()
    h = records.headers(family, generation=1)
    diaper = shared.payload("diaper", data={"type": "wet"})
    assert (await baby_api.client.post("/api/v1/baby/records", headers=h, json=diaper)).status_code == 200
    cursors, versions = await at_frontier(baby_api, "other")
    # A parent's unreferenced photo moves the space past rows this caregiver can't see.
    image = BytesIO()
    Image.new("RGB", (16, 16), "white").save(image, "PNG")
    identifier = str(uuid4())
    result = await baby_api.client.post("/api/v1/baby/attachments", headers={**h, "Idempotency-Key": identifier},
        files={"file": ("test.png", image.getvalue(), "image/png")})
    assert result.status_code == 200, result.text
    behind, idle, *_ = await fast_and_slow(baby_api, monkeypatch, cursors, versions, actor="other")
    assert idle is False and not items(behind)
    assert behind["cursor"][str(family)] > cursors[str(family)]
    page, idle, fast, slow = await fast_and_slow(baby_api, monkeypatch, behind["cursor"], versions, actor="other")
    assert idle is True and fast <= IDLE_STATEMENTS < slow
    caregiver = next(space for space in page["spaces"] if space["id"] == str(family))
    assert "membership_key" not in caregiver and caregiver["reset"] is False


async def test_access_version_change_takes_the_reset_path(baby_api, enabled, monkeypatch):
    family = await moves.family_for(baby_api, enabled)
    async with baby_api.sessions() as db:
        db.add(BabySpaceMember(space_id=family, app_user_id="other", role="parent"))
        await db.commit()
    cursors, versions = await at_frontier(baby_api, "other")
    async with baby_api.sessions() as db:
        link = await db.get(BabySpaceMember, (family, "other"))
        link.role, link.access_version = "caregiver", link.access_version + 1
        await db.commit()
    page, idle, *_ = await fast_and_slow(baby_api, monkeypatch, cursors, versions, actor="other")
    assert idle is False
    assert next(space for space in page["spaces"] if space["id"] == str(family))["reset"] is True
    fresh, versions = await at_frontier(baby_api, "other")
    page, idle, fast, _ = await fast_and_slow(baby_api, monkeypatch, fresh, versions, actor="other")
    assert idle is True and fast <= IDLE_STATEMENTS


async def test_removed_space_takes_the_full_path(baby_api, enabled, monkeypatch):
    family = await moves.family_for(baby_api, enabled)
    async with baby_api.sessions() as db:
        db.add(BabySpaceMember(space_id=family, app_user_id="other", role="parent"))
        await db.commit()
    cursors, versions = await at_frontier(baby_api, "other")
    async with baby_api.sessions() as db:
        (await db.get(BabySpaceMember, (family, "other"))).status = "removed"
        await db.commit()
    page, idle, *_ = await fast_and_slow(baby_api, monkeypatch, cursors, versions, actor="other")
    assert idle is False and page["removed_space_ids"] == [str(family)]
    del cursors[str(family)]
    page, idle, *_ = await fast_and_slow(baby_api, monkeypatch, cursors, versions, actor="other")
    assert idle is True and page["removed_space_ids"] == []


def grant(seq, version=1):
    return SimpleNamespace(id=uuid4(), access_version=version, space=SimpleNamespace(change_seq=seq))


@pytest.mark.parametrize(("seq", "cursor", "version", "expected"), [
    (0, None, None, True),    # a space with no changes needs no cursor
    (5, None, None, False),   # a missing cursor starts from 0
    (5, 5, None, True),
    (5, 5, 1, True),
    (5, 5, 2, False),         # access changed: reset
    (5, 4, 1, False),         # behind
    (5, 6, 1, False),         # ahead of the frontier: reset
])
def test_idle_conditions(seq, cursor, version, expected):
    space = grant(seq)
    cursors = {} if cursor is None else {space.id: cursor}
    versions = {} if version is None else {space.id: version}
    assert changes_module.idle(SimpleNamespace(spaces=[space]), cursors, versions) is expected


def test_unreadable_cursor_key_is_not_idle():
    space = grant(3)
    access = SimpleNamespace(spaces=[space])
    assert changes_module.idle(access, {space.id: 3}, {}) is True
    assert changes_module.idle(access, {space.id: 3, uuid4(): 3}, {}) is False

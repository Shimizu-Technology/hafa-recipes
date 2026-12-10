"""#1050 review: album thumbnails keep each photo's own access, its media lock and its cleanup."""
import asyncio
import logging
import threading
from io import BytesIO
from uuid import uuid4

import pytest
from PIL import Image
from sqlalchemy import delete

from app.domains.baby import attachments, storage
from app.domains.baby.models import BabyAttachment, BabySpaceMember
from app.media_lifecycle import acquire_recipe_media_lock
from tests import test_baby_family_recheck as recheck

baby_api = recheck.baby_api
shared_privacy_api = recheck.shared_privacy_api
privacy_api = recheck.privacy_api
fam = recheck.fam
pytestmark = recheck.pytestmark
API = recheck.API


@pytest.fixture(autouse=True)
def local_files(monkeypatch, tmp_path):
    monkeypatch.setattr(storage, "local_root", lambda: tmp_path)
    return tmp_path


async def photo(fam, space=None, actor="owner"):
    """A real photo, large enough that its small picture is smaller."""
    payload = BytesIO()
    Image.new("RGB", (1200, 900), "teal").save(payload, "JPEG")
    space = space or fam.family
    identifier = str(uuid4())
    result = await fam.c.post(API + "/attachments", files={"file": ("p.jpg", payload.getvalue(), "image/jpeg")},
        headers={**recheck.records.headers(space, actor, 1), "Idempotency-Key": identifier})
    assert result.status_code == 200, result.text
    return identifier


async def entry(fam, kind, asset, space=None, **data):
    body = recheck.shared.payload(kind, data={**({"type": "wet"} if kind == "diaper" else {}), **data, "attachment_ids": [asset]})
    headers = recheck.records.headers(space, "owner", 1) if space else fam.h
    result = await fam.c.post(API + "/records", headers=headers, json=body)
    assert result.status_code == 200, result.text


def thumb(fam, asset, headers):
    return fam.c.get(f"{API}/attachments/{asset}?size=thumb", headers=headers)


async def test_small_pictures_follow_each_photos_own_access(fam):
    """A caregiver never gets a diaper's or an unshown milestone's photo small either, nobody gets Just me, and a family
    left is a family closed."""
    diaper, unshown, shown, mine = await photo(fam), await photo(fam), await photo(fam), await photo(fam, fam.personal)
    await entry(fam, "diaper", diaper)
    await entry(fam, "milestone", unshown)
    await entry(fam, "milestone", shown, caregivers=True)
    await entry(fam, "journal", mine, fam.personal)
    for asset in (diaper, unshown, mine):
        assert (await thumb(fam, asset, fam.hc)).status_code == 404
    assert (await thumb(fam, mine, fam.ho)).status_code == 404
    assert (await thumb(fam, shown, fam.hc)).status_code == 200
    assert (await thumb(fam, diaper, fam.ho)).status_code == 200
    left = await fam.c.delete(f"{API}/family/{fam.family}/members/other", headers=fam.h)
    assert left.status_code == 200, left.text
    assert (await thumb(fam, diaper, fam.ho)).status_code in {403, 404}


@pytest.mark.parametrize("change", ["left the family", "now a caregiver"])
async def test_access_is_checked_again_once_the_lock_is_held(fam, monkeypatch, change):
    """Her access moves while the request waits on the photo's lock: it's refused, and nothing is made for it."""
    asset = await photo(fam)
    await entry(fam, "journal", asset)
    real = attachments.acquire_recipe_media_lock

    async def meanwhile(db, identifier):
        async with fam.api.sessions() as other:
            if change == "left the family":
                await other.execute(delete(BabySpaceMember).where(BabySpaceMember.space_id == fam.family,
                                                                  BabySpaceMember.app_user_id == "other"))
            else:
                (await other.get(BabySpaceMember, (fam.family, "other"))).role = "caregiver"
            await other.commit()
        await real(db, identifier)

    monkeypatch.setattr(attachments, "acquire_recipe_media_lock", meanwhile)
    made = []
    monkeypatch.setattr(attachments, "_shrink", lambda *args: made.append(args) or b"small")
    assert (await thumb(fam, asset, fam.ho)).status_code in {403, 404}
    assert made == []


async def test_a_cancelled_request_keeps_the_lock_until_its_write_has_finished(fam, monkeypatch):
    """A client gone mid-write: the request waits for the write before its lock goes, so a cleanup can't run between."""
    asset = await photo(fam)
    started, release, finished = threading.Event(), threading.Event(), []
    put = storage.put

    def slow(key, payload, mime, *, service=None):
        if key.endswith(f"thumb-{attachments.THUMB_SIDE}"):
            started.set()
            release.wait(10)
            finished.append(key)
        return put(key, payload, mime, service=service)

    monkeypatch.setattr(storage, "put", slow)
    async with fam.api.sessions() as db:
        await acquire_recipe_media_lock(db, asset)
        row = await db.get(BabyAttachment, asset)
        making = asyncio.create_task(attachments.thumbnail_bytes(row))
        assert await asyncio.to_thread(started.wait, 10)
        making.cancel()
        await asyncio.sleep(0.1)
        # Still in the request, so its transaction and lock are still held.
        assert not making.done()
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await making
        assert finished


async def test_two_asks_at_once_make_it_once(fam, monkeypatch):
    asset = await photo(fam)
    await entry(fam, "journal", asset)
    shrink, made = attachments._shrink, []

    def counted(*args):
        made.append(1)
        return shrink(*args)

    monkeypatch.setattr(attachments, "_shrink", counted)
    first, second = await asyncio.gather(thumb(fam, asset, fam.h), thumb(fam, asset, fam.ho))
    assert first.status_code == second.status_code == 200 and first.content == second.content
    assert len(made) == 1


async def test_any_failure_to_shrink_falls_back_to_the_photo_read_once(fam, monkeypatch, caplog):
    asset = await photo(fam)
    full = await fam.c.get(f"{API}/attachments/{asset}", headers=fam.h)
    read, reads = attachments.read_bytes, []

    async def counted(row):
        reads.append(row.id)
        return await read(row)

    def broken(*args):
        raise OSError("decoder blew up on /private/secret-name.jpg")

    monkeypatch.setattr(attachments, "read_bytes", counted)
    monkeypatch.setattr(attachments, "_shrink", broken)
    with caplog.at_level(logging.WARNING, logger=attachments.__name__):
        answer = await thumb(fam, asset, fam.h)
    assert answer.status_code == 200 and answer.content == full.content
    assert answer.headers["content-type"] == full.headers["content-type"]
    assert len(reads) == 1
    assert "baby_thumbnail_fallback error=OSError" in caplog.text and "secret-name" not in caplog.text


async def test_only_a_few_are_made_at_once(fam, monkeypatch):
    """An album's first open asks for a screenful: no more than THUMB_MAKERS whole photos are decoded at a time."""
    assets = [await photo(fam) for _ in range(5)]
    for asset in assets:
        await entry(fam, "journal", asset)
    shrink, running, most = attachments._shrink, [0], [0]
    lock = threading.Lock()

    def counted(*args):
        with lock:
            running[0] += 1
            most[0] = max(most[0], running[0])
        try:
            threading.Event().wait(0.2)
            return shrink(*args)
        finally:
            with lock:
                running[0] -= 1

    monkeypatch.setattr(attachments, "_shrink", counted)
    answers = await asyncio.gather(*(thumb(fam, asset, fam.h) for asset in assets))
    assert all(answer.status_code == 200 for answer in answers)
    assert most[0] == attachments.THUMB_MAKERS

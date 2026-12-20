"""Regressions from the security review of video uploads (#1311): who can touch an unfinished one, the allowance on every
way into a space, what passes for a video, and cleanups that fail."""
import importlib
from datetime import timedelta
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select, text

from app import baby_video_cleanup, deletion_cleanup
from app.domains.baby import media, security, storage, videos
from app.domains.baby.lifecycle import now
from app.domains.baby.models import BabyAttachment, BabyMembership, BabyRecord, BabySpaceMember
from app.models.deletion import DeletionCleanupJob
from app.models.identity import AppUser
from tests import test_baby_family_records as records
from tests import test_baby_integration as shared
from tests import test_baby_video_uploads as uploads

baby_api, family, videos_on, needs_database = uploads.baby_api, uploads.family, uploads.videos_on, uploads.needs_database
start, send, finish, stored, run_cleanups = uploads.start, uploads.send, uploads.finish, uploads.stored, uploads.run_cleanups
API, VIDEOS, CLIP = uploads.API, uploads.VIDEOS, uploads.CLIP


async def clip(c, headers, size):
    payload = CLIP.ljust(size, b"\0")
    video = await start(c, headers, size=size)
    await send(c, headers, video, payload=payload)
    done = await finish(c, headers, video)
    assert done.status_code == 200, done.text
    return done.json()


async def save(c, headers, *files, kind="milestone", **changes):
    saved = await c.post(API + "/records", headers=headers,
                         json=shared.payload(kind, data={"attachment_ids": [file["id"] for file in files]}, **changes))
    assert saved.status_code == 200, saved.text
    return saved.json()


async def personal_of(api, person="owner"):
    async with api.sessions() as db:
        return (await db.get(BabyMembership, person)).personal_space_id


async def jobs_for(api, video):
    async with api.sessions() as db:
        return [job for job in await db.scalars(select(DeletionCleanupJob))
                if any(video["id"] in prefix for prefix in job.storage_prefixes)]


@needs_database
@pytest.mark.parametrize("person", ["other", "caregiver"])
async def test_another_persons_unfinished_video_is_absent_from_every_route(baby_api, family, videos_on, person):
    c, mine, theirs = baby_api.client, records.headers(family), records.headers(family, person)
    if person == "caregiver":
        async with baby_api.sessions() as db:
            db.add(AppUser(id="caregiver"))
            await db.commit()
        assert (await c.post(API + "/bootstrap", headers={"X-Test-Owner": "caregiver"})).status_code == 200
        async with baby_api.sessions() as db:
            db.add(BabySpaceMember(space_id=family, app_user_id="caregiver", role="caregiver"))
            await db.commit()
    video = await start(c, mine)
    await send(c, mine, video)
    # The answer is the one for a file that never was, word for word, so none says it exists.
    for method, path in (("DELETE", ""), ("POST", "/release"), ("GET", "/metadata"), ("GET", ""), ("GET", "?size=thumb")):
        real, never = [await c.request(method, f"{API}/attachments/{identifier}{path}", headers=theirs)
                       for identifier in (video["id"], uuid4())]
        assert (real.status_code, real.text) == (404, never.text), (method, path, real.status_code, real.text)
    for method, path, body in (("GET", "", None), ("POST", "/parts", {"numbers": [1]}), ("POST", "/complete", None),
                               ("DELETE", "", None)):
        real, never = [await c.request(method, f"{VIDEOS}/{identifier}{path}", headers=theirs, json=body)
                       for identifier in (video["id"], uuid4())]
        assert (real.status_code, real.text) == (404, never.text), (method, path, real.status_code, real.text)
    # Nor does saving an entry or an import with it, the feed of changes, an export or Recently Deleted.
    for path, body in (("/records", lambda file: shared.payload("milestone", data={"attachment_ids": [file]})),
                       ("/imports", lambda file: {"id": str(uuid4()), "text": "Juniper", "attachment_ids": [file]})):
        real, never = [await c.post(API + path, headers=theirs, json=body(str(identifier)))
                       for identifier in (video["id"], uuid4())]
        # A caregiver is refused these whatever the file is, so it's the two answers matching that counts.
        assert (real.status_code, real.text) == (never.status_code, never.text), (path, real.text)
        assert real.status_code == 404 if person == "other" else real.status_code in (403, 404)
    for path in ("/changes", "/export"):
        listed = await c.get(API + path, headers=theirs)
        assert listed.status_code == 200 and video["id"] not in listed.text
    # None of it touched the upload.
    row, job = await stored(baby_api, video)
    assert row.state == "pending" and job.status == "queued" and job.next_attempt_at > now() + timedelta(days=6)
    assert (await finish(c, mine, video)).status_code == 200


@needs_database
async def test_moving_videos_into_the_family_cannot_pass_its_allowance(baby_api, family, videos_on):
    c, personal = baby_api.client, await personal_of(baby_api)
    mine, ours = records.headers(personal, generation=1), records.headers(family)
    async with baby_api.engine.begin() as db:
        await db.execute(text("INSERT INTO schema_migrations VALUES (58,'test') ON CONFLICT DO NOTHING"))

    async def moved(entry, headers, space):
        return await c.post(f"{API}/records/{entry['id']}/move", headers=headers,
                            json={"space_id": str(space), "revision": entry["revision"]})

    first = await save(c, mine, await clip(c, mine, 600), kind="journal")
    result = await moved(first, mine, family)
    assert result.status_code == 200, result.text
    # Her own space is empty again, so she can fill it again, but the family has no room for that.
    video = await clip(c, mine, 600)
    second = await save(c, mine, video, kind="journal")
    full = await moved(second, mine, family)
    assert full.status_code == 429 and full.json()["detail"] == {"code": "baby_video_storage_full"}
    async with baby_api.sessions() as db:
        kept, file = await db.get(BabyRecord, UUID(second["id"])), await db.get(BabyAttachment, UUID(video["id"]))
        assert (kept.space_id, kept.revision, file.space_id) == (personal, 1, personal)
    # The same the other way, into her own full space. An entry with no video still moves, and so does one that fits.
    full = await moved(result.json(), ours, personal)
    assert full.status_code == 429
    assert (await moved(await save(c, mine, kind="journal"), mine, family)).status_code == 200
    assert (await moved(await save(c, mine, await clip(c, mine, 400), kind="journal"), mine, family)).status_code == 200


@needs_database
@pytest.mark.parametrize("removed", ["entry", "file"])
async def test_restoring_a_deleted_video_cannot_pass_the_allowance(baby_api, family, videos_on, removed):
    c, mine = baby_api.client, records.headers(family)
    for ddl in importlib.import_module("migrations.072_add_baby_recently_deleted").DDL:
        async with baby_api.engine.begin() as db:
            await db.execute(text(ddl))
    video = await clip(c, mine, 600)
    entry = await save(c, mine, video)
    path = f"{API}/records/{entry['id']}"
    if removed == "entry":
        assert (await c.delete(path + "?revision=1", headers=mine)).status_code == 204
    else:
        taken = await c.patch(path, headers=mine, json={"revision": 1, "data": {"attachment_ids": []}})
        assert taken.status_code == 200, taken.text
    [item] = (await c.get(API + "/trash", headers=mine)).json()["items"]
    assert item["kind"] == removed and [file["id"] for file in item["files"]] == [video["id"]]
    # Deleting freed its room, and another video took it.
    another = await start(c, mine, size=600)
    full = await c.post(f"{API}/trash/{item['id']}/restore", headers=mine)
    assert full.status_code == 429 and full.json()["detail"] == {"code": "no_room"}
    assert (await stored(baby_api, video))[0].state == "deleted"
    assert len((await c.get(API + "/trash", headers=mine)).json()["items"]) == 1
    # With room again, it comes back.
    assert (await c.delete(f"{VIDEOS}/{another['id']}", headers=mine)).status_code == 204
    back = await c.post(f"{API}/trash/{item['id']}/restore", headers=mine)
    assert back.status_code == 200 and back.json()["record"]["data"]["attachment_ids"] == [video["id"]]
    assert (await stored(baby_api, video))[0].state == "ready"


def box(brand, *compatible, size=None):
    body = b"ftyp" + brand + bytes(4) + b"".join(compatible)
    return (len(body) + 4 if size is None else size).to_bytes(4, "big") + body


# The first 32 bytes AVAssetExportSession wrote for a 1080p HEVC export: its MP4, MOV and passthrough 3GP.
APPLE = {
    "mp4": bytes.fromhex("0000001c667479706d7034320000000169736f6d6d7034316d7034320000038e"),
    "mov": bytes.fromhex("0000001466747970717420200000000071742020000004206d6f6f760000006c"),
    "3gp": bytes.fromhex("0000001c66747970336770350000010069736f6d33677035336770340000038e"),
}


@pytest.mark.parametrize(("head", "mime"), [
    (APPLE["mov"], "video/quicktime"), (APPLE["mp4"], "video/mp4"), (APPLE["3gp"], "video/mp4"),
    *((box(brand, b"isom"), "video/mp4") for brand in (b"isom", b"iso2", b"iso6", b"mp41", b"M4V ", b"avc1", b"3gp9", b"3g2a")),
])
def test_what_an_iphone_writes_is_a_video(head, mime):
    assert media.is_video(head, mime, 5000)


@pytest.mark.parametrize(("head", "mime"), [
    (b"<!--ftyp--><script>alert(1)</script>".ljust(64), "video/mp4"),
    (b"<!--ftypqt  --><script>alert(1)</script>".ljust(64), "video/quicktime"),
    *((box(brand), mime) for brand in (b"jp2 ", b"M4P ", b"M4A ", b"heic", b"avif", b"crx ", b"\0\0\0\0")
      for mime in ("video/mp4", "video/quicktime")),
    # Each type has its own brands.
    (APPLE["mp4"], "video/quicktime"), (APPLE["mov"], "video/mp4"), (APPLE["mp4"], "audio/mp4"), (APPLE["mp4"], "text/html"),
    # A box too small to hold a brand, not whole words, absurdly long, or longer than the file.
    *((box(b"mp42", size=size), "video/mp4") for size in (0, 1, 8, 12, 18, 260, 2**32 - 1)),
    (box(b"mp42", size=256), "video/mp4"),
    (b"", "video/mp4"), (APPLE["mp4"][:11], "video/mp4"),
])
def test_what_only_looks_like_a_video_is_refused(head, mime):
    assert not media.is_video(head, mime, 250)


@needs_database
@pytest.mark.parametrize("head", [b"<!--ftyp--><script>alert(1)</script>", box(b"jp2 "), box(b"M4P ")], ids=["html", "jp2", "m4p"])
async def test_something_dressed_as_a_video_never_finishes(baby_api, family, videos_on, head):
    c, mine = baby_api.client, records.headers(family)
    video = await start(c, mine, mime_type="video/mp4")
    await send(c, mine, video, payload=head.ljust(250))
    assert (await finish(c, mine, video)).status_code == 422
    assert (await stored(baby_api, video))[0].state == "deleted"


@needs_database
async def test_a_retried_cleanup_is_due_whatever_the_clock_says(baby_api, family, videos_on, monkeypatch):
    c, mine = baby_api.client, records.headers(family)
    video = await start(c, mine)
    await uploads.expire(baby_api, video, status="failed", attempt_count=20, next_attempt_at=None)
    # The machine running the sweep is an hour ahead of the API.
    monkeypatch.setattr(baby_video_cleanup, "now", lambda: now() + timedelta(hours=1), raising=False)
    assert (await baby_video_cleanup.sweep(apply=True, sessions=baby_api.sessions))["requeued"] == 1
    _, job = await stored(baby_api, video)
    assert (job.status, job.attempt_count, job.next_attempt_at) == ("queued", 0, None)
    for request in (c.get(f"{VIDEOS}/{video['id']}", headers=mine), finish(c, mine, video),
                    c.post(f"{VIDEOS}/{video['id']}/parts", headers=mine, json={"numbers": [1]})):
        assert (await request).status_code == 410


@needs_database
@pytest.mark.parametrize("ending", ["stopped", "refused", "deleted", "released"])
async def test_a_dropped_uploads_one_cleanup_is_found_when_it_fails(baby_api, family, videos_on, monkeypatch, ending):
    c, mine = baby_api.client, records.headers(family)
    video = await start(c, mine)
    await send(c, mine, video, payload=bytes(250))
    ended = await {"stopped": lambda: c.delete(f"{VIDEOS}/{video['id']}", headers=mine),
                   "refused": lambda: finish(c, mine, video),
                   "deleted": lambda: c.delete(f"{API}/attachments/{video['id']}", headers=mine),
                   "released": lambda: c.post(f"{API}/attachments/{video['id']}/release", headers=mine)}[ending]()
    assert ended.status_code == (422 if ending == "refused" else 204), ended.text
    row, linked = await stored(baby_api, video)
    # Its own cleanup, brought forward: not a second one nobody watches, with the first still to come in a week.
    [job] = await jobs_for(baby_api, video)
    assert (row.state, job.id, job.status, job.next_attempt_at) == ("deleted", linked.id, "queued", None)
    folder = (videos_on / row.object_key).parent

    async def down(prefix):
        raise storage.StorageCleanupError("down")

    async with baby_api.sessions() as db:
        (await db.get(DeletionCleanupJob, job.id)).max_attempts = 1
        await db.commit()
    with monkeypatch.context() as broken:
        broken.setattr(storage, "delete_private_prefix", down)
        broken.setattr(deletion_cleanup, "capture_sanitized_cleanup_failure", lambda error: None)
        await run_cleanups()
    assert folder.exists() and (await stored(baby_api, video))[1].status == "failed"
    assert (await baby_video_cleanup.sweep(apply=True, sessions=baby_api.sessions))["requeued"] == 1
    await run_cleanups()
    assert not folder.exists() and await jobs_for(baby_api, video) == []


@needs_database
async def test_the_local_part_route_signs_nobody_in_while_baby_is_off(baby_api, family, videos_on, monkeypatch):
    async def reached(*args):
        raise AssertionError("signed in while Baby is off")

    baby_api.settings.baby_api_enabled = False
    monkeypatch.setattr(security, "authenticate_upload", reached)
    result = await baby_api.client.put(f"{VIDEOS}/{uuid4()}/parts/1", headers=records.headers(family), content=b"x")
    assert result.status_code == 404 and result.json()["detail"] == "Not found"


@needs_database
@pytest.mark.parametrize("problem", ["off", "signing"])
async def test_urls_that_cannot_be_signed_leave_the_expiry_alone(baby_api, family, videos_on, monkeypatch, problem):
    c, mine = baby_api.client, records.headers(family)
    video = await start(c, mine)
    await uploads.expire(baby_api, video, next_attempt_at=(due := now() + timedelta(hours=1)))

    def broken(*args):
        raise RuntimeError("no credentials")

    monkeypatch.setattr(storage, "local_root", lambda: None)
    monkeypatch.setattr(storage, "storage_service", SimpleNamespace(is_enabled=problem == "signing"))
    monkeypatch.setattr(storage, "part_url", broken)
    result = await c.post(f"{VIDEOS}/{video['id']}/parts", headers=mine, json={"numbers": [1]})
    assert result.status_code == 503
    assert (await stored(baby_api, video))[1].next_attempt_at == due


@needs_database
async def test_file_lists_survive_a_missing_video_table(baby_api, family, videos_on):
    async with baby_api.engine.begin() as db:
        await db.execute(text("DROP TABLE baby_video_uploads"))
    item = {"id": str(uuid4()), "size": 0}
    async with baby_api.sessions() as db:
        assert await videos.fill_sizes(db, [item]) == [item]


@needs_database
async def test_an_upload_storage_dropped_is_gone_not_complete(baby_api, family, videos_on, monkeypatch):
    c, mine = baby_api.client, records.headers(family)
    video = await start(c, mine)
    await send(c, mine, video)
    # As S3 answers once its lifecycle rule has aborted the upload: no such upload, and no object either.
    monkeypatch.setattr(storage, "list_parts", lambda key, upload: None)
    result = await c.get(f"{VIDEOS}/{video['id']}", headers=mine)
    assert result.status_code == 410, result.text
    assert (await finish(c, mine, video)).status_code == 410


def test_s3_says_whether_a_closed_upload_left_an_object(monkeypatch):
    fake = uploads.FakeS3()
    monkeypatch.setattr(storage, "local_root", lambda: None)
    monkeypatch.setattr(storage, "storage_service", SimpleNamespace(client=fake, bucket_name="synthetic"))
    assert storage.joined("k/asset") == (None, b"")
    fake.object = CLIP
    assert storage.joined("k/asset") == (250, CLIP[:64])


def test_video_brands_are_all_four_characters():
    assert all(len(brand) == 4 for brands in media.VIDEO_BRANDS.values() for brand in brands)

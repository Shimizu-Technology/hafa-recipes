"""Video clips sent straight to storage in parts: whose they are, what finishing checks, and what cleanup may take."""
import importlib
from datetime import timedelta
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit
from uuid import UUID, uuid4

import pytest
from botocore.exceptions import ClientError
from sqlalchemy import func, select, text

from app import baby_video_cleanup
from app.deletion_cleanup import DurableDeletionCleanupWorker
from app.domains.baby import storage, videos
from app.domains.baby.lifecycle import now
from app.domains.baby.models import (
    BabyAttachment,
    BabyMembership,
    BabyRecord,
    BabySpace,
    BabySpaceMember,
)
from app.models.deletion import DeletionCleanupJob
from app.models.identity import AppUser
from tests import test_baby_access as foundation
from tests import test_baby_family_records as records
from tests import test_baby_integration as shared
from tests.test_baby_care_kinds import allow_new_kinds

baby_api, family = foundation.baby_api, foundation.family
needs_database = foundation.pytestmark
API = "/api/v1/baby"
VIDEOS = API + "/attachments/videos"
migration = importlib.import_module("migrations.078_add_baby_video_uploads")
CLIP = b"\x00\x00\x00\x14ftypqt  " + bytes(range(238))  # 250 bytes: parts of 100, 100 and 50.
PHOTO = b"\x00\x00\x00\x14ftypheic" + bytes(238)


@pytest.fixture
async def videos_on(baby_api, family, monkeypatch, tmp_path):
    await allow_new_kinds(baby_api)
    monkeypatch.setattr(storage, "local_root", lambda: tmp_path)
    monkeypatch.setattr(videos, "PART_BYTES", 100)
    monkeypatch.setattr(videos, "MIB", 1)
    monkeypatch.setattr("app.deletion_cleanup.AsyncSessionLocal", baby_api.sessions)
    baby_api.settings.baby_video_uploads_enabled = True
    monkeypatch.setattr(videos, "allowance", lambda: 1000)
    async with baby_api.engine.begin() as db:
        for ddl in migration.DDL:
            await db.execute(text(ddl))
    return tmp_path


async def start(c, headers, *, size=len(CLIP), expected=200, **changes):
    body = {"id": str(uuid4()), "name": "Juniper laughing.mov", "mime_type": "video/quicktime", "size": size, **changes}
    result = await c.post(VIDEOS, headers=headers, json=body)
    assert result.status_code == expected, result.text
    return result.json() if expected != 200 else {**result.json(), "body": body}


async def send(c, headers, video, payload=CLIP, only=None):
    path = f"{VIDEOS}/{video['id']}"
    signed = await c.post(path + "/parts", headers=headers, json={"numbers": only or list(range(1, video["part_count"] + 1))})
    assert signed.status_code == 200, signed.text
    for part in signed.json()["parts"]:
        at = (part["number"] - 1) * video["part_size"]
        put = await c.put(part["url"], headers=headers, content=payload[at:at + part["size"]])
        assert put.status_code == 204, put.text


async def finish(c, headers, video):
    return await c.post(f"{VIDEOS}/{video['id']}/complete", headers=headers)


async def uploaded(c, headers):
    video = await start(c, headers)
    await send(c, headers, video)
    done = await finish(c, headers, video)
    assert done.status_code == 200, done.text
    return done.json()


async def stored(api, video):
    async with api.sessions() as db:
        row = await db.get(BabyAttachment, UUID(video["id"]))
        return row, await db.get(DeletionCleanupJob, row.cleanup_job_id)


async def expire(api, video, **changes):
    async with api.sessions() as db:
        row = await db.get(BabyAttachment, UUID(video["id"]))
        job = await db.get(DeletionCleanupJob, row.cleanup_job_id)
        for key, value in {"next_attempt_at": now() - timedelta(minutes=1), **changes}.items():
            setattr(job, key, value)
        row.created_at = now() - timedelta(days=8)
        await db.commit()


async def run_cleanups():
    worker = DurableDeletionCleanupWorker()
    while job := await worker.claim_next_job():
        await worker.execute_claimed_job(job)


@needs_database
async def test_bootstrap_advertises_videos_only_when_start_can_use_storage(baby_api, family, monkeypatch, tmp_path):
    c, headers = baby_api.client, records.headers(family)
    monkeypatch.setattr(storage, "local_root", lambda: tmp_path)

    async def available():
        response = await c.get(API + "/bootstrap", headers=headers)
        assert response.status_code == 200
        return response.json()["video_uploads_available"]

    assert await available() is False
    baby_api.settings.baby_video_uploads_enabled = True
    assert await available() is False
    async with baby_api.engine.begin() as db:
        for ddl in migration.DDL:
            await db.execute(text(ddl))
    assert await available() is True
    with monkeypatch.context() as unavailable:
        unavailable.setattr(storage, "available", lambda: False)
        assert await available() is False
    async with baby_api.sessions() as db:
        member = await db.get(BabyMembership, "owner")
        member.status = "deleted"
        await db.commit()
    assert await available() is False


@needs_database
async def test_a_clip_survives_an_interruption_and_goes_on_a_milestone(baby_api, family, videos_on):
    c, mine, theirs = baby_api.client, records.headers(family), records.headers(family, "other")
    video = await start(c, mine)
    assert (video["state"], video["part_size"], video["part_count"], video["size"]) == ("uploading", 100, 3, 250)
    await send(c, mine, video, only=[1, 3])
    # The phone lost its place: the same start is the same upload, and storage says what arrived.
    again = await c.post(VIDEOS, headers=mine, json=video["body"])
    assert again.status_code == 200 and again.json()["id"] == video["id"]
    assert (await c.get(f"{VIDEOS}/{video['id']}", headers=mine)).json()["received"] == [1, 3]
    # Not attachable, readable or listed while it's still going up.
    milestone = shared.payload("milestone", title="First laugh", data={"attachment_ids": [video["id"]]})
    assert (await c.post(API + "/records", headers=mine, json=milestone)).status_code == 409
    assert (await c.get(f"{API}/attachments/{video['id']}", headers=mine)).status_code == 404
    early = await finish(c, mine, video)
    assert early.status_code == 409 and early.json()["detail"] == {"code": "baby_video_incomplete", "missing": [2]}
    await send(c, mine, video, only=[2])
    done = await finish(c, mine, video)
    assert done.status_code == 200 and done.json()["state"] == "ready" and done.json()["size"] == 250
    assert (await finish(c, mine, video)).json() == done.json()
    row, job = await stored(baby_api, video)
    assert (videos_on / row.object_key).read_bytes() == CLIP and not (videos_on / row.object_key).with_name("parts").exists()
    assert (row.state, row.size, job.status, job.storage_prefixes) == ("ready", 0, "completed", [])
    assert (await c.post(API + "/records", headers=mine, json=milestone)).status_code == 200
    # The other parent has it through the milestone, at its real size everywhere a file is listed.
    meta = await c.get(f"{API}/attachments/{video['id']}/metadata", headers=theirs)
    assert meta.status_code == 200 and meta.json()["size"] == 250
    changes = [item for space in (await c.get(API + "/changes", headers=theirs)).json()["spaces"] for item in space["items"]]
    exported = (await c.get(API + "/export", headers=mine)).json()["attachments"]
    assert [item["size"] for item in changes + exported if item["id"] == video["id"]] == [250, 250]
    # Its bytes aren't served yet, and asking never reads them into this API.
    assert (await c.get(f"{API}/attachments/{video['id']}", headers=theirs)).status_code == 409


@needs_database
async def test_an_unfinished_upload_belongs_to_its_uploader_alone(baby_api, family, videos_on):
    """The other parent, a caregiver, another family and someone with no family: none can see, sign, finish or stop it."""
    c, mine = baby_api.client, records.headers(family)
    video = await start(c, mine)
    await send(c, mine, video)
    async with baby_api.sessions() as db:
        db.add_all([AppUser(id="caregiver"), AppUser(id="stranger")])
        await db.commit()
    for actor in ("caregiver", "stranger"):
        assert (await c.post(API + "/bootstrap", headers={"X-Test-Owner": actor})).status_code == 200
    async with baby_api.sessions() as db:
        another = BabySpace(id=uuid4(), kind="family", generation=7, created_by="stranger")
        db.add(another)
        await db.flush()
        db.add_all([BabySpaceMember(space_id=family, app_user_id="caregiver", role="caregiver"),
                    BabySpaceMember(space_id=another.id, app_user_id="stranger", role="parent")])
        await db.commit()
    path = f"{VIDEOS}/{video['id']}"
    for headers, expected in ((records.headers(family, "other"), 404), (records.headers(family, "caregiver"), 404),
                              (records.headers(another.id, "stranger"), 404), (records.headers(family, "stranger"), 403)):
        for method, suffix, body in (("GET", "", None), ("POST", "/parts", {"numbers": [1]}), ("POST", "/complete", None),
                                     ("PUT", "/parts/1", None), ("DELETE", "", None)):
            result = await c.request(method, path + suffix, headers=headers, json=body)
            assert result.status_code == expected, (headers, method, suffix, result.text)
            assert "Juniper" not in result.text
        # Nor can anyone take over its id.
        assert (await c.post(VIDEOS, headers=headers, json=video["body"])).status_code == (409 if expected == 404 else 403)
    assert (await finish(c, mine, video)).status_code == 200
    # Finished but on nothing yet, it's still only the uploader's; and a family's video can't go on another family's baby.
    for headers in (records.headers(family, "other"), records.headers(family, "caregiver"), records.headers(another.id, "stranger")):
        assert (await c.get(f"{API}/attachments/{video['id']}/metadata", headers=headers)).status_code == 404
    baby = await c.post(API + "/children", headers=records.headers(another.id, "stranger"), json={"name": "Juniper"})
    stolen = shared.payload("milestone", child_id=baby.json()["id"], data={"attachment_ids": [video["id"]]})
    assert (await c.post(API + "/records", headers=records.headers(another.id, "stranger"), json=stolen)).status_code == 404
    # A milestone the parents haven't shown a caregiver keeps its video from them too.
    unshown = shared.payload("milestone", data={"attachment_ids": [video["id"]]})
    assert (await c.post(API + "/records", headers=mine, json=unshown)).status_code == 200
    assert (await c.get(f"{API}/attachments/{video['id']}/metadata", headers=records.headers(family, "caregiver"))).status_code == 404


@needs_database
async def test_someone_removed_from_the_family_cannot_finish(baby_api, family, videos_on):
    c, theirs = baby_api.client, records.headers(family, "other")
    video = await start(c, theirs)
    await send(c, theirs, video)
    async with baby_api.sessions() as db:
        (await db.get(BabySpaceMember, (family, "other"))).status = "removed"
        personal = (await db.get(BabyMembership, "other")).personal_space_id
        await db.commit()
    assert (await finish(c, theirs, video)).status_code == 403
    assert (await finish(c, records.headers(personal, "other", 1), video)).status_code == 404


@needs_database
async def test_a_part_of_the_wrong_size_never_finishes(baby_api, family, videos_on):
    c, mine = baby_api.client, records.headers(family)
    video = await start(c, mine)
    await send(c, mine, video)
    row, _ = await stored(baby_api, video)
    refused = await c.put(f"{VIDEOS}/{video['id']}/parts/2", headers=mine, content=b"short")
    assert refused.status_code == 403
    # Even if storage had taken it, finishing weighs every part against what was declared.
    storage.put_local_part(row.object_key, 2, b"short")
    result = await finish(c, mine, video)
    assert result.status_code == 409 and result.json()["detail"]["missing"] == [2]
    assert (await stored(baby_api, video))[0].state == "pending"
    await send(c, mine, video, only=[2])
    assert (await finish(c, mine, video)).status_code == 200


@needs_database
@pytest.mark.parametrize("payload", [PHOTO, b"<html><script>alert(1)</script>".ljust(250)])
async def test_a_file_that_isnt_the_video_it_claims_is_erased(baby_api, family, videos_on, payload):
    c, mine = baby_api.client, records.headers(family)
    video = await start(c, mine)
    await send(c, mine, video, payload=payload)
    assert (await finish(c, mine, video)).status_code == 422
    row, _ = await stored(baby_api, video)
    assert row.state == "deleted" and (videos_on / row.object_key).exists()
    await run_cleanups()
    assert not (videos_on / row.object_key).parent.exists()
    assert (await finish(c, mine, video)).status_code == 410


@needs_database
async def test_storage_failing_at_the_start_or_the_end_loses_nothing(baby_api, family, videos_on, monkeypatch, caplog):
    c, mine = baby_api.client, records.headers(family)

    def refused(*args):
        raise ClientError({"Error": {"Code": "AccessDenied", "Message": "k/asset"}}, "fake")

    body = {"id": str(uuid4()), "name": "Juniper.mov", "mime_type": "video/quicktime", "size": 250}
    with monkeypatch.context() as broken:
        broken.setattr(storage, "begin_multipart", refused)
        await start(c, mine, expected=503, **body)
    assert "error=AccessDenied" in caplog.text and "Juniper" not in caplog.text and "k/asset" not in caplog.text
    assert (await finish(c, mine, body)).status_code == 409
    # The same start picks up where it failed, with its room reserved once.
    video = await start(c, mine, **body)
    await send(c, mine, video)
    # Joined, but the answer was lost: finishing again finds the video there.
    row, _ = await stored(baby_api, video)
    storage.finish_multipart(row.object_key, "local", [100, 100, 50])
    assert (await c.get(f"{VIDEOS}/{video['id']}", headers=mine)).json()["received"] == [1, 2, 3]
    assert (await finish(c, mine, video)).status_code == 200


@needs_database
async def test_only_videos_an_iphone_plays_can_start(baby_api, family, videos_on):
    c, mine = baby_api.client, records.headers(family)
    for mime in ("image/png", "text/html", "video/webm", "video/mp4; charset=x"):
        await start(c, mine, mime_type=mime, expected=422)
    for size in (0, -1, 2**63, "250", 1.5):
        await start(c, mine, size=size, expected=422)


@needs_database
async def test_stopping_an_upload_erases_its_parts_and_frees_its_room(baby_api, family, videos_on):
    c, mine = baby_api.client, records.headers(family)
    video = await start(c, mine, size=900)
    await send(c, mine, video, payload=bytes(900), only=[1])
    await start(c, mine, expected=429)
    path = f"{VIDEOS}/{video['id']}"
    assert (await c.delete(path, headers=mine)).status_code == 204
    assert (await c.post(path + "/parts", headers=mine, json={"numbers": [1]})).status_code == 410
    row, _ = await stored(baby_api, video)
    await run_cleanups()
    assert not (videos_on / row.object_key).parent.exists()
    done = await uploaded(c, mine)
    # A finished one isn't stopped here: it's deleted as a file, through the rules that protect what uses it.
    assert (await c.delete(f"{VIDEOS}/{done['id']}", headers=mine)).status_code == 409


@needs_database
async def test_videos_have_their_own_allowance_shared_by_the_family(baby_api, family, videos_on):
    c, mine, theirs = baby_api.client, records.headers(family), records.headers(family, "other")
    await start(c, mine, size=600)
    full = await start(c, theirs, size=401, expected=429)
    assert full["detail"] == {"code": "baby_video_storage_full"}
    await start(c, theirs, size=400)
    # Photos and papers count none of it.
    async with baby_api.sessions() as db:
        assert await db.scalar(select(func.sum(BabyAttachment.size)).where(BabyAttachment.space_id == family)) == 0
        personal = (await db.get(BabyMembership, "owner")).personal_space_id
    await start(c, records.headers(personal, "owner", 1), size=1000)


@needs_database
async def test_an_abandoned_upload_is_erased_and_a_finished_one_never_is(baby_api, family, videos_on):
    c, mine = baby_api.client, records.headers(family)
    kept, left = await uploaded(c, mine), await start(c, mine, size=700)
    await send(c, mine, left, payload=bytes(700), only=[1])
    await run_cleanups()
    folders = [(videos_on / (await stored(baby_api, video))[0].object_key).parent for video in (kept, left)]
    assert all(folder.exists() for folder in folders)  # Neither is due.
    # Asking for more URLs keeps a slow upload going.
    await expire(baby_api, left, next_attempt_at=now() + timedelta(minutes=5))
    await send(c, mine, left, payload=bytes(700), only=[2])
    assert (await stored(baby_api, left))[1].next_attempt_at > now() + timedelta(days=6)
    await expire(baby_api, left)
    for request in (c.get(f"{VIDEOS}/{left['id']}", headers=mine), finish(c, mine, left),
                    c.post(f"{VIDEOS}/{left['id']}/parts", headers=mine, json={"numbers": [1]}),
                    c.post(VIDEOS, headers=mine, json=left["body"])):
        assert (await request).status_code == 410
    await run_cleanups()
    assert (await c.put(f"{VIDEOS}/{left['id']}/parts/1", headers=mine, content=bytes(100))).status_code == 410
    assert folders[0].exists() and not folders[1].exists()
    # The next start gives its room back.
    await start(c, mine, size=700)
    assert (await stored(baby_api, left))[0].state == "deleted"
    assert (await stored(baby_api, kept))[0].state == "ready"


@needs_database
async def test_cleanup_report_changes_nothing_until_applied(baby_api, family, videos_on):
    c, mine = baby_api.client, records.headers(family)
    kept, stuck = await uploaded(c, mine), await start(c, mine)
    await expire(baby_api, stuck, status="failed", attempt_count=20, next_attempt_at=None)
    found = {"unfinished": 1, "bytes": 250, "stuck": 1}
    assert await baby_video_cleanup.sweep(sessions=baby_api.sessions) == {**found, "requeued": 0}
    assert (await stored(baby_api, stuck))[1].status == "failed"
    assert await baby_video_cleanup.sweep(apply=True, sessions=baby_api.sessions) == {**found, "requeued": 1}
    await run_cleanups()
    folders = [(videos_on / (await stored(baby_api, video))[0].object_key).parent for video in (kept, stuck)]
    assert folders[0].exists() and not folders[1].exists()
    # One its uploader stopped is found too, if its last cleanup gave up.
    stopped = await start(c, mine)
    assert (await c.delete(f"{VIDEOS}/{stopped['id']}", headers=mine)).status_code == 204
    await expire(baby_api, stopped, status="failed", attempt_count=20, next_attempt_at=None)
    assert (await baby_video_cleanup.sweep(sessions=baby_api.sessions))["stuck"] == 1


@needs_database
async def test_one_persons_library_works_without_family_spaces(baby_api, family, videos_on):
    baby_api.settings.baby_family_enabled = False
    c = baby_api.client
    video = await start(c, shared.GEN)
    await send(c, shared.GEN, video)
    other = {**shared.GEN, "X-Test-Owner": "other"}
    for result in (await c.get(f"{VIDEOS}/{video['id']}", headers=other), await finish(c, other, video),
                   await c.delete(f"{VIDEOS}/{video['id']}", headers=other)):
        assert result.status_code == 404
    assert (await finish(c, {"X-Baby-Generation": "2"}, video)).status_code == 409
    assert (await finish(c, shared.GEN, video)).json()["size"] == 250
    stopped = await start(c, shared.GEN)
    assert (await c.delete(f"{VIDEOS}/{stopped['id']}", headers=shared.GEN)).status_code == 204


@needs_database
async def test_leaving_drops_an_unfinished_video_and_erasing_the_family_drops_them_all(baby_api, family, videos_on):
    c, mine, theirs = baby_api.client, records.headers(family), records.headers(family, "other")
    items = [await start(c, theirs), await uploaded(c, mine), await start(c, mine)]
    leaving, *rest = [(videos_on / (await stored(baby_api, video))[0].object_key).parent for video in items]
    assert (await c.post(f"{API}/family/{family}/leave", headers=theirs)).status_code == 200
    await run_cleanups()
    assert not leaving.exists() and all(folder.exists() for folder in rest)
    erased = await c.delete(f"{API}/family/{family}", headers=mine)
    assert erased.status_code == 200, erased.text
    async with baby_api.sessions() as db:
        assert await db.scalar(select(func.count()).select_from(videos.BabyVideoUpload)) == 0
    await run_cleanups()
    assert not any(folder.exists() for folder in rest)


@needs_database
async def test_nothing_changes_before_the_migration_or_with_the_flag_off(baby_api, family, videos_on):
    c, mine = baby_api.client, records.headers(family)
    going = await start(c, mine)
    baby_api.settings.baby_video_uploads_enabled = False
    await start(c, mine, expected=404)
    await send(c, mine, going)  # One already going can still finish.
    assert (await finish(c, mine, going)).status_code == 200
    baby_api.settings.baby_video_uploads_enabled = True
    async with baby_api.engine.begin() as db:
        await db.execute(text("DROP TABLE baby_video_uploads"))
        await db.execute(text("DELETE FROM baby_attachments"))
    await start(c, mine, expected=404)
    assert (await c.get(f"{VIDEOS}/{going['id']}", headers=mine)).status_code == 404
    for path in ("/export", "/changes"):
        assert (await c.get(API + path, headers=mine)).status_code == 200
    assert await baby_video_cleanup.sweep(sessions=baby_api.sessions) == {"unfinished": 0, "bytes": 0, "stuck": 0, "requeued": 0}


@needs_database
async def test_migration_078_runs_again_safely_and_wont_drop_videos(baby_api, family, monkeypatch):
    async with baby_api.engine.begin() as db:
        await db.execute(text("INSERT INTO schema_migrations VALUES (73,'test') ON CONFLICT DO NOTHING"))
    production = SimpleNamespace(baby_api_enabled=True, environment="production")
    monkeypatch.delenv("MIGRATION_078_RESTORE_POINT", raising=False)
    with pytest.raises(RuntimeError, match="RESTORE_POINT"):
        await migration.run_migration(configured=production, migration_engine=baby_api.engine)
    for _ in range(2):
        await migration.run_migration(configured=baby_api.settings, migration_engine=baby_api.engine)
    async with baby_api.sessions() as db:
        db.add(BabyAttachment(id=(identifier := uuid4()), app_user_id="owner", space_id=family, generation=7, name="Juniper",
                              mime_type="video/mp4", size=0, object_key="unused", byte_hash="x", change_seq=1))
        await db.flush()
        # Longer than the 32-bit size column beside it could say.
        db.add(videos.BabyVideoUpload(attachment_id=identifier, size_bytes=9_000_000_000, part_bytes=videos.PART_BYTES))
        await db.commit()
    with pytest.raises(RuntimeError, match="Videos exist"):
        await migration.revert_migration(migration_engine=baby_api.engine)
    async with baby_api.engine.begin() as db:
        await db.execute(text("DELETE FROM baby_video_uploads"))
    await migration.revert_migration(migration_engine=baby_api.engine)


def test_parts_grow_rather_than_pass_s3s_limit():
    for size in (1, videos.PART_BYTES, videos.PART_BYTES + 1, 9_000_000_000, 5 * 10**12):
        part = max(videos.PART_BYTES, -(-size // (videos.MAX_PARTS * videos.MIB)) * videos.MIB)
        sizes = videos.BabyVideoUpload(size_bytes=size, part_bytes=part).sizes
        assert sum(sizes) == size and len(sizes) <= 10_000 and all(sizes)


class FakeS3:
    """The multipart calls storage.py makes, with S3's answers."""

    def __init__(self):
        self.calls, self.parts, self.object = [], {1: 100, 2: 50}, None

    def get_paginator(self, name):
        return SimpleNamespace(paginate=lambda **request: getattr(self, name)(**request))

    def fail(self, code):
        raise ClientError({"Error": {"Code": code}}, "fake")

    def list_parts(self, **request):
        if self.parts is None:
            self.fail("NoSuchUpload")
        # Two pages, so one page's parts are never mistaken for all of them.
        return [{"Parts": [{"PartNumber": number, "Size": size, "ETag": f"e{number}"}]} for number, size in self.parts.items()]

    def complete_multipart_upload(self, **request):
        self.calls.append(("complete", request["MultipartUpload"]["Parts"]))
        self.parts, self.object = None, CLIP[:150]

    def get_object(self, **request):
        if self.object is None:
            self.fail("NoSuchKey")
        from io import BytesIO
        return {"ContentRange": f"{request['Range'].replace('=', ' ')}/{len(self.object)}", "Body": BytesIO(self.object[:64])}

    def list_multipart_uploads(self, **request):
        return [{"Uploads": [{"Key": request["Prefix"] + "asset", "UploadId": "a"}]}, {}]

    def abort_multipart_upload(self, **request):
        self.calls.append(("abort", request["UploadId"]))
        self.fail("NoSuchUpload")  # Already gone is as good as aborted.


@pytest.fixture
def s3(monkeypatch):
    import boto3
    from botocore.config import Config

    fake = FakeS3()
    signer = boto3.session.Session().client("s3", region_name="us-west-2", aws_access_key_id="synthetic", aws_secret_access_key="synthetic",
        endpoint_url="https://s3.us-west-2.amazonaws.com", config=Config(signature_version="s3v4", s3={"addressing_style": "virtual"}))
    monkeypatch.setattr(storage, "local_root", lambda: None)
    monkeypatch.setattr(storage, "storage_service", SimpleNamespace(
        client=fake, presign_client=signer, bucket_name="synthetic", is_enabled=True, delete_prefix=lambda prefix: deleted(fake, prefix)))
    return fake


async def deleted(fake, prefix):
    fake.calls.append(("delete", prefix))


def test_s3_joins_only_exact_parts_and_a_lost_answer_is_safe_to_repeat(s3):
    for sizes, missing in (([100, 100], [2]), ([100, 50, 10], [3])):
        with pytest.raises(storage.PartsMissing) as error:
            storage.finish_multipart("k/asset", "u", sizes)
        assert error.value.numbers == missing and not s3.calls
    for _ in range(2):
        assert storage.finish_multipart("k/asset", "u", [100, 50]) == (150, CLIP[:64])
    assert s3.calls == [("complete", [{"PartNumber": 1, "ETag": "e1"}, {"PartNumber": 2, "ETag": "e2"}])]
    s3.object = None
    assert storage.finish_multipart("k/asset", "u", [100, 50]) == (None, b"")


def test_a_part_url_signs_the_parts_exact_length(s3):
    query = parse_qs(urlsplit(storage.part_url("k/asset", "u", 2, 50, int(videos.WINDOW.total_seconds()))).query)
    assert query["X-Amz-SignedHeaders"] == ["content-length;host"] and query["partNumber"] == ["2"]
    assert query["X-Amz-Expires"] == ["604800"]


@pytest.mark.parametrize("enabled", [True, False])
async def test_cleanup_drops_unjoined_parts_only_once_videos_are_on(s3, monkeypatch, enabled):
    monkeypatch.setattr(storage, "get_settings", lambda: SimpleNamespace(baby_video_uploads_enabled=enabled))
    prefix = f"baby-private/{'a' * 64}/1/{uuid4()}/"
    await storage.delete_private_prefix(prefix)
    assert s3.calls == [("abort", "a")] * enabled + [("delete", prefix)]


@needs_database
async def test_playback_checks_access_and_reads_only_the_requested_range(baby_api, family, videos_on, monkeypatch):
    c, mine, theirs = baby_api.client, records.headers(family), records.headers(family, "other")
    video = await start(c, mine)
    path = f"{API}/attachments/{video['id']}/playback"
    assert (await c.get(path, headers=mine)).status_code == 404
    await send(c, mine, video)
    assert (await finish(c, mine, video)).status_code == 200
    assert (await c.get(path, headers=theirs)).status_code == 404
    milestone = shared.payload("milestone", title="First laugh", data={"attachment_ids": [video["id"]]})
    assert (await c.post(API + "/records", headers=mine, json=milestone)).status_code == 200
    playback = await c.get(path, headers=theirs)
    assert playback.json() == {"url": path + "/file", "expires_in": 300}
    assert playback.headers["cache-control"] == "private, no-store"
    sample = await c.get(path + "/file", headers={**theirs, "Range": "bytes=100-109"})
    assert sample.status_code == 206 and sample.content == CLIP[100:110]
    assert sample.headers["content-range"] == f"bytes 100-109/{len(CLIP)}"
    assert (await c.get(path + "/file")).status_code in {401, 404}

    # Production returns a scoped signed GET. It doesn't call storage to read the clip itself.
    monkeypatch.setattr(storage, "local_root", lambda: None)
    monkeypatch.setattr(storage, "available", lambda: True)
    row, _ = await stored(baby_api, video)
    signed = "https://storage.example/clip"

    def sign(key, seconds):
        assert (key, seconds) == (row.object_key, 300)
        return signed

    monkeypatch.setattr(storage, "playback_url", sign)
    response = await c.get(path, headers=theirs)
    assert response.json() == {"url": signed, "expires_in": 300}
    assert (await c.get(path + "/file", headers=theirs)).status_code == 404


@needs_database
async def test_playback_hides_labor_private_recovery_and_deleted_videos(baby_api, family, videos_on):
    c, mine = baby_api.client, records.headers(family)
    async with baby_api.sessions() as db:
        db.add(AppUser(id="caregiver"))
        await db.commit()
    assert (await c.post(API + "/bootstrap", headers={"X-Test-Owner": "caregiver"})).status_code == 200
    async with baby_api.sessions() as db:
        db.add(BabySpaceMember(space_id=family, app_user_id="caregiver", role="caregiver"))
        await db.commit()
    caregiver = records.headers(family, "caregiver")

    video = await uploaded(c, mine)
    attachment = f"{API}/attachments/{video['id']}"
    playback = attachment + "/playback"
    assert (await c.get(playback, headers=caregiver)).status_code == 404
    moment = shared.payload("journal", title="Juniper laughing", data={
        "moment": True, "caregivers": True, "attachment_ids": [video["id"]],
    })
    saved = await c.post(API + "/records", headers=mine, json=moment)
    assert saved.status_code == 200, saved.text
    assert (await c.get(playback, headers=caregiver)).status_code == 200

    # Simulate an existing birth journal link to the same clip. The shared Moment remains live.
    async with baby_api.sessions() as db:
        row = await db.get(BabyRecord, UUID(saved.json()["id"]))
        labor = BabyRecord(app_user_id=row.app_user_id, generation=row.generation, space_id=row.space_id,
                           kind="journal", title="Birth journal", occurred_at=row.occurred_at, creation_hash=row.creation_hash,
                           data={"birth_step": "arrived", "attachment_ids": [video["id"]]})
        db.add(labor)
        await db.commit()
        labor_id = labor.id
    assert (await c.get(playback, headers=mine)).status_code == 200
    assert (await c.get(playback, headers=caregiver)).status_code == 404
    assert (await c.get(playback + "/file", headers=caregiver)).status_code == 404

    async with baby_api.sessions() as db:
        await db.delete(await db.get(BabyRecord, labor_id))
        row = await db.get(BabyAttachment, UUID(video["id"]))
        original = row.object_key
        row.object_key = original.rsplit("/", 1)[0] + "/private-recovery"
        await db.commit()
    for actor in (mine, caregiver):
        assert (await c.get(playback, headers=actor)).status_code == 404

    async with baby_api.sessions() as db:
        row = await db.get(BabyAttachment, UUID(video["id"]))
        row.object_key = original
        await db.commit()
    deleted = await c.delete(attachment, headers=mine)
    assert deleted.status_code == 204, deleted.text
    for actor in (mine, caregiver):
        assert (await c.get(playback, headers=actor)).status_code == 404
        assert (await c.get(playback + "/file", headers=actor)).status_code == 404

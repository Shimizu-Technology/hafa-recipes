"""#1111: Keep labor media out of Photos & papers, Today, and caregiver access (original + thumbnail)."""
from uuid import uuid4

import pytest
from sqlalchemy import update

from app.domains.baby import storage, today
from app.domains.baby.models import BabySpaceMember
from tests import test_baby_family_recheck as recheck
from tests import test_baby_photo_thumbnails as thumbs
from tests.test_baby_good_moments import show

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


async def _upload_photo(fam, actor="owner"):
    return await thumbs.photo(fam, fam.family, actor=actor)


async def _create_child(fam):
    child_id = str(uuid4())
    res = await fam.c.post(
        f"{API}/children",
        headers=fam.h,
        json={"id": child_id, "name": "Synthetic Baby", "due_date": "2026-12-20"},
    )
    assert res.status_code == 200, res.text
    return res.json()


async def _create_record(fam, kind, data, *, child_id=None, title="Synthetic", headers=None):
    body = recheck.shared.payload(kind, title=title, child_id=child_id, data=data)
    res = await fam.c.post(f"{API}/records", headers=headers or fam.h, json=body)
    assert res.status_code == 200, res.text
    return res.json()


async def test_labor_media_hidden_from_photos_and_papers_and_linked_media(fam):
    """Labor photos/videos stay out of GET /records?files=true, including when linked on a non-labor record."""
    child = await _create_child(fam)
    check_photo = await _upload_photo(fam)
    water_photo = await _upload_photo(fam)
    sent_home_photo = await _upload_photo(fam)
    normal_photo = await _upload_photo(fam)

    await _create_record(
        fam, "journal",
        {"birth_step": "check", "check": {"dilation_cm": 4}, "attachment_ids": [check_photo]},
        child_id=child["id"], title="Check",
    )
    await _create_record(
        fam, "journal",
        {"birth_step": "other", "water": {"amount": "gush"}, "attachment_ids": [water_photo]},
        child_id=child["id"], title="Water broke",
    )
    await _create_record(
        fam, "journal",
        {"birth_step": "sent_home", "sent_home": {"instructions": "Rest"}, "attachment_ids": [sent_home_photo]},
        child_id=child["id"], title="Sent home",
    )
    # Linked media: a moment referencing BOTH a normal photo and a labor-linked photo.
    moment = await _create_record(
        fam, "journal",
        {"moment": True, "attachment_ids": [normal_photo, check_photo]},
        child_id=child["id"], title="First smile",
    )

    for headers in (fam.h, fam.ho):
        page = await fam.c.get(f"{API}/records", headers=headers, params={"files": "true", "child_id": child["id"], "limit": 100})
        assert page.status_code == 200, page.text
        listed = {row["id"]: row["data"].get("attachment_ids", []) for row in page.json()["items"]}
        assert listed == {moment["id"]: [normal_photo]}


async def test_labor_media_blocked_and_stripped_from_today_photos(fam):
    """Labor photos and labor-linked photos cannot be added to Today and are stripped from existing Today lists."""
    child = await _create_child(fam)
    labor_photo = await _upload_photo(fam)
    normal_photo = await _upload_photo(fam)

    await _create_record(
        fam, "journal",
        {"birth_step": "check", "check": {}, "attachment_ids": [labor_photo]},
        child_id=child["id"], title="Exam check",
    )
    moment = await _create_record(
        fam, "journal",
        {"moment": True, "attachment_ids": [normal_photo, labor_photo]},
        child_id=child["id"], title="Normal moment",
    )
    assert moment["id"]

    # Adding labor photo directly to Today is refused (422), while normal photo succeeds.
    refused = await fam.c.post(
        f"{API}/children/{child['id']}/today-photos",
        headers=fam.h,
        json={"add": [labor_photo], "remove": []},
    )
    assert refused.status_code == 422, refused.text

    ok = await fam.c.post(
        f"{API}/children/{child['id']}/today-photos",
        headers=fam.h,
        json={"add": [normal_photo], "remove": []},
    )
    assert ok.status_code == 200, ok.text
    assert ok.json()["today_photos"] == [normal_photo]

    # Pre-existing stale labor photo stored in baby_children.today_photos is stripped on read.
    async with fam.api.sessions() as db:
        await db.execute(
            update(today.LISTS)
            .where(today.LISTS.c.id == child["id"])
            .values(today_photos=[labor_photo, normal_photo], today_revision=9)
        )
        await db.commit()

    boot = await fam.c.get(f"{API}/bootstrap", headers=fam.h)
    assert boot.status_code == 200, boot.text
    got_child = next(c for c in boot.json()["children"] if c["id"] == child["id"])
    assert got_child["today_photos"] == [normal_photo]


async def test_authorized_parents_view_labor_original_and_thumb_while_caregivers_blocked(fam):
    """Parents can open original + thumbnail in entry; caregivers cannot open either even via saved links or demotion."""
    child = await _create_child(fam)
    parent_labor_photo = await _upload_photo(fam, actor="owner")
    demoted_labor_photo = await _upload_photo(fam, actor="other")

    await _create_record(
        fam, "journal",
        {"birth_step": "check", "check": {"dilation_cm": 5}, "attachment_ids": [parent_labor_photo, demoted_labor_photo]},
        child_id=child["id"], title="Labor check",
    )
    # Even if also linked on a caregiver-visible moment, caregivers must not open labor-linked media.
    shared_moment = await _create_record(
        fam, "journal",
        {"moment": True, "attachment_ids": [parent_labor_photo]},
        child_id=child["id"], title="Shared moment",
    )
    await show(fam.c, fam.family, shared_moment, True)

    # Both authorized parents see original, thumbnail, and metadata.
    for headers in (fam.h, fam.ho):
        for asset in (parent_labor_photo, demoted_labor_photo):
            assert (await fam.c.get(f"{API}/attachments/{asset}", headers=headers)).status_code == 200
            assert (await fam.c.get(f"{API}/attachments/{asset}?size=thumb", headers=headers)).status_code == 200
            assert (await fam.c.get(f"{API}/attachments/{asset}/metadata", headers=headers)).status_code == 200

    # Caregiver (fam.hc) cannot open original, thumbnail, or metadata via saved link — even with shared_moment link.
    for asset in (parent_labor_photo, demoted_labor_photo):
        assert (await fam.c.get(f"{API}/attachments/{asset}", headers=fam.hc)).status_code == 404
        assert (await fam.c.get(f"{API}/attachments/{asset}?size=thumb", headers=fam.hc)).status_code == 404
        assert (await fam.c.get(f"{API}/attachments/{asset}/metadata", headers=fam.hc)).status_code == 404

    # Demote "other" (who originally uploaded demoted_labor_photo) to caregiver: still blocked from original + thumb!
    async with fam.api.sessions() as db:
        await db.execute(
            update(BabySpaceMember)
            .where(BabySpaceMember.space_id == fam.family, BabySpaceMember.app_user_id == "other")
            .values(role="caregiver", access_version=BabySpaceMember.access_version + 1)
        )
        await db.commit()

    for asset in (parent_labor_photo, demoted_labor_photo):
        assert (await fam.c.get(f"{API}/attachments/{asset}", headers=fam.ho)).status_code == 404
        assert (await fam.c.get(f"{API}/attachments/{asset}?size=thumb", headers=fam.ho)).status_code == 404
        assert (await fam.c.get(f"{API}/attachments/{asset}/metadata", headers=fam.ho)).status_code == 404

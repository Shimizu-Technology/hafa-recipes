"""#1111: Keep labor media out of Photos & papers, Today, and caregiver access (original + thumbnail)."""
import json
from uuid import uuid4

import pytest
from sqlalchemy import update

from app.domains.baby import storage, today
from app.domains.baby.models import BabySpaceMember
from tests import test_baby_family_recheck as recheck
from tests import test_baby_photo_thumbnails as thumbs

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


async def _show(fam, record, on=True):
    """Toggle `caregivers` visibility using the family's generation-1 parent headers."""
    current = await fam.c.get(f"{API}/records/{record['id']}", headers=fam.h)
    assert current.status_code == 200, current.text
    body = current.json()
    edited = await fam.c.patch(
        f"{API}/records/{record['id']}",
        headers=fam.h,
        json={"revision": body["revision"], "data": {**body["data"], "caregivers": on}},
    )
    assert edited.status_code == 200, edited.text
    return edited.json()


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
    # Linked media: a moment referencing BOTH a normal photo and a labor-linked photo, plus a moment with ONLY a labor-linked photo.
    moment = await _create_record(
        fam, "journal",
        {"moment": True, "attachment_ids": [normal_photo, check_photo]},
        child_id=child["id"], title="First smile",
    )
    await _create_record(
        fam, "journal",
        {"moment": True, "attachment_ids": [water_photo]},
        child_id=child["id"], title="Labor-only linked moment",
    )

    for headers in (fam.h, fam.ho):
        page = await fam.c.get(f"{API}/records", headers=headers, params={"files": "true", "child_id": child["id"], "limit": 100})
        assert page.status_code == 200, page.text
        payload = page.json()
        listed = {row["id"]: row["data"].get("attachment_ids", []) for row in payload["items"]}
        assert listed == {moment["id"]: [normal_photo]}
        assert payload["total"] == 1
        assert payload["has_more"] is False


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
    assert "Birth day" in refused.text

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
    """Parents can open original + thumbnail in entry; caregivers cannot open either or see IDs via any serializer."""
    child = await _create_child(fam)
    parent_labor_photo = await _upload_photo(fam, actor="owner")
    demoted_labor_photo = await _upload_photo(fam, actor="other")
    safe_photo = await _upload_photo(fam, actor="owner")

    # Each uploader attaches their own unlinked upload on their own labor record (never loosening attachment authorization).
    await _create_record(
        fam, "journal",
        {"birth_step": "check", "check": {"dilation_cm": 5}, "attachment_ids": [parent_labor_photo]},
        child_id=child["id"], title="Owner labor check", headers=fam.h,
    )
    await _create_record(
        fam, "journal",
        {"birth_step": "other", "water": {"amount": "gush"}, "attachment_ids": [demoted_labor_photo]},
        child_id=child["id"], title="Partner labor update", headers=fam.ho,
    )
    # Even if linked on a caregiver-visible moment alongside a safe photo, caregivers must never see or open labor-linked media.
    shared_moment = await _create_record(
        fam, "journal",
        {"moment": True, "attachment_ids": [safe_photo, parent_labor_photo]},
        child_id=child["id"], title="Shared moment", headers=fam.h,
    )
    await _show(fam, shared_moment, True)

    # Both authorized parents see original, thumbnail, and metadata, and keep full attachments on entry detail.
    for headers in (fam.h, fam.ho):
        for asset in (parent_labor_photo, demoted_labor_photo):
            assert (await fam.c.get(f"{API}/attachments/{asset}", headers=headers)).status_code == 200
            assert (await fam.c.get(f"{API}/attachments/{asset}?size=thumb", headers=headers)).status_code == 200
            assert (await fam.c.get(f"{API}/attachments/{asset}/metadata", headers=headers)).status_code == 200
        detail = await fam.c.get(f"{API}/records/{shared_moment['id']}", headers=headers)
        assert detail.status_code == 200, detail.text
        assert detail.json()["data"]["attachment_ids"] == [safe_photo, parent_labor_photo]

    # Caregiver (fam.hc) cannot open original, thumbnail, or metadata via saved link — even with shared_moment link.
    for asset in (parent_labor_photo, demoted_labor_photo):
        assert (await fam.c.get(f"{API}/attachments/{asset}", headers=fam.hc)).status_code == 404
        assert (await fam.c.get(f"{API}/attachments/{asset}?size=thumb", headers=fam.hc)).status_code == 404
        assert (await fam.c.get(f"{API}/attachments/{asset}/metadata", headers=fam.hc)).status_code == 404

    # Caregiver serializers (detail, general list, files=true list, search, changes, export) never expose labor-linked IDs.
    cg_detail = await fam.c.get(f"{API}/records/{shared_moment['id']}", headers=fam.hc)
    assert cg_detail.status_code == 200, cg_detail.text
    assert cg_detail.json()["data"]["attachment_ids"] == [safe_photo]

    for params in ({"child_id": child["id"]}, {"files": "true", "child_id": child["id"]}):
        cg_list = await fam.c.get(f"{API}/records", headers=fam.hc, params=params)
        assert cg_list.status_code == 200, cg_list.text
        listed = {row["id"]: row["data"].get("attachment_ids", []) for row in cg_list.json()["items"]}
        assert listed.get(shared_moment["id"]) == [safe_photo]

    cg_search = await fam.c.get(f"{API}/search", headers=fam.hc, params={"q": "Shared moment"})
    assert cg_search.status_code == 200, cg_search.text
    assert cg_search.json()["items"][0]["data"]["attachment_ids"] == [safe_photo]

    cg_changes = await fam.c.get(f"{API}/changes", headers=fam.hc)
    assert cg_changes.status_code == 200, cg_changes.text
    change_records = [
        item for space in cg_changes.json()["spaces"]
        for item in space["items"]
        if item.get("entity") == "record" and item.get("id") == shared_moment["id"]
    ]
    assert len(change_records) == 1
    assert change_records[0]["data"]["attachment_ids"] == [safe_photo]

    cg_export = await fam.c.get(f"{API}/export", headers=fam.hc)
    assert cg_export.status_code == 200, cg_export.text
    exported_moment = next(r for r in cg_export.json()["records"] if r["id"] == shared_moment["id"])
    assert exported_moment["data"]["attachment_ids"] == [safe_photo]
    exported_attachment_ids = {item["id"] for item in cg_export.json()["attachments"]}
    assert parent_labor_photo not in exported_attachment_ids
    assert demoted_labor_photo not in exported_attachment_ids
    assert safe_photo in exported_attachment_ids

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

@pytest.mark.parametrize("via_patch", [False, True])
async def test_link_resets_caregiver_cache_and_preserves_hidden_milestone_photo(fam, via_patch):
    child = await _create_child(fam)
    photo = await _upload_photo(fam)
    milestone = await _create_record(fam, "milestone", {"attachment_ids": [photo], "caregivers": True},
                                     child_id=child["id"])

    async def changes(**params):
        response = await fam.c.get(f"{API}/changes", headers=fam.hc, params=params)
        assert response.status_code == 200, response.text
        return next(page for page in response.json()["spaces"] if page["id"] == str(fam.family))

    before = await changes()
    data = {"birth_step": "check", "check": {}, "attachment_ids": [photo]}
    if via_patch:
        step = await _create_record(fam, "journal", {**data, "attachment_ids": []}, child_id=child["id"])
        linked = await fam.c.patch(f"{API}/records/{step['id']}", headers=fam.h,
                                   json={"revision": step["revision"], "data": data})
        assert linked.status_code == 200, linked.text
    else:
        await _create_record(fam, "journal", data, child_id=child["id"])
    after = await changes(cursor=json.dumps({before["id"]: before["cursor"]}),
                          access_version=json.dumps({before["id"]: before["access_version"]}))
    assert after["reset"] and after["access_version"] > before["access_version"]

    url = f"{API}/records/{milestone['id']}"
    for edit in ({"title": "Updated"}, {"data": {"attachment_ids": []}}):
        result = await fam.c.patch(url, headers=fam.hc, json={"revision": milestone["revision"], **edit})
        assert result.status_code == 200, result.text
        assert photo not in result.text
        milestone = (await fam.c.get(url, headers=fam.h)).json()
        assert milestone["data"]["attachment_ids"] == [photo]


async def test_sharing_a_moment_cannot_rekey_a_private_labor_file(fam):
    mine = recheck.records.headers(fam.personal, generation=1)
    photo = await thumbs.photo(fam, fam.personal)
    await _create_record(fam, "journal", {"birth_step": "check", "attachment_ids": [photo]}, headers=mine)
    moment = await _create_record(fam, "journal", {"moment": True, "attachment_ids": [photo]}, headers=mine)
    url = f"{API}/records/{moment['id']}"
    denied = await fam.c.post(url + "/move", headers=mine,
                              json={"revision": moment["revision"], "space_id": str(fam.family)})
    assert denied.status_code == 422 and "Birth day" in denied.text
    assert (await fam.c.get(url, headers=fam.ho)).status_code == 404
    assert (await fam.c.get(url, headers=mine)).json()["data"]["attachment_ids"] == [photo]
    # The moment itself can still be shared once the author removes the private file.
    edited = await fam.c.patch(url, headers=mine, json={"revision": moment["revision"],
                               "data": {"moment": True, "attachment_ids": []}})
    assert edited.status_code == 200, edited.text
    shared = await fam.c.post(url + "/move", headers=mine,
                              json={"revision": edited.json()["revision"], "space_id": str(fam.family)})
    assert shared.status_code == 200 and not shared.json()["data"]["attachment_ids"]
    assert (await fam.c.get(f"{API}/attachments/{photo}", headers=mine)).status_code == 200


async def test_just_me_cannot_split_a_labor_file_from_a_shown_moment(fam):
    photo = await _upload_photo(fam)
    step = await _create_record(fam, "journal", {"birth_step": "check", "attachment_ids": [photo]})
    moment = await _create_record(fam, "journal", {"moment": True, "caregivers": True, "attachment_ids": [photo]})
    for row in (step, moment):
        result = await fam.c.post(f"{API}/records/{row['id']}/move", headers=fam.h,
                                  json={"space_id": str(fam.personal), "revision": row["revision"]})
        assert result.status_code == 422 and "Birth day" in result.text
        assert (await fam.c.get(f"{API}/attachments/{photo}", headers=fam.hc)).status_code == 404
    edited = await fam.c.patch(f"{API}/records/{moment['id']}", headers=fam.h,
                               json={"revision": moment["revision"], "data": {"moment": True, "attachment_ids": []}})
    assert edited.status_code == 200, edited.text
    moved = await fam.c.post(f"{API}/records/{step['id']}/move", headers=fam.h,
                             json={"space_id": str(fam.personal), "revision": step["revision"]})
    assert moved.status_code == 200, moved.text
    assert moved.json()["data"]["attachment_ids"] == [photo]

"""Synthetic unit tests for pure Build 85 private create normalization (#1114). No database."""

from __future__ import annotations

from copy import deepcopy
from uuid import UUID

import pytest
from pydantic import ValidationError

from app.domains.baby.labor_build85_mapping import build85_create_request_hmac
from app.domains.baby.labor_build85_normalize import (
    Build85NormalizeRejected,
    build85_original_create_hmac,
    build85_private_step,
    normalize_build85_private_create,
)
from app.domains.baby.labor_wire import build_create_request_envelope

ACTOR = "app_user_parent_alpha"
FAMILY = UUID("11111111-1111-4111-8111-111111111111")
CHILD = UUID("33333333-3333-4333-8333-333333333333")
OTHER_CHILD = UUID("33333333-3333-4333-8333-333333333334")
RECORD = UUID("44444444-4444-4444-8444-444444444444")
FILE_A = UUID("55555555-5555-4555-8555-555555555555")
FILE_B = UUID("66666666-6666-4666-8666-666666666666")
PRIVATE_A = UUID("77777777-7777-4777-8777-777777777777")
PRIVATE_B = UUID("88888888-8888-4888-8888-888888888888")
VISIT = UUID("99999999-9999-4999-8999-999999999999")
KEY = b"k" * 32


def step_wire(step, title, data=None, body="", child_id=CHILD):
    """The shape of build 85's ``stepWrite`` once queued: no space_id on the wire."""
    defaults = {"birth_step": step}
    if step == "other" and title.strip().lower() == "water broke":
        defaults["water"] = {}
    if step == "check":
        defaults["check"] = {}
    if step == "sent_home":
        defaults["sent_home"] = {}
    return {
        "id": str(RECORD),
        "kind": "journal",
        "title": title,
        "body": body,
        "child_id": None if child_id is None else str(child_id),
        "occurred_at": "2026-12-13T14:30:00.000Z",
        "data": {**defaults, **(data or {})},
    }


def normalize(submitted, **overrides):
    options = {
        "actor_id": ACTOR, "family_space_id": FAMILY, "family_generation": 3, "key": KEY,
        "validated_child_id": CHILD, "private_assets": None,
    }
    return normalize_build85_private_create(submitted, **{**options, **overrides})


@pytest.mark.parametrize(("step", "title", "expected"), [
    ("check", "Check", "check"),
    ("labor", "Labor started", "labor"),
    ("other", "Epidural", "other"),
    ("other", "Water broke", "water"),
    ("sent_home", "Sent home", "sent_home"),
])
def test_private_steps_become_personal_records_with_the_same_id_time_and_details(step, title, expected):
    submitted = step_wire(step, title, body="Synthetic note")
    result = normalize(submitted)

    assert result.step == expected
    assert result.child_id == CHILD
    record = result.record
    assert record.id == RECORD
    assert record.kind == "journal"
    assert record.title == title
    assert record.body == "Synthetic note"
    assert record.occurred_at.isoformat() == "2026-12-13T14:30:00+00:00"
    assert record.child_id is None
    assert record.data["just_me"] is True
    assert record.data["birth_step"] == step
    assert record.data["attachment_ids"] == []


def test_nested_details_and_author_content_are_kept():
    submitted = step_wire("check", "Check", data={
        "check": {"dilation_cm": 3, "dilation_to_cm": 4, "effacement_pct": 60, "station": -1,
                  "weight": 150.5, "weight_unit": "lb"},
        "provenance": "clinician_instruction",
    })
    record = normalize(submitted).record
    assert record.data["check"] == {"dilation_cm": 3.0, "dilation_to_cm": 4.0, "effacement_pct": 60,
                                    "station": -1, "weight": 150.5, "weight_unit": "lb"}
    assert record.data["provenance"] == "clinician_instruction"

    sent = normalize(step_wire("sent_home", "Sent home", data={
        "sent_home": {"reasons": ["not_dilated_enough", "other"], "instructions": "  Come back at 5-1-1  "},
    })).record
    assert sent.data["sent_home"] == {"reasons": ["not_dilated_enough", "other"], "instructions": "Come back at 5-1-1"}

    water = normalize(step_wire("other", "Water broke", data={
        "water": {"amount": "trickle", "color": "clear"}, "false_alarm": True,
    })).record
    assert water.data["water"] == {"amount": "trickle", "color": "clear"}
    assert water.data["false_alarm"] is True


def test_a_logistics_step_carrying_water_is_a_private_water_event():
    result = normalize(step_wire("checked_in", "Checked in", data={"water": {"amount": "gush"}}))
    assert result.step == "water"
    assert result.record.data["just_me"] is True


LOGISTICS = [("left_home", "Left for the hospital"), ("checked_in", "Checked in"), ("admitted", "Staying (admitted)")]


@pytest.mark.parametrize(("step", "title"), LOGISTICS)
def test_bare_logistics_steps_are_not_normalized(step, title):
    with pytest.raises(Build85NormalizeRejected) as rejected:
        normalize(step_wire(step, title))
    assert rejected.value.reason == "not_private_step"


def test_non_step_and_non_journal_creates_are_not_normalized():
    assert build85_private_step("journal", "Note", {}, body="") is None
    assert build85_private_step("question", "Check", {"birth_step": "check"}, body="") is None
    plain = step_wire("check", "Check")
    plain["data"] = {}
    with pytest.raises(Build85NormalizeRejected) as rejected:
        normalize(plain)
    assert rejected.value.reason == "not_private_step"


def test_ungrouped_create_without_a_child_stays_ungrouped():
    result = normalize(step_wire("labor", "Labor started", child_id=None), validated_child_id=None)
    assert result.child_id is None
    assert result.record.child_id is None


@pytest.mark.parametrize(("submitted_child", "validated"), [
    (CHILD, OTHER_CHILD), (CHILD, None), (None, CHILD),
])
def test_a_child_other_than_the_validated_one_is_refused(submitted_child, validated):
    with pytest.raises(Build85NormalizeRejected) as rejected:
        normalize(step_wire("labor", "Labor started", child_id=submitted_child), validated_child_id=validated)
    assert rejected.value.reason == "child_mismatch"


@pytest.mark.parametrize("link", ["event_id", "own_event_id"])
def test_links_into_another_space_are_refused(link):
    with pytest.raises(Build85NormalizeRejected) as rejected:
        normalize(step_wire("check", "Check", data={link: str(VISIT)}))
    assert rejected.value.reason == "unsafe_reference"


def test_files_are_translated_to_their_private_copies_in_order():
    submitted = step_wire("check", "Check", data={"attachment_ids": [str(FILE_B), str(FILE_A)]})
    result = normalize(submitted, private_assets={FILE_A: PRIVATE_A, FILE_B: PRIVATE_B})
    assert result.record.data["attachment_ids"] == [str(PRIVATE_B), str(PRIVATE_A)]


@pytest.mark.parametrize("translations", [
    None,
    {FILE_A: PRIVATE_A},
    {FILE_A: PRIVATE_A, FILE_B: PRIVATE_B, PRIVATE_A: UUID(int=1)},
    {FILE_A: FILE_A, FILE_B: PRIVATE_B},
    {FILE_A: FILE_B, FILE_B: PRIVATE_B},
    {FILE_A: PRIVATE_A, FILE_B: PRIVATE_A},
    {FILE_A: str(PRIVATE_A), FILE_B: PRIVATE_B},
])
def test_files_without_one_safe_private_copy_each_are_refused(translations):
    submitted = step_wire("check", "Check", data={"attachment_ids": [str(FILE_A), str(FILE_B)]})
    with pytest.raises(Build85NormalizeRejected) as rejected:
        normalize(submitted, private_assets=translations)
    assert rejected.value.reason == "asset_translation"


def test_unused_translation_without_files_is_refused():
    with pytest.raises(Build85NormalizeRejected) as rejected:
        normalize(step_wire("labor", "Labor started"), private_assets={FILE_A: PRIVATE_A})
    assert rejected.value.reason == "asset_translation"


def test_request_hmac_binds_the_original_wire_before_normalization():
    submitted = step_wire("check", "Check", data={"attachment_ids": [str(FILE_A)], "check": {"dilation_cm": 2}})
    original = deepcopy(submitted)
    result = normalize(submitted, private_assets={FILE_A: PRIVATE_A})

    envelope = build_create_request_envelope(original, actor_id=ACTOR, space_id=FAMILY, generation=3)
    expected = build85_create_request_hmac(
        envelope, key=KEY, app_user_id=ACTOR, family_space_id=FAMILY, family_generation=3, record_id=RECORD)
    assert result.create_request_hmac == expected
    assert build85_original_create_hmac(
        original, actor_id=ACTOR, family_space_id=FAMILY, family_generation=3, key=KEY) == expected
    assert submitted == original
    # Same wire with another private copy keeps its fingerprint; a changed wire does not.
    assert normalize(submitted, private_assets={FILE_A: PRIVATE_B}).create_request_hmac == expected
    changed = deepcopy(submitted)
    changed["data"]["check"]["dilation_cm"] = 3
    assert normalize(changed, private_assets={FILE_A: PRIVATE_A}).create_request_hmac != expected
    assert normalize(submitted, private_assets={FILE_A: PRIVATE_A}, family_generation=4).create_request_hmac != expected


def test_wire_the_schema_refuses_is_still_refused():
    with_space = {**step_wire("check", "Check"), "space_id": str(FAMILY)}
    with pytest.raises(ValidationError):
        normalize(with_space)
    with pytest.raises(ValidationError):
        normalize(step_wire("labor", "Labor started", data={"check": {}}))
    with pytest.raises(ValueError):
        normalize({key: value for key, value in step_wire("check", "Check").items() if key != "id"})

@pytest.mark.parametrize(("step", "title"), LOGISTICS)
@pytest.mark.parametrize(("suffix", "body", "data"), [
    ("", "Private note", {}),
    (" with details", "", {}),
    ("", "", {"attachment_ids": [str(FILE_A)]}),
    ("", "", {"just_me": True}),
    ("", "", {"paste_origin": {"text": "note", "start": 0, "end": 4}}),
    ("", "", {"provenance": "clinician_instruction"}),
])
def test_mixed_logistics_create_is_personal(step, title, suffix, body, data):
    wire = step_wire(step, title + suffix, data=data, body=body)
    assets = {FILE_A: PRIVATE_A} if "attachment_ids" in data else {}
    result = normalize(wire, private_assets=assets)
    assert result.step == step and result.child_id == CHILD
    assert result.record.child_id is None and result.record.data["just_me"] is True
    assert result.record.title == title + suffix and result.record.body == body
    assert result.record.data["attachment_ids"] == [str(asset) for asset in assets.values()]


def test_null_water_does_not_change_bare_logistics_classification():
    wire = step_wire("checked_in", "Checked in", data={"water": None})
    assert build85_private_step("journal", wire["title"], wire["data"], body="") is None
    with pytest.raises(Build85NormalizeRejected) as rejected:
        normalize(wire)
    assert rejected.value.reason == "not_private_step"

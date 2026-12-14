"""Synthetic unit tests for the pure Build 85 shared-step edit split (#1114). No database."""

from __future__ import annotations

from uuid import UUID

import pytest

from app.domains.baby.labor_build85_delta import (
    Build85DeltaChange,
    Build85DeltaRejected,
    classify_build85_shared_step_edit,
)
from app.domains.baby.schemas import RecordCreate, RecordPatch

CHILD = UUID("33333333-3333-4333-8333-333333333333")
OTHER_CHILD = UUID("33333333-3333-4333-8333-333333333334")
RECORD = UUID("44444444-4444-4444-8444-444444444444")
OTHER_RECORD = UUID("44444444-4444-4444-8444-444444444445")
FILE_A = "55555555-5555-4555-8555-555555555555"
FILE_B = "66666666-6666-4666-8666-666666666666"
VISIT = "99999999-9999-4999-8999-999999999999"
AT = "2026-12-13T14:30:00Z"
LATER = "2026-12-13T15:05:00Z"
SHARED_WORDS = "Synthetic partner words"


def step(birth_step="checked_in", title="Checked in", body="", at=AT, record_id=RECORD, **data):
    return RecordCreate.model_validate({
        "id": str(record_id), "kind": "journal", "title": title, "body": body, "child_id": str(CHILD),
        "occurred_at": at, "data": {"birth_step": birth_step, **data},
    })


def full_form(record, *, revision=4, **changes):
    """What Build 85's Journal editor sends: every top-level field and the whole data object."""
    body = {"revision": revision, "title": record.title, "body": record.body, "child_id": str(CHILD),
            "occurred_at": record.occurred_at.isoformat(), "data": dict(record.data)}
    data = changes.pop("data", {})
    body.update(changes)
    body["data"].update(data)
    return RecordPatch.model_validate(body)


def split(shared, patch, acknowledged=None):
    return classify_build85_shared_step_edit(shared, acknowledged or shared, patch)


def refused(reason, shared, patch, acknowledged=None):
    with pytest.raises(Build85DeltaRejected) as caught:
        split(shared, patch, acknowledged)
    assert caught.value.reason == reason
    assert SHARED_WORDS not in str(caught.value) and "Synthetic" not in str(caught.value)


def test_resaving_the_same_form_changes_nothing():
    shared = step()
    assert split(shared, full_form(shared)).outcome == "unchanged"
    assert split(shared, RecordPatch(revision=4)).outcome == "unchanged"


def test_time_only_on_a_bare_milestone_is_shared_logistics():
    shared = step()
    delta = split(shared, full_form(shared, occurred_at=LATER))
    assert (delta.outcome, delta.changes) == ("logistics", ())
    assert delta.logistics == {"occurred_at": "2026-12-13T15:05:00Z"}


def test_moving_between_bare_milestones_is_shared_logistics():
    shared = step("left_home", "Left for the hospital")
    delta = split(shared, full_form(shared, title="Checked in", data={"birth_step": "checked_in"}))
    assert delta.outcome == "logistics"
    assert delta.logistics == {"title": "Checked in", "birth_step": "checked_in"}


def test_a_step_change_that_is_not_bare_is_refused():
    shared = step("left_home", "Left for the hospital")
    refused("step_changed", shared, full_form(shared, title="A check", data={"birth_step": "check", "check": {}}))
    refused("step_changed", shared, full_form(shared, title="Checked in", body="Synthetic note",
                                              data={"birth_step": "checked_in"}))
    # A standard label that belongs to a different milestone is a custom title, not a bare step.
    refused("step_changed", shared, full_form(shared, data={"birth_step": "checked_in"}))


def test_initial_note_on_a_bare_milestone_is_only_the_note():
    shared = step()
    delta = split(shared, full_form(shared, body="Synthetic note"))
    assert delta.outcome == "private" and delta.logistics == {}
    assert delta.changes == (Build85DeltaChange(("body",), "set", "Synthetic note"),)


def test_a_mixed_save_keeps_its_time_private_too():
    shared = step()
    delta = split(shared, full_form(shared, body="Synthetic note", occurred_at=LATER))
    assert delta.outcome == "private" and delta.logistics == {}
    assert set(delta.changes) == {Build85DeltaChange(("body",), "set", "Synthetic note"),
                                  Build85DeltaChange(("occurred_at",), "set", "2026-12-13T15:05:00Z")}


def test_second_cumulative_save_never_recaptures_acknowledged_values():
    shared = step()
    acknowledged = step(body="Synthetic note")
    delta = split(shared, full_form(acknowledged, title="Checked in, synthetic room", data={"water": {"amount": "gush"}}),
                  acknowledged)
    assert delta.outcome == "private"
    assert delta.changes == (
        Build85DeltaChange(("data", "water"), "set", {}),
        Build85DeltaChange(("data", "water", "amount"), "set", "gush"),
        Build85DeltaChange(("title",), "set", "Checked in, synthetic room"),
    )
    longer = split(shared, full_form(acknowledged, body="Synthetic note, then more"), acknowledged)
    assert longer.changes == (Build85DeltaChange(("body",), "set", "Synthetic note, then more"),)


def test_a_privately_kept_time_stays_private():
    shared = step()
    acknowledged = step(at=LATER, body="Synthetic note")
    delta = split(shared, full_form(acknowledged, occurred_at="2026-12-13T15:20:00Z"), acknowledged)
    assert delta.outcome == "private"
    assert delta.changes == (Build85DeltaChange(("occurred_at",), "set", "2026-12-13T15:20:00Z"),)
    # Back to the shared time drops the private one without copying it.
    back = split(shared, full_form(acknowledged, occurred_at=AT), acknowledged)
    assert back.changes == (Build85DeltaChange(("occurred_at",), "revert"),)


def test_unchanged_shared_clinical_detail_is_not_copied():
    shared = step("check", "Check", check={"dilation_cm": 3, "station": -1, "weight": 150, "weight_unit": "lb"})
    delta = split(shared, full_form(shared, data={"check": {"dilation_cm": 3, "station": 0, "weight": 150,
                                                             "weight_unit": "lb"}}))
    assert delta.outcome == "private"
    assert delta.changes == (Build85DeltaChange(("data", "check", "station"), "set", 0),)


def test_time_on_a_shared_clinical_step_stays_private():
    shared = step("check", "Check", check={"dilation_cm": 3})
    delta = split(shared, full_form(shared, occurred_at=LATER))
    assert delta.outcome == "private"
    assert delta.changes == (Build85DeltaChange(("occurred_at",), "set", "2026-12-13T15:05:00Z"),)


def test_nested_removals_follow_patch_semantics():
    shared = step("check", "Check", check={"dilation_cm": 3, "station": -1})
    # A sent nested object replaces the old one whole, so a leaf left out of it is cleared.
    assert split(shared, full_form(shared, data={"check": {"dilation_cm": 3}})).changes == (
        Build85DeltaChange(("data", "check", "station"), "clear"),)
    assert split(shared, full_form(shared, data={"check": None})).changes == (
        Build85DeltaChange(("data", "check"), "clear"),)
    # A journal addition left out of data, or data left out, keeps its value.
    omitted = full_form(shared)
    omitted.data.pop("check")
    assert split(shared, omitted).outcome == "unchanged"
    assert split(shared, RecordPatch(revision=4, body="Synthetic note")).changes == (
        Build85DeltaChange(("body",), "set", "Synthetic note"),)


def test_reverting_an_overlay_value_carries_no_shared_value():
    shared = step("check", "Check", check={"dilation_cm": 3, "station": -1})
    acknowledged = step("check", "Check", check={"dilation_cm": 3, "station": 0})
    delta = split(shared, full_form(acknowledged, data={"check": {"dilation_cm": 3, "station": -1}}), acknowledged)
    assert delta.changes == (Build85DeltaChange(("data", "check", "station"), "revert"),)


def test_a_reappearing_container_reverts_shared_leaves_and_sets_new_ones():
    shared = step(water={"amount": "gush"})
    acknowledged = step()
    delta = split(shared, full_form(acknowledged, data={"water": {"amount": "gush", "color": "pink"}}), acknowledged)
    assert set(delta.changes) == {Build85DeltaChange(("data", "water"), "revert"),
                                  Build85DeltaChange(("data", "water", "amount"), "revert"),
                                  Build85DeltaChange(("data", "water", "color"), "set", "pink")}


def test_media_changes_name_single_files():
    shared = step(attachment_ids=[FILE_A])
    assert split(shared, full_form(shared, data={"attachment_ids": [FILE_A, FILE_B]})).changes == (
        Build85DeltaChange(("data", "attachment_ids"), "add", FILE_B),)
    # Generic journal PATCH: data sent without a file list takes every file off.
    without = full_form(shared)
    without.data.pop("attachment_ids")
    assert split(shared, without).changes == (Build85DeltaChange(("data", "attachment_ids"), "remove", FILE_A),)
    assert split(shared, full_form(shared, data={"attachment_ids": [FILE_A]})).outcome == "unchanged"
    hidden = step(attachment_ids=[])
    assert split(shared, full_form(hidden, data={"attachment_ids": [FILE_A]}), hidden).changes == (
        Build85DeltaChange(("data", "attachment_ids"), "revert", FILE_A),)


def test_sent_home_reasons_and_instructions():
    shared = step("sent_home", "Sent home", sent_home={"reasons": ["not_dilated_enough"]})
    delta = split(shared, full_form(shared, data={"sent_home": {
        "reasons": ["not_dilated_enough", "contractions_slowed"], "instructions": "Synthetic instructions"}}))
    assert set(delta.changes) == {
        Build85DeltaChange(("data", "sent_home", "reasons"), "add", "contractions_slowed"),
        Build85DeltaChange(("data", "sent_home", "instructions"), "set", "Synthetic instructions"),
    }


def test_editing_shared_words_is_refused_without_echoing_them():
    sent_home = step("sent_home", "Sent home", sent_home={"instructions": SHARED_WORDS})
    refused("shared_text_edit", sent_home, full_form(sent_home, data={"sent_home": {"instructions": SHARED_WORDS + "!"}}))
    assert split(sent_home, full_form(sent_home, data={"sent_home": {}})).changes == (
        Build85DeltaChange(("data", "sent_home", "instructions"), "clear"),)
    noted = step(body=SHARED_WORDS)
    refused("shared_text_edit", noted, full_form(noted, body=SHARED_WORDS + " and mine"))
    assert split(noted, full_form(noted, body="  ")).changes == (Build85DeltaChange(("body",), "clear"),)
    titled = step("other", SHARED_WORDS)
    refused("shared_text_edit", titled, full_form(titled, title="Synthetic retitle"))


def test_provenance_is_a_private_change():
    shared = step()
    assert split(shared, full_form(shared, data={"provenance": "clinician_instruction"})).changes == (
        Build85DeltaChange(("data", "provenance"), "set", "clinician_instruction"),)


@pytest.mark.parametrize(("change", "reason"), [
    ({"child_id": str(OTHER_CHILD)}, "child_changed"),
    ({"child_id": None}, "child_changed"),
    ({"data": {"just_me": True}}, "audience_changed"),
    ({"data": {"event_id": VISIT}}, "unsafe_reference"),
])
def test_structural_changes_are_refused(change, reason):
    shared = step()
    refused(reason, shared, full_form(shared, **change))


@pytest.mark.parametrize("patch", [
    {"revision": 4, "title": None},
    {"revision": 4, "data": {"birth_step": "checked_in", "check": {"dilation_cm": 3}}},
    {"revision": 4, "data": None},
    {"revision": 4, "body": None},
])
def test_invalid_edits_are_refused_without_content(patch):
    refused("invalid", step(), RecordPatch.model_validate(patch))


def test_baseline_must_match_the_shared_step():
    shared = step()
    refused("baseline_mismatch", shared, full_form(shared), step(record_id=OTHER_RECORD))
    refused("baseline_mismatch", shared, full_form(shared), step("admitted", "Staying (admitted)"))
    refused("baseline_mismatch", shared, full_form(shared), step(event_id=VISIT))
    plain = RecordCreate.model_validate({"kind": "journal", "title": "Synthetic", "occurred_at": AT, "data": {}})
    refused("not_shared_step", plain, RecordPatch(revision=4), plain)


def test_canonical_is_stable_and_content_free_for_reverts():
    shared = step("check", "Check", check={"dilation_cm": 3, "station": -1})
    acknowledged = step("check", "Check", body="Synthetic note", check={"dilation_cm": 3, "station": 0})
    patch = full_form(acknowledged, body="", data={"check": {"dilation_cm": 3, "station": -1}})
    first, second = split(shared, patch, acknowledged), split(shared, patch, acknowledged)
    assert first.canonical() == second.canonical() == [[["body"], "revert", None],
                                                       [["data", "check", "station"], "revert", None]]


def test_restoring_part_of_a_hidden_check_does_not_restore_omitted_readings():
    shared = step("check", "Check", check={"dilation_cm": 3, "station": -1})
    hidden = step("check", "Check")
    delta = split(shared, full_form(hidden, data={"check": {"dilation_cm": 3}}), hidden)
    assert delta.outcome == "private"
    assert Build85DeltaChange(("data", "check", "station"), "clear") in delta.changes


@pytest.mark.parametrize(("kind", "label"), [
    ("check", "Check"), ("sent_home", "Sent home"), ("labor", "Labor started"),
    ("other", "Water broke"), ("other", "Epidural"), ("other", "Pushing started"), ("other", "Going home"),
])
def test_custom_replacement_of_standard_step_label_is_private(kind, label):
    shared = step(kind, label)
    delta = split(shared, full_form(shared, title="Synthetic update"))
    assert delta.outcome == "private"
    assert delta.changes == (Build85DeltaChange(("title",), "set", "Synthetic update"),)


def test_restoring_a_hidden_sent_home_does_not_restore_shared_reasons():
    shared = step("sent_home", "Sent home", sent_home={"reasons": ["not_dilated_enough"]})
    hidden = step("sent_home", "Sent home")
    delta = split(shared, full_form(hidden, data={"sent_home": {"reasons": ["contractions_slowed"]}}), hidden)
    assert Build85DeltaChange(("data", "sent_home", "reasons"), "remove", "not_dilated_enough") in delta.changes
    assert Build85DeltaChange(("data", "sent_home", "reasons"), "add", "contractions_slowed") in delta.changes


def test_later_time_edit_on_a_private_addition_never_changes_shared_time():
    shared = step()
    view = step(body="Synthetic note")
    delta = split(shared, full_form(view, occurred_at="2026-12-14T13:00:00Z"), view)
    assert delta.outcome == "private" and not delta.logistics
    assert [change.path for change in delta.changes] == [("occurred_at",)]


def test_file_order_and_duplicates_cannot_create_empty_or_duplicate_private_changes():
    shared = step(attachment_ids=[FILE_A, FILE_B])
    assert split(shared, full_form(shared, data={"attachment_ids": [FILE_B, FILE_A, FILE_A]})).outcome == "unchanged"
    bare = step()
    assert split(bare, full_form(bare, data={"attachment_ids": [FILE_B, FILE_B]})).changes == (
        Build85DeltaChange(("data", "attachment_ids"), "add", FILE_B),)


def test_a_personal_original_is_not_a_shared_baseline():
    personal = step(just_me=True)
    refused("not_shared_step", personal, full_form(personal))

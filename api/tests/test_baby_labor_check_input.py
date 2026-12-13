"""Synthetic unit tests for pure private Check create input validation and fingerprint (#1114). No database."""

from __future__ import annotations

from copy import deepcopy
from uuid import UUID

import pytest
from pydantic import ValidationError

from app.domains.baby.labor_build85_normalize import build85_original_create_hmac
from app.domains.baby.labor_check_input import (
    LaborCheckInputRejected,
    labor_check_create_fingerprint,
    parse_labor_check_create,
)
from app.domains.baby.labor_storage import request_fingerprint
from app.domains.baby.labor_wire import build_create_request_envelope

ACTOR = "app_user_parent_alpha"
OTHER_ACTOR = "app_user_parent_beta"
PERSONAL = UUID("22222222-2222-4222-8222-222222222222")
FAMILY = UUID("11111111-1111-4111-8111-111111111111")
CHILD = UUID("33333333-3333-4333-8333-333333333333")
RECORD = UUID("44444444-4444-4444-8444-444444444444")
OPERATION = UUID("55555555-5555-4555-8555-555555555555")
FILE = UUID("66666666-6666-4666-8666-666666666666")
VISIT = UUID("99999999-9999-4999-8999-999999999999")
KEY = b"k" * 32


def request(record=None, association=None, operation_id=str(OPERATION), event_timezone="Pacific/Guam"):
    return {
        "operation_id": operation_id,
        "event_timezone": event_timezone,
        "record": {
            "id": str(RECORD),
            "kind": "journal",
            "title": "Check",
            "body": "",
            "occurred_at": "2026-12-13T14:30:00.000Z",
            "data": {"birth_step": "check", "check": {"dilation_cm": 4, "dilation_to_cm": 5}},
            **(record or {}),
        },
        "association": {
            "child_id": str(CHILD),
            "child_space_id": str(FAMILY),
            "child_generation": 3,
            "visit_id": str(VISIT),
            "phase": "pre_delivery",
            "time_precision": "exact",
            **(association or {}),
        },
    }


def parse(submitted, **overrides):
    args = {"actor_id": ACTOR, "personal_space_id": PERSONAL, "personal_generation": 2, "key": KEY, **overrides}
    return parse_labor_check_create(submitted, **args)


def fingerprint(submitted, **overrides):
    args = {"actor_id": ACTOR, "personal_space_id": PERSONAL, "personal_generation": 2, "key": KEY, **overrides}
    return labor_check_create_fingerprint(submitted, **args)


def with_data(**data):
    return {"data": {"birth_step": "check", "check": {}, **data}}


def test_parses_personal_original_and_separate_association():
    parsed = parse(request())

    assert parsed.operation_id == str(OPERATION)
    assert parsed.record.id == RECORD
    assert parsed.record.child_id is None
    assert parsed.record.data == {
        "birth_step": "check", "check": {"dilation_cm": 4.0, "dilation_to_cm": 5.0},
        "just_me": True, "attachment_ids": [], "provenance": "caregiver_observation",
    }
    assert parsed.association.child_id == CHILD
    assert parsed.association.child_space_id == FAMILY
    assert parsed.association.child_generation == 3
    assert parsed.association.visit_id == VISIT
    assert (parsed.association.phase, parsed.association.time_precision) == ("pre_delivery", "exact")
    assert len(parsed.request_fingerprint) == 64
    assert parsed.request_fingerprint == fingerprint(request())


def test_visit_is_optional_and_never_guessed():
    submitted = request()
    del submitted["association"]["visit_id"]
    assert parse(submitted).association.visit_id is None
    assert parse(request(association={"visit_id": None})).association.visit_id is None


def test_known_fields_only_and_explicit_private_flag_and_source_are_kept():
    parsed = parse(request(record=with_data(just_me=True, provenance="clinician_instruction")))
    assert parsed.record.data["check"] == {}
    assert parsed.record.data["just_me"] is True
    assert parsed.record.data["provenance"] == "clinician_instruction"


@pytest.mark.parametrize("missing", ["phase", "time_precision", "child_id", "child_space_id", "child_generation"])
def test_association_values_are_required(missing):
    submitted = request()
    del submitted["association"][missing]
    with pytest.raises(ValidationError):
        parse(submitted)


@pytest.mark.parametrize("association", [
    {"phase": "active"},
    {"time_precision": "about"},
])
def test_unknown_phase_or_precision_is_refused(association):
    with pytest.raises(LaborCheckInputRejected) as raised:
        parse(request(association=association))
    assert raised.value.reason == "malformed"


@pytest.mark.parametrize("association", [
    {"child_generation": True},
    {"child_generation": "3"},
    {"child_generation": 0},
    {"child_id": "not-a-uuid"},
    {"audience": "parents"},
])
def test_association_is_strict(association):
    with pytest.raises(ValidationError):
        parse(request(association=association))


@pytest.mark.parametrize("operation_id", [None, "legacy:v1:create:x:base0", "", 7])
def test_operation_id_must_be_explicit_uuid(operation_id):
    with pytest.raises(ValidationError):
        parse(request(operation_id=operation_id))


@pytest.mark.parametrize("missing", ["id", "kind", "title", "occurred_at", "data"])
def test_record_fields_are_required(missing):
    submitted = request()
    del submitted["record"][missing]
    with pytest.raises(LaborCheckInputRejected) as raised:
        parse(submitted)
    assert raised.value.reason == "malformed"


@pytest.mark.parametrize(("submitted", "reason"), [
    ({"operation_id": str(OPERATION), "record": {}}, "malformed"),
    ({**request(), "space_id": str(FAMILY)}, "malformed"),
    (request(record={"space_id": str(FAMILY)}), "malformed"),
    (request(record={"child_id": str(CHILD)}), "unsafe_reference"),
    (request(record=with_data(event_id=str(VISIT))), "unsafe_reference"),
    (request(record=with_data(own_event_id=str(VISIT))), "unsafe_reference"),
    (request(record=with_data(attachment_ids=[str(FILE)])), "files"),
    (request(record=with_data(just_me=False)), "sharing"),
    (request(record=with_data(caregivers=True)), "unsupported_detail"),
    (request(record=with_data(water={})), "unsupported_detail"),
    (request(record=with_data(false_alarm=True)), "unsupported_detail"),
    (request(record=with_data(paste_origin="share")), "unsupported_detail"),
    (request(record={"kind": "question"}), "not_check"),
    (request(record={"data": {"birth_step": "sent_home", "sent_home": {}}}), "not_check"),
    (request(record={"data": {"birth_step": "check"}}), "not_check"),
    (request(record={"data": []}), "malformed"),
    (request(association={"visit_id": str(RECORD)}), "unsafe_reference"),
])
def test_unsafe_or_unsupported_requests_are_refused(submitted, reason):
    with pytest.raises(LaborCheckInputRejected) as raised:
        parse(submitted)
    assert raised.value.reason == reason


def test_null_links_are_treated_as_absent():
    parsed = parse(request(record={"child_id": None, **with_data(event_id=None, own_event_id=None)}))
    assert parsed.record.child_id is None
    assert "event_id" not in parsed.record.data


@pytest.mark.parametrize("check", [{"dilation_cm": 4.2}, {"weight": 150}, {"station": "1"}])
def test_check_details_reuse_existing_validators(check):
    with pytest.raises(ValidationError):
        parse(request(record=with_data(check=check)))


def test_parse_does_not_mutate_the_request():
    submitted = request()
    original = deepcopy(submitted)
    parse(submitted)
    assert submitted == original


@pytest.mark.parametrize("personal_generation", [0, True, "2"])
def test_caller_must_pass_live_personal_generation(personal_generation):
    with pytest.raises(ValueError):
        parse(request(), personal_generation=personal_generation)


def test_fingerprint_needs_a_key():
    with pytest.raises(ValueError):
        parse(request(), key=b"")


def test_fingerprint_is_stable_for_an_identical_retry():
    assert parse(request()).request_fingerprint == parse(deepcopy(request())).request_fingerprint


@pytest.mark.parametrize("changed", [
    {"record": {"title": "Check 2"}},
    {"record": {"body": "note"}},
    {"record": {"occurred_at": "2026-12-13T14:31:00.000Z"}},
    {"record": with_data()},
    {"association": {"visit_id": None}},
    {"association": {"phase": "delivery"}},
    {"association": {"time_precision": "approximate"}},
    {"association": {"child_generation": 4}},
    {"operation_id": "55555555-5555-4555-8555-555555555556"},
])
def test_any_changed_field_changes_the_fingerprint(changed):
    assert parse(request(**changed)).request_fingerprint != parse(request()).request_fingerprint


@pytest.mark.parametrize("scope", [
    {"actor_id": OTHER_ACTOR},
    {"personal_space_id": FAMILY},
    {"personal_generation": 3},
    {"key": b"j" * 32},
])
def test_fingerprint_binds_actor_personal_space_generation_and_key(scope):
    assert parse(request(), **scope).request_fingerprint != parse(request()).request_fingerprint


def test_fingerprint_keeps_omitted_null_and_explicit_values_distinct():
    explicit_private = request(record=with_data(just_me=True))
    omitted_private = request(record=with_data())
    assert parse(explicit_private).record == parse(omitted_private).record
    assert parse(explicit_private).request_fingerprint != parse(omitted_private).request_fingerprint

    omitted_body = request()
    del omitted_body["record"]["body"]
    assert parse(omitted_body).record == parse(request()).record
    assert parse(omitted_body).request_fingerprint != parse(request()).request_fingerprint

    null_child = request(record={"child_id": None})
    assert parse(null_child).record == parse(request()).record
    assert parse(null_child).request_fingerprint != parse(request()).request_fingerprint

    omitted_visit = request()
    del omitted_visit["association"]["visit_id"]
    assert parse(omitted_visit).association == parse(request(association={"visit_id": None})).association
    assert (parse(omitted_visit).request_fingerprint
            != parse(request(association={"visit_id": None})).request_fingerprint)


def test_fingerprint_is_distinct_from_legacy_and_generic_fingerprints():
    submitted = request()
    ours = parse(submitted).request_fingerprint
    record = submitted["record"]
    envelope = build_create_request_envelope(record, actor_id=ACTOR, space_id=PERSONAL, generation=2)
    assert ours != request_fingerprint(envelope, key=KEY, space_id=PERSONAL)
    legacy = build85_original_create_hmac(
        {**record, "child_id": str(CHILD)}, actor_id=ACTOR, family_space_id=PERSONAL, family_generation=2, key=KEY)
    assert ours != legacy
    legacy_record_only = build85_original_create_hmac(
        record, actor_id=ACTOR, family_space_id=PERSONAL, family_generation=2, key=KEY)
    assert ours != legacy_record_only


def test_fingerprint_never_contains_request_content():
    parsed = parse(request(record={"body": "private synthetic note"}))
    assert "private" not in parsed.request_fingerprint
    assert set(parsed.request_fingerprint) <= set("0123456789abcdef")


@pytest.mark.parametrize("precision", ["range", "unknown"])
def test_single_timestamp_cannot_represent_a_range_or_date_only(precision):
    with pytest.raises(LaborCheckInputRejected) as error:
        parse(request(association={"time_precision": precision}))
    assert error.value.reason == "malformed"


@pytest.mark.parametrize("field", ["title", "body"])
def test_rejects_nul_before_storing_journal_text(field):
    with pytest.raises(LaborCheckInputRejected) as error:
        parse(request(record={field: "synthetic\x00continued"}))
    assert error.value.reason == "malformed"
    assert "synthetic" not in str(error.value)


@pytest.mark.parametrize("precision", ["exact", "approximate"])
def test_event_timezone_preserves_midnight_and_binds_same_offset_retries(precision):
    submitted = request(association={"time_precision": precision})
    parsed = parse(submitted)
    assert parsed.event_timezone == "Pacific/Guam"
    assert parsed.record.occurred_at.isoformat() == "2026-12-14T00:30:00+10:00"
    assert parsed.association.time_precision == precision
    assert "event_timezone" not in parsed.record.data
    other = parse({**submitted, "event_timezone": "Australia/Brisbane"})
    assert other.record.occurred_at == parsed.record.occurred_at
    assert other.request_fingerprint != parsed.request_fingerprint


def test_event_timezone_is_never_defaulted():
    submitted = request()
    del submitted["event_timezone"]
    with pytest.raises(LaborCheckInputRejected):
        parse(submitted)


@pytest.mark.parametrize("zone", [None, "", "+10:00", "Not/AZone", "localtime", "posix/UTC", "Pacific/Guam" + "x" * 80])
def test_invalid_event_timezone_is_refused(zone):
    with pytest.raises(ValidationError):
        parse(request(event_timezone=zone))

"""Synthetic unit tests for Håfa Baby labor pre-normalization wire envelopes,
legacy operation IDs, and fail-closed HMAC key configuration (#1114).
"""

from __future__ import annotations

import base64
from copy import deepcopy
from datetime import UTC, datetime, timedelta, timezone
from uuid import UUID

import pytest
from pydantic import SecretStr

from app.config import Settings
from app.domains.baby.labor_wire import (
    LABOR_HMAC_KEY_BYTES,
    MAX_OPERATION_ID_LENGTH,
    WIRE_ENVELOPE_VERSION,
    LaborHmacKeyError,
    build_create_request_envelope,
    build_delete_request_envelope,
    build_patch_request_envelope,
    canonical_envelope_json,
    decode_labor_hmac_key,
    labor_hmac_key_from_settings,
    labor_writes_enabled,
    legacy_operation_id,
)
from app.domains.baby.schemas import RecordCreate, RecordPatch

SYNTHETIC_ACTOR = "app_user_parent_alpha"
SYNTHETIC_FAMILY_SPACE = UUID("11111111-1111-4111-8111-111111111111")
SYNTHETIC_PERSONAL_SPACE = UUID("22222222-2222-4222-8222-222222222222")
SYNTHETIC_CHILD = UUID("33333333-3333-4333-8333-333333333333")
SYNTHETIC_RECORD = UUID("44444444-4444-4444-8444-444444444444")
SYNTHETIC_FILE_A = UUID("55555555-5555-4555-8555-555555555555")
SYNTHETIC_FILE_B = UUID("66666666-6666-4666-8666-666666666666")
SYNTHETIC_TIME = datetime(2026, 12, 13, 14, 30, 0, tzinfo=UTC)


def _make_settings(**overrides) -> Settings:
    base = {
        "database_url": "postgresql://postgres:postgres@localhost:5432/hafa_recipes_test",
        "database_use_ssl": False,
        "openai_api_key": "test-openai-key",
        "environment": "test",
    }
    base.update(overrides)
    return Settings(_env_file=None, **base)


def _sample_create(**overrides) -> dict:
    payload = {
        "id": SYNTHETIC_RECORD,
        "kind": "journal",
        "title": "Check",
        "body": "Synthetic triage check note",
        "child_id": SYNTHETIC_CHILD,
        "occurred_at": SYNTHETIC_TIME,
        "data": {
            "birth_step": "check",
            "check": {
                "dilation_cm": 3.5,
                "dilation_to_cm": 4.0,
                "effacement_pct": 60,
                "station": -1,
            },
            "attachment_ids": [SYNTHETIC_FILE_A],
        },
    }
    payload.update(overrides)
    return payload


def test_create_envelope_preserves_pre_normalization_wire_meaning():
    create_body = _sample_create()
    envelope = build_create_request_envelope(
        create_body,
        actor_id=SYNTHETIC_ACTOR,
        space_id=SYNTHETIC_FAMILY_SPACE,
        generation=4,
    )

    assert envelope["version"] == WIRE_ENVELOPE_VERSION
    assert envelope["operation"] == "create"
    assert envelope["record_id"] == str(SYNTHETIC_RECORD)
    assert envelope["actor_id"] == SYNTHETIC_ACTOR
    assert envelope["space_id"] == str(SYNTHETIC_FAMILY_SPACE)
    assert envelope["generation"] == 4
    assert envelope["kind"] == "journal"
    assert envelope["expected_revision"] is None
    assert envelope["fields"]["title"] == "Check"
    assert envelope["fields"]["body"] == "Synthetic triage check note"
    assert envelope["fields"]["child_id"] == str(SYNTHETIC_CHILD)
    assert envelope["fields"]["occurred_at"] == "2026-12-13T14:30:00Z"
    assert envelope["fields"]["data"]["birth_step"] == "check"
    assert envelope["fields"]["data"]["attachment_ids"] == [str(SYNTHETIC_FILE_A)]
    assert envelope["fields"]["data"]["check"]["dilation_cm"] == 3.5

    # Changing original space (e.g. family vs personal) must produce a different envelope.
    personal_envelope = build_create_request_envelope(
        create_body,
        actor_id=SYNTHETIC_ACTOR,
        space_id=SYNTHETIC_PERSONAL_SPACE,
        generation=4,
    )
    assert personal_envelope != envelope
    assert canonical_envelope_json(personal_envelope) != canonical_envelope_json(envelope)


def test_create_fingerprint_preserves_nested_nulls_and_false_without_server_defaults():
    def envelope(payload):
        return build_create_request_envelope(
            payload, actor_id=SYNTHETIC_ACTOR, space_id=SYNTHETIC_FAMILY_SPACE, generation=4,
        )

    omitted = _sample_create(data={"birth_step": "check", "check": {}})
    explicit = _sample_create(data={"birth_step": "check", "check": {"effacement_pct": None}})
    assert RecordCreate.model_validate(omitted).data == RecordCreate.model_validate(explicit).data
    assert envelope(omitted) != envelope(explicit)
    raw = _sample_create(data={"birth_step": "check", "just_me": False})
    assert envelope(raw)["fields"]["data"] == {"birth_step": "check", "just_me": False}
    assert envelope(raw) == envelope(dict(reversed(list(raw.items()))))
    del raw["id"]
    with pytest.raises(ValueError, match="stable id"):
        envelope(raw)


def test_patch_envelope_distinguishes_omitted_vs_explicit_null_top_level_and_nested():
    omitted_child = RecordPatch.model_validate({"revision": 2, "title": "Updated check"})
    null_child = RecordPatch.model_validate(
        {"revision": 2, "title": "Updated check", "child_id": None}
    )

    env_omitted = build_patch_request_envelope(
        omitted_child,
        record_id=SYNTHETIC_RECORD,
        actor_id=SYNTHETIC_ACTOR,
        space_id=SYNTHETIC_FAMILY_SPACE,
        generation=4,
        kind="journal",
    )
    env_null = build_patch_request_envelope(
        null_child,
        record_id=SYNTHETIC_RECORD,
        actor_id=SYNTHETIC_ACTOR,
        space_id=SYNTHETIC_FAMILY_SPACE,
        generation=4,
        kind="journal",
    )

    assert "child_id" not in env_omitted["fields"]
    assert "child_id" in env_null["fields"]
    assert env_null["fields"]["child_id"] is None
    assert canonical_envelope_json(env_omitted) != canonical_envelope_json(env_null)

    # Top-level data omitted vs data: None vs data: {}
    patch_data_omitted = RecordPatch.model_validate({"revision": 2})
    patch_data_null = RecordPatch.model_validate({"revision": 2, "data": None})
    patch_data_empty = RecordPatch.model_validate({"revision": 2, "data": {}})

    envs = [
        canonical_envelope_json(
            build_patch_request_envelope(
                patch,
                record_id=SYNTHETIC_RECORD,
                actor_id=SYNTHETIC_ACTOR,
                space_id=SYNTHETIC_FAMILY_SPACE,
                generation=4,
                kind="journal",
            )
        )
        for patch in (patch_data_omitted, patch_data_null, patch_data_empty)
    ]
    assert len(set(envs)) == 3

    # Nested data omitted key vs explicit null key inside check and sent_home.
    patch_nested_omitted = RecordPatch.model_validate(
        {
            "revision": 2,
            "data": {"birth_step": "check", "check": {"dilation_cm": 4}},
        }
    )
    patch_nested_null = RecordPatch.model_validate(
        {
            "revision": 2,
            "data": {
                "birth_step": "check",
                "check": {"dilation_cm": 4, "effacement_pct": None},
            },
        }
    )
    env_nested_omitted = build_patch_request_envelope(
        patch_nested_omitted,
        record_id=SYNTHETIC_RECORD,
        actor_id=SYNTHETIC_ACTOR,
        space_id=SYNTHETIC_FAMILY_SPACE,
        generation=4,
        kind="journal",
    )
    env_nested_null = build_patch_request_envelope(
        patch_nested_null,
        record_id=SYNTHETIC_RECORD,
        actor_id=SYNTHETIC_ACTOR,
        space_id=SYNTHETIC_FAMILY_SPACE,
        generation=4,
        kind="journal",
    )
    assert "effacement_pct" not in env_nested_omitted["fields"]["data"]["check"]
    assert env_nested_null["fields"]["data"]["check"]["effacement_pct"] is None
    assert canonical_envelope_json(env_nested_omitted) != canonical_envelope_json(env_nested_null)


def test_delete_envelope_preserves_wire_fields():
    envelope = build_delete_request_envelope(
        record_id=SYNTHETIC_RECORD,
        expected_revision=3,
        actor_id=SYNTHETIC_ACTOR,
        space_id=SYNTHETIC_FAMILY_SPACE,
        generation=4,
        kind="journal",
    )

    assert envelope == {
        "actor_id": SYNTHETIC_ACTOR,
        "expected_revision": 3,
        "fields": {},
        "generation": 4,
        "kind": "journal",
        "operation": "delete",
        "record_id": str(SYNTHETIC_RECORD),
        "space_id": str(SYNTHETIC_FAMILY_SPACE),
        "version": WIRE_ENVELOPE_VERSION,
    }


def test_legacy_operation_ids_cover_queued_revision_chain_and_stay_content_free():
    op_create = legacy_operation_id("create", record_id=SYNTHETIC_RECORD)
    op_patch_r1 = legacy_operation_id("update", record_id=SYNTHETIC_RECORD, base_revision=1)
    op_patch_r2 = legacy_operation_id("update", record_id=SYNTHETIC_RECORD, base_revision=2)
    op_delete_r1 = legacy_operation_id("delete", record_id=SYNTHETIC_RECORD, base_revision=1)
    op_delete_r3 = legacy_operation_id("delete", record_id=SYNTHETIC_RECORD, base_revision=3)

    all_ops = [op_create, op_patch_r1, op_patch_r2, op_delete_r1, op_delete_r3]
    assert len(set(all_ops)) == len(all_ops)
    for token in all_ops:
        assert 1 <= len(token) <= MAX_OPERATION_ID_LENGTH
        assert token == token.strip()
        assert str(SYNTHETIC_RECORD) in token
        # Content-free: no actor, title, body, or space details baked in.
        assert SYNTHETIC_ACTOR not in token

    # Deterministic across repeated calls.
    assert op_create == legacy_operation_id("create", record_id=SYNTHETIC_RECORD)
    assert op_patch_r2 == legacy_operation_id("update", record_id=SYNTHETIC_RECORD, base_revision=2)

    # Max int32 revision stays well within 128 chars.
    max_rev_token = legacy_operation_id(
        "update", record_id=SYNTHETIC_RECORD, base_revision=2_147_483_647
    )
    assert len(max_rev_token) <= MAX_OPERATION_ID_LENGTH


def test_altered_retry_at_same_base_hits_same_operation_id_and_differs_in_envelope():
    # Create retry with altered body, altered time, and altered attachment_ids.
    create_op_a = legacy_operation_id("create", record_id=SYNTHETIC_RECORD)
    create_op_b = legacy_operation_id("create", record_id=SYNTHETIC_RECORD)
    assert create_op_a == create_op_b

    base_create = _sample_create()
    altered_body = _sample_create(body="Altered synthetic note")
    altered_time = _sample_create(occurred_at=SYNTHETIC_TIME + timedelta(minutes=5))
    altered_file = _sample_create(
        data={
            "birth_step": "check",
            "check": {
                "dilation_cm": 3.5,
                "dilation_to_cm": 4.0,
                "effacement_pct": 60,
                "station": -1,
            },
            "attachment_ids": [SYNTHETIC_FILE_B],
        }
    )

    create_jsons = [
        canonical_envelope_json(
            build_create_request_envelope(
                candidate,
                actor_id=SYNTHETIC_ACTOR,
                space_id=SYNTHETIC_FAMILY_SPACE,
                generation=4,
            )
        )
        for candidate in (base_create, altered_body, altered_time, altered_file)
    ]
    assert len(set(create_jsons)) == 4

    # Patch retry at same base revision=1 with altered body, time, or file.
    patch_op_a = legacy_operation_id("update", record_id=SYNTHETIC_RECORD, base_revision=1)
    patch_op_b = legacy_operation_id("update", record_id=SYNTHETIC_RECORD, base_revision=1)
    assert patch_op_a == patch_op_b

    patch_base = RecordPatch.model_validate(
        {
            "revision": 1,
            "body": "Original edit",
            "occurred_at": SYNTHETIC_TIME,
            "data": {"birth_step": "check", "attachment_ids": [SYNTHETIC_FILE_A]},
        }
    )
    patch_diff_body = RecordPatch.model_validate(
        {
            "revision": 1,
            "body": "Changed edit",
            "occurred_at": SYNTHETIC_TIME,
            "data": {"birth_step": "check", "attachment_ids": [SYNTHETIC_FILE_A]},
        }
    )
    patch_diff_time = RecordPatch.model_validate(
        {
            "revision": 1,
            "body": "Original edit",
            "occurred_at": SYNTHETIC_TIME + timedelta(minutes=1),
            "data": {"birth_step": "check", "attachment_ids": [SYNTHETIC_FILE_A]},
        }
    )
    patch_diff_file = RecordPatch.model_validate(
        {
            "revision": 1,
            "body": "Original edit",
            "occurred_at": SYNTHETIC_TIME,
            "data": {"birth_step": "check", "attachment_ids": [SYNTHETIC_FILE_B]},
        }
    )

    patch_jsons = [
        canonical_envelope_json(
            build_patch_request_envelope(
                candidate,
                record_id=SYNTHETIC_RECORD,
                actor_id=SYNTHETIC_ACTOR,
                space_id=SYNTHETIC_FAMILY_SPACE,
                generation=4,
                kind="journal",
            )
        )
        for candidate in (patch_base, patch_diff_body, patch_diff_time, patch_diff_file)
    ]
    assert len(set(patch_jsons)) == 4


def test_canonical_stability_across_key_order_uuid_types_and_utc_spellings():
    raw_data_a = {
        "sent_home": {"instructions": "Rest and hydrate", "reasons": ["contractions_slowed"]},
        "birth_step": "sent_home",
        "attachment_ids": [SYNTHETIC_FILE_A, SYNTHETIC_FILE_B],
    }
    raw_data_b = {
        "attachment_ids": [str(SYNTHETIC_FILE_A), str(SYNTHETIC_FILE_B)],
        "birth_step": "sent_home",
        "sent_home": {"reasons": ["contractions_slowed"], "instructions": "Rest and hydrate"},
    }
    snapshot_a = deepcopy(raw_data_a)

    patch_a = RecordPatch.model_validate(
        {
            "revision": 5,
            "occurred_at": "2026-12-13T14:30:00Z",
            "data": raw_data_a,
        }
    )
    patch_b = RecordPatch.model_validate(
        {
            "revision": 5,
            "occurred_at": "2026-12-13T14:30:00+00:00",
            "data": raw_data_b,
        }
    )

    env_a = build_patch_request_envelope(
        patch_a,
        record_id=SYNTHETIC_RECORD,
        actor_id=SYNTHETIC_ACTOR,
        space_id=SYNTHETIC_FAMILY_SPACE,
        generation=2,
        kind="journal",
    )
    env_b = build_patch_request_envelope(
        patch_b,
        record_id=SYNTHETIC_RECORD,
        actor_id=SYNTHETIC_ACTOR,
        space_id=SYNTHETIC_FAMILY_SPACE,
        generation=2,
        kind="journal",
    )

    assert env_a == env_b
    assert canonical_envelope_json(env_a) == canonical_envelope_json(env_b)
    # Pure: caller dict was not mutated.
    assert raw_data_a == snapshot_a

    # Explicit non-UTC offset is preserved distinctly from UTC Z.
    guam_tz = timezone(timedelta(hours=10))
    patch_guam = RecordPatch.model_validate(
        {
            "revision": 5,
            "occurred_at": datetime(2026, 12, 14, 0, 30, 0, tzinfo=guam_tz),
            "data": raw_data_b,
        }
    )
    env_guam = build_patch_request_envelope(
        patch_guam,
        record_id=SYNTHETIC_RECORD,
        actor_id=SYNTHETIC_ACTOR,
        space_id=SYNTHETIC_FAMILY_SPACE,
        generation=2,
        kind="journal",
    )
    assert env_guam["fields"]["occurred_at"] == "2026-12-14T00:30:00+10:00"
    assert canonical_envelope_json(env_guam) != canonical_envelope_json(env_a)


def test_validation_guards_on_envelope_and_operation_id():
    with pytest.raises(ValueError, match="base_revision"):
        legacy_operation_id("create", record_id=SYNTHETIC_RECORD, base_revision=1)
    with pytest.raises(ValueError, match="base_revision"):
        legacy_operation_id("update", record_id=SYNTHETIC_RECORD, base_revision=None)
    with pytest.raises(ValueError, match="base_revision"):
        legacy_operation_id("delete", record_id=SYNTHETIC_RECORD, base_revision=0)
    with pytest.raises(ValueError, match="base_revision"):
        legacy_operation_id("update", record_id=SYNTHETIC_RECORD, base_revision=True)
    with pytest.raises(ValueError, match="Unsupported legacy wire operation"):
        legacy_operation_id("restore", record_id=SYNTHETIC_RECORD, base_revision=1)  # type: ignore[arg-type]

    with pytest.raises(ValueError, match="actor_id"):
        build_delete_request_envelope(
            record_id=SYNTHETIC_RECORD,
            expected_revision=1,
            actor_id="   ",
            space_id=SYNTHETIC_FAMILY_SPACE,
            generation=1,
        )
    with pytest.raises(ValueError, match="generation"):
        build_delete_request_envelope(
            record_id=SYNTHETIC_RECORD,
            expected_revision=1,
            actor_id=SYNTHETIC_ACTOR,
            space_id=SYNTHETIC_FAMILY_SPACE,
            generation=0,
        )
    with pytest.raises(ValueError, match="Unsupported Baby record kind"):
        build_delete_request_envelope(
            record_id=SYNTHETIC_RECORD,
            expected_revision=1,
            actor_id=SYNTHETIC_ACTOR,
            space_id=SYNTHETIC_FAMILY_SPACE,
            generation=1,
            kind="not_a_kind",  # type: ignore[arg-type]
        )

    patch_with_naive_dt = RecordPatch.model_validate(
        {"revision": 1, "data": {"when": datetime(2026, 12, 13, 12, 0, 0)}}
    )
    with pytest.raises(ValueError, match="timezone-aware"):
        build_patch_request_envelope(
            patch_with_naive_dt,
            record_id=SYNTHETIC_RECORD,
            actor_id=SYNTHETIC_ACTOR,
            space_id=SYNTHETIC_FAMILY_SPACE,
            generation=1,
        )


@pytest.mark.parametrize("key", [None, "", "invalid"])
def test_writes_flag_alone_cannot_enable_writes(key):
    settings = _make_settings(baby_labor_writes_enabled=True, baby_labor_private_creates_required=True,
                              baby_labor_receipt_hmac_key=key)
    assert labor_writes_enabled(settings) is False


def test_settings_writes_flag_off_by_default_and_secret_is_hidden_without_startup_failure(monkeypatch):
    monkeypatch.delenv("BABY_LABOR_PRIVATE_CREATES_REQUIRED", raising=False)
    monkeypatch.delenv("BABY_LABOR_WRITES_ENABLED", raising=False)
    monkeypatch.delenv("BABY_LABOR_RECEIPT_HMAC_KEY", raising=False)
    # Default settings boot cleanly with writes off and no HMAC key configured.
    default_settings = _make_settings()
    assert default_settings.baby_labor_private_creates_required is False
    assert default_settings.baby_labor_writes_enabled is False
    assert labor_writes_enabled(default_settings) is False
    assert default_settings.baby_labor_receipt_hmac_key is None
    with pytest.raises(LaborHmacKeyError):
        labor_hmac_key_from_settings(default_settings)

    # Malformed key does NOT break Settings construction/startup, but fails closed at helper use.
    bad_secret_value = "not-a-valid-key-sentinel-987654"
    malformed_settings = _make_settings(baby_labor_receipt_hmac_key=bad_secret_value)
    assert isinstance(malformed_settings.baby_labor_receipt_hmac_key, SecretStr)
    assert bad_secret_value not in repr(malformed_settings)
    assert bad_secret_value not in str(malformed_settings)
    assert bad_secret_value not in str(malformed_settings.model_dump())
    assert bad_secret_value not in str(malformed_settings.model_dump(mode="json"))

    with pytest.raises(LaborHmacKeyError) as exc_info:
        labor_hmac_key_from_settings(malformed_settings)
    assert bad_secret_value not in str(exc_info.value)

    # Valid key and explicit writes flag.
    raw_bytes = bytes(range(LABOR_HMAC_KEY_BYTES))
    encoded_padded = base64.urlsafe_b64encode(raw_bytes).decode("ascii")
    encoded_unpadded = encoded_padded.rstrip("=")

    assert not labor_writes_enabled(_make_settings(
        baby_labor_writes_enabled=True, baby_labor_receipt_hmac_key=encoded_padded))
    enabled_settings = _make_settings(
        baby_labor_private_creates_required=True,
        baby_labor_writes_enabled=True,
        baby_labor_receipt_hmac_key=encoded_padded,
    )
    assert labor_writes_enabled(enabled_settings) is True
    assert labor_hmac_key_from_settings(enabled_settings) == raw_bytes
    assert encoded_padded not in repr(enabled_settings)
    assert encoded_padded not in str(enabled_settings)
    assert encoded_padded not in str(enabled_settings.model_dump(mode="json"))
    assert decode_labor_hmac_key(SecretStr(encoded_unpadded)) == raw_bytes


@pytest.mark.parametrize(
    "bad_key",
    [
        None,
        "",
        "   ",
        SecretStr(""),
        SecretStr("   "),
        # Standard base64 containing '+' and '/' (32 bytes of 0xfb..0xff).
        base64.b64encode(b"\xfb\xff" * 16).decode("ascii"),
        # Wrong byte lengths (16, 31, 33 bytes).
        base64.urlsafe_b64encode(b"a" * 16).decode("ascii"),
        base64.urlsafe_b64encode(b"a" * 31).decode("ascii"),
        base64.urlsafe_b64encode(b"a" * 33).decode("ascii"),
        # Leading/trailing whitespace around an otherwise valid 32-byte key.
        " " + base64.urlsafe_b64encode(b"\x01" * 32).decode("ascii"),
        base64.urlsafe_b64encode(b"\x01" * 32).decode("ascii") + "\n",
        # Extra padding.
        base64.urlsafe_b64encode(b"\x01" * 32).decode("ascii") + "=",
        # Non-canonical trailing bits in the 43rd character (for 32 zero bytes,
        # canonical 43rd char is 'A' (0b000000); 'B' (0b000001) has a dirty low bit).
        ("A" * 42) + "B=",
        ("A" * 42) + "B",
    ],
)
def test_decode_labor_hmac_key_fails_closed_without_leaking_material(bad_key):
    raw_for_leak_check = (
        bad_key.get_secret_value()
        if isinstance(bad_key, SecretStr)
        else (bad_key if isinstance(bad_key, str) else "")
    )
    with pytest.raises(LaborHmacKeyError) as exc_info:
        decode_labor_hmac_key(bad_key)
    if len(raw_for_leak_check.strip()) >= 8:
        assert raw_for_leak_check.strip() not in str(exc_info.value)

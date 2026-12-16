"""Pure unit tests for #1111 labor media classification, SQL compilation, and caregiver redaction (no Postgres required)."""
from types import SimpleNamespace
from uuid import uuid4

import pytest
from sqlalchemy import select
from sqlalchemy.dialects import postgresql

from app.domains.baby import access, attachments, family_news, router, today
from app.domains.baby.models import BabyAttachment, BabyRecord


def _row(kind: str, data: dict, **extra):
    return SimpleNamespace(kind=kind, data=data, **extra)


@pytest.mark.parametrize(
    "data",
    [
        {"birth_step": "left_home"},
        {"birth_step": "checked_in"},
        {"birth_step": "labor"},
        {"birth_step": "check"},
        {"birth_step": "admitted"},
        {"birth_step": "sent_home"},
        {"birth_step": "other"},
        {"birth_step": "   "},
        {"birth_step": False},
        {"birth_step": 0},
        {"check": {}},
        {"check": False},
        {"check": 0},
        {"check": "   "},
        {"check": {"dilation_cm": 4}},
        {"water": {}},
        {"water": False},
        {"water": 0},
        {"water": "  "},
        {"water": {"amount": "gush"}},
        {"sent_home": {}},
        {"sent_home": False},
        {"sent_home": 0},
        {"sent_home": {"instructions": "Rest and return if contractions strengthen"}},
        {"birth_step": "other", "water": "gush"},
    ],
)
def test_is_labor_record_matches_non_null_non_empty_labor_keys(data):
    """Aligned with Ask #1128 (3059ca565): any value except None or exact empty string counts as labor."""
    assert access.is_labor_record(_row("journal", data)) is True


@pytest.mark.parametrize(
    "kind,data",
    [
        ("journal", {}),
        ("journal", {"moment": True}),
        ("journal", {"concern": True}),
        ("journal", {"birth_step": None}),
        ("journal", {"birth_step": ""}),
        ("journal", {"check": None, "water": None, "sent_home": None}),
        ("journal", {"check": "", "water": "", "sent_home": ""}),
        ("milestone", {"birth_step": "check"}),
        ("event", {"birth_step": "admitted"}),
        ("diaper", {"water": {"amount": "gush"}}),
    ],
)
def test_is_labor_record_ignores_non_labor_or_empty_values(kind, data):
    assert access.is_labor_record(_row(kind, data)) is False


def test_shown_to_caregivers_never_exposes_labor_journal_entries():
    malformed = _row("journal", {"moment": True, "caregivers": True, "birth_step": "check"})
    assert access.shown_to_caregivers(malformed) is False
    whitespace_labor = _row("journal", {"moment": True, "caregivers": True, "check": " "})
    assert access.shown_to_caregivers(whitespace_labor) is False
    valid_moment = _row("journal", {"moment": True, "caregivers": True})
    assert access.shown_to_caregivers(valid_moment) is True


def test_labor_sql_conditions_compile_for_postgresql():
    dialect = postgresql.dialect()
    for expr in (
        access.labor_record_condition(BabyRecord),
        access.labor_linked_attachment(BabyAttachment),
        access.has_non_labor_attachment(BabyRecord),
        access.shown_condition(BabyRecord),
    ):
        compiled = expr.compile(dialect=dialect)
        sql = str(compiled)
        assert "->>" in sql
        params = list(compiled.params.values())
        for key in access.LABOR_JOURNAL_KEYS:
            assert key in params


def test_today_usable_joined_query_compiles_without_autocorrelation_error():
    """Regression for CI InvalidRequestError: outer query joins BabyAttachment + BabyRecord, inner EXISTS must keep FROM."""
    dialect = postgresql.dialect()
    query = today.usable_query([uuid4(), uuid4()])
    compiled = query.compile(dialect=dialect)
    sql = str(compiled)
    assert "JOIN baby_records" in sql
    assert "EXISTS (SELECT baby_records_1.id" in sql
    assert "FROM baby_records AS baby_records_1" in sql
    assert "->>" in sql


def test_with_files_and_attachment_visibility_compile_for_caregiver():
    dialect = postgresql.dialect()
    space_id = uuid4()
    grant = SimpleNamespace(id=space_id, role="caregiver", generation=1)
    fake_access = SimpleNamespace(
        actor="caregiver-user",
        enabled=True,
        spaces=(grant,),
        own_assets=frozenset(),
        condition=lambda model, photos=False: model.space_id == space_id,
    )
    file_conditions = router.with_files(fake_access)
    assert any(value == {"private_recovery": True} for value in select(BabyRecord.id).where(*file_conditions).compile(dialect=dialect).params.values())
    full_query = select(BabyRecord.id).where(*file_conditions)
    files_sql = str(full_query.compile(dialect=dialect))
    assert "FROM baby_records AS baby_records_1" in files_sql
    assert "jsonb_array_elements_text" in files_sql

    vis_query = select(BabyAttachment.id).where(attachments.attachment_visibility(fake_access))
    vis_sql = str(vis_query.compile(dialect=dialect))
    assert "FROM baby_records AS baby_records_1" in vis_sql


def test_visit_response_strips_labor_linked_attachments_for_caregiver_only():
    space_id = uuid4()
    caregiver_grant = SimpleNamespace(id=space_id, role="caregiver", generation=1)
    parent_grant = SimpleNamespace(id=space_id, role="parent", generation=1)
    caregiver_access = SimpleNamespace(
        actor="caregiver-user",
        enabled=True,
        own_assets=frozenset({"labor-id", "own-safe-id"}),
        grant=lambda row, kinds=True: caregiver_grant,
    )
    parent_access = SimpleNamespace(
        actor="parent-user",
        enabled=True,
        own_assets=frozenset(),
        grant=lambda row, kinds=True: parent_grant,
    )
    moment = _row("journal", {"moment": True, "caregivers": True, "attachment_ids": ["safe-id", "labor-id"]}, space_id=space_id)
    milestone = _row("milestone", {"caregivers": True, "attachment_ids": ["own-safe-id", "labor-id"]}, space_id=space_id)
    labor_only_moment = _row("journal", {"moment": True, "caregivers": True, "attachment_ids": ["labor-id"]}, space_id=space_id)

    cg_moment = access.visit_response(moment, {"body": "", "data": dict(moment.data)}, caregiver_access, frozenset({"labor-id"}))
    assert cg_moment["data"]["attachment_ids"] == ["safe-id"]

    cg_milestone = access.visit_response(milestone, {"body": "", "data": dict(milestone.data)}, caregiver_access, frozenset({"labor-id"}))
    assert cg_milestone["data"]["attachment_ids"] == ["own-safe-id"]
    assert cg_milestone["own_attachment_ids"] == ["own-safe-id"]

    cg_labor_only = access.visit_response(labor_only_moment, {"body": "", "data": dict(labor_only_moment.data)}, caregiver_access, frozenset({"labor-id"}))
    assert "attachment_ids" not in cg_labor_only["data"]

    # Parents keep full authorized access to attachments on the entry.
    parent_moment = access.visit_response(moment, {"body": "", "data": dict(moment.data)}, parent_access, frozenset({"labor-id"}))
    assert parent_moment["data"]["attachment_ids"] == ["safe-id", "labor-id"]


def test_family_news_schema_has_no_media_or_labor_entry_fields():
    payload = family_news.FamilyNews(
        id=uuid4(),
        news="labor",
        child_id=uuid4(),
        to=["partner-user"],
    )
    assert set(payload.model_dump().keys()) == {"id", "news", "child_id", "to"}
    with pytest.raises(Exception):
        family_news.FamilyNews(
            id=uuid4(),
            news="labor",
            child_id=uuid4(),
            to=["partner-user"],
            attachment_ids=[str(uuid4())],
        )


def test_family_setup_keeps_mixed_entries_private_without_splitting_files():
    from app.domains.baby.moves import family_candidates

    labor = _row("journal", {"birth_step": "check", "attachment_ids": ["linked"]})
    mixed = _row("journal", {"moment": True, "attachment_ids": ["linked", "ordinary"]})
    milestone = _row("milestone", {"attachment_ids": ["linked"]}, child_id=None)
    ordinary = _row("journal", {"moment": True, "attachment_ids": ["ordinary"]})
    assert family_candidates([mixed, ordinary, labor, milestone]) == [ordinary]
    from fastapi import HTTPException

    milestone.child_id = uuid4()
    with pytest.raises(HTTPException) as stopped:
        family_candidates([labor, milestone])
    assert stopped.value.status_code == 422

"""Pure unit tests for #1111 labor media classification and SQL compilation (no Postgres required)."""
from types import SimpleNamespace
from uuid import uuid4

import pytest
from sqlalchemy.dialects import postgresql

from app.domains.baby import access, attachments, family_news, router
from app.domains.baby.models import BabyAttachment, BabyRecord


def _row(kind: str, data: dict):
    return SimpleNamespace(kind=kind, data=data)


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
        {"check": {}},
        {"check": {"dilation_cm": 4}},
        {"water": {}},
        {"water": {"amount": "gush"}},
        {"sent_home": {}},
        {"sent_home": {"instructions": "Rest and return if contractions strengthen"}},
        {"birth_step": "other", "water": "gush"},
    ],
)
def test_is_labor_record_matches_non_null_non_empty_labor_keys(data):
    assert access.is_labor_record(_row("journal", data)) is True


@pytest.mark.parametrize(
    "kind,data",
    [
        ("journal", {}),
        ("journal", {"moment": True}),
        ("journal", {"concern": True}),
        ("journal", {"birth_step": None}),
        ("journal", {"birth_step": ""}),
        ("journal", {"birth_step": "   "}),
        ("journal", {"check": None, "water": None, "sent_home": None}),
        ("journal", {"check": "", "water": "  ", "sent_home": False}),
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
    valid_moment = _row("journal", {"moment": True, "caregivers": True})
    assert access.shown_to_caregivers(valid_moment) is True


def test_labor_sql_conditions_compile_for_postgresql():
    dialect = postgresql.dialect()
    for expr in (
        access.labor_record_condition(BabyRecord),
        access.labor_linked_attachment(BabyAttachment),
        access.shown_condition(BabyRecord),
    ):
        compiled = expr.compile(dialect=dialect)
        assert "jsonb_typeof" in str(compiled)
        params = list(compiled.params.values())
        for key in access.LABOR_JOURNAL_KEYS:
            assert key in params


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
    assert len(file_conditions) == 3
    assert "jsonb_typeof" in str(file_conditions[2].compile(dialect=dialect))

    vis_sql = str(attachments.attachment_visibility(fake_access).compile(dialect=dialect))
    assert "jsonb_typeof" in vis_sql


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

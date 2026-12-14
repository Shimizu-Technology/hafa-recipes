"""Focused non-DB tests for #1114 Baby labor storage migration, replay constraints, and pre-migration safety."""

from __future__ import annotations

import importlib
from datetime import UTC, datetime
from types import SimpleNamespace
from uuid import uuid4

import pytest
from sqlalchemy import CheckConstraint, UniqueConstraint, delete, select, update
from sqlalchemy.dialects import postgresql
from starlette.datastructures import Headers

from app.domains.baby import labor_storage
from app.domains.baby.labor_storage import (
    LABOR_TABLE_NAMES,
    LABOR_TABLES,
    BabyLaborAssociation,
    BabyLaborReceipt,
    BabyLaborRevision,
    classify_receipt_replay,
    labor_capability_requested,
    labor_storage_available,
    normalize_operation_id,
    project_association,
    request_fingerprint,
    validate_association_fields,
)
from app.domains.baby.models import BABY_TABLES, BabyChild, BabyRecord, BabySpace
from app.domains.baby.schema import ALLOWED_FORMS
from migrations import run as migration_runner


def _migration():
    return importlib.import_module("migrations.074_add_baby_labor_storage")


class _FakeResult:
    def __init__(self, *, rows=None, scalar_value=None, rowcount=0):
        self._rows = list(rows or [])
        self._scalar = scalar_value
        self.rowcount = rowcount

    def all(self):
        return list(self._rows)

    def scalars(self):
        return list(self._rows)

    def scalar(self):
        return self._scalar


class _FakeMigrationConnection:
    def __init__(self, *, has_073=True, has_074=False, schema_valid=True):
        self.has_073 = has_073
        self.has_074 = has_074
        self.schema_valid = schema_valid
        self.executed: list[tuple[str, dict | None]] = []

    async def execute(self, statement, params=None):
        sql = str(statement)
        self.executed.append((sql, params))
        mod = _migration()
        if "FROM information_schema.columns" in sql:
            table = (params or {}).get("table")
            if self.schema_valid and table in mod.COLUMNS:
                return _FakeResult(rows=list(mod.COLUMNS[table].items()))
            return _FakeResult(rows=[])
        if "SELECT conname FROM pg_constraint" in sql:
            table = ((params or {}).get("table") or "").removeprefix("public.")
            if self.schema_valid and table in mod.CONSTRAINTS:
                return _FakeResult(rows=list(mod.CONSTRAINTS[table]))
            return _FakeResult(rows=[])
        return _FakeResult()

    async def scalar(self, statement, params=None):
        sql = str(statement)
        self.executed.append((sql, params))
        if "FROM schema_migrations WHERE version=:version" in sql:
            version = (params or {}).get("version")
            if version == 73:
                return self.has_073
            if version == 74:
                return self.has_074
        if "pg_get_constraintdef" in sql:
            return getattr(self, "receipt_key", "UNIQUE (app_user_id, generation, operation_id)")
        if "SELECT prosrc" in sql:
            return getattr(self, "unlink_body", _migration().UNLINK_BODY)
        if "FROM pg_trigger" in sql:
            return True
        if "FROM pg_index" in sql:
            return self.schema_valid
        return None


class _FakeBegin:
    def __init__(self, connection):
        self._connection = connection

    async def __aenter__(self):
        return self._connection

    async def __aexit__(self, *_args):
        return None


class _FakeEngine:
    def __init__(self, connection):
        self.connection = connection

    def begin(self):
        return _FakeBegin(self.connection)


def test_pre_migration_startup_safety_excludes_labor_tables_from_baby_tables():
    """Startup schema_complete checks BABY_TABLES; migration 074 tables must stay isolated."""
    baby_table_names = {table.name for table in BABY_TABLES}
    for name in LABOR_TABLE_NAMES:
        assert name not in baby_table_names
        assert name not in ALLOWED_FORMS

    assert "labor_association" not in BabyRecord.__table__.columns
    assert "labor_lifecycle_id" not in BabyRecord.__table__.columns
    assert "labor_association" not in BabyChild.__table__.columns
    assert "labor_association" not in BabySpace.__table__.columns


@pytest.mark.asyncio
async def test_labor_storage_available_requires_all_three_tables():
    class _RegclassDB:
        def __init__(self, existing: set[str]):
            self.existing = existing

        async def scalar(self, _stmt, params=None):
            return (params or {}).get("qualified") in self.existing

    all_three = {f"public.{name}" for name in LABOR_TABLE_NAMES}
    assert await labor_storage_available(_RegclassDB(set())) is False
    assert await labor_storage_available(_RegclassDB({"public.baby_labor_associations"})) is False
    assert await labor_storage_available(
        _RegclassDB({"public.baby_labor_associations", "public.baby_labor_revisions"})
    ) is False
    assert await labor_storage_available(_RegclassDB(all_three)) is True


def test_labor_capability_header_is_additive_and_strict():
    assert labor_capability_requested(None) is False
    assert labor_capability_requested({}) is False
    assert labor_capability_requested({"X-Baby-Client": "3"}) is False
    assert labor_capability_requested({"X-Baby-Client": "3", "X-Baby-Labor": "1"}) is True
    assert labor_capability_requested({"x-baby-labor": " 1 "}) is True
    assert labor_capability_requested({"X-Baby-Labor": "2"}) is False
    assert labor_capability_requested({"X-Baby-Labor": "true"}) is False
    # A repeated header counts only when every copy agrees.
    repeated = Headers(raw=[(b"x-baby-labor", b"1"), (b"x-baby-labor", b"0")])
    assert labor_capability_requested(repeated) is False
    assert labor_capability_requested(Headers(raw=[(b"x-baby-labor", b"0"), (b"x-baby-labor", b"1")])) is False
    assert labor_capability_requested(Headers(raw=[(b"x-baby-labor", b"1"), (b"x-baby-labor", b"1")])) is True
    assert labor_capability_requested({"X-Baby-Labor": "1, 1"}) is False


def test_migration_074_registered_after_073_and_has_no_backfill():
    mod = _migration()
    idx_073 = migration_runner.BABY_MIGRATIONS.index("migrations.073_add_baby_today_photos")
    idx_074 = migration_runner.BABY_MIGRATIONS.index("migrations.074_add_baby_labor_storage")
    assert idx_074 == idx_073 + 1
    assert mod.VERSION == 74
    assert mod.PREDECESSOR == 73
    for ddl in mod.DDL:
        upper = ddl.strip().upper()
        assert upper.startswith("CREATE TABLE IF NOT EXISTS ") or upper.startswith(
            "CREATE INDEX IF NOT EXISTS "
        )
        assert "UPDATE " not in upper
        assert "INSERT " not in upper


def test_orm_models_match_migration_074_columns_constraints_indexes_and_deletion_fks():
    mod = _migration()
    assert set(mod.COLUMNS.keys()) == set(LABOR_TABLE_NAMES)

    for table in LABOR_TABLES:
        assert set(table.columns.keys()) == set(mod.COLUMNS[table.name].keys())
        expected_checks = {
            c.name for c in table.constraints if isinstance(c, (CheckConstraint, UniqueConstraint)) and c.name
        }
        expected_checks.add(f"{table.name}_pkey")
        assert set(mod.CONSTRAINTS[table.name]) == expected_checks

    orm_indexes = {idx.name for table in LABOR_TABLES for idx in table.indexes}
    assert orm_indexes == set(mod.INDEXES)

    # Deletion/erasure safety: personal/account/space/child/record references cascade;
    # shared arrival visit_id and actor_user_id use SET NULL so losing an anchor or
    # another actor never deletes the personal original or revision history.
    assoc_fks = {
        col.name: next(iter(col.foreign_keys)).ondelete
        for col in BabyLaborAssociation.__table__.columns
        if col.foreign_keys
    }
    assert assoc_fks == {
        "record_id": "CASCADE",
        "app_user_id": "CASCADE",
        "personal_space_id": "CASCADE",
        "child_id": "CASCADE",
        "child_space_id": "CASCADE",
        "visit_id": "SET NULL",
    }

    rev_fks = {
        col.name: next(iter(col.foreign_keys)).ondelete
        for col in BabyLaborRevision.__table__.columns
        if col.foreign_keys
    }
    assert rev_fks == {
        "record_id": "CASCADE",
        "app_user_id": "CASCADE",
        "actor_user_id": "SET NULL",
        "space_id": "CASCADE",
    }

    receipt_fks = {
        col.name: next(iter(col.foreign_keys)).ondelete
        for col in BabyLaborReceipt.__table__.columns
        if col.foreign_keys
    }
    assert receipt_fks == {
        "app_user_id": "CASCADE",
        "space_id": "CASCADE",
        "record_id": "CASCADE",
    }


def test_receipt_table_is_content_free_and_enforces_unique_operation_key():
    receipt_cols = set(BabyLaborReceipt.__table__.columns.keys())
    assert not (receipt_cols & {"title", "body", "data", "snapshot", "notes", "payload"})

    unique_constraints = {
        c.name: tuple(col.name for col in c.columns)
        for c in BabyLaborReceipt.__table__.constraints
        if isinstance(c, UniqueConstraint)
    }
    assert unique_constraints == {
        "uq_baby_labor_receipts_op": ("app_user_id", "generation", "operation_id")
    }


@pytest.mark.asyncio
async def test_migration_074_skips_when_baby_disabled():
    mod = _migration()
    conn = _FakeMigrationConnection()
    await mod.run_migration(
        configured=SimpleNamespace(baby_api_enabled=False, environment="test"),
        migration_engine=_FakeEngine(conn),
    )
    assert conn.executed == []


@pytest.mark.asyncio
async def test_migration_074_requires_073_and_production_restore_point(monkeypatch):
    mod = _migration()

    missing_073 = _FakeMigrationConnection(has_073=False)
    with pytest.raises(RuntimeError, match="Baby073 must precede Baby074"):
        await mod.run_migration(
            configured=SimpleNamespace(baby_api_enabled=True, environment="test"),
            migration_engine=_FakeEngine(missing_073),
        )

    monkeypatch.delenv("MIGRATION_074_RESTORE_POINT", raising=False)
    prod_conn = _FakeMigrationConnection(has_073=True, has_074=False)
    with pytest.raises(RuntimeError, match="MIGRATION_074_RESTORE_POINT"):
        await mod.run_migration(
            configured=SimpleNamespace(baby_api_enabled=True, environment="production"),
            migration_engine=_FakeEngine(prod_conn),
        )

    monkeypatch.setenv("MIGRATION_074_RESTORE_POINT", "neon-restore-before-074")
    ok_conn = _FakeMigrationConnection(has_073=True, has_074=False)
    await mod.run_migration(
        configured=SimpleNamespace(baby_api_enabled=True, environment="production"),
        migration_engine=_FakeEngine(ok_conn),
    )
    sqls = [sql for sql, _ in ok_conn.executed]
    assert any("CREATE TABLE IF NOT EXISTS baby_labor_associations" in sql for sql in sqls)
    assert any("CREATE TABLE IF NOT EXISTS baby_labor_revisions" in sql for sql in sqls)
    assert any("CREATE TABLE IF NOT EXISTS baby_labor_receipts" in sql for sql in sqls)
    assert any("INSERT INTO schema_migrations" in sql for sql in sqls)


@pytest.mark.asyncio
async def test_migration_074_is_idempotent_and_reverts_cleanly():
    mod = _migration()
    recorded_conn = _FakeMigrationConnection(has_073=True, has_074=True)
    await mod.run_migration(
        configured=SimpleNamespace(baby_api_enabled=True, environment="test"),
        migration_engine=_FakeEngine(recorded_conn),
    )
    assert not any("CREATE TABLE" in sql for sql, _ in recorded_conn.executed)

    recorded_conn.unlink_body = "BEGIN RETURN NEW; END;"
    with pytest.raises(RuntimeError, match="unlink function"):
        await mod.run_migration(
            configured=SimpleNamespace(baby_api_enabled=True, environment="test"),
            migration_engine=_FakeEngine(recorded_conn),
        )
    recorded_conn.unlink_body = mod.UNLINK_BODY
    recorded_conn.receipt_key = "UNIQUE (app_user_id, space_id, generation, operation_id)"
    with pytest.raises(RuntimeError, match="receipt operation key"):
        await mod.run_migration(
            configured=SimpleNamespace(baby_api_enabled=True, environment="test"),
            migration_engine=_FakeEngine(recorded_conn),
        )

    revert_conn = _FakeMigrationConnection()
    await mod.revert_migration(migration_engine=_FakeEngine(revert_conn))
    drop_sqls = [sql for sql, _ in revert_conn.executed]
    assert "DROP TABLE IF EXISTS baby_labor_receipts" in drop_sqls
    assert "DROP TABLE IF EXISTS baby_labor_revisions" in drop_sqls
    assert "DROP TABLE IF EXISTS baby_labor_associations" in drop_sqls
    assert any("DELETE FROM schema_migrations WHERE version = :version" in sql for sql in drop_sqls)


def test_request_fingerprint_and_replay_classification_reject_altered_and_retired_retries():
    payload_a = {"kind": "journal", "birth_step": "check", "dilation_cm": 4, "visit_id": "v1"}
    payload_a_reordered = {"visit_id": "v1", "dilation_cm": 4, "birth_step": "check", "kind": "journal"}
    payload_altered = {"kind": "journal", "birth_step": "check", "dilation_cm": 5, "visit_id": "v1"}

    space = uuid4()
    def fingerprint(payload):
        return request_fingerprint(payload, key=b"synthetic", space_id=space)

    fp_a = fingerprint(payload_a)
    assert fp_a != request_fingerprint(payload_a, key=b"synthetic", space_id=uuid4())
    assert fp_a != request_fingerprint(payload_a, key=b"other", space_id=space)
    assert len(fp_a) == 64
    assert fp_a == fingerprint(payload_a_reordered)
    fp_altered = fingerprint(payload_altered)
    assert fp_altered != fp_a

    lifecycle_1 = uuid4()
    lifecycle_2 = uuid4()
    receipt = SimpleNamespace(
        request_fingerprint=fp_a,
        operation_kind="create",
        lifecycle_id=lifecycle_1,
        retired_at=None,
        record_id=uuid4(),
        result_revision=1,
    )

    def decide(existing, kind="create", deleted=False, lifecycle=lifecycle_1, fingerprint=fp_a):
        return classify_receipt_replay(
            existing, operation_kind=kind, request_fingerprint=fingerprint,
            active_lifecycle_id=lifecycle, record_deleted=deleted,
        )

    assert decide(None).outcome == "new"
    assert decide(receipt).outcome == "replay"
    assert decide(receipt).receipt is receipt
    assert decide(receipt, fingerprint=fp_altered).outcome == "conflict"
    assert decide(receipt, kind="update").outcome == "conflict"
    assert decide(receipt, deleted=True).outcome == "retired"
    assert decide(receipt, lifecycle=lifecycle_2).outcome == "retired"
    with pytest.raises(ValueError, match="lifecycle"):
        decide(receipt, lifecycle=None)

    deletion = SimpleNamespace(**{**receipt.__dict__, "operation_kind": "delete"})
    assert decide(deletion, "delete", True).outcome == "replay"
    assert decide(deletion, "delete", True, fingerprint=fp_altered).outcome == "conflict"
    assert decide(deletion, "delete", False).outcome == "retired"
    assert decide(deletion, "delete", True, lifecycle_2).outcome == "retired"
    assert decide(None, "create", True).outcome == "retired"
    assert decide(None, "restore", True).outcome == "new"
    assert decide(None, "restore", False).outcome == "retired"
    restored = SimpleNamespace(**{**receipt.__dict__, "operation_kind": "restore", "lifecycle_id": lifecycle_2})
    assert decide(restored, "restore", False, lifecycle_2).outcome == "replay"
    assert decide(restored, "restore", True, lifecycle_2).outcome == "retired"
    retired = SimpleNamespace(**{**receipt.__dict__, "retired_at": datetime.now(UTC)})
    assert decide(retired).outcome == "retired"
    assert decide(retired, fingerprint=fp_altered).outcome == "retired"


def test_association_projection_and_field_validation():
    child_id = uuid4()
    child_space_id = uuid4()
    visit_id = uuid4()
    row = SimpleNamespace(
        child_id=child_id,
        child_space_id=child_space_id,
        child_generation=2,
        revision=8,
        visit_id=visit_id,
        phase="pre_delivery",
        time_precision="approximate",
    )
    projected = project_association(row, access_version=3)
    assert projected == {
        "child_id": str(child_id),
        "child_space_id": str(child_space_id),
        "child_generation": 2,
        "access_version": 3,
        "revision": 8,
        "visit_id": str(visit_id),
        "phase": "pre_delivery",
        "time_precision": "approximate",
    }

    ungrouped = SimpleNamespace(**{**row.__dict__, "visit_id": None})
    assert project_association(ungrouped, access_version=3)["visit_id"] is None

    validate_association_fields(
        phase="unclassified", time_precision="unknown", personal_generation=1, child_generation=1
    )
    with pytest.raises(ValueError, match="phase"):
        validate_association_fields(
            phase="invalid", time_precision="exact", personal_generation=1, child_generation=1
        )
    with pytest.raises(ValueError, match="time_precision"):
        validate_association_fields(
            phase="delivery", time_precision="fuzzy", personal_generation=1, child_generation=1
        )
    with pytest.raises(ValueError, match="operation_id"):
        normalize_operation_id("   ")


def test_storage_queries_compile_for_postgresql():
    dialect = postgresql.dialect()
    record_id = uuid4()
    space_id = uuid4()
    visit_id = uuid4()
    for stmt in (
        select(BabyLaborReceipt).where(
            BabyLaborReceipt.app_user_id == "synthetic-author",
            BabyLaborReceipt.space_id == space_id,
            BabyLaborReceipt.generation == 1,
            BabyLaborReceipt.operation_id == "op-1",
        ),
        update(BabyLaborAssociation)
        .where(BabyLaborAssociation.visit_id == visit_id)
        .values(visit_id=None),
        delete(BabyLaborAssociation).where(
            BabyLaborAssociation.app_user_id == "synthetic-author",
            BabyLaborAssociation.child_space_id == space_id,
        ),
        update(BabyLaborReceipt)
        .where(BabyLaborReceipt.record_id == record_id, BabyLaborReceipt.retired_at.is_(None))
        .values(retired_at=datetime.now(UTC)),
    ):
        sql = str(stmt.compile(dialect=dialect))
        assert "baby_labor_" in sql


@pytest.mark.asyncio
async def test_storage_helper_writes_and_purges_validate_inputs():
    class _FakeSession:
        def __init__(self):
            self.added = []
            self.executed = []
            self.flushed = 0

        def add(self, obj):
            self.added.append(obj)

        async def flush(self):
            self.flushed += 1

        async def execute(self, stmt):
            self.executed.append(str(stmt.compile(dialect=postgresql.dialect())))
            return _FakeResult(rowcount=1)

    db = _FakeSession()
    record_id = uuid4()
    space_id = uuid4()
    lifecycle_id = uuid4()
    fp = request_fingerprint({"synthetic": True}, key=b"synthetic", space_id=space_id)

    receipt = await labor_storage.record_operation_receipt(
        db,
        app_user_id="synthetic-author",
        space_id=space_id,
        generation=1,
        operation_id="op-check-1",
        operation_kind="create",
        fingerprint=fp,
        record_id=record_id,
        lifecycle_id=lifecycle_id,
        result_revision=1,
    )
    assert receipt.operation_id == "op-check-1"
    assert receipt.request_fingerprint == fp

    revision = await labor_storage.append_labor_revision(
        db,
        record_id=record_id,
        app_user_id="synthetic-author",
        actor_user_id="synthetic-author",
        space_id=space_id,
        generation=1,
        lifecycle_id=lifecycle_id,
        revision=1,
        operation_id="op-check-1",
        snapshot={"title": "Synthetic check", "body": ""},
        attachment_ids=[],
    )
    assert len(revision.content_digest) == 64
    assert db.flushed == 2

    await labor_storage.purge_record_labor_state(db, record_id=record_id)
    await labor_storage.purge_user_labor_state(db, app_user_id="synthetic-author")
    assert len(db.executed) == 6


@pytest.mark.asyncio
@pytest.mark.parametrize("state", ["unlinked", "detached", "recreated", "duplicate_create"])
async def test_upsert_rejects_stale_associations(state):
    lifecycle = uuid4()
    record_id = uuid4()

    class Session:
        async def get(self, model, identifier, *, with_for_update, populate_existing):
            assert model is BabyLaborAssociation and identifier == record_id
            assert with_for_update and populate_existing
            if state == "detached":
                return None
            return SimpleNamespace(
                app_user_id="synthetic", revision=8 if state == "unlinked" else 7,
                lifecycle_id=uuid4() if state == "recreated" else lifecycle,
            )

    with pytest.raises(ValueError, match="stale revision"):
        await labor_storage.upsert_labor_association(
            Session(), record_id=record_id, app_user_id="synthetic",
            personal_space_id=uuid4(), personal_generation=1, child_id=uuid4(),
            child_space_id=uuid4(), child_generation=1, visit_id=uuid4(),
            phase="unclassified", time_precision="exact", expected_lifecycle_id=None if state == "duplicate_create" else lifecycle,
            expected_revision=None if state == "duplicate_create" else 7,
        )

@pytest.mark.asyncio
async def test_reattach_cannot_reuse_a_previous_link_lifecycle():
    class Session:
        row = None

        async def get(self, *args, **kwargs):
            return self.row

        def add(self, row):
            self.row = row

        async def flush(self):
            pass

    db = Session()
    args = dict(record_id=uuid4(), app_user_id="synthetic", personal_space_id=uuid4(),
                personal_generation=1, child_id=uuid4(), child_space_id=uuid4(),
                child_generation=1, visit_id=uuid4(), phase="delivery", time_precision="exact")
    create = dict(expected_lifecycle_id=None, expected_revision=None)
    original = await labor_storage.upsert_labor_association(db, **args, **create)
    db.row = None
    replacement = await labor_storage.upsert_labor_association(db, **args, **create)
    assert original.revision == replacement.revision == 1
    assert original.lifecycle_id != replacement.lifecycle_id
    with pytest.raises(ValueError, match="stale revision"):
        await labor_storage.upsert_labor_association(
            db, **args, expected_lifecycle_id=original.lifecycle_id, expected_revision=1,
        )
    updated = await labor_storage.upsert_labor_association(
        db, **args, expected_lifecycle_id=replacement.lifecycle_id, expected_revision=1,
    )
    assert updated.revision == 2

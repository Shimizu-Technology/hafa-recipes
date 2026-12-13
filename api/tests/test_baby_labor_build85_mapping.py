"""Focused tests for #1114 Build 85 private check mapping storage (migrations 075 and 076)."""

from __future__ import annotations

import importlib
from datetime import UTC, datetime
from types import MappingProxyType, SimpleNamespace
from uuid import uuid4

import pytest
from sqlalchemy import CheckConstraint, delete, select, text
from sqlalchemy.dialects import postgresql

from app.domains.baby import labor_build85_mapping as mapping_mod
from app.domains.baby.labor_build85_mapping import (
    BUILD85_MAPPING_TABLE_NAME,
    BUILD85_MAPPING_TABLES,
    BabyLaborBuild85Mapping,
    build85_create_request_hmac,
    build85_mapping_storage_available,
    classify_build85_create_retry,
)
from app.domains.baby.models import BABY_TABLES, BabyChild, BabyRecord, BabySpace
from app.domains.baby.schema import ALLOWED_FORMS
from migrations import run as migration_runner
from tests import test_baby_integration as shared
from tests import test_baby_privacy_integration as privacy


def _migration():
    return importlib.import_module("migrations.075_add_baby_labor_build85_mappings")


def _minimize_migration():
    return importlib.import_module("migrations.076_minimize_baby_labor_build85_markers")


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
    def __init__(self, *, has_074=True, has_075=False, has_076=False, schema_valid=True):
        self.has_074 = has_074
        self.has_075 = has_075
        self.has_076 = has_076
        self.nullable_columns = len(_minimize_migration().MINIMIZED_COLUMNS)
        self.minimize_body = _minimize_migration().MINIMIZE_BODY
        self.schema_valid = schema_valid
        self.pkey = "PRIMARY KEY (app_user_id, family_space_id, family_generation, record_id)"
        self.guard_ok = True
        self.guard_body = _migration().GUARD_BODY
        self.executed: list[tuple[str, dict | None]] = []

    async def execute(self, statement, params=None):
        sql = str(statement)
        self.executed.append((sql, params))
        mod, minimize = _migration(), _minimize_migration()
        if "FROM information_schema.columns" in sql:
            table = (params or {}).get("table")
            if self.schema_valid and table in mod.COLUMNS:
                return _FakeResult(rows=list(mod.COLUMNS[table].items()))
            return _FakeResult(rows=[])
        if "SELECT conname FROM pg_constraint" in sql:
            table = ((params or {}).get("table") or "").removeprefix("public.")
            if self.schema_valid and table in mod.CONSTRAINTS:
                return _FakeResult(rows=[*mod.CONSTRAINTS[table], *minimize.CONSTRAINTS[table]])
            return _FakeResult(rows=[])
        return _FakeResult()

    async def scalar(self, statement, params=None):
        sql = str(statement)
        self.executed.append((sql, params))
        if "FROM schema_migrations WHERE version=:version" in sql:
            version = (params or {}).get("version")
            if version == 74:
                return self.has_074
            if version == 75:
                return self.has_075
            if version == 76:
                return self.has_076
        if "pg_get_constraintdef" in sql:
            return self.pkey
        if "SELECT count(*) FROM pg_attribute" in sql:
            return self.nullable_columns
        if "SELECT prosrc" in sql:
            return self.minimize_body if "minimize_marker" in sql else self.guard_body
        if "FROM pg_trigger" in sql:
            return self.guard_ok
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


def test_pre_migration_startup_safety_excludes_build85_mapping_from_baby_tables():
    baby_table_names = {table.name for table in BABY_TABLES}
    assert BUILD85_MAPPING_TABLE_NAME not in baby_table_names
    assert BUILD85_MAPPING_TABLE_NAME not in ALLOWED_FORMS
    assert "build85_mapping" not in BabyRecord.__table__.columns
    assert "build85_mapping" not in BabyChild.__table__.columns
    assert "build85_mapping" not in BabySpace.__table__.columns


@pytest.mark.asyncio
async def test_build85_mapping_storage_available_checks_to_regclass():
    class _RegclassDB:
        def __init__(self, present: bool):
            self.present = present
            self.queries: list[dict | None] = []

        async def scalar(self, _stmt, params=None):
            self.queries.append(params)
            return self.present

    missing = _RegclassDB(False)
    present = _RegclassDB(True)
    assert await build85_mapping_storage_available(missing) is False
    assert await build85_mapping_storage_available(present) is True
    assert present.queries == [{"qualified": f"public.{BUILD85_MAPPING_TABLE_NAME}"}]


def test_migration_075_registered_after_074_and_has_no_backfill():
    mod = _migration()
    idx_074 = migration_runner.BABY_MIGRATIONS.index("migrations.074_add_baby_labor_storage")
    idx_075 = migration_runner.BABY_MIGRATIONS.index("migrations.075_add_baby_labor_build85_mappings")
    assert idx_075 == idx_074 + 1
    assert mod.VERSION == 75
    assert mod.PREDECESSOR == 74
    for ddl in mod.DDL:
        upper = ddl.strip().upper()
        assert upper.startswith("CREATE TABLE IF NOT EXISTS ") or upper.startswith(
            "CREATE INDEX IF NOT EXISTS "
        )
        assert "UPDATE " not in upper
        assert "INSERT " not in upper


def test_orm_model_matches_migration_075_schema_fks_and_is_content_free():
    mod = _migration()
    table = BabyLaborBuild85Mapping.__table__
    assert BUILD85_MAPPING_TABLES == (table,)
    assert set(mod.COLUMNS.keys()) == {BUILD85_MAPPING_TABLE_NAME}
    assert set(table.columns.keys()) == set(mod.COLUMNS[BUILD85_MAPPING_TABLE_NAME].keys())

    # Content-free invariant: no clinical or payload fields.
    assert not (set(table.columns.keys()) & {"title", "body", "data", "snapshot", "notes", "payload", "child_id"})

    pk_cols = tuple(col.name for col in table.primary_key.columns)
    assert pk_cols == ("app_user_id", "family_space_id", "family_generation", "record_id")

    expected_constraints = {
        c.name for c in table.constraints if isinstance(c, CheckConstraint) and c.name
    }
    expected_constraints.add(f"{BUILD85_MAPPING_TABLE_NAME}_pkey")
    assert set(mod.CONSTRAINTS[BUILD85_MAPPING_TABLE_NAME]) | set(
        _minimize_migration().CONSTRAINTS[BUILD85_MAPPING_TABLE_NAME]) == expected_constraints
    # Only the fence's key and deleted_at, plus the timestamps, outlive an erased marker's metadata.
    assert {col.name for col in table.columns if col.nullable and not col.primary_key} == {
        "personal_record_id", "personal_space_id", "deleted_at", *_minimize_migration().MINIMIZED_COLUMNS}
    assert {idx.name for idx in table.indexes} == set(mod.INDEXES)

    fks = {
        col.name: (next(iter(col.foreign_keys)).target_fullname, next(iter(col.foreign_keys)).ondelete)
        for col in table.columns
        if col.foreign_keys
    }
    assert fks == {
        "app_user_id": ("app_users.id", "CASCADE"),
        "family_space_id": ("baby_spaces.id", "CASCADE"),
        "personal_record_id": ("baby_records.id", "SET NULL"),
        "personal_space_id": ("baby_spaces.id", "SET NULL"),
    }


@pytest.mark.asyncio
async def test_migration_075_guards_predecessor_restore_point_drift_and_revert(monkeypatch):
    mod = _migration()

    disabled_conn = _FakeMigrationConnection()
    await mod.run_migration(
        configured=SimpleNamespace(baby_api_enabled=False, environment="test"),
        migration_engine=_FakeEngine(disabled_conn),
    )
    assert disabled_conn.executed == []

    missing_074 = _FakeMigrationConnection(has_074=False)
    with pytest.raises(RuntimeError, match="Baby074 must precede Baby075"):
        await mod.run_migration(
            configured=SimpleNamespace(baby_api_enabled=True, environment="test"),
            migration_engine=_FakeEngine(missing_074),
        )

    monkeypatch.delenv("MIGRATION_075_RESTORE_POINT", raising=False)
    with pytest.raises(RuntimeError, match="MIGRATION_075_RESTORE_POINT"):
        await mod.run_migration(
            configured=SimpleNamespace(baby_api_enabled=True, environment="production"),
            migration_engine=_FakeEngine(_FakeMigrationConnection()),
        )

    monkeypatch.setenv("MIGRATION_075_RESTORE_POINT", "neon-restore-before-075")
    prod_ok = _FakeMigrationConnection()
    await mod.run_migration(
        configured=SimpleNamespace(baby_api_enabled=True, environment="production"),
        migration_engine=_FakeEngine(prod_ok),
    )
    sqls = [sql for sql, _ in prod_ok.executed]
    assert any("CREATE TABLE IF NOT EXISTS baby_labor_build85_mappings" in sql for sql in sqls)
    assert any("CREATE TRIGGER baby_labor_b85_guard" in sql for sql in sqls)
    assert any("INSERT INTO schema_migrations" in sql for sql in sqls)

    recorded = _FakeMigrationConnection(has_074=True, has_075=True)
    await mod.run_migration(
        configured=SimpleNamespace(baby_api_enabled=True, environment="test"),
        migration_engine=_FakeEngine(recorded),
    )
    assert not any("CREATE TABLE" in sql for sql, _ in recorded.executed)

    guard = next(sql for sql, _ in recorded.executed if "FROM pg_trigger" in sql)
    # An UPDATE OF column list or WHEN predicate could skip a deletion.
    assert "tgattr=''::int2vector" in guard and "tgqual IS NULL" in guard

    recorded.pkey = "PRIMARY KEY (app_user_id, record_id)"
    with pytest.raises(RuntimeError, match="primary key"):
        await mod.run_migration(
            configured=SimpleNamespace(baby_api_enabled=True, environment="test"),
            migration_engine=_FakeEngine(recorded),
        )
    recorded.pkey = "PRIMARY KEY (app_user_id, family_space_id, family_generation, record_id)"

    recorded.guard_ok = False
    with pytest.raises(RuntimeError, match="guard or foreign keys"):
        await mod.run_migration(
            configured=SimpleNamespace(baby_api_enabled=True, environment="test"),
            migration_engine=_FakeEngine(recorded),
        )
    recorded.guard_ok = True

    recorded.guard_body = "BEGIN RETURN NEW; END;"
    with pytest.raises(RuntimeError, match="guard function"):
        await mod.run_migration(
            configured=SimpleNamespace(baby_api_enabled=True, environment="test"),
            migration_engine=_FakeEngine(recorded),
        )

    revert_conn = _FakeMigrationConnection()
    await mod.revert_migration(migration_engine=_FakeEngine(revert_conn))
    drop_sqls = [sql for sql, _ in revert_conn.executed]
    assert "DROP TABLE IF EXISTS baby_labor_build85_mappings" in drop_sqls
    assert "DROP FUNCTION IF EXISTS public.baby_labor_b85_mapping_guard()" in drop_sqls
    assert any("DELETE FROM schema_migrations WHERE version = :version" in sql for sql in drop_sqls)


def test_migration_076_registered_after_075_only_relaxes_and_has_no_backfill():
    mod = _minimize_migration()
    idx_075 = migration_runner.BABY_MIGRATIONS.index("migrations.075_add_baby_labor_build85_mappings")
    idx_076 = migration_runner.BABY_MIGRATIONS.index("migrations.076_minimize_baby_labor_build85_markers")
    assert idx_076 == idx_075 + 1
    assert (mod.VERSION, mod.PREDECESSOR) == (76, 75)
    # The fence (key and deleted_at) and both personal pointers keep their 075 definitions.
    assert set(mod.MINIMIZED_COLUMNS) == {
        "personal_generation", "lifecycle_id", "wire_revision", "personal_revision", "create_request_hmac"}
    assert set(mod.COLUMNS[BUILD85_MAPPING_TABLE_NAME].items()) <= set(
        _migration().COLUMNS[BUILD85_MAPPING_TABLE_NAME].items())
    for ddl in (*mod.DDL, mod.MINIMIZE_FUNCTION, mod.MINIMIZE_TRIGGER):
        upper = ddl.upper()
        assert "UPDATE BABY" not in upper and "INSERT INTO" not in upper and "DELETE FROM" not in upper
        assert "DROP COLUMN" not in upper and "DROP TABLE" not in upper and "SET NOT NULL" not in upper
    assert mod.DDL[0].upper().startswith("ALTER TABLE BABY_LABOR_BUILD85_MAPPINGS ALTER COLUMN")
    # 075's guard and its re-verification on every deploy stay untouched.
    assert "baby_labor_b85_mapping_guard" not in "".join(mod.DDL) + mod.MINIMIZE_FUNCTION + mod.MINIMIZE_TRIGGER
    # Same-timing row triggers fire by name, so the guard tombstones before this clears.
    assert "baby_labor_b85_guard" < "baby_labor_b85_minimize"
    for name in ("deleted_at", "app_user_id", "family_space_id", "family_generation", "record_id"):
        assert f"NEW.{name} :=" not in mod.MINIMIZE_BODY


@pytest.mark.asyncio
async def test_migration_076_guards_predecessor_restore_point_drift_and_revert(monkeypatch):
    mod = _minimize_migration()
    test_env = SimpleNamespace(baby_api_enabled=True, environment="test")

    disabled = _FakeMigrationConnection(has_075=True)
    await mod.run_migration(
        configured=SimpleNamespace(baby_api_enabled=False, environment="test"),
        migration_engine=_FakeEngine(disabled))
    assert disabled.executed == []

    with pytest.raises(RuntimeError, match="Baby075 must precede Baby076"):
        await mod.run_migration(configured=test_env, migration_engine=_FakeEngine(_FakeMigrationConnection()))

    monkeypatch.delenv("MIGRATION_076_RESTORE_POINT", raising=False)
    with pytest.raises(RuntimeError, match="MIGRATION_076_RESTORE_POINT"):
        await mod.run_migration(
            configured=SimpleNamespace(baby_api_enabled=True, environment="production"),
            migration_engine=_FakeEngine(_FakeMigrationConnection(has_075=True)))

    monkeypatch.setenv("MIGRATION_076_RESTORE_POINT", "neon-restore-before-076")
    applied = _FakeMigrationConnection(has_075=True)
    await mod.run_migration(
        configured=SimpleNamespace(baby_api_enabled=True, environment="production"),
        migration_engine=_FakeEngine(applied))
    sqls = [sql for sql, _ in applied.executed]
    assert any("DROP NOT NULL" in sql for sql in sqls)
    assert any("ADD CONSTRAINT ck_baby_b85_map_live_metadata" in sql for sql in sqls)
    assert any("CREATE TRIGGER baby_labor_b85_minimize" in sql for sql in sqls)
    assert any("INSERT INTO schema_migrations" in sql for sql in sqls)
    trigger = next(sql for sql in sqls if "FROM pg_trigger" in sql)
    # BEFORE INSERT OR UPDATE FOR EACH ROW, with no column list or WHEN predicate to skip an erasure.
    assert "tgtype=23" in trigger and "tgattr=''::int2vector" in trigger and "tgqual IS NULL" in trigger

    recorded = _FakeMigrationConnection(has_075=True, has_076=True)
    await mod.run_migration(configured=test_env, migration_engine=_FakeEngine(recorded))
    assert not any("ALTER TABLE" in sql or "CREATE " in sql for sql, _ in recorded.executed)

    recorded.nullable_columns = 4
    with pytest.raises(RuntimeError, match="marker columns"):
        await mod.run_migration(configured=test_env, migration_engine=_FakeEngine(recorded))
    recorded.nullable_columns = len(mod.MINIMIZED_COLUMNS)
    recorded.guard_ok = False
    with pytest.raises(RuntimeError, match="marker trigger"):
        await mod.run_migration(configured=test_env, migration_engine=_FakeEngine(recorded))
    recorded.guard_ok = True
    recorded.minimize_body = "BEGIN RETURN NEW; END;"
    with pytest.raises(RuntimeError, match="marker function"):
        await mod.run_migration(configured=test_env, migration_engine=_FakeEngine(recorded))

    # 075's own verification still passes once 076 has run.
    await _migration().run_migration(
        configured=test_env, migration_engine=_FakeEngine(_FakeMigrationConnection(has_075=True, has_076=True)))

    reverted = _FakeMigrationConnection()
    await mod.revert_migration(migration_engine=_FakeEngine(reverted))
    drops = [sql for sql, _ in reverted.executed]
    assert "DROP TRIGGER IF EXISTS baby_labor_b85_minimize ON baby_labor_build85_mappings" in drops
    assert "DROP FUNCTION IF EXISTS public.baby_labor_b85_minimize_marker()" in drops
    assert any("DROP CONSTRAINT IF EXISTS ck_baby_b85_map_live_metadata" in sql for sql in drops)
    assert not any("SET NOT NULL" in sql or "DROP TABLE" in sql for sql in drops)


def _erased_marker(record_id, family_space_id):
    """What 076 leaves after Baby-only erasure: the key and deleted_at, nothing else."""
    erased_at = datetime.now(UTC)
    return BabyLaborBuild85Mapping(
        app_user_id="synthetic-author", family_space_id=family_space_id, family_generation=1, record_id=record_id,
        personal_record_id=None, personal_space_id=None, personal_generation=None, lifecycle_id=None,
        wire_revision=None, personal_revision=None, create_request_hmac=None,
        deleted_at=erased_at, created_at=erased_at, updated_at=erased_at,
    )


def test_minimized_marker_still_fences_every_stale_build85_retry():
    record_id, family_space_id = uuid4(), uuid4()
    marker = _erased_marker(record_id, family_space_id)
    assert mapping_mod.is_mapping_tombstoned(marker)
    for request_hmac in ("a" * 64, "b" * 64):
        decision = classify_build85_create_retry(
            marker, create_request_hmac=request_hmac, expected_app_user_id="synthetic-author",
            expected_family_space_id=family_space_id, expected_family_generation=1, expected_record_id=record_id)
        assert (decision.outcome, decision.reason) == ("tombstoned", "mapping_tombstoned")
    with pytest.raises(ValueError, match="scope mismatch"):
        classify_build85_create_retry(
            marker, create_request_hmac="a" * 64, expected_app_user_id="synthetic-author",
            expected_family_space_id=family_space_id, expected_family_generation=2, expected_record_id=record_id)
    for lifecycle_id, revision in ((uuid4(), 1), (uuid4(), 7)):
        with pytest.raises(ValueError, match="tombstoned"):
            mapping_mod._require_locked_active_match(
                marker, app_user_id="synthetic-author", family_space_id=family_space_id, family_generation=1,
                record_id=record_id, personal_space_id=uuid4(), personal_generation=1,
                expected_lifecycle_id=lifecycle_id, expected_wire_revision=revision,
                expected_personal_revision=revision)


def test_create_request_hmac_and_retry_classification_preserve_tombstone():
    family_space = uuid4()
    record_id = uuid4()
    payload = {"kind": "journal", "birth_step": "check", "dilation_cm": 3}
    reordered = {"dilation_cm": 3, "birth_step": "check", "kind": "journal"}
    altered = {"kind": "journal", "birth_step": "check", "dilation_cm": 4}

    hmac_a = build85_create_request_hmac(
        payload,
        key=b"synthetic-key",
        app_user_id="synthetic-author",
        family_space_id=family_space,
        family_generation=1,
        record_id=record_id,
    )
    assert len(hmac_a) == 64
    assert build85_create_request_hmac(
        MappingProxyType(reordered), key=b"synthetic-key", app_user_id="synthetic-author",
        family_space_id=family_space, family_generation=1, record_id=record_id,
    ) == hmac_a
    assert mapping_mod.canonical_digest({"nested": [MappingProxyType(reordered)]}) == mapping_mod.canonical_digest({"nested": [payload]})
    assert hmac_a == build85_create_request_hmac(
        reordered,
        key=b"synthetic-key",
        app_user_id="synthetic-author",
        family_space_id=family_space,
        family_generation=1,
        record_id=record_id,
    )
    hmac_altered = build85_create_request_hmac(
        altered,
        key=b"synthetic-key",
        app_user_id="synthetic-author",
        family_space_id=family_space,
        family_generation=1,
        record_id=record_id,
    )
    assert hmac_altered != hmac_a
    assert hmac_a != build85_create_request_hmac(
        payload,
        key=b"other-key",
        app_user_id="synthetic-author",
        family_space_id=family_space,
        family_generation=1,
        record_id=record_id,
    )
    assert hmac_a != build85_create_request_hmac(
        payload,
        key=b"synthetic-key",
        app_user_id="synthetic-author",
        family_space_id=family_space,
        family_generation=2,
        record_id=record_id,
    )

    scope = dict(
        expected_app_user_id="synthetic-author",
        expected_family_space_id=family_space,
        expected_family_generation=1,
        expected_record_id=record_id,
    )
    assert classify_build85_create_retry(None, create_request_hmac=hmac_a, **scope).outcome == "new"

    with pytest.raises(ValueError, match="hex digest"):
        classify_build85_create_retry(None, create_request_hmac="z" * 64, **scope)

    active = SimpleNamespace(
        app_user_id="synthetic-author",
        family_space_id=family_space,
        family_generation=1,
        record_id=record_id,
        personal_record_id=record_id,
        personal_space_id=uuid4(),
        create_request_hmac=hmac_a,
        deleted_at=None,
    )
    assert classify_build85_create_retry(active, create_request_hmac=hmac_a, **scope).outcome == "replay"
    assert classify_build85_create_retry(active, create_request_hmac=hmac_altered, **scope).outcome == "conflict"

    tombstoned = SimpleNamespace(**{**active.__dict__, "deleted_at": datetime.now(UTC)})
    assert classify_build85_create_retry(tombstoned, create_request_hmac=hmac_a, **scope).outcome == "tombstoned"
    assert classify_build85_create_retry(tombstoned, create_request_hmac=hmac_altered, **scope).outcome == "tombstoned"

    # Physical deletion of personal baby_records sets personal_record_id = NULL via FK.
    record_removed = SimpleNamespace(**{**active.__dict__, "personal_record_id": None})
    assert classify_build85_create_retry(record_removed, create_request_hmac=hmac_a, **scope).outcome == "tombstoned"

    wrong_actor = SimpleNamespace(**{**active.__dict__, "app_user_id": "synthetic-other"})
    with pytest.raises(ValueError, match="scope mismatch"):
        classify_build85_create_retry(wrong_actor, create_request_hmac=hmac_a, **scope)


@pytest.mark.asyncio
async def test_locked_create_advance_tombstone_and_account_erase():
    class _InMemorySession:
        def __init__(self):
            self.rows: dict[tuple, BabyLaborBuild85Mapping] = {}
            self.locks: list[tuple[bool, bool]] = []
            self.executed: list[str] = []
            self.flushed = 0

        async def get(self, model, pk, *, with_for_update=False, populate_existing=False):
            if model is mapping_mod.BabySpace:
                assert with_for_update and populate_existing and pk == personal_space
                return SimpleNamespace(kind="personal", created_by="synthetic-author", status="active", generation=2)
            if model is mapping_mod.BabyRecord:
                assert with_for_update and populate_existing and pk == record_id
                return self.original
            assert model is BabyLaborBuild85Mapping
            self.locks.append((with_for_update, populate_existing))
            return self.rows.get(pk)

        def add(self, row):
            pk = (row.app_user_id, row.family_space_id, row.family_generation, row.record_id)
            self.rows[pk] = row

        async def flush(self):
            self.flushed += 1

        async def execute(self, stmt):
            self.executed.append(str(stmt.compile(dialect=postgresql.dialect())))
            return _FakeResult(rowcount=len(self.rows))

    db = _InMemorySession()
    family_space = uuid4()
    personal_space = uuid4()
    record_id = uuid4()
    req_hmac = build85_create_request_hmac(
        {"birth_step": "check", "synthetic": True},
        key=b"synthetic-key",
        app_user_id="synthetic-author",
        family_space_id=family_space,
        family_generation=1,
        record_id=record_id,
    )

    valid = dict(app_user_id="synthetic-author", space_id=personal_space, generation=2, revision=1,
                 deleted_at=None, child_id=None, kind="journal", data={"birth_step": "check", "just_me": True})
    for change in ({"app_user_id": "other"}, {"space_id": family_space}, {"generation": 3},
                   {"revision": 2}, {"deleted_at": datetime.now(UTC)}, {"child_id": uuid4()},
                   {"data": {"birth_step": "check"}}):
        db.original = SimpleNamespace(**(valid | change))
        with pytest.raises(ValueError, match="private original mismatch"):
            await mapping_mod.create_build85_mapping(
                db, app_user_id="synthetic-author", family_space_id=family_space, family_generation=1,
                record_id=record_id, personal_space_id=personal_space, personal_generation=2,
                create_request_hmac=req_hmac,
            )
        assert not db.rows
    db.original = SimpleNamespace(**valid)
    created = await mapping_mod.create_build85_mapping(
        db,
        app_user_id="synthetic-author",
        family_space_id=family_space,
        family_generation=1,
        record_id=record_id,
        personal_space_id=personal_space,
        personal_generation=2,
        create_request_hmac=req_hmac,
    )
    assert created.personal_record_id == record_id
    assert created.wire_revision == 1
    assert created.personal_revision == 1
    assert created.deleted_at is None
    assert db.locks[-1] == (True, True)

    with pytest.raises(ValueError, match="already exists"):
        await mapping_mod.create_build85_mapping(
            db,
            app_user_id="synthetic-author",
            family_space_id=family_space,
            family_generation=1,
            record_id=record_id,
            personal_space_id=personal_space,
            personal_generation=2,
            create_request_hmac=req_hmac,
        )

    advanced = await mapping_mod.advance_build85_mapping(
        db,
        app_user_id="synthetic-author",
        family_space_id=family_space,
        family_generation=1,
        record_id=record_id,
        personal_space_id=personal_space,
        personal_generation=2,
        expected_lifecycle_id=created.lifecycle_id,
        expected_wire_revision=1,
        expected_personal_revision=1,
    )
    assert advanced.wire_revision == 2
    assert advanced.personal_revision == 2
    assert db.locks[-1] == (True, True)

    db.original.revision = 2
    for transition in (mapping_mod.advance_build85_mapping, mapping_mod.tombstone_build85_mapping):
        for original in (None, SimpleNamespace(**(valid | {"revision": 3}))):
            db.original = original
            with pytest.raises(ValueError, match="Stale or missing"):
                await transition(
                    db, app_user_id="synthetic-author", family_space_id=family_space,
                    family_generation=1, record_id=record_id, personal_space_id=personal_space,
                    personal_generation=2, expected_lifecycle_id=created.lifecycle_id,
                    expected_wire_revision=2, expected_personal_revision=2,
                )
            assert created.deleted_at is None and created.wire_revision == 2
    db.original = SimpleNamespace(**(valid | {"revision": 2}))
    # Stale wire revision, stale personal revision, wrong lifecycle, wrong personal scope all fail.
    for bad_kwargs, match in (
        ({"expected_wire_revision": 1}, "Stale"),
        ({"expected_personal_revision": 1}, "Stale"),
        ({"expected_lifecycle_id": uuid4()}, "Stale"),
        ({"personal_space_id": uuid4()}, "scope mismatch"),
        ({"personal_generation": 99}, "scope mismatch"),
        ({"next_wire_revision": 2}, "strictly advance"),
    ):
        params = dict(
            app_user_id="synthetic-author",
            family_space_id=family_space,
            family_generation=1,
            record_id=record_id,
            personal_space_id=personal_space,
            personal_generation=2,
            expected_lifecycle_id=created.lifecycle_id,
            expected_wire_revision=2,
            expected_personal_revision=2,
        )
        params.update(bad_kwargs)
        with pytest.raises(ValueError, match=match):
            await mapping_mod.advance_build85_mapping(db, **params)

    tombstoned = await mapping_mod.tombstone_build85_mapping(
        db,
        app_user_id="synthetic-author",
        family_space_id=family_space,
        family_generation=1,
        record_id=record_id,
        personal_space_id=personal_space,
        personal_generation=2,
        expected_lifecycle_id=created.lifecycle_id,
        expected_wire_revision=2,
        expected_personal_revision=2,
    )
    assert tombstoned.deleted_at is not None
    assert tombstoned.wire_revision == 3
    assert tombstoned.personal_revision == 3

    db.original.revision = 1
    # Irreversible tombstone rejects subsequent create, advance, and re-tombstone.
    with pytest.raises(ValueError, match="tombstoned"):
        await mapping_mod.create_build85_mapping(
            db,
            app_user_id="synthetic-author",
            family_space_id=family_space,
            family_generation=1,
            record_id=record_id,
            personal_space_id=personal_space,
            personal_generation=2,
            create_request_hmac=req_hmac,
        )
    with pytest.raises(ValueError, match="tombstoned"):
        await mapping_mod.advance_build85_mapping(
            db,
            app_user_id="synthetic-author",
            family_space_id=family_space,
            family_generation=1,
            record_id=record_id,
            personal_space_id=personal_space,
            personal_generation=2,
            expected_lifecycle_id=created.lifecycle_id,
            expected_wire_revision=3,
            expected_personal_revision=3,
        )
    with pytest.raises(ValueError, match="tombstoned"):
        await mapping_mod.tombstone_build85_mapping(
            db,
            app_user_id="synthetic-author",
            family_space_id=family_space,
            family_generation=1,
            record_id=record_id,
            personal_space_id=personal_space,
            personal_generation=2,
            expected_lifecycle_id=created.lifecycle_id,
            expected_wire_revision=3,
            expected_personal_revision=3,
        )

    removed = await mapping_mod.purge_user_build85_mappings(db, app_user_id="synthetic-author")
    assert removed == 1
    assert any("DELETE FROM baby_labor_build85_mappings" in sql for sql in db.executed)


def test_queries_compile_for_postgresql():
    dialect = postgresql.dialect()
    space_id = uuid4()
    record_id = uuid4()
    for stmt in (
        select(BabyLaborBuild85Mapping).where(
            BabyLaborBuild85Mapping.app_user_id == "synthetic-author",
            BabyLaborBuild85Mapping.family_space_id == space_id,
            BabyLaborBuild85Mapping.family_generation == 1,
            BabyLaborBuild85Mapping.record_id == record_id,
        ),
        delete(BabyLaborBuild85Mapping).where(
            BabyLaborBuild85Mapping.app_user_id == "synthetic-author",
        ),
    ):
        sql = str(stmt.compile(dialect=dialect))
        assert BUILD85_MAPPING_TABLE_NAME in sql


baby_api = shared.baby_api
privacy_api = privacy.privacy_api


@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
@pytest.mark.parametrize("baby_api", [75], indirect=True)
@pytest.mark.asyncio
async def test_baby_only_erase_blocks_family_create_retry_after_reenrollment(baby_api):
    from app.domains.baby.access import access_for, touch
    from app.domains.baby.models import BabyRecord, BabySpace, BabySpaceMember

    baby_api.settings.baby_family_enabled = True
    family_id, record_id = uuid4(), uuid4()
    scope = dict(app_user_id="owner", family_space_id=family_id, family_generation=1, record_id=record_id)
    async with baby_api.sessions() as db:
        personal = (await access_for(db, "owner", client="2", write=True)).target
        db.add(BabySpace(id=family_id, kind="family", created_by="other", generation=1))
        await db.flush()
        db.add(BabySpaceMember(space_id=family_id, app_user_id="owner", role="parent"))
        original = BabyRecord(
            id=record_id, app_user_id="owner", space_id=personal.id, generation=personal.generation,
            kind="journal", title="Synthetic", occurred_at=datetime.now(UTC), creation_hash="test",
            data={"birth_step": "check", "just_me": True},
        )
        db.add(original)
        await touch(original, personal)
        await db.flush()
        await mapping_mod.create_build85_mapping(
            db, **scope, personal_space_id=personal.id, personal_generation=personal.generation,
            create_request_hmac="a" * 64,
        )
        await db.commit()

    erased = await baby_api.client.delete("/api/v1/baby/data?generation=1", headers=shared.GEN)
    assert erased.status_code == 200
    generation = erased.json()["generation"]
    enrolled = await baby_api.client.post("/api/v1/baby/enroll", headers={"X-Baby-Generation": str(generation)})
    assert enrolled.status_code == 200 and enrolled.json()["active"] is True
    async with baby_api.sessions() as db:
        assert await db.get(BabySpaceMember, (family_id, "owner"))
        assert await db.get(BabyRecord, record_id) is None
        row = await mapping_mod.get_build85_mapping(db, **scope)
        assert row and row.deleted_at and row.personal_space_id is None and row.personal_record_id is None
        decision = classify_build85_create_retry(
            row, create_request_hmac="a" * 64, expected_app_user_id="owner",
            expected_family_space_id=family_id, expected_family_generation=1, expected_record_id=record_id,
        )
        assert decision.outcome == "tombstoned"


@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
@pytest.mark.parametrize("baby_api", [75], indirect=True)
@pytest.mark.asyncio
async def test_mapping_purge_is_scoped_and_existing_session_refreshes(baby_api):
    from app.domains.baby.models import BabySpace

    family_id, record_id = uuid4(), uuid4()
    async with baby_api.sessions() as db:
        db.add(BabySpace(id=family_id, kind="family", created_by="other", generation=1))
        await db.flush()
        for actor in ("owner", "other"):
            db.add(BabyLaborBuild85Mapping(
                app_user_id=actor, family_space_id=family_id, family_generation=1,
                record_id=record_id, personal_generation=1, lifecycle_id=uuid4(),
                deleted_at=datetime.now(UTC), create_request_hmac="a" * 64,
            ))
        await db.commit()
        scope = dict(family_space_id=family_id, family_generation=1, record_id=record_id)
        cached = await mapping_mod.get_build85_mapping(db, app_user_id="owner", **scope)
        assert cached is not None
        async with baby_api.sessions() as other:
            assert await mapping_mod.purge_user_build85_mappings(other, app_user_id="owner") == 1
            await other.commit()
        assert await mapping_mod.get_build85_mapping(db, app_user_id="owner", **scope) is None
        assert await mapping_mod.get_build85_mapping(db, app_user_id="other", **scope) is not None


@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
@pytest.mark.parametrize("baby_api", [75], indirect=True)
@pytest.mark.asyncio
async def test_mapping_rerun_rejects_nonnullable_personal_record(baby_api):
    async with baby_api.engine.begin() as db:
        await db.execute(text("ALTER TABLE baby_labor_build85_mappings ALTER COLUMN personal_record_id SET NOT NULL"))
    with pytest.raises(RuntimeError, match="Baby schema drift"):
        await _migration().run_migration(configured=baby_api.settings, migration_engine=baby_api.engine)


class _RetireSession:
    """Fake session for the Journal-delete retirement path: records lock order and compiled SQL."""

    def __init__(self, *, present=True, rows=()):
        self.present = present
        self.rows = list(rows)
        self.calls: list[str] = []
        self.sql: list[str] = []

    async def scalar(self, _stmt, params=None):
        self.calls.append("to_regclass")
        return self.present

    async def get(self, model, pk, *, with_for_update=False, populate_existing=False):
        assert model is BabyRecord and with_for_update
        self.calls.append("lock_record")

    async def scalars(self, stmt):
        self.calls.append("lock_mappings")
        self.sql.append(str(stmt.compile(dialect=postgresql.dialect())))
        return [row for row in self.rows if row.deleted_at is None]

    async def flush(self):
        self.calls.append("flush")


def _active_mapping(record_id, **changes):
    return BabyLaborBuild85Mapping(**({
        "app_user_id": "synthetic-author", "family_space_id": uuid4(), "family_generation": 1,
        "record_id": record_id, "personal_record_id": record_id, "personal_space_id": uuid4(),
        "personal_generation": 2, "lifecycle_id": uuid4(), "wire_revision": 1, "personal_revision": 1,
        "create_request_hmac": "a" * 64, "deleted_at": None,
    } | changes))


@pytest.mark.asyncio
async def test_retire_skips_ordinary_kinds_and_pre_075_databases():
    record = SimpleNamespace(id=uuid4(), kind="milestone", revision=1)
    db = _RetireSession()
    assert await mapping_mod.retire_build85_mappings_for_record(db, record) == 0
    assert db.calls == []
    journal = SimpleNamespace(id=uuid4(), kind="journal", revision=1)
    before_075 = _RetireSession(present=False)
    assert await mapping_mod.retire_build85_mappings_for_record(before_075, journal) == 0
    assert before_075.calls == ["to_regclass"]
    ordinary = _RetireSession()
    assert await mapping_mod.retire_build85_mappings_for_record(ordinary, journal) == 0
    assert ordinary.calls == ["to_regclass", "lock_record", "lock_mappings"]


@pytest.mark.asyncio
async def test_retire_locks_record_then_mappings_after_a_newer_phone_edit_and_keeps_stale_writes_rejected():
    record_id = uuid4()
    # A newer phone edited the entry twice: only the personal record's revision moved, not the mapping's.
    row = _active_mapping(record_id)
    original = SimpleNamespace(
        app_user_id="synthetic-author", space_id=row.personal_space_id, generation=2, revision=3,
        deleted_at=None, child_id=None, kind="journal", data={"birth_step": "check", "just_me": True})
    scope = dict(app_user_id="synthetic-author", family_space_id=row.family_space_id, family_generation=1,
                 record_id=record_id, personal_space_id=row.personal_space_id, personal_generation=2,
                 expected_lifecycle_id=row.lifecycle_id, expected_wire_revision=1, expected_personal_revision=1)

    class _Build85Session:
        async def get(self, model, pk, *, with_for_update=False, populate_existing=False):
            assert with_for_update
            return original if model is BabyRecord else row

        async def flush(self):
            pass

    # The Build 85 delete can't retire it: its personal revision is stale, and that check stays strict.
    with pytest.raises(ValueError, match="Stale"):
        await mapping_mod.tombstone_build85_mapping(_Build85Session(), **scope)
    assert row.deleted_at is None

    at = datetime(2026, 12, 13, tzinfo=UTC)
    db = _RetireSession(rows=[row])
    assert await mapping_mod.retire_build85_mappings_for_record(
        db, SimpleNamespace(id=record_id, kind="journal", revision=3), at=at) == 1
    assert db.calls == ["to_regclass", "lock_record", "lock_mappings", "flush"]
    sql = db.sql[0]
    assert "baby_labor_build85_mappings.personal_record_id =" in sql
    assert "baby_labor_build85_mappings.deleted_at IS NULL" in sql
    assert sql.index("ORDER BY") < sql.index("FOR UPDATE")
    assert row.deleted_at == row.updated_at == at
    assert (row.wire_revision, row.personal_revision) == (1, 1)

    # A second retirement (restore, or a retried delete) finds nothing active and changes nothing.
    again = _RetireSession(rows=[row])
    assert await mapping_mod.retire_build85_mappings_for_record(again, SimpleNamespace(id=record_id, kind="journal")) == 0
    assert row.deleted_at == at

    # Old create, edit and delete retries all meet the tombstone, whatever revision they carry.
    decision = classify_build85_create_retry(
        row, create_request_hmac="a" * 64, expected_app_user_id="synthetic-author",
        expected_family_space_id=row.family_space_id, expected_family_generation=1, expected_record_id=record_id)
    assert decision.outcome == "tombstoned"
    for transition in (mapping_mod.advance_build85_mapping, mapping_mod.tombstone_build85_mapping):
        for revisions in ({}, {"expected_personal_revision": 3}):
            with pytest.raises(ValueError, match="tombstoned"):
                await transition(_Build85Session(), **(scope | revisions))
    assert row.deleted_at == at and (row.wire_revision, row.personal_revision) == (1, 1)


def _client_headers(personal):
    return {"X-Baby-Client": "3", "X-Baby-Space": str(personal.id), "X-Baby-Generation": str(personal.generation)}


async def _private_check_with_mapping(baby_api, *, mapped=True):
    """A synthetic personal check mapped from a synthetic family, as a Build 85 create would leave it."""
    from app.domains.baby.access import access_for, touch
    from app.domains.baby.models import BabySpaceMember

    family_id, record_id = uuid4(), uuid4()
    async with baby_api.sessions() as db:
        personal = (await access_for(db, "owner", client="2", write=True)).target
        db.add(BabySpace(id=family_id, kind="family", created_by="other", generation=1))
        await db.flush()
        db.add(BabySpaceMember(space_id=family_id, app_user_id="owner", role="parent"))
        original = BabyRecord(
            id=record_id, app_user_id="owner", space_id=personal.id, generation=personal.generation,
            kind="journal", title="Synthetic check", body="", occurred_at=datetime.now(UTC), creation_hash="b85",
            data={"birth_step": "check", "check": {"dilation_cm": 3}, "just_me": True},
        )
        db.add(original)
        await touch(original, personal)
        await db.flush()
        if mapped:
            await mapping_mod.create_build85_mapping(
                db, app_user_id="owner", family_space_id=family_id, family_generation=1, record_id=record_id,
                personal_space_id=personal.id, personal_generation=personal.generation,
                create_request_hmac="a" * 64,
            )
        await db.commit()
        scope = dict(app_user_id="owner", family_space_id=family_id, family_generation=1, record_id=record_id)
        return SimpleNamespace(id=personal.id, generation=personal.generation), record_id, scope


async def _newer_phone_edit(baby_api, record_id):
    """A newer phone's ordinary edit: the personal record moves to revision 2, the mapping stays at 1."""
    from app.domains.baby.access import access_for, touch

    async with baby_api.sessions() as db:
        target = (await access_for(db, "owner", client="2", write=True)).target
        row = await db.get(BabyRecord, record_id, with_for_update=True)
        row.title, row.revision = "Edited on the newer phone", row.revision + 1
        await touch(row, target)
        await db.commit()


@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
@pytest.mark.parametrize("baby_api", [75, 76], indirect=True)
@pytest.mark.asyncio
async def test_journal_delete_retires_mapping_after_newer_edit_and_restore_keeps_it_retired(baby_api):
    baby_api.settings.baby_family_enabled = True
    personal, record_id, scope = await _private_check_with_mapping(baby_api)
    headers = _client_headers(personal)
    await _newer_phone_edit(baby_api, record_id)

    stale = await baby_api.client.delete(f"/api/v1/baby/records/{record_id}?revision=1", headers=headers)
    assert stale.status_code == 409, stale.text
    async with baby_api.sessions() as db:
        row = await mapping_mod.get_build85_mapping(db, **scope)
        assert row.deleted_at is None and (row.wire_revision, row.personal_revision) == (1, 1)

    gone = await baby_api.client.delete(f"/api/v1/baby/records/{record_id}?revision=2", headers=headers)
    assert gone.status_code == 204, gone.text
    async with baby_api.sessions() as db:
        record = await db.get(BabyRecord, record_id)
        row = await mapping_mod.get_build85_mapping(db, **scope)
        assert record.deleted_at is not None and record.revision == 3
        assert row.deleted_at is not None and row.personal_record_id == record_id
        assert (row.wire_revision, row.personal_revision) == (1, 1)
        retired_at = row.deleted_at

    items = (await baby_api.client.get("/api/v1/baby/trash", headers=headers)).json()["items"]
    assert [item["kind"] for item in items] == ["entry"]
    restored = await baby_api.client.post(f"/api/v1/baby/trash/{items[0]['id']}/restore", headers=headers)
    assert restored.status_code == 200, restored.text
    assert restored.json()["record"]["title"] == "Edited on the newer phone"

    async with baby_api.sessions() as db:
        record = await db.get(BabyRecord, record_id)
        assert record.deleted_at is None and record.revision == 4
        row = await mapping_mod.get_build85_mapping(db, **scope)
        assert row.deleted_at == retired_at
        decision = classify_build85_create_retry(
            row, create_request_hmac="a" * 64, expected_app_user_id="owner",
            expected_family_space_id=scope["family_space_id"], expected_family_generation=1,
            expected_record_id=record_id)
        assert decision.outcome == "tombstoned"
    # Old Build 85 edit and delete retries, at the old or the restored revision, can't touch the restored entry.
    for transition in (mapping_mod.advance_build85_mapping, mapping_mod.tombstone_build85_mapping):
        for personal_revision in (1, 4):
            async with baby_api.sessions() as db:
                with pytest.raises(ValueError, match="tombstoned"):
                    await transition(
                        db, **scope, personal_space_id=personal.id, personal_generation=personal.generation,
                        expected_lifecycle_id=row.lifecycle_id, expected_wire_revision=1,
                        expected_personal_revision=personal_revision)
                await db.rollback()
    async with baby_api.sessions() as db:
        record = await db.get(BabyRecord, record_id)
        assert record.deleted_at is None and record.revision == 4 and record.title == "Edited on the newer phone"
        # The database guard keeps the tombstone even against a direct revival.
        with pytest.raises(Exception, match="irreversible"):
            await db.execute(text(
                "UPDATE baby_labor_build85_mappings SET deleted_at = NULL WHERE record_id = :id"), {"id": record_id})


@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
@pytest.mark.parametrize("baby_api", [75], indirect=True)
@pytest.mark.asyncio
async def test_journal_delete_rolls_back_retirement_with_the_entry(baby_api, monkeypatch):
    from fastapi import HTTPException

    from app.domains.baby import router as baby_router

    baby_api.settings.baby_family_enabled = True
    personal, record_id, scope = await _private_check_with_mapping(baby_api)

    async def fail(*_args, **_kwargs):
        raise HTTPException(503, "Synthetic failure after retirement")

    keep_entry = baby_router.keep_entry
    monkeypatch.setattr(baby_router, "keep_entry", fail)
    failed = await baby_api.client.delete(
        f"/api/v1/baby/records/{record_id}?revision=1", headers=_client_headers(personal))
    assert failed.status_code == 503
    async with baby_api.sessions() as db:
        assert (await db.get(BabyRecord, record_id)).deleted_at is None
        row = await mapping_mod.get_build85_mapping(db, **scope)
        assert row.deleted_at is None
    monkeypatch.setattr(baby_router, "keep_entry", keep_entry)
    retried = await baby_api.client.delete(
        f"/api/v1/baby/records/{record_id}?revision=1", headers=_client_headers(personal))
    assert retried.status_code == 204, retried.text
    async with baby_api.sessions() as db:
        assert (await mapping_mod.get_build85_mapping(db, **scope)).deleted_at is not None


@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
@pytest.mark.parametrize("baby_api", [75], indirect=True)
@pytest.mark.asyncio
async def test_journal_delete_waits_for_a_locked_build85_edit_and_then_rejects_its_stale_revision(baby_api):
    import asyncio

    baby_api.settings.baby_family_enabled = True
    personal, record_id, scope = await _private_check_with_mapping(baby_api)
    async with baby_api.sessions() as db:
        row = await mapping_mod.get_build85_mapping(db, **scope)
        lifecycle = row.lifecycle_id
    async with baby_api.sessions() as build85:
        # A Build 85 edit holds the record and mapping locks, in that order, until it commits.
        await mapping_mod.advance_build85_mapping(
            build85, **scope, personal_space_id=personal.id, personal_generation=personal.generation,
            expected_lifecycle_id=lifecycle, expected_wire_revision=1, expected_personal_revision=1)
        original = await build85.get(BabyRecord, record_id)
        original.revision = 2
        delete = asyncio.create_task(baby_api.client.delete(
            f"/api/v1/baby/records/{record_id}?revision=1", headers=_client_headers(personal)))
        await asyncio.sleep(0.3)
        assert not delete.done()
        await build85.commit()
    gone = await asyncio.wait_for(delete, 30)
    assert gone.status_code == 409, gone.text
    async with baby_api.sessions() as db:
        row = await mapping_mod.get_build85_mapping(db, **scope)
        assert row.deleted_at is None and (row.wire_revision, row.personal_revision) == (2, 2)


@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
@pytest.mark.parametrize("baby_api", [75], indirect=True)
@pytest.mark.asyncio
async def test_ordinary_journal_delete_and_restore_leave_mappings_alone(baby_api):
    baby_api.settings.baby_family_enabled = True
    personal, record_id, scope = await _private_check_with_mapping(baby_api)
    headers = _client_headers(personal)
    saved = await baby_api.client.post("/api/v1/baby/records", headers=headers, json=shared.payload())
    assert saved.status_code == 200, saved.text
    gone = await baby_api.client.delete(f"/api/v1/baby/records/{saved.json()['id']}?revision=1", headers=headers)
    assert gone.status_code == 204, gone.text
    items = (await baby_api.client.get("/api/v1/baby/trash", headers=headers)).json()["items"]
    restored = await baby_api.client.post(f"/api/v1/baby/trash/{items[0]['id']}/restore", headers=headers)
    assert restored.status_code == 200, restored.text
    async with baby_api.sessions() as db:
        assert (await mapping_mod.get_build85_mapping(db, **scope)).deleted_at is None


@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
@pytest.mark.parametrize("baby_api", [74], indirect=True)
@pytest.mark.asyncio
async def test_private_check_delete_and_restore_work_before_migration_075(baby_api):
    baby_api.settings.baby_family_enabled = True
    personal, record_id, _scope = await _private_check_with_mapping(baby_api, mapped=False)
    headers = _client_headers(personal)
    async with baby_api.sessions() as db:
        assert await build85_mapping_storage_available(db) is False
    gone = await baby_api.client.delete(f"/api/v1/baby/records/{record_id}?revision=1", headers=headers)
    assert gone.status_code == 204, gone.text
    items = (await baby_api.client.get("/api/v1/baby/trash", headers=headers)).json()["items"]
    restored = await baby_api.client.post(f"/api/v1/baby/trash/{items[0]['id']}/restore", headers=headers)
    assert restored.status_code == 200, restored.text
    async with baby_api.sessions() as db:
        assert (await db.get(BabyRecord, record_id)).deleted_at is None


async def _second_parent_keeps_family(baby_api):
    from app.domains.baby.models import BabySpaceMember

    personal, record_id, scope = await _private_check_with_mapping(baby_api)
    async with baby_api.sessions() as db:
        db.add(BabySpaceMember(space_id=scope["family_space_id"], app_user_id="other", role="parent"))
        await db.commit()
    return personal, record_id, scope


_ERASED_METADATA = ("personal_generation", "lifecycle_id", "wire_revision", "personal_revision", "create_request_hmac")


async def _has_076(baby_api):
    async with baby_api.sessions() as db:
        return await db.scalar(text("SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = 76)"))


@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
@pytest.mark.parametrize("baby_api", [75, 76], indirect=True)
@pytest.mark.asyncio
async def test_baby_only_erase_while_another_parent_keeps_the_family_leaves_only_a_blocking_marker(baby_api):
    from app.domains.baby.access import access_for, touch
    from app.domains.baby.models import BabySpaceMember

    baby_api.settings.baby_family_enabled = True
    personal, record_id, scope = await _second_parent_keeps_family(baby_api)
    family_id = scope["family_space_id"]
    async with baby_api.sessions() as db:
        lifecycle = (await mapping_mod.get_build85_mapping(db, **scope)).lifecycle_id

    # The Build 85 phone's own Baby-only erase: the family stays, with both parents.
    erased = await baby_api.client.delete("/api/v1/baby/data?generation=1", headers=shared.GEN)
    assert erased.status_code == 200, erased.text
    async with baby_api.sessions() as db:
        assert await db.get(BabySpace, family_id) is not None
        assert await db.get(BabySpace, personal.id) is None
        for actor in ("owner", "other"):
            assert (await db.get(BabySpaceMember, (family_id, actor))).status == "active"
        assert await db.get(BabyRecord, record_id) is None
        row = await mapping_mod.get_build85_mapping(db, **scope)
        assert row is not None and row.deleted_at is not None
        # Nothing ties the marker to the erased personal space or entry.
        assert row.personal_space_id is None and row.personal_record_id is None
        if await _has_076(baby_api):
            # Only the key and deleted_at remain: no request HMAC, lifecycle, revisions or creation time.
            assert all(getattr(row, name) is None for name in _ERASED_METADATA)
            assert row.created_at == row.updated_at == row.deleted_at

    # A stale family create retry is refused whatever request it carries, so the request HMAC isn't what stops it.
    for request_hmac in ("a" * 64, "b" * 64):
        decision = classify_build85_create_retry(
            row, create_request_hmac=request_hmac, expected_app_user_id="owner",
            expected_family_space_id=family_id, expected_family_generation=1, expected_record_id=record_id)
        assert decision.outcome == "tombstoned"
    for transition in (mapping_mod.advance_build85_mapping, mapping_mod.tombstone_build85_mapping):
        async with baby_api.sessions() as db:
            with pytest.raises(ValueError, match="tombstoned"):
                await transition(
                    db, **scope, personal_space_id=personal.id, personal_generation=personal.generation,
                    expected_lifecycle_id=lifecycle, expected_wire_revision=1, expected_personal_revision=1)
            await db.rollback()

    # After she enrolls again, even an entry with the erased ID in her new personal space can't be mapped back.
    generation = erased.json()["generation"]
    enrolled = await baby_api.client.post("/api/v1/baby/enroll", headers={"X-Baby-Generation": str(generation)})
    assert enrolled.status_code == 200 and enrolled.json()["active"] is True
    async with baby_api.sessions() as db:
        fresh = (await access_for(db, "owner", client="2", write=True)).target
        assert fresh.id != personal.id
        revived = BabyRecord(
            id=record_id, app_user_id="owner", space_id=fresh.id, generation=fresh.generation,
            kind="journal", title="Synthetic replay", body="", occurred_at=datetime.now(UTC), creation_hash="b85",
            data={"birth_step": "check", "just_me": True},
        )
        db.add(revived)
        await touch(revived, fresh)
        await db.flush()
        with pytest.raises(ValueError, match="tombstoned"):
            await mapping_mod.create_build85_mapping(
                db, **scope, personal_space_id=fresh.id, personal_generation=fresh.generation,
                create_request_hmac="a" * 64)
        await db.rollback()
    async with baby_api.sessions() as db:
        row = await mapping_mod.get_build85_mapping(db, **scope)
        assert row.deleted_at is not None and row.personal_record_id is None and row.personal_space_id is None
        if await _has_076(baby_api):
            assert all(getattr(row, name) is None for name in _ERASED_METADATA)


@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
@pytest.mark.parametrize("baby_api", [75, 76], indirect=True)
@pytest.mark.asyncio
async def test_full_account_delete_removes_the_marker_while_another_parent_keeps_the_family(privacy_api):
    from app.domains.baby.models import BabySpaceMember
    from app.models.identity import AppUser

    privacy_api.settings.baby_family_enabled = True
    _personal, _record_id, scope = await _second_parent_keeps_family(privacy_api)
    family_id = scope["family_space_id"]

    deleted = await privacy_api.client.delete("/api/users/me")
    assert deleted.status_code == 202, deleted.text
    async with privacy_api.sessions() as db:
        assert await db.get(AppUser, "owner") is None
        assert await db.get(BabySpace, family_id) is not None
        assert (await db.get(BabySpaceMember, (family_id, "other"))).status == "active"
        assert await mapping_mod.get_build85_mapping(db, **scope) is None
        assert await db.scalar(select(BabyLaborBuild85Mapping.record_id).where(
            BabyLaborBuild85Mapping.app_user_id == "owner")) is None


@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_minimized_marker_cannot_take_back_metadata_and_live_rows_keep_it(baby_api):
    baby_api.settings.baby_family_enabled = True
    _personal, record_id, scope = await _private_check_with_mapping(baby_api)
    async with baby_api.sessions() as db:
        # A live mapping still needs every field the Build 85 write checks use.
        with pytest.raises(Exception, match="ck_baby_b85_map_live_metadata"):
            await db.execute(text(
                "UPDATE baby_labor_build85_mappings SET create_request_hmac = NULL WHERE record_id = :id"),
                {"id": record_id})
        await db.rollback()

    erased = await baby_api.client.delete("/api/v1/baby/data?generation=1", headers=shared.GEN)
    assert erased.status_code == 200, erased.text
    async with baby_api.sessions() as db:
        await db.execute(text("""UPDATE baby_labor_build85_mappings
            SET create_request_hmac = :hmac, lifecycle_id = :lifecycle, wire_revision = 3, personal_revision = 3,
                personal_generation = 1, created_at = now() - interval '1 day'
            WHERE record_id = :id"""), {"hmac": "c" * 64, "lifecycle": uuid4(), "id": record_id})
        await db.commit()
    async with baby_api.sessions() as db:
        with pytest.raises(Exception, match="irreversible"):
            await db.execute(text(
                "UPDATE baby_labor_build85_mappings SET deleted_at = NULL WHERE record_id = :id"), {"id": record_id})
        await db.rollback()
    async with baby_api.sessions() as db:
        row = await mapping_mod.get_build85_mapping(db, **scope)
        assert row.deleted_at is not None and row.personal_record_id is None and row.personal_space_id is None
        assert all(getattr(row, name) is None for name in _ERASED_METADATA)


@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
@pytest.mark.parametrize("baby_api", [75], indirect=True)
@pytest.mark.asyncio
async def test_migration_076_leaves_earlier_markers_alone_and_old_writers_keep_working(baby_api):
    baby_api.settings.baby_family_enabled = True
    _personal, erased_id, erased_scope = await _private_check_with_mapping(baby_api)
    erased = await baby_api.client.delete("/api/v1/baby/data?generation=1", headers=shared.GEN)
    assert erased.status_code == 200, erased.text
    enrolled = await baby_api.client.post(
        "/api/v1/baby/enroll", headers={"X-Baby-Generation": str(erased.json()["generation"])})
    assert enrolled.status_code == 200, enrolled.text

    await _minimize_migration().run_migration(configured=baby_api.settings, migration_engine=baby_api.engine)
    await _minimize_migration().run_migration(configured=baby_api.settings, migration_engine=baby_api.engine)
    # 075's own verification, run again on every deploy, still passes.
    await _migration().run_migration(configured=baby_api.settings, migration_engine=baby_api.engine)
    async with baby_api.sessions() as db:
        # No backfill: a marker erased before 076 keeps its metadata until an approved cleanup.
        row = await mapping_mod.get_build85_mapping(db, **erased_scope)
        assert row.create_request_hmac == "a" * 64 and row.lifecycle_id is not None

    # The current writer creates and advances a live mapping exactly as before 076.
    personal, record_id, scope = await _private_check_with_mapping(baby_api)
    async with baby_api.sessions() as db:
        row = await mapping_mod.get_build85_mapping(db, **scope)
        assert all(getattr(row, name) is not None for name in _ERASED_METADATA)
        lifecycle = row.lifecycle_id
        advanced = await mapping_mod.advance_build85_mapping(
            db, **scope, personal_space_id=personal.id, personal_generation=personal.generation,
            expected_lifecycle_id=lifecycle, expected_wire_revision=1, expected_personal_revision=1)
        assert (advanced.wire_revision, advanced.personal_revision) == (2, 2)
        await db.rollback()

    await _minimize_migration().revert_migration(migration_engine=baby_api.engine)
    await _migration().run_migration(configured=baby_api.settings, migration_engine=baby_api.engine)
    async with baby_api.sessions() as db:
        assert await mapping_mod.get_build85_mapping(db, **scope) is not None

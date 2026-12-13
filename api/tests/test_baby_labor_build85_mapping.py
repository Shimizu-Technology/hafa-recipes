"""Focused tests for #1114 Build 85 private check mapping storage (migration 075)."""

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


def _migration():
    return importlib.import_module("migrations.075_add_baby_labor_build85_mappings")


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
    def __init__(self, *, has_074=True, has_075=False, schema_valid=True):
        self.has_074 = has_074
        self.has_075 = has_075
        self.schema_valid = schema_valid
        self.pkey = "PRIMARY KEY (app_user_id, family_space_id, family_generation, record_id)"
        self.guard_ok = True
        self.guard_body = _migration().GUARD_BODY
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
            if version == 74:
                return self.has_074
            if version == 75:
                return self.has_075
        if "pg_get_constraintdef" in sql:
            return self.pkey
        if "SELECT prosrc" in sql:
            return self.guard_body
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
    assert set(mod.CONSTRAINTS[BUILD85_MAPPING_TABLE_NAME]) == expected_constraints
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

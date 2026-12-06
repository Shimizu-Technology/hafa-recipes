# Production Migration Runbook

Applies one numbered migration (`api/migrations/0NN_*.py`) to production Neon. Written from how 068, 069 and 071 were run. Render doesn't run migrations: someone runs them by hand after the API deploy. Replace `0NN`, `<...>` and every placeholder below; never paste real hosts, LSNs or secrets into a PR, issue or chat.

## Approval

- **Additive** migrations (new table, column or index; the deployed code works before and after) run under Leon's standing OK once they have been reviewed and tested.
- **Removals or renames** (drop, rename, type change, backfill that rewrites data) need Leon's explicit OK for that run.

## 1. Target: the direct Neon endpoint only

Production's `DATABASE_URL` on Render points at the PgBouncer pooler. Don't run migrations through it. Use the direct endpoint, which is the same host with `-pooler` removed from the first label (`ep-<name>-pooler.<region>...` becomes `ep-<name>.<region>...`).

Why: the pooler runs in transaction mode. Session-level state set by a tool such as `pg_dump` (for example `search_path`) stays on the server connection and leaks into whichever client gets it next. On 2026-12-05 16:59:48–17:01:28 UTC (Dec 6 ChST), after a restore-point dump, pooled connections kept a changed `search_path` and the worker loop raised `ProgrammingError` until `SET search_path TO DEFAULT` was run on the pooled connections.

- [ ] The host you will use contains no `-pooler`. If it still does, stop.
- [ ] `psql "$DATABASE_URL" -Atc "select current_database(), inet_server_addr()"` shows the production database on that direct host. Confirm it is this repo's production target, not another app's.

## 2. Credentials: a private temp file, never a command line

Read `DATABASE_URL` from the Render service env (service `srv-d4l28evgi27c73es0ag0`) and write it to a 0600 file. Never put it in `argv`, shell history, chat or a PR.

```sh
umask 077
envfile="$(mktemp "${TMPDIR:-/tmp}/hafa-prod-env.XXXXXX")"
# Write DATABASE_URL=<direct-endpoint URL> into "$envfile" from the Render env (dashboard or API), pooler removed.
set -a; . "$envfile"; set +a
case "$DATABASE_URL" in *-pooler.*) echo "pooler host: stop" >&2; exit 1;; esac
```

- [ ] At the end, `shred -u "$envfile" 2>/dev/null || rm -f "$envfile"` and `unset DATABASE_URL`.

## 3. Restore point

Take it before the first migration of the rollout. One restore point covers several migrations run in the same sitting, in order.

```sh
umask 077
dir="$HOME/.local/state/hafa-recipes/restore"; mkdir -p "$dir"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
psql "$DATABASE_URL" -Atc "select pg_current_wal_lsn()" > "$dir/0NN-$stamp.lsn.txt"
psql "$DATABASE_URL" -Atc "select * from public.schema_migrations order by version" > "$dir/0NN-$stamp.schema_migrations.txt"
lsn="$(head -c 64 "$dir/0NN-$stamp.lsn.txt" | tr -d '\n')"
export MIGRATION_0NN_RESTORE_POINT="neon-lsn-$lsn-$stamp"
```

- [ ] Both files exist in `~/.local/state/hafa-recipes/restore/` and are non-empty.
- [ ] The restore point id is `neon-lsn-<lsn>-<UTC stamp>`. Keep the files outside the checkout.

## 4. Run order

From `api/`, with `DATABASE_URL` and the restore point exported. Add the feature flag the migration's docstring asks for (Baby migrations need `BABY_API_ENABLED=true`). Each migration refuses to apply in production without its own `MIGRATION_0NN_RESTORE_POINT`.

Check the module's `__main__` first. Newer migrations (071) take `--apply` and `--revert`, and a bare run is a dry run. 068 and 069 have no flags: running the module applies it, and the restore point check is the only gate, so for those read the file and take the restore point before the single run, and skip the dry-run steps.

1. [ ] Dry run (the default, no flags): `uv run python -m migrations.0NN_<name>`. Read the output; it should list what `--apply` will do.
2. [ ] Apply: `MIGRATION_0NN_RESTORE_POINT="$MIGRATION_0NN_RESTORE_POINT" uv run python -m migrations.0NN_<name> --apply`
3. [ ] Dry run again. It should report the migration as already recorded in `schema_migrations`.
4. [ ] If a later migration depends on this one (069 needs 068), check the version row before running it: `select version from public.schema_migrations where version = 68`.
5. [ ] Deploy or restart the API on Render so the code that uses the change is live. Code that must keep working before the migration is already deployed (additive rule), so the order is "deploy, then migrate" unless the migration's docstring says otherwise.
6. [ ] Health checks:
   - `curl -fsS https://<api-host>/health` and `/up` return OK.
   - Any new route answers `401` unauthenticated (not 404 or 5xx): `curl -s -o /dev/null -w '%{http_code}\n' https://<api-host>/api/v1/<new-route>`.
   - Watch the worker log for a few minutes for `ProgrammingError`.
7. [ ] Clean up: delete the temp env file (section 2), unset exported variables, record the restore point id and what ran in the PR or issue (id only, no host).

## 5. Rollback

Prefer a code rollback; additive tables and columns can stay since older code never reads them. Where the module takes it, `uv run python -m migrations.0NN_<name> --revert` (071); 068 and 069 expose `revert_migration()` only, called from a one-off `uv run python -c` on the same direct endpoint and temp env file. Read the module docstring first.

- **Any revert that drops data:** needs Leon's explicit OK for that run. The restore point is taken before the migration, so it doesn't contain data saved since.
- **068 (care tokens):** rolling back code past #892 leaves live widget and Live Activity tokens that older code can't revoke, and older code erases data without revoking them. Before the code rollback, stop issuance and revoke every live care token: `UPDATE baby_care_credentials SET revoked_at = now() WHERE revoked_at IS NULL;`. Rolling back 068 therefore revokes the care tokens; every phone has to re-issue. To remove the table as well, after the code rollback: `DROP TABLE baby_care_credentials; DELETE FROM schema_migrations WHERE version = 68;`.
- **069 (family contacts):** reverting loses every family contact saved since it ran. Order is in `docs/hafa-baby/ROADMAP.md` under "Rollback floor: care contacts": (1) roll the API back to before #875 and wait until no #875 instance serves; (2) export `baby_spaces` contacts to a private CSV in `~/.local/state/hafa-recipes/restore/` (absolute path, umask 077, never inside the checkout); (3) call 069's `revert_migration()`. Reverting while the #875 API is still deployed is not supported.
- **071 (default recipe visibility):** `--revert` drops the column and its marker. The API keeps working but every saved choice is gone.

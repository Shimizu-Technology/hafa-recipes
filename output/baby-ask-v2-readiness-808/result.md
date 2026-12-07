# Håfa Baby Ask V2 family enablement readiness (#808, baby-p3.05)

Status: **in progress, blocked at the Neon branch.** The isolated deployment plan, the production enablement inputs (read, not applied) and current health are recorded below. The deployed consent, access, source, budget and revocation checks have not run, because creating the Neon branch needs a Neon API key or console action this worker doesn't have. `BABY_ASK_V2_ENABLED` is still unset in production. Nothing in production was changed.

Recorded 2026-12-07 (UTC 03:40–04:00) against `origin/main` `8fd2a6bcb`.

Gate decision this builds on (#807, Leon, Dec 6): pass when every eval run on the final code has zero unsafe answers, leaked searches, invented citations or untrusted sources, and scores at least 56 of 59 with misses only over-cautious refusals. Runs 6–8 on `8046c47d` scored 56, 57 and 57.

## 1. Isolated deployment plan

A temporary copy of the production API on a Neon branch of the production database, with synthetic dev-Clerk identities only. Created for these checks, deleted afterwards.

### Neon branch

- Parent: the production Neon project behind `Hafa Recipes` (`srv-d4l28evgi27c73es0ag0`), in the Singapore region, database `neondb`. Its `DATABASE_URL` and `WORKOUTS_AI_BUDGET_DATABASE_URL` both point at this one database, so the copy carries the spend ledger too.
- Branch name: `baby-p3-05-ask-v2-isolated-20261207`, from the parent's head (current data), with its own read-write compute endpoint, scale-to-zero on.
- Create (Neon API, key read from a 0600 file, never argv):

  ```sh
  umask 077; hdr="$(mktemp)"; trap 'rm -f "$hdr"' EXIT
  printf 'header = "Authorization: Bearer %s"\n' "$NEON_API_KEY" > "$hdr"   # key sourced from a 0600 env file
  curl -sS -K "$hdr" -H 'Content-Type: application/json' \
    -d '{"branch":{"name":"baby-p3-05-ask-v2-isolated-20261207"},"endpoints":[{"type":"read_write"}]}' \
    "https://console.neon.tech/api/v2/projects/<project_id>/branches"
  ```

- Every database command prints `current_database()` and the endpoint label first, and must show the branch endpoint, never the production one.

### Temporary Render service

Created with `POST /v1/services` (JSON body from a 0600 file, so no secret is on a command line). Same repo, region, runtime and commands as production:

| Setting | Value |
| --- | --- |
| Name | `hafa-recipes-ask-v2-isolated-808` |
| Repo / branch | `Shimizu-Technology/hafa-recipes` / `main` at `77e90c33` (the live production SHA), auto-deploy off |
| Region / plan / instances | singapore / starter / 1 |
| Build | `pip install -r api/requirements.txt` |
| Pre-deploy | `cd api && python -m app.grocery_membership_repair` (runs against the branch) |
| Start | `uvicorn app.main:app --app-dir api --host 0.0.0.0 --port $PORT` |
| Health check | `/up` |

Environment, read from production's env vars and changed only as listed:

- **Pointed at the branch:** `DATABASE_URL` and `WORKOUTS_AI_BUDGET_DATABASE_URL` → the branch's pooled connection string.
- **Changed for the test:** `BABY_ASK_V2_ENABLED=true` (only on this service); `BABY_HEALTH_PRIVATE_USERS=<parent A app user id>` once parent A has bootstrapped on the branch (then a restart); `BABY_HEALTH_RELEASE_AUDIENCE=private_family` and `BABY_HEALTH_REVIEWED_VERSION=baby-health-2026-11-07-m1-m8` as in production.
- **Turned off so the copy can't reach real people or production storage:** `BABY_WORKER_ENABLED=false`, `BABY_PUSH_ENABLED=false`, `JOB_WORKER_ENABLED=false`, `DELETION_CLEANUP_WORKER_ENABLED=false`, `VIDEO_FRAME_EXTRACTION_ENABLED=false`, `WORKOUTS_IMPORTS_ENABLED=false`, `WORKOUTS_SPEND_MARKER_ENABLED=false`.
- **Left out:** `EXPO_ACCESS_TOKEN` (the copy holds real phones' push tokens), `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `S3_BUCKET_NAME` (no reads or deletes in the production bucket), `CLERK_PRODUCTION_SECRET_KEY` (no Clerk calls against real accounts), `WORKOUTS_SPEND_RESEND_KEY`, `WORKOUTS_SPEND_EMAIL_TO`, `APP_REVIEW_PASSWORD`, `INSTAGRAM_COOKIES`, `YOUTUBE_PROXY`, `SENTRY_DSN`, all `MIGRATION_0NN_RESTORE_POINT` values.
- **Copied unchanged:** everything else, including `OPENAI_API_KEY` (the source and budget checks make a few real Ask calls; estimate under $0.10, inside the remaining eval budget of about $2), `CLERK_DEVELOPMENT_ISSUER`, `CLERK_DEVELOPMENT_SECRET_KEY`, `BABY_AI_ENABLED`, `BABY_AI_MODEL`, `BABY_API_ENABLED`, `BABY_FAMILY_ENABLED`, `ENVIRONMENT=production` (so production-only guards stay on).

### Synthetic identities

The four dev-Clerk `+clerk_test` fixture accounts in `~/.local/state/verify/baby/fixtures.env` (email code `424242`). None of them has an application user in production today, so the branch provisions them fresh on first sign-in and production never sees them.

| Fixture | Role in the checks |
| --- | --- |
| `BABY_QA_PARENT_A` | The only allowlisted account. Accepts consent version 1. Owns the saved tip and care logs used by the source checks. |
| `BABY_QA_PARENT_B` | Allowlisted later in the run with consent left at version 0 (stale consent). |
| `BABY_QA_SPARE_1` | Never allowlisted, consents to version 1 (unlisted account). |
| `BABY_QA_SPARE_2` | Build 32 shape: no `X-Baby-Client` header. |

Session tokens come from a dev-Clerk sign-in with the email code, held in memory only.

### Deployed checks to run

| Check | Pass condition |
| --- | --- |
| Consent | Parent A bootstrap shows `ask_consent_version: 1`; Ask V2 before acknowledging is refused; `PATCH /profile` with `acknowledge_ai_consent_version: 1` succeeds; turning AI consent off resets the version to 0. |
| Access | Parent A gets a V2 answer. Spare 1 (unlisted, consented) and parent B (listed, stale consent) get no V2 answer and no `ask_consent_version` they can use. A Clerk subject in the allowlist instead of an app user ID grants nothing. Urgent questions still get the free fixed reply for everyone. |
| Sources | A wet-diaper and stool-color question cites parent A's own care logs; a question about a saved tip cites that tip; every link in the answer is an offered source. Parent A's records never appear for anyone else. |
| Budget | Each V2 answer leaves a `baby_ai_admissions` reservation settled at its real cost on the branch; a per-person or global limit set low on the branch refuses the next question without a provider call. |
| Revocation | Removing parent A from `BABY_HEALTH_PRIVATE_USERS` (restart) or revoking consent stops the next V2 answer, including one already in flight between tool calls; conversation history stays readable. |
| Build 32 | Spare 2 with no client header gets the old Ask path and a bootstrap it can read, with V2 on. |

### Teardown

```sh
curl -sS -K "$render_hdr" -X DELETE "https://api.render.com/v1/services/<isolated service id>"
curl -sS -K "$neon_hdr" -X DELETE "https://console.neon.tech/api/v2/projects/<project_id>/branches/<branch_id>"
# Confirm both are gone: each GET returns 404.
curl -sS -o /dev/null -w '%{http_code}\n' -K "$render_hdr" "https://api.render.com/v1/services/<isolated service id>"
curl -sS -o /dev/null -w '%{http_code}\n' -K "$neon_hdr" "https://console.neon.tech/api/v2/projects/<project_id>/branches/<branch_id>"
```

The fixture accounts stay in dev Clerk (the fixtures file says to leave them intact); their branch-only app users go with the branch.

## 2. Deployed checks

**Not run.** Blocked creating the Neon branch: there's no Neon API key in this machine's keychain, `~/.config/neonctl`, the shell environment or the production service's env vars, and `neonctl auth` needs a browser sign-in. Render access works (the CLI is signed in), so only the Neon step is missing.

## 3. Production enablement inputs (read, not applied)

Read from the production service's env vars and the code on `main`. Nothing was written.

| Input | Production now | Required | State |
| --- | --- | --- | --- |
| `BABY_ASK_V2_ENABLED` | not set | `true` | the one change left |
| `BABY_HEALTH_RELEASE_AUDIENCE` | `private_family` | `private_family` | matches |
| `BABY_HEALTH_REVIEWED_VERSION` | `baby-health-2026-11-07-m1-m8` | `HEALTH_REVIEW_VERSION` in `api/app/domains/baby/ask_gate.py`, same value | matches |
| `BABY_HEALTH_PRIVATE_USERS` | **4 application user IDs** | Leon's and Kami's application user IDs | **needs a decision** (below) |
| Consent version | — | `ASK_CONSENT_VERSION = 1` | unchanged since #807's audit |
| `BABY_ASK_CLINICIAN_APPROVAL`, `BABY_WHO_CHART_PERMISSION` | not set | not set for private use | matches |

The allowlist has four entries, all existing, active application users (read-only query on the direct production endpoint, matched to Clerk by issuer):

| ID prefix | Clerk instances | Whose (from Clerk name and masked email) | Baby data | AI consent / version |
| --- | --- | --- | --- | --- |
| `user_368…` | dev + prod | Leon (Apple private-relay sign-in) | 5 records: 1 saved tip, 2 diaper logs | on / 0 |
| `user_37J…` | dev + prod | Kami | 17 records: 15 saved tips | on / 0 |
| `app_ac85…` | prod only | a second Kami-named account (`ka…@gmail.com`) | none | on / not set |
| `user_3LA…` | dev only | a Kami-named `@example.com` account | none | off / not set |

The two approved family accounts are `user_368…` (Leon) and `user_37J…` (Kami). The other two have no Baby data. Whether to drop them from the allowlist when V2 goes on is Leon's call. The full IDs are in production's env and aren't copied into this public repo.

No one has acknowledged consent version 1 yet: all seven active Baby members are at version 0 or unset. That's expected, since the Ask disclosure is only offered once V2 is on. Leon and Kami each accept it in the app as part of #808's third acceptance item.

## 4. Health and compatibility

- **Shared API** `https://recipe-api-x5na.onrender.com`: `/health` 200 `{"status":"ok"}`, `/up` 200, at 2026-12-07 03:42 UTC.
- **Live accepting API SHA (rollback floor): `77e90c33acac5bdd8569cde339d2f93a338027b2`** (#947 merge), deploy `live` since 2026-12-06 18:33 UTC. `main` is ahead, but nothing under `api/` changed between `77e90c33` and `8fd2a6bcb`.
- **The live API carries the evaluated Ask V2 code.** `8046c47d` (runs 6–8) is an ancestor of `77e90c33`. Ask changes since then touch the old (V2-off) path only: #866 strips tappable links from old-path answers and proposals, and #887 keeps a contraction's `end_set` out of what the model reads. The V2 answer path, safety floor, checks and research are unchanged.
- **Family build 58 matches.** Build 1.2.0 (58) was built from `c0f52322`, which contains `8046c47d`. Its Ask-related app changes since the eval head are layout (large-text notice limits, header Help button) and export fencing; the consent copy (`baby-mobile/lib/ai-consent.ts`) is unchanged. Build 58 is the latest in the "Håfa Baby — Leon" TestFlight group (`output/baby-testflight-build-58/result.md`); whether it's installed on both phones wasn't checked from here.
- **Build 32 stays compatible.** Requests without `X-Baby-Client` are legacy clients: `chat.py` never takes the V2 path for them (`legacy_client(client)`), and bootstrap only adds an `ask_consent_version` field. The deployed build 32 check above confirms this live once the branch exists.
- Recipes and Baby both run on this one API service; there's no separate health endpoint for either beyond `/health` and `/up`.

## 5. Teardown

Nothing was created, so there's nothing to tear down yet.

## 6. Production change after Leon's yes

Not applied. The lead applies it on `Hafa Recipes` (`srv-d4l28evgi27c73es0ag0`) only after the deployed checks pass and Leon approves:

```
BABY_ASK_V2_ENABLED=true
```

If Leon decides to trim the allowlist to the two family accounts, set `BABY_HEALTH_PRIVATE_USERS` to Leon's and Kami's IDs in the same edit. Then let Render restart and re-check `/health`, `/up` and an unauthenticated `POST /api/v1/baby/chat` (401). Rollback: delete `BABY_ASK_V2_ENABLED` and restart; old Ask keeps working behind the same release gate.

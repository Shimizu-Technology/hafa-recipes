# Håfa API

The shared FastAPI service supports Håfa Recipes and the independently gated Håfa Workouts domain. The Python distribution is `hafa-api`; existing `app` imports, deploy directory, Render address and Recipes API contracts remain compatible with released clients. Workouts routes and optional migrations are disabled in production until their separate rollout checks pass. See [the architecture and rollout](../docs/hafa-workouts/ARCHITECTURE.md).

FastAPI backend for extracting structured recipes from cooking videos and recipe websites using AI.

## Quick Start

```bash
# Install dependencies (creates .venv automatically)
uv sync

# Copy environment template
cp .env.example .env
# Edit .env with your credentials

# Run the server
uv run uvicorn app.main:app --reload --host 0.0.0.0

# Or activate venv and run directly
source .venv/bin/activate
uvicorn app.main:app --reload --host 0.0.0.0
```

Server runs at `http://localhost:8000`

## Environment Variables

Create a `.env` file:

```bash
# Database (required)
DATABASE_URL=postgresql://user:pass@host/dbname
DATABASE_USE_SSL=true

# OpenAI - pinned recipe AI, transcription, and speech (required)
OPENAI_API_KEY=sk-...
RECIPE_EXTRACTION_MODEL=gpt-5.6-luna
RECIPE_EXTRACTION_FALLBACK_MODEL=gpt-5.6-terra
OCR_MODEL=gpt-5.6-luna
OCR_FALLBACK_MODEL=gpt-5.6-terra
RECIPE_CHAT_MODEL=gpt-5.6-luna
COOKING_CHAT_MODEL=gpt-5.6-luna
ENRICHMENT_MODEL=gpt-5.6-luna
AI_CANARY_MODELS={}
AI_CANARY_PERCENTAGES={}
AI_DISABLED_CAPABILITIES=

# Clerk Auth (required; both are accepted during the migration)
CLERK_DEVELOPMENT_ISSUER=https://your-development-instance.clerk.accounts.dev
CLERK_DEVELOPMENT_SECRET_KEY=sk_test_...
CLERK_PRODUCTION_ISSUER=https://clerk.hafa-recipes.com
CLERK_PRODUCTION_SECRET_KEY=sk_live_...
CLERK_PRIMARY_ENVIRONMENT=development

# AWS S3 - thumbnail storage (recommended)
AWS_ACCESS_KEY_ID=AKIA...
AWS_SECRET_ACCESS_KEY=...
AWS_REGION=us-east-1
S3_BUCKET_NAME=your-bucket-name
# Optional CloudFront origin for recipe-image delivery
RECIPE_MEDIA_BASE_URL=https://media.example.com

# Instagram Authentication (for video extraction)
# Required for Instagram videos - export cookies from logged-in browser
# Can be raw cookie content or path to cookies.txt file
INSTAGRAM_COOKIES=# Netscape HTTP Cookie File...

# Sentry Error Monitoring (optional but recommended)
# Get DSN from: Sentry Dashboard → hafa-recipes-api → Settings → Client Keys
SENTRY_DSN=https://xxx@xxx.ingest.sentry.io/xxx

# Optional
ENVIRONMENT=development
# CORS_ORIGINS=https://hafa-recipes.com,https://www.hafa-recipes.com
# ENABLE_SENTRY_DEBUG=false
```

The API role must be able to read bucket versioning and permanently remove
versioned objects: `s3:GetBucketVersioning`, `s3:ListBucketVersions`,
`s3:DeleteObject`, and `s3:DeleteObjectVersion`, in addition to its upload and
read permissions. Chat and account cleanup fail safely and retry when those
permissions are unavailable; they do not report a delete marker as a permanent
image purge.

Before `BABY_VIDEO_UPLOADS_ENABLED`, the role also needs `s3:AbortMultipartUpload`,
`s3:ListMultipartUploadParts` and, on the bucket itself, `s3:ListBucketMultipartUploads`.
Once the flag is on, Baby media cleanup fails and retries without them.

## Error Monitoring (Sentry)

Sentry captures errors, performance data, and Instagram auth failures.

### Setup
1. Create a Sentry project for FastAPI (`hafa-recipes-api`)
2. Copy the DSN to your `.env` file
3. Add `SENTRY_DSN` to Render environment variables for production

### Testing
Visit `http://localhost:8000/sentry-debug` to trigger a test error in development. In non-development environments, set `ENABLE_SENTRY_DEBUG=true` temporarily before testing.

### What's Monitored
- All unhandled exceptions
- Instagram extraction failures (tagged with `platform:instagram`)
- API performance (20% sampled)

## Instagram Cookie Setup

Instagram requires authentication to extract videos. To enable:

1. **Install browser extension**: [Get cookies.txt LOCALLY](https://chrome.google.com/webstore/detail/get-cookiestxt-locally/)
2. **Log into Instagram** in your browser
3. **Go to instagram.com** and export cookies with the extension
4. **Add to Render**: Paste entire content as `INSTAGRAM_COOKIES` environment variable

**Expiration**: Cookies last ~1 year. Refresh when you see "login required" errors in logs.

**Security**: Use a dedicated Instagram account if concerned about flagging.

## How It Works

### Video Extraction
```
User pastes video URL → yt-dlp downloads audio → Whisper transcribes
    → Luna extracts recipe (Terra fallback) → Thumbnail uploaded to S3 → Saved to PostgreSQL
```

### Website Extraction
```
User pastes website URL → Fetch HTML → Parse JSON-LD (or AI fallback)
    → Detect ingredient sections (WPRM/Tasty Recipes/Hearst Media)
    → Split combined steps → Thumbnail uploaded to S3 → Saved to PostgreSQL
```

### Durable async extraction

`POST /api/extract/async` and `POST /api/re-extract/{id}/async` persist the
complete request before returning. A database-backed worker moves each job
through `queued → claimed → processing → completed`, using row locks, renewable
leases, bounded retries, and stale-lease recovery so deploys do not lose work.
Terminal states are `completed`, `failed`, `cancelled`, and `expired`.

Clients should send a new UUID in the `Idempotency-Key` header for each user
action, retain the returned job ID, and poll `GET /api/jobs/{id}` until any
terminal state. Retrying the same request with the same key returns the original
job; reusing a key for a different payload returns `409`.

Supported sites: AllRecipes, Budget Bytes, Half Baked Harvest, Delish, Pinch of Yum, Sally's Baking, and hundreds more.

**AI Stack:**
| Task | Model |
|------|-------|
| Transcription | `whisper-1` |
| Recipe Extraction (Video) | GPT-5.6 Luna (routine), GPT-5.6 Terra (fallback) |
| Recipe Extraction (Website) | JSON-LD parsing (primary), Luna/Terra AI fallback |
| Recipe Extraction (OCR) | GPT-5.6 Luna (routine), GPT-5.6 Terra (fallback) |
| Recipe and Cooking Chat | GPT-5.6 Luna |
| Tag/Nutrition AI | GPT-5.6 Luna |
| Text-to-Speech | `tts-1` |

Model changes are evaluation-gated. `AI_CANARY_MODELS` and
`AI_CANARY_PERCENTAGES` accept JSON objects keyed by capability; routing is
deterministic for a request/job, and setting a percentage to `0` is the
immediate rollback. Every provider attempt stores only operational provenance
(model, prompt/schema version, latency, usage, cost estimate, rollout/fallback
reason, and stable error code). Prompts, responses, full URLs, and recipe text
are never written to the provenance table or structured AI log.

Validate the redacted five-category benchmark without making provider calls:

```bash
cd api
.venv/bin/python -m evals.run_recipe_model_eval --dry-run
```

Run a comparative Luna/Terra report with an explicitly selected local secret
file (reports never contain model output):

```bash
.venv/bin/python -m evals.run_recipe_model_eval \
  --env-file /absolute/path/to/local-eval.env \
  --models gpt-5.6-luna gpt-5.6-terra
```

Model IDs are environment-pinned rather than provider aliases. Routine AI uses
`reasoning_effort=none`; Terra is not called unless extraction/OCR needs a
fallback. `AI_DISABLED_CAPABILITIES` can stop one paid capability (or `all`)
without a deploy. Chat inputs are bounded, image bytes are decoded and checked,
and per-user request/concurrency limits protect provider spend.

## Project Structure

```
app/
├── main.py           # FastAPI app entry point
├── auth.py           # Clerk JWT verification
├── config.py         # Settings from environment
├── db/               # Database connection
├── models/           # SQLAlchemy models
├── routers/          # API endpoints
│   ├── extract.py    # Extraction & job status
│   ├── recipes.py    # CRUD, search, share, chat
│   ├── grocery.py    # Grocery list management
│   ├── collections.py
│   └── meal_plans.py # Meal planning
└── services/         # Business logic
    ├── extractor.py  # Main extraction orchestrator
    ├── video.py      # yt-dlp audio download
    ├── website.py    # Website recipe extraction (JSON-LD, HTML parsing)
    ├── llm_client.py # Luna/Terra extraction and OCR
    ├── openai_client.py  # Whisper + direct extraction
    └── storage.py    # S3 uploads
```

## API Endpoints

Baby bootstrap advertises `ask.max_question_chars` (60,000). Ask accepts the
full question, up to 120,000 bytes after JSON escaping for the provider. The
conversation keeps the original questions and replies. Follow-ups send recent
trusted turns within a shared question and history budget. When the latest
reply or question does not fit, Ask keeps its beginning and end with a
shortening marker. Older turns that do not fit are left out. When a long
message needs web research, Ask uses its last explicit question if it fits
within the final 600 characters. The privacy check uses the original trusted
turns, including text shortened or omitted from model history.

### Extraction
| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/extract/async` | Start extraction job (authenticated) |
| POST | `/api/extract/ocr` | Extract from single image (authenticated) |
| POST | `/api/extract/ocr/multi` | Extract from multiple images (authenticated) |
| POST | `/api/re-extract/{id}/async` | Re-extract with latest AI (owner/admin) |
| GET | `/api/jobs/{id}` | Get job status (owner-scoped) |
| GET | `/api/locations` | Available cost locations |

### Recipes
| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/recipes` | List user's recipes |
| GET | `/api/recipes/discover` | Public recipes |
| GET | `/api/recipes/{id}` | Get single recipe |
| GET | `/api/recipes/search?q=` | Search recipes |
| POST | `/api/recipes/manual` | Create manual recipe |
| PATCH | `/api/recipes/{id}` | Edit recipe |
| DELETE | `/api/recipes/{id}` | Delete recipe |
| POST | `/api/recipes/{id}/share` | Toggle public sharing |
| POST | `/api/recipes/{id}/chat` | AI chat about recipe |
| POST | `/api/recipes/{id}/save` | Bookmark recipe |
| DELETE | `/api/recipes/{id}/save` | Remove bookmark |

### Community safety
| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/reports` | Report a visible recipe or contributor |
| GET | `/api/reports/mine` | Track the caller's reports and appeals |
| POST | `/api/appeals` | Appeal a moderation hold on owned content/account |
| GET | `/api/safety/status` | Read the caller's appeal-relevant account state |
| GET/POST/DELETE | `/api/blocks` | List, add, or remove contributor blocks |

### Admin moderation
All routes require the Clerk `admin` metadata role. See `../docs/ADMIN-MODERATION-RUNBOOK.md` for the complete route table and privacy rules.

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/admin/dashboard` | Reports, hidden content, stuck jobs, and recent actions |
| GET/PUT | `/api/admin/reports` | Review and resolve reports/appeals |
| GET/PUT | `/api/admin/recipes` | Public-safe search and reversible moderation/curation |
| GET/PUT | `/api/admin/contributors` | Public-safe search and reversible contributor moderation |
| GET/POST | `/api/admin/jobs` | Bounded job visibility and safe retry/cancel |
| GET | `/api/admin/audit` | Append-only admin action history |
| POST | `/api/recipes/{id}/restore` | Restore original version |

New recipes are private by default across extraction, OCR, and manual creation.
Publishing is an explicit user action through the share controls. Public recipe
responses expose a stable `contributor_id` (`chef_...`) and `is_owner` instead
of exposing another user's Clerk subject. The legacy `user_id` field remains
temporarily available for client compatibility, but contains the opaque public
contributor ID unless the authenticated viewer owns the recipe. Public detail
responses also omit extraction source text; owners still receive their own
source text for editing and diagnostics.

### Personal Notes
| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/recipes/{id}/notes` | Get your note for a recipe |
| PUT | `/api/recipes/{id}/notes` | Create/update your note |
| DELETE | `/api/recipes/{id}/notes` | Delete your note |

### Version History
| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/recipes/{id}/versions` | List all versions |
| GET | `/api/recipes/{id}/versions/{vid}` | Get specific version |
| POST | `/api/recipes/{id}/versions/{vid}/restore` | Restore to version |

### Grocery List
| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/grocery` | Get grocery list |
| POST | `/api/grocery` | Add item |
| POST | `/api/grocery/from-recipe` | Add from recipe |
| PUT | `/api/grocery/{id}/toggle` | Toggle checked |
| DELETE | `/api/grocery/{id}` | Delete item |

### Collections
| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/collections` | List collections |
| POST | `/api/collections` | Create collection |
| POST | `/api/collections/{id}/recipes` | Add recipe |
| DELETE | `/api/collections/{id}/recipes/{rid}` | Remove recipe |

### Meal Planning
| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/meal-plans/week` | Get week's meal plan |
| GET | `/api/meal-plans/day` | Get day's meal plan |
| POST | `/api/meal-plans/` | Add meal to plan |
| PUT | `/api/meal-plans/{id}` | Update meal entry |
| DELETE | `/api/meal-plans/{id}` | Remove meal |
| DELETE | `/api/meal-plans/day/{date}` | Clear day |
| POST | `/api/meal-plans/to-grocery` | Add plan to grocery |
| POST | `/api/meal-plans/copy-week` | Copy week |

### Baby Ask dictation

`POST /api/v1/baby/dictation` accepts one multipart part (`file`, mono
AAC in M4A) and a UUID `request_id`. It returns the UUID and the complete
editable transcript for that part. Active Baby membership and AI consent are
required. Bootstrap advertises `dictation.available`, `dictation.max_seconds`
(7200 for the whole session, enforced by the app), and `dictation.max_bytes`
(8388608 per part). The API accepts supported AAC rates from 8 to 48 kHz
and caps each part at 600 seconds and 8 MiB. It checks both container durations
and fully decodes the clean copy. The same bounded AAC padding applies to the
container and decoded durations. Reservations cover the full outgoing duration,
including any padding, rounded up to whole minutes.
`BABY_DICTATION_ENABLED` defaults off and `BABY_DICTATION_MODEL` defaults to
`gpt-transcribe`.

| Data | Use and retention |
| --- | --- |
| Recording | Streamed to a request-local file. A new M4A copies the entire AAC track without re-encoding and strips client container metadata before a bounded stream sends it to OpenAI. The API rechecks consent and generation immediately before every send. It cannot recall a part already in flight. The upload is deleted after the clean copy is validated. The clean file is deleted when the request ends, including cancellation and disconnect. A background sweep starts after API startup and repeats every minute regardless of the dictation flag. It removes old, marked directories left by interrupted workers. A request holds an OS lock until cleanup so another process on the same host cannot sweep its files. |
| Transcript | Returned privately as a draft. A completed part can be replayed from bounded process memory for 15 minutes after the text is saved. A retry matches the account, Clerk session, consent generation, request UUID and audio hash. Consent withdrawal, Baby erasure and account deletion remove matching results and fence in-flight uploads. On sign-out, call authenticated `DELETE /api/v1/baby/dictation/session` before ending the Clerk session, including when push is off or unregistered. This clears only the caller's session. Consent changes and erasure preserve existing sign-out marks until they expire. A credential without a session ID clears only sessionless requests. There is no transcript in records, exports, storage, logs or telemetry. Sending the editable draft to Ask uses the normal Ask rules. |
| Admission and invocation | Standard content-free Baby accounting. An exact retry replays a completed result without another charge. After an interrupted part with no result, the same UUID can start a new charged attempt once the first connection disconnects or its idle timeout expires. A concurrent request receives a retryable busy response. Reusing a remembered UUID with different audio in the same account and session returns `409 dictation_request_conflict`. The bounded process-local audio binding expires after 15 minutes and clears with the retry cache. |

An empty answer on non-silent audio gets one confirmation without the vocabulary
hint. A retryable HTTP response or a connection failure before dispatch can
retry once in the same hint mode. A slow call with an unknown outcome is
charged conservatively and does not retry automatically. Each attempt has a
duration-based timeout within the 240-second request deadline. The deadline
includes time for settlement, cleanup, and the final consent recheck. A short reported
provider duration emits a content-free event and leaves the text unchanged.
The ledger holds
the cost of at most three calls for the one part. It releases unused amounts
after success, failure or disconnect, keeping the conservative cost of
dispatched calls and calls with an unknown outcome. Dictation has a separate
200-admission rolling daily rate cap. It shares the existing dollar ceilings
with Ask and imports. The in-memory retry and sign-out state covers the single
API process and requires shared coordination before adding another worker.

The API allows six recordings across accounts and one per account. An upload
that stops making progress for five seconds releases its slot. One low-priority
dictation media process runs at a time. If the queue or account limit is full,
the API returns HTTP 429 with `Retry-After`.

For synthetic-audio verification with a development provider key, run
`uv run python -m evals.baby_dictation_eval clip.m4a reference.txt` from `api/`.
The script reads `OPENAI_API_KEY` from the environment and prints accuracy and
timing metrics without printing transcripts or credentials.

## Admin Setup

Admins can re-extract any recipe and read bounded operational diagnostics. Set
the role via Clerk:

1. **Clerk Dashboard** → Users → Select user
2. **Public metadata** → Add:
   ```json
   { "role": "admin" }
   ```

3. **JWT Template** → Create with claim:
   ```json
   { "public_metadata": "{{user.public_metadata}}" }
   ```

## Database Migrations

The numbered scripts in `migrations/` require the base schema. Migration 016
reads existing tables such as `recipes` and `saved_recipes`. For a new local
development database, `scripts/seed_development.py` creates the base tables
before running the chain and seeding a sample recipe. Keep that seed command
local to development.

```bash
# Run the complete active, idempotent chain against the configured DATABASE_URL.
uv run python -m migrations.run
```

Run migrations intentionally for each environment; do not run production migrations from a local shell unless you have confirmed the target database.

Migration 016 is additive: it makes each existing development Clerk subject a
stable application user ID and does not rewrite ownership columns. After it is
applied, validate the development inventory and then plan production users:

```bash
# Both commands are dry-run by default and exit non-zero on missing/conflicting users.
uv run python -m app.clerk_transition audit-development
uv run python -m app.clerk_transition provision-production

# Apply only after reviewing a clean dry-run. Rerun to prove idempotence.
uv run python -m app.clerk_transition audit-development --apply
uv run python -m app.clerk_transition provision-production --apply
```

The transition tool never deletes or merges users. Production matching requires
one exact verified primary email and a non-conflicting stable external ID.

Migration 017 adds the hash-at-rest, device-scoped grants used by the two-build
mobile cutover. A development session creates a grant at
`POST /api/auth/clerk-transition/grants`; the production-key build redeems it at
`POST /api/auth/clerk-transition/redeem` for a 60-second, one-use Clerk ticket.
The redeem request carries the grant in the `Authorization: Bearer` header so
standard HTTP/Sentry secret scrubbing applies. Raw grants and tickets must never
be logged.

Migration 018 expands the existing extraction-job table into the durable queue
state machine. It is idempotent and intentionally leaves job history in place.
Apply it before enabling `JOB_WORKER_ENABLED`; the API startup preflight refuses
to run the worker against an incomplete queue schema. See
`docs/DURABLE_EXTRACTION_QUEUE_RUNBOOK.md` for rollout and rollback steps.

## Legacy Thumbnail Backfill

Legacy public-recipe images are repaired by a separate bounded operator command.
Migration 028 installs the empty append-only audit schema.
The image repair itself is dry-run by default and must not be added to Render
pre-deploy:

```bash
uv run python -m app.thumbnail_backfill --batch-size 10
```

Apply mode requires the repeated dry-run's exact row count, source-byte total,
destination fingerprint, runtime-derived release ID, and plan digest plus a
unique backfill ID and verified restore-point name. See
`../docs/THUMBNAIL-BACKFILL-RUNBOOK.md` for the complete rollout, resume, and
reconciliation procedure.

## Deployment (Render)

1. Connect GitHub repo to Render
2. Set environment variables in dashboard
3. Before the first start, confirm the server and database selected by
   `DATABASE_URL`. If the database is empty, provision the base schema first.
   Verify the base tables and configure the development or legacy Clerk issuer
   required by migration 016. For a new production database, obtain approval,
   take a backup and verify the restore points required by each enabled
   migration, including 074 and 075 when Baby is enabled. Then run
   `uv run python -m migrations.run` from `api/` as a one-time setup step.
   For existing production databases, apply only separately approved updates.
4. Set the pre-deploy command to `python -m app.grocery_membership_repair`
5. Set the health-check path to `/up`
6. Deploy API changes from `main` after checks pass

**Build Command:** `pip install -r requirements.txt`  
**Start Command:** `uvicorn app.main:app --host 0.0.0.0 --port $PORT`

`requirements.txt` is exported from `uv.lock` so Render installs exactly the
versions CI tests. After changing dependencies, run `uv lock`, then
`uv export --frozen --no-dev --no-hashes --no-emit-project --format requirements-txt --output-file requirements.txt`.
CI fails when the two drift (`scripts/check_requirements_lock.py`).

The checked-in Blueprint uses `api/` as its root directory. The live Render
service runs from the repository root and uses
`cd api && python -m app.grocery_membership_repair` before deployment.
Apply production schema migrations separately after approval, backup and
verification of a restore point. Keep the full migration runner out of the
pre-deploy command.

## License

Private - Shimizu Technology

### Recipe page proxy and unlisted links (held PRs #650 / #651)

Public pages and OG images recheck visibility or the unlisted grant on every
request. Unlisted links do not expire by default. Owners can inspect
`GET /api/recipes/{id}/share-link` (`active`, `created_at`), rotate with POST,
and revoke with DELETE. No read endpoint returns the token or its hash. POST
(create or rotate) returns `{url, token, recipe_id, visibility, created_at}`;
`created_at` equals what the status endpoint reports for that link, so a client
can keep the link without a second request. Older APIs omit it.

Share-sheet API (authenticated with the usual bearer token):

- `GET /api/recipes/share-links?limit=50&offset=0` returns an array of
  `{recipe_id, title, thumbnail_url, created_at}` for the caller's active links,
  newest first (recipe ID breaks ties). `limit` is 1–100, `offset` is nonnegative;
  fetch pages until a short page. Includes public and private recipes with a link
  so every active grant remains reachable for revocation. Missing migration 062
  returns 503, matching link management.
- `POST /public/r/{key}/save` takes no body. `key` is a public recipe UUID or
  unlisted token. Returns 200 `{saved: true, recipe_id: "<private copy UUID>"}`
  on first save and retry; open that ID through the ordinary library/detail API.
  It creates a private recipe owned by the viewer, using the shared-view field
  allowlist, original source URL and photo. The copy records
  `extracted.sharedCopy = {sharedBy: <sharer's public name or null>}` and leaves
  `extractor_display_name` empty, so it never carries the viewer's or the
  sharer's name in contributor queries. Edits keep `sharedCopy`. A saved copy
  can't be published: the share toggle and the PUT/PATCH edit routes return 409
  `{code: "SHARED_COPY_NOT_PUBLISHABLE"}` for `is_public: true`. Private note rows, transcripts, evidence,
  original snapshots and tokens are never copied. Concurrent saves and either
  key format converge on one copy per stable viewer/source identity.
- Every save rechecks the current grant and moderation/block/completeness
  policy, including retries. Invalid/revoked/rotated links and private UUIDs
  return the same 404. Own-recipe saves return 400 (“already in your library”);
  missing sign-in returns 401. Public UUID saves work before migration 062;
  token saves then return 404. Saves use the existing public-route budgets plus
  30 attempts per viewer/minute (429 with `Retry-After`). Responses use no-store
  and no-referrer. Existing access-log/Sentry redaction covers `/save` too.
  Saved copies remain private library items after source revocation/deletion.

The old `/api/recipes/{id}/save` remains a public bookmark, not a copy operation.
This addition needs no migration beyond the existing 062 link table.

The lead configures the proxy after review; these PRs do not change secrets:

1. Generate one random secret of at least 32 bytes using a password manager.
2. On the **hafa-recipes marketing Netlify site**, add `RECIPE_PROXY_SECRET`.
   Its scope must include **Runtime**, in the production deploy context.
   The `/r/*` rule uses `signed = "RECIPE_PROXY_SECRET"`.
3. On the shared **recipe-api Render service**, add the same value under
   `RECIPE_PROXY_SECRET`, then redeploy/restart. Redeploy the Netlify site so its
   proxy configuration uses the value. Never put the value in TOML or a PR.
4. Verify a production `/r/<public UUID>` page and `/og.jpg`. The API accepts only
   HS256 JWS with issuer `netlify` and a valid required expiry, then reads
   `x-nf-client-connection-ip`. Forwarded-for alone has no authority.
   Before configuration, absent/invalid signatures use the socket peer with a
   12,000 requests/minute ceiling (also a global per-process ceiling). Once the
   secret is set, unsigned/invalid traffic instead shares a 600/minute bucket,
   checked before the global ceiling. Verified visitors have 120 requests/minute;
   IPv6 addresses share their /64. Signature expiry allows 30 seconds of clock
   skew. Each page normally uses two requests. Through production Netlify, send
   a spoofed `x-nf-client-connection-ip` and confirm the proxy overwrites it.
   These are process-local budgets; revisit shared quotas if API replicas grow.

Migration **062** remains additive and replayable; **063 belongs to Workouts**.
It now adds `created_at timestamptz NOT NULL DEFAULT now()`, including when the
original 062 table already exists. Existing grants get the upgrade time because
no historical creation timestamp was recorded. No default expiry is introduced.
Replay accepts additional columns from later additive migrations and still
validates every required column type/nullability and the original constraints.
The lead must verify a production backup/restore point before running:

```sh
cd api
MIGRATION_062_RESTORE_POINT='<verified restore-point name>' uv run python -m migrations.062_add_recipe_share_links
```

OG generation releases the DB connection before media I/O. At most four jobs
run, same-image requests coalesce, Pillow has two dedicated workers, and readers
fall back to the default image after two seconds (or immediately at capacity).
HTML starts the same bounded/coalesced image job without awaiting it, so the
first unfurl can find the photo ready. External async downloads have a ten-second
overall deadline; owned S3 threads retain admission until their sockets finish.
Successful photos occupy a 32-entry, five-minute process cache. Failed fetches
are retried rather than cached. S3 OG persistence is deferred: existing thumbnail
variants are immutable public objects, which would bypass unlisted revocation;
protected OG storage needs its own access/deletion lifecycle.

Uvicorn suppresses `/public/r/*` access records, and Sentry drops its traces and
removes request details from errors. Render application logs therefore do not
receive those Uvicorn paths. This cannot redact provider-owned ingress logs or
Netlify traffic logs: capability URLs necessarily reach both proxies. Provider
logs are accepted only after the lead confirms there are no third-party log
drains and the mobile phase provides easy-to-reach revocation. Restrict provider
log access and retention. Do not export capability URLs to third-party sinks.
No provider logging setting was changed by these PRs. Link recipients and
messaging services can retain previews.

Photo-less recipe previews use a Figtree 600 wordmark, Fraunces 500 titles and static Noto Sans 500,
Noto Sans JP 500 and Noto Emoji 400 fallbacks, with their SIL OFL licenses in
`app/assets/fonts/`. Sources: [Noto Sans](https://github.com/google/fonts/tree/main/ofl/notosans),
[Noto Sans JP](https://github.com/google/fonts/tree/main/ofl/notosansjp), and
[Noto Emoji](https://github.com/google/fonts/tree/main/ofl/notoemoji).
Titles wrap to four lines, keeping grapheme clusters together. Unknown glyphs
use a visible replacement while HTML/OG metadata retain the complete title.
Title-only cards share the bounded image workers/cache; busy or failed renders
return retryable 503s rather than a successful generic brand card.

The page omits the hero when no real photo exists; the title card remains in OG previews.
Public pages pair the primary app-opening button with an outlined App Store button;
unlisted pages offer only the primary App Store button. The button group wraps whole
buttons on narrow screens. Figtree comes from the app’s pinned
`@expo-google-fonts/figtree` 0.4.1 package; its SIL OFL license is vendored alongside it.

---
name: verify-baby
description: Verify Håfa Baby iOS journeys against a local API and development Clerk. Use for simulator QA of setup, care logs, family sync, offline and session recovery, or checkup summaries.
---

# Verify Håfa Baby

Use an isolated checkout on the Mac that hosts the T3 simulators. Use fresh synthetic
families, a run-specific local PostgreSQL database, and development Clerk. Never
use TestFlight, production credentials, or a real family's data.

## Launch

Use Python 3.12, Node 22 (at least 22.13), Xcode with iOS 18.5 and 26.5 runtimes,
CocoaPods, and a running loopback PostgreSQL service with a local role that can
create a database without a password prompt. Follow `local-dev-lifecycle`. Use
the hook's session ID or `dev-lifecycle begin --project "$PWD"`. Set `QA_SESSION` to that ID and
`QA_OWNER` to your lifecycle owner. Run `dev-lifecycle audit` and T3 `device_list`
before starting anything. Choose idle simulators reserved for this run. Keep the
baseline and each device's host ID, device ID, runtime and initial boot state.
Check `uptime` before starting each simulator. If the one-minute load is over
15, wait and check again before launching Baby.

From the repository root, in one Bash session:

```bash
set -euo pipefail
umask 077
export REPO="$PWD" SKILL="$PWD/.agents/skills/verify-baby"
export API_PORT=8821 METRO_PORT=8221
for port in "$API_PORT" "$METRO_PORT"; do
  if lsof -nP -iTCP:"$port" -sTCP:LISTEN; then
    echo "Port $port is in use. Choose another before continuing." >&2
    exit 1
  fi
done
if [[ -e api/.env || -e baby-mobile/.env.local || -e baby-mobile/.env.development.local || -e baby-mobile/.env.production.local ]]; then
  echo "Start from a worktree without existing API or Baby env files." >&2
  exit 1
fi
mkdir -p "$HOME/.local/state/verify/baby"
export RUN_DIR
RUN_DIR="$(mktemp -d "$HOME/.local/state/verify/baby/run.XXXXXXXX")"
export RUN_ID="${RUN_DIR##*/}"
mkdir "$RUN_DIR/metro-tmp" "$RUN_DIR/storage"
touch "$RUN_DIR/pgpass"
export PGHOST=127.0.0.1 PGPORT=5432 PGUSER="$(id -un)" PGPASSFILE="$RUN_DIR/pgpass"
unset PGHOSTADDR PGSERVICE PGSERVICEFILE PGOPTIONS PGPASSWORD
export PGDATABASE="hafa_baby_verify_$(printf '%s' "${RUN_ID##*.}" | tr '[:upper:]' '[:lower:]')"
printf 'Create %s on %s:%s\n' "$PGDATABASE" "$PGHOST" "$PGPORT"
createdb --no-password "$PGDATABASE"
printf '%s\n' "$PGDATABASE" > "$RUN_DIR/database"
git rev-parse HEAD > "$RUN_DIR/checkout.txt"
(cd api && uv sync --locked)
(cd baby-mobile && npm ci)
```

Use the approved Håfa development Clerk publishable key. Set
`QA_CLERK_ENV_FILE` to the path of a private dotenv file containing
`EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY`. An existing Recipes development
`mobile/.env.local` can supply this one value. Request missing credentials through
T3 `request_secret`. Keep passwords and keys out of command arguments, the
transcript, and artifacts. Fixture account addresses live in the private
`~/.local/state/verify/baby/fixtures.env` (`BABY_QA_PARENT_A`, `BABY_QA_PARENT_B`,
`BABY_QA_SPARE_1`, `BABY_QA_SPARE_2`; email code `424242`); see
[features/family.md](features/family.md). The care journey verifies JWTs with dev Clerk's public
JWKS and needs no Clerk backend secret or AI key.

```bash
api/.venv/bin/python - "$QA_CLERK_ENV_FILE" <<'PY'
import os
import re
import sys
from base64 import b64decode
from pathlib import Path
from urllib.parse import quote

from dotenv import dotenv_values

key = dotenv_values(sys.argv[1]).get("EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY") or ""
assert key.startswith("pk_test_"), "Use a Clerk development publishable key"
issuer = b64decode(key.removeprefix("pk_test_") + "===").decode().removesuffix("$")
assert re.fullmatch(r"[a-z0-9-]+\.clerk\.accounts\.dev", issuer), "Invalid dev Clerk issuer"

run = Path(os.environ["RUN_DIR"])
db = os.environ["PGDATABASE"]
port = os.environ["PGPORT"]
owner = quote(os.environ["PGUSER"], safe="")
(run / "api.env").write_text(f"""DATABASE_URL=postgresql://{owner}@127.0.0.1:{port}/{db}
DATABASE_USE_SSL=false
ENVIRONMENT=development
OPENAI_API_KEY=unused-local-qa
CLERK_DEVELOPMENT_ISSUER=https://{issuer}
CLERK_PRIMARY_ENVIRONMENT=development
JOB_WORKER_ENABLED=false
DELETION_CLEANUP_WORKER_ENABLED=false
BABY_API_ENABLED=true
BABY_FAMILY_ENABLED=true
BABY_INVITES_ENABLED=true
BABY_NEW_KINDS_ENABLED=true
BABY_AI_ENABLED=false
BABY_WORKER_ENABLED=false
BABY_PUSH_ENABLED=false
BABY_LOCAL_STORAGE_DIR={run}/storage
PGPASSFILE={run}/pgpass
""")
Path("baby-mobile/.env.local").write_text(f"""EXPO_PUBLIC_API_BASE_URL=http://127.0.0.1:{os.environ['API_PORT']}
EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY={key}
EXPO_PUBLIC_CLERK_ENVIRONMENT=development
EXPO_PUBLIC_APP_ENV=development
EXPO_PUBLIC_BABY_RELEASE_AUDIENCE=private-family
""")
PY

# Run from api/ so the bootstrap and server use the same checkout and settings.
(cd api && env -i HOME="$HOME" PATH="$PATH" .venv/bin/python - "$RUN_DIR/api.env" <<'PY'
import asyncio
import re
import sys
from urllib.parse import urlsplit

from dotenv import load_dotenv

load_dotenv(sys.argv[1])
from app.config import get_settings

settings = get_settings()
db = urlsplit(settings.database_url)
assert settings.environment == "development" and db.hostname == "127.0.0.1"
assert re.fullmatch(r"/hafa_baby_verify_[a-z0-9]+", db.path) and not db.query
print(f"Schema target {db.path[1:]} on {db.hostname}:{db.port}", flush=True)
from scripts.seed_development import prepare_schema

asyncio.run(prepare_schema())
PY
) > "$RUN_DIR/schema.log" 2>&1
tail "$RUN_DIR/schema.log"

start_api() {
  (cd "$REPO/api" && exec env -i HOME="$HOME" PATH="$PATH" PYTHONPATH="$REPO/api" \
    BABY_VERIFY_ENV_FILE="$RUN_DIR/api.env" BABY_VERIFY_401_FILE="$RUN_DIR/force-401" \
    BABY_VERIFY_API_PORT="$API_PORT" RENDER_GIT_COMMIT="$(cat "$RUN_DIR/checkout.txt")" \
    .venv/bin/python "$SKILL/serve-local.py") >> "$RUN_DIR/api.log" 2>&1 &
  API_PID=$!
  dev-lifecycle claim --session "$QA_SESSION" --owner "$QA_OWNER" process "$API_PID"
}

start_api
(cd baby-mobile && exec env -i HOME="$HOME" PATH="$PATH" TMPDIR="$RUN_DIR/metro-tmp" \
  REACT_NATIVE_PACKAGER_HOSTNAME=127.0.0.1 EXPO_NO_TELEMETRY=1 \
  ./node_modules/.bin/expo start --dev-client --lan --port "$METRO_PORT" \
  --no-dev --minify --max-workers 2) > "$RUN_DIR/metro.log" 2>&1 &
METRO_PID=$!
dev-lifecycle claim --session "$QA_SESSION" --owner "$QA_OWNER" process "$METRO_PID"
```

Wait for the schema log to report the active migration chain complete,
`Application startup complete` in the API log, and `Waiting on` in the Metro
log. Schema bootstrap starts with `prepare_schema()` because migrations alone
assume an existing base schema.

Use a Baby simulator development build from the checkout or verify its native
dependencies match. If needed, build without auto-launching:

```bash
(cd baby-mobile && ./node_modules/.bin/expo prebuild --platform ios --no-install)
(cd baby-mobile/ios && pod install)
xcodebuild -workspace baby-mobile/ios/HfaBaby.xcworkspace -scheme HfaBaby \
  -configuration Debug -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath "$RUN_DIR/ios-build" CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual \
  DEVELOPMENT_TEAM= PROVISIONING_PROFILE_SPECIFIER= build
```

For each runtime, call T3 `device_open` with both IDs from `device_list`. Claim a
simulator you booted with `dev-lifecycle claim --session "$QA_SESSION" --owner
"$QA_OWNER" simulator "$UDID"`. Set `DEVICE` to the exact bound command returned
for the active device. Use it for every action. If it is missing, call
`device_open` again for that same device and thread. For a newly built client:

```bash
"$DEVICE" install com.shimizutechnology.hafababy \
  "$RUN_DIR/ios-build/Build/Products/Debug-iphonesimulator/HfaBaby.app"
```

Start the native app before handing it the Metro URL. Allow up to three
minutes for the first app launch and XCTest runner startup:

```bash
"$DEVICE" open com.shimizutechnology.hafababy --relaunch --timeout 180000
"$DEVICE" open com.shimizutechnology.hafababy \
  --launch-url "hafababy://expo-development-client/?url=http%3A%2F%2F127.0.0.1%3A$METRO_PORT" \
  --timeout 180000
```

Wait for Metro to finish bundling before driving Baby. Accept a first-open
confirmation if shown. The driver caps the simulator's URL handoff at 20 seconds.
If the dev launcher is visible, enter `http://127.0.0.1:$METRO_PORT` there
using the driver. After a driver error, follow its diagnostic hint once and
record any remaining blocker.
If an owned simulator opens with a prior synthetic session, use a clean reserved
simulator or have the fixture owner confirm it can be signed out. During
session-recovery QA preserve the app and its local data.

## Doctor

With the fault marker absent and both processes ready, run this read-only
preflight from the launch shell. Run it again if a journey looks off.

```bash
(
  set -euo pipefail
  test ! -e "$RUN_DIR/force-401"
  test "$(lsof -t -iTCP:"$API_PORT" -sTCP:LISTEN)" = "$API_PID"
  test "$(lsof -t -iTCP:"$METRO_PORT" -sTCP:LISTEN)" = "$METRO_PID"
  test "$(git rev-parse HEAD)" = "$(cat "$RUN_DIR/checkout.txt")"
  printf 'Checkout %s\n' "$(cat "$RUN_DIR/checkout.txt")"
  test "$(curl -fsS --max-time 5 "http://127.0.0.1:$API_PORT/release")" \
    = "{\"commit\":\"$(git rev-parse --short=12 HEAD)\"}"
  test "$(curl -fsS --max-time 5 "http://127.0.0.1:$METRO_PORT/status")" = packager-status:running
  psql -Xw -v ON_ERROR_STOP=1 -c \
    "SELECT current_database(), inet_server_addr(), inet_server_port(), to_regclass('baby_records');"
  test "$(psql -Xw -Atc "SELECT current_database() || ':' || host(inet_server_addr()) || ':' || inet_server_port() || ':' || to_regclass('baby_records')::text")" \
    = "$(cat "$RUN_DIR/database"):127.0.0.1:$PGPORT:baby_records"
  test "$(curl -sS --max-time 5 -o /dev/null -w '%{http_code}' \
    "http://127.0.0.1:$API_PORT/api/v1/baby/bootstrap")" = 401
)
```

Confirm bundle ID and version on the chosen simulator. For authenticated
readiness, confirm Today opens and a fresh active membership appears in the
run database. If Today cannot connect, verify the dev-client URL and Metro's
private `TMPDIR`.

## Drive

Use the [feature map](features/README.md). Start with the account fixture and
online diaper smoke. Match current `"$DEVICE" snapshot -i` refs or accessible
labels with `"$DEVICE" press`. Use `device_screenshot` to inspect the screen.
Scroll inside the visible content above the dock if the accessibility tree
includes controls underneath it. After tapping, confirm the resulting view.

For program visual runs, cover iOS 18.5 and 26.5, light and dark, including content
scrolled under the native tab bar. Use `"$DEVICE" settings appearance dark` for
Baby's darkest palette (the app follows the system). Use a small handset for
thumb reach where available. Run with the same API and Metro for two-parent sync
and use distinct fixture accounts. Keep independent recovery cases in fresh families.

## Evidence

Put evidence under `$RUN_DIR/ios-18.5/` or `$RUN_DIR/ios-26.5/`. Include one
capture of the action, one of the resulting UI, and a read-only view of the saved
effect. Capture the whole screen at default text size with the quick-log dock
and tab bar visible for thumb reach. Save a separate darkest-mode shot with
content scrolled below the controls. Use descriptive names such as
`diaper-thumb-reach.png` and `diaper-dark.png`.

```bash
# Set EVIDENCE to this device's runtime directory inside RUN_DIR.
mkdir -p "$EVIDENCE"
"$DEVICE" screenshot "$EVIDENCE/diaper-thumb-reach.png"
"$DEVICE" record start --scope device "$EVIDENCE/diaper.mp4"
# Drive the action and show the result, then stop.
"$DEVICE" record stop
```

Start captures after authentication. Keep credentials, verification screens,
invite codes and real data out of evidence. Keep a brief `result.md` with the
scenario ID, checkout, native build, runtime, role, local setup, actual outcome,
artifact names, and what remains `not_run` or blocked. Name the run ID and
results in the QA gate or PR. Keep all artifacts outside Git.

## Cleanup

Finish or stop any recording. Close the task's device sessions via T3
`device_close` with both IDs and `shutdown=true` only for a simulator this run
booted. Release its lifecycle claim after verifying it shut down, using
`dev-lifecycle release --session "$QA_SESSION" simulator "$UDID"`. Close the
panel without shutdown for a device that was already booted and available for
this run.

```bash
dev-lifecycle cleanup --session "$QA_SESSION" --owner "$QA_OWNER" --execute
dev-lifecycle status --session "$QA_SESSION" --owner "$QA_OWNER"
# Confirm both claimed processes exited and their listeners are gone.
# No match is success; lsof exits nonzero then, so keep it out of `set -e`.
for port in "$API_PORT" "$METRO_PORT"; do
  if lsof -nP -iTCP:"$port" -sTCP:LISTEN; then
    echo "A listener survives on $port; see below before dropping the database." >&2
  fi
done
```

If a listener survives cleanup, match its PID, start time, command and working
directory to the launched process before sending TERM to that exact PID.

After the API stops, use the original launch shell to verify the target and
drop the disposable database:

```bash
[[ "$PGHOST" == 127.0.0.1 && "$PGDATABASE" == hafa_baby_verify_* ]]
test "$PGDATABASE" = "$(cat "$RUN_DIR/database")"
printf 'Drop %s on %s:%s\n' "$PGDATABASE" "$PGHOST" "$PGPORT"
dropdb --no-password "$PGDATABASE"
```

Remove the run-created `baby-mobile/.env.local`, `$RUN_DIR/api.env`, empty
password file, fault marker, storage, native build output and Metro scratch.
Remove any test password file you created. Retain evidence and sanitized logs,
and confirm they still open after teardown. Leave any existing PostgreSQL
service running. Follow the development Clerk fixture owner's retention policy
for synthetic accounts.

The local `serve-local.py` helper is launched above. Maintain the feature map
with `/maintain-verification-skill` as journeys change.

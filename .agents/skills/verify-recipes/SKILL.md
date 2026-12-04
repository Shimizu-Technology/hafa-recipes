---
name: verify-recipes
description: Verify Håfa Recipes mobile journeys on iOS simulators with T3, a local API, and development Clerk. Use for recipe capture, review, cooking, sharing, shopping, and offline QA.
---

# Verify Håfa Recipes

Run from an isolated worktree on the Mac that hosts the T3 simulators. Use
synthetic recipes, development Clerk, and a new loopback database per run.
Keep production credentials, TestFlight, and real libraries out of the run.

## Launch

Use Python 3.12 with `uv`, Node 22 (22.13 or later), CocoaPods, Xcode with iOS
18.5 and 26.5 runtimes, and running local PostgreSQL. The loopback role must be
able to create and drop its own database without prompting. Follow
`local-dev-lifecycle`. Set `QA_SESSION` to the hook's session ID (or run
`dev-lifecycle begin --project "$PWD"`) and `QA_OWNER` to your lifecycle owner.
Read the machine profile. Run `dev-lifecycle audit` and T3 `device_list` before
starting resources. Record port and boot baselines and reserve one idle
simulator per runtime. Use clean simulators if a reserved device has another
session's Recipes installation. Use one at a time for independent cases.
Check `node --version` from `mobile/` and put a supported Node 22 binary
first in the launch shell's `PATH` if the worktree selects an older version.

Before native build work and each simulator boot, run `sysctl -n vm.loadavg`.
Wait for the one-minute load to fall below about 20. If it stays above that,
record the load blocker and run Cleanup.

From the repo root, in one Bash shell:

```bash
set -euo pipefail
umask 077
export REPO="$PWD" SKILL="$PWD/.agents/skills/verify-recipes"
export API_PORT=8822 METRO_PORT=8222
for port in "$API_PORT" "$METRO_PORT"; do
  if lsof -nP -iTCP:"$port" -sTCP:LISTEN; then
    echo "Choose an unused port in place of $port." >&2
    exit 1
  fi
done
test ! -e api/.env
mkdir -p "$HOME/.local/state/verify/recipes"
RUN_DIR="$(mktemp -d "$HOME/.local/state/verify/recipes/run.XXXXXXXX")"
export RUN_DIR
mkdir "$RUN_DIR/metro-tmp"
touch "$RUN_DIR/pgpass"
export PGHOST=127.0.0.1 PGPORT=5432 PGUSER="$(id -un)" PGPASSFILE="$RUN_DIR/pgpass"
unset PGHOSTADDR PGSERVICE PGSERVICEFILE PGOPTIONS PGPASSWORD
suffix="$(printf '%s' "${RUN_DIR##*.}" | tr '[:upper:]' '[:lower:]')"
export PGDATABASE="hafa_recipes_verify_$suffix"
printf 'Create %s on %s:%s\n' "$PGDATABASE" "$PGHOST" "$PGPORT"
createdb --no-password --maintenance-db=postgres "$PGDATABASE"
printf '%s\n' "$PGDATABASE" > "$RUN_DIR/database"
git rev-parse HEAD > "$RUN_DIR/checkout.txt"
(cd api && uv sync --locked)
(cd mobile && npm ci)
```

Set `QA_CLERK_ENV_FILE` to a private dotenv file containing the approved
`EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY` for the shared Håfa development instance.
An existing Recipes development env file can supply this one value. Use T3
`request_secret` if access is missing. Keep values out of logs and tool output.
The smoke needs only Clerk's public JWKS and no live extraction credentials.

```bash
api/.venv/bin/python - "$QA_CLERK_ENV_FILE" <<'PY'
import os
import re
import sys
from base64 import b64decode
from pathlib import Path
from shlex import quote as shell_quote
from urllib.parse import quote

from dotenv import dotenv_values

key = dotenv_values(sys.argv[1]).get("EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY") or ""
assert key.startswith("pk_test_"), "Use a development Clerk publishable key"
issuer = b64decode(key.removeprefix("pk_test_") + "===").decode().removesuffix("$")
assert re.fullmatch(r"[a-z0-9-]+\.clerk\.accounts\.dev", issuer), "Invalid development Clerk issuer"
run = Path(os.environ["RUN_DIR"])
db = os.environ["PGDATABASE"]
port = os.environ["PGPORT"]
role = quote(os.environ["PGUSER"], safe="")
(run / "api.env").write_text(f"""DATABASE_URL=postgresql://{role}@127.0.0.1:{port}/{db}
DATABASE_USE_SSL=false
ENVIRONMENT=development
OPENAI_API_KEY=unused-local-qa
CLERK_DEVELOPMENT_ISSUER=https://{issuer}
CLERK_PRIMARY_ENVIRONMENT=development
JOB_WORKER_ENABLED=false
DELETION_CLEANUP_WORKER_ENABLED=false
PGPASSFILE='{run / "pgpass"}'
""")
(run / "metro.env").write_text(f"""export EXPO_PUBLIC_API_BASE_URL=http://127.0.0.1:{os.environ['API_PORT']}
export EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY={shell_quote(key)}
export EXPO_PUBLIC_CLERK_ENVIRONMENT=development
export EXPO_PUBLIC_APP_ENV=development
""")
PY

(cd api && env -i HOME="$HOME" PATH="$PATH" PYTHONPATH="$REPO/api" \
  .venv/bin/python "$SKILL/serve-local.py" "$RUN_DIR/api.env" --schema) \
  > "$RUN_DIR/schema.log" 2>&1
tail "$RUN_DIR/schema.log"

start_api() {
  (cd "$REPO/api" && exec env -i HOME="$HOME" PATH="$PATH" PYTHONPATH="$REPO/api" \
    RENDER_GIT_COMMIT="$(cat "$RUN_DIR/checkout.txt")" \
    .venv/bin/python "$SKILL/serve-local.py" "$RUN_DIR/api.env" --port "$API_PORT") \
    >> "$RUN_DIR/api.log" 2>&1 &
  API_PID=$!
  dev-lifecycle claim --session "$QA_SESSION" --owner "$QA_OWNER" process "$API_PID"
}
start_api
```

Follow the [account fixture instructions](features/account.md) before starting
Metro if using an email-code fixture. Keep the launch shell open while the
servers run.

```bash
(cd mobile && exec env -i HOME="$HOME" PATH="$PATH" TMPDIR="$RUN_DIR/metro-tmp" \
  REACT_NATIVE_PACKAGER_HOSTNAME=127.0.0.1 EXPO_NO_TELEMETRY=1 EXPO_NO_DOTENV=1 \
  CI=1 bash -c 'source "$1"; exec ./node_modules/.bin/expo start --dev-client \
    --localhost --port "$2" --no-dev --minify --max-workers 2' _ "$RUN_DIR/metro.env" "$METRO_PORT") \
  > "$RUN_DIR/metro.log" 2>&1 &
METRO_PID=$!
dev-lifecycle claim --session "$QA_SESSION" --owner "$QA_OWNER" process "$METRO_PID"
```

Wait for the active migrations to finish, `Application startup complete` in
the API log, and `Waiting on` in the Metro log. The schema helper creates the
base tables and applies the tracked migration chain through `prepare_schema()`.
Check that both server claims are active. If a claim recorded the launch shell
before it became the server, confirm that the listener still has the exact
PID started above and claim that PID again.

Build a development client from this checkout or establish that the existing
simulator build has the same native dependencies. To build without launching:

```bash
(cd mobile && EXPO_NO_DOTENV=1 EXPO_NO_TELEMETRY=1 ./node_modules/.bin/expo prebuild --platform ios --no-install)
(cd mobile/ios && pod install)
SENTRY_DISABLE_AUTO_UPLOAD=true xcodebuild -workspace mobile/ios/HfaRecipes.xcworkspace \
  -scheme HfaRecipes -configuration Debug -sdk iphonesimulator \
  -destination 'generic/platform=iOS Simulator' -derivedDataPath "$RUN_DIR/ios-build" \
  -jobs 2 CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM= \
  PROVISIONING_PROFILE_SPECIFIER= build > "$RUN_DIR/xcodebuild.log" 2>&1
```

For each runtime call T3 `device_open` with the host ID and device ID from
`device_list`. Claim a simulator you booted right away with
`dev-lifecycle claim --session "$QA_SESSION" --owner "$QA_OWNER" simulator "$UDID"`.
Use the bound `agent-device` command returned by `device_open` as `"$DEVICE"`
in the examples. Use it for every interaction, including installs, app
launches, and URL handoffs. If you lose it, reopen that exact device in T3.
Use T3 `device_screenshot` to inspect the screen.

```bash
APP=com.shimizutechnology.recipeextractor
"$DEVICE" install "$APP" "$RUN_DIR/ios-build/Build/Products/Debug-iphonesimulator/HfaRecipes.app"
"$DEVICE" open "$APP" --relaunch --metro-host 127.0.0.1 --metro-port "$METRO_PORT" --timeout 180000
"$DEVICE" open "$APP" --launch-url \
  "hafarecipes://expo-development-client/?url=http%3A%2F%2F127.0.0.1%3A$METRO_PORT" \
  --timeout 180000
```

Allow the first bundle to finish. Accept the first-open prompt if present.
If the launcher stays visible, enter `http://127.0.0.1:$METRO_PORT` in its
development server URL field with the bound driver. Confirm Recipes opens
at its signed-out screen before starting a sign-in proof. Follow the T3
driver's diagnostic hint once after a failure and record any blocker.

## Doctor

Run from the launch shell once both listeners are ready and whenever a
journey looks off. Confirm the active simulator's runtime and client bundle.

```bash
(
  set -euo pipefail
  test "$(lsof -t -iTCP:"$API_PORT" -sTCP:LISTEN | sort -u)" = "$API_PID"
  test "$(lsof -t -iTCP:"$METRO_PORT" -sTCP:LISTEN | sort -u)" = "$METRO_PID"
  test "$(git rev-parse HEAD)" = "$(cat "$RUN_DIR/checkout.txt")"
  test "$(curl -fsS --max-time 5 "http://127.0.0.1:$API_PORT/release")" \
    = "{\"commit\":\"$(git rev-parse --short=12 HEAD)\"}"
  test "$(curl -fsS --max-time 5 "http://127.0.0.1:$METRO_PORT/status")" = packager-status:running
  actual="$(psql -Xw -At -v ON_ERROR_STOP=1 -c \
    "SELECT current_database() || ':' || host(inet_server_addr()) || ':' || inet_server_port() || ':' || to_regclass('recipes')::text")"
  test "$actual" = "$(cat "$RUN_DIR/database"):127.0.0.1:$PGPORT:recipes"
  printf 'Checkout %s\nDatabase %s\n' "$(cat "$RUN_DIR/checkout.txt")" "$actual"
  test "$(curl -sS --max-time 5 -o /dev/null -w '%{http_code}' \
    "http://127.0.0.1:$API_PORT/api/users/me/identity")" = 401
)
```

Authenticated readiness means the fixture can open My Recipes and its
development identity resolves to an application user in the run database.
Use the signed-in screen and the saved Recipe row to confirm this in the smoke.

## Drive

Use the [feature map](features/README.md). Start with [sign-in](features/account.md)
and the [manual recipe and copy smoke](features/capture.md) on both runtimes.
Use fresh `"$DEVICE" snapshot -i` refs or visible labels with `"$DEVICE" press`.
If a control is below the fold, scroll within the screen, take a new snapshot,
and confirm every action changed the expected UI. Use a second synthetic
account for cross-user visibility and one case per import entry point.

## Evidence

Save under `$RUN_DIR/ios-18.5/` and `$RUN_DIR/ios-26.5/`. Capture the manual
form before save, the reopened detail, the copy confirmation and clipboard text,
and the read-only database result. Start captures after sign-in. Keep private
fixture addresses, verification screens, tokens, and real data out of proof.
Use descriptive filenames and record the case ID, checkout, native build,
runtime, starting fixture, expected and observed result, and unrun coverage in
`$RUN_DIR/result.md`. Report the run ID and outcomes in the PR.

```bash
EVIDENCE="$RUN_DIR/ios-18.5"  # use ios-26.5 for that runtime
mkdir -p "$EVIDENCE"
"$DEVICE" screenshot "$EVIDENCE/manual-form.png"
"$DEVICE" record start --scope device "$EVIDENCE/copy-ingredients.mp4"
# Copy and verify the clipboard text locally, then stop.
"$DEVICE" record stop
```

## Cleanup

Stop any recording and clear synthetic pasteboard contents. If the bound
driver rejects an empty clipboard write, use `"$DEVICE" clipboard write ' '`
and confirm that a read contains only whitespace. Sign out of the run's
fixture and verify the signed-out screen. If Settings keeps the fixture signed
in, use a temporary Settings button that calls the existing Clerk `signOut()`
directly. Require the loopback API, development Clerk, and the allowlisted
fixture email. Restart the run's Metro with `--clear` if it serves the previous
bundle. Verify sign-out and restore Settings from its original.

If this run installed Recipes on a previously clean reserved
device, remove that installation with `"$DEVICE" uninstall "$APP"`. Close the
T3 device session via `device_close` with both IDs. Pass `shutdown=true` only if this run
booted that simulator. Verify its boot state with `device_list` and release the
claim with `dev-lifecycle release --session "$QA_SESSION" simulator "$UDID"`.
Close the panel without shutting down an authorized borrowed device. Delete
only a temporary simulator this run created, using its recorded device ID.

```bash
dev-lifecycle cleanup --session "$QA_SESSION" --owner "$QA_OWNER" --execute
dev-lifecycle status --session "$QA_SESSION" --owner "$QA_OWNER"
for port in "$API_PORT" "$METRO_PORT"; do
  if lsof -nP -iTCP:"$port" -sTCP:LISTEN; then
    echo "Inspect the listener on $port before dropping the database." >&2
    exit 1
  fi
done

# Use the launch shell's run record and explicit loopback host.
if [[ "${PGHOST:-}" != 127.0.0.1 || "${PGPORT:-}" != 5432 ]] ||
  [[ ! "${PGDATABASE:-}" =~ ^hafa_recipes_verify_[a-z0-9]+$ ]] ||
  [[ -z "${RUN_DIR:-}" || ! -f "$RUN_DIR/database" ]] ||
  [[ "$PGDATABASE" != "$(cat "$RUN_DIR/database")" ]]; then
  echo "Refusing to drop a database outside this loopback Recipes run." >&2
  exit 1
fi
unset PGHOSTADDR PGSERVICE PGSERVICEFILE PGOPTIONS PGPASSWORD
printf 'Drop %s on %s:%s\n' "$PGDATABASE" "$PGHOST" "$PGPORT"
dropdb --no-password --host=127.0.0.1 --port="$PGPORT" --maintenance-db=postgres "$PGDATABASE"
```

If cleanup reports a surviving process, match its exact PID, start time,
command, and worktree against the claim before stopping it. Leave shared
PostgreSQL and Clerk fixture users in place. Restore the temporary sign-in
file from its original, and remove private env and fixture files, run-created
native/dependency outputs, and Metro scratch. Keep sanitized logs and evidence,
and confirm they are readable after teardown. Report the cleaned resources and
any remaining claims.

The executable `serve-local.py` helper is invoked above from `api/`, using
its locked environment. Keep the feature map current as journeys change.

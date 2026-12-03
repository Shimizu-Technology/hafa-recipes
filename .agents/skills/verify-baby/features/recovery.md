# Session recovery

A session expiry prompts the parent to authenticate again while keeping care logs
that are waiting to upload.

## Sub-features

- `warm-401` covers a forced 401 while the app is already running.
- `cold-401` covers a forced 401 after relaunch, with a separate fixture.
- `settings-reauth` covers **Sign in again** when the target build contains it.

## How to get to it (user POV)

- Keep Baby open or start it when its API session has expired.
- Use the sign-in prompt provided by the app, or **Settings → Sign in again**
  when that action is available.

## Driving it with agent-device

Preconditions: Use a fresh signed-in parent and newborn for each case. Have
access to the same synthetic login for reauthentication.

- **Queue.** Follow the stop-and-verify steps in the [care recipe](care.md).
  Add one distinguishable diaper while offline. Confirm the UI shows the
  entry and the local database remains unchanged.
- **Force 401.** Run `touch "$RUN_DIR/force-401"` before `start_api`. Keep the
  marker in place until the client encounters the rejection. Bring Baby
  forward for the warm case. For the cold case, close the app before starting
  the API, then reopen with the same Baby dev-client deep link from Launch.
  Confirm `Baby QA: sent controlled 401` in `api.log`, the sign-in prompt in
  Baby, and that the queued entry has yet to upload. The API's `/up` endpoint
  remains reachable during the fault.
- **Recover.** Run `rm "$RUN_DIR/force-401"`, run Doctor, and sign in as the
  original synthetic user. Confirm the queued record appears exactly once in
  Care history and the run database. For the Settings path, start from a
  separate queued fixture, take **Sign in again**, reconnect and verify the
  same result.

## Gotchas

- **Sign out** can clear the local vault. Keep the app installed and use the
  reauthentication prompt. Never clear Keychain or switch users mid-case.
- The marker affects all Baby routes on this run's API. Do not stage it while
  another journey uses that API. Anonymous 401s do not prove session
  recovery. Clear the marker after a failed attempt too.

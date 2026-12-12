# Password sign-in timing after the fix (Håfa Recipes 3.2.2)

Date: 2026-12-12, 21:49–21:59 ChST (an earlier run on `7b1b19f` was 20:48–21:12). This rechecks the Dec 12 finding in PR #1091 (`output/recipes-appstore-3.2.1/screenshots/signin-check.md`), where "Preparing your recipe library" stayed up for about 41 and 48 seconds in 2 of 4 fresh-install sign-ins.

## Result

**9 of 9 fresh-install password sign-ins on `1aae44aff` reached the signed-in Library without a wait.** The app's network log shows the Library's API requests finishing 2.96–3.74 s after the tap, with no gap over 5 s in any run. On screen the Library appeared 7.4–9.5 s after the tap, because iOS's Save Password sheet covers the app until the script dismisses it (4.1–6.1 s). "Preparing your recipe library" showed in one poll (1.9 s) in run 8.

| Run | Save Password dismissed | "Preparing" seen | Signed-in Library on screen | Library API requests (network log) |
| --- | --- | --- | --- | --- |
| 1 | 4.4 s | no | 8.0 s | 18, done by 3.29 s |
| 2 | 5.6 s | no | 8.8 s | 22, done by 3.07 s |
| 3 | 5.8 s | no | 9.5 s | 18, done by 3.24 s |
| 4 | 4.2 s | no | 7.6 s | 18, done by 3.14 s |
| 5 | 5.7 s | no | 9.1 s | 18, done by 3.54 s |
| 6 | 5.6 s | no | 8.9 s | 18, done by 3.08 s |
| 7 | 5.7 s | no | 9.0 s | 22, done by 3.74 s |
| 8 | 4.1 s | 1.9 s | 7.4 s | 18, done by 3.18 s |
| 9 | 6.1 s | no | 9.5 s | 18, done by 2.96 s |

Times are seconds after tapping Sign In. The UI was polled through accessibility snapshots, about one per second, slower while the system sheet was up. Runs 2 and 7 made four more API requests than the others. That fits the bootstrap race happening and the gate asking again under the new owner, but the log doesn't show request paths, so it's unconfirmed.

Before the fix, the slow runs waited 41–48 s on "Preparing", with about 47 s of network silence, and the Library loaded about 50 s after the tap (PR #1091). The first version of the fix (`7b1b19f`) gave the same result as this one: 9 of 9 runs, Library requests done by 2.8–3.6 s.

`runs/run*.json` holds each run's state timeline. `runs/run*-network.txt` holds its requests by host (Clerk or API), status and time after the tap.

## How it was run

- **Build:** Release `iphonesimulator` build of this branch (`1aae44aff`), production EAS environment (`eas env:pull --environment production`: Clerk `pk_live_` publishable key, `EXPO_PUBLIC_CLERK_ENVIRONMENT=production`), `EXPO_PUBLIC_APP_ENV=production`, and no `EXPO_PUBLIC_API_BASE_URL`, so it used `https://recipe-api-x5na.onrender.com`. That's the build-132 configuration. Sentry upload was off. Marketing version 3.2.1 (no bump here); build 128 is the local counter.
- **Device:** iPhone 16 Pro simulator, iOS 18.5 (`share-redesign-ios185`), chosen because it had no Recipes install and no Recipes keychain items before the first (`7b1b19f`) run; for this run it held only that run's signed-out leftovers. The two simulators that had another session's Recipes install were left alone.
- **Fresh install each run:** reinstall the app (wiping its storage), launch, tap Sign in, enter the account, tap Sign In, poll until the signed-in Library shows, then sign out in the app. Each sign-out cleared the Clerk session, so the next install started signed out.
- **Account:** the App Review demo account. `signin_run.py` reads its file and passes the email to `agent-device fill --text-stdin` and the password to the simulator pasteboard through `simctl pbcopy` on stdin. It pastes the password into the secure field and clears the pasteboard afterwards. No value was printed, typed on a command line, or written to a log. Snapshots weren't saved, since they include the email field's text.
- **Read-only:** nothing was created, edited or deleted on the account. The app's own sign-in traffic ran as usual (each run includes two automatic `201` POSTs from the app). The script signed every session out in the app (`signed_out: true` in each run's JSON).
- **Load gate:** one-minute load under 20 before the build, the simulator boot, and every reinstall and launch. The script checks it itself with `os.getloadavg()`.

`signin_run.py` and `netsum.py` are the scripts used, and they run from a clean checkout. For each run: `SIM_UDID=<udid> python3 -I signin_run.py <agent-device> <HfaRecipes.app> runN <out-dir>`, with `log stream --style ndjson` on the app's `com.apple.network` and `com.apple.CFNetwork` subsystems saved alongside. Then `python3 -I netsum.py <log> <tap_epoch> 12`.

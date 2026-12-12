# Password sign-in timing after the fix (Håfa Recipes 3.2.2)

Date: 2026-12-12, 22:59–23:10 ChST, on `7b406d454` (the fail-closed gate). This rechecks the Dec 12 finding in PR #1091 (`output/recipes-appstore-3.2.1/screenshots/signin-check.md`), where "Preparing your recipe library" stayed up for about 41 and 48 seconds in 2 of 4 fresh-install sign-ins.

## Result

**9 of 9 fresh-install password sign-ins showed the signed-in Library 2.50–3.05 s after the tap, with no wait.** "Preparing your recipe library" showed for 0.45–0.75 s before the Library in every run. In 1 run (run 3) the fail-closed re-check also showed: the Library appeared for one frame, then "Preparing" for 0.35 s, then the Library again.

| Run | "Preparing" before Library | Library on screen | "Preparing" after Library | Library API requests | Save Password sheet dismissed |
| --- | --- | --- | --- | --- | --- |
| 1 | 0.75 s | 2.75 s | none | 18, done by 2.99 s * | 5.3 s |
| 2 | 0.75 s | 2.85 s | none | 18, done by 3.19 s | 5.5 s |
| 3 | 0.45 s | 2.50 s | **0.35 s** (then Library at ~2.9 s) | 24, done by 3.25 s | 5.4 s |
| 4 | 0.70 s | 2.90 s | none | 18, done by 3.26 s | 5.6 s |
| 5 | 0.70 s | 3.05 s | none | 18, done by 3.46 s | 4.0 s |
| 6 | 0.70 s | 2.80 s | none | 18, done by 3.12 s | 5.6 s |
| 7 | 0.65 s | 2.65 s | none | 18, done by 3.05 s | 4.4 s |
| 8 | 0.60 s | 2.60 s | none | 18, done by 3.20 s | 5.3 s |
| 9 | 0.70 s | 2.75 s | none | 18, done by 3.02 s | 5.4 s |

Times are seconds after tapping Sign In. The screen columns come from a recording of each run (`runs/run*-frames.txt`, 20 frames a second), and the request column from the app's network log (`runs/run*-network.txt`). The two line up: the Library appears as its requests finish. iOS's Save Password sheet then dims the Library until the script dismisses it; the snapshot poller (`runs/run*.json`) only sees the Library under the app after that, at 6.7–8.3 s.

\* Run 1 also made three requests at 6.0–6.2 s, after the Save Password sheet closed. They look like a refetch when the app came back to the foreground; the Library was already on screen.

Run 3 is the race this PR is about. The first count check answered before `/me/identity`, so the Library opened. Then `/me/identity` recorded the recipe owner and the gate closed while it checked again (24 API requests instead of 18). It reopened 0.35 s later. Before the fix, that re-check never started, and the gate sat on "Preparing" for about 47 s until Clerk refreshed its token.

**Before the fix (PR #1091):** 2 of 4 runs waited 41–48 s on "Preparing", with about 47 s of network silence, and the Library loaded about 50 s after the tap. The earlier versions of this fix (`7b1b19f`, `1aae44aff`) also showed no wait in 9 of 9 runs each, but they kept private screens open during the re-check.

## How it was run

- **Build:** Release `iphonesimulator` build of this branch (`7b406d454`), production EAS environment (`eas env:pull --environment production`: Clerk `pk_live_` publishable key, `EXPO_PUBLIC_CLERK_ENVIRONMENT=production`), `EXPO_PUBLIC_APP_ENV=production`, and no `EXPO_PUBLIC_API_BASE_URL`, so it used `https://recipe-api-x5na.onrender.com`. That's the build-132 configuration. Sentry upload was off. Marketing version 3.2.1 (no bump here); build 128 is the local counter.
- **Device:** iPhone 16 Pro simulator, iOS 18.5 (`share-redesign-ios185`), chosen because it had no Recipes install and no Recipes keychain items before the first (`7b1b19f`) run; for the later runs it held only those runs' signed-out leftovers. The two simulators that had another session's Recipes install were left alone.
- **Fresh install each run:** reinstall the app (wiping its storage), launch, tap Sign in, enter the account, tap Sign In, poll until the signed-in Library shows, then sign out in the app. Each sign-out cleared the Clerk session, so the next install started signed out.
- **Account:** the App Review demo account. `signin_run.py` reads its file and passes the email to `agent-device fill --text-stdin` and the password to the simulator pasteboard through `simctl pbcopy` on stdin. It pastes the password into the secure field and clears the pasteboard afterwards. No value was printed, typed on a command line, or written to a log. Snapshots weren't saved, since they include the email field's text.
- **Read-only:** nothing was created, edited or deleted on the account. The app's own sign-in traffic ran as usual (each run includes two automatic `201` POSTs from the app). The script signed every session out in the app (`signed_out: true` in each run's JSON).
- **Load gate:** one-minute load under 20 before the build, the simulator boot, and every reinstall and launch. The script checks it itself with `os.getloadavg()`.

- **Recordings:** each run was recorded from just before the tap (`RECORD=<path>`), and `flashscan.py` classified the frames without anyone viewing them. It reads the top band of each frame: the Library and the sign-in form have a title there, while "Preparing" is a blank top over a centred card. Two frames, both after the sign-in form had gone, were viewed once to check the labels. The recordings showed the email field before the tap, so they were deleted and are not committed.

`signin_run.py`, `netsum.py` and `flashscan.py` are the scripts used, and they run from a clean checkout. For each run: `RECORD=<run.mp4> SIM_UDID=<udid> python3 -I signin_run.py <agent-device> <HfaRecipes.app> runN <out-dir>`, with `log stream --style ndjson` on the app's `com.apple.network` and `com.apple.CFNetwork` subsystems saved alongside. Then `python3 -I netsum.py <log> <tap_epoch> 12` and `python3 -I flashscan.py <run.mp4> <tap_epoch − record_started_epoch>`.

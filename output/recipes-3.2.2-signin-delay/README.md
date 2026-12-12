# Password sign-in timing after the fix (Håfa Recipes 3.2.2)

Date: 2026-12-12, 20:48–21:12 ChST. This rechecks the Dec 12 finding in PR #1091 (`output/recipes-appstore-3.2.1/screenshots/signin-check.md`), where "Preparing your recipe library" stayed up for about 41 and 48 seconds in 2 of 4 fresh-install sign-ins.

## Result

**9 of 9 fresh-install password sign-ins reached the signed-in Library without a wait.** The app's network log shows the Library loading 2.8–3.6 s after the tap. On screen it appeared 7.1–9.1 s after the tap, because iOS's Save Password sheet covers the app until the script dismisses it (3.8–5.8 s). "Preparing your recipe library" was seen in only one poll, at about 1.8 s, in three runs.

| Run | Save Password dismissed | "Preparing" seen | Signed-in Library on screen | Library API burst (network log) |
| --- | --- | --- | --- | --- |
| 1 | 5.5 s | no | 8.8 s | not captured |
| 2 | 3.9 s | 1.9 s | 7.2 s | not captured |
| 3 | 3.8 s | 1.8 s | 7.1 s | not captured |
| 5 | 4.0 s | no | 7.5 s | not captured |
| 6 | 4.7 s | no | 8.0 s | not captured |
| 7 | 3.8 s | 1.8 s | 7.1 s | not captured |
| 8 | 5.5 s | no | 8.7 s | 18 requests, 2.08–2.80 s |
| 9 | 5.8 s | no | 9.1 s | 18 requests, 2.61–3.56 s |
| 10 | 5.5 s | no | 8.7 s | 18 requests, 2.19–3.06 s |

Times are seconds after tapping Sign In. The UI was polled through accessibility snapshots, about one per second, slower while the system sheet was up. Before the fix the slow runs waited 41–48 s on "Preparing" and the Library loaded about 50 s after the tap (PR #1091).

Run 4 is missing: it stopped at the script's 280 s guard before it wrote anything (a snapshot stalled). The next run's fresh install came up as a guest, so it left no signed-in session on the phone.

In runs 8–10 the network log (`runs/run*-network.txt`) shows five Clerk requests finishing by about 2 s, then the Library's 18 API requests straight after, with no gap. Before the fix, the slow runs had two API requests, then about 47 s of silence until Clerk's next session request.

## How it was run

- **Build:** Release `iphonesimulator` build of this branch (`a657144ec`), production EAS environment (`eas env:pull --environment production`: Clerk `pk_live_` publishable key, `EXPO_PUBLIC_CLERK_ENVIRONMENT=production`), `EXPO_PUBLIC_APP_ENV=production`, and no `EXPO_PUBLIC_API_BASE_URL`, so it used `https://recipe-api-x5na.onrender.com`. That's the build-132 configuration. Sentry upload was off. Marketing version 3.2.1 (no bump here); build 128 is the local counter.
- **Device:** iPhone 16 Pro simulator, iOS 18.5 (`share-redesign-ios185`), chosen because it had no Recipes install and no Recipes keychain items. The two simulators that had another session's Recipes install were left alone.
- **Fresh install each run:** reinstall the app (wiping its storage), launch, tap Sign in, enter the account, tap Sign In, poll until the signed-in Library shows, then sign out in the app. Each sign-out cleared the Clerk session, so the next install started signed out.
- **Account:** the App Review demo account. `signin_run.py` reads its file and passes the email to `agent-device fill --text-stdin` and the password to the simulator pasteboard through `simctl pbcopy` on stdin. It pastes the password into the secure field and clears the pasteboard afterwards. No value was printed, typed on a command line, or written to a log. Snapshots weren't saved, since they include the email field's text.
- **Read-only:** nothing was created, edited or deleted on the account. The app's own sign-in traffic ran as usual (each run includes two automatic `201` POSTs from the app). Every session was signed out in the app: runs 5–10 by the script, runs 1–3 and one discarded attempt by hand (their JSON says `signed_out: false` because the script's sign-out step failed then).
- **Load gate:** one-minute load under 20 before the build, the simulator boot, and every launch.

`signin_run.py` and `netsum.py` are the scripts used. `runs/` holds each run's state timeline.

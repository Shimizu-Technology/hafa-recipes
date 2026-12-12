# Password sign-in check against production (Håfa Recipes 3.2.1)

Date: 2026-12-12, 19:25–19:58 ChST. Leon approved this check. Nothing was fixed in code.

## Result

**Every sign-in reached the Library without a relaunch. In 2 of 4 attempts, though, "Preparing your recipe library" stayed up for about 41 and 48 seconds before the Library opened by itself.** In the other two, the Library loaded about 3 seconds after tapping Sign In. When it was slow, the app was idle on the network the whole time and continued right after Clerk's next session request, about 49–50 seconds after sign-in.

An App Review tester who hits the slow case sees a spinner for close to a minute. It did not hang indefinitely in any run.

| Run | Device | Save Password? prompt | "Preparing" on screen | Library open (no relaunch) | End state |
| --- | --- | --- | --- | --- | --- |
| 1 | iPhone 17 Pro Max, iOS 26.5, clean install | 6.3 s, dismissed at 7.1 s | 9.8 s → 50.5 s (**~41 s**) | **51.3 s** | [run1-end.png](signin-check/run1-end.png) |
| 2 | same simulator, clean install | 4.8 s, dismissed at 35.1 s * | not observed * | **~3 s** by the network log * | [run2-end.png](signin-check/run2-end.png) |
| 3 | same simulator, clean install | 2.9 s, dismissed at 4.1 s | first seen at 1.9 s, gone by 6 s | **~3 s** by the network log (UI confirmed at 7.4 s) | [run3-end.png](signin-check/run3-end.png) |
| 4 (extra) | iPhone 16 Pro Max, iOS 18.5, clean install | 7.8 s, dismissed at 8.7 s | 1.8 s → 50.0 s (**~48 s**) | **50.9 s** | not captured; this session went on to the share re-shoot |

Times are seconds after tapping Sign In. The UI was polled about once a second through accessibility snapshots, which are slower while the system Save Password sheet is up.

\* Run 2: the snapshot tool stalled on the Save Password sheet for about 30 seconds, so its UI timing is not usable. The network log shows the full Library load (23 API requests) at 2.4–3.4 s, and the end-state screenshot shows the Library. A screenshot taken while the tool still reported the sheet (blurred and looked at only to check layout, then deleted) already showed the signed-in Library.

The review account's Library is empty ("No recipes yet") in all runs. That is its current production state; Discover is where it finds recipes.

## What the logs show

Connections were mapped from the app's network log: C3/C4 are `clerk.hafa-recipes.com`, C5/C6 are `recipe-api-x5na.onrender.com`, C2 is Apple's connectivity probe to `clients3.google.com`. Requests per second (`xN` is the number of requests on that connection in that second):

```
run 1 (slow)  19:32:30 C3 C4 C3 | :31 C3 C4 C6x2 | 19:33:05 C2 | 19:33:19 C3x2 | 19:33:20 C6 C4 C5 C6x13
run 2 (fast)  19:37:50 C3 | :51 C4 C3 | :52 C3 C4 C6x2 C5 C6x13 | :53 C5 C6x8
run 3 (fast)  19:46:40 C3 | :41 C4 C3 C5 | :42 C3 C4 C6x3 C5 C6x10 | :43 C6x3
run 4 (slow)  19:56:27 C3 | :28 C4 C3x2 C4 C6x2 | 19:56:59 C2 | 19:57:16 C3x2 | 19:57:17 C6 C4 C5 C6x12
```

- Both slow and fast runs start the same way: about five Clerk requests and two API requests within ~2 seconds of the tap. No request failed or timed out; the only errors were normal cancellations (`-999`).
- In the fast runs, the Library load (about 15–23 API requests) follows straight away.
- In the slow runs, nothing happens for about 47 seconds apart from the connectivity probe. Then two Clerk requests arrive (49.6 s and 49.2 s after the tap), and the Library load follows within a second.
- So the server is not slow. The app is waiting on the client side for something that only changes when Clerk makes its next request.

### Where to look (for the lead; not changed here)

`mobile/components/AccountAccessGate.tsx` shows "Preparing your recipe library" while `loading` is true:

```ts
const loading = onboarding.status === 'pending' ||
  (restoredSessionId !== sessionId && !restorationError) ||
  accountAccess.isPending || !userLoaded;
```

The recipe-count query that clears `accountAccess.isPending` only runs once `restoredSessionId === sessionId`, which a `useEffect` keyed on `[signedInProduction, sessionId, userId, restorationAttempt]` sets. In the slow runs, that query did not go out until the next Clerk update.

**Hypothesis, unconfirmed:** right after a password sign-in, Clerk sometimes publishes the new session before `userLoaded` or the session/user IDs settle. One of the conditions above then stays false until Clerk's next update, probably its scheduled session-token refresh about 50 seconds later (Clerk session tokens last 60 seconds). Logging the gate's inputs in a debug build would confirm or rule it out. Whether the Save Password sheet shows first doesn't predict it: run 1 (slow) showed the sheet before "Preparing", while run 4 (also slow) showed "Preparing" first.

## How it was run

- **Build:** Release simulator build of `main` (`88e28d8e6`; `mobile/` identical to `origin/main` and unchanged since build 132's `27d073aec`). Production EAS environment (`eas env:pull --environment production`), `EXPO_PUBLIC_APP_ENV=production`, no `EXPO_PUBLIC_API_BASE_URL`, so it used `https://recipe-api-x5na.onrender.com`. The bundle had no local URL and did contain the production API URL. Sentry source-map upload was skipped. The EAS production environment has no PostHog key or Sentry DSN, so neither was set. Simulator build number 128 is a local counter; marketing version 3.2.1.
- **Clean installs:** each run uninstalled the app, reset that simulator's keychain (a simulator created for this check, so no other app's data was there), reinstalled, launched, and signed in. Both simulators were created for this task and deleted afterwards.
- **Load gate:** one-minute load under 20 before the build, before each boot and before each launch. Every check passed (between 5.9 and 19.3).
- **Account:** the App Review demo account. Its username and password went from `~/.local/state/hafa-recipes/app-review-demo-account.txt` straight into the simulator pasteboard and were pasted into the fields; they were never printed, typed or recorded, and the pasteboard was cleared after each paste. No screenshot was taken while the password field was on screen.
- **Read-only:** no recipe, plan, grocery item, setting or profile field was created, edited or deleted. The share card on iOS 26.5 and 18.5 was closed with ✕ without saving. Each sign-in created a Clerk session, and the app made its usual sign-in requests (which the API may log, for example as an identity's last sign-in time). All four sessions were signed out in the app before the simulators were deleted.
- **Script:** the timed run was `signin_run.py` in the session scratchpad (not committed). It polls `agent-device snapshot` about once a second, taps "Not Now" on the Save Password prompt, and records when "Preparing your recipe library" and the signed-in Library first appear.

## Also seen

- The iPhone share card still shows the full gray backdrop on iOS 26.5 with this production build ([ios265-share-gray.png](signin-check/ios265-share-gray.png)). That makes three times out of three on 26.5, so the slot 2 re-shoot used iOS 18.5 (see `screenshots.md`).
- The `agent-device` snapshot tool can't read the iOS 26.5 Save Password sheet: it returns an empty tree, or stalls for up to 30 seconds. That's a tool limitation, not an app bug.

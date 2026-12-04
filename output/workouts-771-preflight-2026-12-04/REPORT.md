# Håfa Workouts #771 — Device Baseline & Share Probe Preflight Report

- **Ticket:** Shimizu-Technology/hafa-recipes#771 (program `hafa-recipes-2027`, slice `2a.01`)
- **Date:** 2026-12-04
- **Branch:** `prog/workouts-p1-01-preflight` (based on `origin/main` at `4e9aa0a6271c0074195739a1b2fc072cda9cba32`)
- **Scope:** Agent preflight on simulators only (iOS 18.5, iOS 26.5, watchOS 26.5) against an isolated local API (`127.0.0.1:8833`) and throwaway loopback PostgreSQL database (`hafa_recipes_verify_fxcvre5u`, dropped on completion). No product code changes. Physical iPhone + Apple Watch Ultra 1 Session 1 and real WodUp app share remain open for Leon.

---

## 1. Automated Test Suites (`workouts-mobile/`)

| Suite | Command | Result | Duration |
| --- | --- | --- | --- |
| Workouts Vitest | `npm test` | **148 files passed**, **2,250 passed**, 0 failed, 1 skipped (2,251 total) | 22.90s |
| Watch Core XCTest | `npm run test:watch` (`scripts/test-watch.sh`) | **68 executed, 68 passed, 0 failures** (Swift Testing: 0 tests in 0 suites) | 1.24s |

---

## 2. Simulator Preflight Results

Built once from `origin/main` (`HfaWorkouts.app` + embedded `ShareExtension.appex` + `Watch/HafaWatch.app`, arm64 simulator) and verified on:
- **iOS 18.5:** `iPhone 16 Pro` (`30780651-0D32-409D-B483-69850C0583B2`) via T3 `device_open` / `agent-device`
- **iOS 26.5:** `iPhone 17 Pro` (`10843A3D-08E4-41B5-B92C-55DB8FD3EDDE`) via T3 `device_open` / `agent-device`
- **watchOS 26.5:** `Apple Watch Ultra 3 (49mm)` (`F20FAF84-EF6B-4C7E-ACBF-ADB976C423C4`) via `simctl` (T3 `device_list` exposes iOS only)

| Preflight Case | iOS 18.5 | iOS 26.5 | watchOS 26.5 | Notes & Evidence |
| --- | --- | --- | --- | --- |
| Nov 17 class detail (`BUILD \| BRIK · Tue Nov 17`, Everest 2/3, 4 coach notes) | PASS | PASS | — | [ios-18.5/01-nov17-detail.png](evidence/ios-18.5/01-nov17-detail.png), [ios-26.5/01-nov17-detail.png](evidence/ios-26.5/01-nov17-detail.png) |
| Part A AMRAP 15 clock through background / lock (`home` 5–6s) | PASS | PASS | — | Clock kept running without pausing (`14:46→13:57` on iOS 18.5; `14:45→13:50` on iOS 26.5; `1 round done`, `Pause` active). [ios-18.5/02-part-a-after-bg.png](evidence/ios-18.5/02-part-a-after-bg.png), [ios-26.5/02-part-a-after-bg.png](evidence/ios-26.5/02-part-a-after-bg.png) |
| Termination & relaunch during 3:00 rest between A and B | **PARTIAL / FAIL (Defect 2)** | **PARTIAL / FAIL (Defect 2)** | — | Wall-clock rest survived termination accurately (`2:50→2:15` on iOS 18.5; `2:59→2:02` on iOS 26.5), but the `"Your clock kept running"` sheet expected by `workouts-watch-design.md` §8 did not appear. [ios-18.5/03-rest-kept-running.png](evidence/ios-18.5/03-rest-kept-running.png), [ios-26.5/03-rest-kept-running.png](evidence/ios-26.5/03-rest-kept-running.png) |
| Part B AMRAP 15 clock through Control Center pull-down (4–5s) | PASS | PASS | — | Clock kept running without pausing (`14:47→14:38` on iOS 18.5; `14:48→14:29` on iOS 26.5; `1 round done`). [ios-18.5/04-part-b-after-cc.png](evidence/ios-18.5/04-part-b-after-cc.png), [ios-26.5/04-part-b-after-cc.png](evidence/ios-26.5/04-part-b-after-cc.png) |
| Score review (Rx/Scaled gate, rounds + extra reps) & Save class | PASS | PASS | — | `Save class` stayed disabled until Rx/Scaled chosen for both A and B; saved as partial session (`A 1 + 0 · B 1 + 0`, 6 sets, 3 min). [ios-18.5/05-score-review.png](evidence/ios-18.5/05-score-review.png), [ios-18.5/06-saved-session.png](evidence/ios-18.5/06-saved-session.png) |
| Copy for WodUp (clipboard formatting) | PASS | PASS | — | Tested on saved session detail (iOS 18.5) and Score Review (iOS 26.5). Clipboard matched `BUILD \| BRIK · Tue Nov 17` + `A: 1 round + 0 reps · Rx` + buy-in/round splits + `B: 1 round + 0 reps · Rx`. [ios-18.5/07b-copy-for-wodup.png](evidence/ios-18.5/07b-copy-for-wodup.png), [ios-26.5/05-score-copy-wodup.png](evidence/ios-26.5/05-score-copy-wodup.png) |
| History & Progress persistence | PASS | PASS | — | Saved sessions appeared immediately under `HISTORY & PROGRESS` (`1 session · 3 workout minutes` → `2 sessions · 6 workout minutes`, `A: 1 + 0 · B: 1 + 0`). [ios-18.5/07-history.png](evidence/ios-18.5/07-history.png), [ios-26.5/06-history.png](evidence/ios-26.5/06-history.png) |
| Expedited morning nudge + warm/cold notification taps | **FAIL / BLOCKED (Defect 1)** | **FAIL / BLOCKED (Defect 1)** | — | Tapping `Save morning reminder` immediately unchecked the toggle and showed `"The morning reminder needs the installed Håfa Workouts app."` without requesting iOS notification permission, blocking scheduling and warm/cold tap tests. [ios-18.5/08-morning-reminder.png](evidence/ios-18.5/08-morning-reminder.png), [ios-26.5/07-morning-reminder.png](evidence/ios-26.5/07-morning-reminder.png) |
| Safari Share Probe (`wodup.com`) & Share Recovery | PASS (with Defects 3–5) | PASS (with Defects 3–5) | — | Safari share captured `2,920 chars / 77 lines` of visible text and stripped query/fragment (`isPublic: false`). Reopening Workouts recovered the pending receipt into `TODAY'S CLASS` (`/extract?class=1`). [ios-18.5/10-share-probe-safari.png](evidence/ios-18.5/10-share-probe-safari.png), [ios-18.5/11-share-recovery.png](evidence/ios-18.5/11-share-recovery.png), [ios-26.5/08-share-probe-safari.png](evidence/ios-26.5/08-share-probe-safari.png), [ios-26.5/09-share-recovery.png](evidence/ios-26.5/09-share-recovery.png) |
| Watch simulator: Health gate & Home | — | — | PASS | `HafaWatch.app` launched on watchOS 26.5 and rendered the `Today's class` Health setup gate cleanly. [watchos-26.5/01-watch-home-parts.png](evidence/watchos-26.5/01-watch-home-parts.png) |
| Watch simulator: Checkpoint recovery mid-Part A | — | — | PASS | Seeded native `active-class.json` recovered straight into `AMRAP 15`, `8:00`, `ROUND 2`, `+1 round`, `Up: 15 Deadlift · 75% BW · 20...`. [watchos-26.5/02-watch-recovery-part-a.png](evidence/watchos-26.5/02-watch-recovery-part-a.png) |
| Watch simulator: Parts & Score finish summary | — | — | PASS | Seeded finished `active-class.json` rendered `Class done`, `A · AMRAP` `3 + 12` (`Rounds + extra reps`), `B · AMRAP` `Skipped`, with Save/Discard controls. [watchos-26.5/03-watch-score-finish.png](evidence/watchos-26.5/03-watch-score-finish.png) |

---

## 3. Share Probe Result

### 3.1 What simulators confirmed (Safari on `wodup.com`)
Sharing `https://www.wodup.com/` (redirected to `https://about.wodup.com/`) from iOS Safari into Håfa Workouts on both iOS 18.5 and iOS 26.5 produced identical redacted App Group receipts in `group.com.shimizutechnology.hafaworkouts/workouts-share-journal.v1.plist`:

```json
{
  "url_redacted": { "scheme": "https", "host": "about.wodup.com", "path_len": 1, "has_query": false, "has_fragment": false },
  "text_redacted": { "chars": 2920, "lines": 77 },
  "files": [],
  "isPublic": false,
  "visibilityChosen": true,
  "visibilityPending": false,
  "discoverTapped": false,
  "typedFormats": true
}
```

- `ClassPagePreprocessor.js` ran inside Safari (`com.apple.property-list`), stripped query/fragment on `*.wodup.com`, and captured visible `document.body.innerText` up to 30,000 chars.
- `CaptureConfirmation.swift` hid the Private/Discover picker for `wodup.com` and labeled the primary action `Keep class source`, but still required a second `Done` tap on `"Class ready to review"`.
- Reopening Håfa Workouts recovered the pending receipt from `workouts.share.pending.v1` and opened `/extract?class=1`.

### 3.2 Static risks for native WodUp app shares (cannot be reproduced without a signed-in WodUp account)
1. **`workouts-mobile/plugins/share-activation.cjs`:** Activates only for 1 `NSExtensionItem` containing either 1 attachment or 1–4 `public.image` attachments (plus the 2-item Safari PDF+URL rule). If the native WodUp app shares a mixed item (e.g., 1 URL + 1 text attachment in one `NSExtensionItem`), iOS will hide Håfa Workouts from the Share Sheet.
2. **`CaptureProviderLoader.swift`:** Checks `public.url` in an `if / else if` chain before `public.image` and `public.text`. If WodUp sends a single `NSItemProvider` advertising both `public.url` and `public.text`, the text instructions are dropped.
3. **`components/share-capture.tsx`:** If a native WodUp share arrives with only a `wodup.com` URL and no text, `isClassPage(sourceURL)` routes it as `kind: "text"` with `text: ""` (empty draft, because WodUp pages are authenticated and never fetched server-side).

### 3.3 Exact instructions for Leon's real WodUp share (Session 1, Step 4)
- **What to share:** From the native **WodUp** iOS app on Leon's iPhone, open today's Unified class (or the Nov 17 class) and tap **Share** once into the current Håfa Workouts TestFlight build (`1.1.0 (51)`).
- **What to observe:**
  1. Does **Håfa Workouts** appear in WodUp's iOS Share Sheet?
  2. If yes, after tapping `Keep class source` → `Done` and opening Håfa Workouts, does the class review draft contain the **workout instructions** (parts/movements) or **only a WodUp link / empty text**?
  3. If Håfa Workouts is **absent** from WodUp's Share Sheet (or arrives URL-only), do not retry repeatedly—flag it so the release agent can ship a one-off diagnostic activation build before repeating the share.
- **What the diagnostic build would record (redacted only, no class text or URL tokens):**
  - `extensionItemCount` and `attachmentCount` per item
  - `registeredTypeIdentifiers` array for each `NSItemProvider`
  - Which representation types loaded (`url`, `text`, `image`, `pdf`)
  - Redacted `url_host`, `has_query`, `has_fragment`, `text_chars`, `text_lines`, and `image_count`

---

## 4. Baseline Defects Found (One Line Each)

1. **Morning reminder unavailable on the tested simulator builds:** In `Settings → Reminders and rest alerts`, enabling `Morning reminder` and tapping `Save morning reminder` immediately unchecks the toggle and shows `"The morning reminder needs the installed Håfa Workouts app."` without prompting for iOS notification permission, blocking morning nudge scheduling and warm/cold tap tests on the iOS 18.5 and iOS 26.5 simulators. That message appears only when `nativeNotifications()` (`workouts-mobile/lib/notifications-adapter.ts`) falls back to `unavailable`, which on iOS happens only when loading `expo-notifications` throws. Why it throws on these simulators, and whether installed device builds are affected, is not yet established; #840 diagnoses it (`evidence/ios-18.5/08-morning-reminder.png`, `evidence/ios-26.5/07-morning-reminder.png`).
2. **Missing `"Your clock kept running"` sheet on relaunch after termination during rest:** Force-terminating and relaunching Håfa Workouts during the 3:00 rest between Part A and Part B preserves the wall-clock countdown (`2:50→2:15` on iOS 18.5; `2:59→2:02` on iOS 26.5) but resumes directly to the Rest screen without showing the confirmation sheet expected by `workouts-watch-design.md` §8 (reproduced on iOS 18.5 & iOS 26.5; `evidence/ios-18.5/03-rest-kept-running.png`, `evidence/ios-26.5/03-rest-kept-running.png`).
3. **Share Extension requires two taps to complete a class share:** Tapping `Keep class source` on a shared `wodup.com` page transitions to a second `"Class ready to review"` screen with a `Done` button instead of dismissing on the first tap (reproduced on iOS 18.5 & iOS 26.5; `CaptureConfirmation.swift`, aligns with planned `2a.02` one-tap completion).
4. **Share recovery misreports signed-in user as signed out:** Reopening Håfa Workouts after sharing `wodup.com` from Safari while already signed in prompts `"Import your saved source? This source was shared while no Workouts account was available."` instead of binding to the active account (reproduced on iOS 18.5 & iOS 26.5).
5. **Duplicate privacy copy on the WodUp Share Extension sheet:** The sheet displays both `"This class stays private. Open Håfa Workouts to confirm its date and review the parts before importing."` and `"Class programming stays private. Open Håfa Workouts to review and save its parts."` back-to-back (`evidence/ios-18.5/10-share-probe-safari.png`, `evidence/ios-26.5/08-share-probe-safari.png`).

---

## 5. Leon's Session 1 Checklist (Current Build — iPhone + Apple Watch Ultra 1)

- **Target build:** Håfa Workouts TestFlight **`1.1.0 (51)`** (the current TestFlight build per the lead; X1 watch gate passed on `1.1.0 (47)`). Record iPhone iOS version and Apple Watch Ultra 1 watchOS version before starting.
- **Fixture class:** **`BUILD | BRIK · Tue Nov 17`** (dated to today as a disposable class: Part A AMRAP 15 with 1000 m Run buy-in + 3:00 rest, Part B AMRAP 15 with 1000 m Run buy-in, Part C Cool-down, Part D Accessory) — or today's real Unified class.
- **Estimated time:** **15–20 minutes total** (steps 1–3 take ~10–13 min; step 4 takes ~5–7 min including next-class screen photos).
- **Watch design cases covered:** `workouts-watch-design.md` §8 cases **7** (offline watch finish + delivery after reconnect; locked-period delivery is unverified unless the watch shows it, see Step 2), **8** (Action Button round counting + single Cross Training Health workout), and **10** (deleting the watch Health sample removes observation without re-exporting or losing the Håfa score).

### Step 1 — Match phone & watch, Action Button, Health access (~2 min)
- [ ] Open signed-in **Håfa Workouts `1.1.0 (51)`** on iPhone and verify `BUILD | BRIK · Tue Nov 17` (or today's disposable class) is visible.
- [ ] Open **Håfa Workouts** on Apple Watch Ultra 1 and verify the dated class title and parts (`A`, `B`, `C`, `D`) match the phone.
- [ ] On Ultra 1: confirm **Action Button → Workout → Håfa Workouts → Today's class**, and accept **Allow Health** if prompted.
- **Expected:** Watch shows `"Health is set up"` and lists the same dated class as the phone.

### Step 2 — Offline watch run + Action Button + locked/cold iPhone delivery (~5–7 min)
- [ ] Put Watch Ultra 1 in **Airplane Mode** (or move iPhone out of range).
- [ ] Start the class via the **Action Button**, tap Action to clear buy-in and count at least **2 rounds** on Part A (e.g., `2 + 0`), then swipe to Controls → **End class → Save offline**.
- [ ] While Watch is still disconnected: reboot the iPhone (if testing cold process), **unlock once without opening Håfa Workouts**, then **relock with passcode**. *(If you swipe force-quit Workouts instead of rebooting, note that separately since force-quit can suppress background WatchConnectivity delivery.)*
- [ ] Turn off Watch Airplane Mode / return to range with the iPhone still locked. Wait ~30 seconds and note any sync or outbox state the watch shows before touching the phone. Then unlock the iPhone, open Håfa Workouts, and relaunch once.
- **Expected:** Sign-in survives; the watch session appears **exactly once** in Håfa Workouts History with the recorded Part A score (`2 + 0`), no duplicate session, and watch outbox clears.
- **Limit:** this baseline confirms delivery only after unlock. Unless the watch shows its outbox cleared while the phone is still locked, record delivery during the locked period as **unverified**; the candidate run (J2a.1) checks it directly.

### Step 3 — Fitness & Health sample verification + single-sample deletion (~3–4 min)
- [ ] Open Apple **Fitness** on iPhone → verify **exactly one** **Cross Training** workout for this class with heart rate and active calories, and note whether part events are visible.
- [ ] Open the saved watch session in Håfa Workouts and read its Health notice identifying the sample.
- [ ] Open Apple **Health → Activity → Workouts → Show All Data** and delete **only** that identified Cross Training sample.
- [ ] Return to Håfa Workouts and refresh/reopen the session.
- **Expected:** The Health observation is removed from the session, the Håfa score (`2 + 0`) and all unrelated Health samples remain intact, and Håfa Workouts never re-exports the deleted workout.

### Step 4 — One real WodUp share + next-class screen photos (~5–7 min)
- [ ] Open the native **WodUp** app on iPhone, open today's class, and tap **Share** once into Håfa Workouts `1.1.0 (51)`.
- [ ] Record: (a) whether Håfa Workouts appears in WodUp's Share Sheet, and (b) whether the recovered draft in Håfa Workouts contains the workout instructions or only a URL/blank draft.
- [ ] At your next real Unified class, take **3–5 photos of the gym screen** in one batch and save them for QA to transcribe and score with the local screenshot eval.

---

## 6. Environment Isolation & Cleanup Record

- **Claimed & cleaned via `dev-lifecycle` (`a5ceedb1-7ac3-4ad5-adc1-bbfd327d998d`):**
  - Local API (`127.0.0.1:8833`, `PID 50456`): terminated
  - Metro bundler (`127.0.0.1:8233`, `PID 51297`): terminated
  - Simulators `30780651-0D32-409D-B483-69850C0583B2` (iOS 18.5), `10843A3D-08E4-41B5-B92C-55DB8FD3EDDE` (iOS 26.5), `F20FAF84-EF6B-4C7E-ACBF-ADB976C423C4` (watchOS 26.5): app uninstalled, shut down, released
  - Final `dev-lifecycle status`: `Active owned resources: none`
- **Database:** Throwaway loopback DB `hafa_recipes_verify_fxcvre5u` on `127.0.0.1:5432` dropped; production/shared DBs untouched.
- **Repo hygiene:** Temporary local sign-in helper in `workouts-mobile/app/sign-in.tsx`, `workouts-mobile/expo-env.d.ts`, and untracked `workouts-mobile/ios/` reverted/removed; private test fixture files scrubbed. No fixture addresses, verification codes, or tokens appear in this report or evidence.

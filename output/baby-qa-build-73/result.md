# Håfa Baby pre-release QA for TestFlight build 73

- **Checkout:** `a7c2ec28a` (origin/main after #1057). Native Debug simulator build from that checkout.
- **Run:** `run.aDXJS1uE`. Evidence is outside git under `~/.local/state/verify/baby/run.aDXJS1uE/` (`ios-26.5/`, `ios-18.5/`, logs, `ledger-26.5.md`, `cred-audit.txt`).
- **Setup:** `verify-baby` harness. Local API on :8821, Metro on :8221, throwaway DB `hafa_baby_verify_adxjs1ue` (dropped at the end), development Clerk, fixture accounts only. The sign-in email-code branch was a temporary uncommitted edit and was reverted.
- **Date:** 2026-12-10, 16:54–19:40 Guam time.

## Verdict

**No blocker for build 73 found.** Every must-check item ran on both iOS 26.5 and iOS 18.5. Two items have a failure on one leg (should-fix), and a few behaviours that predate this release need a decision.

| # | Finding | Severity |
|---|---|---|
| F1 | Re-picking a photo this phone already uploaded to an entry was **not** caught on iOS 18.5 (it was caught on 26.5) | should-fix |
| F2 | Search at the largest text size: the search field shrinks to about 50 pt beside a huge "Cancel", so the typed words can't be seen | should-fix |
| F3 | A caregiver can edit and delete a parent's own doctor visit ("For Kami"), and the API accepts the change | should-fix (existing behaviour, not a 73 regression) |
| F4 | Reinstalling over an old session shows a raw `FileNotExistsException` on "Opening your private space"; Try again loops and only Sign out recovers | should-fix (existing behaviour) |
| F5 | A caregiver sees "My weight", "Blood pressure" and "My vitamins & medicine" buttons on the pregnancy's Today | should-fix, to confirm intent |
| F6 | iPhone SE at the largest text: the quick-log dock covers about 45% of the screen, and the Today profile switcher sits under it where I couldn't reach it | should-fix, to confirm on a real SE |
| P1–P7 | Polish items, listed below | polish |

## Machine and coverage notes

- Load was 139–210 when the run started. I waited until it was under 30 before the native build and before booting each simulator, and ran one simulator at a time. Load spiked to about 210 again while driving the 26.5 run, and by the end it was down to 6.
- The T3 device driver drops some taps under load, and it can't see the out-of-process photo picker on 18.5. Where a tap missed I retried and say so. Two diapers and a stray sleep on 18.5 were changed by my own missed taps, not by the app; the DB rows are explained in the ledger.
- **Matrix used:**
  - **Run A:** iPhone 17 Pro Max (large phone), iOS 26.5, dark, normal text. Roles: parent Kami QA (fixture A), other parent Leon QA (fixture B), caregiver Auntie QA (spare 1).
  - **Run B:** iPhone SE 3rd gen, iOS 18.5. Light at normal text for the functional pass. Then the largest accessibility size (AX5) for contractions, When to go, Tell, Hospital bag, Search, birth record, Today and Add. Then dark plus AX5 for Today, Saved, Settings, album and viewer. Roles: Kami, then Leon (account switch), then Kami again.
  - The caregiver view was checked on 26.5 on every changed screen a caregiver can reach: Today, album/Moment, records, events, Kami's visit, contractions entry.
- **Not seen at AX5:** People to call, the Buttons & cards screen, the record and event editors, the visit page, and Photos for Today. They were seen at normal text on 18.5 and in dark on 26.5.

## Results by item

Evidence paths are relative to `~/.local/state/verify/baby/run.aDXJS1uE/`.

### 1. Album: PASS (26.5 and 18.5)

| Check | 26.5 (Pro Max, dark, Kami) | 18.5 (SE, light, Kami) |
|---|---|---|
| Close and reopen: thumbnails instant | Pass, all tiles drawn in the first frame after reopen. `ios-26.5/01-album-reopen-immediate.png` | Pass. `ios-18.5/01-album-reopen-immediate.png` |
| Tap a photo: viewer fast | Pass. `ios-26.5/01-viewer-open-immediate.png` | Pass. `ios-18.5/01-viewer-open.png` |
| Swipe between photos | Pass (1→2→3 of 5). `ios-26.5/01-viewer-swipe-2.png` | Pass. `ios-18.5/01-viewer-swipe.png` |
| Long-press preview and menu | Pass. `ios-26.5/01-longpress-preview-menu.png` | Pass. `ios-18.5/01-longpress.png` |
| Show on / Remove from Today | Pass from the viewer and the long-press menu; DB Today list went 5→4→5 and 5→4 | Pass, toggles both ways; DB 7 |
| Remove photo, then Undo | Pass; DB kept 5 attachments, revision unchanged. `ios-26.5/01-remove-photo-undo-toast.png` | Pass ("Undone.", attachments unchanged). Two earlier attempts lost to driver timing. `ios-18.5/01-remove-photo-after-undo.png` |
| Choose for Today | Pass | Pass |
| "See all photos" from Add | Pass. `ios-26.5/01-see-all-photos-from-add.png` | Pass. `ios-18.5/01-see-all-photos.png` |
| Today card: no photos | Pass. `ios-26.5/01-today-card-no-photos-dark.png` | Pass (Bump: "Add bump photos"). `ios-18.5/00-se-today-light.png` |
| Today card: photos, none on Today | Pass, "5 photos · Choose some for Today". `ios-26.5/01-today-card-photos-none-on-today.png` | Pass, "6 photos · Choose some for Today". `ios-18.5/01-today-state2.png` |
| Today card: on Today | Pass, polaroid stack | Pass |
| Tapping the card opens the album | Pass from both states | Pass |
| Save toast offers Undo and Open album | Pass. `ios-26.5/01-save-toast-undo-open-album.png` | Pass, and Open album opened the album. `ios-18.5/01-save-toast.png`, `ios-18.5/01-open-album-from-toast.png` |

Note: the toast with actions lasts 8 s, which was enough by hand. The driver missed it once on each phone.

### 2. Today strip recovers after a failed load: PASS (proxy)

- **Both runs:** I stopped my local API, relaunched Baby (empty memory cache) and opened Mia's Today. It showed "Your photos need a connection." in the same-size space. I restarted the API, went to Tracker and back to Today, and the stack came back. Nothing under the stack moved.
  - 26.5: `ios-26.5/02-today-strip-api-down.png`, `ios-26.5/02-today-strip-recovered.png`
  - 18.5: `ios-18.5/02-strip-api-down.png`, `ios-18.5/02-strip-recovered.png`
- **Limit:** the simulator can't toggle NetInfo offline without taking the Mac offline, so the "back online" trigger itself was not exercised. The focus trigger was. Real airplane mode is on the real-device list.

### 3. Photos for Today: rapid Save keeps exactly what's ticked: PASS

- **26.5:** I ticked one, unticked another and double-tapped Save. The API list was exactly the 4 ticked ids, saved once. `ios-26.5/03-photos-for-today-after-double-save.png`
- **18.5:** I unticked all and double-tapped Save. The API list was exactly empty and the screen left once. `ios-18.5/03-after-double-save.png`

### 4. Duplicate photos: FAIL on 18.5 (F1), PASS on 26.5

- **26.5:** Edit the Moment, Add a photo → Photo library, pick qa-8 (already on the entry, uploaded by this phone). It showed "That photo is already here, so it wasn't added again." `ios-26.5/04-duplicate-photo-caught.png`
- **18.5:** see F1.

### 5. Edit and Delete: PASS (one design question, F3)

- **26.5, Kami:**
  - On a diaper, Edit opened the editor directly. Delete entry at the bottom asked first, then left both screens and showed "Diaper deleted. Undo". Undo gave "Undone." and the DB row was not deleted. `ios-26.5/05-record-*`
  - Repeating event: Edit asked "Just this one / All future" first, and the editor has Delete event at the bottom. Delete asked the scope again, and "Just this one" removed only Dec 17 (an exception row in the DB). Events get no Undo, by #1056's design. `ios-26.5/05-repeating-edit-scope.png`, `ios-26.5/05-event-*`
  - Journal note: Details → Delete entry asked first; the entry was deleted in the DB and the app went back to Journal. `ios-26.5/05-journal-*`
- **18.5, Kami:**
  - Diaper: Edit → Delete → Undo gave "Undone." and the 18:16 row was intact.
  - Repeating event: the scope prompt, then Delete event at the bottom of the editor. `ios-18.5/05-event-*`
  - Journal Details shows Delete entry under Discard changes (presence only on 18.5).
- **Caregiver (26.5):**
  - Moment: no Edit and no More. `ios-26.5/05-caregiver-moment-no-edit.png`
  - Diaper: Edit is shown. That is by design, because caregivers can write care logs (`caregiverCanWrite`).
  - Kami's own doctor visit: More actions plus Edit, and the editor has Delete event. See F3. `ios-26.5/05-caregiver-kami-visit-edit-shown.png`

### 6. Sheets: PASS (VoiceOver not observable)

| Sheet | Double-tap Save saves once | Error under Save | Run |
|---|---|---|---|
| When to go | Pass (labor_rule saved once, sheet closed) | Pass: with the API paused, "Couldn't confirm the save. Check the rule shown before changing it again." sat directly under Save and the controls were disabled while saving. `ios-26.5/06-when-to-go-error-under-save.png` | 26.5; 18.5 at AX5 (`ios-18.5/06-ax5-when-to-go-*`) |
| Record a shot | Pass ("Shot saved.", one row) | Pass: an empty name gives "Add the shot's name." under Save. `ios-26.5/06-record-shot-error-under-save.png` | 26.5 |
| Hospital bag → Add something | Pass (one item in the DB) | Not forced | 26.5 double-tap; 18.5 at AX5 added once via the keyboard's done key |
| Tell someone else | Pass (exactly one family_news notification, to Auntie only, with Undo) | Not forced | 26.5; 18.5 at AX5 (`ios-18.5/06-ax5-tell-sheet.png`) |

- **VoiceOver:** the error text is in the accessibility tree between Save and Cancel. `SheetProblem` calls `AccessibilityInfo.announceForAccessibility` (code-checked). The simulator driver can't hear announcements, so that part is code-checked only.
- **Tell setup:** I restarted the local API with `BABY_PUSH_ENABLED=true` (worker still off, nothing delivered) and refreshed Today. The app then asked "Who's expecting?" and showed "Tell Leon QA" and "Tell someone else too".

### 7. Renames: PASS

- **"Buttons & cards"** shows on:
  - the baby profile's Edit details: `ios-26.5/07-rename-child-profile-buttons-cards.png`
  - its own screen: `ios-26.5/07-buttons-and-cards-screen.png`
  - Add: `ios-26.5/07-add-bottom.png`
  - the bottom of Tracker: `ios-26.5/07-tracker-bottom.png`
  - the hide toast ("Hidden. Photos & papers can still add them, and Buttons & cards brings this back."): `ios-26.5/07-hide-toast-buttons-cards.png`
- **"Needs a category"** shows in Saved: `ios-26.5/07-saved-tab.png`
- A repo search finds no "What shows" or "Uncategorized" left in the app's visible strings. Two API 422 messages still say "Uncategorized" (`api/app/domains/baby/router.py:977,981`), but they only fire on an invalid filter combination the app doesn't send.

### 8. Kami's own visit: PASS

- **Numbers is private.** On her own visit ("For you"), Numbers says "Only you can see this", and the weight is saved in her personal space. 26.5 `ios-26.5/08-numbers-only-you.png`; 18.5 `ios-18.5/08-own-visit-numbers.png`.
- **Leon sees no Numbers.** On Kami's visit he gets only What they said and Photo of a paper. 26.5 `ios-26.5/08-B-kami-own-visit-no-numbers.png`; 18.5 `ios-18.5/08-B-no-numbers.png`.
- **Visit chips on first draw.** Add → Visit shows the other parent's chip in the first frame: "Kami QA" on Leon's phone (26.5) and "Leon QA" on Kami's (18.5). `ios-26.5/08-B-visit-chips-first-draw.png`, `ios-18.5/08-visit-chips-first-draw.png`
- **Questions tied to a person.** Questions carry the visit's `event_id`, and Leon's Tracker shows "Doctor question. Kami QA · …". `ios-26.5/08-B-tracker-questions-tied-to-kami.png`

### 9. Fever call: PASS (dialing itself is real-device)

- **Save:** I saved Mia's doctor with an office number and an after-hours number through People to call; both were stored on the child.
- **Card order:** a 101.2 °F reading (26.5) or 100.8 °F (18.5) for a 5-day-old shows "Call after hours or emergency" first, then "Call Dr. QA Peds, office". `ios-26.5/09-fever-call-card.png`, `ios-18.5/09-fever-card.png`
- **Clearing:** emptying the after-hours box and saving removes `after_hours_phone` from the stored doctor. Checked on both runs. `ios-26.5/09-after-hours-cleared-saved.png`
- **Limit:** the simulator has no phone app, so the tap does nothing visible.

### 10. Contractions: PASS

- **Fixed positions:** Start and Stop use the same box, and the Call button stays put in both states.
  - 26.5, normal text: box y 184–356; Call at y 368.
  - 18.5, AX5: box y 80–295; Call at y 303.
  - Screenshots: `ios-26.5/10-contractions-running.png`, `ios-18.5/10-ax5-contractions-stop.png`
- **Alert:** I seeded 13 backdated contractions (5 min apart, 65 s long) into the run DB so the 5-1-1 rule matched. The alert "The contractions match the 5-1-1 plan for the last hour" showed under Call, and Dismiss left "Rule matched. Show." with Call unmoved. `ios-26.5/10-contractions-after-seed.png`, `ios-26.5/10-alert-dismissed.png`, `ios-18.5/10-ax5-alert-dismissed.png`
- **Dismiss is per phone:** the alert showed again on the second phone until dismissed there.

### 11. Widgets and Live Activity: PASS on the simulator parts

- **Feed starts the Live Activity:** the compact Dynamic Island shows "L 0:20". `ios-26.5/11-live-activity-home.png`
- **Switch, then Undo, in the app:**
  - 26.5: the island showed "R" after the switch and "L" after the Undo. `ios-26.5/11-la-after-switch*.png`
  - 18.5: the side went back to Left. `ios-18.5/11-switch-undo.png`
- **Stop, then Undo, in the app:** the feed resumed on both runs (state `running`), and the island kept counting on 26.5. `ios-26.5/11-la-after-stop-undo.png`, `ios-18.5/11-stop-undo.png`
- **Sign-out revokes the token.** Leon's and the caregiver's tokens on 26.5, and Leon's on 18.5, were each revoked at sign-out. `revoked_at` is set in the run DB.
- **Account switch A → B revokes A's token through `/care/credentials/self`.** Steps: forced 401 → Settings → Sign in again → sign in as B.
  - **How the route was shown:** baby routes are filtered out of the API access log, so I added a temporary audit trigger on `baby_care_credentials` in the throwaway DB. It recorded the SQL of every update.
  - **What it showed:** A's token (26.5 `3879cdf2…`, 18.5 `9c2038d9…`) was revoked by `UPDATE … WHERE revoked_at IS NULL AND id = $2 AND token_hash = $3`. That is `revoke_self`. The installation route filters on `app_user_id` and `installation_hash` instead, and B's account couldn't revoke A's row that way.
  - **Scope:** on 18.5, A's token on the other phone stayed live, as it should. `cred-audit.txt`, `ios-26.5/11-settings-sign-in-again.png`, `ios-18.5/11-sign-in-again.png`
- **Unsent changes survive the switch.** A diaper A logged during the forced 401 stayed on the phone and uploaded once when A signed back in, on both runs.
- **Limits:**
  - The SE has no Dynamic Island, so on 18.5 the Live Activity is Lock Screen only, which the simulator can't show.
  - Widget-tap Undo (the per-tap side from #1057) can only be tapped on a real device.

### 12. Search and birth record: Search FAIL at large text (F2), otherwise PASS

- **"120/80"** finds "Blood pressure. 120/80 · For you" on both runs. `ios-26.5/12-search-120-80.png`, `ios-18.5/12-ax5-search-results.png`
- **Offline:** with the API stopped, it says "Offline. Searching what's on this phone." and lists local matches. `ios-26.5/12-search-offline.png`
- **Large text:** see F2.
- **Birth record:** after moving the photo Moment to the birth day (Dec 5), the birth record lists it under "From the birth day" at the bottom on both runs, including at AX5. `ios-26.5/12-birth-record-photos-bottom.png`, `ios-18.5/12-ax5-birth-record-photos.png`

## Failure details

### F1. Duplicate photo not caught on iOS 18.5 (should-fix)

**Repro (iPhone SE, iOS 18.5, signed in as Kami):**

1. Add → Photo, pick two library photos (qa-1, qa-2), Save. They upload from this phone.
2. Without relaunching, open that Moment → Edit → Add a photo or file → Photo library, and pick qa-1 again → Add.

**Expected:** "That photo is already here, so it wasn't added again", and still 1 photo. On 26.5 the same steps gave exactly that.

**Actual:** no message, and the editor shows "2 added" with the same picture twice (`ios-18.5/04-duplicate-NOT-caught-2-added.png`). Picking it a third time didn't add another, but no message showed either (`ios-18.5/04-third-pick.png`). I discarded the draft.

**Possible cause, not verified:** the iOS 18 picker returns re-encoded bytes, so the SHA-256 differs from the stored one. A real-device check on iOS 18 would tell.

### F2. Search field hidden at the largest text (should-fix)

**Repro:** iPhone SE, iOS 18.5, Settings text size AX5 (largest). Tracker → Search, type "120/80".

**Expected:** the typed words stay readable.

**Actual:** the field shrinks to about 50 pt next to a very large "Cancel", and only ")" is visible (`ios-18.5/12-ax5-search-120-80.png`). Results still show below (`ios-18.5/12-ax5-search-results.png`).

### F3. Caregiver can edit or delete a parent's own visit (should-fix, existing behaviour)

**Repro:** 26.5, as caregiver Auntie QA. Tracker → Kami's "Doctor's appointment" (For Kami QA) shows More actions and Edit. The editor has Delete event. Changing Location to "QA clinic" and saving worked: the API stored revision 2 (`ios-26.5/05-caregiver-kami-visit-edit-shown.png`).

**Expected:** the invite says "Caregiver. Logs care only, and sees the calendar." #1056 says "a caregiver who can't change the entry sees no Edit".

**Actual:** events are in `caregiverKinds` (`baby-mobile/lib/spaces.ts:46`), so caregivers can change any calendar event, including Kami's medical visit. Only the birth record is parents-only. This predates build 73, but a decision is needed: should a parent's own visit be parents-only?

### F4. Raw exception after reinstall over an old session (should-fix, existing behaviour)

**Repro:** a simulator that once had a signed-in Baby session (Keychain kept), with the app reinstalled so `Documents` is empty. Launch.

**Expected:** a plain message, or a quiet fresh start.

**Actual:** "Opening your private space…" sits over a red box with `FunctionCallException … FileNotExistsException: File '…/Documents/baby-vault/hb.…' does not exist`, which includes the full container path (`ios-26.5/00-open-stale-vault-raw-error.png`). Try again shows the same error. Sign out → "Sign out and clear" recovers.

**Real-phone path:** delete the app and reinstall from TestFlight; iOS keeps Keychain items across a reinstall. `lib/device-vault.ts` was not changed in this release.

### F5. Caregiver sees the pregnant parent's own trackers (should-fix, to confirm)

**Repro:** 26.5, as caregiver, Today → Bump QA. It shows My weight, Blood pressure and My vitamins & medicine next to Kick counter and How I'm feeling (`ios-26.5/caregiver-bump-today-my-weight.png`).

**Open question:** I didn't tap them. If a caregiver's "My weight" saves into Kami's pregnancy, or into the caregiver's own space, both are odd. Kami's own weight went to her personal space.

### F6. iPhone SE at AX5: dock height and switcher (should-fix, to confirm)

**Repro:** iPhone SE, iOS 18.5, AX5, Today.

**What I saw:** the four dock tiles take about 280 of 667 pt, leaving a short strip for the page (`ios-18.5/ax5-today-mia.png`, `ios-18.5/ax5-today-scrolled.png`). The Everything / Bump / Mia switcher sat at y≈391, under the dock and partly off the right edge. Scrolling with the driver didn't bring it into the clear, so I switched babies from Add instead.

**Normal text:** the switcher fits on one row (`ios-18.5/00-se-today-light.png`).

**Next step:** confirm on a real SE before deciding.

### Polish

| # | What | Evidence |
|---|---|---|
| P1 | The same Moment reads "1 photo · 4 attachments" in Journal and on the 18.5 birth record, but "5 photos" in Tracker and the 26.5 birth record | `ios-26.5/polish-journal-1photo-4attachments.png` |
| P2 | A visit page's large title scrolls under the Back, ⋯ and Edit buttons with no header background (26.5) | `ios-26.5/polish-visit-title-under-header-buttons.png` |
| P3 | Leon's "Me" visit shows "Estimated from due date: 37 weeks" and "Clinic's stated week", which only fit the pregnant parent | `ios-26.5/08-B-visit-chips-first-draw.png` |
| P4 | Search with a hung (not refused) server shows "Searching…" for up to 45 s before falling back to the phone, which a slow LTE link would hit | 26.5, API paused |
| P5 | AX5: "MedlinePlus" on Contractions breaks mid-word ("MedlinePlu / s") | `ios-18.5/polish-ax5-medlineplus-midword.png` |
| P6 | AX5: in the Tell sheet the checkbox is top-aligned beside the large name | `ios-18.5/06-ax5-tell-sheet.png` |
| P7 | The contraction alert still reads "match … for the last hour" 34 minutes after the last contraction. It's labelled "Matched 6:30 PM", so possibly intended | `ios-18.5/10-ax5-contractions-start.png` |

## Not run or limited

- **VoiceOver announcements:** code-checked only; the driver can't hear them.
- **Error under Save for Hospital bag and Tell:** not forced. When to go and Record a shot were, and all four use the same `SheetProblem`.
- **True offline:** NetInfo airplane mode isn't available on the simulator; an API outage was used instead.
- **Widgets, Lock Screen, expanded Island, clock jump, widget-tap Undo:** real device only (list below).
- **Help how-to (#1051):** not checked.
- **AX5 gaps:** People to call, the Buttons & cards screen, editors, the visit page and Photos for Today were not seen at AX5.

## Real-device checks for Leon's and Kami's phones (copied from #1057)

#877 item 4 (widgets), #876 item 4 (feed Live Activity), plus #1057:

1. Home Screen small and medium widgets and the three Lock Screen sizes show the last feed, next side and today's diapers. Signed out, they show only "Open Håfa Baby".
2. Start a feed from the medium widget with the app closed: the Live Activity appears. After about 11 seconds, open the app on the other phone: the feed is there without opening the first phone's app (item 7).
3. On the Live Activity: Switch, then Stop, then Undo the Switch from the medium widget, then Undo the Stop. The card should run on the side from before the Switch, with the total time right (item 4).
4. Long-press the Dynamic Island while a feed runs: "Left side" (or "Right side") and the timer sit clear of the rounded corners on both phones (item 13).
5. Tap Stop, then within 10 seconds change Settings > General > Date & Time an hour forward: Undo still works until its 10 seconds are up (item 3).
   - The Stop should go about 10 seconds after the tap, and the card should then end.
   - Two pieces still run on the wall clock, so a jump forward can make them look over early, which is cosmetic: ActivityKit's own stale date (the card's "Still feeding?" and its Undo fading) and the medium widget's "Feed stopped · Undo" (`feedUndo(at: Date)`).
   - Setting the clock *back* must not leave the card stuck on "Feed stopped · Undo".
6. Sign out and straight back in as the same person: the widget comes back without "Open Håfa Baby to reconnect" after the next sync (#936 item 1).
7. On one phone sign in as Kami over Leon's session (Settings > Sign in again): Leon's widget data and card go at once. Leon's token is revoked on the server; Render logs show a `DELETE /api/v1/baby/care/credentials/self` 204 (#936 item 3).
8. Airplane mode, tap Stop on the Lock Screen, wait 15 seconds, then back online and open the app: the card ends and the feed is finished once.

Add from this run:

- Fever call: tapping "Call after hours or emergency" opens the dialer with the after-hours number.
- F1 on an iOS 18 phone: re-pick a photo you just saved on an entry.
- F6 on a real iPhone SE at the largest text.

## Cleanup

- Both simulators this run booted (iPhone 17 Pro Max 26.5, Hafa Baby QA SE3 18.5) were shut down and released. The SE was set back to normal text and light first; the Pro Max was already in dark mode and I left that setting as I found it.
- The API and Metro processes were stopped through `dev-lifecycle cleanup`. No listeners remain on :8821 or :8221, and `dev-lifecycle status` shows no owned resources.
- The run DB `hafa_baby_verify_adxjs1ue` was dropped.
- Removed: `baby-mobile/.env.local`, `api.env`, the password file, invite codes, storage, native build output, the prebuild `ios/` folder and the Metro scratch.
- The temporary `sign-in.tsx` change was reverted.
- Evidence and sanitized logs are kept under the run folder. The other simulators, including the booted "Hafa Baby QA26" held by an older session, were not touched.

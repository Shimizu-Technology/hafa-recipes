# Håfa Workouts roadmap

**Owner:** Leon · **Written:** 2026-10-13 · **Updated:** 2026-10-15 · **Merged source reviewed:** `origin/main` at `ab64c06`

This is the working plan for finishing Håfa Workouts and the shared Håfa API.
It replaces the earlier milestone documents as the place to look for "what's
next". Older planning documents in this folder are background only.

The visual and brand work has its own plan: [DESIGN_PLAN.md](DESIGN_PLAN.md).

## Capture-parity status (2026-10-14)

Merged changes:

- [#183](https://github.com/Shimizu-Technology/hafa-recipes/pull/183), [#184](https://github.com/Shimizu-Technology/hafa-recipes/pull/184) and [#186](https://github.com/Shimizu-Technology/hafa-recipes/pull/186): extraction preserves source details, server imports save without keeping the app open, and restricted native credentials can submit shares. Missing-detail results stay private.
- [#187](https://github.com/Shimizu-Technology/hafa-recipes/pull/187), [#189](https://github.com/Shimizu-Technology/hafa-recipes/pull/189) and [#191](https://github.com/Shimizu-Technology/hafa-recipes/pull/191): scoped native source storage, durable source covers and original source context/visibility.
- [#188](https://github.com/Shimizu-Technology/hafa-recipes/pull/188) and [#193](https://github.com/Shimizu-Technology/hafa-recipes/pull/193): foreground inbox/library recovery, source credit and prescriptions, source-only training guards, and Capture privacy/disclosure choices that survive retries and completed-source retirement.
- [#185](https://github.com/Shimizu-Technology/hafa-recipes/pull/185): partial/skipped corrections and synced history stay consistent; saved workouts can enter planning directly, with inspection and missed-date recovery.

- [#192](https://github.com/Shimizu-Technology/hafa-recipes/pull/192) and [#194](https://github.com/Shimizu-Technology/hafa-recipes/pull/194): image conversion records exact temporary paths before writing; native receipt recovery preserves the original account/privacy choice; discarded renders cannot retire committed sources; rejected shares can be discarded explicitly so the queue can continue.

Agent-executed checks on integrated `cee326e` used owned iOS 18/26 simulators with Safari and stock Photos. The supplied reel saved privately with its cover, creator, six exercises and timing; Done returned to the reel. Four-image intake, saved-source retirement, source-only guards, consent refresh and cold recovery from a seeded partial operation passed. A 37 KB PDF from Safari print preview copied into the app privately and retired its temporary files; PDF AI extraction hit the existing budget cap and saved a clearly labeled incomplete draft. An oversized PDF was rejected and explicitly discarded. These results do not establish the **25-import real-phone gate or 80% usability target**; that run has not happened.

[#190](https://github.com/Shimizu-Technology/hafa-recipes/pull/190) and [#195](https://github.com/Shimizu-Technology/hafa-recipes/pull/195) are merged. TestFlight **1.0.0 (11)** was built from `2439fdc`, processed successfully, and verified available to the existing internal group. The supplied spoken-instruction and description-instruction reels were checked against actual transcription and metadata. Missing sets, rounds and equipment evidence remain explicit; at that release, open-ended AMRAP workouts required a tracking prescription before training. The repair work below adds source-grounded timed circuits. Direct Safari PDF sharing offered a URL rather than document bytes; the verified document path used print preview.

Leon subsequently reported a native share-save error and an uneditable Add a Workout form on his iPhone. [#196](https://github.com/Shimizu-Technology/hafa-recipes/pull/196) addresses interrupted share receipts and submitted-source recovery. The native store publishes an atomic App Group journal, migrates existing receipts, and preserves unrelated interrupted stages. Submitted imports retain their original source, files and privacy choice while a separate editable composer opens. Incoming shares wait safely beside an unfinished draft.

Agent-executed acceptance on `a0fc6c0` used signed Release builds on an owned iOS 26.5 simulator. Recipes and Workouts both displayed Saved for Later and returned to the same Safari reel. Repeated Workouts shares survived a malformed legacy staging record. Full links and extra instructions accepted typing and persisted. Cold restoration of a seeded incomplete import retained its exact private source and owned file; Resume opened its result, and acceptance retired only that source while preserving the newer composer. A deferred native share resumed after the current draft was cleared, and only its own receipt was acknowledged. These recovery fixtures made no paid AI calls. Repository checks passed: API 2,035, Recipes 831, Workouts 690 and admin 14 tests; 25 optional API cases and one existing Workouts case were skipped. Both Expo Doctor runs passed 21 checks.

Apple inventory verified on 2026-10-15 showed **1.0.0 (12)** valid and available to the existing internal group; its exact source was not re-established during this repair. The repair release below supersedes that baseline. Actual Instagram/TikTok/YouTube app sharing on a physical phone remains unverified because no iPhone was reachable. The 25-import real-phone gate and 80% usability target remain open.

## Workout repair acceptance (2026-10-15)

Merged [#197](https://github.com/Shimizu-Technology/hafa-recipes/pull/197)–[#206](https://github.com/Shimizu-Technology/hafa-recipes/pull/206) address saved editing, import recovery and progress, caption-first extraction, current Expo patches, typed AMRAP time caps, repeated-round tracking, automatic offline sync, missed-date recovery and plan archive/restore. Caption and transcript evidence goes through the shared source acquisition and AI extraction flow; richer acquisition is used when that evidence is insufficient. Failed extraction does not silently become a ready workout with zero exercises.

Agent-executed acceptance used a local API/database, the configured development AI provider, a mobile browser and an owned iOS 18.5 simulator. A normal **URL-only import of Leon's supplied reel** produced a private workout with all **nine exercises**, a **20-minute AMRAP**, one kettlebell, source credit/instructions, and **five reps each side** for Rows and Press. Its saved native detail, training start and synced partial result passed. This was an actual provider call, not a seeded extraction result.

A separate manually authored nine-exercise fixture verified one full round and advancement to a second round, background pause, paused recovery after termination, and a real foreground countdown to **0:00**. Finish saved exactly **1,200 active seconds** and all 11 bilateral/per-side entries. Changing the source cap to 75 seconds and back preserved the exercises and previous session snapshots. Offline partial-save, automatic foreground sync and immutable corrections passed. Plan recovery, valid-date guidance, archive/restore and the final editor/presentation integration also passed browser/native acceptance. The plan retained its three dated 20-minute prescriptions, while the recorded partial session stayed fixed. A later additional native cold-start recheck was blocked by CoreSimulator service timeouts, including Safari launch and installation calls; the previously tested mobile implementation is byte-identical. The subsequent API export-cache invalidation fix passed real PostgreSQL regression checks.

The complete repository gate passed on `4ef1c84`: API 2,248 passed/41 existing skips, Recipes 831, Workouts 811 passed/one existing skip, and Admin 14. Both Expo Doctors passed 21/21; types, audits, builds, all-platform exports and native bundle checks passed. Its entire committed Git tree matches merged `ab64c06`.

**TestFlight 1.0.0 (13) is verified available** in the existing **Leon** internal group with its same one tester. It was built from clean merged `ab64c06`, submitted through EAS submission `89b41bee-adbf-44a7-9102-b694d29d2428`, and independently verified in Apple inventory on 2026-10-15 as valid, unexpired and `IN_BETA_TESTING`. The app and share extension both identify as build 13, have valid store signatures and retain the expected Workouts identities/groups. The packaged production API and live sign-in configuration passed independent verification; development keys and QA API addresses are absent. The IPA, source archive and crash symbols are retained privately. At release verification, the deployed API reported `ab64c066a4df`; API liveness, public Recipes health and all five main CI jobs passed.

These checks do not establish the **25-import physical-phone gate, 80% usability target, Android acceptance, or two weeks of tester use**. Build 13 has not been installed on Leon's physical phone by the agent.

## Workout formats (2026-11-01)

The API reads EMOM/OTM/E2MOM, alternating minutes, AMRAP N, for time/RFT with caps, Tabata and on/off intervals, 21-15-9 rep schemes, ladders and Death by from quoted source wording. An EMOM or Tabata clock is the workout total, never an exercise duration (`Rest 90 seconds every round` stays rest). `Tabata 8x20/10` or `8x20s/10s` is never sets × reps, while `4x8/8` and `3 x 12/10/8` still are. Typed `emom`, `for_time` and `work_rest` executions plus exercise `rep_scheme`/`ladder` are returned only to imports that send `typed_formats: true`; Workouts 1.1.0 and earlier keep the AMRAP-only shape, with the creator's format wording retained as instructions; work/rest intervals reach them as circuit rounds with each movement's work and rest. Real pages also read: `Minute 1:` header lines and "start the next exercise each minute" wording rotate an EMOM, `21-15-9 reps for time of:` is for time, Rx'd plus Intermediate/Beginner versions import as one workout with the versions as instruction lines, and timer pages that quote `0:20 WORK` / `0:10 REST` / `8 ROUNDS` apart keep a work/rest clock. Planning still schedules one timed block per workout. **Next:** the mobile player for these formats sends `typed_formats` and then lifts the one-timed-block limit.

## Apple Watch app (2026-11-17)

Leon approved a watch app on 2026-11-15, replacing the "no watch companion" line in `EXECUTION_PLAN.md`. He records Unified classes (CrossFit, HYROX, functional) and runs on an Apple Watch Ultra 1 with watchOS 11 and an iPhone on iOS 18. The watch should record one class as one Health workout with a part per block, count AMRAP rounds from the screen or the Action button, and send the scored result to the phone. The full design is `output/hafa-review-2026-11-15/workouts-watch-design.md` (sections 5 to 8).

How it's built:

- `workouts-mobile/targets/watch/` is a single-target SwiftUI watchOS app added by `@bacons/apple-targets` (`type: "watch"`). Bundle `com.shimizutechnology.hafaworkouts.watchkitapp`, deployment target watchOS 11.0, HealthKit entitlement, `workout-processing` background mode. It is embedded under `Watch/` in the iOS app, so it ships with every Workouts build.
- Builds stay local with EAS (`eas build -p ios --profile production --local`). The Mac needs the watchOS platform in Xcode. EAS signs the watch app with its own App Store profile.
- Swift unit tests (XCTest) are approved for the watch code. Health, heart rate, the Action button and TestFlight installs can only be checked on Leon's watch.

| PR | Work | State |
|---|---|---|
| X1 | Watch target, hello-world app in the Athletic look, Health authorization, local EAS build with the watch app embedded and signed | Merged |
| X2 | `WorkoutEngine`, `PartRunner`, `Clock`, checkpoint and crash recovery, one Health workout per class with an activity per part, segment events, heart-rate summaries, XCTest | Merged |
| X3 | Watch screens: plan list, lead-in, buy-in, AMRAP, for time, intervals, sets, rest between parts, finish and score | Implemented; held for simulator QA and Leon’s screen approval |
| X4 | Action button: start today's class, one "advance" press, pause and resume, mis-press guard and undo | Implemented on X3; held for simulator/real-watch QA |
| X5 | Phone ↔ watch sync (`modules/hafa-watch`): plans to the watch, results back through a durable inbox, foreground-only Clerk and JS intake | Implemented; held for lead integration, paired-device QA and Leon’s UI approval |
| X6 | Health dedupe for watch-recorded classes, heart rate and splits on the phone's session card | Implemented on X5; held for lead integration and Leon’s UI approval |
| X7 | Optional: GPS for outdoor run legs, simple run mode | Later |

**X1 exit gate:** passed per Leon’s build 1.1.0 (47) test on his Ultra 1 (watchOS 11, iPhone iOS 18): install, launch and Health prompt work. X1 and X2 are merged.

**X3 local plans:** before X5, `Application Support/hafa-watch/plans.json` accepts an array of snake_case `WatchPlan` objects; an active checkpoint takes precedence. Open timer works without a plan. Debug builds also offer a synthetic Sample class covering every part kind; Release excludes it. Score corrections are checkpointed and saved alongside taps in `ClassOutbox`. Sync and Health dedupe remain X5/X6 work.

**X4 controls:** intents live in the watch target. Today's class selects a plan dated today (local watch date), falling back to Open timer; Run is omitted until X7. Health authorization precedes the setup-help screen. One advance intent is donated after collection begins, including touch-started classes. Every applied advance has a ten-second Undo target; part-boundary events are checkpointed and held during that window so Undo does not leave false Health activities. Pause/resume remain immediate. End/Skip/Save commit an outstanding advance.

## Over-the-air updates (2026-12-20)

Leon approved EAS Update for Workouts on 2026-12-20. Builds that include
`expo-updates` (the first TestFlight build after this change and later) check
for an update when the app opens and apply it on the next cold start. An update
never reloads the app while it is open, so a workout in progress is never
interrupted. Builds made before this change can't receive updates.

**What can go over the air:** JavaScript and assets, such as screens, copy,
styles, in-app images (not the app icon or splash, which need a build) and
bug fixes in `app/`, `components/` and `lib/`.

**What needs a new TestFlight build:** the watch app (`targets/watch/`), the
share extension, Health and other entitlements, native modules (`modules/`),
config plugins, new or upgraded native packages, `app.config.ts` changes and
Expo SDK upgrades. The runtime version uses the `fingerprint` policy, and
`fingerprint.config.js` adds `targets/` to it, so an update only reaches
builds whose native code matches. If a change touches native code, the
update goes to a runtime no installed build has, and nobody receives it.

**Process.** Publish once per reviewed change; never retry in a loop.

1. Merge the reviewed PR to `main` and finish its QA.
2. From a clean checkout of `origin/main` in `workouts-mobile/`, run
   `npm run publish:update -- --channel preview --message "<what changed>"`.
   The script refuses a dirty tree or a HEAD that isn't `origin/main`, prints
   the runtime fingerprint and asks you to type the channel name. It publishes
   once with `eas update --channel <c> --environment <c>`. Add `--dry-run` to
   see everything, including the env check, without publishing.

   **Environment.** `eas update` loads only the EAS server variables for
   `--environment <c>`; it never reads `build.<profile>.env` from `eas.json`.
   The script drops every `EXPO_PUBLIC_*` key from your shell, then adds the
   `env` of the one `eas.json` profile whose `channel` is `<c>` (so
   `EXPO_PUBLIC_APP_ENV` matches the build), and refuses if no profile or more
   than one uses that channel. Before publishing it reads the EAS environment
   with a read-only `eas env:list --format long`, in memory, and prints key
   names and pass/fail only, never values. It refuses unless:

   - `EXPO_PUBLIC_API_BASE_URL`, `EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY` and
     `EXPO_PUBLIC_CLERK_ENVIRONMENT` (the keys `lib/config.ts` reads) are
     string variables with Plain text (non-empty) or Sensitive visibility.
     Secret, file, empty and unknown ones count as missing, because
     `eas update` can't use them.
   - On `production`, each Plain text value passes: Clerk environment is
     `production`, the publishable key starts with `pk_live_`, and the API URL
     is `https:` on a non-local host. Sensitive values can't be read, so they
     aren't checked.
   - No key the `eas.json` profile sets (`EXPO_PUBLIC_APP_ENV`) is also on EAS,
     unless it's Plain text with the same value. An EAS variable would override
     `eas.json`, so a Sensitive, Secret or different one is refused.

   It also reports the optional `EXPO_PUBLIC_WORKOUTS_WEBSITE_URL` (without
   it, share links stay `hafaworkouts://` links) and
   `EXPO_PUBLIC_SOURCE_PLAYBACK_MODE`. If the check can't run (offline, not
   logged in, output it doesn't recognize), it refuses unless you pass
   `--skip-env-check` after confirming those keys another way. That flag
   can't be combined with `--yes`, so you always type the channel name, and it
   never overrides a check that ran and failed.
3. Verify on an internal `preview` profile build: open the app, close it
   fully, open it again and check the change.
4. Repeat with `--channel production`. TestFlight builds use the production channel.
5. To roll back, run `eas update:rollback` (or republish the previous update
   with `eas update:republish`). A phone needs two cold starts to pick it up:
   the first downloads the rollback, the next applies it. Close the app fully
   and reopen it twice.

## The goal

> I see a workout video, share it to the app like I do for Recipes, and it
> extracts everything and saves it to a Discover page where everyone can see
> it. Then I can build a plan from my workouts, track my workouts, and ask the
> AI about them.

Why it exists: the workout notes in `Brain-Dump/self/` (a workout dashboard
so Leon doesn't dig through Telegram, two-week training blocks, an athletic
profile, and a Strava history showing "rapid expansion followed by long gaps").
The app should make workouts easy to start and easy to keep doing around
basketball, volleyball, family and work. It should not become another system
to maintain.

## Decisions (2026-10-13)

| Topic | Decision |
|---|---|
| Who uses it now | Leon, his wife, and maybe one more person. Named testers only. |
| Discover | **Public Discover feed, like Recipes.** This replaces the earlier "private libraries only" decision. |
| Instagram | Use the **same Instagram setup as Recipes** (shared cookies/proxy). |
| Health sync | Later, after the small group is using the app. |
| Hosting | Stay on the shared Render Starter service. Upgrade only if memory alerts fire. |
| Old PRs | Close all 20 open PRs; archive the experiment branches under a tag. |
| Process | Small PRs off `main`, no stacked chains, no new test harnesses or process docs without asking Leon. |

## What already exists

Baseline checked on `d43ef6d`; the capture-parity summary above records subsequent changes:

- **Share into the app.** `workouts-mobile` uses `expo-share-intent`, the same as Recipes. It accepts links, text, up to 4 images and PDFs.
- **Extraction.** It reuses the Recipes video pipeline in `api/app/domains/workouts/extraction.py`: audio transcription, sampled frames, captions and TikTok photo posts. It extracts exercises, equipment, sets, reps and rest, and flags missing details.
- **Library, plans, guided training, progress and AI coach.** These are the tabs Today / Library / Plan / Progress, plus `coach.tsx`.
- **Shared Håfa account.** Recipes and Workouts data are kept separate, with opt-in connections.
- **Delivery.** TestFlight 1.0.0 (13), built from `ab64c06`, is verified available in Leon's existing internal group. The API is live on the shared Render service, limited to named testers (`WORKOUTS_TESTER_USER_IDS`).

## Next acceptance for capture parity

1. Verify build 13 on a physical iPhone, including sharing directly from the social apps. Repeat PDF extraction when a suitable QA budget is available.
2. Run the real-phone import gate in Phase 2 and assess usable workouts and lost-source/session recovery.
3. Continue the two-week use in Phase 4, using tester feedback to fix the remaining friction.

The phase checklists below retain the original plan; this summary tracks the current capture-parity work.

---

## Phase 0: Reset and clean up (~1 day)

- [ ] Close the 20 open PRs (#133–#156). File-by-file comparison:
  - The product PRs (#133, #134, #136, #138, #139, #142, #143, #144, #146, #154) are already in `main` through #155, usually in newer versions.
  - Two Recipes memory PRs are in `main` except for a doc: #137 and #152.
  - The capacity and stress experiments (#140, #141, #145, #147, #149, #150, #153, #156) are parked on purpose.
- [ ] Tag the experiment branches as `archive/capacity-experiments-2026-10`, then delete the remote branches.
- [ ] Turn on GitHub "Automatically delete head branches".
- [ ] Add `.codex/` to `.gitignore`.
- [ ] Prune the worktrees (75 at review time):
  - check the 25 with uncommitted changes before removing anything, especially `hafa-recipes-convenient-*` and `hafa-recipes-capture-idempotency`;
  - remove the merged ones;
  - run `git worktree prune`.
- [ ] Fix Leon's local `main` checkout:
  - move aside the untracked `docs/EXTRACTION-ACCURACY-PLAN.md`;
  - keep the one-line `IMPROVEMENT-ROADMAP.md` edit;
  - pull.
- [ ] Docs:
  - move the older planning docs in this folder into `archive/`;
  - delete `qa-ledger.json`, or replace it with a simple checklist (it shows 0/37 executed and is stale);
  - update the root `README.md`, `AGENTS.md` and `docs/README.md` to mention Workouts and admin.
- [ ] Add to `AGENTS.md`:
  - PRs under ~500 lines of real code;
  - base PRs on `main`;
  - each PR says what the user will notice;
  - ask before adding harnesses, experiments or process docs.

**Done when:** there are no stale PRs, fewer than 10 worktrees, and this file reflects reality.

## Phase 1: Protect the shared server (2–3 days)

Recipes is public on the App Store and shares this server, so this comes first.

- [ ] **Per-user limits on Recipes AI extraction.**
  - Endpoints: `/extract`, `/extract/async`, `/re-extract`, `/extract/text`, `/extract/ocr` and `/extract/ocr/multi` in `api/app/routers/extract.py`.
  - Set hourly and daily limits per user, with a friendly message when a limit is hit.
  - Reuse `ai_rate_limiter`, which chat already uses.
- [ ] **Login-token check that can't stall the server** (`api/app/auth.py`).
  - Run the JWKS lookup in `asyncio.to_thread`.
  - Throttle key refreshes for unknown `kid` values.
- [ ] **Chat images** (`api/app/services/storage.py`).
  - Check whether `chat-images/` in the bucket is publicly readable.
  - Switch to short-lived presigned URLs.
  - Rate-limit `/ai/upload-chat-image`.
- [ ] **Download size caps for Recipes imports** (`services/website.py`, `services/video.py`). Stream with per-file and total caps, the same way Workouts already does.
- [ ] **Admin rights from production only.** Accept the admin role only from the production Clerk issuer.
- [ ] **Install consistency in CI.** Check that `api/requirements.txt` matches `api/uv.lock`.
- [ ] Small items:
  - invalid collection UUIDs return 400, not 500;
  - block the CGNAT range `100.64.0.0/10` (or use `not ip.is_global`);
  - URL-encode the oEmbed `url=` parameter;
  - move the blocking S3 calls off the event loop.

**Done when:** each item is its own merged PR, it's deployed, and the Recipes production health check passes.

## Phase 2: Instagram parity and Workouts bug fixes (2–3 days)

- [ ] Remove the Workouts Instagram-cookie gate in `video.py` (keep log redaction).
- [ ] **Sync queue gets stuck** (`workouts-mobile/lib/training.ts:476-486`). A 404/410 or other permanent error should mark the item for attention and keep syncing the rest. It must not `break` the queue.
- [ ] **Local history grows forever.** Drop synced sessions from device storage after N days or once confirmed on the server. Stop rewriting the whole store on every set tap.
- [ ] **Tabs reload all session history.** Add a `staleTime` and fetch only recent pages for Today, Plan, Progress and Training (`lib/api.ts:227-236`).
- [ ] **Sign-out order** (`app/settings.tsx:19`). Clear the cache only after `signOut()` succeeds.
- [ ] **Corrupt cleanup marker** (`lib/private-device.ts`, `lib/logout-recovery.ts`). Add an in-app reset path instead of "contact support".
- [ ] Add Leon's wife and the third tester to `WORKOUTS_TESTER_USER_IDS`.
- [ ] **Real-phone import test.** Share 10 reels each from Instagram, TikTok and YouTube, plus 5 screenshots and 5 pasted texts. Record the results in `docs/hafa-workouts/import-results.md`: URL type, pass/fail and what was wrong. Fix the top failures.
- [ ] Confirm that AI spend is recorded and that the $5/day cap stops calls.

**Done when:** at least 25 real imports, at least 80% usable with light edits, and no lost sessions.

## Phase 3: Public Discover (4–6 days)

Follow the Recipes model: `is_public`, `moderation_status` and `review_state` on
`recipes`, `app/publishing.py` and `app/moderation.py`.

**Backend**

- [ ] Migration: add to `workouts_library`:
  - `is_public` (default false);
  - `moderation_status` (default `active`);
  - `published_at`;
  - a normalized `source_url` for deduplication.

  Make the migration additive only.
- [ ] Define the public projection: only the creator's prescription. That means title, exercises, sets, reps, rest, equipment, duration, source link and creator credit.
- [ ] Never expose any of these publicly:
  - the user's profile;
  - body measurements;
  - limitations;
  - notes;
  - adapted versions;
  - sessions;
  - health data.

  Add a test that fails if a private field leaks.
- [ ] Publishing rules, the same as Recipes:
  - link imports default to public, while photo, manual and text imports default to private;
  - incomplete extractions are never public;
  - show a one-time publishing notice before the first publish (reuse the disclosure pattern).
- [ ] Endpoints:
  - `GET /api/v1/workouts/discover` with search and filters for equipment, body area, duration and source, paginated;
  - `GET /api/v1/workouts/discover/{id}`;
  - `POST /api/v1/workouts/discover/{id}/save`, which copies the workout into the user's library;
  - publish and unpublish on the owner's workout.
- [ ] Deduplication: if a public workout already exists for the same source video, Discover shows one card. The new import still saves privately for the importer.
- [ ] Moderation: reuse report, hide and block, and the admin dashboard `require_admin` routes. A hidden user's workouts disappear from Discover.
- [ ] Discover reads must work when the Workouts membership is missing. Decide whether Discover is visible to signed-out users (the Recipes behaviour is the reference).

**App**

- [ ] Add a Discover tab: Today · Discover · Library · Plan · Progress. It should be built in the new design system (see DESIGN_PLAN.md).
- [ ] Discover cards: source thumbnail, title, duration, equipment chips and creator credit.
- [ ] Detail screen actions: "Save to my library", "Add to plan", "Ask the coach about this" and "Open original video".
- [ ] Add a public/private toggle on import review and workout detail, with the same wording as Recipes.

**Done when:**
- a reel shared by Leon shows up in Discover for his wife;
- she can save it, plan it and train it;
- nothing personal is visible.

## Phase 4: Use it for two weeks (parallel)

- [ ] Leon sets up his real profile: equipment, weight, knees, sport nights and the one-mile habit.
- [ ] Use Today every day. Log runs and basketball as activities, and log real sets.
- [ ] Build the adjustment flows his notes call for:
  - one-tap "Not feeling 100%", "Only 15 minutes" and "Played last night";
  - a missed day moves the plan forward and never stacks two sessions;
  - connect these to the existing readiness and shorter-workout backend.
- [ ] Keep a friction list and fix the top 5–10 items.

**Done when:** 14 days of real use, most planned sessions done, and Leon would recommend it.

## Phase 5: Recipes app fixes (parallel, 2–3 days)

- [ ] Cook mode resume race (`mobile/app/cook-mode/[id].tsx:329-361`).
- [ ] Cook mode alerts that fire inside state updaters (`:418-478`).
- [ ] Search: debounce and pass the abort `signal` (`mobile/hooks/useRecipes.ts:1302`).
- [ ] Connect React Query `focusManager`/`onlineManager` to AppState and NetInfo.
- [ ] Accessibility labels for cook mode, settings and filters.
- [ ] Confirm the admin app's Clerk token includes `public_metadata.role`.
- [ ] Ship in the next Recipes App Store update.

## Later (when Leon wants it)

- Android build on the Play internal testing track, tested on a real device.
- Apple Health, then Health Connect, tested on physical devices. Store health data encrypted on the phone and set Android `allowBackup: false`. Update the privacy policy.
- Publish the Workouts website.
- Open beyond named testers. Track import success rate, weekly sessions done versus planned, week-4 retention and AI cost per active user.
- Pricing.

## Order of work

```text
Phase 0 ─► Phase 1 ─► Phase 2 ─► Phase 3 (Discover, built in the new design)
                         │            ▲
                         └─ Design D0–D3 (brand, logo, tokens) ┘
Phase 4 (dogfood) runs from Phase 2 onward; Phase 5 slots in whenever.
```

**Open watch parts:** a for-time or sets part with no `rounds` is open. “Part done” completes the current effort successfully. Action completes an open for-time part; in open sets, Action advances each movement and completes the part after the last movement of one pass. Use Part done for a longer open effort. Only confirmed Skip marks a part skipped; skipped scored parts keep `skipped: true` and no generated zero score in the outbox. End class and Skip require confirmation. Health summaries and collection-ended progress are checkpointed for save retry.

**X5 local acceptance (2026-11-17, base `fe0b03ac`):** Phone plans include today through two days ahead and five recent starts, bounded below 16 KiB in UTF-8. Pinned snapshots precede transmission. Results carry the stable application account ID plus enrollment generation, so another account cannot import them. The native inbox atomically persists before ack; content-free imported receipts and training-store IDs survive replay. Watch files are removed only by ack. Source-less Open timer sessions queue offline and create a private workout before session sync. HR stays outside the upload request. The phone delays all Clerk mounting until its first active AppState, defensively, without claiming that background delivery was reproduced. The watch keeps Debug-only sample plans.

X5 verification uses synthetic fixtures: core tests, JS mapping/store replay, background/account refusal, collision preservation, plan selection/UTF-8 budget, durable inbox restart and outbox ack. Debug and Release watch targets compile with Swift 6 complete concurrency. Paired WCSession transport, lock/relaunch credentials and design §8 cases 7, 8 and 10 are **not run**; Leon runs them on Ultra 1/watchOS 11 plus iOS 18. Render approximations do not establish watch interaction acceptance. All PRs remain held; no TestFlight or production access.

**X6 local acceptance (2026-11-17, stacked on X5):** Apple Health reads, dedupe and owned deletion recognize both phone and `.watchkitapp` sources. The provider skips watch exports before requesting write permission; the API also refuses an export when the current or original corrected session was recorded on the watch, protecting older phone builds. Watch-owned deletion remains “manage in Health” in the UI until tested on Leon’s devices. Cross Training (11), HIIT (63) and Functional Strength (20) are available on the phone and in the native writer. The API literal and capability-gated mapping already existed at the verified base; the new phone advertises support. Android mappings and its paused-writer whitelist stay consistent with the shared activity union.

Watch HR and per-part/split summaries appear in queued/offline history and saved session detail. HR remains in private local metadata, survives ordinary history pruning and score correction, and is excluded from SessionRequest; this adds no server HR storage or consent. Synthetic Expo web cards were checked at 390 and 320 CSS pixels; that is render coverage, not native or paired-device acceptance. Device design §8 cases 7, 8 and 10, and watch-owned Health deletion, remain **not run**. Default class activity is Cross Training pending Leon’s preference.

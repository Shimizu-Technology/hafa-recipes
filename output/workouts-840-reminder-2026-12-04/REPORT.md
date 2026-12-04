# Håfa Workouts #840 — Native Reminder Permission & Scheduling Fix

- **Ticket:** Shimizu-Technology/hafa-recipes#840 (program `hafa-recipes-2027`, slice `p1.13`)
- **Date:** 2026-12-04
- **Branch:** `prog/workouts-p1-13-reminder-native` (based on `origin/main` at `4e9aa0a6`)

## 1. Root Cause

`workouts-mobile/lib/notifications-adapter.ts` loaded `expo-notifications` with dynamic `await import("expo-notifications")` inside both `nativeNotifications()` and `observeNotificationResponses()`.

Under Metro's non-dev / minified bundle mode (`--no-dev --minify`, matching PR #839's QA run and production bundling with `lazy=true`), Metro split `expo-notifications` into an async chunk and attempted to resolve its chunk URL at runtime via `@expo/metro-runtime`. Because native iOS has no `global.location`, `await import("expo-notifications")` threw:

```text
Error: Unable to determine the production URL where additional JavaScript chunks are hosted because the global "location" variable is not defined.
```

`nativeNotifications()` caught that error in a bare `catch {}` block and returned the `unavailable` adapter singleton (`permission: async () => "unavailable"`). `RemindersProvider` calls `nativeNotifications()` once on mount, so the session stayed permanently latched to `unavailable`, causing `saveMorning` in `workouts-mobile/lib/reminders.ts` to skip the iOS permission prompt and display `"The morning reminder needs the installed Håfa Workouts app."`. The same dynamic import in `observeNotificationResponses()` also failed silently and returned a no-op cleanup.

Every other app in this monorepo (`mobile/` and `baby-mobile/`) imports `expo-notifications` statically (`import * as Notifications from "expo-notifications"`).

## 2. Fix

- **`workouts-mobile/lib/notifications-adapter.ts`**
  - Replaced both dynamic `await import("expo-notifications")` calls with a static top-level `import * as notifications from "expo-notifications"`.
  - Added `logNativeNotificationError()` so swallowed catch-block errors in `nativeNotifications()` and `observeNotificationResponses()` log `context` plus `Error.name: Error.message` (or `typeof error`) via `console.warn` in `__DEV__` builds only, with no user content.
- **`workouts-mobile/lib/notifications-adapter.test.ts`**
  - Added a regression test asserting `notifications-adapter.ts` does not dynamically `import("expo-notifications")` (failed on the old code, passes after fix).
  - Added a regression test verifying swallowed setup errors log via `console.warn` when `__DEV__ === true` and stay silent when `__DEV__ === false` (failed on the old code, passes after fix).

## 3. Before / After Simulator Verification (`--no-dev --minify`)

Built `HfaWorkouts.app` (`Debug`, `arm64`, `iphonesimulator`) against an isolated local API (`127.0.0.1:8840`) and throwaway loopback database (`hafa_recipes_verify_lvd7ulxh`, dropped on cleanup), served via Metro with `--no-dev --minify` (`127.0.0.1:8240`).

| Check | Result | Evidence |
| --- | --- | --- |
| **Before (iOS 18.5, `iPhone 16 Pro`)**: Save morning reminder on unpatched `4e9aa0a6` under `--no-dev --minify` | Reproduces #840: toggle unchecks, no iOS permission dialog, shows `"The morning reminder needs the installed Håfa Workouts app."` | [repro-nodev-ios185.png](repro-nodev-ios185.png) |
| **After (iOS 18.5, `iPhone 16 Pro`)**: Morning reminder permission prompt | Prompts `"“Håfa Workouts” Would Like to Send You Notifications"` | [after-ios-18.5-01-permission-prompt.png](after-ios-18.5-01-permission-prompt.png) |
| **After (iOS 18.5, `iPhone 16 Pro`)**: Morning reminder scheduled after Allow | Toggle stays checked, shows `"Morning reminder saved."` | [after-ios-18.5-02-morning-saved.png](after-ios-18.5-02-morning-saved.png) |
| **After (iOS 18.5, `iPhone 16 Pro`)**: Rest timer alerts + Weekly reminders (Mon/Wed 18:00) | Shows `"Reminder choices saved on this device."` and `"Device notifications are allowed."` | [after-ios-18.5-03-rest-and-weekly-saved.png](after-ios-18.5-03-rest-and-weekly-saved.png) |
| **After (iOS 26.5, `iPhone 17 Pro`)**: Morning reminder permission prompt | Prompts `"“Håfa Workouts” Would Like to Send You Notifications"` | [after-ios-26.5-01-permission-prompt.png](after-ios-26.5-01-permission-prompt.png) |
| **After (iOS 26.5, `iPhone 17 Pro`)**: Morning reminder scheduled after Allow | Toggle stays checked, shows `"Morning reminder saved."` | [after-ios-26.5-02-morning-saved.png](after-ios-26.5-02-morning-saved.png) |
| **After (iOS 26.5, `iPhone 17 Pro`)**: Rest timer alerts + Weekly reminders (Mon/Wed 18:00) | Shows `"Reminder choices saved on this device."` and `"Device notifications are allowed."` | [after-ios-26.5-03-rest-and-weekly-saved.png](after-ios-26.5-03-rest-and-weekly-saved.png) |

## 4. Automated Checks (`workouts-mobile/`)

- `npm test` (Vitest): **148 files passed, 2,252 passed, 0 failed, 1 skipped** (2,253 total, 25.71s)
- `npm run typecheck` (`tsc --noEmit`): **0 errors**
- `npm run export:web`: **succeeded** (1,559 modules bundled)

## 5. Cleanup

- All owned processes (local API, Metro) and simulators (`iPhone 16 Pro`, `iPhone 17 Pro`) stopped and released (`dev-lifecycle status`: `Active owned resources: none`).
- Throwaway loopback database `hafa_recipes_verify_lvd7ulxh` dropped; temporary `sign-in.tsx` QA helper and `workouts-mobile/ios/` removed.

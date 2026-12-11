# Håfa Workouts 1.1.0 (53) device checks

None of these have been run yet. They need a phone with build 53 from TestFlight, signed in to an account.

| # | Check | Expected | Status |
| --- | --- | --- | --- |
| 1 | Open the app once while online. | Opens as usual, signed in. | Not run |
| 2 | Turn on Airplane Mode, force-quit, and reopen. | After about 8 seconds the app opens with the banner "Can't reach sign-in right now. Workouts you log are saved on this phone and will sync when it's back. Tap to check again." | Not run |
| 3 | While offline, start a workout and log a set or two, then finish it. | Logging works; nothing is lost. | Not run |
| 4 | Turn Airplane Mode off and tap the banner. | The banner fades away and the workout from step 3 syncs and shows in history. | Not run |
| 5 | Reopen online with a normal connection. | No delay, no banner. | Not run |

Only string presence was checked in the build (see `result.md`). The Add workout failed-save check left open in build 52's record is also still open.

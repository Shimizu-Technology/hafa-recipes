# Håfa Recipes 3.2.1 (132) device checks

None of these have been run yet. They need a phone with build 132 from TestFlight and an account that has a grocery list and some kept recipes.

| # | Check | Expected | Status |
| --- | --- | --- | --- |
| 1 | Open the app once while online and sign in. | Opens as usual. | Not run |
| 2 | Turn on Airplane Mode, force-quit, and reopen. | After about 8 seconds: "Can't reach sign-in right now", a Try again button, and "Saved on this phone" with the grocery list and kept recipes (read-only). | Not run |
| 3 | Turn Airplane Mode off and tap Try again. | The app opens as usual, still signed in to the same account. | Not run |
| 4 | Reopen online with a normal connection. | No delay, no "Can't reach sign-in" screen. | Not run |

Only string presence was checked in the build (see `result.md`).

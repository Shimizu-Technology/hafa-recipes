# Håfa Baby 1.2.0 (99) checks for two iPhones

Update both phones through TestFlight. In Håfa Baby Settings, check for “1.2.0 (99)” and “Built-in” on both. Use test entries for Juniper. Check that you see the right child and that existing entries look right before saving anything. If you see the wrong child, stop and tell us which screen you opened.

The [build 98 checklist](../baby-testflight-build-98/device-checks.md) and the earlier checks it links still apply.

| Step | Try this | What you should see |
| --- | --- | --- |
| 128 | Log a test feed, diaper and sleep. Close each Saved card with ×. On a test diaper, type a note and tap × right away. Reopen the entry from Tracker. | The cards close and the entries stay on the list. The note is still there when you reopen the diaper. |
| 129 | Trigger the little message, for example by choosing **Spit up after this** then **Small spit-up** on a test feed. Dismiss it with ×. Repeat with another test entry and swipe the message away. With VoiceOver on, try its two-finger escape gesture. | Each action closes the message and leaves the test entry on Tracker’s day list. VoiceOver reads the × as “Dismiss.” |
| 130 | Open a multi-day Stats range with completed days containing both wet and other test diapers. Compare the diaper tile and the Wet diapers row. | The tile says “All per day.” The row’s main value is wet diapers per logged day (for example 28 wet over 10 logged days shows 2.8 a day). Its note reads “X diapers a day in all · based on N logged days of M” with the all-diaper average and the number of logged days. |
| 131 | In Ask, try “Summarize today” and a general question. Run build 98’s pretend urgent prompt as well. | The answers use short paragraphs, bullets and bold labels where they fit, with no stray dashes, tables or emoji. The urgent prompt gets the usual safety guidance. |
| 132 | Lock the phone for at least an hour, preferably overnight. Use the phone normally when you come back and reopen Håfa Baby. | The app opens normally with no “Håfa Baby crashed” alert. The feed label and any running test timers show the current elapsed time. |
| 133 | Start a test feed. Switch sides and then stop it from its Lock Screen card. Let the other phone sync after each tap. | The other phone shows the same side after the switch and the feed as finished after the stop. |
| 134 | On Tracker’s day list, hold a test feed, diaper and sleep. Try **Edit**, **Spit up after this** on a feed and **Delete** on a test row. Tap a row normally as well. | The menu offers the actions for that row. Test changes show on the day list and a plain tap opens the entry. |

Stop test timers and remove only the entries you created. After both phones sync, check that existing entries are still there. Leave family access as it was.

**Status** All seven checks are pending on physical phones.

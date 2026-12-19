# Håfa Baby 1.2.0 (93): checks for Leon's and Kami's phones

Do these on your own iPhones with build 93 from TestFlight.

Steps 1 to 63 are build 80's list ([`output/baby-testflight-build-80/device-checks.md`](../baby-testflight-build-80/device-checks.md)), with the corrections below. Builds 81 to 92 have no repo record, so this list has no steps of their own.

Steps 64 to 78 are new in build 93:

- Steps 64 to 74, from #1291 (with the API from #1289) and #1296: the usual formula bottle, Bottle good for 1 hour, leftover feeds, and Ask's busy-day recap.
- Steps 75 to 78, from #1288, #1290, #1283 and #1294: the Feeding widget, one-tap logs reaching the other phone, Stats' At a glance, and "Built-in" in Settings.

Some steps need both phones, signed in as Leon and as Kami. Use test entries. Every bottle and feed you log here reaches the other phone, so delete the test ones when you're done.

## Corrections to build 80's steps

- **Step 1.** The home widget is now "Feeding" (#1288). The medium widget shows the last feed and the next side, with no diaper buttons and no "6 wet / 3 dirty today" line. In the widget gallery its name is "Feeding". The small widget and the three Lock Screen sizes don't change.
- **Step 2.** Start the feed with the medium widget's Left or Right button.
- **Steps 1 to 8 otherwise stand**, including Undo on the widget.

## Usual bottle and Bottle good for (new in build 93)

These need a born baby. The usual bottle is saved with the baby, so setting it on one phone sets it for everyone who logs for that baby.

64. **Set a usual bottle size.** Open Settings > Your little ones > the baby > Edit details. First note what "Usual formula bottle" says now (step 74a puts it back). If it says "not set", tap "Set usual bottle"; if a size is already set, tap "Change usual bottle".
    - Expected: a sheet "Usual formula bottle" with "How much formula you make per bottle, such as 1 scoop to 60 mL." Set 60 mL and tap Save.
    - Expected: "Saved. Formula bottles start at 60 mL." The line now reads "Usual formula bottle: 60 mL". On the other phone, after a sync, the same baby shows it too.
    - Optional: tap "Change usual bottle", then "Clear usual bottle". Expected: "Cleared usual bottle size." Set it back to 60 mL.

65. **Log a formula bottle and watch Today.** Open Add > Bottle. Expected: "Made 60 mL" (with − and + to change it this once). Drank starts at the last bottle's amount, or at 60 mL if this baby has no bottle logged yet; while Drank equals what was made, the line says "Nothing left over". Set Drank to 35 mL. Expected: "Leaves 25 mL · good for 1 hour". Tap Formula to save.
    - Expected: Today's Last fed card shows "Bottle good for 59 min · 25 mL left" (or 60), and it counts down by the minute.
    - The hour runs from the time of that feed, not from when you logged it: log one with the time set 20 minutes ago and the card starts near "40 min".

66. **A leftover feed keeps the first bottle's hour.** About 10 minutes later, open Add > Bottle again.
    - Expected: a Formula choice with "From the leftover, 25 mL" (picked) and "New bottle". The row says "25 mL in the bottle" and Drank starts at 25 mL, so the line under it says "Nothing left over".
    - Set Drank to 15 mL. Expected: the line says "Leaves 10 mL · keeps its hour". Tap Formula. Expected: Today shows "Bottle good for … min · 10 mL left", and the minutes keep counting from the first bottle's time. They don't start again at 60.
    - Optional: open Add > Bottle and choose "New bottle". Expected: "Made 60 mL" again, and Drank starts at the last feed's amount (15 mL here), so set it to what you want; with some left, the line says "good for 1 hour". Close the panel without saving to keep step 67 on the first bottle. (Saved, it replaces the old leftover, and step 67 then follows the new bottle's amount and hour.)

67. **Let it pass the hour.** Leave the card from step 66 until its hour runs out.
    - Expected: right at the hour (not up to 30 seconds later), the line turns to "Bottle past 1 hour · Toss the 10 mL left". About 30 minutes after that it goes on its own. A new formula bottle makes it go at once. There is no notification.
    - Open Add > Bottle after the hour. Expected: no "From the leftover" choice.

68. **A leftover from the other phone.** Log a formula bottle on Leon's phone (step 65). On Kami's phone, wait for a sync, then check Today.
    - Expected: the same "Bottle good for … min" line, with the same minutes.
    - On Kami's phone, log a feed "From the leftover". Expected: after a sync, Leon's Today shows the smaller amount left and the same hour.
    - Each phone works out what's left from the feeds it has seen, so two phones drawing from the same bottle at the same moment can each show a little more until they sync. Note it only if it stays wrong after both phones have synced.

69. **Edit and delete the bottle.** With a bottle counting down, open that bottle in the Tracker and change its time 15 minutes earlier. Save.
    - Expected: Today's minutes drop by 15. A leftover feed from it keeps following the bottle's new time.
    - Now delete the bottle. Expected: the countdown goes, unless an older formula bottle is still within its hour, in which case that one shows. The leftover feed stays in the Tracker as what she drank.

70. **Undo.** Log a formula bottle and tap Undo on the toast.
    - Expected: the bottle goes and the countdown with it. On the other phone it may show for a moment, then goes.
    - Log a bottle, then a feed from its leftover, then delete the bottle with Undo still on the leftover's toast or from the Tracker. Expected: the leftover feed still saves as what she drank, without being stuck as refused.

71. **Offline, then reconnect.** Turn on Airplane Mode. Log a formula bottle, then a feed from its leftover.
    - Expected: both log on this phone and Today counts down as online.
    - Turn Airplane Mode off and wait for a sync. Expected: the other phone shows one bottle and one leftover feed, not two and not refused, and the same countdown. Settings > Sync & recovery has nothing waiting.

72. **A breast-milk bottle is unaffected.** Open Add > Bottle. With a usual size set, the panel shows the "Made" and "Leaves" lines before you pick a milk; tapping a milk saves straight away. Set an amount and tap Breast milk.
    - Expected: the saved breast-milk feed doesn't start a countdown or change one that's running: a formula bottle already counting down keeps its line and amount. Nursing and "other" feeds don't count down either.

73. **Ask on a busy day.** On a day with more than 12 entries in the last 24 hours, open Ask and ask "Summarize the last 24 hours".
    - Expected: an answer, with its numbered references (it can now cite more than 12 entries).
    - If Ask fails for any reason, it says "Ask couldn't answer just now. Try again in a minute." and not "could not save this change". Note the time if you see it.
    - Ask can't change your records in this build.

74. **Nothing moves (UI-07).** Watch Today's Last fed card while the countdown ticks, while it turns to "past 1 hour", and when the line goes.
    - Expected: the card keeps its height and nothing under it moves.
    - Open Add > Bottle a minute before a leftover's hour ends, leave "From the leftover" picked, and wait past the hour before tapping Formula. Expected: the choice doesn't vanish while the panel is open. It saves what she drank with no link, and Today shows no "good for" afterwards.
    - At a large text size, the countdown line and the panel's lines wrap instead of being cut off.

74a. **Put the usual bottle back.** Open Settings > Your little ones > the baby > Edit details > "Change usual bottle". Set it back to what step 64 noted, or tap "Clear usual bottle" if it was "not set". It's shared with the baby, so this resets it for both phones.

## Also new in build 93

75. **The Feeding widget.** On the medium home widget, with no feed running:
    - Expected: Bottle, Left and Right. The side to offer next is the filled button, and "Left next" (or "Right next") stays under the feed line.
    - Tap Bottle. Expected: Håfa Baby opens on Add with the Bottle panel open.
    - Tap Left. Expected: a breastfeed starts on the left, with Undo as before. While it runs: Pause/Resume on top, Switch and Stop below.
    - Stop that feed. Then start a new feed on the other phone and wait until it shows on this phone's widget. Tap Switch on this phone's widget. Expected: it switches, even with no Live Activity on this phone.

76. **One-tap logs reach the other phone quickly.** With the app open on both phones, log a wet diaper with one tap on Leon's phone.
    - Expected: it shows on Kami's phone within a few seconds, not after 10 to 25 seconds.
    - Tap Undo on Leon's phone. Expected: it goes on both phones.
    - Log another, change it on Kami's phone (for example add a note), then tap Undo on Leon's. Expected: "Changed on the other phone. Still delete?"

77. **Stats opens on At a glance.** This needs a baby being logged for, with at least two full days of logs. Open Tracker > Stats and make sure the range is 7 days (the default after sign-in; a range picked earlier can stay, and at 24 hours Stats shows no daily averages and no Busiest times).
    - Expected: the first card is At a glance (feeds, wet diapers and sleep a day, each "based on N logged days of M"), then Busiest times. Doctor summary, Daily patterns, Compare days and Measurements & growth sit under More reports at the bottom.
    - Tap Wet diapers. Expected: its logs open with the Pee filter.
    - On the other phone, log a feed. Expected: Stats updates on its own without leaving the screen.

78. **Built-in.** Open Settings and scroll to the bottom.
    - Expected: "Håfa Baby · 1.2.0 (93) · Built-in". No update has been sent, so it says Built-in. If it ever shows "Update" and an ID, tell us.

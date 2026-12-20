# Håfa Baby 1.2.0 (95): checks for two parents' phones

Do these on your own iPhones with build 95 from TestFlight.

Steps 1 to 78 are build 93's list ([`output/baby-testflight-build-93/device-checks.md`](../baby-testflight-build-93/device-checks.md)), with the corrections in [build 94's list](../baby-testflight-build-94/device-checks.md). **Build 94's steps 79 to 91 still apply on build 95**, so do them here if you haven't yet. Steps 92 to 98 are new.

Use test entries, and delete them when you're done. Every entry you save reaches the other phone. Don't change a real saved measurement just to test.

## Correction to earlier steps

- **Step 77.** For a born baby, Growth is now the first section on Stats, above At a glance (step 92). Check At a glance as the first card below Growth.
- **Step 78.** The version line now reads "Håfa Baby · 1.2.0 (95) · Built-in".

## Growth in Stats

92. **Growth comes first.** Open Tracker > Stats.
    - Expected: Growth is the first section, above the date range and Feeding. It has Weight, Length and Head circumference.
    - Expected: each one shows the latest reading and its date. One you've never saved says "Not recorded", or "No measurements yet." if nothing is saved at all. The numbers match Measurements & growth.
    - Expected: nothing below Growth moves when the readings appear. At a large text size, lines wrap and nothing is cut off.

93. **Change since the last reading.** Look at the line under each reading.
    - Expected: with an earlier reading, it shows the change and that reading's date, such as "+… since" and a date. If the two latest readings are on the same day, it ends with "on the same day" instead (step 96). Measurements saved at birth count as readings.
    - With only one reading, expected: just its date, with no change.

94. **Units.** Switch Settings > Units, then come back to Stats.
    - Expected: the readings and the changes both follow your choice. The other parent's phone keeps its own. Switch back when you're done.

95. **Add a measurement from Stats.** In Growth, tap "Add measurement".
    - Expected: the usual Growth sheet opens for the baby you're looking at.
    - Save a test weight dated now. Expected: Stats shows it at once, without a pull to refresh or leaving the page. Its change is measured from the reading before it.
    - Expected: the other parent's phone shows it after a sync.

96. **Two on the same day.** Add a second test weight, a little different, dated now.
    - Expected: if both saves fall on the same calendar day in your baby's time zone, the change says "Up" or "Down" and ends with "on the same day". If they cross midnight, it says "since" the earlier date instead, which is also correct.
    - Delete both test weights. Expected: Stats goes back to the reading and change you saw in step 93.

97. **Open the charts.** Tap a reading in Growth.
    - Expected: Growth charts open for the same baby. Back returns to Stats.

## Ask

This answer comes from the server, so it also works in builds 93 and 94. Only parents can ask about the Birth day timeline.

98. **Your Birth day timeline.** Ask "When did we check in at the hospital?"
    - Expected: the time you saved, with a link to that entry. If you saved it as approximate, Ask says "around". If you never saved it, Ask says so and doesn't guess.
    - Then ask "Who is our baby's doctor?" Expected: the name you saved, or that none is saved. Ask never gives a phone number.

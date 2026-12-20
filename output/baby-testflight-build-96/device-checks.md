# Håfa Baby 1.2.0 (96): checks for two parents' phones

Do these on your own iPhones with build 96 from TestFlight.

Steps 1 to 78 are build 93's list ([`output/baby-testflight-build-93/device-checks.md`](../baby-testflight-build-93/device-checks.md)), steps 79 to 91 are [build 94's](../baby-testflight-build-94/device-checks.md), and steps 92 to 98 are [build 95's](../baby-testflight-build-95/device-checks.md). They still apply on build 96, with the corrections below. Steps 99 to 121 are new.

Use test entries and delete them when you're done, except in steps 111, 115 and 119, which are for real records. Every entry you save reaches the other phone, so tell the other parent before you log a test vomit. If your baby seems unwell, call your pediatrician and leave the testing for later.

## Corrections to earlier steps

- **Steps 64 and 74a.** "Your little ones" in Settings is now "Your children".
- **Step 77.** Stats now opens on Today. For the daily averages and Busiest times, tap Week.
- **Step 78.** The version line now reads "Håfa Baby · 1.2.0 (96) · Built-in".
- **Step 92.** Growth is no longer first in Stats. It comes after the numbers for the day or range.

## Before anything else

99. **Your records are still there.** On both phones, open Today, Tracker and your baby's page.
    - Expected: the right child, with your recent feeds, diapers, sleep, photos and measurements as you left them.
    - **If you see the wrong child, stop.** Don't save anything. Tell us which screen you opened.

## Stats, one day at a time

100. **Yesterday's milk.** Open Tracker > Stats. It should be on Day, showing Today. Tap the back arrow once.
     - Expected: the title says "Yesterday". Read the Feeds and Bottles totals. They match yesterday's feeds in Tracker.
     - Tap Feeds. Expected: the list opens with its total at the top, such as "8 feeds · 620 mL in 5 bottles".
     - Keep tapping back a few days. Expected: the arrows don't move. "Back to today" returns you. Tapping the date lets you pick any day.

101. **Last 24 hours.** Go back to Today.
     - Expected: the card says "Today so far", with a separate "Last 24 hours" card below it that shows when it starts and ends. It can be higher than today's total, because it reaches back into yesterday.

102. **Tap a bar.** Tap Week, then tap a day's bar under "Milk in bottles".
     - Expected: that day opens, with its name and numbers in view. Tap Week again and you're back on the same week.
     - Try Month too.

103. **Large text.** On the iPhone, open Settings > Accessibility > Display & Text Size > Larger Text, turn on Larger Accessibility Sizes and move the slider near the top. Look at Stats on Day and on Week.
     - Expected: the date still fits between the arrows, lines wrap, and no number is cut off or overlapping. Put your text size back afterwards.

## Spit-up and vomit

104. **A test spit-up.** Log a small test bottle. Then tap Add > Spit-up.
     - Expected: "Spit-up" is chosen, and "After which feed?" already shows the test bottle.
     - Choose a size (Small, About half or Most of the feed) and save. Saving without a size asks you to choose one.

105. **Where it shows.** Look at Today, Tracker, the test bottle's page and Stats.
     - Expected: the spit-up is on all four, and on the other parent's phone after a sync. The test bottle's amount and the day's milk total don't go down.

106. **A test vomit with a warning sign.** Tap Add > Spit-up, choose Vomit and a size, then tap "Green or yellow".
     - Expected: "Call your pediatrician now" appears on the form, with links to the AAP pages.
     - Save. Expected: an alert with the same title. Tap OK and the entry opens, with the guidance on its page.

107. **Edit its note.** Tap Edit on that entry, add a note and save.
     - Expected: **the alert does not pop up again.** The guidance stays on the entry's page, which is correct.

108. **Photos.** As a parent, add a photo to the test vomit and save.
     - Expected: it shows on the entry for both parents, and never on the cover photo or Today's photos.

109. **Delete the test entries.** Delete the test vomit, the test spit-up and the test bottle. Do this before step 111, because the app counts vomits close together.
     - Expected: all three are gone from both phones, and Stats is back to your real numbers.

110. **Without a warning sign.** Open Add > Spit-up again and tap "When to call", then leave without saving.
     - Expected: the same guidance opens and closes.

111. **Entries added from the server.** If any spit-ups were added for you from the server, open Tracker on that day. Expected: each shows as a spit-up or vomit row with its size and linked feed, on both phones, and Stats shows the same milk total as before (intake is never reduced). Don't edit or delete them.

111a. **Retry notices (#1320).** These show only when a read fails while the phone is online, so you may not see them; Airplane Mode won't trigger the spit-up ones (offline isn't an error). If one appears:
     - Today: "Try loading care again" sits at the bottom, under the care already on the phone. Tap it: the button shows it's working and the notice stays until the read succeeds. Nothing above it moves.
     - A feed's page: "Try loading spit-ups again" under the spit-ups already shown. Spit-up form: "Try loading feeds again" under the feed choice. Tapping either works the same way, and you can still save a spit-up.
     - If a notice never goes away while the phone has signal, send us a screenshot.

## Doctor summary

112. **The PDF fits the page.** Open Tracker > Stats > Week, then Doctor summary. Use dates that include a day with a spit-up and days with feeds, diapers and sleep. Tap Share PDF and look at the preview, then save the PDF to Files and open it.
     - Expected: the day table has a Spit-ups column beside the feeds, with Pee, Poo and Sleep after it. **Every column fits inside the right edge, and no heading or number is cut off.** Review flagged this table as possibly too wide, so please look closely.
     - If it's cut off, send us a screenshot and don't give that PDF to the doctor. Discard it when you're done.

## Your older child

113. **Read the form first.** Open Settings > Add a child > Already born.
     - Expected: it asks for a name and a birthday, with no birthday filled in. Birth time, weight, length and newborn feeding are under "Birth details (optional)". Due date isn't asked for.

114. **Birthday is needed.** Type a name only and save.
     - Expected: "Choose their birthday." What you typed stays.

115. **Add your older child.** Enter their real name and birthday and save. Check the list of children already in your family first, so you don't add one twice.
     - Expected: their page shows their age in years and their birthday. Your baby's page hasn't changed.

116. **Today and Tracker.** Switch to your older child on both tabs. This layout starts at age 4.
     - Expected: visits, photos and growth come first, with no newborn quick buttons or empty feeding card.
     - Switch back to your baby. Expected: feeds, diapers and sleep are where they were, and nothing from one child shows on the other.

117. **Next visit.** On your older child's Today, find "Next visit".
     - Expected: "No visit booked" and "Book a visit", or the visit you already have. Tap it. A new booking is for your older child. Save a test visit and it shows in the row on Today and Tracker. Delete it afterwards.

118. **Standing height.** Open your older child's Measurements & growth and tap "Add a measurement".
     - Expected: it asks for Height, not Length (from age 2).

119. **Save a real height.** Enter a real standing height, with a weight if you have one, dated when it was measured.
     - Expected: it shows on the "2 years and older" charts with a CDC percentile. BMI needs a height and a weight in the same measurement. "Birth to 24 months" is still there to switch to.

120. **A milestone's date.** Open your older child's Firsts & memories. Once they're past 5, it opens on "Saved milestones" with "Add a milestone". Before that the button is "Add a first", and the same date limits apply.
     - In Date, try to pick a day before their birthday, then a day after today. Expected: the picker won't go there. The birthday itself and today both work.
     - Save a test milestone from a past year. Expected: it shows its date and your child's age that day. Delete it afterwards.

121. **One last look.** On both phones, open each child's page, Today and Tracker again.
     - Expected: your existing records still look right, and every test entry is gone. If you see the wrong child, stop and tell us which screen.

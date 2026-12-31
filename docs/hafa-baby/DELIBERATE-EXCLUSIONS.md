# Håfa Baby: left out on purpose

Leon decided on December 6, 2026 (program `hafa-recipes-2027`, grilling round 9, Q3 and Q10) to leave these features out, and asked for this list so the decision isn't lost. Check it before proposing a Baby feature. Reopening one needs Leon's decision, recorded here with the date.

Sources: the 13-app review in the program folder (`research-baby-apps-competitive.md`) and the review of Kami's Tottli TikTok (`research-baby-tiktok-feature.md`).

| Left out | Why |
|---|---|
| Sleep predictions for newborns ("sweet spots", nap forecasts) | Newborn sleep is too irregular to predict usefully. Huckleberry doesn't offer predictions before 2 months either. A prediction can read as medical advice. Revisit at 3–4 months, and only as an optional estimate. |
| Wonder Weeks-style "leap" calendars | The evidence for fixed developmental leaps is weak, and a calendar presents a guess as a schedule. |
| Comparing a baby with other babies (percentile badges, "ahead/behind") | It causes worry without helping care. Growth charts belong with the pediatrician. The doctor summary shows only neutral CDC reference figures, with no colors and no verdict (#881). |
| Forums and community feeds | Moderation burden and health misinformation risk. Not needed in a private family app. |
| Ads | They clutter logging and are the most common complaint about free trackers. Not compatible with a private health app. |
| Paywalls on basic logging, partner sharing, the Lock Screen timer, widgets or the doctor summary | Paywalled basics are a top complaint about other apps. If Baby ever goes public, these stay free. Only extras such as Ask could be paid. |
| Labor-only extras: contraction intensity ratings and contraction-only features beyond #873, #874, #875 and #979 (the "When to go" alert, below) | They help only during labor. Skip them unless Baby goes public. The Lock Screen timer (#876) covers contractions anyway. |

## Safety lines that stay in force

- The app never calculates or suggests a medicine dose (#879).
- Warning signs never depend on the contraction math. They are always shown first (#874). The warning-signs card and the "When to call" lines never read the timer, whatever the rule says.
- **Reopened Dec 7, 2026 (#979): the timer may say when her own rule is met, never that it's too early.** Kami asked for a warning when contractions get close enough to go in, because nobody watches the numbers mid-contraction. Leon approved it with a default of 5-1-1 that she can change to what her doctor said. So the contraction timer now compares the saved contractions with her rule (`baby-mobile/lib/labor-rule.ts`) and, when they match, shows a banner and gives a haptic. It never shows anything while the rule isn't met: no "not yet", "too early", "keep waiting", or any other reassurance. Before 37 weeks the app's own 5-1-1 stays off (the preterm notice says don't wait), and a rule she saves herself works at any week.
- The fever line for babies under 12 weeks (#880) and any other health wording need a clinician review before a public release.
  - #880 shows "Call your pediatrician now" with the baby's doctor after a reading of 100.4°F (38.0°C) or higher, compared in the scale the parent logged, for a baby under 12 weeks old on the day of the reading. Source: AAP, [Fever: When to Call the Pediatrician](https://www.healthychildren.org/English/health-issues/conditions/fever/Pages/When-to-Call-the-Pediatrician.aspx). Code: `baby-mobile/lib/fever-call.ts`, wording in `baby-mobile/lib/medical-wording.ts`.
  - #881 puts one neutral line in the doctor summary and its PDF: "CDC reference for newborns: 8–12 feeds a day, and 6 or more wet diapers a day from day 5." Sources: CDC, [Newborn Breastfeeding Basics](https://www.cdc.gov/infant-toddler-nutrition/breastfeeding/newborn-basics.html) and [How Much and How Often to Feed Infant Formula](https://www.cdc.gov/infant-toddler-nutrition/formula-feeding/how-much-and-how-often.html). It shows only while the baby is under 4 weeks (28 days) old on the summary's last day, and never compares the baby to the figures.
  - A diaper logged with white or red poo shows Help's own line, word for word: "Blood in poop, or white, grey or unusually pale poop, needs your baby’s doctor. Call them rather than waiting for a pattern in the logs." Source: AAP, [The Many Colors of Baby Poop](https://www.healthychildren.org/English/ages-stages/baby/Pages/The-Many-Colors-of-Poop.aspx). Code: `baby-mobile/lib/doctor-line.ts`.
  - The poop line and #880's fever line stay on the entry and its rows for as long as the entry says so, and on Today for entries from today and yesterday. Only correcting or deleting the entry takes them away sooner (or, for a fever, correcting the birth date). There is no dismiss, and a later normal diaper or reading doesn't remove them. Any other colour or reading says nothing, never that all is well.
  - All three are family-only. A clinician review is required before any public release.

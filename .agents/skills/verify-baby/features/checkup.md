# Checkup summary and PDF

A parent reviews the past week's care and opens a copy of the summary even when
the local API is down.

## Sub-features

- `backdate` creates care fixtures with known days and totals.
- `colors` checks the per-day diaper colors in Tracker Stats.
- `summary` checks counts, amounts or minutes, and feed gaps.
- `pdf` exports one page and reopens it offline in Files.

## How to get to it (user POV)

- **Tracker → Day** or **Calendar** to pick a past day and log.
- **Tracker → Stats** for colors and **Doctor summary**. The question-filtered
  Journal and an appointment can also open the summary.

## Driving it with agent-device

Preconditions: A synthetic child born five days ago. Check the displayed family
time zone before choosing past days. Start with no care rows.

- **Backdate.** Open Tracker and tap **Calendar** using its snapshot label.
  Pick two prior days after the birth with a current ref, then use the day's
  log controls and explicit times. Add two feeds at known distinct times for
  a measurable gap, a wet diaper, and two poo diapers with different colors
  and textures when supported. Reopen Day on each date and compare the saved
  timestamps in the run database. Write down expected totals before opening
  Stats.
- **Check colors.** In Tracker tap **Stats**, choose **7 days**, and
  compare the **Diaper colors** day marks with the fixtures, including any
  in-scope note.
- **Summarize.** Open **Doctor summary** and select **Last 7 days** if present,
  or set **From** and **To** to the same seven-day range. Once all
  writes sync, compare daily feeds, amounts/minutes, average and longest gap,
  pee/poo counts, and available color/texture totals with the known fixtures.
  Check the one-page PDF against the same entries.
- **Open offline.** Use `"$DEVICE" press 'label="Share PDF"'`, choose
  **Save to Files** in the system sheet, and save locally **On My iPhone**.
  Stop the API as in [care](care.md), verify the connection fails, then open
  Files via `"$DEVICE" open com.apple.DocumentsApp` and reopen the PDF. Check
  that it is readable and remains one page.

## Gotchas

- Missing or queued records can make a summary incomplete. Verify sync before
  comparing totals. Match displayed days in the family time zone.
- If a planned Stats breakdown is absent, or the simulator share sheet
  cannot save the file, record the corresponding coverage as blocked.

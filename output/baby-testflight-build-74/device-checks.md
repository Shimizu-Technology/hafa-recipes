# Håfa Baby 1.2.0 (74): checks for Leon's and Kami's phones

These checks can't be done on a simulator. Do them on your own iPhones with build 74 from TestFlight. Steps 1 to 11 are build 73's list, unchanged: steps 1 to 8 come from #1057 (widgets and the feed Live Activity), and steps 9 to 11 from the build 73 QA run (`output/baby-qa-build-73/result.md`). Steps 12 and 13 are new in build 74: #1063 (caregivers and parents' own visits) and #1064 (opening when sign-in is down).

Some steps need both phones, signed in as Leon and as Kami. Step 12 needs a caregiver account. Step 7 needs one phone to sign in as the other person, so do it last, then sign back in.

## Widgets and the feed Live Activity

1. **Widgets show the right things.** Add the small and medium Home Screen widgets and all three Lock Screen widget sizes.
   - Expected: each shows the last feed, the next side and today's diapers. On a phone that is signed out, they only say "Open Håfa Baby".

2. **Start a feed from the widget.** Close the app. Start a feed from the medium widget. Wait about 11 seconds, then open the app on the other phone.
   - Expected: the Live Activity appears on the first phone. The feed shows on the other phone without ever opening the app on the first phone.

3. **Undo puts back the right side.** While a feed runs, tap Switch, then Stop. On the medium widget, Undo the Switch, then Undo the Stop.
   - Expected: the feed is running again on the side it was on before the Switch, and the total time is right.

4. **Dynamic Island fits.** While a feed runs, press and hold the Dynamic Island.
   - Expected: "Left side" (or "Right side") and the timer sit clear of the rounded corners, on both phones.

5. **Undo survives a clock change.** Tap Stop. Within 10 seconds, go to Settings > General > Date & Time and move the clock an hour forward.
   - Expected: Undo still works until its 10 seconds are up. The Stop goes through about 10 seconds after the tap, and the card ends.
   - "Still feeding?" or "Feed stopped · Undo" on the medium widget may fade early after the jump. That's only how it looks.
   - Then set the clock back. Expected: the card does not get stuck on "Feed stopped · Undo".
   - Turn automatic date and time back on afterwards.

6. **Sign out and back in.** Sign out, then sign straight back in as the same person.
   - Expected: after the next sync, the widget works again. It does not say "Open Håfa Baby to reconnect".

7. **Switch accounts.** On one phone, open Håfa Baby's Settings, tap Sign in again, and sign in as Kami over Leon's account.
   - Expected: Leon's widget data and Live Activity card disappear at once.
   - Lead check, not for the phone: Render's logs show `DELETE /api/v1/baby/care/credentials/self` with 204.
   - Sign back in as the right person when done.

8. **Stop while offline.** Turn on Airplane Mode. Tap Stop on the Lock Screen card. Wait 15 seconds, turn Airplane Mode off and open the app.
   - Expected: the card ends, and the feed is finished once (not twice, and not still running).

## From the build 73 QA run

9. **Fever call dials the after-hours number.** Make sure the baby's doctor has an after-hours number in People to call. Log a fever temperature for the baby, then tap "Call after hours or emergency" on the card.
   - Expected: the phone's dialer opens with the after-hours number. Hang up before it connects if you don't mean to call.

10. **The same photo isn't added twice (iOS 18 phone).** Save an entry with a photo from your library. Open that entry, tap Edit, add a photo from the library, and pick the same photo again.
    - Expected: "That photo is already here, so it wasn't added again." The entry still has one copy.

11. **iPhone SE at the largest text.** On an iPhone SE, set Settings > Accessibility > Display & Text Size > Larger Text to the largest size. Open Today.
    - Expected: the buttons at the bottom leave room for the page, and you can reach and tap the switcher (Everything, the bump, each baby).
    - Also open Tracker > Search and type "120/80". Expected: what you type stays readable.
    - Set the text size back when done.

## New in build 74

12. **Caregiver can't change Kami's visit.** On a caregiver account, open one of Kami's own doctor visits.
    - Expected: the visit opens and can be read, but there is no Edit or Delete. The line "Only Kami and Leon can change their own visits." shows on it.

13. **Offline open.** Open build 74 once normally while online, so it remembers who is signed in. Then turn on Airplane Mode, force-quit Håfa Baby and open it again.
    - Expected: within about 10 seconds it opens on your data, with the banner "Can't reach sign-in right now. Your changes are saved on this phone and will sync when it's back."
    - Log a feed. Turn Airplane Mode off and tap the banner.
    - Expected: it reconnects, the banner goes away, and the feed shows on the other phone.

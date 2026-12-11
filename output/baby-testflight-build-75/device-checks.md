# Håfa Baby 1.2.0 (75): checks for Leon's and Kami's phones

Do these on your own iPhones with build 75 from TestFlight. Steps 1 to 13 are build 74's list, unchanged: steps 1 to 8 come from #1057 (widgets and the feed Live Activity), steps 9 to 11 from the build 73 QA run (`output/baby-qa-build-73/result.md`), and steps 12 and 13 from build 74. Steps 14 to 21 are new in build 75: #1068 (one big swipeable photo on Today), #1069 (removing a photo only, or the whole moment) and #1070 (faster photo uploads).

Some steps need both phones, signed in as Leon and as Kami. Steps 12 and 19 need a caregiver account. Step 7 needs one phone to sign in as the other person, so do it last, then sign back in.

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

## New in build 75

Steps 14 to 18 need a baby with at least 3 photos chosen for Today. Use a test moment for step 17, since it deletes the entry.

14. **Swipe and tap the Today photo.** Open Today. Swipe the big photo left and right.
    - Expected: it moves one photo at a time and never turns by itself. The dots and the "2 of 5" badge follow you. The line under the photo shows that moment's title (or the first line of its words), with "Photos ›" on the right.
    - Tap the photo. Expected: it opens full screen on that same photo. Close it.
    - Tap "Photos ›". Expected: the album opens.

15. **Peek and Remove from Today.** Press and hold the Today photo.
    - Expected: a peek opens with Remove from Today, Share and Open entry. Tapping the picture in the peek opens it full screen.
    - Tap Remove from Today. Expected: the photo leaves Today at once and "Removed from Today." shows. The next photo takes its place, and the photo is still in the album.
    - Choose it for Today again from the album if you want it back.

16. **Remove photo only, then Undo.** Open Photos (the album). Open a photo that belongs to a moment with words, then tap Remove photo.
    - Expected: the question says "Remove this photo?" with Keep, "Remove photo only" and "Delete moment too".
    - Tap "Remove photo only". Expected: the photo goes, and the moment and its words stay. Tap Undo. Expected: the photo comes back.

17. **Delete moment too, then Undo.** On a test moment with one photo and nothing else on it, press and hold its photo in the album and tap Remove photo.
    - Expected: the question adds "Nothing else is on it.", and "Delete moment too" is the bold choice.
    - Tap "Delete moment too". Expected: "Moment deleted." with Undo, and the moment is gone from the album and the tracker. Tap Undo. Expected: the moment and its photo come back, and they show on the other phone after a sync.
    - Then tap Select, pick one photo from each of 2 moments, and tap Remove. Expected: "Remove 2 photos?" with "Remove photos only" and "Delete 2 moments too". Tap Keep.

18. **8 photos at once.** Write down the time. Make a new moment, add 8 photos from your library (large ones from the camera are best), and save it. Go to Today.
    - Expected: the Today photo says "Uploading 1 of 8" and counts up to 8, then shows the photos. On good Wi-Fi or LTE this should take well under half a minute. Note roughly how long it took, so we can compare with build 74.
    - Open the moment on the other phone. Expected: all 8 photos are there, in the order you picked them, and they look sharp.

19. **A caregiver doesn't see Delete moment too.** On a caregiver account, open the album and remove a photo from the caregiver's own milestone.
    - Expected: the question has only Keep and Remove. There is no "Delete moment too". Tap Keep.

20. **Turn the phone.** On Today, swipe to the third photo, then turn the phone sideways and back.
    - Expected: it stays on the third photo. The photo fits inside the screen's edges (not under the notch), and nothing under it jumps.

21. **VoiceOver basics.** Turn on VoiceOver and move to the Today photo.
    - Expected: it reads the photo's moment and where you are, for example "Week 39 walk, photo 2 of 5".
    - Swipe up or down to hear the actions: Open photo, Next photo, Previous photo, Remove from Today, Share and Open entry. Choose Next photo. Expected: it says the next photo's label.
    - Double-tap. Expected: the photo opens full screen.
    - In the album, do step 16's remove. Expected: VoiceOver reads "Remove photo only" and "Delete moment too" as buttons. Turn VoiceOver off when done.

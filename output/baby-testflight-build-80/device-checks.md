# Håfa Baby 1.2.0 (80): checks for Leon's and Kami's phones

Do these on your own iPhones with build 80 from TestFlight. Steps 1 to 56 are build 79's list (`output/baby-testflight-build-79/device-checks.md`), unchanged: steps 1 to 8 come from #1057 (widgets and the feed Live Activity), steps 9 to 11 from the build 73 QA run (`output/baby-qa-build-73/result.md`), steps 12 and 13 from build 74, steps 14, 15, 18 and 20 from build 75, steps 16, 17, 19 and 21 from build 76, steps 22 to 39 from build 77, steps 40 to 48 from build 78 and steps 49 to 56 from build 79.

Steps 57 to 63 are new in build 80, all from #1088 (with the API from #1087): marking a Water broke as a false alarm.

- Steps 57 to 60: marking and unmarking, the call line, the contraction timer's False alarm row, and a real water break after a false alarm.
- Steps 61 to 63: the call sheet's Copy and Share, the other parent's phone (including one still on build 79), and a caregiver.

Some steps need both phones, signed in as Leon and as Kami. Steps 12, 19, 25, 54 and 63 need a caregiver account. Step 7 needs one phone to sign in as the other person, so do it last, then sign back in.

Today's photos are one list for both parents. Anything you add or take off Today in steps 14, 15, 22 to 43 changes Kami's Today too. Put the photos back when you're done.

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

## Today's photo, the album and uploads

Steps 14, 15 and 20 are build 75's and need a baby with at least 3 photos chosen for Today. Steps 16 and 17 are build 76's, updated for Recently Deleted. Step 17 needs a test moment, since it can delete it.

14. **Swipe and tap the Today photo.** Open Today. Swipe the big photo left and right.
    - Expected: it moves one photo at a time. The dots and the "2 of 5" badge follow you. Your first swipe also stops the photo turning by itself for this visit (steps 44 and 45), so after it the photo only moves when you swipe. The line under the photo shows that moment's title (or the first line of its words), with "Photos ›" on the right.
    - Tap the photo. Expected: it opens full screen on that same photo. Close it.
    - Tap "Photos ›". Expected: the album opens.

15. **Peek and Remove from Today.** Press and hold the Today photo.
    - Expected: a peek opens with Remove from Today, Share and Open entry. Tapping the picture in the peek opens it full screen.
    - Tap Remove from Today. Expected: the photo leaves Today at once and "Removed from Today." shows. The next photo takes its place, and the photo is still in the album.
    - Choose it for Today again from the album if you want it back.

16. **Remove only removes the photo.** Open Photos (the album). Open a photo from a moment that has words, then tap Remove photo.
    - Expected: the question says "Remove this photo?", "It comes off its entry. The entry stays, with its words." and, on a new line, "To delete the whole moment, open it." The only buttons are Keep and Remove. There is no option to delete the moment.
    - Tap Remove. Expected: "Photo moved to Recently Deleted." with Undo. The photo goes, and the moment and its words stay. Tap Undo. Expected: the photo comes back.
    - Do the same with a photo from a moment that has 2 or more photos and no words. Expected: the same question, with only Keep and Remove. Tap Keep.

17. **The empty moment, and the moment's own delete.** Make a test moment with one photo and nothing else: no title, no words. In the album, press and hold its photo and tap Remove photo.
    - Expected: "Remove this photo?" and "Nothing else is on its moment: no words and no other photos." The buttons are Keep, "Remove photo" (the bold one, the default) and "Delete the empty moment too".
    - Tap "Remove photo". Expected: "Photo moved to Recently Deleted." with Undo, and the empty moment stays. Tap Undo. Expected: the photo comes back.
    - Remove the photo again and this time tap "Delete the empty moment too". Expected: "Moment moved to Recently Deleted." with Undo, and the moment is gone from the album and the tracker. Tap Undo. Expected: the moment and its photo come back.
    - Now open a moment that has several photos and wait for its photos to show. Tap Edit, then Delete entry. Expected: the question names them with the right count, for example "Delete this moment and its 8 photos?", and under it "It and its 8 photos move to Recently Deleted for 30 days. You can undo this right after." Tap Keep entry. (Step 26 deletes one for real.) If it says "files" instead of "photos", note it: that phone hadn't read the photos yet.

18. **8 photos at once.** Write down the time. Make a new moment, add 8 photos from your library (large ones from the camera are best), and save it. Go to Today.
    - Expected: the Today photo says "Uploading 1 of 8" and counts up to 8, then shows the photos. On good Wi-Fi or LTE this should take well under half a minute. Note roughly how long it took, so we can compare with build 74.
    - Open the moment on the other phone. Expected: all 8 photos are there, in the order you picked them, and they look sharp.

19. **A caregiver only removes photos.** On a caregiver account, open the album and remove a photo from the caregiver's own milestone.
    - Expected: the question has only Keep and Remove. There is no option to delete the moment, and no "To delete the whole moment, open it." line. Tap Keep.

20. **Turn the phone.** On Today, swipe to the third photo, then turn the phone sideways and back.
    - Expected: it stays on the third photo. The photo fits inside the screen's edges (not under the notch), and nothing under it jumps.

21. **VoiceOver basics.** Turn on VoiceOver and move to the Today photo.
    - Expected: it reads the photo's moment and where you are, for example "Week 39 walk, photo 2 of 5".
    - Swipe up or down to hear the actions: Open photo, Next photo, Previous photo, Remove from Today, Share and Open entry. Choose Next photo. Expected: it says the next photo's label.
    - Double-tap. Expected: the photo opens full screen.
    - In the album, do step 17's remove on the empty test moment. Expected: VoiceOver reads the question, then "Remove photo" and "Delete the empty moment too" as buttons. Tap Keep. Turn VoiceOver off when done.

## Shared Today photos (new in build 77)

Steps 22 to 24 need both phones, signed in as Leon and as Kami, on the same baby. Step 25 needs a caregiver account.

22. **Leon adds, Kami sees.** On Leon's phone, open Photos, open a photo from a moment shared with the family, and tap Show on Today. On Kami's phone, wait for a sync, or switch to another tab and back to Today.
    - Expected: within a sync, the same photo is on Kami's Today, and it has the sun mark in Kami's album. Photos for Today on Kami's phone has it ticked.
    - While Kami is looking at Today, the big photo may stay where it is until she leaves Today and comes back. That's on purpose: nothing moves under her.

23. **Kami removes, it's gone for Leon.** On Kami's phone, press and hold the Today photo from step 22 and tap Remove from Today.
    - Expected: "Removed from Today." on Kami's phone. After a sync, the photo is gone from Leon's Today and loses its sun mark in Leon's album. It's still in both albums.
    - Check that the other Today photos stayed, on both phones, in the same order.

24. **A Just me photo is turned away.** Make a test moment with one photo and set it to Just me. In the album, open that photo and tap Show on Today. Also try ticking it in Photos for Today.
    - Expected: it doesn't go on Today, and you're told "Just me photos can’t go on Today. Share the moment with the family first." Kami's Today doesn't change.
    - Also make a new Just me moment with a photo and turn on Show on Today in the Photo editor before saving. Expected: it saves, the toast says "Saved. Just me photos can’t go on Today. Share the moment with the family first.", and the photo isn't on Today.

25. **A caregiver gets no Today controls.** On a caregiver account, open Today, then Photos.
    - Expected: Today shows no Photos row and no way to choose photos. In the album there is no Choose for Today row, no Show on Today, Take off Today or Show all on Today in Select or the viewer (in Select the only button is Remove, without the dots, and it asks before removing as in step 19), and no Remove from Today or Show on Today when pressing and holding a photo. A photo's page has no Show on Today row, and the Photo editor has no Show on Today switch.
    - If the caregiver can reach Photos for Today, it says only "Only a parent chooses Today’s photos."
    - If a caregiver's Today shows the family's photo and its peek offers Remove from Today, note it.

## Recently Deleted (new in build 77)

Use test moments only. Steps 26 to 29 need both phones for the "other parent sees it" checks.

26. **Delete a test moment.** Make a test moment with a title and 2 photos and save it. Open it, tap Edit, then Delete entry.
    - Expected: "Delete this moment and its 2 photos?" and "It and its 2 photos move to Recently Deleted for 30 days. You can undo this right after." Tap Delete entry.
    - Expected: "Moment moved to Recently Deleted." with Undo. The moment is gone from the tracker and its photos from the album. Tap Undo. Expected: it comes back with both photos.
    - Delete it again and let the toast go.

27. **Find it from both places.** Open Photos & papers and scroll to the bottom.
    - Expected: a Recently Deleted row with "Kept 30 days, then erased". Tap it. Expected: the moment from step 26 is a tile with its first photo and "30 days left", and the line at the top ends with "Both parents see what’s deleted from your family."
    - Go back. Open Settings. Expected: the same Recently Deleted row is there too. Tap it. Expected: the same grid.
    - On the other parent's phone, open Recently Deleted. Expected: the same tile.

28. **Restore with its photos.** In Recently Deleted, tap the moment's tile, then Restore.
    - Expected: "Restored." The tile goes. The moment is back in the tracker with its title and both photos, and the photos are back in the album. The other phone shows it after a sync.

29. **Delete now.** Delete another test moment (or remove a test photo in the album, which toasts "Photo moved to Recently Deleted."). In Recently Deleted, tap its tile, then Delete now.
    - Expected: "Delete now?" and "This can’t be undone." Tap Cancel: nothing changes. Tap the tile again, Delete now, then Delete now in the question.
    - Expected: "Deleted." The tile goes, and it isn't in the other parent's Recently Deleted either.
    - A photo's tile offers "Restore photo" instead of "Restore". Optional: restore a photo and check it's back on its moment.

## Slide to select in the album (new in build 77)

Do these on a real iPhone, with an album of at least 15 photos so it fills more than a screen. Tap Select at the top right first, unless the step says otherwise. The line at the bottom should say "Tap or slide across photos to choose them".

30. **Start near a tile edge.** Put your finger near the edge of a photo, close to the gap between two photos, and slide sideways across the row.
    - Expected: the photo under where your finger first landed is picked first, then each photo you pass. You feel a light tick each time the count changes, and the bottom line shows "4 selected" (or however many).
    - Slide back the way you came, without lifting. Expected: the photos you pass going back are let go again.

31. **Sideways vs up and down.** Start on a photo and swipe straight up or down.
    - Expected: the album scrolls as usual and nothing is picked.
    - Now start on a photo and slide sideways first, then curve down, as your thumb naturally arcs. Expected: it picks, and the page doesn't scroll while you hold the drag.
    - Start on a photo that's already picked and slide sideways. Expected: it lets go of the photos you pass instead of picking them.

32. **Down across several rows.** Start on a photo, slide sideways a little, then drag straight down across 3 or more rows.
    - Expected: every photo from the first one to the one under your finger, in the album's order, is picked, whole rows at a time. Papers (scanned documents) in the way are skipped and not counted.

33. **Edge auto-scroll.** Scroll to the very top so the big "Photos & papers" title shows. Start a drag sideways, then hold your finger still near the bottom of the screen, just above the footer.
    - Expected: the album scrolls down by itself and keeps picking as it goes. It stops at the end of the album.
    - Now hold near the top. Expected: it scrolls back up and stops at the top. The big title doesn't fold up or jump, and the page doesn't jerk.
    - Lift your finger. Expected: the scrolling stops at once.

34. **Back-swipe in Select.** While in Select with some photos picked, swipe in from the very left edge of the screen.
    - Expected: the screen goes back as usual. It doesn't pick photos instead. If it picks photos and doesn't go back, note it.

35. **Tap and long-press outside Select.** Tap Done. Tap a photo.
    - Expected: it opens full screen, as before. Close it. Press and hold a photo. Expected: the peek opens, as before.
    - Slide sideways across photos outside Select. Expected: nothing is picked, and nothing opens.

36. **Other screens behave as before.** The app now has a gesture layer around every screen, so check these still feel normal:
    - Open the Add sheet and a log sheet (for example a feed). Swipe each down to close it. Expected: it closes as before.
    - On Today, swipe the big photo left and right. Expected: it moves one photo at a time, as in step 14.
    - Open a moment's editor and type in its words. Expected: the keyboard opens, scrolls the field into view and closes as before.
    - Scroll a long list (the tracker). Expected: normal scrolling, with no lag.

## The slim Photos row on Today (new in build 77)

These need a baby with no photos chosen for Today. Since Today is shared, removing them clears Kami's Today too: note which ones you take off so you can put them back.

37. **The slim row opens the album.** In Photos for Today, untick every photo, then go to Today.
    - Expected: instead of the big photo there's one slim row: a photo icon, **Photos**, one line under it and an arrow. Tap anywhere on it. Expected: the album opens for that baby.
    - With VoiceOver on, it reads as one button, "Photos", then its line, with the hint "Opens your album".

38. **The count waits for the album.** Force-quit Håfa Baby and open it on Today.
    - Expected: the row's line says "Choose photos for Today" first. Once the album has loaded, it changes to "12 photos · Choose some for Today" (your count). The row doesn't change height, and nothing under it moves.
    - In Airplane Mode, it stays on "Choose photos for Today", without a count.
    - On a baby with an empty album it says "Add photos of" and the baby's name, or "Add bump photos" before the birth.

39. **Choosing photos brings the big photo back.** From the row, open the album and choose 2 or 3 photos for Today. Come back to Today.
    - Expected: the big photo is back with "Photos ›" under it, showing the photos you chose.
    - While Today is on screen, have the other phone remove all of them. Expected: Today doesn't swap to the row while you're looking at it. Leave Today and come back. Expected: now it shows the slim row.
    - Put back the photos you took off in step 37.

## Select buttons in the album (new in build 78)

These need a baby with some photos on Today and some not. Tap Select at the top right of the album first. Step 42 adds photos to Today, so note them and take them off again afterwards.

40. **None on Today: "Show on Today".** Pick 2 photos that aren't on Today (no sun mark).
    - Expected: the left button says "Show on Today". The two buttons keep the same height and one line each, even at a large text size.
    - Tap Done instead of the button, to leave Today as it is.

41. **All on Today: "Take off Today".** Pick 2 photos that are on Today (they have the sun mark).
    - Expected: the left button says "Take off Today". Tap it.
    - Expected: Select closes, "Taken off Today." shows, and both photos lose the sun mark at once. They're still in the album. After a sync they're off Kami's Today too.
    - Put them back: Select them again. Expected: the button now says "Show on Today". Tap it. Expected: "2 photos on Today." and the sun marks come back.

42. **A mix: "Show all on Today".** Pick 1 photo that's on Today and 1 that isn't.
    - Expected: the left button says "Show all on Today". Tap it.
    - Expected: "On Today." The one that wasn't on Today gets the sun mark, and the one that was stays on. Nothing is taken off Today.
    - If Today already has 12 photos, it says "Today shows up to 12 photos. Take one off in Photos for Today first." and nothing changes. Take one off in Photos for Today and try again.
    - Changing what you've picked changes the words straight away: untick the photo that wasn't on Today and the button turns to "Take off Today". Tick a photo that isn't on Today and it turns back to "Show all on Today".

43. **The Remove… menu.** Pick 2 photos that are on Today and 1 that isn't (use a test moment for the photo, since this step can remove it). Tap "Remove…".
    - Expected: a menu with "Take off Today (2)" and "Remove 3 photos" (the second in red). The numbers match what you picked: Take off Today counts only the picked photos that are on Today.
    - Tap outside the menu. Expected: it closes, and your photos are still picked.
    - Tap Remove… again, then "Take off Today (2)". Expected: Select closes, "Taken off Today.", and those 2 lose the sun mark. They stay in the album. Put them back on Today as in step 41.
    - Pick only photos that aren't on Today and tap Remove…. Expected: the menu has only "Remove N photos", no Take off Today line.
    - Pick the test photo and tap Remove…, then "Remove 1 photo". Expected: it asks first, with the same question as step 16 (or step 17's, if the test moment has nothing else on it). Tap Remove (or "Remove photo"). Expected: "Photo moved to Recently Deleted." with Undo. Tap Undo to get it back.
    - With nothing picked, Remove… and the left button can't be tapped.

## Today's photo turns by itself (new in build 78)

These need a baby with at least 3 photos on Today. Make sure Reduce Motion (Settings > Accessibility > Motion) and VoiceOver are off, except where a step turns them on.

44. **It turns by itself.** Open Today and don't touch the screen.
    - Expected: about every 8 seconds the big photo slides gently to the next one. The dots, the "2 of 5" badge and the line under the photo follow. After the last photo it goes back to the first.
    - It doesn't turn while a photo is still uploading ("Uploading 1 of 8"), while a photo is open full screen, or while its peek is open.
    - With only 1 photo on Today, nothing moves.

45. **A touch stops it.** While it's turning, swipe the photo once.
    - Expected: it moves where you swiped, and then stays there. Wait 20 seconds. Expected: it hasn't turned again.
    - Leave Today and come back (step 46 starts it again). Then try a tap: tap the photo, close the full-screen view, and wait 20 seconds. Expected: it stays still.
    - Leave and come back again, then press and hold the photo, close the peek, and wait 20 seconds. Expected: it stays still.
    - Scrolling the rest of Today up and down, without touching the photo, doesn't stop it.

46. **It starts again on a new visit.** After step 45 has stopped it, tap another tab (for example Tracker), then come back to Today.
    - Expected: within about 8 seconds it starts turning again.
    - Stop it again with a swipe. Go to the Home Screen, wait a few seconds, then open Håfa Baby again. Expected: it starts turning again.
    - With 2 babies, stop it on one, then switch to the other baby. Expected: the other baby's photo turns.

47. **Still with Reduce Motion.** Turn on Settings > Accessibility > Motion > Reduce Motion. Open Today and wait 20 seconds without touching it.
    - Expected: the photo stays on the first photo and never turns. Swiping still works.
    - Turn Reduce Motion off and go back to Today. Expected: it starts turning again (leave Today and come back if it doesn't).

48. **Still with VoiceOver.** Turn on VoiceOver. Open Today and wait 20 seconds.
    - Expected: the photo never turns by itself, so VoiceOver isn't interrupted. Next photo and Previous photo still work from the actions, as in step 21.
    - Turn VoiceOver off. Expected: after leaving Today and coming back, it turns again.

## How the water broke (new in build 79)

These need a baby who isn't born yet. Use test entries: every Water broke you log here reaches Kami's phone, so delete them when you're done (step 55). Birth day shows from 37 weeks. Before then, skip step 49's Birth day part and use the contraction timer, which has the Water broke row at any week.

49. **Tap Water broke in both places.** Open Birth day (from 37 weeks) and tap Water broke under "Something else happened".
    - Expected: a toast with the time and Undo, and a sheet opens straight away with "Water broke", "Saved. Delete takes it back.", the time, and three rows of choices: Amount (Gush, Trickle, Not sure), Color (Clear or pale, Pink or bloody, Green or brown, Not sure) and Odor (None or mild, Strong or bad, Not sure). Tap Done.
    - Delete that one (step 55), then open the contraction timer. Expected: a "Water broke" row with "Tap when it happens", under this session's numbers. Tap it. Expected: the same sheet opens with "Saved. Delete takes it back.", and the timer and its numbers above don't move.
    - Close the sheet and tap the row again. Expected: the row now shows the time, and tapping it opens the same entry again, without "Saved. Delete takes it back.". It doesn't log a second one.

50. **Pick, change and clear the details.** In the sheet, tap Gush, Clear or pale and None or mild.
    - Expected: each one is picked as you tap it. Close the sheet. Expected: the row reads the time, then "Gush, clear or pale, mild or no smell". On Birth day the row under "Something else happened" and the timeline say the same.
    - Open it again and tap Trickle. Expected: Trickle replaces Gush, and the row says "Trickle, …".
    - Tap the chosen color again. Expected: it clears, and the row drops the color. Clear all three. Expected: the contraction timer's row says "Tap to add details", and Birth day's says "Tap to change".
    - Pick Not sure for each. Expected: "Amount not sure, color not sure, smell not sure".

51. **The call line.** With the sheet open at 37 weeks or later and nothing picked, read the line under the choices.
    - Expected: "Call your care team right away" and "Tell them these details, and follow their instructions." On Leon's phone it names Kami, for example "Call Kami’s care team right away".
    - Tap Pink or bloody. Expected: the heading turns red and says "now" instead of "right away", with "Tell them when it happened, how much, the color and any smell, and follow their instructions." Do the same with Green or brown, then with Clear or pale and Strong or bad. Each should say "now". Clear or pale with None or mild goes back to "right away".
    - Watch the choices above the line and the Done and Delete buttons below it while the line changes. Expected: nothing moves.
    - Before 37 weeks (a test baby, on the contraction timer): the line says "now" from the start, with "Before 37 weeks, don’t wait. Call right away or go to the hospital." whatever you pick.
    - Under the buttons there are links to Cleveland Clinic, MedlinePlus and ACOG. Tap one. Expected: it opens the page.

52. **The other parent sees it.** Log Water broke on Leon's phone and pick details. On Kami's phone, wait for a sync, then open the contraction timer and Birth day.
    - Expected: the same time and details on both. Change a detail on Kami's phone. Expected: after a sync, Leon's phone shows the change.

53. **Copy and Share on the call sheet.** On the contraction timer, with a Water broke from the last two days, scroll to Hospital call sheet and tap Copy. Paste in Notes.
    - Expected: under the "Pregnancy:" line, a line like "Water broke: 10:32 AM, gush, clear or pale, mild or no smell". With nothing picked, it's only the time. Tap Share. Expected: the same text.
    - A Water broke more than two days old doesn't go on the call sheet, and the row offers a new one.

54. **A caregiver sees none of it.** On a caregiver account, open the contraction timer and the tracker.
    - Expected: no Water broke row, no Birth day section, and no Water broke line in the call sheet's Copy or Share. The water entries aren't in the tracker either. If the caregiver can reach Birth day, it says "Only a parent can see and change the birth day."

55. **Delete and Undo.** Open a Water broke entry with details and tap Delete in the sheet.
    - Expected: the sheet closes, the toast offers Undo, and the row goes back to "Tap when it happens". Tap Undo. Expected: it comes back with the same time and details, on both phones after a sync.
    - Delete it again and let the toast go. Expected: it's gone from Kami's phone too.

56. **Log it offline.** Turn on Airplane Mode. On the contraction timer, tap Water broke and pick details.
    - Expected: it logs and the sheet works as online, and the row shows the details.
    - Turn Airplane Mode off and wait for a sync. Expected: Kami's phone shows one Water broke, with the details, not two and not an empty one.
    - Optional: with both phones in Airplane Mode, change the same entry's details differently on each, then reconnect both. If Settings > Sync & recovery asks you to review a conflict, it shows "Water: …" with each version's details (or "Water: nothing chosen yet"). Note which one you kept.

## A false alarm (new in build 80)

These need a baby who isn't born yet, and test Water broke entries: everything here reaches Kami's phone, so delete the test entries when you're done (step 55). Steps 57 to 60 can all be done on the contraction timer, which has the Water broke row at any week. Birth day (from 37 weeks) shows the same sheet.

57. **Mark it, then unmark it.** Log a test Water broke on the contraction timer and pick Gush and Clear or pale. In the sheet, under the Odor choices, tap "It was a false alarm".
    - Expected: it ticks at once, and nothing under it moves (the call line, Done and Delete stay where they are).
    - At 37 weeks or later, with nothing warning picked, the call line changes to "Marked as a false alarm" and "If anything changes or you aren’t sure, call your care team." (on Leon's phone, Kami's care team). It doesn't say "now".
    - Close the sheet. On Birth day, the row reads the time, then "False alarm · Gush, clear or pale", and the timeline says "Water broke · False alarm · Gush, clear or pale". Today's Birth day line ends the same way, if it's the latest step.
    - Open it again and tap "It was a false alarm" to untick it. Expected: the call line goes back to "Call your care team right away", and after you close the sheet the rows lose "False alarm".

58. **The call line stays call-now when it should.** Open a false alarm (step 57, marked again).
    - Tap Pink or bloody. Expected: the heading is red and says "now" ("Call your care team now"), even with the mark. Do the same with Green or brown, and with Strong or bad. Each says "now". Go back to Clear or pale and None or mild. Expected: "Marked as a false alarm" again.
    - Before 37 weeks (a test baby with an earlier due date): with the mark on, the line still says "now", with "Before 37 weeks, don’t wait. Call right away or go to the hospital.", whatever you pick.

59. **The False alarm row on the contraction timer.** With a test Water broke open in its sheet, tick "It was a false alarm".
    - Expected: while the sheet is open, nothing changes under it. Close the sheet. Expected: the Water broke row goes back to "Tap when it happens", and under it is a quiet row "False alarm · <time>" with "Tap to change". Nothing above the Water broke row moves.
    - Tap the False alarm row. Expected: the same entry opens, with its time, details and the tick, and without "Saved. Delete takes it back.".
    - Untick it and close the sheet. Expected: the False alarm row goes, and the Water broke row shows the entry's time and details again.

60. **A real one after a false alarm.** With a false alarm showing (step 59), tap the Water broke row.
    - Expected: a new Water broke is logged now and its sheet opens with "Saved. Delete takes it back.". Close it. Expected: the Water broke row shows the new one's time (it leads), and the False alarm row is still under it.
    - On Birth day, both are listed, the false alarm with "False alarm" in its row.

61. **Copy and Share.** With only a false alarm from the last two days (delete the real one from step 60 first), scroll to Hospital call sheet and tap Copy. Paste in Notes.
    - Expected: under the "Pregnancy:" line, "Possible water break (false alarm): " with its time and details, for example "Possible water break (false alarm): 10:32 AM, gush, clear or pale". Tap Share. Expected: the same text.
    - Log a real Water broke again and Copy. Expected: the line is "Water broke: …" for the real one, and the false alarm isn't in the text.

62. **The other parent sees it.** Mark a test Water broke a false alarm on Leon's phone. On Kami's phone (build 80), wait for a sync.
    - Expected: Kami sees "False alarm" on the Birth day row and the False alarm row on the contraction timer, with the same details. Untick it on Kami's phone. Expected: after a sync, it's unmarked on Leon's.
    - With a phone still on build 79: mark it a false alarm on the build 80 phone, then on the build 79 phone open the same entry and change a choice (for example Trickle). Build 79 doesn't know the mark, so there it looks like a plain Water broke. Expected: after a sync, the build 80 phone shows the new choice and still shows "False alarm". If the mark is gone, note it.
    - Optional: if Settings > Sync & recovery asks you to review a conflict on a marked entry, it shows "Marked false alarm" under its details.

63. **A caregiver sees none of it.** On a caregiver account, with a false alarm logged by a parent, open the contraction timer and the tracker.
    - Expected: no Water broke row, no False alarm row, no Birth day section, and no "Possible water break" line in the call sheet's Copy or Share. The entries aren't in the tracker either.

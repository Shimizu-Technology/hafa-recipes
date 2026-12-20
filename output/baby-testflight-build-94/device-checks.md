# Håfa Baby 1.2.0 (94): checks for two parents' phones

Do these on your own iPhones with build 94 from TestFlight.

Steps 1 to 78 are build 93's list ([`output/baby-testflight-build-93/device-checks.md`](../baby-testflight-build-93/device-checks.md)), with the corrections below. Steps 79 to 91 are new in build 94.

Use test entries, and delete them when you're done. Every feed you log reaches the other phone. Don't change a real saved detail just to test.

## Corrections to build 93's steps

- **Step 64.** You can also reach the usual bottle from your baby's page: tap "Usual formula bottle" (step 84).
- **Step 78.** The version line now reads "Håfa Baby · 1.2.0 (94) · Built-in".

## Units

79. **Switch units.** Open Settings > Units.
    - Expected: "Metric (g/kg, cm)" and "US (lb oz, in)". A phone set to a US region (Guam included) starts on US until you choose.
    - Switch to the other choice, then open your baby's page and Measurements & growth. Expected: weights and lengths follow it. Birth record shows both, with your choice first.
    - Expected: the other parent's phone keeps its own choice.
    - Close the app fully and open it again. Expected: your choice is still there. Bottle amounts don't follow this setting.

80. **Your own weight.** With US chosen, look at a saved "My weight".
    - Expected: one decimal, such as "150.0 lb". With Metric it shows kg.

81. **Old records don't change.** Note a saved weight or length in Measurements & growth. Switch units, open that entry's edit page, save without changing a number, then switch units back.
    - Expected: exactly the reading you noted.

## Cover photo

82. **The cover is a memory.** Open your baby's page.
    - Expected: the newest photo from a good moment or a first. Never a diaper, bottle or visit photo, even if one of those is newer. With no such photo, it says "No photos yet".
    - The frame can be empty for a moment while the app checks with the server. Expected: when the photo appears, nothing below it moves.
    - In Airplane Mode after a fresh start, an empty frame is expected. The photo comes back with the connection.

## Your baby's details

83. **Details without Edit.** Scroll to the bottom of your baby's page.
    - Expected: Usual formula bottle (or "Not set"), then Feeding, Weeks pregnant at birth, Due date, and Girl or boy. Apart from the bottle, a detail that isn't saved has no row.

84. **Tap each row.** Go back to your baby's page between taps, and don't save.
    - Usual formula bottle: expected, Edit details opens with the bottle sheet already up.
    - The other rows: expected, Edit details opens with that field in view. Once it's open, the page doesn't jump, and it stays put when you start typing or scrolling.
    - Try Feeding once at a large text size. Expected: the field is in view and long lines wrap.

## Photos on a bottle feed

85. **Add photos.** Log a test bottle and save it. Open it from the Tracker and tap "Add a photo". Add two photos and save.
    - Expected: the button now says "Add or remove photos", and both photos are there in the order you chose. The other parent sees them after a sync.
    - Expected: the cover photo and Today don't show them.

86. **Reorder.** Open "Add or remove photos" and tap "Move earlier" on the second photo, then save and reopen.
    - Expected: the new order is kept, on both parents' phones. On the first photo "Move earlier" is greyed out, not missing.
    - A photo you just added goes after the saved ones until you save.

87. **Remove.** Tap "Remove" on one photo and save.
    - Expected: it leaves the feed, the other photo stays, and the removed one is in Settings > Recently Deleted.

88. **Change the feed type.** On the same test bottle, switch from Bottle to a breastfeed while a photo is still on it.
    - Expected: "Only a bottle keeps photos. Remove them to save this as another feed." Saving is refused and no photo is lost. Leave without saving, then delete the test bottle.

89. **Caregiver delete.** Only if a caregiver already has the app on their own phone. Otherwise skip it, and don't invite anyone for this.
    - On a parent's phone, log two test bottles and add a photo to one. Expected on the caregiver's phone: both bottles, with no sign of a photo on either.
    - Delete both on the caregiver's phone. Expected: both deletes work the same way and reach the parents' phones. The photo is in the parents' Recently Deleted, not the caregiver's.

## Ask

These answers come from the server, so they also work in build 93.

90. **Saved details.** Ask "What time was she born?" (or "he"), then birth length, weeks at birth, and how your baby feeds.
    - Expected: each answer matches what's saved. If one isn't saved, Ask says so.

91. **Where to look.** Ask for the birth weight, then the usual bottle size.
    - Expected: Ask gives no number. It points to At birth for the weight and Usual formula bottle for the bottle, both on your baby's page.

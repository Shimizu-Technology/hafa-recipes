# Håfa Baby: Recently Deleted

Leon's decision (Dec 11, 2026): deleted photos and moments are recoverable for 30 days, then erased. Account deletion
and Erase Baby data still wipe everything at once. This came after a test moment with 8 photos was deleted by mistake
and lost: `DELETE /records/{id}` wiped the row, `retire_unreferenced_attachments` queued a cleanup job with no delay,
the worker erased the files within seconds, and S3 versioning is off.

## Scope

- **Entries that go to Recently Deleted:** journal entries (notes, moments, health concerns), milestones and doctor
  questions. These are the entries that hold her own words and photos.
- **Files that go to Recently Deleted:** any file a save takes off an entry, whatever the entry's kind. This covers the
  album's Remove photo (a held `save` that drops `attachment_ids`), a photo removed in the editor, and a caregiver taking
  their own photo off a milestone.
- **A caregiver deleting a milestone with the parents' photos on it:** the caregiver's own photos go with the milestone
  into one item. The parents' photos go into a second item of their own, with their own 30-day cleanup job, that only
  the family's parents see. Before this, the API skipped those photos: they stayed `ready` with nothing pointing at them,
  still counted against the allowance and showed in export, and the uploader's next upload reclaimed and erased them
  once they were more than seven days old.
- **Deleted at once, photos kept apart (#1241):** care logs (feeds, sleep, diapers, spit-ups, contractions, kicks, pumping,
  medicine, temperature, growth, custom), events and visits, saved posts, lists and routines still go for good, since
  restoring them has side effects that a photo doesn't: running feeds, visit links let go on delete, a series and its
  reminders, imports and categories. Each photo saved only on this entry gets a 30-day `file` item marked `deleted_entry`
  (and `parents` in a family). Restoring another entry can revive a photo under the same ID. Separate items
  keep any later Birth day protection limited to that photo. Photos still used by another entry or import
  stay there. With shared holds enabled, each also gets its own recovery item so a later Birth day link
  cannot block recovery of other photos. With shared holds disabled, the API refuses the
  entire delete if any photo would need a shared hold. It leaves the entry and all attachments intact.
  Only the family's parents or the personal owner see these items. A caregiver's delete returns the same
  response with or without hidden photos. The list marks each item
  `entry.deleted` and never says who deleted it. It comes back only as a separate private entry (`restricted`), never
  as the log or visit. Papers (non-image files) still go at once, as before. When Recently Deleted isn't available
  (spaces off or 072 missing), deleting one of these with photos is refused with `409 recovery_unavailable` and nothing
  changes; a family caregiver gets that refusal for every diaper, spit-up, bottle feed (#1242) or event that can hide photos, with
  or without them. A nursing feed never holds photos, so a caregiver still deletes one.
  Parent-only actions still return 403. Logs that cannot hide photos can still be deleted.
- **A caregiver's bottle feed (#1242):** a caregiver deletes every bottle alike, pictured or not, whether shared holds
  are on or off, because they log and undo bottles all day. Each photo the bottle alone had (or that only a queued or
  processing import still reads) becomes a parents-only `file` item, as above; an import-only one is held like a shared
  photo, with no cleanup of its own, so it stays ready for the import and isn't reclaimed as unused while held. With
  shared holds off, a photo also on another live entry stays on that entry and isn't kept for the bottle. The
  caregiver's sync sees only the deleted bottle: no reset and no photo id. That needs migration 077 and a positive
  `BABY_VIEWER_REVISION_EPOCH` (#1240): without them, a hidden photo's removal resets the caregiver's sync, which a
  plain bottle's delete wouldn't. So while 077 is missing or the epoch is 0 (its rollback toggle), and while 072 is
  missing, a caregiver gets `409 recovery_unavailable` for every bottle, pictured or not, and nothing changes.
  A parent's bottle delete follows the general rule above.
- **Unchanged (deleted at once, as today):** categories, babies, chats.
- **A photo another entry still uses (#1237):** with shared holds enabled, removing the photo from one entry
  or deleting that entry creates a separate 30-day item, even though the file stays `ready` for the other entry. That item has no
  cleanup job of its own and lists the file under `snapshot.shared`. Each removal is separate: taking the same photo off
  two entries on different days gives two items with two expiry dates, and restoring either puts it back on its own
  entry. Before the cleanup worker erases any Baby file, it checks again under the file's lock. If a live entry or a
  running import in the file's space and generation still uses it, or an unexpired item still holds it, the worker
  leaves it. When the last such item expires or is deleted now and nothing uses the file, `settle` queues its cleanup
  at once. An erased space, an erased account or Erase Baby data leaves no row or a newer generation, so those erasures
  go ahead at once as before. `DELETE /attachments/{id}` still erases the file at once and ends every item that held it.
- A draft upload's `release` and the seven-day reclaim of unused uploads are unchanged.

## Data model (migration 072, additive)

One new table, `baby_trash`, not mapped into `BABY_TABLES`, so the startup schema check and older code ignore it:

| Column | |
|---|---|
| `id` | UUID |
| `space_id` | the space the entry or file was in; `ON DELETE CASCADE` |
| `generation` | that space's generation at the delete |
| `deleted_by` | who deleted it; `app_users ON DELETE SET NULL`, so a family keeps what a former member deleted there |
| `kind` | `entry` or `file` |
| `record_id` | the entry (for a file, the entry it was taken off); `baby_records ON DELETE CASCADE` |
| `attachment_ids` | the files this delete put on hold |
| `snapshot` | an entry's `title`, `body`, `data`, `child_id`, `occurred_at`; a file's entry's `kind`, `child_id`, `occurred_at`. The parents' photos a caregiver's delete took off also carry `parents: true` and `of`, the caregiver's entry item |
| `cleanup_job_id` | the delayed cleanup job for its files; `ON DELETE SET NULL` |
| `deleted_at`, `purge_after` | `purge_after` is `deleted_at` + 30 days |

Indexes: `(space_id, deleted_at DESC)` for the list and erasing a space, `(deleted_by, space_id)`, `(purge_after)` for
the sweep, and `(record_id)` for restore.

The record row is wiped exactly as today (`deleted_at` set; title, body, data and baby cleared) and the files go to
`state = "deleted"` exactly as today. Only the cleanup job is delayed: `cleanup_job(..., after=purge_after)`. The
content lives on in `baby_trash` alone.

This is the main privacy choice. Every existing read path (lists, search, `/changes`, export, Ask context and tools,
Today, widgets, caregiver views, stats, reminders) already treats a deleted row and a `deleted` file as gone, and
builds 61 to 75 see exactly what they see today. Nothing has to be re-audited, because no read path ever sees the kept
content. The recovery routes, moves, sweep and cleanup worker consult these holds.

Code deployed before 072 runs keeps today's behavior (`to_regclass('public.baby_trash')` decides). After 072,
keep the compatible sweep and cleanup worker running until all holds and cleanup work have drained.

As a second guard, the seven-day reclaim of unused uploads (`reconcile_attachment_quota`) never takes a file that an
unexpired `baby_trash` row holds, whatever its state.

## Who sees it (Leon, Dec 11, 2026)

- **A family:** both parents (every parent of that family) see and can restore what either of them deleted there, and
  what a caregiver deleted there, including the parents' photos a caregiver's milestone delete took off.
- **A personal space:** only its owner.
- **A caregiver:** only their own deletions of kept kinds a caregiver may change, which is milestones
  (`KEPT_KINDS & CAREGIVER_KINDS`), and only the files they uploaded themselves. They never see a parent's deletions, a
  diaper's photos or an event's papers (a caregiver may change those, but they aren't kept), or the parents' photos
  their own milestone delete took off. A photo item is theirs only if they uploaded every photo in it, so a parent made
  caregiver never sees, restores or erases the other parent's photo they once removed: those routes answer 404, as for
  anything else they can't see.
- **Always** only while they're an active member of that space at the same generation. Losing parent access takes it
  away at once, because every request reads the current role: a parent made caregiver sees only their own milestone
  deletions; someone who leaves or is removed sees nothing of that family.
- **Leaving a family, or being removed:** they stop seeing its Recently Deleted. What they deleted there stays for the
  family's parents until its 30 days are up, as their entries stay ("shown as logged by them").
- **Delete family:** the space is erased with everything in it, as today. Its trash rows go with it and their cleanup jobs
  are made due now.
- **Account deletion (any Håfa app):** what they deleted in their personal space is erased now (its rows go and their
  cleanup jobs are made due now). What they deleted in a family stays for its parents with `deleted_by` null, as their
  family entries stay as a former member's.
- **Erase Baby data:** their personal space's trash is erased now. For a family they leave, or Delete family if they're
  the last parent, as above.

## Restore

`POST /trash/{id}/restore`, client 3 only. The restorer must be someone who sees the item (above), and send its own
space and generation. A restore never moves anything into a space, so it can't put something into a space the person has
since lost.

- **An entry:** its row gets back its title, body, data and baby, `deleted_at` is cleared, `revision` goes up and the row
  is stamped with `touch()`, so every phone's `/changes` sends it again. Its baby is kept only if that baby is still
  readable from the entry's space, by the usual journal rule; otherwise it comes back with no baby, as after a baby's
  delete. A visit link (`event_id`) is kept only if that visit is still live in the same space and still fits the
  entry's baby (`check_visit_link`); a question's `from_visit` only if that visit is still live. Each file comes back
  only if its row is still there in the same space: a file held by this delete returns to `ready`; one another entry
  kept is already `ready`; anything else is dropped from the list. Every file that goes back is stamped again. The
  parents' photos a caregiver's delete took off come back with the entry only if the destination still matches.
  If the profile is gone, the screen says “Previous profile unavailable”. A parent must confirm detaching the entry
  before restoring it with photos. Separate parent holds then keep their own expiry. The delayed cleanup jobs
  are cancelled under their row locks, so the worker can't claim one mid-restore.
- **A file (#1239):** each removal records where the photo was: its entry's baby (`child_id`), who saw the entry's photos
  (`audience`: `owner` in a personal space, `parents`, or `caregivers` for a kind or entry shown to them) and whether it
  was a birth-day entry (`labor`). A save that removes a photo and changes the baby in one go records the baby from
  before the save. A restore puts the photo back on its entry only when the entry is live in the same space and
  generation, the restorer may change it (a caregiver only on a milestone), it has room (8 files on a saved post, 20 on
  anything else), and the baby is the same and no more people would see it. A narrower audience goes back without
  asking. Otherwise nothing changes and the answer says why:
  - Clients send confirmations and private recovery to `POST /trash/{id}/restore-choice` so a server rollback refuses the choice safely. Empty requests still use `/restore`.
  - The baby changed (assigned, moved to a sibling or taken off) or more people would see it: 409
    `confirm_destination` with `removed` and `restore_to` (`child_id`, `audience`; a baby the reader can't read is
    null) and a `confirm` token. Each visible child includes `child_revision`. The app refreshes mismatched
    profiles and withholds confirmation until both match. If they still differ after refresh, the app
    requests one new comparison with `{"to":"preview"}` on `/restore-choice`. This returns a question
    or refusal without restoring or consuming the item, even when the destination has changed back.
    Closing the sheet discards a late reply. The token binds the item, entry revision, space,
    generation, audience and both displayed profile revisions. Correcting a profile or changing the entry,
    even back to the same values, requires a fresh comparison. Sending the token back as
    `{"confirm": token}` reattaches the photo; a stale token gets a fresh `confirm_destination`.
  - The entry was deleted, moved to another space or generation, is full, or the hold lacks reliable removal
    information: 409 `restricted_only` with `reason` (`deleted`, `moved`, `full`, `uncertain`). Where it moved is
    never named. An unavailable child profile uses `uncertain` with `child_unavailable: true` so older
    readers can still offer separate recovery. Audio and video can return only to the original entry.
    Their confirmation includes `original_only: true`. If the entry cannot accept them, the API returns
    `stays_on_entry` and keeps the existing expiry.
  - A photo never brings its deleted entry back. The entry has its own item and comes back only from it.
  - `{"to": "restricted"}` recovers the photo apart, as a new journal entry in the hold's own space titled "Recovered
    photo", with no baby, not a moment and not shown to caregivers; `just_me` in a personal space, so Create family never
    takes it along. It never recreates the entry, a timer, a reminder or a visit. A birth-day photo is refused with 409
    `stays_on_entry`: it only goes back on its own entry, so it stays out of Photos & papers.
  - Older journal holds without a Birth day marker stay in Recently Deleted until expiry (`unverified_origin`).
    Their saved child may reflect a later assignment. Neither an empty request nor private recovery can bypass this.
  - Every private recovery uses a new file ID and a read-only journal item marked `private_recovery`.
    Today, Ask, ordinary sharing and child galleries exclude it. It can still be opened and deleted from Journal.
    The original cleanup must still be waiting before staging and again at commit. A Birth day link recorded at
    removal stays protected even if the Birth day entry is later deleted. When a caregiver deletes a
    milestone, a shared Birth day photo goes into a separate parent-only item even if the caregiver
    uploaded it. Deleting the milestone permanently leaves that item intact. A caregiver cannot erase
    the held photo through its attachment ID. This includes photos named only in a deleted Birth day
    entry while another entry still uses them. For older Journal file removals without a Birth day
    marker, only a parent can permanently erase the file in a family space.
    Direct deletion checks every affected recovery item against the uploader’s current role.
    When Birth day is deleted first and the last milestone link disappears later, the Birth day
    entry keeps its original recovery deadline. Its photos cannot be recovered into a plain Journal entry.
    Restoring a milestone returns its text and ordinary photos. Protected links stay separate until their
    original expiry. A caregiver restoring an entry after its child was deleted sees the same result with
    or without a hidden parent photo. Separate parent photos stay in Recently Deleted for the parents.
    A dismissed parent photo cannot return through another record that uses the same file.
    Journal uses `size=journal-thumb` for its list and `size=journal` for detail and full screen.
    All three require current access. A thumbnail opens separately from its entry.
    Older builds cannot open that image through their share action. The gallery query excludes private
    recoveries before counting and paging. PDFs keep the system document action.
    Audio and video can return to their original entry only.
    A parent who later becomes a caregiver loses access to the copy even if they made it.
    Private copies use the object name `private-recovery` inside the usual per-attachment directory.
    That distinction survives the expiry of the trash item, keeping even the deletion out of caregiver sync.
    Keep support for both object names in cleanup and access checks when rolling back.
    The original upload URL gains no access. The deleted milestone loses that link even when another entry uses the original.
  - Only a parent of the family or the personal owner confirms or recovers apart. A caregiver gets 409 `entry_gone`
    or `entry_full` as before, and 403 `needs_parent` when the baby or audience changed.
  - Cancelling sends nothing: the item keeps its expiry and its cleanup job.
  - Every check runs under the item's and the entry's row locks, at commit, so a request from an older build that sends
    `{}` is checked the same way and only restores when nothing changed.
- Everything is checked before anything is saved: a refusal never leaves half a restore behind.
- **Storage:** what's in Recently Deleted doesn't count toward the 250 MB file allowance (it's already `deleted`). A
  restore that would take the space past the allowance answers 429 `no_room`, and the app says to delete something
  first. Videos sent in parts are the exception: they have their own, much larger allowance, and one kept here counts
  toward it until it's erased (ROADMAP, "Video clips").

### Answers

| Status | `detail.code` | When | The app |
|---|---|---|---|
| 409 | `already_back` | the entry is already live; its held files' cleanup is made due now and the item goes | "This is already back." Removes the tile and syncs |
| 409 | `entry_gone` | a caregiver's photo whose milestone they can't restore | "Its milestone was deleted, so this photo can't go back." |
| 409 | `entry_full` | a caregiver's photo for a milestone with 20 photos | "That milestone is full. Remove a photo from it first." |
| 409 | `confirm_destination` | a photo whose entry has another baby or a wider audience now | Compares "When removed" with "Restore to"; Restore to that place, Recover as a private photo, or Keep in Recently Deleted |
| 409 | `restricted_only` | a photo whose entry was deleted, moved, is full or can't be checked | Offers Recover as a private photo, or Keep in Recently Deleted |
| 409 | `stays_on_entry` | a birth-day photo asked to come back apart | "This photo can only go back on its own entry." |
| 403 | `needs_parent` | a caregiver's photo whose milestone has another baby or audience | "Its entry changed. A parent needs to restore this photo." |
| 410 | `erased` | past its cleanup's start: the job is claimed, has been tried, or is due; or nothing is left to restore | "This was already erased." Removes the tile |
| 429 | `no_room` | the restore would pass the 250 MB allowance, or the video allowance was lowered | "Not enough room to restore this. Delete something first." |
| 403 | `not_yours` | a caregiver's Delete now on an item holding someone else's file | "Only a parent can erase this." |

## Delete now and the purge

- `DELETE /trash/{id}` removes the row at once and makes its cleanup job due now.
- **Who may Delete now:** any parent of the family, for anything in its Recently Deleted, including what the other parent
  or a caregiver deleted. A caregiver only for their own milestone items whose every held file they uploaded. A photo item
  with someone else's photo is out of their sight (404); an entry they deleted as a parent that holds someone else's
  photo answers 403 `not_yours`. The parents' photos a caregiver's delete took off are a separate item the caregiver never
  sees, so a caregiver's Delete now never erases them. In a personal space, its owner.
- The import worker's tick also runs `purge_due`: on its first tick, then at most every 10 minutes after a sweep that
  succeeded, deleting rows past `purge_after` in batches. It touches no record or file: the files were already `deleted`, and their cleanup job came due at the same
  time. A restore and the purge race only on the trash row's lock, so it's idempotent and safe with the existing
  cleanup jobs, which still take each asset's lock before erasing.
- The Recently Deleted list hides anything past `purge_after` even before the sweep runs.

## Routes (client 3, family gate on, 404 otherwise)

- `GET /trash?limit=&before=`: `{items, days, next}`, newest first, `limit` (1 to 500, default 500) at a time. `next`
  starts the following page (send it as `before`), or is null when there's no more. It's a mark just past the last item
  this reader was shown, so a restore or Delete now between pages never skips or repeats anything, and an item that
  expires between pages simply isn't listed. The query leaves out other generations and, for a caregiver, the parents'
  deletions, so items the reader can't see never use up a page or hide older ones; a page is never empty unless there's
  nothing to show. Builds without paging send neither and get the newest 500 they may see. Each item: `id, kind, space_id, record_id, deleted_at, purge_after`, the entry's
  `kind, title, body, occurred_at, child_id` and its `moment` and `concern` flags, and `files: [{id, name, mime_type}]`
  (only files the reader may see).
- `GET /trash/{id}/files/{file_id}?size=thumb`: the file's bytes or 512px thumbnail, under the same media lock, while
  its cleanup job is still waiting (not claimed, never tried, not yet due); 404 after. `Cache-Control: private, no-store`.
- `POST /trash/{id}/restore` with the item's own `X-Baby-Space` and its `X-Baby-Generation`: `{record}`, the restored entry as `record_response` gives it to this reader.
- `DELETE /trash/{id}`: 204.
- Bootstrap carries `recently_deleted: {days: 30}` only when the table exists and the family gate is on, so a phone shows
  the row only against an API that keeps deletions.

## App

- Photos & papers gets a **Recently Deleted** row at the very bottom of the grid, drawn from bootstrap, so it's there
  from the first draw and nothing moves (UI-07). Settings has the same row, after Privacy & data, so it's reachable with
  no baby. Both open `app/recently-deleted.tsx`: a 3-across grid, newest first, of each item's first photo (or a words tile
  with the entry's title), with "N days left" under it. Tapping an item asks Restore or Delete now. Delete now is a
  destructive confirm: "Delete now? This can't be undone."
- The list is read on open, 60 at a time, and kept in memory only. Show older (under the grid) reads the next page; if
  it fails, what's shown stays and the same button says Try again. After a restore the list is read again as far as she'd
  opened it. Thumbnails go through the album's photo cache (`trashPhotoSource`,
  scoped by account), so a sign-out or account switch clears them.
- After a restore the list is read again, so a photo that went back with its entry leaves too.
- Deleting a moment, note, concern, question or milestone from its editor says it moves to Recently Deleted for the
  bootstrap's `days` ("and its N photos" when it has some), goes through `deleteWithUndo` with Undo, and toasts
  "<Label> moved to Recently Deleted." A delete held when the app was closed keeps that toast when it comes back.
- After a delete of a kept kind, or a Remove photo, the toast says "Moved to Recently Deleted." and keeps Undo. Undo is
  unchanged: it takes back the held write before the API sees it.
- Against an API without `recently_deleted` in bootstrap, nothing changes: no row, and deletes say what they said before.
- Builds 61 to 75 never call these routes. Their deletes go to Recently Deleted too once this API is live, so a newer
  build can restore them.

## Release

1. Merge and deploy the API. Without 072 it deletes as before and bootstrap has no `recently_deleted`.
2. Take and verify a Neon restore point, then from `api/` against production:
   `BABY_API_ENABLED=true MIGRATION_072_RESTORE_POINT=<restore point> uv run python -m migrations.072_add_baby_recently_deleted`.
   It refuses in production without the restore point, and needs 069 applied first.
3. Check that a client-3 bootstrap has `recently_deleted: {"days": 30}`. From then on, deletes from every build are kept.
4. Ship the app build with the Recently Deleted screen.

## Rollback

For an application rollback, set `BABY_SHARED_PHOTO_HOLDS_ENABLED=false` and keep the compatible recovery,
move, sweep and cleanup code running. The flag stops new shared holds. Existing holds and ordinary deletes
still need that code. A protected Birth day photo can have a `snapshot.shared` entry with no
`cleanup_job_id`. Updating only the jobs referenced by the table would miss it.

Removing migration 072 is a separate operation. Before the first inventory, pause all Baby hold writers
and removers, including the sweep, and let in-flight transactions finish. The feature flag alone
cannot do this. While paused, durably record each held attachment ID, deadline and exact validated
`stored_prefix` in the restricted maintenance environment. Include `snapshot.shared` files with no job.
Stop if any prefix cannot be verified.

Keep new hold creation fenced through the rollback. Resume only the selected recovery, release and
cleanup operations below. If any allowed operation can create or change holds, require durable capture
of every new attachment and prefix in the same transaction before allowing it. Periodic scans miss
items created and released between scans. If these controls are unavailable, leave 072 in place and
continue normal recovery and cleanup with compatible code.

Choose one of the following approaches.

- **Preserve the original deadlines.** Keep recovery available and leave each `purge_after` and delayed job
  intact. Keep running `purge_due` through the last deadline. It calls `settle` in the same transaction
  that removes expired rows. For retired files in each snapshot’s shared list, this queues a cleanup check
  even when the hold had no job. Retry skipped rows after busy locks clear. A pass that returns zero
  can still leave locked holds.
- **Erase now, only with explicit authorization to end recovery early.** Pause other writes and drain
  in-flight requests. Use the current Delete now path for each unexpired item under the appropriate owner or parent.
  It preserves protections on surviving holds, then `release` advances queued jobs and calls `settle`
  for shared files. Run the normal sweep for expired rows. If any item cannot be released, retain the
  table and compatible workers until it expires. Never erase storage prefixes directly.

For either approach, stop new writes and drain outstanding transactions before the final check.
Verify `SELECT count(*) FROM baby_trash` returns zero. Investigate failed or unfinished cleanup work.
A completed job clears `storage_prefixes` and can have skipped a file still in use. Its status alone
cannot establish that the bytes are gone.

Reconcile every inventoried prefix while writes remain paused. Confirm any surviving live record or
active import using the same space and generation checks as `retained`. Leave those files intact.
For every other prefix, verify originals and derivatives with read-only storage calls, even if the job
has cleared its prefixes. Use the configured Baby bucket and the exact prefix with its trailing slash.
Check `GetBucketVersioning` before listing and keep the bucket configuration stable through verification.

- For `Enabled` or `Suspended`, use `ListObjectVersions`. Follow both the next key marker and next version
  ID marker through the final page. Require zero versions (including null versions) and zero delete
  markers across all pages. A delete marker can hide older bytes from a current-object listing.
- For a confirmed never-versioned bucket, use `ListObjectsV2` through the final continuation token.
  Require zero objects across all pages.

If any object, version or marker remains, a call fails, versioning is uncertain, pagination is incomplete
or the inventory has gaps, retain 072 and compatible cleanup, investigate and repeat verification.

Only after cleanup completes and writers can no longer create holds may you stop the sweep and run
migration 072’s `revert_migration`. Dropping the table ends recovery permanently.

Tests: `api/tests/test_baby_recently_deleted.py`. The four routes are also in `test_baby_privacy_matrix.py` (every role
and space) and `test_baby_family_legacy.py` (builds 32 and 61 to 75, flag on and off), each against a real kept item.

## Decisions

1. **Settled by Leon (Dec 11):** both parents see and can restore family deletions, including a caregiver's; personal
   items stay their owner's; caregivers see only their own milestone deletions and photos; diapers and events are not
   kept for now. Since baby-records-1 (#1241), their photos are, apart from them.
2. **Delete now (chosen here, per the recommendation):** any parent of the family; a caregiver only for their own
   milestone items with only their own photos.
3. **Leaving, removal and account deletion keep family deletions for the remaining parents (chosen here).** This follows
   the existing rule that a former member's family entries stay with the family (ROADMAP, "Leaving, deleting,
   un-sharing"). Before Leon's decision only the deleter could see an item, so the build purged it when they left.
   Leon can reverse this: purge on leave would erase family moments the other parent can now restore.

### Rolling out independent photo recovery

Deploy the API and cleanup worker with `BABY_SHARED_PHOTO_HOLDS_ENABLED=false` (the default).
While the switch is off, removing a photo from an entry keeps the previous behavior. For deletes under #1241,
the API checks for other live entries and queued or processing imports that will still need the photo. If any
remain, it refuses the entire delete with `409 recovery_unavailable`. This includes mixed selections.
An import cancelled by that same delete does not count. The API checks that every photo was accounted for
again before committing. The app offers Retry in Sync.

During this pause caregivers receive the same refusal on every otherwise permitted diaper or event delete,
including entries without photos. A different response would reveal hidden photos. Parent-only actions
still return 403. Caregiver deletes of feeds remain available: nursing feeds always, and bottle feeds while
077 viewer revisions are on (see "A caregiver's bottle feed" above). Before release, verify that the shared
hold writer is enabled for normal caregiver deletion and that a queued delete can be retried after a pause.

During the pause a parent and a caregiver get different answers for one bottle whose photo is also on another
live entry or a running import: the parent gets `409 recovery_unavailable`, the caregiver `204`. This is
intentional. The parent sees every photo, so the refusal discloses nothing, and refusing keeps the bottle and its
link to the photo whole until shared holds are on. Refusing the caregiver instead would tell them a hidden photo
exists. For a photo on another entry, their delete loses only the bottle's link to it, and the photo stays on
that entry; one only an import reads is held for the parents. The photo itself is never erased.

Enable creation only after all old cleanup workers have drained and restore permissions are verified.
When a record moves between spaces, a recoverable photo stays in its original space through expiry.
The moving record gets a copy. Records moving together during family creation share one copy.
Restoring or permanently deleting the original leaves the copy alone.

To stop creating new shared holds, set the flag back to false. Keep the compatible cleanup and recovery
code running. Reverting to a worker that ignores existing holds could permanently erase a recoverable image.

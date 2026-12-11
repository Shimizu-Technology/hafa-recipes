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
- **Unchanged (deleted at once, as today):** care logs (feeds, sleep, diapers, contractions, kicks, pumping, medicine,
  temperature, growth, custom), events and visits, saved posts and categories, lists and routines, babies, chats. A
  diaper or an event deleted with its photos or papers still loses them. Restoring those has side effects that a photo
  doesn't: running feeds, visit links let go on delete, a series and its reminders, imports and categories.
- `DELETE /attachments/{id}`, a draft upload's `release`, and the seven-day reclaim of unused uploads are unchanged.

## Data model (migration 072, additive)

One new table, `baby_trash`, not mapped into `BABY_TABLES`, so the startup schema check and older code ignore it:

| Column | |
|---|---|
| `id` | UUID |
| `space_id` | the space the entry or file was in; `ON DELETE CASCADE` |
| `generation` | that space's generation at the delete |
| `deleted_by` | who deleted it; `app_users ON DELETE CASCADE` |
| `kind` | `entry` or `file` |
| `record_id` | the entry (for a file, the entry it was taken off); `baby_records ON DELETE CASCADE` |
| `attachment_ids` | the files this delete put on hold |
| `snapshot` | an entry's `title`, `body`, `data`, `child_id`, `occurred_at`; a file's entry's `kind`, `child_id`, `occurred_at` |
| `cleanup_job_id` | the delayed cleanup job for its files; `ON DELETE SET NULL` |
| `deleted_at`, `purge_after` | `purge_after` is `deleted_at` + 30 days |

The record row is wiped exactly as today (`deleted_at` set; title, body, data and baby cleared) and the files go to
`state = "deleted"` exactly as today. Only the cleanup job is delayed: `cleanup_job(..., after=purge_after)`. The
content lives on in `baby_trash` alone.

This is the main privacy choice. Every existing read path (lists, search, `/changes`, export, Ask context and tools,
Today, widgets, caregiver views, stats, reminders) already treats a deleted row and a `deleted` file as gone, and
builds 61 to 75 see exactly what they see today. Nothing has to be re-audited, because no read path ever sees the kept
content. The only code that reads `baby_trash` is the four Recently Deleted routes below.

Code deployed before 072 runs keeps today's behavior (`to_regclass('public.baby_trash')` decides). A rollback of the
code leaves the table unread, and the delayed jobs still erase the files on time.

## Who sees it

- **Only the person who deleted it**, and only while they're an active member of that space at the same generation.
- In a family, a caregiver sees only their own deletions of kinds a caregiver may change (a milestone, a photo they took
  off one), and only the files they uploaded themselves. Restoring a milestone also puts back the parents' photos on it,
  which the caregiver still can't see.
- A parent who becomes a caregiver stops seeing their family deletions; they purge on schedule, and come back if they're
  made a parent again within the 30 days.
- **Leaving a family, or being removed:** what they deleted there is purged at once (the row goes, and its cleanup job
  is made due now). The family keeps nothing new: the entries were already gone for everyone.
- **Delete family:** the space is erased with everything in it, as today; its trash goes with it (cascade).
- **Account deletion (any Håfa app) and Erase Baby data:** every trash row the person deleted, in every space, is
  removed and its cleanup job made due now. Their personal space's trash also goes with the space.
- Another person's deletions in a family never show to anyone else. Whether parents should see each other's family
  deletions is an open question for Leon (below); the safe default is no.

## Restore

`POST /trash/{id}/restore`, client 3 only. The restorer must still be allowed to delete what they're restoring, by the
same checks as `DELETE /records`: an active member of the space at the same generation, a parent for a journal entry or
question, and never across spaces. A restore never moves anything into a space, so it can't put something into a space
the person has since lost.

- **An entry:** its row gets back its title, body, data and baby, `deleted_at` is cleared, `revision` goes up and the row
  is stamped with `touch()`, so every phone's `/changes` sends it again. Its baby is kept only if that baby is still
  readable from the entry's space, by the usual journal rule; otherwise it comes back with no baby, as after a baby's
  delete. A visit link (`event_id`) is kept only if that visit is still live in the same space. Each file comes back
  only if its row is still there in the same space: a file held by this delete returns to `ready`; one another entry
  kept is already `ready`; anything else is dropped from the list. The delayed cleanup job is cancelled under its row
  lock, so the worker can't claim it mid-restore.
- **A file:** it goes back on its entry if the entry is live in the same space and the restorer may change it (a
  caregiver only on a milestone, only their own photo). If the entry is in the restorer's own Recently Deleted, the
  entry comes back with it. Otherwise (the entry was deleted by someone else, is a kind that isn't kept, or moved to
  another space) a parent gets it back as a new moment in the file's space, dated as the entry was, with the entry's baby
  if that baby is still there, and with "Also show to caregivers" off. A caregiver gets 409 `entry_gone`.
- Past `purge_after`, or once its cleanup job has started, a restore answers 410.
- **Storage:** what's in Recently Deleted doesn't count toward the 250 MB file allowance (it's already `deleted`). A
  restore that would take the space past the allowance answers 429, and the app says to delete something first.

## Delete now and the purge

- `DELETE /trash/{id}` removes the row at once and makes its cleanup job due now.
- The import worker's tick also runs `purge_expired`, at most every 10 minutes, deleting rows past `purge_after` in
  batches. It touches no record or file: the files were already `deleted`, and their cleanup job came due at the same
  time. A restore and the purge race only on the trash row's lock, so it's idempotent and safe with the existing
  cleanup jobs, which still take each asset's lock before erasing.
- The Recently Deleted list hides anything past `purge_after` even before the sweep runs.

## Routes (client 3, family gate on, 404 otherwise)

- `GET /trash`: `{items, days}`. Each item: `id, kind, space_id, record_id, deleted_at, purge_after`, the entry's
  `kind, title, body, occurred_at, child_id` and its `moment` and `concern` flags, and `files: [{id, name, mime_type}]`
  (only files the reader may see).
- `GET /trash/{id}/files/{file_id}?size=thumb`: the file's bytes or 512px thumbnail, under the same media lock, while
  its cleanup job is still waiting. `Cache-Control: private, no-store`.
- `POST /trash/{id}/restore` with the item's own `X-Baby-Space` and its `X-Baby-Generation`: `{record}`, the restored entry as `record_response` gives it to this reader.
- `DELETE /trash/{id}`: 204.
- Bootstrap carries `recently_deleted: {days: 30}` only when the table exists and the family gate is on, so a phone shows
  the row only against an API that keeps deletions.

## App

- Photos & papers gets a **Recently Deleted** row at the very bottom of the grid, drawn from bootstrap, so it's there
  from the first draw and nothing moves (UI-07). It opens `app/recently-deleted.tsx`: a 3-across grid, newest first, of
  each item's first photo (or a words tile with the entry's title), with "N days left" under it. Tapping an item asks
  Restore or Delete now. Delete now is a destructive confirm: "Delete now? This can't be undone."
- The list and thumbnails are read on open and kept in memory only, through the album's photo cache rules.
- After a delete of a kept kind, or a Remove photo, the toast says "Moved to Recently Deleted." and keeps Undo. Undo is
  unchanged: it takes back the held write before the API sees it.
- Builds 61 to 75 never call these routes. Their deletes go to Recently Deleted too once this API is live, so a newer
  build can restore them.

## Release

1. Merge and deploy the API. Without 072 it deletes as before and bootstrap has no `recently_deleted`.
2. Take and verify a Neon restore point, then from `api/` against production:
   `BABY_API_ENABLED=true MIGRATION_072_RESTORE_POINT=<restore point> uv run python -m migrations.072_add_baby_recently_deleted`.
   It refuses in production without the restore point, and needs 069 applied first.
3. Check that a client-3 bootstrap has `recently_deleted: {"days": 30}`. From then on, deletes from every build are kept.
4. Ship the app build with the Recently Deleted screen.

Rollback: a code rollback leaves the table unread and the held files are still erased on time. `revert_migration` drops
the table; see its docstring to erase held files at once instead.

Tests: `api/tests/test_baby_recently_deleted.py`.

## Open questions for Leon

1. Should the other parent see what a parent deleted from the family (it was theirs to see before)? Default: no, only
   the person who deleted it.
2. When a caregiver deletes a milestone with the parents' photos on it, should those photos show in a parent's Recently
   Deleted? Default: no (follows question 1); the caregiver can restore it.
3. Should diapers and events deleted with photos or papers also go to Recently Deleted? Default: no for now.

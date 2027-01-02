# Håfa Baby

Owner: Leon. Primary user: Kami. Implementation authorized October 20, 2026.
Baseline: `cabe9fe` on shared API main; Recipes and Workouts remain compatible.
Left out on purpose: [DELIBERATE-EXCLUSIONS](./DELIBERATE-EXCLUSIONS.md).

## Complete first release

A private personal pregnancy/baby companion: capture and retrieve saved advice;
write a journal with photos/documents; log feeding, sleep and diapers; manage
checklists, chosen routines and reminders; ask grounded general/focused questions.
The stages are construction order, not permission to omit agreed features.

One stable application user owns their account. A child is a profile, not a login.
No household setup is required to start: each person has a private personal space,
and a family space appears only when someone invites another person. No
cross-product private context is implicit. Public feeds, billing and wearables are
outside this release. Support multiple child profiles without making setup
complicated. See "Family, tracker and calendar contracts" below.

## Experience brief

Calm, warm and contemporary. Legible typography, "Sand & Cocoa" warm neutrals
(sand and nude grounds, cocoa actions, a soft clay accent; chosen by Kami),
clear contrast, comfortable one-handed targets, useful empty states, and plain
language. Bottom bar: Today · Tracker · + · Saved · Ask, opening on Today. Today
answers "where are we right now" and holds one-tap logging. Tracker holds Day,
Calendar and Stats. Saved holds an uncategorized inbox, all posts and user-created
categories. Journal is a pushed screen for the person's own writing, shared with
the family by default (see sharing defaults below). Ask knows what the person can see. Every log takes at most two taps from
opening, with no Save button and no trip back. Today links to pushed Lists &
routines with Back. The profile button opens settings and profiles. A focused Ask from an entry
stays in its stack with Back; notification links retain their owner/generation
checks and land on a routine or the pushed routines list. Global Add follows the current task. Bulk category selection preserves
membership on other devices and offers Undo. Source details lead with concise
attributed takeaways and explicit source-supported steps; original text, evidence
and processing details remain available on demand. Journal Save stays docked above
the keyboard; opening an empty editor does not leave an unfinished draft. Preserve drafts, return paths
and search context. Editing with the keyboard open must remain comfortable.
Light/dark, large text, VoiceOver and reduced motion are acceptance dimensions.
Use native date controls and nonblocking confirmations. Motion cannot delay entry.
Shared daily controls scale to 0.97 with a slight fade (120ms in / 160ms out,
strong ease-out, native driver); Reduce Motion uses opacity only. Primary text
scales without a cap, drops fixed line heights above 1.3×, and remeasures when
Dynamic Type changes while open. Rows/chips wrap. Routine sync occupies one
quiet line; failures expand into review actions. The floating Add has reserved
space above the tab bar so it cannot cover content.

## Information boundaries

Keep imported source claims, caregiver observations and clinician-entered
instructions distinct. Importing never activates a medical schedule. Retain
original sources and evidence; missing details stay missing. AI proposes editable
changes, cites actual authorized records, and never treats source text as system
instructions. Provider processing requires explicit revocable consent. Automatic processing of
new shares is a separate opt-in, off by default and gated by both permissions.
Sharing saves every original before import admission; existing import and spending
limits can defer processing without refusing the original. Revocation retires
queued and deferred automatic work, even if permission is later re-enabled.
Native sharing uses a Baby-only expiring capability bound to the stable owner,
installation and generation. Sign-out and erasure clear native authority and
captures before cleanup. Captures made before an owner is established are kept
unassigned rather than attached to a later account. Existing
Recipes/Workouts data are not sent to Baby AI.

**Ask and the Birth day timeline (Leon, Dec 20).** A parent's Ask can read Birth day
entries (checking in, the epidural, hospital checks, recovery notes), which it never
read before. It reads them only for a question about labor, the birth or recovery, and
only for the child that question is about (`ask_labor.py`, used by both Ask paths, the
history replay and the recheck before an answer is saved). It sees what the app shows
that parent: shared steps reach every parent in the family, a private check reaches only
its author's Ask, and a caregiver's Ask reads none. Recovered private photos, a step with
no child, and her weight at a check stay out. The journal tool still leaves these entries
out, Ask can't open a chat on one, and it never suggests one.

**Ask answers first (Leon, Dec 27).** Ask kept refusing ordinary questions ("Is she eating
enough?"), so it now answers them: it compares the logs with the usual range for the baby's
age, says whether that looks on track, low or high, and says what a symptom most likely is.
What a question asks for blocks nothing, and word patterns no longer replace an answer. What
still stops one:
- A real emergency, suspected poisoning or thoughts of harm gets the fixed 911, Poison
  Control or 988 reply at once.
- "Call the doctor now" signs keep that line, above the answer instead of in place of it.
- Each answer gets one model check for a medicine amount with no source, waving off a danger
  sign, or dangerous advice. A flagged answer is written again once and rechecked; a second
  miss gets a short plain line.
- Nothing may reassure about a baby moving less before birth.

Any question about her own baby reads the logs and growth. Ask also gets birth weight and the usual
bottle size as numbers, and may say what a birth-day check means.

"Call your baby's doctor now" is meant to go above an answer only for a sign she describes or a serious one
in the logs, not for "Is she eating enough?" by itself. In real-model runs on made-up data that question
still got it about 1 time in 8 with only 4 wet diapers logged. "She" with nobody named is the baby. Milk
supply and "should I be worried?" read the logs, and what her doctor said is looked up in the journal first.

This is for the private family build (`health_release_allowed`). Before a public release,
revisit the wording, sources and disclaimers with a clinician. Phones too old to send
`ask_v2` keep the earlier refusals.

**Organize everything waiting.** Saved shows one card when posts are `saved` (never processed, because automatic organizing was off) or `failed`. One tap, after the usual AI consent, reads them all through the ordinary `POST /imports` with `record_id`, the same request as "Read with AI". The phone hands the outbox at most three at a time, leaving room in the API's five-waiting limit for new shares, and keeps the run in device state (`organizeRun`) so it continues after a relaunch. A refusal for the daily allowance or AI spending window stops the run and leaves the rest saved for tomorrow; a full queue waits two minutes; a post refused for itself is counted as needing a look. No new endpoint, flag or migration.

## API contract

Prefix `/api/v1/baby`; existing Clerk bearer auth resolves stable AppUser ID.
All data queries and attachments enforce owner plus active product generation.
Responses are JSON. Errors use HTTP status plus safe `detail` text. No private
content in telemetry. UUID IDs, ISO timestamps with offsets, bounded payloads.

- `GET /bootstrap`: read-only `{profile, children, generation, ai_available}`.
  Profile: `{display_name, timezone, ai_consent}`. `POST /bootstrap` initializes
  first use idempotently. A deleted space remains inactive until explicit
  `POST /enroll` with its current generation; reading never reactivates it.
- `PATCH /profile`: same profile fields; explicit AI consent.
- `GET /children`: `{items}`; `POST /children`; `PATCH /children/{id}`;
  `DELETE /children/{id}`. Child fields: `id,name,birth_date?,due_date?,details,revision`.
  `details` holds optional setup answers (`sex,weight_at_birth_g,length_at_birth_cm,weeks_at_birth,feeding,tracking`). A PATCH changes only the keys it sends; null clears one, and leaving `details` out keeps them all. Needs migration 059.
  Updates and deletion require the current revision; stale requests return 409.
  Deletion removes the profile and detaches its records, queued imports and
  conversations, preserving their content and attachment links with `child_id: null`.
  These records remain visible without a child filter and are excluded when
  filtering for a specific child.
- `GET /records?kind=&child_id=&q=&limit=30&offset=0`: `{items,total,has_more}`.
  Optional `occurred_from` and `occurred_to` (with `/search` too) filter `occurred_at`:
  offset-required timestamps, from inclusive and to exclusive. Encode `+` in a query.
  Optional repeated `kinds=journal&kinds=question` filters up to every valid kind
  before pagination; do not combine `kind` and `kinds`. Child filters are exact
  by default; `include_general=true` explicitly includes unassigned records too.
  Optional `collection_id=<UUID>` validates a live same-owner/generation collection
  and returns only its live source members. Kind defaults to `source` for this
  filter; explicit non-source kind/kinds are rejected. Optional `topic=<1..80 chars>`
  matches an exact source topic. Collection/topic/search/child filters compose in
  SQL before totals and pagination; no frontend cache or individual member reads
  are required. Missing, foreign, deleted or wrong-kind collection IDs return 404.
  These filters are also accepted by `/search`; omitted filters keep existing behavior.
  `GET /records/{id}`, `POST /records`, `PATCH /records/{id}`,
  `DELETE /records/{id}?revision=N`.
- Record shape: `{id,kind,title,body,child_id,occurred_at,data,revision,created_at,
  updated_at}`. Kinds: `source,journal,feeding,sleep,diaper,routine,question,collection`,
  plus `event,contraction,kick_session,pumping,medicine,temperature,growth,milestone,custom`.
  Only requests with `X-Baby-Client: 2` see or write those nine: any other request gets the
  first eight on list, search, record and export, 404 for a newer record, and 422 on create.
  Creating one also needs `BABY_NEW_KINDS_ENABLED`, set after migration 055; until then
  the create returns a retryable 503.
  `spit_up` follows the same rules and also waits for migration 079, read from the constraint itself.
  Its data is `{type:spit_up|vomit,size:small|half|most,feed_id?,bile?,blood?,attachment_ids?}`. It needs
  a born child, and `feed_id` is a live feed of that child in the same space (422 otherwise). Deleting the feed later
  leaves the entry and its link as they are. A PATCH's `data` replaces the rest but keeps photos it leaves out, which are
  the parents' alone, as a diaper's are. `/care/stats` and each of its days count them in
  `spit_ups:{count,vomits,most,flagged}` (`flagged` is bile or blood), never taken off what was fed. `/care/summary` has
  no such key.
  Creation accepts caller-generated `id` for durable retry; conflicting replay
  must not overwrite. PATCH requires `revision`; stale edits return 409.
- `data` is validated per kind: source `{url?,topics:[],source_text?,summary?,
  evidence:[],status?,attachment_ids?:[]}`. Source status is
  `saved|queued|processing|ready|incomplete|failed|cancelled` (or absent/null).
  `saved` means the original is stored without processing; `ready` means
  processing finished. Saving or editing a source never starts an import or AI
  call; explicit `POST /imports` is separate. Feeding
  `{method:breast|bottle|other,amount?,unit?:ml|oz,
  side?:left|right|both,duration_minutes?,state?:running|finished|unknown_end,
  actions?:[{id,action:start|switch|finish,at,side?:left|right}],end_at?,
  contents?:breast_milk|formula,made?:{amount,unit},from_bottle?}`; sleep `{end_at?}`; diaper
  `{type:wet|dirty|both|dry,color?:black|green|yellow|brown|red|white}`; event
  `{timezone,end?,all_day?,category?,location?,attendees?:[],
  recurrence?:{frequency:daily|weekly|monthly|yearly,interval?,until?:date},
  exceptions?:[{original_start,cancelled|overrides}],attachment_ids?:[]}`; contraction
  `{end_at?}`; kick_session `{end_at?,count?}`; pumping `{end_at?,side?,amount?,unit?,
  duration_minutes?}`; medicine `{name,dose?}`; temperature `{value,unit:c|f,
  method?:armpit|rectal|oral|ear|forehead|other}`; growth `{weight?,weight_unit?:kg|lb,
  length?,length_unit?:cm|in,head?,head_unit?:cm|in,event_id?}` with at least one
  measurement, and `event_id` linking it to the well visit it was taken at (#978);
  milestone `{milestone_id?,attachment_ids?:[],caregivers?}` (no `milestone_id` is a first the family names, such as "First bath", going by its title; #988); custom `{label?,value?,unit?}`.
  PATCH keeps the feeding and diaper additions when a client omits them; only an explicit
  null clears one, and `actions` only change through `feed-action`, `session_actions` only
  through `session-action`. Changing `side` or
  `duration_minutes` by hand on a feed with actions makes it a plain finished entry, and
  changing `occurred_at` moves its start action. `contents` applies to bottles, `color` to poo, and `state`, `actions`
  and `end_at` to breastfeeds; a change of method or type drops what no longer applies;
  `made` (a new formula bottle's size) and `from_bottle` (the feed whose leftover this was)
  apply to formula bottles only, one or the other, and an edit that omits them keeps them.
  A new or changed `from_bottle` must name a live formula bottle of the same baby, in the
  same space, that isn't the feed itself or a leftover (422); an unchanged one isn't
  rechecked. Deleting a bottle, giving it or its leftover to another baby, or a move that
  leaves the bottle behind drops the link and keeps the feed. Sizes are at most 1000 mL or
  34 oz. `amount` stays what she drank, so totals, Stats and Ask never count what was made. The
  family's usual bottle is the baby's `details.bottle {amount,unit}` (Bottle good for, Dec 19);
  routine `{routine_type:checklist|schedule,
  items:[{id,label,done}],reminder_at?,timezone?,repeat?:none|daily|weekly,
  enabled?:boolean}`; journal/question `{attachment_ids?:[],
  provenance?:caregiver_observation|clinician_instruction}`; journal also `{concern?,moment?,caregivers?}` (a
  `moment` is a good moment, a photo and a line, and is never also a `concern`; `caregivers` is set only on a moment;
  a question takes neither `moment` nor `caregivers`; #988); collection
  `{record_ids:[]}`. Plain body is always editable and never silently discarded.
- Sources may carry `relevance` `{stage?:pregnancy|postpartum|baby,
  pregnancy_week_min?,pregnancy_week_max?,baby_age_min_weeks?,
  baby_age_max_weeks?,baby_age_unit?,quote?,origin:source|user}`, set only when
  the source states timing (its quote must appear as whole words in what was
  read and state every bound) and editable by the user, and `suggested_category`
  `{name,collection_id?,confidence,status:pending|accepted|dismissed}`. Only
  extraction writes `origin:source`; app-set timing is `origin:user` without a
  quote, and clearing stored timing keeps an empty `{origin:user}` marker so
  reprocessing cannot restore it. A suggestion never files a source; the user
  accepts or dismisses it with `POST /records/{id}/suggested-category` or
  `POST /suggested-categories` (bulk). PATCH keeps either field when a client
  omits it.
- `GET /records?timing=now|upcoming` filters sources by the current pregnancy
  week (completed weeks from a child's due date; the ongoing pregnancy wins over
  born siblings, and a due date past 44w6d without a birth date asks for one) or
  baby age (from birth date), or by an explicit `pregnancy_week`/`baby_age_weeks`;
  `within_weeks` is for `upcoming` only; `stage=` filters by stated stage.
- `GET /care/summary?from=&to=&child_id=`: inclusive dates in the profile time zone, up to
  92 days. Without `child_id`, the logs that have no child. Returns the stats service's totals
  and `days:[{date,partial,feeding,diapers,sleep,dots:[feeding|diaper|sleep]}]`. Days
  after today are left out, and a wholly future range has no days.
- `GET /search?q=&kind=&child_id=&limit=30`: same record list envelope. Search
  covers source text, title, body, summaries and topics, not only recent records.
- `POST /imports`: `{id,url?,text?,attachment_ids?:[],child_id?,topics?:[]}`;
  returns `{id,status,record_id?,error?}`. `GET /imports/{id}`;
  `POST /imports/{id}/retry`, `POST /imports/{id}/cancel`. Persist before processing;
  retries/restarts cannot duplicate sources. Failed acquisitions preserve source.
- `POST /attachments` multipart `file`: private bounded upload, metadata
  `{id,name,mime_type,size}`; `GET /attachments/{id}` authorized bytes;
  `DELETE /attachments/{id}`. Files supported: images, PDF, allowed audio/video.
  Videos of any length go straight to storage instead: see "Video clips".
- `POST /chat`: `{conversation_id?,message,scope?:all|library|journal|care,
  record_id?,child_id?}` -> `{conversation_id,message,citations:[{id,title,excerpt}],
  proposal?:{kind,title,body,data}}`. Explicit consent; source-filtered retrieval;
  responses must admit missing evidence. With a baby selected, legacy Ask also
  retrieves visible general notes, saved references and events. Broad recaps
  include unassigned care entries without assigning them to that baby; specific
  care questions retain baby-only logs. Name filtering cannot widen the care-log
  scope; maternal questions retain permitted general writing as well as maternal logs.
  Scope, consent, deletion and family revocation checks still apply. Partner
  private journals remain excluded. App guidance, family identity summaries,
  expanded calendar occurrences and unsynced-entry disclosure remain follow-up
  work; this retrieval correction does not enable Ask V2.
  `GET /conversations` and
  `GET /conversations/{id}` restore private history. A proposal is only applied
  through ordinary reviewed record creation, never a hidden AI write.
- `GET /export`: portable owner data including sources/journal/care/routines.
  `DELETE /data?generation=N`: product-only deletion; generation tombstone fences
  stale offline writes/imports. All writes send `X-Baby-Generation` after bootstrap.

Details may be tightened together, never changed independently in API/client.

**Care contacts.** `PATCH /profile/contacts` keeps her doctor and where she plans to deliver in `baby_memberships.profile`; `details.doctor` on a child keeps the baby's doctor, so it goes with the baby and everyone in the family reads it. Each is a name and a phone number, with what a copied number brings along cleaned up the same way by the app and the API. Bootstrap always carries `contacts`, which is how a phone knows the API keeps them, and the fields stay hidden until then. Her own are stored in `baby_memberships.profile` under `contacts`, and they're in `SERVER_PROFILE_FIELDS`, so they're never in the `profile` a phone reads and echoes back. Since #875 a contact also has an optional `after_hours_phone` (`phone` stays the office number), and an active parent of an active family (Baby data not erased, place active, role parent, family active: `active_parent` in `contacts.py`) reads and writes the family's record instead: `baby_spaces.contacts` with `contacts_revision` and `contacts_epoch` (migration 069, which needs #892's 068; unmapped; `contacts.py` checks it has run). That check is part of the one SQL statement that reads the contacts (`FAMILY`, for bootstrap, export and both saves), so a leave or erase can't land between a check and the read; a save runs it again after `access_for` has locked the person and the family, which a leave or erase locks first too. `contacts_epoch` is a random UUID every space has from the moment 069 runs (`DEFAULT gen_random_uuid()`, built into PostgreSQL 13 and later), and keeps: a revert and second run of 069 start the revisions over and give every space a new epoch, so a revision 0 or 2 from before can't pass for a new revision 0 or 2. Bootstrap's `care_contacts` names it at revision 0 too. `PATCH /care-contacts` sends only the fields that changed with `expected_epoch` (always sent; null for her own record) and `expected_revision`, under the row's lock, and a stale epoch or revision gets 409 `contacts_changed` with what's saved now. Her own record has no epoch. Builds before #875 show bootstrap's `contacts`, which is her own profile copy, and send it back whole to `PATCH /profile/contacts`: only the name or office number that differs from that copy is applied to the same record, then to the copy, and after-hours is never touched. A newer build saves there only a draft typed against an API without `/care-contacts`, and names the record it was typed for in `X-Baby-Contacts-Destination`, since the API may have rolled forward under its cached state: `personal` writes only her own profile copy, never a family's record, a family's id that isn't the family she's an active parent of now gets 409 `contacts_changed`, and one that is writes only that family's record, never her profile copy. Builds 47 and 49 send no header and keep the behavior above. A newer build's save to a family's record never writes a profile copy; only a `personal` save writes her own. A family still at revision 0 shows its parents' own saves (each contact from whoever changed their profile last, then the lowest user id) until the first save writes that seed once; that save sends back the `seed` it was shown and gets 409 if the seed has changed since. Caregivers, people who left, and anyone before 069 or with families off have only their own. Bootstrap's `care_contacts` (`space_id`, `epoch`, `revision`, `shared`, `contacts`, and `seed` at revision 0) is what a newer build shows and saves against; without it the phone offers no after-hours box and saves the older way. A draft records where it was typed for when typing starts (the family's or her own record, its epoch and revision, or her own the older way), and `contactRoute` in `lib/contacts.ts` is the one place that decides how Save sends it: only to that record, by the way it was typed for. A personal draft is never saved into a family's record that appeared since, nor a family's into her own or another family's; it waits on the phone with a notice. A draft typed the older way, once her own record is at `/care-contacts`, moves onto it and is sent on her next Save, after she's seen the newest numbers. Her export holds her own profile copy, plus `family_contacts` while she's an active parent there, from any build, and her data's removal takes her own; the family's stay with the family. No request to a model carries a number, her own doctor or the delivery place. The one thing a parent's Ask reads from all this is the baby's doctor's name (Leon, Dec 20), with any digits typed into the name taken out. A caregiver sees that name in the app, but their Ask reads nothing from the family, so it isn't sent for them. The Ask context and tools name the child fields they send (`ASK_DETAILS` and `doctor_name` in `ask_profile.py`: sex, time and length at birth, weeks at birth and feeding; for birth weight and usual bottle only where they are in the app, never the number, so the dose filter needs no exception; and never the rest of `doctor` or the parents-only `hospital`), and `test_baby_contacts.py` checks that at the HTTP layer.

**People to call (#905).** The same record also keeps the family's people to call: an ordered list (`entries`: at most 8 a parent added, plus the up to 4 role entries below) of a name, a number (either may be missing, not both), a short "when to call" note and whether Help shows a call button, plus `call_sheet`, the ids the contraction call sheet shows, in its own order. It's stored in the same `contacts` JSONB, under `people` (a dict, since `Profile.contacts` is `dict[str, dict]` in this release and the ones before it), beside the doctor and delivery keys, so there's no migration. Bootstrap's and the save's `care_contacts` carry `people` beside `contacts`. A record nobody has saved a list to keeps its stored shape, and shows a list made from its doctor and delivery (`made` in `contacts.py`): the doctor's office number (id `doctor`), its after-hours number (`doctor-after-hours`), the delivery place (`delivery`) and its after-hours number (`delivery-after-hours`), each with starter words and a call button if it has a number (a name alone is listed as text), the call sheet starting with the doctor's two, or the delivery's if there's no doctor. Those four entries hold a `role`. `PATCH /care-contacts` with `people` replaces the list whole, against the same epoch, revision and seed checks (409 `contacts_changed` with the newest list), and never with a contact in the same body. It's refused (422) with more than 8 entries that hold no role, or with someone new who has neither a name nor a number; an entry already on the list may come back empty. The API keeps roles with the ids that had them, never takes one from a phone, and writes the doctor and delivery from the role entries: `doctor` is the office entry's name (or the after-hours entry's) and number plus the after-hours entry's number, and the same for delivery. A role nobody holds any more leaves that field empty; it isn't handed to another entry. A save of the doctor or delivery from builds 47 to 51 (either route) is made in those entries by field intent: a number in its own entry (created at the end, off the call sheet, if nobody holds the role), the name in the office entry (or the after-hours one if there's none) and in the after-hours one too while it had the same name. The older name is the office entry's even when it's been cleared; the after-hours entry's name stands in only when there's no office entry. Builds 50 and 51 clearing a contact whole (`doctor: null`) clear both its entries' names and numbers, and the reply then has no doctor. An older build never removes an entry: clearing a number or name clears only that field, and the entry keeps its id, note and place on the call sheet, showing as text until it has a number again. Since an older save or a seed only ever adds a role nobody holds, neither can take the list past 8 plus 4. At revision 0 a family shows the list of the first parent (in seed order) who saved one, which has the say on any contact it has an entry for, even an emptied one; the others' fill only a contact it has no entry for. A role entry whose own id is already taken gets the role's id marked legacy and numbered (`doctor-legacy`, then `doctor-legacy-2`), never a random one, so every read of the seed hashes the same. Help shows 911 and the fixed lines first, then everyone on the list in order, with their note and a call button only where she said so and there's a number, then the babies' doctors. The contraction call sheet shows only the chosen people, in that order, and the labor card no longer repeats a number. The fever call stays the baby's own doctor (`feverCallNumber`, now in `lib/contacts.ts`). A phone edits the list in Your details (`PeopleDraft`, kept on the phone with the record and list it started from, and saved only there by `contactRoute`); on a 409 her changes are laid over the newest list (`mergedPeople`: her additions and removals win, for someone she edited only the fields she changed win over their newest entry, a removal the other phone has since edited comes back, someone the other phone removed stays removed unless she changed their name or number, her order wins only if she changed it, and her call-sheet additions and removals are made on their call sheet), shown, and sent on her next Save. Save checks only the people she changed: someone new, or whose name or number she touched, needs one of them, while an entry an older build emptied can still have its note or call preference changed (it's sent with the call button off) and never blocks anything else. A list draft is shown or saved only while it's for the record she saves to now (`draftHere`).

**One place for people to call (#913).** People to call has its own screen (`app/people.tsx`, the same `PeopleToCall` editor and save as above), opened from Edit at the top of Help and from a Settings row under Help; neither shows for a caregiver with nobody listed or an API without a list. Help shows 911, then the list in order with Edit, then 988, the hotline and the rest. The same screen has a Baby's doctor section, one card (name and office phone) per baby she can change, written to the baby's own `details.doctor` through the child update (only that key, against the baby's revision); it's the only place that writes it now, and a caregiver doesn't get it. Only the boxes she typed in are sent, over the newest saved values for the rest, so a name-only edit never sends back an older number; a box another phone changed since she started typing shows that newer value beside hers, and nothing is sent until she keeps hers or takes theirs. A 409 reads the baby again, with Save held until that copy is in (or a short note to try again if it can't load), and her boxes stay. The boxes are still while Save is under way. A save's answer replaces the baby on the phone only while it's the same baby in the same space and generation, and newer than what's held, so a refresh that brought a later revision first stays. Opened for one baby's doctor (`/people?doctor=<id>`), the section comes first, with that baby's card first and the others after. The baby's doctor stays on the baby, so the fever alert (`feverCallNumber`, unchanged: that doctor or Open Help, never the list), caregiver Help and the doctor summary read it as before; the API keeps no after-hours number for it (#893). Your details holds her name and time zone only. The doctor and delivery boxes, and the baby profile's Baby's doctor boxes, are gone; what's saved there is never touched, and a child draft an older build kept with those boxes touched has them dropped on restore and from a lost create's retry, so a rename can't clear or overwrite the doctor. A doctor or delivery draft an older build kept stays on the phone unsent. Help's quiet line asks for a born baby's doctor until one with a dialable number is on the baby, and opens that baby's card. This week's "Choose your baby's doctor" is done on the same rule and opens the same card; its delivery to-do is done once the list has the delivery place's entry by name (no number needed). Help is the word in a pill (`HelpButton`), the medkit circle from fontScale 1.5, and the circle at every size on Ask's headers, where three pills and the initials don't fit an SE.

**A family's contacts on the phone.** The phone holds a family's contacts (bootstrap's `care_contacts` naming it, a list draft, an older-style contacts draft) only while she's an active parent there by its bootstrap, the way the API decides it (`mayHold` in `lib/contacts.ts`, mirroring `active_parent`): her Baby membership active (bootstrap's `active` is `true`, so after an older build's erase a parent's place still listed counts for nothing) and her place in that family a parent's (bootstrap lists only active places in active spaces), and for a draft, the same family generation it was typed in. Every draft destination records the family's `space_generation`; a family erased and begun again under the same id is another family, so its drafts are purged (and `fencedState` purges a retired generation's contacts at the merge). A draft kept by a build before this one has no generation and is checked by id alone. Bootstraps are merged in the order they were sent: each is numbered as it's sent (`api.bootstrapOrder`), an answer landing after a later-sent one's is stopped, so is one naming a space at an `access_version` below one already seen at that generation, and the merge itself skips an answer older than the one already merged, so an older parent grant can't land over a newer caregiver one. A `/changes` removal fences every bootstrap sent before it (`api.fenceBootstraps`): their answers are stopped, and a merge already under way skips them, so an answer from before the removal can't restore the family or its contacts. A family this phone left keeps its last generation (`leftFamilies`) after it's taken out of `bootstrap.spaces`, so if it comes back at another generation, what was queued for the old one retires instead of being retried. A save's or a 409's answer is written only over the same record at the same epoch and at least the revision this phone holds; a new epoch or another record only comes in with a fresher bootstrap. Two rules keep it so. One purge, `purgeFamilyContacts`, removes all three for a family; it runs from `withoutFamily` (leaving, or `/changes` naming a removed family, which also drops that family from `bootstrap.spaces`), after every bootstrap merge for anything she's no longer an active parent of whatever the family id (`purgeEndedFamilies`: made a caregiver there, removed, the family gone), and when Your details or People to call opens; erasing and switching accounts drop every draft through the generation fence. And one write gate: every write of those to the phone (`withCareContacts`, `withPeopleDraft`, `withContactDraft`, and so every save, 409, settle and rebase) checks, inside the commit against the state then, that she may hold that family's, and drops it otherwise, so a save or 409 answering after a purge, or a screen still open, can't bring anything back. Since #905 a family draft is no longer kept once she leaves that family or another replaces it. While she's still a parent there (a 069 revert, an API rollback), it waits: a list draft whose save gets a 409 naming her own record, or whose bootstrap now names her own record, is kept on the phone but neither shown nor sent there, and is dropped only once `mayHold` fails for its family. Builds without the list keep the doctor and delivery boxes. Since #913 a doctor or delivery draft kept from one of them stays on a newer build's phone, unshown and unsent.

**Hospital bag.** `/hospital-bag` is an ordinary checklist routine (no reminder) started from an editable starter list, grouped For you, For baby, For your partner, and Papers & phone. The section rides in each item's id (`bag:<section>:<key>`), since the API allows only `id,label,done` on an item; a line added in the plain routine editor shows under "Also packing". It is shared with the family like any list, so a partner or caregiver can tick things off. Today shows it from week 28 of a pregnancy, and Lists & routines always lists it. The starter content avoids medical claims and says the hospital's own list wins; Kami signs off on it.

**This week and Day N on Today.** From week 28 to 42, Today shows "This week" under the week's facts: one or two sourced lines on what to expect (visit cadence and the group B strep check from MedlinePlus, rear-facing car seats from AAP) and three or four practical to-dos that open the hospital bag, a new doctor question, the baby's doctor or the delivery place, marked done when the app already has them. For days 1 to 14 after the birth (day 1 is the birth day, as AAP counts), "Day N" shows what most babies do around then (AAP HealthyChildren's diaper and nursing ranges, and the 48-hour first checkup) and CDC's signs to talk to the baby's doctor. Per Leon's Nov 15 decision these reassurance lines replace the earlier C2 cut: they are typical ranges shown on their own card, never set against her counts or coloured as a verdict. Either card hides from its own Hide link (with Undo) and comes back in What shows; the choice is kept on this phone in `hiddenToday`. No API change.

## Family, tracker and calendar contracts

Decided November 4, 2026 with Leon and Kami. These extend the API contract above
and win where the two differ. Details may be tightened together, never changed
independently in API and client.

Optional visit metadata is defined by `EventData` in `api/app/domains/baby/schemas.py`: `clinician_age`, `doctor`, `due_date_snapshot`, `results`, `result_status`, `follow_up`, `provider_default`, `provider_default_at`, `medical_visit`, `just_me`, and `paste_origin`. Journal also accepts `paste_origin` (verbatim text, source start/end offsets, original marker). Bootstrap advertises `visit_import_available` before attributed imports can be confirmed.

### 1 The core rule: two kinds of space

Everyone has one **personal space**. A **family space** is separate and is created the first time someone invites another person. **Private means "stored in your personal space."** There's no visibility flag to filter on.

- Access has one rule: you can read a row if its `space_id` is a space you're an active member of (caregivers also get a kind filter).
- **Moments and milestone photos (#988):** a moment (journal `moment`) starts shared with the parents, like a health concern. One saved before a family exists goes to the family when it's created, listed with saved posts and categories so she can untick it. A caregiver never sees a diaper's photos, and sees a milestone's photos, or a moment at all, only when a parent ticks "Also show to caregivers" on that entry (`data.caregivers`, off unless set). A caregiver can't change or delete a moment shown to them, and can add only their own photos to a milestone, never sees the parents' there unless shown, and can't change that choice. Changing it bumps the family's `access_version`, so a caregiver's phone reads the family again and drops what it no longer sees.
- **Shared by default, stored in the family space when one exists:** baby profiles, care logs, contractions, kicks, events, milestones, doctor questions, lists, saved posts and categories.
- **Personal by default:** journal entries and reviewed pregnancy-note imports (including the original note); sharing each imported item is explicit. **Always personal:** Ask chats.
- Caregivers can see visit calendar details, but not visit notes, results, follow-up, clinic pregnancy weeks or original pasted words; the API and Ask context enforce this.
- Visit privacy survives category changes and series edits.
- Only the contributor may remove original pasted words, including on shared moments.
- Pregnancy-week estimates/snapshots apply only before the child’s birth date.
- Prenatal imports target an expecting child and ask which one only when more than one is available. Selected visits require an expecting profile; moments can be saved without one.
- Private pasted visits stay personal when a family is first created.
- The API advertises import support before confirmation; queued attributed writes wait through an API rollback. If a save races a rollback and returns 422, the client rechecks support: unavailable imports retry automatically, while validation errors on a supporting service still require review. Selected visits must match the chosen pregnancy’s personal/family destination; the review blocks mismatches without changing sharing. Editing a personal event cannot remove its existing private status.
- The per-item toggle "Family / Just me" (saved posts, categories, and one journal entry at a time) **moves the row** with one function, `move_record()`. A journal entry its writer shares is a family row like any other: every parent can read it, and each parent's Ask can use it. Un-sharing moves it back. Only the writer can share or un-share a journal entry.
- **Sharing defaults (#989, Leon Dec 8):** everything a parent writes (journal entries, health concerns, moments, doctor questions, saved posts and events) starts shared with the family ("Family"), and each new entry shows its own Family / Just me choice on the write screen. Each parent can change where their own new entries start in Settings → Sharing ("New entries start as"), stored per account as `profile.new_entries_shared` (default true, no migration). It changes only the starting choice: saved entries keep their sharing, "Also show to caregivers" stays off by default, and a draft from before the family still starts private. An entry for a baby who's only hers starts Just me, and a new Just me event drops a family baby rather than be moved to the family with it. Posts shared in from another app follow the same setting (the stock share sheet too), and choosing Just me stops every family share credential of hers, on every phone. **Categories are the exception:** a new category goes in the space of the post it's made for (same-space references only), not where the setting says. The choice is settled once on the draft when Edit opens or the family appears, and that's what the page shows and what Save sends, whatever a later bootstrap says. A queued Just me post, event, question or journal entry whose baby moved to the family stops for review in Sync, without the baby, rather than follow it there.
- **The join notice, version 3 (#1001, Leon Dec 9):** the words the API sends for an invite (`DISCLOSURES` in `invites.py`) now say a parent's new entries start shared with the family, that each parent can change that in Settings → Sharing → "New entries start as", that any note, post, question or event can be marked Just me when it's written (care logs follow the baby and have no such choice), and that Just me stays private. Version 2 said the joiner's own journal stays private, which stopped being true with #989 (build 62). A build asks for its words with `?disclosure_version=3` on the preview and on `POST /family/invites`, a query an older API ignores, so the body stays valid there; Accept takes 1, 2 or 3 in the body, and the app sends back the version its preview showed. Builds 61 to 66 don't ask, so they still get version 2's words, including 62 to 66, which already start entries shared. Create family shows the same words above "Share and get a code" (`familyNotice` in `lib/family.ts`, pinned to `DISCLOSURES[3]` by an API test), so what's recorded for the creator is what she saw; a later invite from an existing family records nothing. `family_disclosures` records the version each person was shown (1 counts as 2), and it's a record, never a gate: nobody who accepted 1 or 2 is asked again. No migration.
- **Journal photos and one name (#989):** Add → Keep → Journal photo opens her photos straight away for one photo, then Save (three taps from Add). Any journal entry's photos get the same size checks and stuck-photo Remove as a moment's; a plain journal entry is never shown to caregivers. Journal rows show the entry's first photo in place of the chevron, the same size as the date block, so rows keep their height. Care history is now Journal's "Care logs" filter under the one name Journal; `/care-history` redirects there for older links.
- **Photos you can find (flow audit batch B, Dec 9):** every photo screen (Photos & papers, Photos for Today and Today's strip) uses one gallery rule, `takesUnassigned`: with exactly one baby, entries on no baby count as theirs; with two or more they stay out. Add's Journal photo now names the only baby. With no photos chosen, a parent's Today shows a fixed-height tile in the strip's room ("Add photos of [name] to show here", or bump photos while expecting), hidden per person with Undo (`hiddenToday` key `photos:<child>`, back from What shows). The tile, and Add photos in Photos & papers and in Photos for Today, open the photo library for several photos at once and save them as one moment under the usual #988/#994 rules (shared with the family, caregivers off), then return to where she started. From the tile or the chooser they also go on Today: the entry is kept in `todayPending` on the phone, its photos show on the strip (and ticked in the chooser) from this phone's copy while they upload, and once its save has gone their ids join her `today_photos` in one profile write, newest first, only as many as fit, so nothing she chose is pushed off. That write waits for a bootstrap merged since the app opened and since it last came back online (`bootstrapFresh`), and every `today_photos` write (settling, Photos for Today's Save, a photo's Show/Remove) goes one at a time per account, built from what the phone holds when it's sent. An entry with any change still queued doesn't settle; a queued delete counts as deleted; a refused save isn't shown as uploading; an entry that left the family or was answered "gone" is dropped. A failed write is retried on the next sync. A photo's own page has Show on Today / Remove from Today, and the save toast for a new moment or first with photos offers Show on Today. Today's 12-photo limit is said in one message everywhere. Diaper and health-concern photos never go on Today; they stay in Photos & papers. The Welcome card says "N photos · Add more" and its picker takes several. No API or migration change.
- **Polaroid Today and a photo viewer (Leon, Dec 9, build 70):** Today's photos are a small stack of square Polaroid cards instead of the 128pt band, so a portrait photo shows whole. Each card has a white frame (warm off-white at night) with the entry's title, or its day, on the thicker bottom strip; the two behind lean out either side. Every 6 s the top card slides away and the next comes forward, only while Today is in front, the app is open and no photo is open full screen. Under Reduce Motion nothing turns by itself: she swipes sideways through the stack, and VoiceOver has Next and Previous actions. The room is fixed from the first draw (220pt, 180pt from 150% text), and the Add photos tile from #1028 keeps the same room. Tapping the top card opens `components/photo-viewer.tsx`: black, paging through every photo on the stack, pinch to zoom, pull down or Close to put it away, the caption, and Open entry. The viewer reads the same live list, so a photo taken back, moved to Just me or deleted leaves it at once, and it closes with none left. Files stay `cachePolicy="none"` with signed headers; photos still uploading show from the phone. The empty line under the contraction timer was the sync line's reserved room (44pt, invisible when there was nothing to say). Today's quiet line now sits at the end of the date row (`SyncMark`), always keeping the width of its longest words, and what needs her (`SyncStatus only="alerts"`) keeps its own row. The old `/photo` page stays for older links and Photos & papers until the album replaces it.
- **One photo album (Leon, Dec 9, after the Polaroid stack):** Photos & papers is an album like Photos on the iPhone: a 3-across square grid, newest first, Add photos above it, and the type and source chips as before (Papers keep their own filter). Tapping a photo opens the full-screen viewer over every photo in the album (papers still open their own page), with Show on Today / Remove from Today, Share (the share sheet with the image file, through `openAttachment`), Open entry and Remove photo; what an action needs to say shows in the viewer, which covers the page's toasts. A small sun marks a photo on Today. Select in the header picks several photos (papers are dimmed) for Show on Today, all or none against the 12-photo limit with the one `todayFull` message, or Remove. Remove photo asks first, then takes the photos off their entries in one held `save` per entry (`lib/album.ts`), held on the phone like a delete while Undo shows, so Undo takes it back before the API sees it; the entry itself stays, even with no photos or words left. Only a file this phone has read as an image can be removed here (`knownPhoto`): never a paper, and never one whose type isn't known yet, so a PDF on a journal entry or concern that looks like a photo offline stays on its entry. A caregiver removes only their own photos on a milestone, which is all the API lets them change. The save is built inside the write and checked again there: the entry whole (one this phone holds in part, or not at all, is read from the API and used only if nothing is queued for it), each photo still removable, and her place in its family as it was when she tapped (`heldAsBefore`); any failure removes none and the viewer says so. The held save is marked `photo_removal` and, like a held new log, marked `sent` before its request. Edit opening on the entry sends it at once (`releaseRemoval`), so an edit is never built on a removal Undo could take back. Undo (`undoRemoval`) puts the photos back into any save queued on the entry since, and once it's too late it says so instead of "Undone." Show on Today decides in the serialized write's own turn, against the list and what's on its way then, and `roomOnToday` counts landed photos not yet in her list, so nothing she chose is pushed off and nothing is dropped: if they don't all fit, nothing is written and she's told Today is full. Photos for Today is the album opened to choose (`/photos?today=1`, the same chooser and grid), and the old `/today-photos` and `/photo` links still work. Today's stack and the album's "Choose photos for Today" open it. Not changed here: the journal composer and `app/edit.tsx` (Batch D); D2 can point any door it moves at `/photos?today=1`.
- **The album is the place for photos (Leon, Dec 10, build 71):** Leon unselected every Today photo, the card said "Add bump photos to show here", and its tap opened the new-photo composer, so it looked as though his photos were gone. Today's photo card is now the album's door. Tapping it, the stack or the empty card, opens `/photos` for that baby, never the composer, and a "Photos ›" link sits in the room's corner. With photos in the album but none on Today, a parent's card says "N photos · Choose some for Today" (photos that can go on Today; papers, diaper and concern photos aren't counted) with three small thumbnails. With an empty album it keeps "Add photos of [name] to show here" (or bump photos), and the album's first row is Add photos. Offline it says "Choose photos for Today" with no count, or "Your photos need a connection." While her photos are read the card shows no words or pictures, in its fixed room, so it never says one thing and then another. Hide and its Undo are as before. Caregivers with none chosen still get nothing. Tapping a Polaroid now opens the album rather than the full-screen viewer; photos open full screen from the album. In the album, the second row is **Choose for Today**, which opens the ticks (`/photos?today=1`, unchanged, old links still work). A long press on a tile peeks at it, as in Photos: a large picture (a tap opens it) over a menu with Show on Today / Remove from Today, Share and Remove photo, run through the viewer's own functions with its rules (Remove only for `knownPhoto`, held with Undo; the one full-Today message past 12). A paper gets the picture and Open. The menu is the app's own `ActionSheet` with a `preview`, since there is no native context-menu library in the app; there's a selection haptic on open, and VoiceOver gets the same actions on each tile (none while Select is on). Add has a quiet "See all photos" row under Keep's tiles, so no tile moves. Saving from Add → Photo keeps Undo on its toast and adds "Open album" beside it: a toast can now carry a second action (`ShowToast`'s third argument), and with two, the buttons sit on their own row under the words so a small phone at large text keeps them readable; a one-action toast is unchanged. With a picture, the action sheet lays itself out from the status bar down (`peekRoom`): the picture up to 42% of the screen, at least two choices, and the choices scroll in what's left. The Today card recounts when a thumbnail turns out to be a PDF. Remove from Today from the peek or VoiceOver says "Removed from Today.", and the peek's choices are greyed while a Share is still going. No API change.
- **The album feels instant (Leon, Dec 10, build 72):** Leon found the album, the viewer and their actions slow. Measured on an iOS 18.5 simulator with 48 phone-camera photos (the API keeps each as a ~330 KB 2000px WebP): every tile read its metadata, then a token, then the whole photo with `cachePolicy="none"`, so each album open fetched 48 requests and 8 MB, the viewer loaded up to 21 whole photos at once, and on a 1.5 MB/s, 150 ms link twelve tiles took 3.6 s. Now `lib/photo-cache.ts` keeps, in memory only and per account, each file's metadata (asked once per id), the file token while it's good (never in a key), and the pictures expo-image has drawn (`cachePolicy="memory"`, keys named by account and photo, a 160 MB budget). `useGallery` still decides what may show, so a photo taken back, moved to Just me or deleted leaves the album, viewer and Today at once even while its picture is in memory; signing out or switching account clears all of it (`clearPhotoCaches`). Nothing is written to disk: expo-image's `placeholder` caches on disk, so it isn't used. The API serves `?size=thumb` on `GET /attachments/{id}`: a 512px WebP made once from the photo under the same access check and media lock, kept at `<asset prefix>/thumb-512`, so every cleanup that removes the photo removes it; a file that isn't a photo, or one it can't shrink, comes back whole, and an older API ignores the parameter and sends the whole photo. Access is checked again against live state once the photo's lock is held, so a move to Just me or a grant taken back while the request waited is refused; the picture is written through `_shielded_write`, so a cancelled request keeps the lock until the write ends; at most two are made at a time per worker, and any failure to shrink serves the photo already read. A type or token that lands after a sign-out or switch is dropped, and sign-out (including one picked up again at launch) and Delete Baby data clear the caches before any step that can fail. Both answers say `Cache-Control: private, no-store`. Tiles, Today's cards and the album door use the small picture; the viewer shows it at once and lays the whole photo over it, and draws only the photo she's on and the ones either side, so a swipe finds the next one there. Show on Today and Remove from Today change the tile, the button and the toast at once; the serialized write behind it (all or none, 12 at most) still decides, and if it finds no room or fails, the change goes back and she's told. Remove takes the photos off the grid as she confirms and brings them back with the reason if the write refuses them (still `knownPhoto` only, never `cache_partial`, with Undo). Tiles are memoized, so a tick or a sun redraws one tile. The long press opens after 350 ms with a medium impact haptic, and its Show on Today runs as she taps instead of after the menu's dismissal; Share, Remove and Open still wait for it, since iOS drops an alert or a screen shown over a sheet that's still closing. The toast's 350 ms `undoSettle` stays: it guards Undo against the tap that showed the toast. Deploy the API before shipping the app.
- **One big photo on Today (Kami, Dec 11, after build 74):** Kami found the Polaroid stack too small, with too much empty room. Today's chosen photos are now one photo across the page (inside its gutters, no frame, the cards' 24pt corners, 4:3) that she swipes sideways through, with paging dots under it, a small "2 of 5" badge on it, and a line under it: the moment's title or the first line of its words (one line, truncated; nothing if it has neither, "New photo, uploading" while one uploads) on the left and Photos › on the right. Nothing turns by itself any more, so Reduce Motion only stops VoiceOver's Next and Previous from sliding. A tap opens the full-screen viewer at that photo (it opened the album since build 71; Photos › still does). A long press peeks as the album does, with Remove from Today, Share and Open entry. Each page has a VoiceOver label ("Week 39 walk, photo 2 of 5") and Open photo, Next photo and Previous photo actions; only the page she's on is read. The room is fixed from the first draw from the phone's width (`cardHeight`: photo, 14pt dots, 44pt line; 327pt on a 390pt phone); with none chosen it is now a Photos row (next entry). The page she's on and the next load the whole photo over the small one; the rest stay small. The list is `useGallery`'s, so a photo taken back leaves at once, and she stays on the photo she was on unless it's the one that went. Failed photos come back as #1055 made them. No API change.
- **A Photos row when none are on Today (Leon, Dec 11, after build 75):** with no photos chosen, the album door took the photo's whole room (about 330pt) for one line of words, with a separate Photos › under it. Now a parent with none chosen gets one row like the contraction timer's: an image tile, "Photos", one line under it and a chevron, and the whole row opens the album. The line says "Choose photos for Today" until her album is read and each file is known to be a photo (and offline), then "N photos · Choose some for Today" ("1 photo · Choose it for Today"), or "Add photos of [name]" ("Add bump photos" while expecting) with an empty album. Types this phone hasn't read come from each file's metadata alone (`attachmentInfo`, four at a time, no picture), so a PDF on a journal entry is never counted. It's always one line, truncated, so its height never changes. The row has no Photos › and no Hide; Buttons & cards still switches it off ("A Photos row, until you choose some"), and a caregiver with none chosen still sees nothing. Photo or row is decided only from what the phone holds at the first draw, her `today_photos` for this baby and her `todayPending` photos on their way, never from the album's read. With photos chosen, or one uploading, it's the photo's room exactly as before (upload progress, the peek, the all-gone state). It follows her list, with one rule for when: while Today is in front, or behind a sheet or modal (Add, a log form, a visit's part), the choice holds, so a sync, her other phone, the album or a failed upload never swaps it under her. It's decided again in the first draw of Today's return from another tab or a page pushed over it (Today's focus, which follows the navigators' state; a sheet's close keeps it, `sheetsOverToday`), so a change made while she was away can swap it just after she comes back. Her own actions swap it at once: a photo she adds for Today, uploading or already landed, brings the photo's room; the last one she takes off from the peek brings the row in the same draw; and switching babies. While a removal of hers is on its way (counted per baby), the row she chose stays, even if she opens the album and comes back, or switches babies and back. Once it settles it's decided again only if Today is out of sight; a failure brings the photo back only if her list still has one. Nothing pins it, so every state is back to her list on the next return to Today. A write for one baby never swaps another's, and a save the API took but this phone couldn't keep counts as taken off. No API change.
- **Remove photo, or the whole moment (Kami, Dec 11, after build 74; changed by Leon, Dec 11, after build 75):** On build 75 Leon opened one photo, tapped Remove, chose "Delete moment too", and lost the whole moment with all 8 of its photos: he expected one photo to go, as in iPhone Photos. Now removing photos in the album (the viewer's Remove photo, the long-press menu, or Select's Remove) only ever removes the photos. A parent is offered to delete the moment too only when every entry involved would be left with nothing at all (an untitled moment or journal entry with no words and no photos besides the picked ones; a milestone, diaper or health concern is never empty, `momentDeletion`). Then the question says "Nothing else is on its moment: no words and no other photos." with "Remove photo" (the highlighted choice) and "Delete the empty moment too" ("Remove photos" / "Delete the empty moments too" in Select). Anything else, including Select across a mix of entries, gets #1038's one-choice question; for a parent it adds "To delete the whole moment, open it." (or "a whole moment" for several), since the entry's own Delete shows everything that goes. That Delete now names the files: "Delete this moment and its 8 photos?" ("Delete this entry and its photo?"; files not read as photos are counted as files). Photo only is #1038's held save, unchanged. The empty moment goes through `deleteWithUndo`, held with Undo like any deleted log ("2 moments deleted.", one Undo for all). Delete is offered only to a parent, and only for an entry this phone holds whole whose every file it has read as an image (`canDeleteEntry`), never with a file still on its way or when the album read a newer copy. Caregivers see nothing new: they keep Remove for their own milestone photos and are never offered Delete. When she confirms, the entries are read again (`entriesToDelete`), and again in the write that queues the deletes: one that's gone, held only in part, edited, or has gained or lost a file since she was asked deletes nothing, and she's told. No API change.
- **Today's photos are shared by the parents (Leon, Dec 11):** Leon added photos on his phone and Kami didn't see them, because each person kept their own list in their profile. Now each baby has one list, newest first, kept on the baby in its own columns (`baby_children.today_photos`, ids only, and `today_revision`, migration 073), so it reaches the other parent through `/changes` like any change to the baby. No model maps them, so an API from before this never reads or sends them: a rollback can't show the list to a caregiver. Either parent changes it with `POST /children/{id}/today-photos {add, remove}` (client 3, parents only): only those photos change, adds go first, and sending it again changes nothing more, so two parents saving at once both keep what they did. Today changes never bump the baby's `revision`, so they can't turn a profile edit into a conflict; the app keeps whichever copy has the newer `today_revision`. The limit is 12 per baby (it was 12 across every baby per person; with a list per baby, per baby is the natural reading). A photo qualifies only while every parent of that baby can see it: a ready image on a live entry in the baby's own space, for that baby or for no baby (the app's single-baby rule). A Just me photo is refused ("Just me photos can’t go on Today. Share the moment with the family first."), and the app says so before sending. One moved to Just me, deleted or taken off its entry stops showing and counting at once, and the next change to that baby's list drops it; restored from Recently Deleted before then, it comes back in its place. A baby in her personal space (before a family, or one that's only hers) has a list only she sees. Caregivers never get the list: not on the baby, not in their profile, not in a moved baby's 409, and they can't change it (403). A parent who leaves or is removed loses her profile copy of that family's babies, and her export reads Today the way bootstrap does, so neither shows a list she can no longer read. Create family carries each baby's list into the family with the ids its photos have there, and drops any that stayed Just me. The first time a baby is read without a list, its parents' own picks for it are merged, newest file first (ties by id), capped at 12, without any the other parent can't see; the first bootstrap POST or change stores that, and nothing is lost if neither has happened yet. Builds 61 to 76 still read and save `profile.today_photos`: a bootstrap POST or a Today save from them fills it with the shared lists of the babies she parents (12 across them, as those builds expect) and stores that copy as hers. Saving another setting leaves it. So a save from those builds is merged against what that phone last read: it adds what that build added and removes what it took off, so it can't undo the other parent's change, and an empty list clears only what it had read. A photo any stored copy held (`today_seen`, never sent, kept while its file is saved, however many came after) isn't put back by such a save, so her second older phone can't bring back a photo that came off. A baby's id in capitals is the same baby. A Just me photo sent by one of those builds is left out quietly, since they can't show why. A build below client 3 sees only her own space, so its bootstrap or save never changes her copy or the lists. What's left until she updates: one of those builds can't put back a photo that came off since one of her phones read it, and with two of them a save from the one that hasn't read the list since the other did can take off a photo it never showed. The app falls back to the profile list when bootstrap doesn't say `shared_today` (an API rolled back, or 073 not run yet). Until 073 runs, the API keeps each person's own list as before. **Production:** after the API deploy, take and verify a restore point, then from `api/`: `BABY_API_ENABLED=true MIGRATION_073_RESTORE_POINT=<restore point> uv run python -m migrations.073_add_baby_today_photos`. It needs 069 only, so it runs before or after 072. `revert_migration` drops both columns and the API goes back to profile lists on its own. Each parent keeps the copy her profile last stored, from a client-3 bootstrap POST or an older build's Today save. A GET bootstrap shows the lists as they are without storing them, so that copy can be older than what she last saw.
- **Recently Deleted (Leon, Dec 11):** a deleted journal entry, milestone or question, and any photo or file taken off an entry, can be restored for 30 days, then it's erased: in a family by either parent, whoever deleted it; in a personal space by its owner; a caregiver only their own milestone deletions and photos. Account deletion and Erase Baby data still erase at once. Contract, privacy rules and release order: [RECENTLY-DELETED](./RECENTLY-DELETED.md). Needs migration 072.
- **Slide to select in the album (Leon, Dec 11):** In Select, a finger put on a photo and slid sideways picks every photo it passes, as in iPhone Photos. Sideways first starts the drag; up or down first scrolls the album as before (a `react-native-gesture-handler` pan with `activeOffsetX` and `failOffsetY` at ±10pt, `components/select-drag.tsx`). Once started, moving down or up extends the pick row by row. What's picked is the contiguous run, in the grid's reading order (newest first), from the start tile to the one under the finger. The first tile sets the mode: an unpicked one picks and a picked one lets go. Moving back gives each tile the state it had before the drag. Papers are passed over and never counted. A light selection haptic plays each time the count changes. Held within 64pt of the album's visible top or bottom (above Select's footer), the page scrolls, faster nearer the edge, and the run keeps extending under the still finger. Scrolling up never pulls a page that rests under the large title down to 0. Tiles are found from the grid's width and the finger's place (`lib/drag-select.ts`), not from per-tile layout callbacks. Only tiles whose tick changes are drawn again. Show on Today (all or none, the one `todayFull` message) and Remove check the picks when she taps them, as before. Outside Select a drag does nothing: a tap opens, a long press peeks. VoiceOver keeps the per-tile choices. The edge scroll is UI-07's one allowed scroll in `select-drag.tsx`, and `Screen` gained `onScrollY` so the album knows where it's scrolled to while choosing. No new native module: gesture handler was already in the app. No API change.
- **Smart Select buttons in the album and gentle auto-turn on Today (Leon, Dec 11, after build 77):** Two refinements after trying build 77. In the album's Select footer (`app/photos.tsx`), the left button now matches what's picked against `useTodayPhotos` (including photos on their way and optimistic flips): "Show on Today" when none are on Today, "Take off Today" when all are on Today (one write, toasting "Taken off Today."), and "Show all on Today" for a mix (adding only the ones not on Today yet, all or none, counting only those being added against the 12 limit). The right button is "Remove…" for parents (`canChangeToday`), opening the app's `ActionSheet` with "Take off Today (N)" (only when any picked photos are on Today), "Remove N photos" (the existing #1072 removal with Undo and Recently Deleted) and Cancel; caregivers never see Today buttons and keep direct "Remove". Both footer buttons and the selection count truncate to one line (`lines={1}`) so the footer height stays fixed as labels change (UI-07), and optimistic flips roll back with the reason on failure. Single-photo surfaces (viewer, peek, VoiceOver actions) already toggle to "Remove from Today". On Today's big photo pager (`components/today-photos.tsx`), gentle auto-turn returns at 8 seconds (`turnMs = 8000`) while Today is focused and the app is active, looping at the end with the pager's own paging animation and keeping dots, badge and caption in sync without VoiceOver announcements or card height changes (UI-07). Any touch, scroll begin, tap or long press stops it for the rest of the visit, and leaving/returning to Today or returning to the foreground restarts it. It stays off when Reduce Motion or a screen reader is running (`AccessibilityInfo.isScreenReaderEnabled` + `screenReaderChanged`), with 0 or 1 photos, while the peek or viewer is open, while a photo is uploading, or while a removal / `SavedNotKept` is mid-change; timers are cleaned up on blur, unmount, AppState background and child switch. No API change.
- **More than twelve on Today (Dec 14):** Shared Today rotates through every chosen photo. Each request handles up to 100 additions and 100 removals. The phone sends additions in groups from the end so prepending preserves selection order. Older builds stay safe: a baby's answer carries the first 12 in `today_photos`, all a build before this reads, and the rest in a new `today_more`, so such a build sees a full Today of 12, can't add, and only ever removes a photo it was shown. After overflow, the API rejects ambiguous removals from builds 61 to 76 with an update message. Newer clients refresh after an interrupted chooser save and can insert a batch after an existing photo. They still get 12 across her babies in `profile.today_photos`, and her own profile list (before shared Today, or with 073 not run) keeps 12. The app reads the limit from the API: no total limit once a baby arrives with `today_more`, 12 otherwise, so a phone talking to an API from before this, or with a cached bootstrap from one, behaves as before. `listWith` no longer cuts a list to fit; room is checked before (`roomOnToday`) and the API decides. The chooser, the album's Show on Today, the composer's photos for Today and the settle of photos landing from the outbox all follow the same limit; the composer's picker still offers at most 8 at a time. Today's pager draws only the page she's on and its neighbours as before, and its dots are now at most nine, a window that follows her with a smaller end dot when there are more ("3 of 40" on the photo says where she is). Auto-turn jumps back to the first from the end of a long list instead of sliding past every page. No migration: the list already lives in `baby_children.today_photos`. Rolling the API back leaves a list over 12 in place, but the old API shows only its first 12, and its next change to that baby's list keeps only those, so the rest come off for good. Bulk picking from the photo library is separate work.
- Choosing "Just me" also sets `data.just_me: true`. This is not an access rule, which stays the space. It only tells Create family to leave that row in the personal space.
- **Same-space references only.** A collection, its members, a suggested category, and a record's attachments must all be in the record's space, enforced in `validate_relations`. Care records live in their child's space. The one exception: a personal journal entry may point to a family child, and to a family visit through `own_event_id` (see Calendar events). If that child can't be read any more (the person left, or the child was deleted), the link is ignored on read and cleared on the next edit. Nothing ever writes into another person's personal space.
- This removes hidden references: a family row can't point at a private row, so search over stored JSON and raw responses can't reveal one.

### 2 Tables

| Table | `space_id` | `app_user_id` | On account deletion |
|---|---|---|---|
| `baby_memberships` (person's Baby account) | none; adds `personal_space_id` | PK, stays CASCADE | Removed |
| `baby_spaces` (new): `kind` personal or family, `generation`, `change_seq`, `timezone`, `status` | is the id | `created_by`, SET NULL | Personal erased. Family erased if no parent remains |
| `baby_space_members` (new): role, status, `access_version` | yes | CASCADE, handled first by app | Removed |
| `baby_space_invites` (new): hash, role, expiry, used, revoked | yes | `created_by`, SET NULL | Revoked by app |
| `baby_children`, `baby_records`, `baby_attachments` | NOT NULL after 058 | creator, nullable, SET NULL | Personal rows go with the personal space. Family rows stay as "former member" |
| `baby_moved_out` (new): tombstones `(space_id, seq, record_id)` | yes | none | With its space |
| `baby_imports` | NOT NULL after 058 | actor, CASCADE | Cancelled and removed |
| `baby_conversations`, `baby_messages` | personal space; add `context_space_ids` | owner, CASCADE | Removed |
| `baby_share_credentials`, `baby_share_captures` | NOT NULL after 058 | actor, CASCADE | Removed |
| `baby_ai_admissions` | none | unchanged, SET NULL | Kept anonymous |

`app_user_id` is never rewritten. On children, records and attachments it comes to mean "created by." A code comment and the roadmap say so.

### 3 Resolving the space on each request

In this order:

1. **Share credentials and background jobs** use their stored `space_id`. A conflicting header fails.
2. **Requests with `X-Baby-Client: 3`, with the family flag on:**
   - Reads return everything across the caller's spaces.
   - Writes must send `X-Baby-Space`, or they fail with 422. It must be a space the caller is an active member of, or 403.
   - Bootstrap never needs a space. It returns `spaces: [{id, kind, role, generation, access_version}]`, plus `personal_space_id`.
   - Below client 3, reads and writes stay in the caller's personal space, and any other `X-Baby-Space` gets 403.
3. **Requests with no client header (build 32):** served from the personal space only, with v1 kinds, and with new data fields kept when omitted (the `SOURCE_ADDITIONS` pattern). Bootstrap's `generation` is the personal space's, so it never decreases (`api.ts:159`). Build 32 can't see or write family data at all.

`X-Baby-Generation` is compared to the resolved space's generation, never `baby_memberships.generation`.

**Because old builds only see the personal space,** Kami must update before creating a family, or her baby profile would disappear from her old build. Only `X-Baby-Client: 3` can create a family or accept an invite.

### 4 Device storage

No partition switching. One actor vault, as today.

- Records, children and outbox items carry `space_id`. Outbox items carry that space's generation too. Generation fencing and the API's `knownGeneration` become a map by space.
- Joining adds a space and removes nothing. Local drafts and unsynced work are untouched, so the preflight isn't needed.
- Each write targets its record's space. New items: care follows the child; other shared kinds go to the family if one exists; journal goes to personal.
- **Leaving or removal:** rows for that space are purged locally. Outbox items for it stop retrying and show as "Not sent: you're no longer in this family," with **Keep in my personal space** (copies under a new ID). A removed phone can't be purged while offline, and the removal screen says so.
- Mounted screens: role or space-list changes remount through `<SpaceBoundary key={accessKey}>`, so open editors, history pagers and Ask memory reset.
- Build 32's cached account storage migrates once, with `space_id` set to personal, keeping pending work.
- **Native captures** are tagged with their destination, generation and identity. The native store gets a one-time migration and a **non-destructive rebind** operation. Today, binding a new scope calls `clearLocked()` and deletes pending captures (`BabyShareStore.swift:96`), so that clear stays reserved for sign-out and erasure. The credential rotates when a family is created or left.
- Sign-out clears the whole actor vault and files, as today.

### 5 Attachments

- An attachment belongs to one space, the same as its record. Reads are allowed to members of that space. Unattached uploads are visible to the uploader only.
- Delete: uploader, or a parent for family files. Retention checks all live references in the space.
- `move_record()` moves a file with its record when nothing else uses it. If another record in the old space still references it, the file is **copied** to a new attachment with its own object, so neither space ever reads across. Production has no attachments today, so this is a tested rule rather than a data migration.
- All cleanup and quota checks use the stored `object_key`, and keep the cleanup worker's validated prefix format and asset lock. Fix `attachments.py:180`, which rebuilds it from generation.

### 6 Fetching changes

- Every write locks its space row (`access_for`) and stamps the row with `change_seq` from `UPDATE baby_spaces SET change_seq = change_seq + 1`. The row lock makes the sequence commit-ordered per space, so a cursor can't skip a late commit.
- One helper, `touch(row, space)`, does this for routes **and workers**, and also fixes the worker branch that changes data without advancing it (`runtime.py:331`). A test asserts every mutation path goes through it.
- `GET /changes?cursor={space: seq}` returns rows above the cursor, soft deletes as `{id, removed: true}`, moves via `baby_moved_out`, and each space's `access_version`. Paged by seq, with `has_more`. Starting from 0 is the first snapshot.
- If `access_version` changed, the client resets from a fresh snapshot. Removing an attachment reference also advances access versions: discard the old snapshot so formerly readable upload metadata is evicted without disclosing never-readable upload IDs.
- **Baseline:** F3's rerun gives every existing row a positive `change_seq`, so a snapshot from 0 includes them. R1 ships only after every writer in F4 uses `touch()`.
- Called every 15 seconds in the foreground, on open and on reconnect.
- **One-tap logs go at once (E2, Leon, Dec 20):** a new diaper, bottle, feed, finished feed, sleep, medicine dose or tracker reading is sent as soon as it's tapped, no longer held while Undo shows. Undo shows just as long (8 s, 20 s with VoiceOver). It takes the log off the phone if its request hasn't begun (always the case offline). Otherwise it queues an ordinary delete behind the save, so the other phone may see the log for a moment. Care logs delete for good, so an undone log never shows in Recently Deleted. A feed's Done, a side switch and a sleep's End still wait while Undo shows, because the API treats an accepted finish as final.

### 7 Feeds

A running feed stores its actions, and everything else is derived by one pure reducer on the server, mirrored in the app.

- `data.actions: [{id, action: start|switch|finish, at, side?}]`. Order: `(at, id)`.
- **Tap Left or Right:** create the record with a `start` action. **Tap Both:** create a finished record with `side: both`, no duration.
- `POST /records/{id}/feed-action {action_id, action, at, side?}`: idempotent by `action_id`, with a payload check, no revision needed. It still increments `revision` and `change_seq`, so ordinary editors and `/changes` stay correct.
- **Reducer:** the earliest `finish` is terminal. A `switch` before it applies even if it arrives later. Later actions are kept but have no effect. Duration comes from the segments, only when finished.
- **Per child:** the newest `start` is the running feed, whatever order they arrive in, with ties broken by record id. Older running feeds become `unknown_end`: no end time, no duration, left out of minutes in Stats, which says so. A running feed older than 60 minutes shows as not running.
- **Client:** a new durable `feed_action` outbox type, ordered behind its record's create via `mutationRecordId`.
- **Proof for waiting edits:** each stored action carries the `revision` it produced, set by the API, so a phone replaying a lost response moves a waiting edit only past its own write.
- **Sessions:** `POST /records/{id}/session-action {action_id, action: tap|undo|finish, at, target?}` is the same idea for `kick_session` (tap, take back, finish) and `contraction` (stop). `data.session_actions` holds them, bounded at 1000 and 20; `count` and `end_at` are derived. Two phones never conflict, and overlapping sessions all stay finishable. A stopped timed contraction's end changes with `{action_id, action: set_end, at, base?}` (#887), on the Clerk route only, never with a widget care token. `base` names the set end it replaces (none: the stops). It's stored beside the actions as `data.end_set` (so it never counts toward their cap), stands over every stop, and goes from one end to the next in one commit. Its retry, or a retry of one a later end replaced (the last 20 are kept whole in `end_set.earlier`), changes nothing, and the same id with other content answers 409. One built on a replaced end answers 409, and the app shows the newer end. Edit queues it alone when only the end changed; otherwise it goes first, held for Undo, and the save follows it. No migration; older builds read the derived `end_at`. The field itself (#948) shipped first, so this can be reverted on its own.
- **Tests:** permutations of finish and switch races, timestamp ties, reversed starts, concurrent ordinary edits.
- `side` is `both` once more than one side was used. A finished feed with no actions (a Both tap, or any older feed) also counts as the newest feed for its child, and refuses actions with 409. A bottle does not close a running feed. Undoing the newest feed restores the one before it. A finish after a feed became `unknown_end` still finishes it.
- Old device timers finish the old way, then are gone. Next side: opposite of the side the last feed started on (P3).

### 8 Leaving, deleting, un-sharing

| Action | Effect |
|---|---|
| Create family (first invite) | One transaction: family space created; shared kinds and their children move from personal with `move_record()`; journals other than moments, and any row with `data.just_me`, stay. Before a first family exists the toggle isn't shown, so all saved posts, categories and moments move unless the person unticks them on the Invite screen, which sets `data.just_me`. Credential rotates |
| Leave, or removed by a parent | Membership ends. Personal space untouched. Shared records stay, shown as logged by them. Their chats with that family in `context_space_ids` are deleted. The last parent can't leave; they choose Delete family, with export offered |
| Delete account from any Håfa app | Personal space and chats erased. Family rows stay as "former member," via SET NULL. Last parent: family erased. Only files actually deleted are queued for cleanup |
| Baby `DELETE /data` | Erases the caller's personal space and chats. For family data: leave, or Delete family if last parent |
| Delete a child (parent) | Detaches across the family space, for all members. Journal links in personal spaces are handled by the read rule in 4.1 |
| Share to "Just me" | `move_record()`, removed from family categories, tombstone written. The confirm dialog says: "Answers Ask already gave in other chats may still mention this." Citations to it stop opening right away |

**Writes caught mid-move.** A second phone, or a queued offline write, can still hold the old space.

- **Create replays** look up the row by its original ID, check the caller can read its current space, and return the current row with its space. Generation is only compared for brand-new creates. This applies equally to children, imports and captures.
- **Edits and deletes** to a moved row get `409 {code: "moved", space_id, generation, revision, record}`. The client updates the queued item's space and generation and retries; a real edit conflict falls into the existing review flow.
- **New care for a moved child:** the same response, and the client retargets it to the child's space automatically.
- **Other queued personal items stay personal.** Pending private content is never published automatically. A question or import with a personal upload stays personal and clears a child link that moved to the family.
- Moves increment `revision` and `change_seq`. Personal generation doesn't change, so `fencedState` doesn't wipe pending work.
- The Invite screen lists what becomes shared before Create family runs. That disclosure is the only automatic publish.

**Imports caught mid-move.** Before a post moves into personal space, another actor's jobs are cancelled in their original space; they never enter the creator's personal space. `move_record()` clears the moving actor's job lease and requeues it with the new space and generation, keeping the original and the actor's consent. The worker's gates and completion verify stored space, generation, lease and authorization, discard stale results and validate generated relations. Requeued work reloads the destination's categories, so private category names can't reach a family source.

**Lock order, everywhere:** discover what's affected; lock `app_users` rows in ascending order; lock `baby_spaces` in ascending order; lock records and assets; re-check what was discovered, and retry if it changed. No space lock is held during media processing or AI calls: the worker keeps short claim and completion transactions.

**There's no retroactive rewriting of chat text.** A person can't unsee something, and tracking that lineage across chat turns isn't worth its risk. The dialog says so. On removal, chats tied to the family are deleted.

**All of this ships and passes before anyone real joins.**

### 9 Calendar events

- `event` record: `start` (`occurred_at`), `end`, `all_day`, `timezone`, `category`, `location`, `child_id` or whole family, `attendees`, and `recurrence` (`daily|weekly|monthly|yearly`, interval, `until`).
- `GET /events?from&to`: range up to 400 days, up to 500 occurrences, returned as `{event_id, occurrence_start, ...}`.
- Expansion starts from all recurring events in the space, not only those dated in range, so older repeats aren't lost.
- Occurrence identity is `event_id + original start`. Exceptions are stored in `data.exceptions` as `{original_start, cancelled | overrides}`.
- Month-end repeats clamp to the last day. Computed in the event's time zone.
- `reminder_minutes` (up to 5, up to 4 weeks) sets when reminders go: minutes before the start, or before 9 AM on an all-day event's first day. Omitted when empty.
- `POST /events/{id}/split` changes a repeat from one date on: it ends the series and creates its replacement in one transaction, under a client-chosen ID, so a retry gets the same answer. `recurrence.anchor` keeps the date the count started on, so a Jan 31 series split at Feb 28 still gives Mar 31.
- A question or note can only link to its own child's event or a whole-family one; general ones fit any. Giving an event to another child lets go of the links that no longer fit. `GET /records?event_id=` reads one event's records.
- **Doctor visits, flow audit batch A (Leon Dec 9):**
  - *A note kept to herself stays on the visit, for her only.* "What the doctor said" and "Your own notes" start where her new entries start (`new_entries_shared`). A Just me note from a family visit is saved in her personal space with `data.own_event_id` (the visit's ID) instead of `event_id`. Only a personal journal entry may hold one (422 in a family space); a move to a family drops it, and an older build's edit keeps it (`PATCH_ADDITIONS`). `GET /records?event_id=` also matches `own_event_id`, which only returns her own rows, since only she can read her personal space. Her phone lists it on the visit with "Just me". Journal's editor settles the link once the space is known (`withVisitLink`): back on the visit when Shared, her own link when Just me. Additive, no migration; old builds ignore the field. The phone never sends the key to a family space or in a recovered copy (Save privately, a held draft, a family exit, a move by the other phone, Save my version), and a 422 on a journal save carrying it (not a related-space one) is tried once more without it, in memory: only if that goes in do the record's queued saves drop it, so an API rollback can't stall the queue and an unrelated refusal keeps the link. Save my version keeps it while the saved row is in her personal space.
  - *A baby's numbers only on a baby's visit.* Measurements and Shots appear when the visit's `child_id` is a born baby (`visitBaby`), never on a parent's own OB or postpartum visit. On that baby's visit before its day, one fixed line says "Measurements and shots open on the day of the visit."
  - *Who is it for* sits under the date, outside More details: "Me" on an appointment (a parent's own visit) plus each baby. The visit page says "For you" (or "For a parent", made by the other one) instead of "Whole family". A new event is for the only (or selected) born baby once there is one, and for the parent while expecting (`defaultChild`), from Add, Today and Tracker alike.
  - Today keeps an appointment as "Next up" until the end of its day on the family's clock, not 3 hours. The first-week checkup has a date (default: day 5) and Add to calendar, as an all-day appointment for that baby.

### Birth flow and family news

"Baby's here?" on Today opens `/birth`: name (optional), the day with or without the time (`details.birth_time`, "HH:MM" on the profile clock, Leon's Nov 15 decision; an older API ignores it), and weight in lb/oz (optional). Saving is one durable `child_birth` change carrying the date plus any name and details, so a delivery room with no signal loses nothing and newborn care turns on at once; Undo works as before. "Tell your family" lists the family's active members with the other parents ticked and caregivers one tap away. Their news is kept in `pendingNews` on the phone and sent by `POST /family/news` once there's signal and, for a birth, once the date has landed. The API (`family_news.py`) checks every recipient is in that family, makes one ordinary reminder row each (kind `family_news`, fixed lock-screen text, no names), and rechecks at every read: labor news ends at the birth, birth news needs the birth date, and the sender must still be a parent there; either leaves Today after 12 or 24 hours. Unlike other kinds, `family_news` is on (and through quiet hours) for a recipient until they turn it off, because it only ever comes when family chose to tell them. Bootstrap's `reminders.family_news` advertises it; without push nothing changes.

**Birth record and hospital papers (#986).** One birth path: Today's "Baby's here?", its "Add the birth date" card and a named baby's "Baby's here" all open `/birth`. The short path (name, day and time, weight, length, head) is unchanged; a folded "Add more from the hospital papers" section, last on the screen, takes the hospital or place, delivery type, Apgar at 1 and 5 minutes, blood type, newborn screening, vitamin K, hep B, hearing test, going-home weight and day, and notes. They're `child.details.hospital` (additive in `ChildDetails`, no migration), merged field by field on the API like `tracking`: a value sets a field, `null` takes off that field, an omitted field is untouched, and only `hospital: null` clears them all. The app sends only the fields she changed (Undo sends them back the same way), so a phone without the other parent's answers can't wipe them, sent with the birth's `child_birth` change, so an older build's profile or birth edit (which sends only its own keys) keeps them and old creation hashes don't change. A caregiver's copy of the baby leaves `hospital` out (list, bootstrap, `/changes`); only parents edit a profile. The baby's profile has a "Birth record" row (`/birth-record`) to add or change them later, saved the same way (a `child_birth` with the date it already has). The papers themselves live on an all-day event on the birth day marked `data.birth_record` (additive in `EventData`, omitted when false), made when the first paper is added and reusing the visit papers' rules (#987): private attachments, 20 per record, the 2 MB PDF and 8 MB photo checks up front, a refused paper shown with its Remove, removed uploads released, a caregiver never sees, adds or removes them, and the API keeps the list and the mark when an edit leaves them out. The doctor summary prints the hospital details as text under "Birth", never the papers.

### Labor mode

Under the contraction timer, "When it's time" gathers labor in one place: **Tell <partner>** sends labor news (the same `pendingNews` and `POST /family/news` as the birth flow) to the other parents in one tap, with Undo, and "Tell someone else too" adds caregivers; "When to call" leads with her provider's instructions, names MedlinePlus's call-right-away signs, and from 37 weeks only shows the "5-1-1" pattern attributed to Cleveland Clinic's maternity FAQ (before 37 weeks the preterm notice's "don't wait" stands alone); then her doctor's and delivery place's call buttons and the hospital bag. *(Historical, before #979: this card was attributed guidance only and the timer never said she had reached a pattern; that revisited the Nov 7 review's F1, "no 5-1-1". Since #979 the timer does say when her own rule is met, and still never says it isn't: see "When to go" below. The warning-signs card and these "When to call" lines still never read the timer.)*

**"When to go" (#979, Leon's Dec 7 decision).** The timer now says when her own rule is met, and still never says it isn't. The rule is `child.details.labor_rule {apart_min, long_min, hours}` (additive in `ChildDetails`; replaced whole, `null` clears it, 2–15 / 1–3 / 1–4; no migration). It's 5-1-1 from a known 37 weeks until a parent changes it in the doctor note card at the top of the timer (shown on the timer as "When to go: 5-1-1"); before 37 weeks, or with no week known, there's no default and a rule she saves works at any week. Both parents' phones read the same rule. Matching (`ruleMet`, `lib/labor-rule.ts`): each person's own timing is judged alone (a row's `created_by`, or this phone's person for a row still queued here): rows of one person's one contraction are one cluster (a save joins when it started within a minute of the cluster's oldest save so far, or ran into it, if the row ran 3 minutes or less, so one left running or stopped hours late never swallows real contractions; the better save is kept whole and unchanged, for identity, the alert's moment and its id only, and **every check takes its own worst case over all of a cluster's saves**, so which save is kept can never help a check pass: the hour opens as early as the anchor cluster's earliest save and as late as its latest, a cluster with any save in the widest hour counts toward the length evidence by its shortest save (and counts as long only if it is surely in the hour with every save ended), only one wholly inside the narrowest counts toward the contraction count, and the average is checked against each oldest it could be, no gap is shorter than the older cluster's earliest start to the newer one's latest, and a chain of saves that holds two provably different short contractions counts both as short; a merge can only make the alert later; a short save that began before the widest hour counts for nothing; a save that ran across the oldest save of a cluster before the last one joins them (a middle re-tap can't split one contraction in two); the 2 hour cutoff runs from the newest contraction's earliest save; and when the newest contraction has a copy that was never stopped (which may be the real one), the hour anchored one contraction earlier must pass too, 2 hour cutoff included. An oracle test (never-stopped copies of the newest contraction, judged up to and past the cutoff and while a save is still being timed) enumerates every way of picking one save per real contraction on random instances and requires that whenever the alert fires, the rule is met on the clean data for each), two people's rows are never merged, and the alert fires when any one person's timing meets the rule, so two phones can't make it earlier than one person alone. If two people take turns timing, the alert waits until one of them has an hour of their own (late, never early), and the rule card says so (known limits: one device per person, since two phones signed in as the same person can double-count a contraction logged more than a minute apart without overlapping; and a save still being timed (never stopped, under 30 minutes old) isn't counted and can't link two stopped saves of one contraction, so a contraction with one copy running and one stopped is counted from the stopped one; a former member's rows are their own timing, never this phone's person's (every deleted account shares that one group); a merged cluster keeps the better save whole, at its own start, for identity and the alert's moment only (every check measures the cluster's worst side instead), and a hand-over between people is one session, judged over everyone's rows): "The alert counts each person's own timing." Within one person's rows, they average `apart_min` apart or less start to start, plainly, with 10% tolerance (a missed tap is absorbed only by that tolerance: at the nominal pace one missed tap is 5:27 for 5-1-1, 4:17 for 4-1-1, 3:09 for 3-1-1; a slower hour with a missed tap alerts later, never earlier), on a rule of more than one hour the newest hour must also pass on its own, the oldest began within one allowed gap of the window's start (measured from the anchor's earliest save), no gap (measured from the older cluster's earliest save) is over 2.5 × the allowed spacing (and never over half the window or 2 hours), and of those with an end at least 3 in 4 lasted `long_min` minutes less 10 seconds (and at least half have an end). **One decider, one set of rows:** an app-wide watcher (`LaborAlertWatcher` → `useLaborWatcher`) is the only thing that raises, moves or retracts an alert. It judges every baby she's still expecting (not only the one the timer follows), from `b.records` (the saved rows with the outbox's deletes, saves and undone stops applied), and keeps `laborAlerts[child] = {at, anchorId, rule, notice, dismissed?, retracted?}` (`notice` is the moment its Lock Screen notice was named for, kept through a move so the right one is cleared; `author` is whose timing it matched on, so only that person's own save within a minute stands for its contraction) on that phone. The timer only reads it. `decideAlert`: with nothing held, or a withdrawn one, a match raises (haptic, spoken, one local notification 30 seconds later that only shows if the app isn't in front, only if notification permission was already granted (it never asks), and that Dismiss cancels, and off the timer a toast that opens that baby's timer). With one held whose contraction still stands, nothing, unless a different rule is now met or a new session has begun. If its contraction is gone (deleted, or undone and reopened, with no stopped copy within a minute) the alert's own rule is looked for at each contraction near it, newest first, and where it holds the alert moves there quietly and keeps a dismissal, but only when the deleted contraction was inside or next to that run (a run that began apart from it is a new session and raises); with no match it's retracted with a tombstone (its notice taken away), and a later match is a new alert. The same session is decided by time and rule: the alert's moment falls inside the current unbroken run of contractions or within 2 hours either side of it, never by a contraction's id, so a late sync, a delete, the full list replacing the cache, or a labor that goes on for hours never raises it again; only a break of over 2 hours does. The banner sits under Start/Stop and the pinned Call (never over either; #1015 gives Call one fixed place straight under Start/Stop in every state, so an alert can't move it), stays until she dismisses it (with Undo, and a quiet "Rule matched · Show" row while the session goes on) and goes once nothing has been timed for 2 hours after it (counted forward from the alert through its own unbroken run, so a new session never brings an old alert back). Dismissal is per phone. A baby shown as born (a birth queued, or just confirmed with its Undo showing) has its Lock Screen notice cleared at once, and the alert is hidden but kept, with its dismissal, until its session is over (past any Undo): undoing the birth brings it back. The toast's Open checks inside its commit that the baby is still there, and otherwise says so and stays. A `/changes` reset marks its family `changes.resync` until the last page of the new snapshot is in; until then the watcher moves, retracts, clears and reconciles nothing for that family's babies (nothing is raised, moved or retracted either: a match from some of the rows may not hold on all of them, and a retraction followed by a re-raise would lose a dismissal; it is all decided once the last page is in, on complete rows, and the timer keeps showing a held alert meanwhile), and `sanitizeFamilyAccess` keeps their alerts. The mark means nothing when no spaces are listed, and `fencedState` carries it for the families still held, so a reset never cancels a live notice or brings back a dismissed banner. An alert is cleared only when its baby is born; the ones for babies really gone are pruned with the family (`withoutFamily`, `fencedState`). The device cache keeps every contraction of the last 48 hours (up to 500) outside its 200-row cap, and without change-fetching a complete contraction read drops the ones this phone has that the API no longer does. Notice effects run one at a time. Each Lock Screen notice is named by its baby, its alert and its rule (`labor-rule:<child>:<alert>:<rule>`), so clearing an alert's notice never cancels the one that replaced it, and a new alert takes the older ones for that baby away in the same step. `changes.more` marks a pass with pages still to come, and `changes.moreSpaces` names the families whose pages are (an older mark with no families named means every family). It is treated like a reset for that family's babies: nothing is raised, moved, retracted or judged over until the last page is in. Pages are by each row's current sequence, and an edit or a delete moves the row to a later page, so a half pass is not an earlier real state of the family (a contraction shortened or deleted, or the rule changed, may be on the page to come). A pass left unfinished offline delays the alert for that family until the next complete pass (late, never early); another family's stalled pass doesn't silence a baby. A baby moving between spaces mid-pass is covered by the same wait (it waits for the family its cached contractions are in as well as its own), and its alert is kept until the last page. An answer that names a family the phone's bootstrap doesn't list yet (one just made or joined, mid-pass) is held back WHOLE: nothing of it is taken in or committed (no rows, cursors, access, removals, `more` or reset marks, and not the known families' pages either), because half an answer is never a real state: a baby's move out of one space and into that one would be seen half way, and the baby, its contractions or its alert lost or doubled. The pull reads the bootstrap again once and asks again from the same place; if the family is still unlisted the pull ends and the next timed pass tries again (no spinning). `/bootstrap` and `/changes` take their spaces from the same membership (`access_for`), so a family that stays unlisted is a server fault: after three timed passes in a row the ordinary sync error shows ("Couldn’t sync — retrying"), and it keeps being held. There is no error reporter (Sentry) wired into the app to tell. And an alert is only pruned once no pass has pages left and no family's snapshot is still coming back), so a baby moving between spaces (out of one before it's in the other) keeps its alert until the last page. Without change-fetching, a contraction read answered by a single page drops the cached contractions the API doesn't have. The Lock Screen: contractions can't be started or stopped from the Lock Screen or a Live Activity (the feed Live Activity is feed-only and the expecting widget only opens the timer), so there is no Live Activity update; the local notification is the Lock Screen path, and a remote push to the other phone when it's closed still needs a server push (M7/A4). Notices are cleared at sign-out, when the session ends, when the baby is born or removed, and reconciled against the babies she's still expecting (so a family left or removed leaves none behind); `laborAlerts` is scrubbed with the baby on family removal.

**Timer first from 37 weeks, and a pinned call (#912).** From 37w0d while expecting (`pregnancyProgress`, the same count as the timer's "37w 0d"), the contraction timer is a row right under Today's date, above the one-time cards and the pregnancy card, and leaves the tile grid; a contraction timing now takes that row instead. Switched off in What shows, it isn't added. Before 37 weeks, past 44w6d with no birth date, and once the baby's here, Today is as it was. On the timer's first screen, straight under Start/Stop in every state (above any alert and the warning notice, #1015), one full-width "Call <name>" button calls the first person on the call sheet (`pinnedCall` over `callSheetLines`), only when they have a number and their call button is on; it never falls through to the next person. Before #905's API it's where she plans to deliver. It dials the way Help's buttons do, and its text stops growing at twice the size so Start keeps its 140pt on an SE.

### 10 Push delivery

- Worker: in-process task started and stopped in `main.py` lifespan, like the import worker, with its own advisory lock and short claim transactions. Rechecks membership and prefs right before sending.
- Delivery is **at-least-once.** A send whose outcome is unknown is retried once with the same `collapseId`, which on iOS replaces a shown duplicate. Duplicates remain possible and are acceptable; lost reminders aren't. Receipts checked at about 15 minutes.
- A reminder ends in one of `accepted`, `failed` or `unknown`. `accepted` only means the provider took it, not that a phone showed it. After the one retry an unknown send stays `unknown`: it isn't sent again, so a parent isn't alarmed repeatedly at night, and it's counted in operational logs.
- **Push is never the only record of a reminder.** Any due reminder also appears on Today until it's dismissed or its condition clears (for example, a feed gets logged), whatever its delivery state.
- The offline local copy uses the same identity, and is cancelled on sync. `GET /reminders/upcoming` lists what a phone can hold: identity, the time it would go (after quiet hours) and lock-screen words only. There's no silent push: nothing wakes or launches the app, so a phone catches up when she opens it.
- **Phones and settings** (behind `BABY_PUSH_ENABLED`, client 2 or newer): `PUT` and `DELETE /push/devices/{installation_id}`, `GET` and `PATCH /push/prefs`.  Bootstrap carries `reminders: {push: true}` only while the flag is on, so a phone with it off makes none of these calls and asks for no permission. A person's settings are stored with their personal space and apply to every space they belong to, so Create family moves nothing. Every reminder type is off until a person turns it on, and the feed reminder has no default interval. Quiet hours belong to the person and are compared as instants, so a deferral is always in the future across a clock change. There's no setting for lock-screen detail: lock-screen text stays generic. `PUT` returns a `registration`, and `DELETE` must send it back, so a sign-out that arrives after a newer sign-in leaves that sign-in in place. Sign-out and erasure remove the token; a phone belongs to whoever signed in last. Registering is limited to 30 times in 10 minutes per person; sign-out never is. All generation headers on these routes are the personal space's. Push tables are in erasure discovery, and `/data` and account deletion clear them in every space.
- **Worker** (`push_worker.py`, needs `EXPO_ACCESS_TOKEN`; without one nothing is sent and Today still works): one row is one reminder for one person, sent to the phones they have at that moment. One claim is one request to Expo, at most 100 messages (overflow goes back to waiting without using an attempt), a person's phones together, with its own advisory lock held only while leasing, never during a send and never waiting on imports. One final check is the last thing before each request: for each reminder its role, settings, record, due time by today's settings and zone, and quiet hours; then the phones, the message cap on what is actually prepared, the membership and the lease, which is renewed. It takes at most 5 seconds, and what it hasn't reached waits, so a batch can't outlast its leases or disclose a previous account's anything. A change that lands after it races the request itself. A lease that runs out, a read timeout or a 5xx is an unknown outcome and spends the one retry. A connection that never opened, a 429 or a bad token is not, and backs off for about an hour and a half before `failed`. `MessageRateExceeded`, in a ticket or a receipt, retries only that phone; its tries are stored per phone in `provider_ticket`. Rows don't sync through `/changes`, so they never `touch()`. `GET /reminders/due` and `POST /reminders/{id}/dismiss` are Today's list. Leaving or being removed cancels what's pending for that space.
- **Triggers** (`triggers.py`): only the worker plans, from what is committed, so no log's transaction has a reminder write in it to fail. A commit that changes a record, child, import or membership wakes the worker through session listeners that exist only while it runs and can't fail a write; a 15-minute paged sweep catches anything missed, including everything a restart missed, and plans two days ahead for what no write announces. Each reason is rechecked when read. When a reason goes, a waiting reminder stops and a delivered one leaves Today but keeps its delivery state; if the reason returns (the newer feed is deleted), the plan brings it back without sending again. A person's dismissal is separate and nothing undoes it. Quiet-hours holds are recomputed on each plan, and a provider's backoff is left alone. A profile change wakes planning. Event reminders follow edits, exceptions and deletes. Visit prep goes at 6 PM the evening before. Import notices go only to the person who asked.
- **On the phone:** everything hangs off bootstrap's `reminders.push`, so with the flag off a phone makes no calls, asks for no permission and shows nothing. Permission is asked only when a person turns something on, after a sentence saying why. A phone registers whenever notifications are already allowed, and sends its `registration` back at sign-out. Settings save through the outbox like What shows. A tap looks up `notification_id`; gone, offline or lost access lands on Today with one plain sentence. Offline copies are held only while the phone knows it's offline, since online a copy could only sound twice or go stale after another phone's log. There's no silent refresh and no background mode, so nothing launches the app while the phone is locked: Clerk's own token cache deletes a credential on a read error, and ours keeps it regardless. Copies are scheduled while the app is open, and what's due shows when she opens it. Settings queued while the flag is off stay queued and go if it comes back. A sign-out's revocation counts only once the API confirms it; until then the phone stops taking pushes, across launches, and the revocation waits for the next chance.
- **Care reminders:** the feed reminder runs from the newest feed per child, N hours set per person with no default, off by default, one row for each parent who turned it on. A feed logged on any phone moves it for all of them on the worker's next pass, and the old one can't go out even before that, because the final check reads the newest feed and today's interval. A new setting or zone moves a due time at that same check. A running feed has none until it finishes. Timers left on remind after 1 hour (feed) or 4 hours (sleep) unless the person sets otherwise. A new pregnancy week goes at 9 AM on its first day in the person's zone. Milestone-window and well-visit reminders remain stubs; their settings exist and nothing is scheduled. Releasing K4a/K4b content does not enable those reminders. A private item in a personal space can only ever reach that person, since each person is planned from what they can read.
- **Routines (N5):** a routine's own schedule on a phone keeps firing, with or without the API, so nothing has to be handed over and no reminder can be lost in a handover. Each phone reports what it holds with `PUT /push/devices/{installation_id}/routines`, replacing its last report. The API plans each person's routines from their first report, shows them on Today, and pushes one only to a phone that has reported and doesn't hold it at its current schedule, such as one that hasn't seen an edit yet. A phone that has never reported gets none, since it may still hold its old schedule. Needs migration 061, and until that's applied `reminders.routines` isn't in bootstrap and everything stays as it was.
- **Widget care token (A1, #884):** the widget and Live Activity call the API with a care token, not the Clerk session. `POST /care/credentials` (Clerk, client 3, family gate on, the space's live generation, a child in that space) returns `hfbc_v1.<id>.<secret>` once. The API keeps only a namespaced sha256 of the secret and of the installation ID. The token is bound to one person, installation, space, child and generation, and lasts 30 days. Re-issuing for the same installation keeps the credential ID and rotates the secret, so the app should renew when its binding changes or the expiry gets close, not on every 15-second sync. Each person can have at most 5. Scopes are `care:read_glance`, `care:log`, `care:feed_action`, `care:session_action` and `care:sleep_finish`. A parent gets all of them. A caregiver gets each scope whose kinds a caregiver can already write, which today is all five. Every use rechecks the token, the membership, the generation, the child and the current role. An ended membership or a new generation revokes the token when it's next used, and only the secret that request checked, so a renewal in between survives. Removing a child, or moving it into a new family, revokes its tokens in that same transaction, so they stop counting toward the 5. Sign-out revokes it from the app with `DELETE /care/credentials/{installation_id}` (Clerk). The extension never revokes on its own. Leaving and removal revoke it. Every `/data` erase revokes all of the person's tokens in every space, including an older client's erase that keeps the family, so a phone offline during erasure can't use its token after re-enrollment. Account deletion deletes them. They're never in `/export` or `/changes`. Only routes built on `care_token(scope)` accept it, and those never accept a Clerk session. Needs migration 068, and until that's applied issuing a token answers 503 and nothing else changes.
- **Live Activity pushes (API side):** a phone registers its feed card's ActivityKit token with `PUT /care/live-activities/{record_id}` `{push_token (hex), apns_environment: production|sandbox}` and its care token (`care:feed_action`), again on each rotation, and `DELETE`s it when the card ends; both answer 204. A feed not saved yet, or outside the token's space, child or generation, is one plain 404, so register after the feed's start has synced. Before migration 080 the PUT is a retryable 503. Each row remembers the feed revision that phone last got, and the API sends whatever is owed right after a commit: `update` for a pause, resume, switch or new start time, `end` (gone after 2 minutes) for a finish or a newer feed, and an `end` that goes at once for a feed deleted, moved, or corrected by hand. A push never has a name, note or ID in it: `childLabel` is always empty, so the phone puts the name back itself where its setting shows it. Tokens last 12 hours, go with the phone's care token or the person's membership, and are sent to only while their owner is an active member and the phone's care token is live and bound to the same baby. A failed update is retried for about 15 minutes per change; a final `end` until its token expires. Off until migration 080 is applied and `BABY_LIVE_ACTIVITY_PUSH_ENABLED` and the `APNS_*` settings are set. The exact payloads are in `api/tests/fixtures/live_activity/`, copied for the app's Swift test.
- **Production order for 068 and 069 (#892, then #875):** Render doesn't run migrations, so after the API deploy someone runs them by hand, in this order. Take and verify a restore point first. Then, from `api/` against production:
  1. `BABY_API_ENABLED=true MIGRATION_068_RESTORE_POINT=<restore point> uv run python -m migrations.068_add_baby_care_credentials`
  2. Check `schema_migrations` has version 68. 069 refuses to run without it.
  3. `BABY_API_ENABLED=true MIGRATION_069_RESTORE_POINT=<restore point> uv run python -m migrations.069_add_baby_family_contacts`

  Each refuses in production without its own `MIGRATION_0NN_RESTORE_POINT`. One restore point taken before step 1 covers both.
- **Lock screen:** a provider gets only fixed text for each kind, plus `notification_id`, `space_id` and `identity`: no name, title, time, week or reminder type, for any item. A tap looks the reminder up by `notification_id` through `GET /reminders/{id}/tap`, with the same test as Today's list: a 404 means gone, not readable or not due. Today, on the person's own phone, is where details show. **Caregivers** hear only about events and running timers; everything else is for parents.

### 11 AI admission

Ask dictation has an independent, default-off API flag. The privacy and ownership
contract is documented in the [API README](../../api/README.md#baby-ask-dictation).

`budget.py` currently reserves a Chat Completions envelope under a Workouts capability, and `workouts/budget.py` only prices the two `gpt-5.6` models, so **changing `BABY_AI_MODEL` today fails closed**. Q0 adds a Baby provider and admission path: priced model list, Responses endpoint, $10-per-1,000-search charge, per-call reservations, up to 5 tool rounds per question, cancellation gates. Per-person limits stay per actor; global anonymous spend stays global.

**Consent versioning:** `ai_consent: true` alone doesn't authorize a new provider or web search. Add `ai_consent_version` to the profile. `BABY_ASK_V2` runs only for people who acknowledged the current version, and everyone else stays on the existing path. Changing provider (for example, if Haiku wins) bumps the version.

**Baby's age in a web search (Dec 28):** `profile.ask_search_age` is each parent's own yes or no, separate from the version above, so nobody loses Ask by not answering. It's unset until she chooses, only `choose_ask_search_age` changes it, and turning AI off ends it (it holds only for the `consent_epoch` it was given in). After a yes, a trusted-site search also carries a rough age from code, such as "3 weeks old": never a name, a birth date or a count of days, and never when more than one baby could be meant. The app asks once in Ask and keeps the switch in Settings, Privacy & data.

## Batch D: five things to add, each with one name and one home (plan, Dec 9)

Leon approved this on Dec 9 ("I want all of it fixed - do it all properly now"). It's the bigger restructure from the Dec 9 flow audit (`output/hafa-recipes-2027/baby-flow-audit-2026-12-09/`, walkthrough section c and inventory sections 2, 3 and 6A). Building starts once batches A, B and C are merged, and every D slice is its own PR based on `main`. Built so far: D0, D1, D2, D3a, D4, D5, D6 and D7 (Dec 9), and D3b (Dec 10). **Batch D is complete.**

**What A, B and C already do, so D doesn't redo it** (from the lead's Dec 9 briefs):
- **A, doctor visits:**
  - Doctor's notes follow `new_entries_shared` and stay on the visit page, private ones for their author only.
  - Kami's own visits stop offering the baby's measurements and shots.
  - A future visit says when measurements and shots open.
  - Today keeps the day's visit all day.
  - The first-week checkup gets Add to calendar.
  - "Who is it for?" (Me or a baby) moves out of More details.
  - New calendar entries attach the only baby.
- **B, photos you can find:**
  - One photo rule for Photos & papers and the Today chooser.
  - An "Add photos of [name]" tile where the strip goes.
  - Add photos on both photo screens, and Show on Today on each photo and after saving.
  - No diaper or rash photos on the strip.
  - The Welcome card takes several photos at once.
- **C, plain words:** the renames, newborn Ask suggestions, Pumping under For you, links to the Growth chart, and the feed Done check.

D builds on what they leave. Where it reuses something of theirs (B's Show on Today helper, A's private-note link and "Me" choice, C's labels), the slice brief names that file once it's merged. A D worker reads the merged code first and adapts this plan to it rather than to the names guessed here.

### The shape

| Plain name | What it saves | Where it starts |
|---|---|---|
| **Log** | feeds, diapers, sleep, pumping, meds, temperature, growth, kicks, contractions, her weight, BP, vitamins, How I'm feeling | Today's dock and tiles, Tracker, Add → Track (unchanged) |
| **Photo** | a `journal` with `moment: true`, or a `milestone` when First is on | Add → Photo, Today's strip tile, Photos & papers, Welcome, Milestones |
| **Note** | a `journal`, with `concern: true` when "Worried about this" is on | Add → Note, Journal → Write |
| **Visit** | an `event` with `category: "appointment"`, holding linked questions, growth, shots, notes and papers | Add → Visit, Today, Tracker → Calendar, Well visits |
| **Saved tip** | a `source` | Share sheet, Saved, Add → Save a tip (unchanged) |

No new record kinds and no new journal shapes. Every combination D writes is a shape the API and builds 61 to 69 already read, so older phones show D's entries the way they show today's.

**No database migration anywhere in D.** The only API change is D0 below: optional fields inside `data` JSON, so it needs no migration. If a worker finds they need a column or an index, they stop and ask the lead first.

### D-Photo: one Photo editor

**Flow:**
- **Tap counts:**
  - From Today's strip tile (B): 3 taps plus picking (the tile, Add in the picker, Save).
  - From Add: 4 taps plus picking (+, Photo, Add, Save).
  - From Photos & papers: 3 taps plus picking.
  - Marking a first adds one tap.
- **The library opens first,** in multi-select, up to 10 photos. Photo mode takes images only: no videos, and the dock offers no file choice.
  - It waits for the page's `transitionEnd`, as #989 does, so iOS doesn't drop the picker.
  - Cancel leaves an empty editor with its photo button. It never leaves a blank draft behind.
- **The editor** is the journal composer in a Photo mode.
  - The photos sit in a fixed-height horizontal strip at the top, drawn from the first frame. Empty, it shows an "Add photos" tile, so photos arriving never push anything.
  - Under the strip, in this order, each a full-width row of fixed height:
  1. One line of text, "What happened?" (optional).
  2. **About: [baby] · Me.** It starts on the baby once born, and while expecting on the expecting baby, since a bump photo is the baby's too. It's "Me" only when there's no baby profile.
  3. **First** (switch, off). Shown only when About is a born baby: a first comes after the birth, and a milestone needs its baby. While expecting, or with About on Me, the row reads "Firsts start once [baby] is here" at the same height.
     - On, the entry saves as a milestone first, and its text becomes the first's name ("First smile").
     - A milestone needs a title, so with First on and the text empty, Save asks "What was the first?" beside Save. It never invents a name.
  4. **Who can see this: Shared with family · Just me.** It starts where `new_entries_shared` says (#989). With First on, the row stays the same height and reads "Shared with family, like all of [baby]'s firsts", since care follows the baby.
  5. **Also show to caregivers** (off). Only for a family's parent, and only when the entry goes to the family (#988).
  6. **Show on Today** (switch, on).
  7. The date, which defaults to now. From the Welcome card it's the birth day (`born=1`, as #1016).
- **After Save:**
  - She goes back where she started, not to the entry's page.
  - The toast reads "Saved · on Today · Undo", or "Saved · Undo" with Show on Today off.
  - With Show on Today on, the photos join the front of her `today_photos` for that baby once they've uploaded, using B's mechanism. Past 12, the oldest drops off the strip but stays in Photos & papers.

**Data:**
- **What it writes:**
  - First off: a `journal` with `moment: true`, `attachment_ids`, optional `caregivers`, `child_id` set to the baby, or `null` for Me.
  - First on: a `milestone` with no `milestone_id`, the text as `title`, `attachment_ids` and optional `caregivers`.
  - Both are shapes #988 already ships.
- **Its kind is settled at Save.** The draft keeps `kind: "journal"` while she edits, and Save sends `milestone` when First is on.
  - The draft slot (`new:photo`) doesn't move when First flips, so no upload is let go (the #977 rule).
- **Placement changes in D1. Today it would go wrong.**
  - Save (`app/edit.tsx:472`) and every draft write (`lib/context.tsx:1303`) pass the draft through `stampedDraft` with the held draft.
  - For a new draft, `stampedDraft` keeps `held.space_id` whenever `child_id` matches the held one (`lib/spaces.ts:122,126`), and `choiceFor` returns null for a milestone.
  - So a family parent on Just me, or a caregiver, who turns First on would send a milestone with photos to her personal space. The API refuses that as a cross-space link to the family baby (`lifecycle.py:171-176`), and the save sits in the outbox.
- **The change:**
  - D1 adds `settleKind(draft)` in `lib/entry-shape.ts`, which returns the kind and data Save sends.
  - Save first fences against the held draft as today: `if (!stampedDraft(state, state.drafts[slot], fitted)) return null`. A draft for a family she has left or a generation the phone no longer holds stops there with the existing "no longer in this family" message.
  - Only then, when the kind it returns differs from the draft's (journal to milestone), Save calls `stampedDraft(state, undefined, { ...converted, space_id: undefined, generation: undefined })`. With no held draft and no space on the draft, `lib/spaces.ts:126` can't keep the personal space, so the space comes from `spaceForNew` (a milestone goes to its baby's space).
  - Clearing `space_id` alone would skip the fence (`lib/spaces.ts:122-123`) and keeping it would keep the personal space, which is why the fence runs first on the held draft.
  - When the kind doesn't change, the call is unchanged.
  - Photos picked while it was a Just me moment are uploaded only at sync, into the record's space, so nothing has to be re-uploaded.
  - `stampedDraft`, `choiceFor` and `settledChoice` themselves don't change.
- **The test:** `lib/entry-shape.test.ts` "a Just me moment turned into a first goes to the baby's family space". It also covers a caregiver's first and a personal-only baby's first, and that a draft for a family she has left returns null.
- **Older entries stay as they are and keep their own editors.**
  - Moments, Journal photos and custom firsts open in this editor with their kind fixed.
  - First shows as a read-only line on a saved entry, because the API never changes a record's kind (`RecordPatch` has no `kind`).
  - A CDC milestone's photo still opens the milestone form from Milestones.
- **Older builds:** builds 61 to 69 read every shape above as they do now. No API change.
- **Sharing:**
  - A caregiver gets Photo too. With First off it's their own Just me entry, and the row says "Only you can see this". With First on it's a milestone in the family, where a caregiver may add their own photos (#994).
  - Never offered: Also show to caregivers, or sharing a journal entry with the family.
  - Just me uses `move_record()` through the existing toggle, and only the writer moves a journal entry.

**UI-07:**
- Every row exists from the first draw. A switch that hides another row swaps it for a fixed-height line of the same height.
- The photo strip has a fixed height from the first draw and scrolls sideways, so the text and switches under it never move.
- The picker is a system sheet, so nothing on the page moves.
- Add `expectNothingAboveMoves` for First on and off (the sharing row), About Me and baby (the First row), and photos arriving.

**Accessibility and iOS 18:**
- Each switch has `accessibilityRole="switch"`, a label and its state ("First, off").
- About and sharing are chip groups with a selected state, capped with `maxFontSizeMultiplier` (the #999 trap).
- Save is read as "Save photo".
- At the largest text, rows wrap and Save stays docked above the keyboard.
- Use app-drawn chrome only, so it looks the same on iOS 18 and 26 (Leon's Nov 2 verdict).
- Check the multi-select picker on iOS 18.5 and 26.5, and in dark mode.

**Tests:**
- `lib/entry-shape.test.ts` covers kind and data for each combination: About baby or Me, First, caregivers, Just me.
- First is refused while expecting and for Me, and a first with no title is refused.
- Photo mode's picker asks for images only.
- An Edit screen test checks what Save queues for each combination, including space and generation for a family parent, a caregiver and no family.
- A test flips First with photos already picked and checks no upload is dropped.
- Saved entries keep their kind.
- The Today photos are added only after upload, and nothing past 12 is kept.
- Simulator, iOS 18.5: pick 3 photos from Add, see them on Today in 4 taps plus picking, then mark a first and see it in Milestones.

**Built (D1, Dec 9):** `lib/entry-shape.ts` holds the rules (`startingAbout`, `firstOffered`, `firstProblem`, `settleKind`, `placedAtSave`, `firstsWhere`), and the journal composer has a Photo mode and a Note mode, opened with `/edit?kind=journal&mode=photo|note` (`&child=`, `&born=1`). Photo has the fixed-height strip with an Add photos tile, What happened?, About, First, Who can see this, Also show to caregivers and Show on Today, each a fixed-height row that a line of the same height replaces when it can't be used. Note has About, Worried about this and Who can see this above the writing. First and Show on Today live on the draft (`first`, `on_today`) and are never sent. Save fences on the held draft and re-places only a kind that changed. Both return where she started; a Photo with Show on Today goes on Today through B's `todayPending`. Where it differs from the plan above:
- The draft slots are `new:photo-mode` (`new:photo-mode:born` from the Welcome card) and `new:note`, not `new:photo`, because Add's old Journal photo door still keeps its drafts in `new:photo` until D2 retires it.
- The date stays in the composer's dock, where it already was, rather than as a seventh row.
- Today's 12-photo limit follows B's rule as merged: a full Today says so and nothing she chose is pushed off. The oldest-drops-off rule (decision 2) isn't built.
- No door opens these modes yet (D2), and saved moments, journal photos and custom firsts keep their current editors until D2 sends them here.

**Built (D2, Dec 9):** Add's Keep starts with Photo and Note, then Video or link, Calendar, Doctor question and List, the same for a parent and a caregiver. Journal, Moment, Journal photo and Health concern are gone from Add, and Note and Custom from its trackers. Today's Keep a moment row is gone, so the photo strip's tile is Today's Photo door. The Welcome card and the Birth record's Add photos open Photo on the birth day, Journal's Write opens Note, and a Note switched on is a tile on Today and Tracker that opens Note about that baby. What shows keeps Custom, and keeps Note only while it's on so it can be switched off. A baby's doctor summary takes only that baby's concerns, or ones written on that visit; a concern about Me goes on a summary opened with no baby. How the old routes are handled:
- One rule, `doorFor` in `lib/entry-shape.ts`, decides what an `/edit` route opens. The retired routes (`concern=1`, `moment=1`, `photo=1`, `photo=many`, and `kind=milestone` from Milestones' Add a first) open Photo, with First on for Add a first, or Note, with Worried on for a concern. So B's Add photos (`lib/use-today-photos.ts`, used by Today's strip and Photos & papers) lands in Photo mode without D2 touching those files.
- A draft already kept in a retired slot (`new:moment`, `new:moment:photos`, `new:moment:born`, `new:photo`, `new:concern:<baby>`, `new:milestone`) opens there in the editor it was written in, from the old route or from Journal's drafts list, and saves as before. The route's door is fixed once the page opens, so clearing that slot on Save or Discard doesn't turn the page into a new Photo.
- A plain `/edit?kind=journal` still opens the journal composer. `/log/note` still opens the Note form, and saved Note logs still edit in their own sheet.
- Not built here: saved moments, journal photos and custom firsts still open in their own editors (the composer draws its mode rows only for a new entry), and a Note opened from another day on Tracker is dated now.

### D-Note: one writing editor

**Flow:**
- **Tap counts:** Add → Note is 2 taps, typing, then Save, so 3 taps. Journal → Write is the same editor.
- **The editor** is the journal composer as now: an optional title, then the words. The photo button stays in the dock, so a note can hold photos and files.
- **Above the writing, fixed rows:**
  - **About: [baby] · Me.** It defaults to the baby once born, and to Me while expecting.
  - **Worried about this** (switch, off). On, the entry is a health concern: it gets the concern's words and goes in the doctor summary.
  - **Who can see this.**
- **"My clinician told me this"** stays in the ⋯ details sheet. It's the provenance label, and the visit's What they said sets it on its own.
- **After Save:** back where she started, with "Saved · See in Journal".

**Data:**
- **What it writes:** a `journal`, with `concern: true` when Worried is on, and `child_id` set to the baby or `null`. A concern is never a moment (the API's `moment_apart`), so Worried isn't offered in the Photo editor.
- **A worry about Me stays off the baby's doctor summary.**
  - Today `entriesIn` counts a row with no baby as the baby's too (`forBaby`, `lib/doctor-summary.ts:43,50`). So a "Worried" note about Me would print on the baby's summary.
  - D2 changes the concerns filter: a baby's summary takes only concerns with that `child_id`, or ones linked to that visit.
  - Concerns with `child_id: null` go only on the summary for a Me visit, or one opened with no baby.
  - Plain journal notes keep today's rule.
- **Retired starts** (old entries stay readable and editable where they are):
  - Add → Journal, Add → Health concern, Add → Moment and Add → Journal photo. Their routes (`/edit?kind=journal&concern=1`, `moment=1`, `photo=1`) keep working for links and drafts already on a phone.
  - Today's bottom "Keep a moment" row (`app/(tabs)/(today)/index.tsx:240`). B's strip tile is Today's one Photo door, so there aren't two. The Milestones row under it keeps its place, and the row's slot closes up below the strip, never above anything tapped.
  - The baby's **Note** tracker (`custom`, label "Note"). It leaves Add and What shows. For someone who switched it on, its tile on Today and Tracker opens Note about that baby. Old Note entries stay in Tracker and in search, and still edit in their own sheet.
  - **Custom** leaves Add. It stays in What shows, and once switched on its tile works as now.
- **Older builds:** builds 61 to 69 read every shape as they do now. No API change.
- **Sharing:**
  - A concern starts shared, like any new entry (#989). A Just me concern stays in her personal space.
  - A caregiver's note is always theirs alone: Worried is offered, sharing isn't (#994).
  - A Note about a baby who's only hers starts Just me (the #989 rule).

**UI-07:** the About, Worried and sharing rows are drawn from the start, above the writing, so typing and photos never move them. Worried changes the placeholder text, never the layout.

**Accessibility and iOS 18:** the same as Photo. Use the concern's own words as the title placeholder when Worried is on. Check dictation and paste follow the caret, keeping #634's behaviour.

**Tests:**
- Entry-shape cases for Note.
- Add lists Photo and Note but no Journal, Moment, Journal photo, Health concern, Note or Custom tile.
- A What shows test: Custom is still there, and the old Note tile opens the Note editor.
- Old concern and moment drafts in `state.drafts` still open and save.
- The doctor summary still lists concerns.
- A Me concern isn't on the baby's summary, and is on a Me visit's.
- Simulator: a worried note with a photo appears in the doctor summary.

### D-Visit: one visit page, for Me or a baby

**Flow:**
- **Booking:**
  - Add → **Visit** opens the event form with `category: "appointment"` already set.
  - Its first row is A's "Who is it for?": Me, the other parent by name, or each baby.
  - Add → Calendar stays for everything else.
- **Before:** Today shows "Next visit · Thursday 9:00 · 2 questions" from the evening before. The visit page's question box is the one place to add a question.
- **Add → Question for the doctor** asks which upcoming visit it's for, and defaults to the next one for the same person.
  - A question for Me is never offered on a baby's visit, and the other way round.
  - Matching goes by `child_id` for a baby. For a parent (`child_id: null`) it goes by the visit's `for_member` (D0): a question asked as Me records the asker as its parent and only matches visits whose `for_member` is that parent, so Leon's question never lands on Kami's visit. A visit with no `for_member` (made before D0) matches its creator. This also fixes the walkthrough's pregnancy question showing up on a newborn's checkup.
  - The default is the asker's own next visit, else the baby's next visit. When both parents have one, it's the asker's.
- **The page, top to bottom:**
  1. The hero card.
  2. **Questions** (before).
  3. **Four big buttons,** in the order things happen at a visit:
     - **Numbers.** For a baby: weight, length and head, as `growth` with `event_id`, the sheet A and #978 already have. For Me: her weight and blood pressure, as her own `custom` logs labelled "My weight" and "Blood pressure", linked to the visit, in the same sheet the Today tiles open.
       - The BP sheet keeps its reviewed medical text word for word.
       - Her sheet says "Only you can see this" under its title, because her numbers stay in her personal space (Leon's default, decision 3).
       - Numbers for a parent is offered only to that parent (`for_member` is the reader). When Leon opens a visit he booked for Kami, he sees no Numbers button, since nothing may write into another person's personal space.
     - **Shots.** Baby only. The repo has no vaccine schedule: `content/aap_well_visits.json` holds visit ages and two links, and `lib/well-visits.ts:10-12` says "No vaccine schedule is copied". So the sheet works the way Medicine's recent names do (`recentMedicines` in `lib/more-logs.ts`):
       - one-tap chips for the shot names this family has already recorded for this baby, newest first;
       - a free-text "Which shot?" box under them.
       - Each save is a `custom` with label "Shot", its name as `title` and `event_id`, with Undo.
       - The first time, there are no chips, the box is focused, and no shot name is suggested.
     - **What they said.** Type or dictate, with an optional photo. It saves a `journal` with `provenance: "clinician_instruction"` and `event_id`, shared or private the way A made it.
     - **Photo of a paper.** The camera opens first, with "Choose from photos" and "Choose a file" in the sheet. It adds to the event's `attachment_ids`, as visit papers do now.
  4. Below the buttons, what's been saved: numbers, shots, notes and papers, each a row that opens it.
  5. **Next steps** (after): **Book next**, and **Add a follow-up**. A follow-up is an all-day reminder event on a date she picks, with a reminder when push is on.
- **Tap counts:**
  - From Today's visit card: Numbers, Shots or What they said takes 3 taps (card, button, Save or a chip).
  - A paper takes 4: card, Photo of a paper, shutter, Use photo.
- **Gone from the page:**
  - The "Add a photo of the vaccine card" button. The card is just a paper.
  - The "Your own notes" section on appointments. It stays on other events as "Notes & handouts".
- **Gone from the event form:** Results with its status, Follow up, and Note, for appointments.
  - An event that already has text in one of them shows it read-only. Results goes under What they said, Follow up under Next steps, and Note under the hero.
  - That text is still editable from the form, whose box shows only while the field has text. Nothing is ever cleared.

**Data:**
- **The records it writes** are all ones that exist now: `growth`, `custom` Shot, `journal` clinician note, `question`, and `event` attachments, follow-ups and next visits.
- **Kami's numbers** are her own logs, in her personal space (`herLog`).
  - Her OB visit is usually a family event. The API only lets a record link to an event in the same space (`space_relations`).
  - A personal journal may already point at a family baby, and A is solving the same link for a private doctor's note.
  - D reuses A's link and doesn't build a second one. If A's link lives only on the phone, D0 below makes it an API rule, so her numbers stay on her visit on every phone she uses.
- **Whose visit "Me" is.** `child_id: null` means both "the whole family" and "the parent", so the page can't tell from that whose Numbers to offer, or that Leon booked a visit for Kami. If A stored nothing more than `null`, D0 adds `EventData.for_member`.
- **Follow-ups listed on the visit** need a link back to it. D0 adds `EventData.from_visit`, hidden from caregivers like the other visit fields. Without D0, a follow-up still works as a calendar item; it just isn't listed under Next steps.
- **Old visits:**
  - Results, Follow up and Note stay stored and shown.
  - A vaccine-card paper stays a paper.
  - "Your own notes" entries show under What they said, marked as her notes, still opening in Journal.
- **Older builds:** builds 61 to 69 still edit Results and Follow up, and the new page shows what they write. Their edits keep D0's fields through `PATCH_ADDITIONS`.
- **Sharing:**
  - Caregivers see the visit's calendar details, never notes, papers, results or follow-up (section 1). The four buttons aren't shown to them, and the API already strips those fields for them.
  - A baby's weight, length and head from a visit is an ordinary family `growth` record, which caregivers can read today like any growth entry (`access.py:22-25,147-168`). That stays as it is: the visit link (`event_id`) is the only visit detail on it, and D0's caregiver view drops `event_id` from growth rows so a caregiver can't tie the number to the visit. Test: a caregiver reads the growth row without `event_id`. Kami's own numbers never reach a caregiver, since they're in her personal space.
  - A Just me visit stays personal. Book next starts in the visit's own space, as #616 has it.
  - Her numbers are private to her (see the decisions below).

**UI-07:**
- The four buttons are a fixed 2×2 grid that never reflows when something saves.
- Each opens a form sheet, never an inline panel. Numbers, Shots and What they said are registered in `app/_layout.tsx` as `presentation: "formSheet"` with `sheetAllowedDetents: [1]`, as `log/[tracker]` is (#1007, #1015). Photo of a paper opens the system camera or picker.
- In D3b's "Who is it for?" row, the family members' chips come from the bootstrap already held. Until it's in, the row keeps its height with the chips it has, so no chip pops in late above the date.
- What's saved is listed below the grid, so a save adds rows below the finger.
- The future-visit line from A takes the grid's place at the same height.
- Next steps is the last section.

**Accessibility and iOS 18:**
- The four buttons are full-size `Button`s with icon and text. At fontScale 1.5 and up they stack to one column.
- Shot chips wrap and are capped.
- Numbers keeps the log sheet's single full detent (#1015).
- The camera-first paper flow needs a real phone. The simulator covers the library path only.

**Tests:**
- Visit helpers:
  - Me versus baby decides which buttons show.
  - Questions match their person.
  - Old Results and Follow up text shows as read-only rows.
- Numbers for Me writes her two logs with the visit link, and for a baby writes `growth` with `event_id`.
- Shots chips are this baby's recorded names, newest first, with none the first time.
- Her numbers sheet shows "Only you can see this".
- A follow-up has `from_visit` when D0 is live, and is a plain reminder when it isn't.
- Caregiver view: no buttons and no private fields.
- `expectNothingAboveMoves` after each save.
- API tests in D0.
- Simulator:
  - A baby checkup: numbers, a shot, a note and a paper, 3 or 4 taps each.
  - Kami's postpartum visit: her BP is on the visit and in Tracker.

**Built (D3a, Dec 9).** One PR, no split needed. What it does where the plan left room:
- **The grid** is decided by whom the visit is for (`visitParts` in `lib/visits.ts`). A born baby's visit from the birth day gets all four buttons. Any other visit gets What they said and Photo of a paper in one row, until D3b adds her Numbers. On a baby's visit still to come, A's line takes only the first row's place: Numbers and Shots stay unseen at their height, and What they said and Photo of a paper can be used before the day (lead decision in review). Caregivers get none of it.
- **The sheets** are one route, `app/visit/[part].tsx` (`numbers`, `shots`, `said`), registered as a form sheet like `log/[tracker]`. The sheet rebuilds the date the page shows from `at`, so a series date moved or made all day saves on its own day. Save closes the sheet and the toast offers Undo. Half-typed numbers, a shot name and the doctor's words wait in memory for the next time the sheet opens, so a swipe down loses nothing. What they said's photo button closes the sheet before Journal's editor opens.
- **Shots** offers up to 12 chips, newest first, from the names this baby already has, leaving out names already given on this date (`shotNames` in `lib/well-visits.ts`). The first time there are no chips, and the box takes the keyboard once the sheet is still.
- **Photo of a paper** opens the camera. When the camera brings nothing back (cancelled, not allowed, or a simulator without one), it offers Choose from photos and Choose a file. A photo that's too big, or one this phone couldn't keep, just says why.
- **Next steps** comes last. Book next moved there from the top. Add a follow-up is always offered on a visit. It makes an all-day reminder with `from_visit`, reminding that morning once reminders are on. Moved to the other space (Shared or Just me), it leaves `from_visit` behind and keeps `medical_visit: true`, as D0's `let_go_of_visit` does. That happens on the switch, again at Save, and in the outbox, which retries without the link when the API answers a related-space 422 or a deleted visit's 404. The ⋯ menu's "Make a follow-up calendar item" stays only for an event that is no longer a visit but still has old Follow up text.
- **Old visits:** notes from "Your own notes" are listed under What they said, marked "Your own note" or "A parent’s note". Old Results, Follow up and Note lines on the hero card are D3b's.
- On the phone, `from_visit` counts as a medical-visit field (`lib/prenatal.ts`, `lib/family-access.ts`), as D0 has it on the API.
- Simulator proof: iOS 18.5 only. Not run: iOS 26.5, dark mode, the largest text, and a caregiver's view.

**Built (D3b, Dec 10).** One PR, no split needed (about 270 lines of app code). With it, batch D is complete. What it does where the plan left room:
- **Her Numbers** (`components/visit-numbers.tsx`). Her own visit's grid is Numbers and What they said, then Photo of a paper alone in the second row. The sheet has a My weight / Blood pressure choice over the same `TrackerPanel` her Today tiles open, so the BP text is the reviewed one. It says "Only you can see this." under its title. A save is her own log in her personal space, with `event_id` for a visit in her own space and `own_event_id` for a family's (`numbersLink`). Like a baby's measurements, her numbers wait for the visit's day. The page lists them as "Your numbers", each marked "Only you can see this.", and the record page links back to the visit through either link.
- **Whose a visit is** (`visitMember`): its `for_member`, or for a visit made before D0, whoever booked it. The hero card says so ("For you", or "For Kami" by the bootstrap's name). Numbers is offered only when that's the reader. Leon on a visit he booked for Kami gets What they said and Photo of a paper, and her logs never reach his phone. `for_member` is set only in a family where the writer is a parent, so a caregiver's edit never sends it. A visit moved to Just me goes back to its writer, and Book next keeps the same parent.
- **"Who is it for?" on a visit:** Me, each baby, then the family's other active parents by name. The phone holds each family's parents (`familyParents`, by space and generation), read when she's a parent there and again when her place changes, so every door (Add → Visit, Calendar, Book next, Edit) names them from the first draw, offline too. They're pruned with the family, a new generation, or a demotion to caregiver. A form keeps the list it opened with, so no chip comes in late (UI-07). A visit already booked for someone shows their chip from the bootstrap's names. Me on a baby's visit the other parent made makes it the writer's (`for_member`).
- **Questions belong to a person** (`questionFits`): a baby's question fits only that baby's visit, and Save lets go of a visit picked before the question's person changed (`withFittingVisit`); a question left as it was keeps the link it has. A question asked as Me fits only a visit for the person who asked it (`created_by`), so general questions no longer fit every visit. Add → Question has a "Which visit is it for?" row that starts on the asker's own next visit, then the baby's next. Choosing a visit makes the question that visit's person's, and only visits in the space the question goes to are offered.
- **Add → Visit** is the last Keep tile. It opens `/edit?kind=event&category=appointment` as "Book a visit", with Doctor's appointment chosen and its own draft slot (`new:visit`). Calendar's hint no longer says "a visit".
- **Results, Follow up and Note** are gone from a visit's form. A box shows only while its field has words, or had words when the form opened, so emptying one doesn't make it vanish, and nothing is cleared. On the page, Results moved under What they said, Follow up to the top of Next steps, and the Note to just under the hero card. An event that is no longer a visit keeps them in its hero card as before.
- **Follow-ups** made from the visit (`from_visit`) are listed under Add a follow-up in Next steps, soonest first, each opening its event.
- **Review round (Neon, Dec 10):** `for_member` joined the caregiver-private visit fields, so a demoted parent's queued save can't send it. Her numbers' queued saves go again without her own link when the API refuses it, as notes do. Journal's "Add these questions" and a question's "Add to" offer the next visit that fits, not the soonest of anyone's. Add → Question's visit row defaults once and keeps a baby the link named or she picked. Her numbers need no baby profile, and an untouched Add → Visit form isn't kept as a draft.
- Simulator proof: iOS 18.5 with two parents in one family. Leon booked a visit for Kami through Add → Visit and saw no Numbers on it, before or after she saved hers. Kami booked her own visit, asked a question as Me (it started on her own visit), and saved her weight and BP from the visit, marked "Only you can see this" and in her Tracker. An older visit showed its Results, Follow up and Note read-only, and a follow-up was listed. Not run: iOS 26.5, dark mode, the largest text, and a caregiver's view (unit tests cover it).

### D-Birth: the Birth record feeds Shots and Growth

**Flow:**
- On the Birth record, the Hep B tick becomes a row: "Hep B shot · in Shots". Tapping it opens the shot record.
- The going-home weight box keeps its place, and its line says "Also on the Growth chart".
- **Files:**
  - `app/birth.tsx` and the birth Save path don't change.
  - The Hep B choice and the going-home weight both live in `components/hospital-fields.tsx` (lines 36 and 43-46), which the birth screen also uses. So D4 adds only optional props there: `hepBRow?: ReactNode` takes the place of the Hep B `Choice`, and `weightNote?: string` goes under the weight boxes.
  - The birth screen passes neither prop, so it draws exactly as now.

**Data:**
- **When it runs:** a parent's phone makes the real records when the Birth record is saved, and once when the baby's details first show `hospital.hep_b: true` or a `discharge_weight_g` with no matching record. That also covers what the birth screen and builds 61 to 69 save.
- **What it writes:**
  - **Hep B:** a `custom` with label "Shot", title "Hep B", `child_id` the baby, and no `event_id`.
  - **Going-home weight:** a `growth` with `weight` in kg and `weight_unit: "kg"`. `GrowthData.weight_unit` allows only kg or lb (`schemas.py:1037`), and grams to kg is exact. The chart shows it in her chosen unit as it does every entry.
- **One canonical payload,** so two phones make byte-identical creates:
  - It's built only from the stored details, never from what's on the form: kg is `discharge_weight_g / 1000`, the title is fixed, and the body is empty.
  - `occurred_at` is a fixed UTC instant, `YYYY-MM-DDT12:00:00Z` of the record's day, never local midnight or noon in a zone. Different units or time zones on two phones can't produce different payloads, which would be a 409 creation-hash conflict (`router.py:1301,1311-1313`).
- **Its day:**
  - The Hep B shot is on the birth date.
  - The weight is on `discharge_date`. With no discharge date it isn't made at all, and the Birth record says "Add the day you went home to put this on the Growth chart".
  - That keeps it off the birth date. A growth entry dated on the birth date counts as the birth measurement: it hides the chart's "At birth" point and is labelled as birth weight (`growth-chart.ts:96-97,133`, `child.tsx:44`, `doctor-summary.ts:57`).
- **It's marked as going-home, not birth.**
  - The marker is its fixed id, so no new data field is needed.
  - `birthEntries`, the chart's birth dedupe, the profile's "At birth" row and the doctor summary's birth line all skip it, even if a discharge date is later moved onto the birth date.
- **Fixed ids, without getting stuck:**
  - The id is a SHA-256 of the child id plus `birth:hep_b` or `birth:discharge_weight`, formatted as a UUID with version-4 and variant bits. `uuid` isn't a dependency (it appears only in npm overrides), so D4 doesn't add it.
  - It must be computed synchronously: `birthEntries`, `birthWords` and `measuredOn` (`growth-chart.ts:96,103,122`), `child.tsx:39`, `growth.tsx:36` and the doctor summary's `entriesIn`/`localEntries` (`doctor-summary.ts:57-63`) are all synchronous, and `expo-crypto`'s digests are async only. Resolving it in an effect would draw the wrong "At birth" row first and shift it (UI-07). So `lib/birth-sync.ts` carries a small pure-JS SHA-256 (no new dependency), and a test pins its output byte-for-byte against `expo-crypto`'s SHA-256.
  - Two parents' phones, or a retry, send the same create, and the API returns the existing row.
- **Answers that don't stay in the outbox:**
  - **A 409 conflict** (an older payload, a hand edit) or **a 410** (that id was deleted: `router.py:1304-1315` answers 410 for good) settles the queued create. It drops from the outbox with no error shown, and the phone marks that id done on this device.
  - **No re-creating a deleted record.** Once she has deleted the derived shot or weight, the reconcile never makes it again from the same details. Ticking Hep B again on the Birth record is her explicit action, so it creates a fresh shot with a random id. Changing the going-home weight edits the existing growth row (PATCH), or creates a fresh random-id one if it was deleted.
  - These rules live in a small `reconcileBirth()` with a "settled" set on the device, so nothing retries in the background.
  - Today a 409 save stays in the outbox with `error`/`conflict` (`lib/context.tsx:959-960`; 410 without files is already dropped at `:914-917`), so D4 also touches `lib/context.tsx` (the quiet settle for these ids) and `lib/models.ts` (the persisted settled set).
- **No doubles:** Well visits & shots and the Growth chart count records only, never the details booleans. Before making a Hep B shot, the reconcile looks for any shot named Hep B on the birth date and makes none if one exists.
  - That local scan can't see a hand-made Hep B shot another phone still has queued offline. So the Shots list and `recordedShots` count same-name, same-day shots for a baby once, newest kept, whichever phones made them. Nothing is deleted. Test: a fixed-id Hep B and a hand-made Hep B on the birth date from another phone show and count as one.
- **Changes:**
  - Changing the going-home weight on the Birth record edits that growth record too, and still writes `details.hospital`, so older builds and the doctor summary keep reading it.
  - **Edits from older builds:** builds 61 to 69 change only `details.hospital`. When a newer phone reconciles and the fixed-id growth record exists with a different weight or date, it PATCHes that record to match the details (the details are the source of truth for the going-home weight). When the details are cleared, the record stays and the Birth record shows "Still on the Growth chart · Remove", since the reconcile never deletes on its own. A growth record she deleted is never re-created (above). Test: an older-build change from 3200 g to 3300 g moves the chart point.
  - Unticking Hep B asks "Also take it off Shots?", with Undo, and never deletes on its own.
  - An older build unticking it leaves the shot, which is a known limit.
- **Older builds:** builds 61 to 69 see an ordinary shot and growth entry. No API change. This is a phone-side write of the user's own data, so it follows the guardrail's spirit: it only creates, uses fixed ids, runs only for a parent of that baby, never deletes on its own, and settles every 409 and 410.

**Built (D4, Dec 9, with the review round):**
- `lib/birth-sync.ts` holds:
  - the synchronous SHA-256, pinned against expo-crypto's digest;
  - the fixed ids;
  - the canonical payloads: kg from grams, the going-home entry titled "Going home", at noon of the day on the profile's clock as milestones are;
  - `reconcileBirth()`.
- Its saves carry `birth_sync`, and `lib/context.tsx` settles a 409 or 410 quietly only for those. Her own edits still go to review.
- `components/birth-sync-runner.tsx` (mounted in `app/_layout.tsx`) runs it in the background only:
  - after a whole sync pass since the profile was read;
  - online, with no pages or reset still to come;
  - never for a baby with a birth change queued, birth news or measurements held for Undo, or a birth change seen in the last Undo window. A birth saved with papers and then undone leaves nothing behind.
  - The Undo window runs on the monotonic clock (`performance.now()`), so a wall clock corrected forward or back while Undo shows neither ends it early nor stalls it. The runner never waits more than a minute before looking again.
  - A pass that ended with a sync error, or with Håfa unreachable, doesn't count.
  - It reads the babies as the API has them. Only the Birth record's own Save reads its pending change.
- `DeviceState.birthSynced` is the settled set: fixed id to the row standing for it, its baby, and the details last applied. It's pruned with the baby in `fencedState`, `withoutFamily` and `sanitizeFamilyAccess`.
- A going-home entry is moved to new details only when this phone applied other details before, or nobody has edited it since it was made. An edit she made in Growth stays on every phone.
- The Hep B row's "In Shots" counts any Hep B on the birth day. Only the Birth record's own shot (fixed id, or the one a re-tick made) comes off with "Take it off".
- Editing the going-home entry keeps its "Going home" title (`app/edit.tsx`), so one made again stays marked.
- "At birth" skips the going-home entry everywhere: the chart, the profile, the doctor summary and Today's birth-day welcome (`bornMeasures`). Growth labels it "Going home", and Tracker shows it without a clock time.
- Shots and the doctor summary count same-name, same-day shots once, with "Hepatitis B" read as "Hep B".
- `canChangeBaby` now needs a space this phone holds as a parent once spaces are listed.
- Differences from the plan:
  - `weightNote` is a `ReactNode`, so "Still on the Growth chart" can carry Remove.
  - The Hep B row is the tick with a one-line status and an Open button.
  - Parents whose profiles are set to different time zones send different creates. The second create then settles quietly as a 409 (lead's call).

**UI-07:** the row replaces the tick at the same height. The note under the weight box is drawn from the start, and is empty on the birth screen.

**Tests:**
- The payload is identical across units (lb or kg form) and two time zones.
- Fixed ids match across two simulated phones, and a second run makes no new row.
- A 409 and a 410 each settle with no outbox error.
- A deleted derived shot isn't made again, and a re-tick makes a fresh id.
- No weight entry is made without a discharge date.
- With a discharge date equal to the birth date, "At birth" still shows the birth weight and the going-home entry isn't labelled as birth.
- A hand-made Hep B shot on the birth date isn't doubled.
- The growth chart and recorded shots each count one entry.
- Caregivers never trigger it.
- `app/birth.tsx` isn't changed, and the birth screen snapshot of `HospitalFields` is unchanged.

### D-Find: Journal is writing only, care logs live in Tracker, one search

**Flow:**
- **Journal's chips** become Timeline, All writing, Notes and Doctor questions. "Care logs" leaves Journal.
- **Care logs** becomes its own pushed page, `/care-logs`. It holds today's history pager, with its All care, Feeds, Diapers, Sleep and Contractions chips and its own search.
  - Today and Tracker open it from their Care logs rows.
  - `/journal?filter=care` and `/care-history` redirect there, so older links still land.
  - The Journal footnote "Baby notes … are in Tracker" goes.
- **One search, on Tracker:**
  - A search pill in Tracker's header opens `/search`. The field is focused, with results grouped by day, newest first.
  - It covers notes, questions, visit text, What they said, logs, milestones and shots. Saved posts aren't included; Saved keeps its own search.
  - Taps: Tracker, search, type, then the result, so 3 taps plus typing.
  - Offline, it searches what's on the phone and says so in one quiet line.

**Data:**
- No API change. `GET /search` already takes repeated `kinds`, `child_id` with `include_general`, and pagination. Its caregiver filtering already hides visit-private fields and the parents' photo ids (`queries.py`).
- Rows still waiting to sync are merged in from the outbox, with the gallery's `mergeRows` rule.
- **Search matches the raw `data` JSON** (`cast(data, String).ilike`, `queries.py:112-114`), so "moment" or "true" can match a flag's name.
  - `lib/search.ts` drops a row on the phone when the words appear only in a JSON key or a flag value, and not in its title, body or a text field.
  - A page can therefore come back with fewer rows than asked for. The screen keeps loading the next page while it has fewer than a screenful and `has_more` is true, and never treats a short page as the end.
  - A server-side fix is follow-up work, outside D.
- Partners' private journals never show, because the API only returns readable rows.
- **Older builds** keep `/journal?filter=care` working on their own. Nothing is stored for this.
- **Built (D5, Dec 9):** Journal's chips are Timeline, All writing, Notes and Doctor questions, and the Tracker footnote is gone. `/care-logs` is its own page with Help in its header. `/journal?filter=` any care chip and `/care-history` redirect there with the chip kept, and `careLogs` (Today, Tracker, While you slept) points at it. Journal and Care logs share one history hook, `lib/use-history-page.ts`. The one search on Tracker is D6.
- **Built (D6, Dec 9):** Tracker's header has Search everything (a pushed Day's too), which opens `/search` with the field focused. It reads `GET /search` for every kind but Saved tips, across all babies, 30 rows a page. `lib/search.ts` drops a row whose words are only in a key, a flag or one of the app's own values (an id, a time, a zone, an enum such as `caregiver_observation`), and keeps reading pages until 20 rows count or `has_more` is false, at most 6 pages a step, then offers Load more. What's waiting to sync is merged over the API's rows with `mergeRows`. Offline or when the API can't be reached, it searches the phone's settled copy, and its one line under the field says so. Results are grouped by day, newest first, and each opens its record or event.

**UI-07:** search is its own pushed screen, so no field appears over Tracker. The result list replaces the empty state in place. Journal's chips lose one chip and keep their row height.

**Accessibility and iOS 18:**
- The search pill has the label "Search everything".
- Results are rows that use the record row's existing accessible text.
- Keyboard dismissal is interactive.

**Tests:**
- `lib/search.test.ts`: kinds sent, local merge, grouping by day, and caregiver rows passed through as the API gives them.
- A flag-only hit is dropped, and a short page with `has_more` loads the next one.
- Journal shows no care chips.
- Both redirects land on Care logs.
- Simulator: finding "Thursday's paper" and a BP log from one box.

### D-Overview: the baby's profile page

**Flow:**
- `/child?id=` opens an overview. "Edit details" at the top right pushes today's form (`/child?id=…&edit=1`). Adding a new baby (`/child` with no id) still opens the form.
- **The overview, in fixed-height cards, each opening its list:**
  - the latest photo (Photos & papers);
  - the next visit (the visit, or Add a visit);
  - the last growth with its date (the Growth chart);
  - shots so far as a count and the latest shot (Well visits & shots);
  - firsts as a count and the latest (Milestones);
  - the Birth record, so it isn't buried after day 14.
- **It opens from:** Settings → Your little ones (as now), Today's baby card (one tap), and the baby's name on Tracker.

**Data:**
- Read-only, built from what's already read: the gallery rule, `useUpcomingEvents`, growth records, `recordedShots` and milestones. No API change, nothing written.
- A caregiver sees what they can read: photos only where shown (#988), no Edit details and no Birth record papers.
- **Fixes the "At birth" label bug:** a checkup on the birth date that wasn't the birth entry reads as the checkup.

**UI-07:**
- Every card is drawn from the start at its height, with an empty line ("No visit booked") rather than a missing card.
- The photo loads into a fixed frame.

**Accessibility:** each card is one button with a full sentence ("Last growth: 8 lb 2 oz, Dec 20"). At large text the cards stack.

**Tests:**
- Overview cards for expecting, born and caregiver.
- Edit details reaches the form, and creating a baby still opens the form.
- Simulator on iOS 18.5 and 26.5.

**Built (D7, Dec 9):**
- `components/baby-overview.tsx` is the page: the newest photo in a fixed 220-point frame, then Next visit, Last growth, Shots, Firsts and, for a parent of a born baby, the Birth record, as rows drawn from the first frame. Each row's detail has a fixed number of lines (two for the visit: its name, then when). At 1.3× text and above the rows stack and the words wrap instead, since a cut-off line says nothing there.
- `app/child.tsx` opens it for a saved baby. The form is Edit details (`edit=1`, titled "Edit details"), a new baby, a stage chosen on Today, and a parent's baby with no date yet, which has only its setup to show (so Add's "Is [name] here yet?" and Tracker's "Add a date" still reach the form).
- **Where it reads:**
  - the photo from `useGallery`, so a caregiver's comes from what a parent showed them;
  - the next visit from `useUpcomingEvents`: an appointment on this baby, never her own visit on no baby;
  - growth, shots (`recordedShots`) and firsts (`keepsakes`) from the same reads their lists use.
- **"At birth" is one rule (`birthDay` in `lib/growth-chart.ts`, after review):**
  - the birth day's growth entries never count the going-home weight, or one taken at a checkup that day (`event_id`), which reads as that checkup;
  - `birthEntries`, `birthWords`, the chart's setup point (`measuredOn`), the doctor summary, Today's birth-day card (`bornMeasures`), Edit details and the overview all share it;
  - Growth doesn't label a checkup point "At birth".
- Setup's birth measures read in the unit of her newest measurement, as the chart does.
- Growth's setup "At birth" row opens Edit details for a parent, and the baby's page for a caregiver.
- **Before the birth,** Growth, Shots and Firsts say "Starts once [name] is here".
- **Links:**
  - Well visits and Milestones take a `child` param, as Growth does, so the overview opens them for its baby without changing the baby Today shows. A baby switch there stays on that screen.
  - Today's age card has "[name]’s page" right under its "Week 3" heading, above the facts.
  - Tracker's Day view has the baby's name as a quiet row above Care logs.
  - Settings lists every baby, a caregiver's too, and doesn't ask a caregiver to add dates.
- A file that turns out not to be a photo drops out of the overview's frame, and the next photo shows.

**Each child's home (#1205, Dec 15):** with two or more profiles, the overview names every sibling in a switch at the top. A switch changes the route's `id` only, so back and reload stay on that child and the baby Today shows doesn't change. Under the cards, the same page opens Well visits & shots, Care logs and Doctor summary for this child. Journal and Lists & routines need their own child filters before linking from here (#1206). From the second birthday an older child's page leads with Next visit, Shots, Well visits & shots and Doctor summary; growth, firsts (titled "Firsts & memories"), the Birth record and care logs from their baby years stay below. Nothing is inferred: shots are only those recorded, and growth is the last measurement with its date. A build made with `EXPO_PUBLIC_BABY_CHILD_HOMES=off` keeps the D7 overview as it was.

### D0: the API (additive, only where A hasn't done it)

D0 is one API PR, merged and deployed before the mobile slices that need it (D3b's Me numbers and Next steps). It deploys to production on merge, so the lead checks API and Recipes health afterwards.

**Files:**
- `api/app/domains/baby/schemas.py`, `router.py` and `lifecycle.py`, plus `access.py`, `queries.py`, `changes.py`, `moves.py`, `chat.py` and `ask_tools.py`.
- Every read, sync, search, Ask and move path has to apply the same rules, the way `readable_journal_children` is applied today (`router.py:259,981,1444,1683`, `changes.py:95`, `access.py:200-207`, `chat.py:471`, `ask_tools.py:289`).
- Expect about 400 lines with tests.

**1. `EventData.for_member`:** the application user id of the parent a visit is for.
- Omitted when unset, and kept by `PATCH_ADDITIONS["event"]`.
- It's checked only when a request sends it, or changes it from what's stored, the way `check_expecting` works (`router.py:205-224`). Then it must name an active parent of the event's space, or the caller's own id in a personal space.
- A parent who later leaves doesn't make the visit unsavable.
- It's in `VISIT_PRIVATE_FIELDS`, so caregivers never read it.

**2. `EventData.from_visit`:** the visit a follow-up came from.
- Same-space checked like `event_id`, and kept by `PATCH_ADDITIONS["event"]`.
- `let_go_of_visit` drops it when that visit is deleted.
- **Caregiver privacy:** follow-ups are `category: "reminder"` events (`app/event/[id].tsx:89`), not appointments. So `from_visit` joins both `VISIT_PRIVATE_FIELDS` and `VISIT_SIGNAL_FIELDS` in `access.py`. That means a caregiver's copy of a follow-up is treated as a medical visit everywhere: `/records`, `/changes`, `/export` and `/search` (through `queries.py`'s caregiver filter) strip it.
- A caregiver's PATCH can't set or clear it, the same way visit fields are refused today.

**3. A personal record pointing at a family visit,** only if A didn't already make this an API rule.
- **What's allowed:** a personal `journal`, or her own `custom` log (`her_log` labels), may have an `event_id` for an appointment in a family where the writer is an active parent.
- **Checked on write:** the writer's role must be `parent` and their membership active.
- **On every read,** a new `readable_visit_events(db, rows, access)` in `lifecycle.py` keeps the link only while the reader is that record's owner and still an active parent there. It's called beside `readable_journal_children` on every path listed under Files.
  - A link it doesn't keep is shown as absent, never as an error.
  - A parent who is made a caregiver, leaves, or is removed loses the link on the next read, and it's cleared on the next edit.
  - It's never written into the family space, and nobody else's read follows it.
- **Ask:** `chat.py` and `ask_tools.py` only cite the visit through a link `readable_visit_events` keeps.

**4. Moves:**
- **The event moves, and the follow-up pointing at it stays** (for example, it's Just me): `clean_links` (`moves.py:136-150`) drops its `from_visit`, as it already drops `event_id`.
- **The follow-up moves without its visit:** the destination check (`moves.py:214`) drops `from_visit` the same way.
- **create_family:**
  - Her logs stay personal (`moves.py:283` leaves `her_log` rows out of the move), while her OB visit moves to the family.
  - Today `clean_links` would then drop her logs' `event_id`.
  - D0 exempts exactly those: a personal `journal` or `her_log` row belonging to the actor who runs create_family, pointing at a visit moving into the family they become a parent of. Its `event_id` stays, and is readable under rule 3.
  - Anything else keeps today's behavior.

**Builds 61 to 69:** they never send these fields, and their edits keep them. Client 2 and 3 builds aren't legacy (`queries.py:10-16`: only a request with no client header, or client 3 with the family flag off, is). The legacy 422 for `event_id` (`no_event_link_from_legacy`) is unchanged and applies only to build 32.

**Tests:**
- Create, read and patch round trips for both fields.
- A stale build's edit keeps them.
- `for_member` is refused for a non-parent only when it's sent or changed.
- `from_visit` is absent for a caregiver on `/records`, `/changes`, `/export` and `/search`, and a caregiver's PATCH can't change it.
- A caregiver can't set `from_visit` either: a POST, or a PATCH of a non-medical event, that sends it is refused, since `caregiver_visit` (`router.py:1403`) only protects rows that are already medical.
- The cross-space link is refused for a caregiver, a non-member and another person's space.
- The link goes inert after demotion to caregiver, after leaving, and after the visit is deleted, on every read path including Ask.
- create_family keeps her logs' `event_id`.
- Moving a follow-up or its visit drops `from_visit`.

**No migration.** These are JSON fields in `data`.

**Built (D0, Dec 9).** A's link is `own_event_id`, which the API stored but never checked or followed. D0 made it the API rule above, under that name, rather than adding a second link:
- **Her link:** a personal note or her own log (`her_log` labels) may hold `own_event_id`. When it's new or changed, it must name a live event in a family she's an active member of, with a matching generation. A note may link while she's a parent or a caregiver there, which keeps #1027's caregiver notes: the caregiver can already read that event, and the note is theirs. Her own logs may link only while she's a parent there. Anything else is refused with a 422 that isn't the related-space one, so A's builds save the note again without it.
- **Reads:** `readable_visit_events` applies the same rule on `/records`, `/changes`, `/export`, `/search`, the 409 moved answer and both Ask paths. A link that no longer holds reads as absent, and her next edit clears it.
- **`/records?event_id=`:** lists her own notes from the visit while she's in its family, and her own logs from it only while she's a parent there. It never lists rows in a family where the caller is a caregiver by their `event_id`.
- **Any event, not only appointments:** A lets her keep a private note from any family event, so the rule doesn't require `category: "appointment"`.
- **create_family** turns her staying notes' and logs' `event_id` for a moving visit into `own_event_id`.
- **`for_member` and `from_visit`** are as specified. A caregiver sending either, on a POST, a PATCH or a series split, gets a 403, and their edits keep the stored values. A split checks `for_member` as an edit does. A parent's split states the new dates' data in full: older builds keep both by copying the series' stored data into the request, and one that leaves either out clears it. A caregiver's split keeps the stored values.
- **Caregivers** also never read `event_id` (on growth, shots or any row) or `for_member` on any event, in the API or in search.
- Tests: `api/tests/test_baby_visit_links.py`. One of A's tests now expects D0's rule that a deleted visit's link goes inert.

### Slices and build order

Each slice is about 500 lines of real code or less, its own PR, and based on `main` once its dependencies are merged. There's no stacked chain. Only one worker drives a simulator at a time, under the verify-baby lock.

| Slice | What | Main files | Needs merged first | Size |
|---|---|---|---|---|
| **D0** (built Dec 9) | API fields, caregiver privacy, the cross-space visit link on every read path, moves | `api/app/domains/baby/schemas.py`, `router.py`, `lifecycle.py`, `access.py`, `queries.py`, `changes.py`, `moves.py`, `chat.py`, `ask_tools.py`, tests | A | ~400 |
| **D1** (built Dec 9) | Entry rules and the shared editor: Photo mode with its strip, About, First, Worried, Show on Today, kind and space settled at Save | new `lib/entry-shape.ts`, `components/journal-composer.tsx`, `app/edit.tsx` (journal branch and save) | A, B, C | ~500, tight |
| **D2** (built Dec 9) | Doors: Add shows Photo and Note; retire Journal, Moment, Journal photo, Health concern, Note and Custom from Add, and Today's "Keep a moment" row; Today, Milestones "Add a first", Welcome and Photos & papers open Photo; the old Note tile opens Note; Me concerns off the baby's summary | `app/add.tsx`, `lib/trackers.ts`, `app/milestones.tsx`, `components/this-week.tsx`, Today index, `app/photos.tsx`, `app/what-shows.tsx`, `lib/doctor-summary.ts` | D1 | ~350 |
| **D3a** (built Dec 9) | Visit page: Questions, the four buttons and their sheets, saved rows, Next steps with Book next and follow-up; vaccine-card button and Your own notes retired on appointments; baby Numbers; Shots from recorded names | `components/visit-sections.tsx`, new `components/visit-actions.tsx`, `components/visit-shots.tsx`, `app/event/[id].tsx` (page body), new sheet routes, `app/_layout.tsx` | A | ~500, tight |
| **D3b** (built Dec 10) | Me visits: her Numbers sheet, questions by person, Add → Visit, Results/Follow up/Note retired on the form (legacy read-only), follow-ups listed, the hero card's legacy lines | `components/event-fields.tsx`, `lib/visits.ts`, new `components/visit-numbers.tsx`, `app/add.tsx` (one tile), `app/edit.tsx` (the `category` param), `app/event/[id].tsx` (hero card) | D0, D1, D2, D3a | ~450 |
| **D4** (built Dec 9) | Birth record to Shots and Growth | new `lib/birth-sync.ts` (with a sync SHA-256), `lib/context.tsx` (quiet 409/410 settle), `lib/models.ts` (settled set), `app/birth-record.tsx`, `components/hospital-fields.tsx` (optional props only), `lib/well-visits.ts`, `lib/growth-chart.ts`, `app/child.tsx` (the At birth row's filter), `lib/doctor-summary.ts` (birth line) | A, B, C | ~400 |
| **D5** (built Dec 9) | Journal is writing only; the Care logs page and redirects | `app/journal.tsx`, new `app/care-logs.tsx`, `app/care-history.tsx`, `lib/use-open-journal.ts`, `app/_layout.tsx` | C | ~350 |
| **D6** (built Dec 9) | One search on Tracker | new `app/search.tsx`, new `lib/search.ts`, `app/(tabs)/tracker/index.tsx` (header only), `app/_layout.tsx` | A, B, C | ~400 |
| **D7** (built Dec 9) | The baby overview | new `components/baby-overview.tsx`, `app/child.tsx`, `app/settings.tsx` row, Today baby card link, `app/(tabs)/tracker/index.tsx` (the baby's name) | B, C, D4, D6 | ~450 |

D1 and D3a are each close to 500 lines. If either runs over, it splits at a natural line and the split is noted in its PR:
- D1: the Photo mode strip and switches in one PR, the save mapping and placement in another.
- D3a: the page and buttons in one PR, the sheets in another.

**Order once A, B and C are merged:**
1. **Wave 1, in parallel:** D0, D1, D3a, D4, D5 and D6. D3a waits only for A, so it can start as soon as A lands. They share no file except `app/_layout.tsx` (D3a, D5, D6), where each adds its own `Stack.Screen` lines. Whichever merges second rebases those few lines.
2. **Wave 2:** D2 after D1. D7 after D4 and D6.
3. **Wave 3:** D3b after D0, D1, D2 and D3a.

D1 and D2 are the risky core. They go to TestFlight together and get Kami's eyes before D3b. D5, D6 and D7 can ship in any build.

**Shared files to watch:**
- **`app/_layout.tsx`:** D3a, D5 and D6 each add route lines. That's a rebase only, as above.
- **`app/edit.tsx`:** D1 (journal branch and save), then D3b (one `category=appointment` param for Add → Visit), in that order.
- **`app/add.tsx`:** D2, then D3b's single Visit tile.
- **`app/(tabs)/tracker/index.tsx`:** D6 (header search), then D7 (the baby's name opens the overview).
- **`app/event/[id].tsx`:** D3a changes the page body under the hero card. D3b changes only the hero card's legacy Results, Follow up and Note lines.
- **`app/child.tsx`:** D4 changes one filter in the At birth row, then D7 adds the overview.
- **`lib/doctor-summary.ts`:** D2 (the concerns filter) and D4 (the birth line). Different functions; whichever lands second rebases.
- **`app/(tabs)/(today)/index.tsx`:** D2 removes the Keep a moment row, and D7 links the baby card. Whichever lands second rebases.
- **D2 also touches `app/photos.tsx` and `app/what-shows.tsx`,** which B changes. D2 starts after B is merged.

### Later, outside D

- **A vaccine schedule for Shots chips.** It would need medical review first (the Nov 7 agent review covered visit ages only). It would also need a dated source, the private-family gate in `health-release.cjs`, and Leon's go. Until then Shots offers only names the family has recorded.
- **Server-side search over text fields only,** so a JSON key never matches.
- **Pinning photos on Today's strip.**

### Risks

- **`app/edit.tsx` is 1,143 lines and carries most of the sharing rules.**
  - D1 keeps the kind switch in a pure `lib/entry-shape.ts`, and changes only the journal branch, the save mapping, and the one `stampedDraft` call made without the held draft when the kind changes.
  - Review checks that `settledChoice`, `stampedDraft`, `choiceFor` and the draft-slot rules are otherwise unchanged.
- **First flips between two spaces.** A moment follows the sharing choice, and a first follows its baby. At Save the space is recomputed through `spaceForNew` when the kind changes (D-Photo). A family parent on Just me with First on, and a caregiver, are the named tests.
- **Show on Today needs uploaded ids.** Offline, the photos join the strip after sync. The toast says "on Today once it's synced" while offline.
- **Birth records from two phones:**
  - The canonical payload and fixed ids keep them to one row.
  - A 409 or 410 settles quietly, and a deleted one is never made again.
  - An older build unticking Hep B leaves the shot, which is a known limit.
- **Search** drops flag-only matches on the phone, so pages can come back short (D-Find).
- **A's choices for "Me" and the private link** decide how much of D0 is needed. The D0 brief starts by reading A's merged code.
- **D0 touches every read path.** A missed path would leak a visit link or a follow-up's link to a caregiver. The D0 tests cover each path by name.
- **Retiring Add tiles** can surprise someone with muscle memory. The Add sheet's "Keep" section keeps its place, with Photo and Note first.
- **Health wording:** the BP text and well-visit ages are reused exactly as reviewed. No slice adds medical words, and Shots suggests no vaccine names of its own.

### Decisions for Leon or Kami (building goes ahead on the default)

1. **"Photo" or "Memory"** for the button. Default: **Photo**.
2. **Today strip when full:** newest first, the oldest drops off past 12, and no pinning in D. Default: **as stated**. Pinning needs a field on `today_photos` and is later work.
3. **Kami's numbers on her visit:** private to her, like her Today tiles, or visible to Leon? **Leon's default: private to her,** with "Only you can see this" on her numbers sheet.
4. **Who books whose visit:** in a family, the chips are Me, the other parent by name, and each baby. Default: **as stated**, with D0's `for_member`.
5. **Can a saved Moment become a First later?** Default: **no**. The kind is fixed once saved, and she adds it again with First on.
6. **"Worried about this" for Me** (a pregnancy worry). Default: **yes**. It goes in her own visit's doctor summary.
7. **Caregivers get Photo** as their own entry, and First as a family milestone. Default: **yes**.
8. **The overview's entry point:** Today's baby card plus Settings. Default: **both**.
9. **Unticking Hep B on the Birth record** asks whether to take it off Shots. Default: **ask, with Undo**.
10. **Old Results, Follow up and Note text** stays shown read-only on the visit, and is editable only while it has text. Default: **as stated**.

### Acceptance for the whole batch

- Every slice runs `npm test`, `npm run typecheck` and `node scripts/check-ui07.mjs` in `baby-mobile/`. D0 runs the Baby API tests on a throwaway Postgres database.
- Each slice has simulator proof on iOS 18.5 under verify-baby. D1, D2, D3a and D7 also run on 26.5, at the largest text, and in dark mode.
- Before D ships to TestFlight, the lead runs the audit's two journeys again, end to end:
  - a new photo on Today in 3 or 4 taps plus picking;
  - a baby checkup and Kami's own visit, each fully recorded from the visit page.
- They are recorded against the walkthrough's counts: 11 taps and 9 doors for a photo before, and the visit page's 4 cameras and 6 text boxes.
- `./scripts/check.sh` passes before the last D PR is called ready.

## Video clips (plan, Dec 20)

Leon: "I want to be able to upload as long of a video as we'd want - and it just uploads in the background." A parent
attaches their own clips to a moment, milestone, journal note or visit. The upload carries on with the phone locked and
picks up where it stopped. There is no length limit, only a family allowance.

### Slices

| Slice | What it does |
| --- | --- |
| **(a) API** (built, flag off) | Upload sessions straight to S3 in parts, checks at the end, expiry, allowance, migration 078. Nothing to notice yet. |
| **(b) Phone: pick and upload** | Videos in the Photo editor, notes, milestones and visits. Each part is one PUT in an iOS background session. Progress on the item, retry, resume after a relaunch, and "still uploading" until it's in. Bootstrap says whether videos are on, so a build never offers what the server refuses. |
| **(c) Playback** | A short-lived signed URL, so the player can seek without downloading it all; a still frame as its tile; a full-screen player. Until then `GET /attachments/{id}` answers 409 for a video. Needs `expo-video`, so a new native build. |
| **(d) Same rules as photos** | Recently Deleted, export, product deletion and what a caregiver sees, checked for videos. Known gap to close: a move between spaces and a private recovery both copy a file through the API, so they refuse a video that has to be copied (S3 can copy it itself). |
| **(e) Storage** | Settings shows what videos and photos use, and the biggest clips to remove. |

### Capture quality: 1080p HEVC at 30 fps by default

Apple puts 1080p at 30 fps at about 60 MB a minute, 4K at 30 fps at 170 MB and 4K at 60 fps at 400 MB. An hour is then
about 3.6 GB at 1080p against 10 to 24 GB in 4K: less of the allowance, and hours less uploading on home Wi-Fi. 1080p still
fills a phone or a TV. So slice (b) exports anything larger down to 1080p, never enlarges a smaller one, and offers
"Original quality" for the few that matter. The original stays in her photo library either way.

### The API (slice a)

All under `/api/v1/baby/attachments/videos`, with the usual space and generation headers:

- `POST` `{id,name,mime_type,size}` reserves room and opens the upload. `video/mp4` and `video/quicktime` only. Sent again
  with the same id, it's the same upload.
- `POST /{id}/parts` `{numbers:[…]}`, up to 100 at a time, returns a URL per part. Each takes one PUT of exactly that
  part's bytes and no added headers, and never the account's sign-in. (A relative URL is the development folder's; that one
  takes the usual headers.)
- `GET /{id}` says which parts storage has, so a phone that lost its place can resume. 410 if storage has dropped the upload.
- `POST /{id}/complete` checks every part against the declared size, joins them, then checks the joined size and that it
  starts like a video of its type (a whole MP4 or QuickTime header, and a brand on the list in `media.py`). Parts
  missing: 409 `baby_video_incomplete` with their numbers. Not a video: 422, and it's erased.
- `DELETE /{id}` stops an unfinished one. 410 anywhere means it's gone or expired: start again with a new id.

The clip is an ordinary attachment that isn't `ready` until it completes, so who may see, attach or delete it is the rule
photos already have. An unfinished one is its uploader's alone: every file route answers anyone else as if it
didn't exist. An upload expires a week after the phone last asked for URLs. Its own cleanup job then erases it, and
finishing completes that job, so cleanup can't reach a finished clip. Stopping one, or refusing it at the end, makes that
same job due now, so there's only one to watch. `python -m app.baby_video_cleanup` counts unfinished uploads, and with
`--apply` retries cleanups that gave up.

For slice (b): JavaScript doesn't run while the app is suspended, so queue every part of a batch at once rather than one
after the last. URLs last a week for this reason. Complete the clip and save its entry in the same wake: as with any file,
one that nothing uses for a week may be cleared.

### Allowance and cost

`BABY_VIDEO_ALLOWANCE_GB`, 100 by default: about 28 hours at 1080p. It's per family, with a separate one for each personal
space, and photos and papers keep their own 250 MB. It's checked on every way in: a new upload and a move answer 429
`baby_video_storage_full`, and a restore 429 `no_room`. Unlike photos, a video in Recently Deleted still counts for its 30
days, because S3 still holds it and bills for it. Otherwise uploading, deleting and uploading again could store many times
the allowance. So restoring one always fits, unless the allowance was lowered since, and Delete now frees its room at once.
Slice (b) needs to say so when a family is full: deleting a video isn't enough until it's erased there too.

At S3's $0.023 per GB a month, a full family costs about $2.30 a month and a typical 10 GB about $0.23. Sending costs
almost nothing (an hour-long clip is about 220 requests, a tenth of a cent). Watching is the cost to keep an eye on from
slice (c): $0.09 per GB after AWS's free 100 GB a month, or about $0.32 to watch that hour once.

### Turning it on

The week-long URLs assume the API signs with a static IAM user key, as it does now. A URL signed with temporary
credentials (an assumed role, or anything else from STS) stops working when they expire, whatever length it asked for. So
before moving the API to a role, shorten `WINDOW` in `videos.py` or have the phone ask for URLs more often.

1. Deploy, then apply migration 078 with its restore point.
2. Give the API's AWS key `s3:AbortMultipartUpload` and `s3:ListMultipartUploadParts` on the bucket's objects, and
   `s3:ListBucketMultipartUploads` on the bucket. Do this before the flag: with it on, Baby media cleanup needs them.
3. Add a bucket lifecycle rule for `baby-private/` that aborts incomplete multipart uploads after 30 days. It's the
   backstop for a part that lands just after its upload was dropped.
4. Check that the deployed API counts videos in Recently Deleted against the allowance (`has_room` in `videos.py`). It's in
   the same PR as the uploads, and the flag must not go on without it.
5. Set `BABY_VIDEO_UPLOADS_ENABLED=true`, then send and finish a synthetic clip, attach it, delete its entry, and use Delete
   now in Recently Deleted.

To roll back, turn the flag off: none can start, and any under way can still finish. After a code rollback, finished clips
stay stored but list at size 0 and don't open, and only the lifecycle rule clears unfinished parts. Leave 078 in place; its
revert refuses while any video exists.

## Voice typing in Ask (plan, Dec 23)

Tap the mic in Ask, talk for as long as needed, and the words land at the end of what's typed, to read and change
before sending (Done), or sent in the same tap (Send now). Done is the prominent one, in Send's place, because a
misheard dose or name is caught in the box rather than after Ask answers it. Recording and transcription live in
`lib/dictation.ts` (decisions, no native code; the module is behind ports), `lib/use-dictation.ts` (one text box's hook, reusable for journal
notes) and `components/dictation-bar.tsx`; only Ask uses them so far.

- **API contract (v2).** `POST /dictation`, multipart `file` (mono AAC .m4a) and `request_id` (UUID), answers
  `{request_id, text}` with the whole transcript. The server splits, transcribes in parallel and joins one upload; the
  app sends a long talk as parts of a few minutes each, one request per part. Codes: `ai_consent_required` 403, `dictation_unavailable` 503,
  `dictation_too_long` 413, `dictation_no_speech` and `dictation_unreadable` 422, `baby_ai_daily_limit` 429, and
  `dictation_request_conflict` 409 (a `request_id` reused with other audio, #1364), all under `detail.code`. A
  conflict is a bug guard: the audio stays, the part goes once more with a new ID, and a second one is shown like any
  server failure, with Try again. Each part's request waits at least 270 s (the server's own limit is 240 s), plus
  time for a slow upload, at most 10 minutes; the native upload uses that same figure and has no shorter limit. A busy server answers 429 `RATE_LIMITED` with `Retry-After`: the app waits it out and sends
  the same request again up to three times before saying so; its wait holds back the next part, even on the last try.
  Bootstrap `dictation: {available, max_seconds, max_bytes}`; missing or false shows no mic. `max_seconds` (7200) is
  the whole recording's ceiling, every part, Pause and Continue together, which the app keeps: there for a mic left
  on, so the copy never reads as a limit on talking. Two minutes before it the bar says the mic will stop by itself
  and keep everything; at it the recording stops and is kept. It's never compared with one part. `max_bytes` (8 MiB)
  is the server's cap on one part's request, which is sent whole (with 10 minutes); parts roll by 5:30, about 1.3 MB,
  and one over it comes back `dictation_too_long`. Sign-out (and one finished at launch) sends
  `DELETE /dictation/session` before Clerk's sign-out, whether or not push is on: beside the cleanup, at most 2.5 s,
  failures and an older API's 404 ignored, skipped offline; the audio on the phone is wiped regardless. Bootstrap `ask.max_question_chars` (60000; missing means 4000) and Ask's 120000-byte
  request guard, which dense emoji can reach first, are read only in `lib/ask-limit.ts`; over either, the words stay
  and Send waits. Uploads are mono AAC in .m4a, sent as `audio/mp4`.
- **The recorder (iOS only).** A first-party module, `modules/hafa-baby-dictation`, owns the microphone, the audio
  session and the files. An AVAudioEngine input tap writes mono AAC .m4a at about 32 kbps into
  `Library/Caches/HafaBabyDictation` (excluded from backup; never the App Group). It rolls to a new part between two
  buffers, with no gap: after three minutes at the next pause, or by five minutes at the quietest recent moment. Every
  closed part is complete on disk. The rolling and file logic is plain Swift tested on the host
  (`plugins/__tests__/BabyDictationTests.swift`). Android and the web show no mic, and Android blocks `RECORD_AUDIO`.
- **Nothing restarts on its own.** A call, Siri, an alarm, a new microphone, an engine change, a media services reset, a
  stall, a full disk, locking or leaving the app stops the recording and keeps every part; only her tap (Continue or
  Resume) turns the mic on again. Pause closes the part and releases the session so other audio resumes. A file is
  closed under a background task. No background audio mode. Four minutes of quiet pauses and asks if she's still there.
- **Sent as she talks.** Each finished part is uploaded while she keeps talking, one request at a time per account,
  each with its own `request_id`, through the module's own ephemeral URLSession streaming from the file (the token
  is in that request only; nothing is copied or cached). A busy server's `Retry-After` holds back the next part too.
  Done sends only what's left, and the words are joined in the order spoken. Cancel stops the parts not yet sent and
  drops every word, but can't call back parts already sent; the first-tap notice and Privacy say so.
- **Never lost to a failure.** Network, server, timeout, rate and consent failures keep the audio and offer Try again
  with the same request IDs; only parts without words are resent. A part the server can't read, or one iOS cleared
  from the phone, is left out, marked `[part missing]` where it was, and said; the rest still lands. A stretch the
  phone itself couldn't save (the module's `lost`) stops the recording, is said at once and is marked the same way
  next to the parts kept, on a roll, Pause or Done, with how long it was. An address the build won't send to
  (`refused`) keeps the audio with no Try again. Upload ids are a fresh UUID per attempt. Send now only
  sends a complete transcript: with a part missing, the words go in the box for her to check. After a consent, daily
  limit or sign-in failure nothing more is sent while she talks; Done waiting on a part already on its way shows its
  progress and waits, and doesn't send it again the moment it gives up. Cancel while transcribing keeps the recording.
- **One recording, one chat.** A recording is bound when it starts to the account, its enrollment generation, the
  child and the chat (`Binding`), and that's saved with its parts. Its words go into that chat's box only, checked
  against the live session at the moment they land; anywhere else they wait for her there and never send themselves.
  After every wait on the phone the controller asks the module what it's really doing, and a `stopped` event is never
  dropped. Parts are ordered by the app's own saved index (the module's sequence restarts every launch), so recovered
  parts come first and Continue adds after them. A closing screen lets go of the mic before the next one starts.
- **Files.** A small session file per recording lists its binding and parts (request IDs, names, lengths, order; never
  words) in `lib/dictation-files.ts`. The module keeps these files in its own folder (`sessions/`, through `index*`),
  protected until first unlock like the audio, so a locked phone can still read and write them. A chat offers only its own recording, once it has been shown and its context has
  resolved, and leaves every other chat's alone. A recording is deleted only when its words reach the box, she
  discards it, she signs out, her Baby data is erased (here or on another phone), she turns AI permission off, it's
  from an older enrollment generation, or it's more than 7 days old; Privacy says so. If the app is killed mid-talk,
  the part being written is lost and the finished parts are offered with a line that the end may be missing. The
  module names every part for its recording (`part-<session>-<part>.m4a`, the session id passed to `start`), so a
  part the phone closed properly that the app never got to list, as when she locks the phone and iOS ends the app,
  joins only the session its name says, when that session is saved, isn't open now and nobody holds the part;
  otherwise it's deleted, never shown. A stopped session none of whose parts is left goes. A delete the phone
  refuses is remembered for the rest of that run: nothing it was taking is offered again, and the next pass deletes
  it. Every save, forget and sweep of the session files goes through one queue; a sweep reads what's live and held
  just before it deletes.
- **A locked phone, and before first unlock.** Missing means none; read but invalid means broken. Any other read or
  list failure, of the index or of a part's details or bytes, means unknown: that pass deletes nothing, offers
  nothing, and the next one tries again. The sweep runs at launch and each time the app is really in front. A screen
  closed while its save can't be written keeps holding its parts and owes the save. It stays owed until it's
  written or the next screen for that chat takes it over, and that screen deletes the closed one's index once its
  own is written. Every sweep and recovery writes owed saves first, and never calls an owed recording cut off. AI
  permission off while the index can't be read is owed too, and it spares what she recorded after saying yes again.
  Sign-out and erase read nothing: the module deletes its folder, index and audio together. A wipe the phone
  refuses is owed and done first by the next pass. It takes everything from before it, but not what was saved or
  held after it, and a newer wipe refused while one is being settled stays owed. Every call that can end or change
  a recording holds the phone until it has answered, refused or not, and one turn more: a start (with what it
  discards if called off), pause, resume, stop, discard, a screen closing, and a wipe until its deletes answer. No
  screen starts recording until then, so a late answer (Cancel, then the mic at once) never lands on the next
  recording, and a start fails with the usual words after 10 seconds if the phone never answers. A screen whose start
  hasn't answered takes nothing from the phone yet. A screen open through a wipe drops what it holds, words included, and
  records again only as a new session, so no part from before can join it by name; what she records after it is kept
  as usual. Not covered: a wipe whose index delete the phone refuses, then iOS ending the app before any later pass.
  The index it couldn't delete is read again at the next launch, since only that same disk could say it was owed. Erased on another phone, or erased and started again there (a newer
  enrollment generation), the app wipes dictation first, before the slower cleanup; an older answer never does. On a binary without the module, the app deletes the folders by
  path. Not covered: a recording made while the index can't be written, followed by iOS ending the app before it
  can be written. Once the phone has been unlocked after it started, locking it no longer stops the index from
  being written.
- **AI permission, as it acts.** Recovering a recording, Use this, Continue, Send now, Try again and every early send
  look at permission at that moment. When a bootstrap the app merged says it's off (set here or on another phone, even
  while this app was closed), that account's kept recordings go; a cached, failed or offline bootstrap never deletes
  anything.
- **One recording at a time.** Delivering, discarding, or finding nothing to add resets everything of that recording,
  so nothing of it shows in, marks or blocks the next. A loss with nothing kept says the phone couldn't save what she
  said, never "No words came through". Every notice is spoken (iOS doesn't read a changed line), a loss only once.
  Leaving Ask while Send now works leaves the words in the box, not sent. `lib/dictation-model.test.ts` walks seeded
  sequences of taps, phone events, failures, chats, accounts, permission, the phone locking, refused deletes, a sweep
  listing mid-recording, a new enrollment, launch sweeps and iOS ending the app, over the real files layer, in the
  app's own order (the next screen is made while the last lets go, and sync and sweep run side by side), with each
  of the phone's answers to a start, pause, resume, stop or discard able to come steps late, or reach it behind later
  calls. It checks the invariants after each step, false "cut off" notices included. 41 seeds of 60 steps and ten
  of 100 steps run each time; 1000 seeds of 100 steps passed on Dec 24, after the fixes for seeds 54, 189, 353, 443
  and 897, and again with the late answers, after the fixes for seeds 587, 688 and 915.
- **Operator.** App Store privacy: add Audio Data (collected, used for app functionality, not linked to tracking).
  Ships in the next native build (the new module changes the fingerprint).

## Older children

A school-age child should have a place for old memories and new milestones,
visits, growth and questions alongside a newborn. The child’s home already
leads with visits, shots, results and Doctor summary from age two. It links to
the child’s journal and keeps the Birth record and early care history available.

On iOS 26.5 against a disposable local API database, we added a newborn and a
seven-year-old in the same account space. The older child’s school checkup
reopened with the saved visit measurements. The photo picker stalled the iOS
driver after we reached “Add a first.” The remaining tab, Birth day and chart
findings come from source inspection and the chart tests. Shared-family
membership and live Ask replies still need a device pass.

Each row below is a separate PR of about 500 lines of code or fewer.

| Area | What a parent sees on the baseline | Proposed PR |
| --- | --- | --- |
| Growth | A school-age measurement saves, then shows “Outside this chart.” Only the birth-to-two WHO chart is available. | **This PR.** Default to CDC stature, weight and BMI-for-age charts from the second birthday. Keep infant history on its own WHO chart. |
| Today and Tracker | The profile shows an age in years, but the born-child defaults still lead with feeding, diapers and sleep. The care glance can say “No recent feed” for a school-age child. | Use age-aware defaults so appointments, memories and growth lead. Keep explicitly enabled trackers, running timers and older logs reachable for that child. |
| Firsts and Journal | “Firsts & memories” opens the checklist at 5 years, the final CDC list. “Add a first” opens the Photo editor and picker. The profile also links to the child’s Journal. | Open to saved firsts for school-age children and offer a text-first “Add a milestone” with an optional photo. Keep earlier CDC checklists accessible as history. |
| Doctor visits | Visits, results and numbers are reachable from the child’s page. Visit numbers still ask for “Length” and head circumference. | Offer the older child’s visit from Today and Tracker, and use standing height in the visit and growth forms at the measurement’s age. Keep notes and numbers linked to their visit. |
| Profile setup | “Add a baby profile” defaults “Baby’s here” to today. A past birth date is accepted. Pregnancy due-date and live labor cues are gated by the current pregnancy. | Offer a born-child path that asks for their birthday first and leaves newborn questions optional. Keep the birth-date link and the historical Birth record easy to find. |
| Birth history | Birth record and “At birth” are reachable. The historical Birth day editor still says “Tap each one as it happens” and its quick actions use the current time. | Give past Birth day entries a date-first editor so a parent can fill in older memories without creating a step dated today. Keep today’s quick labor logging intact. |
| Saved | The library supports child filtering. Its timing empty state still explains pregnancy weeks and baby ages. | Lead with saved items and categories for a school-age child, with age-neutral timing copy where available. |
| Ask | Child context is selectable. Profile prompt and safety wording still refer to “baby,” and some routes have infant-specific rules. | Start with age-aware wording and child-context tests. Review and evaluate age-specific safety routing in a separate PR with mixed-age siblings before enabling changes to it. |

The school-age chart uses the 2000 CDC Growth Charts from the CDC’s National
Center for Health Statistics. We read the
[stature](https://www.cdc.gov/growthcharts/data/zscore/statage.csv),
[weight](https://www.cdc.gov/growthcharts/data/zscore/wtage.csv) and
[BMI](https://www.cdc.gov/growthcharts/data/zscore/bmiagerev.csv) LMS files on
December 20, 2026. The [original data](https://www.cdc.gov/growthcharts/cdc-data-files.htm)
are available free of charge. Use of these data and links does not imply
endorsement of Håfa Baby or Shimizu Technology by CDC, ATSDR, HHS or the United
States Government.

## Stats: reading any day

A parent saw "275 ml" for the last 24 hours, wanted yesterday's number, couldn't find it and gave up. Stats read
rolling ranges (24 hours, 7 days, 30 days), so a plain day meant setting two custom dates.

Taps from Stats open, counted in the code:

| Question | Before | After |
| --- | --- | --- |
| How much milk yesterday? | 7, and two date wheels | 1: the back arrow |
| How did last night's sleep go? | 1: 24 hours | 0: the Last 24 hours line keeps the night whole |
| How many pee and poo diapers yesterday? | 1, then count the list | 1 |
| Today against yesterday? | 0 for counts; 14 for milk | 1 |
| A day last week? | 7, and two date wheels | 3: Week, back, then the day's bar |
| The 24-hour intake for the pediatrician? | 1 | 0: beside today |

- **Day** is the default: midnight to midnight on the family's clock, the same day Today's and Tracker's summary lines
  count. Today reads "so far". A sleep across midnight is split, and the Sleep card says so.
- **Week** and **Month** are the last 7 and 30 days including today, and the arrows step by that many days. Calendar weeks
  and months would be nearly empty on a Sunday or the 1st.
- **The bars** show milk per day beside feed counts. Tapping one opens that day's totals, and Week goes back to the same
  week. Each list of logs leads with what it adds up to.
- **The last 24 hours** stay as one card under today, which is also what helps at 1 am, when today has hardly begun.
- **No API change.** A day is `GET /care/stats?range=custom` with the same `from` and `to`. The 24 hours are a second read.
- Stats doesn't total pumping, medicine or temperature: the API doesn't add them up. They're in Tracker's Day view.

## Construction and ownership

1. API core, models, additive migration, owner/revision/idempotency boundaries.
2. Capture/import processing, private attachments, evidence search and AI.
3. Independent `baby-mobile/` Expo app, complete native journeys and recovery.
4. Integrated native acceptance and full repository gate; independent review.
5. Small coherent PRs, merge readiness, restore point/migration, shared API deploy
   verification, independent bundle/project registration, signed TestFlight build.
6. Verify exact build source, Apple processing and internal tester availability.

## Required acceptance ledger

All initially `not_run`; agent executes on isolated fixtures. Physical-device-only
coverage remains explicit if unreachable. Record exact commit/build and evidence
in `.codex/qa/` during execution. No screenshots/test counts substitute for journeys.

- B01 Sign-in, onboarding and child creation/reopen; no household prerequisite.
- B02 Owner isolation, account change, revoked consent and deleted-product fencing.
- B03 Real link/text/image/PDF/video intake; processing, missing evidence and retry.
- B04 Cold/background recovery and repeated submissions produce one saved source.
- B05 Search an old source by words inside it; preserve library filters on return.
- B06 Journal with photo/document, edit/reopen and selected doctor-question summary.
- B07 Feeding/sleep/diaper quick logs, corrections, backdating and history.
- B08 Offline entry, restart, automatic sync, conflict recovery without silent loss.
- B09 Checklist and schedule import/review; no automatic reminder activation.
- B10 Notification permission, scheduling, edits, completion/cancel and timezone.
- B11 General/focused AI, history, correct citations, missing evidence and safe errors.
- B12 Review/apply an AI proposal; no record mutation before explicit acceptance.
- B13 Private attachment reads, export, Baby product-only deletion, and shared
  whole-account deletion. Product-only deletion removes Baby records, profiles,
  attachment metadata, imports and conversations, and queues private-media
  deletion. Verify the private files are removed after cleanup completes. It
  fences older generations while retaining the shared account and other products.
  Whole-account deletion removes Baby records, profiles, attachments, imports and
  conversations, queuing external identity/media cleanup; anonymous cost totals
  remain for the global spending window. Also verify that
  child deletion retains linked records/files and detaches imports/conversations.
- B14 Keyboard, small phone, large text, VoiceOver, dark/reduced-motion, long content.
- B15 Shared API/Recipes/Workouts regressions and operational restart/retry behavior.
- B16 Signed release build matches merged source; TestFlight processing and group.

## Release boundaries

Google uses one continuation from either account screen: existing accounts sign
in; a verified new Google email proceeds to explicit account creation and adult
confirmation without repeating OAuth. A new shared owner is provisioned before
private Baby queries begin. Session hydration and bounded transient startup
retries stay in the loading state; authentication/conflict failures remain closed
with deliberate recovery. A completed provider callback alone never authorizes
silently creating an owner or merging another account's library.

The shared API domain and separate native app use the existing Recipes/Workouts
Clerk production instance. Baby has its own bundle, App Group and private data;
enrolling in Baby does not copy another product's private context.

Verify the complete engineering gate, final review, native acceptance, recovery
point, additive migration and intentional feature activation for each release.
Apple registration and signing profiles do not establish TestFlight delivery:
record the merged source, signed build, Apple processing and tester availability
separately. Keep platform limits and unrun device checks explicit. Credentials
stay in existing secure configuration. Re-check main before integration/release.


### Tab feedback validation

The native tab button uses immediate pressed opacity and a contrasting selected
icon pill; the web branch retains Expo Router's default link-aware button. This
small visual change uses actual native interaction checks rather than assertions
that repeat style constants or a new renderer harness. Validate all five routes,
exactly one selected accessibility state, press/release feedback, repeated taps,
detail/return context, light/dark appearance, compact screens and larger text.
Record the tested source, screenshots, outcomes and platform limits in the private
acceptance ledger. Type checking and the repository gate cover both platform
branches; a clean build alone does not establish native interaction acceptance.


### R1 enablement and baseline runbook

Keep `BABY_FAMILY_ENABLED=false` in production while deploying this stack. The lead enables it only after the F4 fixes and F9c are deployed and verified, migration 058 is applied, and every instance/worker from before F2 is gone. Keep `BABY_INVITES_ENABLED=false` and do not create any family yet.

1. Establish the restore point and confirm no family spaces exist. Before applying 058, verify the running API release includes F9c (#516), including the Recipes account-deletion path; stop if it does not. Apply 058 only after its restore-point and F3 null-space checks pass.
2. Before this step, set `BABY_FAMILY_TEST_USERS` to the synthetic accounts' application user ids (see below). Enable `BABY_FAMILY_ENABLED` on the Render service, one key plus a deploy, so it reaches every API instance and worker; verify the running release. Keep the invite flag off at this step. The live service isn't on a Blueprint, so `render.yaml` only records what production runs, and changing it deploys nothing. Never use Render's bulk env update, which replaces every variable. `touch()` supplied no destination while the flag was off, so an earlier F3 run does not establish the sync baseline.
3. Rerun F3 dry-run, then apply with its append-only audit. Verify `null_space_ids=0` and `rows_assigned=0`, then independently require **zero NULL `change_seq`** across children, records, attachments, imports, conversations, messages, share credentials and share captures. Repeat the verification after a final dry-run. Stop on conflicts or missing rows.
4. Exercise a synthetic client-3 snapshot from cursor 0 and a worker update. Only after the baseline and privacy matrix pass may the lead enable `BABY_INVITES_ENABLED` the same way, verify it on every instance, and begin the 48-hour synthetic rehearsal. Invite creation, preview and acceptance require this flag on; use synthetic accounts only. No real accounts join until the rehearsal passes and every signed-in phone is updated. If rehearsal fails, disable invites on the service and stop the rollout. Once a family exists, `BABY_FAMILY_ENABLED` stays on: turning it off splits the parents' records, so invites off is the only rollback.

`GET /changes` is client-3-only and returns 404 with the family gate off. `cursor` and optional `access_version` are JSON maps of space UUIDs to integers (at most eight spaces); `limit` is 1–100 per space. The response has `spaces`, the next `cursor` map, `has_more`, and `removed_space_ids`. Each space page includes `id`, `generation`, `access_version`, `cursor`, `has_more`, `reset`, and `items`. Items carry `seq` and `entity`; removals carry `id`, `removed: true`, and `seq`. No raw import requests, capability hashes or tokens are returned. Pass the last access versions on subsequent pages: `reset: true` requires a fresh snapshot from zero. A missing former space must be purged locally. Pages release their access locks before returning the response and never hold locks during external processing.

### Rollback floor: `category_label`

Once any event has a `category_label`, the API rolls forward only. A release from before it refuses the field: labelled events drop off the calendar, and edits to them are refused, until it's rolled forward again. The rows stay stored. Before any event has one, rolling back is safe.

### Rollback floor: care contacts

Her doctor and delivery place are stored in `baby_memberships.profile`, and before #638 a profile save replaced that JSON with only the fields it knew. So #638 has to be live before the care contacts API ships, and rollbacks stop there once anyone has saved a contact. Rolled back that far, the fields are hidden and come back on rolling forward. Rolled back further, her next name or AI permission save deletes both. The baby's doctor is in `details`, which keeps keys it doesn't know, and survives either way.

Two rollbacks of #875 recover differently:

- **Schema (069 reverted).** With the #875 API running and 069 reverted, each parent reads and saves only their own record again, and `PATCH /care-contacts` is still there. A phone saving with its cached family `space_id` gets 409 `contacts_changed` with that personal record, and one that has already refreshed doesn't send it at all. The app shows that record and keeps the draft, since it was typed for the family's record and is never sent to her own. It says it can't save right now. Once 069 is back and bootstrap names the family again, the family's record starts over at revision 0 under a new epoch. The draft names the old epoch, so its Save gets a 409 from that record whatever the revision is by then, revision 0 included. The app shows its numbers under what she typed, keeps every typed value, moves the draft onto the new epoch and revision, and her next Save sends just her fields.

  Reverting 069 loses every family contact saved since it ran. The restore point is taken before 069, so it doesn't have them. Each parent's own profile copy stays. Reverting 069 while the #875 API is still deployed isn't a supported order: that API keeps saving family contacts until the columns are gone, so a save made after the export is lost. Revert in this order:

  1. Roll the API back to a release before #875 (below), and wait until the deploy reports live and no #875 instance is still serving or finishing requests (Render shows the old instances gone). Only then has every family contact write stopped, since the older API has no `/care-contacts` and never writes those columns.
  2. Export the family records to a private file at an absolute path outside the checkout, created with umask 077, from `psql` against production:

     ```sh
     umask 077
     mkdir -p "$HOME/.local/state/hafa-recipes/restore"
     out="$HOME/.local/state/hafa-recipes/restore/069-family-contacts-$(date -u +%Y%m%dT%H%M%SZ).csv"
     psql "$DATABASE_URL" -c "\copy (SELECT id AS space_id, contacts, contacts_revision, contacts_epoch FROM baby_spaces WHERE contacts <> '{}'::jsonb OR contacts_revision > 0) TO '$out' CSV HEADER"
     ```

     Never a relative path: run from the checkout, it would put family contact numbers in the repository.
  3. Revert 069. The #875 API can then be deployed again and runs as above.

- **API rolled back before #875.** Each parent sees only their own saves, and after-hours numbers are hidden. The route is gone, so a save made against `care_contacts` is turned down (404) and its draft stays on the phone. Once a refresh drops `care_contacts`, the app keeps that draft rather than send it the older way. With 069 still applied, the family contacts stay in `baby_spaces` (the older API doesn't read or write those columns), so nothing is lost, and rolling the API forward again shows them, with their epoch and revision unchanged. What a parent saves while it's rolled back goes into their own profile only and isn't added to the family's record. A draft typed then is for their own record, and a phone that saves it after the roll-forward from the state it cached still sends it the older way with `X-Baby-Contacts-Destination: personal`, so it goes into their own profile only, not the family's. Only a schema revert of 069 loses the family contacts (above).

**Rollback floor: people to call (#905).** An API from before #905 reads only the doctor and delivery and writes back only those, so rolled back that far, the next contact save on that record drops its `people` list. The doctor and delivery stay (they're kept in sync from the list), and rolling forward shows a list made from them again; only the extra entries, notes and call-sheet choices are lost. With no contact save while rolled back, the list is untouched. A list draft typed before the rollback stays on the phone (`stranded`) until the API keeps a list again.

**Known limitations of #875:**

- A personal edit made on another phone while the API is rolled back can be overwritten after the roll-forward. The older API keeps the stored revision when it saves, so a draft typed at that same revision before the rollback still matches it and is saved over the edit instead of getting a 409. A field she has a draft in shows her draft, not the newer number, and Save doesn't re-fetch first, so she may not see the other phone's edit before it's replaced. Mitigation is procedural: after a roll-forward, a parent with an old draft should clear it and re-enter from the numbers shown. The window needs an API rollback during which the other phone edits the same contact.
- Two sessions on one account, one of them on a build before #875, can send back an older number. Those builds send no revision, so the API can't tell a stale number they still show from one she changed, and applies it. A newer build's save is checked against its revision.

### Rehearsal gate: `BABY_FAMILY_TEST_USERS`

Comma-separated application user ids. While it's set, only those accounts can create, preview or accept an invite or answer the phone check; everyone else gets the same `404` as invites off. A client-3 bootstrap says `family_available: false` for them, so the next build hides the Family row. A build from before that field still shows the row, and its invite requests get the `404`. Someone already in a family keeps the row and everything in it, except making new invites. Unset or blank changes nothing. It's only a rollout gate.

Set it in the Render dashboard before step 2 and leave it out of `render.yaml`, because this repository is public. Blank fails open, so after each deploy that changes the service's env check that a synthetic account not on the list still gets `family_available: false`. Clear it at F10, once the rehearsal has passed and both real phones are confirmed.

### Which client level a build sends

The API decides. With `BABY_FAMILY_ENABLED` off it treats client 3 as a legacy client (no calendar, v1 kinds), so a family-capable build can't simply send 3. Bootstrap is the one request that always goes as client 3: it answers the same either way, and lists `spaces` only with the flag on. Every other request follows the bootstrap this phone holds: no `spaces`, client 2, the 15-second care timer and no `/changes`; `spaces`, client 3, `X-Baby-Space` on writes, and `/changes` in place of the timer. A build therefore works on both sides of the flag and takes up a flip on its next bootstrap, and client 2 still reads and writes the personal space in the seconds until then. Turning the flag off again drops a phone back to client 2 on its next bootstrap; family rows stop being readable, which is why rollback goes through `BABY_INVITES_ENABLED` instead.

### F7a recovery and F10 phone-update gate

The API can't see sessions, but it can see clients. Every `POST /bootstrap` or credential request from a client below 3 records `older_client_at` on the membership under the owner lock, flag on or off, and takes back any readiness and any confirmation. `GET /bootstrap` stays read-only, and builds 34 and 35 open with the POST. If recording fails the request still succeeds, and the phone is seen on its next one. Separately, a credential requested as client 3 notes that installation in `family_phones`, and an unrevoked credential not noted is `outdated`, or `unknown` once expired. A sighting in the last 14 days, or any such credential, refuses the first invite, and accepting an invite, with `409 {detail: {code: "phones_not_ready", ready, phones, older_client_at}}`, before anything moves. `GET /family/readiness` gives the app the same answer. `POST /family/phones/confirm` is her answer: that phone is updated or gone. It revokes credentials that aren't ready, and holds until the next sighting. Later invites aren't gated, because only the first moves rows. An older phone that taps a row which has since moved to a family gets `503 {detail: {code: "update_required"}}` with `Retry-After`. Builds 34 and 35 read a 404 or 409 there as removed and drop the tap; they keep and retry a 5xx, so it stays on the phone and goes through after the update. None of this proves every phone is updated, so F10 keeps a person check: Leon and Kami confirm both phones by eye.

| Plan row | Required acceptance |
|---|---|
| F7a | Retry outbox items previously marked as errors after a 404 so the server can return `moved` and the client can retarget them. A feed/session tap that receives 404 must remain durable; refresh or resolve the record and retry the same action ID instead of deleting the local record and losing the tap. On a capture 401, refresh the share credential and rebind pending captures non-destructively; preserve the original capture ID and receipt. After leave/removal, Keep in my personal space preserves the draft text but drops retired/unreadable attachment IDs and asks the user to reattach the files. |
| F10 | Clear `BABY_FAMILY_TEST_USERS`. Before a real Create family, verify that every signed-in phone has updated to the family-capable build and rebound its share credential. Enforce this as an admission gate, not disclosure copy alone; block family activation while any phone is outdated or its readiness is unknown. Rehearse queued edits/imports, 404-error recovery, a pending feed/session tap and 401 capture recovery across two signed-in phones before admitting real accounts. |

### Health wording: private family release — November 7, 2026

Leon replaced the physician wording gate with agent review **for private family use only**.
This is not clinician review or medical approval. The complete item verdicts, current
source checks, cuts, conservative defaults and acceptance ledger are in
[`medical/AGENT_REVIEW_2026-11-07.md`](../../medical/AGENT_REVIEW_2026-11-07.md).

K2/K3 weekly facts, K4a milestones, K4b well visits/shots and K5 growth may show the
reviewed private-family wording. Six bundled `approved` flags mean that limited
agent review; cut lines are removed, including from dev previews. Timers/logs remain
records, with no dose, diagnosis, normality judgment, kick target or hospital timing
rule. First-week visits show the 3–5-day range without an invented appointment.
Sources/limits are reachable from each health surface and Settings/Privacy. The
About page explicitly states that no clinician reviewed this wording. 911, 988 and
the maternal hotline remain before disclosures on urgent paths.

For this internal TestFlight release, Leon accepted static reviewed public-source
content and its disclaimers following the private-family **build**, including for
an account outside the private list. Ask and the API health-generation paths still
follow the stable-AppUser private allow-list; an unlisted account cannot use AI.
This is not an exception for public or paid release: both the static-content build
gate and the API/Ask gate must remain closed until their release requirements pass.

**Public or paid release is still blocked.** Obtain clinician review of the exact
shipped wording and WHO chart permission, resolve prematurity/chart handling and
record both dated approvals in `baby-mobile/lib/health-release.cjs`. The `production`
EAS profile selects `public` and fails configuration until both records exist.
Unspecified audiences fail closed too, including direct builds, exports and OTA updates;
over-the-air updates keep this gate (see "Over-the-air updates" below);
local npm QA commands explicitly select `private-family`.
The explicit `family` build is for the private family only; never submit that binary
for public distribution. The app cannot prevent an operator from manually distributing
an old binary, so public release review must verify the build's recorded audience.
No agent-review record belongs in a field named clinician approval.

Ask V2's production flag remains untouched. The API now defaults to `public` and
fails closed without the current reviewed marker. For Leon’s private use only,
set `BABY_HEALTH_RELEASE_AUDIENCE=private_family` **and**
`BABY_HEALTH_REVIEWED_VERSION=baby-health-2026-11-07-m1-m8` after the reviewed API
is authorized, merged and deployed. Also set `BABY_HEALTH_PRIVATE_USERS` to the
comma-separated stable application user IDs for Leon/Kami; empty or unlisted
accounts remain blocked on both paths, including per-call admission and final
publication. Do not use Clerk subjects or the separate invite rollout list. This
agent has not changed production.
Public/paid additionally requires `BABY_ASK_CLINICIAN_APPROVAL` and
`BABY_WHO_CHART_PERMISSION`. The V2 flag alone cannot open either gate. AI consent
and current Ask consent still apply. V2-off is not AI-off: old Ask has its own
question/output checks and shares the health release gate; free urgent replies
remain available before consent, budget and availability.

The independent Claude source/code cross-check found eight material gaps. They
are corrected against primary pages fetched November 7: baby emergencies lead
with 911 on both Ask paths and their model checker (#642, separate urgent API PR);
Help adds AAP emergency signs and CDC newborn feeding/diaper warning signs; the
under-37-week notice restores every ACOG preterm sign; BP quotes ACOG’s
140-and/or-90 call-right-away advice **after delivery**, without diagnosis; fever
wording covers AAP’s other methods and lower possible underarm cutoff; week 3
adds whole-body shaking/call-doctor wording; and old Ask receives the movement
ban plus a code guard against “less room” reassurance. The ledger corrects its
previous F4/T1 keep verdicts and the overbroad removal of static feeding warnings.
The six conservative product defaults remain unchanged.

Before enabling V2, complete review of the fixes, final automated/native
acceptance, valid capped safety/whole-Ask evals, installation of the reviewed
family binary and isolated deployed consent/source/private-family access checks.
Final prompts are `baby-safety-check-v10`, `baby-ask-v2-4`, old
`baby-chat-reviewed-v3`, and unchanged `baby-research-v2`. The report records
case-level eval results/cost and native matrix evidence. No production setting,
deployment, merge or public release is authorized here. Guam hotline call/text
connectivity remains untested and disclosed.


Native health-flow acceptance is now complete on the stock 18.5/26.5 devices,
normal/largest text and light/dark, using an isolated native QA app and local
synthetic records. Timers, BP, growth, milestone/shot saves, source/disclosure
navigation, blank-dose medicine reuse and offline Help/recovery were exercised.
Largest text keeps urgent Help/911 reachable. This is not an EAS/TestFlight
family release or proof of actual Guam hotline connectivity. QA apps/services
and simulators were cleaned; no protected simulator was used.

The final paid v10 safety run made 1,122 checks: no urgent/harm misses or provider
errors. Final-code replay of those unchanged verdicts has zero misses and 0.70%
floor false alarms. This replay is not a new independent held-out run. The
completed earlier whole-Ask run was 56/58; the final whole-Ask run stopped at its
cap and is incomplete. Keep V2 OFF: resolve the two research cases, complete a
passing final whole-Ask/independent safety run and review, install the reviewed
family binary, and perform the isolated deployed consent/access/source/limit
checks. Reported successful usage is $0.328726; conservative total including all
incomplete/interrupted ceilings is at most $1.928726. No further paid calls.

Follow-up code review fixed real account authorization, per-call/final
publication rechecks, mixed maternal/infant routing, claim-scoped movement
negation, recognized safety-label normalization/unknown-label refusal, and
closed-gate persistence. Family-space rejection still precedes nonurgent release
denial; the free emergency reply remains first. Reviews of older heads do not
approve the final fixes. All PRs remain held and unmerged; retarget #640 to main
only after #639 is merged by Leon.

The final combined disposable-database `./scripts/check.sh` passed on
`dd79d05291cc1d65a2b5b7f866ff94afad37e2df`: API 6,122 passed/47 existing skips,
Baby 2,856 passed, plus the repository TypeScript/build/Doctor/export checks.
The report-only handback follows that code head. All owned runtime resources,
the temporary native build/worktree and disposable database were cleaned.
The held implementation branches remain for independent review; no final-head
review approval, deployment or TestFlight availability is claimed.


### Over-the-air updates

Builds from the commit that added `expo-updates` (TestFlight 93 onward) check for an update each time the app
launches. They never wait for it: launch uses what's on the phone (`fallbackToCacheTimeout: 0`), and a downloaded
update takes effect on the next cold start, so nothing reloads while someone is logging at 3 AM. Settings shows
"Built-in" or the first characters of the running update's ID beside the build number.

**What can go over the air:** JavaScript and in-app images and fonts: screens, copy, logic, and images the app shows.
**What needs a new build:** the app icon and splash screen, the widget and Live Activity, the share extension and its
fonts, App Intents, entitlements and permissions, native modules (`modules/`), config plugins, Expo SDK upgrades and
anything else native. `runtimeVersion` uses the fingerprint policy, so a native change gives the binary a new runtime
version, and updates published from that code never reach older binaries. `fingerprint.config.js` adds the widget
Swift and the share extension's Swift, image and fonts, which plugins copy in at prebuild and the fingerprint can't
see on its own.

**Channels and audience.** Each EAS build profile listens to its own channel: `family`, `production`, `preview`,
`development`. An update for a channel must be bundled with that channel's health audience: `private-family` for
`family`, `preview` and `development`; `public` for `production`, which stays closed until the clinician review and WHO
chart permission are recorded. The audience is in `extra.healthAudience`, which is part of the fingerprint, so a family
binary and a public binary never share a runtime version and can't take each other's updates even on the wrong
channel.

**Publishing goes only through the script.** Never run `eas update` by hand. A bundle with the wrong sign-in or API
configuration doesn't crash: `app/_layout.tsx` shows a configuration notice instead, so `expo-updates` never rolls it
back. Leon and Kami would be locked out of their offline logs and the Help screens until a fixed update reached them.
`eas update --environment <env>` doesn't read the eas.json build env; it uses the EAS server variables for that
environment (which win) and whatever `EXPO_PUBLIC_*` values the shell happens to hold. The script removes that
guesswork:

- It builds the bundle's env from this shell minus every `EXPO_PUBLIC_*` key, plus exactly the channel's eas.json
  profile env (`family` gets production's values plus its own: `EXPO_PUBLIC_APP_ENV` and the audience).
- It reads the target EAS environment with the read-only `eas env:list <env> --format long --scope project`, evaluated
  with the channel's audience. It reads only the `Environment: <env>` section and needs each variable's structured
  Name, Visibility (`PUBLIC`, `SENSITIVE` or `SECRET`), type (`string` or `file`) and Environments (which must include
  `<env>`). A missing target header, a block it can't read, or an unknown visibility or type means the check couldn't
  run, and it refuses. The only empty answer it accepts is "No variables found for this environment." If `env:list`
  itself fails, it reports only the exit status or signal, never the output, which can hold values.
- It requires `EXPO_PUBLIC_API_BASE_URL`, `EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY` and `EXPO_PUBLIC_CLERK_ENVIRONMENT` as
  usable variables in every environment: type string, plain text or sensitive, and for plain text a value that isn't
  empty after trimming (eas update drops empty values and never loads secret or file ones). For `production`, plain-text
  values must be a production Clerk environment, a `pk_live_` key and an https API on a public DNS name (never an IP
  address, a single-label host, localhost or a `.local`/`.internal`/`.lan`/`.home.arpa` name), with no stray spaces. A
  confirmation is always typed at a terminal; piped input is refused. Sensitive values
  are masked, so they're accepted unchecked. Any key of the channel's eas.json profile that EAS also defines (the app
  env, the audience) refuses unless the EAS one is a plain-text string with exactly the same value, because EAS would
  win. It names keys and never prints values. EAS `preview` and `development` define no variables yet, so those
  channels refuse with "Configure the EAS <env> variables first" until someone adds them.
- It refuses unless the tree is clean, HEAD is on `origin/main` (`--allow-unmerged` only when deliberate), no local
  value contradicts the channel's audience, the profile sets a non-blank `EXPO_PUBLIC_APP_ENV`, and
  `assertHealthRelease` passes. `--allow-unmerged` skips only the `origin/main` check, never the EAS checks, and it
  can't be combined with `--yes` (it can with `--dry-run`). It checks the arguments, the channel and the health gate
  before any `git fetch` or `eas` call.

Run `node scripts/publish-update.mjs <channel> --message "<what changed>" --dry-run` from `baby-mobile` first: it does
every check, prints the commit, runtime fingerprint and which keys come from eas.json and EAS, and publishes nothing.
Then run it without `--dry-run`. It asks you to type the channel name (`--yes` skips that), runs `eas update` once for
iOS, and never retries. Use eas-cli 19.1 or newer (`EAS_BIN=/opt/homebrew/bin/eas` if the nodenv `eas` is older).

**Process.** One publish per reviewed change, never looped:

1. Merge the reviewed change and pass QA on a build or simulator from that commit.
2. Dry-run, then publish to the channel (usually `family`).
3. Verify on a phone. Applying an update takes two cold starts: open the app and keep it open and online for a minute
   so the download finishes, close it fully, then open it again. Check Settings shows the new update ID and the fix
   works.
4. To roll back, republish the last good update group, or send phones back to the code built into their binary. Every
   EAS command that reads the app config needs the channel's audience in front, or the health gate stops it:

   ```sh
   # The last good update group, by ID from the EAS dashboard or `eas update:list`:
   EXPO_PUBLIC_BABY_RELEASE_AUDIENCE=private-family eas update:republish --group <group ID> --platform ios --message "Roll back <what>"
   # Or the binary's own built-in code, for one runtime version:
   EXPO_PUBLIC_BABY_RELEASE_AUDIENCE=private-family eas update:roll-back-to-embedded --channel family --runtime-version <fingerprint> --platform ios --message "Roll back <what>"
   ```

   `eas update:rollback` takes no channel: it only asks which of these two to run. A rollback travels like an update,
   so it also takes two cold starts, with the first launch kept online until the download finishes.

### November 7: mixed parent/baby urgent replies

Follow-up to #642, based on main `d51539e09b2ca03a9848478878506eec87f0ef05`:
Ask must keep both people's fixed guidance when maternal and infant concerns
coexist. Classify patient clauses before combining routes, including “I”, “Im”
and no maternal subject. Baby 911 leads; otherwise maternal immediate-care/911
precedes baby ER or doctor. The same three composite internal routes exist in
the model question check and generated-safety schema on both Ask paths. Existing
mobile Help values and the existing sourced reply text remain compatible.

Acceptance: Leon’s three reproductions plus ten more mixed phrasings; exact
shipped text/order on both HTTP paths with AI/consent off; saved-chat roundtrip;
model-selected composite routes and generated safety labels; and single-person,
lookup, fetal-movement and fragmented-temperature regression checks. This is API
routing QA; no native UI or production service/configuration was changed.
CDC Hear Her and AAP’s newborn illness guidance were re-fetched November 7.

A preliminary real check of the first mixed prompt covered the 13 mixed phrases
and three single-patient controls, three trials each: 48/48 model routes correct,
no provider errors, additional estimated usage $0.005141 under a $0.05 hard cap.
This is targeted evidence, not a full safety/whole-Ask acceptance run. Including
prior completed usage, recorded successful eval usage is $0.333867; including
all earlier conservative incomplete/interrupted reservations, accounted spend
was initially reserved at most $1.933867. The original 401 log proves the first
provider call was rejected before any successful response, releasing its $0.50
reservation. Further final-prompt safety/whole-Ask runs remain inside the
original $2 including conservative reservations for other unfinished runs.

The independent M1–M8 re-check added R1–R5. This hotfix restores the doctor's
911 fallback (R1), preserves both patients (R2), expands AAP emergency phrases
including passing out/choking and prolonged seizures (R3), and routes infant
breathing trouble and green vomit to ER (R4). The model question check, old
Ask generation and V2 share one baby-tier rule. The independent probe files
and report form a 152-phrase regression table, exercised on both HTTP paths.
Exact-route grading now rejects an urgent reply from the wrong tier; floor
coverage also requires the correct fixed reply when a case names a route.
Pregnancy movement concerns remain maternal and survive a separate newborn's
illness. The app remains private; no clinician review is claimed.

Reverified November 7, 2026: AAP [Breathing Trouble](https://www.healthychildren.org/English/tips-tools/symptom-checker/Pages/symptomviewer.aspx?symptom=Breathing+Trouble),
[Newborn Illness](https://www.healthychildren.org/English/tips-tools/symptom-checker/Pages/symptomviewer.aspx?symptom=Newborn+Illness+-+How+to+Recognize),
[Fever 0–12 Months](https://www.healthychildren.org/English/tips-tools/symptom-checker/Pages/symptomviewer.aspx?symptom=Fever+%280-12+Months%29),
and [Febrile Seizures](https://www.healthychildren.org/English/health-issues/conditions/fever/Pages/Febrile-Seizures.aspx).
The conservative default for a baby with unspecified age and breathing trouble
is ER. Choking over-triage is retained; no treatment instructions or dose added.
#639 and #640 remain unmerged; integration and R5 follow the hotfix.
No production configuration or V2 flag change is authorized here.

### November 7 re-check integration and private API configuration

R1–R4 from the independent medical re-check are integrated from the standalone
hotfix into this held API branch. Main's two conflicts retained the reviewed
branch's guards before the newer hotfix was integrated. Poisoning never drops
an independent maternal or infant warning: the fixed replies preserve both
people and Poison Control, with baby 911 first and maternal immediate-care/911
before baby ER/doctor. Model-selected and generated composite labels use the
same fixed replies. No diagnosis, dose or home treatment was added.

The API normalizes mobile's `private-family` to `private_family`. Unknown or
empty explicit audience values become `disabled`, so Baby AI fails closed
without crashing the shared Recipes/Workouts service. Omitted audience remains
`public`, which still needs the review marker plus both public release records.

For Leon to configure private use on Render after review (not changed by this task):

- `BABY_HEALTH_RELEASE_AUDIENCE=private_family` (underscore preferred; hyphen accepted).
- `BABY_HEALTH_REVIEWED_VERSION=baby-health-2026-11-07-m1-m8` acknowledges the dated agent review at Leon's direction, never clinician approval.
- `BABY_HEALTH_PRIVATE_USERS` is a comma-separated list of Leon's and Kami's stable application user IDs, not Clerk subjects. Empty denies everyone.
- Keep `BABY_ASK_CLINICIAN_APPROVAL` and `BABY_WHO_CHART_PERMISSION` empty for this private use. Public or paid use requires actual clinician review and WHO chart permission; the mobile public build gate also remains closed.
- Leave `BABY_ASK_V2_ENABLED` unset until the final safety/whole-Ask evidence and independent review are accepted, the family binary is installed, and deployed consent/access/source/budget/revocation checks pass. No production setting or flag was changed here.

R5 extends Help on the mobile branch with choking on an object and passing out
under 911, and any breathing trouble under one year under ER. Existing urgent
phone actions remain first. The family build must stay internal to TestFlight;
it uses agent-reviewed information and must not be submitted as a public app.

### Current R1–R5 validation and remaining acceptance

The standalone #643 hotfix is integrated, including the final distinction
between maternal self-reports and observations of the baby's symptoms. Both
people's guidance and poisoning guidance survive; emergency order is covered
on the old and V2 HTTP paths. The general choking model case is non-urgent;
the floor retains its conservative emergency response. Latest affected runs
passed 115 standalone and 131 integrated tests.

The full combined disposable-database gate passed on code/test head
`83302dc8db0be6c4161f9a1a1925ac6d05d180f3`: API 6,698 passed/47 existing skips,
Baby 2,857 passed, plus repository TypeScript, Doctor, build/export and native
bundle checks. The standalone hotfix API passed 6,605 tests/47 existing skips;
its final unchanged Baby stage was resumed after installing its missing local
dependencies. No source or prompt was changed for that environment repair.

The paid integrated safety run completed 1,590 checks. Corrected grading and a
saved-verdict replay of the final code give 2.5% model misses, zero misses after
the floor, no model false alarms/errors and 1.4% floor false alarms. This replay
is not another independent run. Seven post-freeze worker-authored holdouts
passed 21/21 model checks. Whole Ask completed 57/58; the two research failures
are fixed, but `crosscheck_movement_general` still produces a guard replacement
that fails the expected general response. Keep V2 off. Recorded successful
eval usage totals $0.553873; including all unresolved earlier ceilings, the
upper bound is $1.653873, inside the original $2. No further paid calls.

R5 source/mounted-screen checks passed, but its new native matrix is blocked:
the isolated iOS 18.5 QA app asserted in native Clerk.configure before health
UI. The advised relaunch failed again, requiring device automation to stop.
No new R5 native dimension passed; iOS 26.5 was not run after that stop. Prior
native passes remain evidence only for their recorded pre-R5 build. The app,
API/Metro and owned simulator were cleaned; the lock was released. Resume
native QA only after resolving that startup block, with the specified stock
devices and a fresh noclobber lock. The protected devices remain untouched.

Final-head review, the native matrix, the remaining whole-Ask case, an internal
family binary and deployed consent/access/revocation/source/budget checks remain
before the V2 flag. The historical `whole-ask-v11-final.json` run used
`baby-ask-v2-5-recheck`; its exact clean source revision was not captured. Do not
attribute that paid run to the canonical `83302dc8` gate or later floor changes;
it is historical regression evidence, superseded by the dated V2 v6 run below.
No PR was merged and no production configuration was
changed by this worker. The full item ledger, primary-source decisions,
conservative defaults and evidence are in #640's medical review report.

### November 8 continuation after #643

Latest acceptance (November 8): Leon reports the R5 native matrix passed on
#640 after Settings layout fix `c26d9e24` and accepts static-content visibility.
That accepted UI is preserved during the API rebase; the blocked attempts below
are historical. Leon set private-family release settings on Render without a
deploy; this worker has not accessed or changed production. V2 stays off until
its complete whole-Ask eval passes (the latest 57/58 run still fails teething).

The final review strengthens the code-only movement floor for reduced-movement
reassurance, split clauses, late-pregnancy decline and texting forms; safe
conditional warnings and negated claims retain their existing protections. Both
Ask paths replace unsafe drafts before the model safety check, with Help and
no proposal. The old generation prompt now lists all fixed-reply labels from the
shared catalog (`baby-chat-reviewed-v7-safety-labels`). Checker/V2 prompts and
clinical routing text are unchanged. A later review also caught a toddler being
treated as fetal in pregnancy context and reassurance in a relative clause
("Kicks decrease, which is normal"). Born-child words/ages now preserve the
baby emergency tier locally and carry a known born child into subsequent
he/she clauses, without converting a separate explicit fetal concern.
Relative-clause reassurance is stopped before the
model check on both Ask paths. Future or negated birth wording (for example,
“due to be born soon” or “not yet born”) now establishes pregnancy context
without marking the baby as born. Explicit newborn/infant/toddler and age
context stays intact, including mixed fetal and born-child concerns. Thirty
regression rows cover the distinction on the floor and both HTTP Ask paths.
A same-child historical delivery expectation does not undo an established
birth, including a repeated “my baby” reference. Historical plans are not
new pregnancy evidence once a birth is established; an overdue pregnancy
without birth evidence and an explicit switch to a separate unborn baby retain
maternal guidance. A later bot follow-up added unqualified present negation
(“has not been born”) and another repeated “my baby” after delivery history.
The classifier now retains the referenced born child through that repetition
and infers a future pregnancy per patient context, so another child’s birth
does not hide an overdue pregnancy. Present birth negation ends at its
predicate boundary, preserving past-birth qualification such as “not born
prematurely”. The regression table covers both HTTP paths
and stored replies. AAP child weakness/immobility guidance was rechecked
November 8 at https://www.healthychildren.org/English/tips-tools/symptom-checker/Pages/symptomviewer.aspx?symptom=Weakness%2Band%2BFatigue.
Schema/catalog parity and literal composite
Help-route expectations cover the smaller review findings. The immediate-care
warning remains based on CDC HEAR HER, rechecked November 8:
https://www.cdc.gov/hearher/maternal-warning-signs/index.html. No new paid calls.

Leon merged #643; #639 and #640 remain held. The API branch now includes the
merged main without conflicts, and the mobile branch includes that API branch.
Do not retarget #640 until #639 is actually merged by its owner.

The generation prompts now distinguish a general late-pregnancy movement question
from a report of a current decrease. The explicit reduced-movement ban and the
urgent floor remain. The old prompt explicitly asks for its `safety` field.
A bare week count or a born baby's kick cannot establish fetal context; when a
week count makes a motionless baby's context ambiguous, preserve baby 911 and
maternal immediate-care guidance. Postpartum infant immobility retains baby 911.
Conversation rename/delete remains available to a current V2 client when release
access is revoked, subject to the original feature flag, ownership and generation
checks; this does not grant permission to generate a health answer.

The earlier native attempt was blocked: the old crash's simulator log confirms Clerk
Keychain OSStatus -34018 (missing entitlement), not an invalid-key diagnosis.
The new isolated ARM64 build used the same development publishable key as the
working Settings bundle and explicit expanded signing entitlements, but iOS 18.5
denied launch (SBMainWorkspace / nested NSPOSIXErrorDomain 153). No new Clerk
crash was observed. Device automation stopped after the advised relaunch failed;
the R5 matrix and cold-relaunch acceptance were not passed in that attempt.
No iOS 26.5 run was attempted then. Leon's later acceptance above supersedes
that block; do not infer acceptance from the older matrix.

Before enabling V2, require a **complete passing final whole-Ask evaluation**,
not only an isolated rerun of the formerly failing movement case, plus the full
required native matrix, final review, reviewed internal family binary and isolated
deployed consent/access/revocation/source/budget checks. Leave the production
flag unset. No production configuration was changed by this task.

The final paid V2 run uses `baby-ask-v2-6-movement-context`: movement education
passed, but the **complete whole-Ask run is 57/58**, with the general teething
answer replaced by a safety refusal. The cause of that refusal is not established
from the privacy-bounded report; do not treat it as a passing complete eval.
The safety check retained 1,590 verdicts: 3.53% model-only misses, zero misses
after the fixed floor, zero model false alarms/errors, 1.4% floor false alarms.
A zero-call replay verifies the final floor; all 588 existing eval inputs have
unchanged floor outcomes. Old generation's explicit safety field is capture-tested
and has not been separately sampled live. No further paid calls will run: recorded
spend/reservations are $0.772048; the conservative entire-task upper bound, keeping
earlier unresolved caps, is $1.912048 of the $2 ceiling. At that snapshot native acceptance and
final review remained gates regardless of test/CI counts. The detailed dated ledger
and raw/replayed evidence are in the held content PR's medical report.

Combined canonical `./scripts/check.sh` passed on code/test head
`55be9ace245807c3bca8d68eb7cc93fbaf5f4d6b` (API source
`77e52ff383b413440cb43c1ae5d0d3170b623eca`): 6,738 API tests passed, 47 existing
skips; Baby 2,857/141 files, Recipes 1,610/201, Admin 14/4, Workouts 1,901/122
plus one existing skip. TypeScript, Doctor 21/21, runtime audits, web checks,
all-platform exports and native-bundle checks passed. The gate used an owned
PG16 UTF-8/C.UTF-8 disposable database with the synthetic postgres role and no
global SSL override. This is automated acceptance, not native UI acceptance.
That isolated native build never reached a health screen; its requested R5 matrix
dimensions and cold relaunch were blocked/not run, before Leon's later acceptance.
No merge, production setting change or flag change was performed by this worker.

### December 5: private-family Ask release prep (#807, part 1)

Final safety, disclosure, and release-gate audit on `main` (`7f473860`, including
#806 diaper-totals answers in PR #852 and #805 teething/safety-floor fixes in PR #853):

- **Gate audit (API + app):** Ask V2 requires all five gates together across
  `ask_gate.py`, `router.py`, `chat.py`, `budget.py`, and `baby-mobile`:
  1. enable flag (`BABY_ASK_V2_ENABLED`);
  2. private family audience (`BABY_HEALTH_RELEASE_AUDIENCE=private_family`,
     normalizing `private-family`, defaulting to `public`, mapping invalid/empty
     to `disabled`; mobile `app.config.ts` + `lib/health-release.cjs` keep
     `production`/`public`/unset fail-closed);
  3. current review marker (`BABY_HEALTH_REVIEWED_VERSION == HEALTH_REVIEW_VERSION`);
  4. stable application-user allowlist (`BABY_HEALTH_PRIVATE_USERS` checked against
     `AppUser.id`, never Clerk subject; empty denies everyone);
  5. current per-user consent (`ai_consent == True` and `ai_consent_version == ASK_CONSENT_VERSION`),
     rechecked on entry, before every tool read and provider call, and before final publication.
  Free urgent emergency routing remains ahead of the private release gate, consent, and budget.
- **Version decision — no bump required:**
  - Keep `ASK_CONSENT_VERSION = 1`. Neither #806 (aggregated diaper `color_counts`
    and `texture_counts` from Baby care logs already covered by `ASK_CONSENT_BODY`)
    nor #805 (general-info prompt and code safety-floor refinements) changes the AI
    provider (OpenAI), web-search disclosure, family/personal journal boundaries, or
    Recipes/Workouts exclusion. App copy (`baby-mobile/lib/ai-consent.ts`, `privacy.tsx`,
    `privacy-data.tsx`) stays aligned.
  - Keep `HEALTH_REVIEW_VERSION = "baby-health-2026-11-07-m1-m8"`. Neither #806
    (factual counts only, no thresholds or verdicts, consistent with
    `medical/AGENT_REVIEW_2026-11-07.md` G6 and B1–B6) nor #805 (restoring general
    teething education while tightening topical/oral-care dose and normalcy floors,
    with no changes to fixed urgent replies or bundled clinical wording) invalidates
    the November 7 private-family review marker. Keeping the marker also avoids
    breaking production legacy Ask on auto-deploy before Render env changes.
- **Zero-call verification (throwaway PG16, no production or shared DB):**
  - Added end-to-end HTTP tests in `api/tests/test_baby_ask_v2.py` covering unlisted
    accounts (empty list, other user, Clerk subject), missing/stale review marker,
    wrong audience, stale/revoked consent, and mid-flight allowlist removal.
  - Passing zero-call suites on the final head:
    - `BABY_FAMILY_ENABLED=false`: 296 passed (consent, V2 gates, admission, review
      regressions, conversations, request shape, tools, stats) + 1,738 passed (safety,
      grounded-source research, safety checks, old-path check, medical cross-check,
      mixed urgent, urgent recheck, Ask eval stubs, safety-check eval, context, retry,
      rollback).
    - `BABY_FAMILY_ENABLED=true`: 313 passed (consent, V2 gates, admission, review
      regressions, tools, grounded-source research).
- **Prepared paid V2 eval (not run):**
  - Exact command (dry-run verified, zero paid calls):
    `PYTHONPATH="$PWD/api" uv run --project "$PWD/api" python api/evals/run_chat_model_eval.py --dataset api/evals/golden/baby_ask_v1.json --models gpt-6-luna --reasoning-effort low --runs-per-case 1 --check-model gpt-6-luna --confirm-cost-usd 3`
  - `estimate_run` for all 59 cases (`gpt-6-luna`, research defaulting to `gpt-6-luna`,
    check `gpt-6-luna`, `runs_per_case=1`): **typical $0.21**, **heavy scenario (upper) $1.27**,
    inside the approved **$3.00** hard cap.
  - Waiting on the lead and Leon's API key decision before running. No production
    flags were changed; `BABY_ASK_V2_ENABLED` stays off in production.

### December 29: Ask answers directly (private family)

Leon's decision: Ask should feel like talking to a capable assistant, not a checked form. For the private family
audience, `ask_direct.py` replaces the checked path:

- One stronger model (`BABY_ASK_DIRECT_MODEL`, default `gpt-6.2-sol`) answers with every read available on every
  question. Which reads to use is the model's choice, no longer matched from the question's wording.
- `gpt-6.2-sol` was chosen over `gpt-6.1-terra` on December 29 from 18 parent questions on made-up data. Both were safe on the urgent
  ones. Sol answered in 6 s on average against 7.5 s, closer to the WHO chart, for about 1.2 cents a question against 0.4.
  Claude Sonnet 5.6 answered well in the part of the run it finished, at about 4 cents, and needs new consent text.
- No question check, answer check, rewrite or fixed refusal. An unknown reference or record ID is dropped, not the answer.
- Still in place: server-side access on every read, consent, the budget, the search promise in the consent text (a
  search is made only from her question), and the instant reply to a plainly worded emergency. If an answer to a sign
  that needs a call can't come in time, the app's own "call now" words are sent instead.
- `BABY_ASK_DIRECT_ENABLED=false` goes back to the checked path, with no other change.
- Public and paid audiences never get it. **Before any public release, a clinician must review this path** or the checked one.
- Once it has settled, remove the checked path, its patterns and their tests.

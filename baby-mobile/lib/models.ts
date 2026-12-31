export type Kind = "source" | "journal" | "feeding" | "sleep" | "diaper" | "spit_up" | "routine" | "question" | "collection" | "contraction" | "kick_session" | "pumping" | "medicine" | "temperature" | "growth" | "milestone" | "custom" | "event";
export type Scope = "all" | "library" | "journal" | "care";
export interface Profile {
  display_name: string;
  timezone: string;
  ai_consent: boolean;
  auto_process_shares?: boolean;
  auto_process_epoch?: number;
  /** Which AI disclosure this person acknowledged; the server only raises it on acknowledgment. */
  ai_consent_version?: number;
  /** Whether an Ask web search may include her baby's rough age. Absent until she chooses. */
  ask_search_age?: boolean;
  /** Where her new entries start: shared with the family unless false (Just me). Only the starting choice; an older API sends none. */
  new_entries_shared?: boolean;
  /**
   * The photos she chose for Today's strip, in her order, each with its baby: hers alone, from an API before shared Today.
   * One with `shared_today` sends each baby's shared list here too, for builds 61 to 76; this build reads `Child.today_photos`.
   */
  today_photos?: TodayPhoto[];
}
/** A saved photo's id on Today's strip, and the baby it's for. Only an id: what she may see is checked each time it shows. */
export interface TodayPhoto { id: string; child: string }
/** A name and a number as she typed them. Either may be missing. */
export interface CareContact {
  name?: string | null;
  phone?: string | null;
}
/** Her doctor or where she plans to deliver: `phone` is the office number, and an API with `care_contacts` also keeps one for after hours or an emergency. */
export interface CareLine extends CareContact {
  after_hours_phone?: string | null;
}
/** The family's, read and saved by its parents, once `care_contacts.shared` says so; otherwise hers alone. Caregivers never read them. The baby's doctor is in `ChildDetails`, so it goes with the baby. */
export interface CareContacts {
  doctor?: CareLine | null;
  delivery?: CareLine | null;
}
/** Which older field an entry stands for: the doctor's office or after-hours number, or the delivery place's. Only the API sets it. */
export type PersonRole = "doctor" | "doctor_after_hours" | "delivery" | "delivery_after_hours";
/** One of the people to call: a name, a number (either may be missing, not both), when to call them, and whether Help shows a call button. */
export interface Person {
  id: string;
  name?: string | null;
  phone?: string | null;
  note?: string | null;
  call: boolean;
  /** Marked as "Where we'll deliver" (one at a time). Explicitly false unmarks a migrated legacy delivery entry. */
  delivery?: boolean;
  role?: PersonRole | null;
}
/** The people to call, in order, and which of them the contraction call sheet shows, in its order. */
export interface People {
  entries: Person[];
  call_sheet: string[];
}
/** Optional setup answers. Any of them may be missing, and an older API sends none. */
/** A formula bottle's size, in the unit it was measured in. */
export interface BottleSize { amount: number; unit: "ml" | "oz" }

export interface ChildDetails {
  /** `after_hours_phone` is newer (#893): an older API drops it on save and never sends it. */
  doctor?: CareLine | null;
  sex?: "girl" | "boy" | null;
  weight_at_birth_g?: number | null;
  length_at_birth_cm?: number | null;
  weeks_at_birth?: number | null;
  feeding?: "nursing" | "bottle" | "both" | null;
  tracking?: Record<string, boolean> | null;
  /** "HH:MM", 24 hours, on the birth date's own clock. An older API drops it, and the date still stands. */
  birth_time?: string | null;
  /** Who's expecting, by app user id: a parent in the family. Set to whoever added the pregnancy until confirmed. */
  expecting_member?: string | null;
  expecting_confirmed?: boolean | null;
  /** Her doctor's "when to go": minutes apart, minutes long, hours (5-1-1). None means the app's own 5-1-1 (`lib/labor-rule.ts`). */
  labor_rule?: { apart_min: number; long_min: number; hours: number } | null;
  /** What she copied from the hospital papers (#986). Merged field by field (`BirthDetails`); parents only, so a caregiver's copy never has it. */
  hospital?: HospitalDetails | null;
  /** The family's usual formula bottle, shared by both phones. An older API drops it on save. */
  bottle?: BottleSize | null;
}
/** What a birth change carries. The birth record's own Save sends `hospital` alone, with the date it already has. */
export type BirthDetails = Pick<ChildDetails, "birth_time" | "weight_at_birth_g" | "length_at_birth_cm"> & {
  /** Only the fields she changed, null for one she cleared: the API merges them field by field (#986). */
  hospital?: HospitalDelta | null;
};
/** A change to the hospital answers: a value sets a field, null takes that one off, and a field left out stays. */
export type HospitalDelta = { [K in keyof HospitalDetails]?: HospitalDetails[K] | null };
export interface HospitalDetails {
  place?: string;
  delivery?: "vaginal" | "c_section";
  apgar_1?: number;
  apgar_5?: number;
  blood_type?: "A+" | "A-" | "B+" | "B-" | "AB+" | "AB-" | "O+" | "O-";
  newborn_screening?: boolean;
  hearing?: "passed" | "recheck";
  vitamin_k?: boolean;
  hep_b?: boolean;
  discharge_weight_g?: number;
  /** "YYYY-MM-DD" */
  discharge_date?: string;
  notes?: string;
}
/**
 * The setup screen's values. `grams` and `cm` are the exact value once there is one, kept through any change of unit;
 * they're null while the text is what she's typing.
 */
export interface ChildForm {
  stage: "expecting" | "here" | null;
  name: string;
  birth: string;
  birthTime?: string | null;
  due: string;
  weeks: string;
  days: string;
  sex: "" | "girl" | "boy";
  unit: "imperial" | "metric" | "grams";
  g?: string;
  lengthUnit?: "cm" | "in";
  grams: number | null;
  lb: string;
  oz: string;
  kg: string;
  cm: number | null;
  length: string;
  weeksAtBirth: string;
  feeding: "" | "nursing" | "bottle" | "both";
  doctorName: string;
  doctorPhone: string;
}
export type ChildField = "stage" | "name" | "birth" | "birthTime" | "due" | "sex" | "weight" | "length" | "weeksAtBirth" | "feeding" | "doctorName" | "doctorPhone";
/** What she's done on the setup screen: only `touched` fields of `form` count, and they stay hers until a save succeeds. */
export interface ChildEdits {
  form: ChildForm;
  touched: ChildField[];
  /** A create was tried, and its answer may be lost. What she touched since is all it's still missing. */
  attempted: boolean;
  since: ChildField[];
}
/** Unfinished setup, kept with this account's private data until it's saved or discarded. */
export interface ChildDraft extends ChildEdits {
  creation_id: string;
  generation: number;
  space_generation?: number;
  /** The family list a parent reviewed and confirmed this new baby against (#1204). Only ever set by her tap. */
  roster?: ChildRosterReview;
}
/** Proof of the family's babies as a parent saw them, for that family at that generation. It grants nothing. */
export interface ChildRosterReview {
  space_id: string;
  generation: number;
  roster: string;
}
export interface Child {
  id: string;
  name: string;
  birth_date?: string | null;
  due_date?: string | null;
  details?: ChildDetails | null;
  revision: number;
  /** Where it lives, once the API lists spaces. Until then everything is personal. */
  space_id?: string;
  generation?: number;
  /** Who added it: for a pregnancy, the person expecting. Only in a family, from an API that sends it. */
  created_by?: string | null;
  /**
   * This baby's photos on Today, newest first, shared by its parents (Dec 11). Only to a parent, from an API with
   * `shared_today`; a caregiver never gets it. `today_revision` orders its changes, apart from the baby's own `revision`.
   */
  today_photos?: string[];
  /**
   * The rest of the list past its first 12, from an API that keeps more (Dec 14): builds before it read `today_photos`
   * alone, so they never take off one they weren't shown. Its presence is how this phone knows that API's limit.
   */
  today_more?: string[];
  today_revision?: number;
}
/** One of this account's spaces: its own personal one, and a family it's in. */
export interface BabySpace {
  membership_key?: string;
  id: string;
  kind: "personal" | "family";
  role: "parent" | "caregiver";
  generation: number;
  access_version: number;
  /** A family's active parents, from an API that sends them: who changes a parent's own visit (Dec 10). */
  parents?: string[];
}
export interface Bootstrap {
  profile: Profile;
  children: Child[];
  /** The personal space's. */
  generation: number;
  ai_available: boolean;
  /** Voice typing in Ask (`POST /dictation`). Missing or `available: false` shows no mic at all. `max_seconds` caps a whole recording (every part, kept by the app); `max_bytes` caps one part's request. */
  dictation?: { available?: boolean; max_seconds?: number; max_bytes?: number };
  /** Ask's own limits. Missing `max_question_chars` means 4000 (lib/ask-limit.ts is the one place that reads it). */
  ask?: { max_question_chars?: number };
  /** This API preserves reviewed visit imports and their original source spans. */
  visit_import_available?: boolean;
  /** Missing or false means the server does not accept new video uploads. */
  video_uploads_available?: boolean;
  /** Server supports read-only labor association projections and `/labor/links/refresh` (#1114). Never enables writes. */
  labor_links_available?: boolean;
  /**
   * Server accepts private labor writes negotiated by `X-Baby-Labor: 1` on family birth_step saves (#1114). Separate from
   * `labor_links_available`: reading links never means writes are ready. Not advertised yet; missing means off.
   */
  labor_writes_available?: boolean;
  active?: boolean;
  /** Only with the API's family stack on. */
  personal_space_id?: string;
  spaces?: BabySpace[];
  /** False only while the rehearsal's test list leaves this account out. */
  family_available?: boolean;
  /** Names of everyone who has been in this account's families. */
  people?: Record<string, string>;
  /** Only with the API's push flag on. Until it says so this phone asks for nothing and offers nothing. */
  /** `family_news`: the API can push "contractions started" and "baby is here" to the family members she picks. */
  reminders?: { push?: boolean; routines?: boolean; family_news?: boolean };
  /** Today's photos are each baby's, shared by its parents (`Child.today_photos`). An older API, or one rolled back, keeps her own in the profile. */
  shared_today?: boolean;
  /** Only from an API that keeps deletions for 30 days (Recently Deleted, migration 072); none means it doesn't. */
  recently_deleted?: { days: number; deleted_entry_photos?: boolean };
  /** Set only while the new Ask is on: the disclosure version to show and acknowledge. */
  ask_consent_version?: number | null;
  /** The API can add a baby's rough age to an Ask web search, for someone who says yes. */
  ask_search_age_choice?: boolean;
  /** Always there from an API that keeps these. An older one doesn't send it, and the app hides them. With `care_contacts`, this is her own profile copy, which builds before #875 show; this one shows `care_contacts.contacts`. */
  contacts?: CareContacts;
  /** What a save goes against: an API that sends it keeps an after-hours number, and saves only at /care-contacts. Until then this phone offers neither. */
  care_contacts?: CareContactsState;
}
/** Whose record the contacts are (a family's, or null for her own), its epoch and the revision this phone read, and what's on it. */
export interface CareContactsState {
  space_id: string | null;
  space_generation?: number;
  /** A family record's, set by its first save. Revisions start over if 069 is reverted and run again; this doesn't come back. */
  epoch?: string | null;
  revision: number;
  shared: boolean;
  contacts?: CareContacts;
  /** The people to call, from an API since #905: the list saved, or one made from the doctor and delivery until then. */
  people?: People;
  /** Before the first save (revision 0): which of the parents' own saves this phone was shown, sent back with that save. */
  seed?: string;
}
/** Only the fields that changed. A field sent as null is cleared, and a contact sent as null is cleared whole. */
export type CareLineChange = Partial<Record<keyof CareLine, string | null>>;
export interface CareContactsChange {
  space_id: string | null;
  expected_epoch: string | null;
  expected_revision: number;
  seed?: string;
  doctor?: CareLineChange | null;
  delivery?: CareLineChange | null;
  /** The whole list, never with a contact. */
  people?: People;
}
export interface Attachment {
  private_recovery?: boolean;
  id: string;
  name: string;
  mime_type: string;
  size: number;
}
export interface LocalFile {
  id: string;
  uri: string;
  name: string;
  mime_type: string;
  size?: number;
  uploaded_id?: string;
  /** Multipart video id, separate from the local file id so an expired reservation can be replaced. */
  video_upload_id?: string;
  /** A library photo's SHA-256, kept on this phone only, so picking it again for the same entry adds it once (#1030). */
  sha256?: string;
}
export interface Evidence {
  location?: string;
  text?: string;
  excerpt?: string;
  source?: string;
  timestamp?: string;
  [key: string]: unknown;
}
export interface RoutineItem {
  id: string;
  label: string;
  done: boolean;
}
export type TimingStage = "pregnancy" | "postpartum" | "baby";
/** When a saved tip applies, only as the source (or the parent) stated it. */
export interface Relevance {
  stage?: TimingStage | null;
  pregnancy_week_min?: number | null;
  pregnancy_week_max?: number | null;
  baby_age_min_weeks?: number | null;
  baby_age_max_weeks?: number | null;
  baby_age_unit?: "weeks" | "months" | null;
  quote?: string | null;
  origin?: "source" | "user";
}
/** An AI-proposed category; nothing is filed until the parent accepts it. */
export interface SuggestedCategory {
  name: string;
  collection_id?: string | null;
  confidence?: number;
  status: "pending" | "accepted" | "dismissed";
}
export interface FeedAction {
  id: string;
  action: "start" | "switch" | "pause" | "resume" | "finish";
  at: string;
  side?: "left" | "right";
  /** The revision this tap made, set by the API. A retry can't be told from the row alone, so this is the proof. */
  revision?: number;
}
/** A kick session's tap or take-back, or a contraction's stop or new end (`set_end`). */
export interface SessionAction {
  id: string;
  action: "tap" | "undo" | "finish" | "set_end";
  at: string;
  /** What an undo takes back. */
  target?: string;
  /** The set end a new one replaces, or none if it replaces the timer's stops. Only on `set_end`. */
  base?: string | null;
  /** As on a feed action. */
  revision?: number;
}
/** A timed contraction's end chosen by hand, which stands over its stops. Kept beside them, as the API keeps it. */
export interface EndSet {
  id: string;
  at: string;
  base?: string | null;
  /** The revision it made, set by the API. */
  revision?: number;
  /** The set ends it replaced, as each said, so a retry of one is known to be in, and one reusing its id isn't. */
  earlier?: { id: string; at: string; base?: string | null }[];
}
export type EventCategory = "appointment" | "family" | "celebration" | "milestone" | "reminder" | "other";
export interface EventRecurrence {
  frequency: "daily" | "weekly" | "monthly" | "yearly";
  interval?: number;
  /** The last day an occurrence can start, on the event's own calendar. */
  until?: string | null;
  /** Where the count starts when that's earlier than the event, as for a series split off another: Jan 31 keeps its month ends from a Feb 28 start. */
  anchor?: string | null;
}
/** What one occurrence changes. A field left out keeps the series' value, and null clears it. */
export interface EventOverrides {
  start?: string;
  end?: string | null;
  all_day?: boolean;
  title?: string;
  category?: EventCategory | null;
  category_label?: string | null;
  location?: string | null;
  attendees?: string[];
}
export interface EventException {
  original_start: string;
  cancelled?: boolean;
  overrides?: EventOverrides | null;
}
/** One dated showing of an event, as `GET /events` returns it. It's identified by its event and its original start. */
export interface EventOccurrence {
  completed_test?: boolean;
  event_id: string;
  original_start: string;
  occurrence_start: string;
  occurrence_end: string | null;
  all_day: boolean;
  timezone: string;
  title: string;
  category: EventCategory | null;
  /** Her own name for it. The API sends it from this release on, so an older answer has none. */
  category_label?: string | null;
  location: string | null;
  attendees: string[];
  child_id: string | null;
  repeats: boolean;
  changed: boolean;
  revision: number;
}
export interface WaterDetails {
  amount?: "gush" | "trickle" | "not_sure";
  color?: "clear" | "pink" | "green" | "not_sure";
  odor?: "none" | "strong" | "not_sure";
}
export interface CheckDetails {
  dilation_cm?: number;
  dilation_to_cm?: number;
  effacement_pct?: number;
  station?: number;
  weight?: number;
  weight_unit?: "lb" | "kg";
}
export type SentHomeReason = "not_dilated_enough" | "contractions_slowed" | "other";
export interface SentHomeDetails {
  reasons?: SentHomeReason[];
  instructions?: string;
}
export type LaborPhase = "pre_delivery" | "delivery" | "postpartum" | "unclassified";
export type LaborTimePrecision = "exact" | "approximate" | "range" | "unknown";
/**
 * Author-only read projection linking a personal labor journal original (with null cross-space `child_id`) to a live
 * child and optional shared arrival record ID. Never stored in generic `RecordData` or family payloads.
 */
export interface LaborAssociation {
  /** Child grant at read time and independent association revision. */
  access_version: number;
  revision: number;
  child_id: string;
  child_space_id: string;
  child_generation: number;
  /** Immutable record ID of the selected shared arrival, or null when ungrouped. */
  visit_id: string | null;
  phase: LaborPhase;
  time_precision: LaborTimePrecision;
}
export interface RecordData {
  private_recovery?: boolean;
  medical_visit?: boolean;
  /** This event is the baby's birth record, which holds the hospital papers (#986). Set once, and kept by the API. */
  completed_test?: boolean;
  birth_record?: boolean;
  provider_default_at?: number | null;
  provider_default?: boolean;
  paste_origin?: { text: string; start: number; end: number; original: boolean } | null;
  clinician_age?: string | null;
  doctor?: string | null;
  due_date_snapshot?: string | null;
  results?: string | null;
  result_status?: "unknown" | "pending" | "received" | null;
  follow_up?: string | null;
  /** A follow-up's visit, the one it came from (D0). Hidden from caregivers like the visit's other details. */
  from_visit?: string | null;
  /** The parent a visit is for, when it's no baby's (D0): an application user id. Unset on older visits, which are their maker's. */
  for_member?: string | null;
  /** Which of CDC's milestones this records. The title keeps the words she checked, even if CDC later rewords them. */
  milestone_id?: string;
  /** What a custom entry is, such as "Shot". */
  label?: string;
  provenance?: "caregiver_observation" | "clinician_instruction";
  /** A journal entry kept in her personal space from a family visit: that visit, read only by her own phone. */
  own_event_id?: string | null;
  visit_time_edited?: boolean;
  /** A journal entry that's a health concern about the baby (lib/concerns.ts). */
  concern?: boolean;
  /** A journal entry that's a good moment, shared with the family (lib/moments.ts). Never a concern too. */
  moment?: boolean;
  /** A moment, or a milestone's photos, a parent also shows to caregivers. Sent as false to take it back. */
  caregivers?: boolean;
  /** A journal entry timing a step of the birth day (lib/birth-day.ts). Its title says which; "other" is her own words. */
  birth_step?: "left_home" | "checked_in" | "labor" | "check" | "admitted" | "sent_home" | "other";
  /**
   * How her water broke, on its "Water broke" step (TACO: the step's time, then amount, color and odor). `{}` until she
   * picks one; the API keeps it only on a birth step (JournalData.water).
   */
  water?: WaterDetails;
  /** That water step turned out a false alarm, kept for the doctor rather than deleted. Sent as false to take it back. */
  false_alarm?: boolean;
  /** A cervix or exam check during labor/hospital visit. Kept on a "check" birth step (JournalData.check). */
  check?: CheckDetails;
  /** Why they were sent home and what the care team said to do next. Kept on a "sent_home" birth step (JournalData.sent_home). */
  sent_home?: SentHomeDetails;
  url?: string;
  topics?: string[];
  source_text?: string;
  user_text?: string;
  legacy_saved_text?: string;
  summary?: string;
  key_points?: string[];
  steps?: string[];
  creator?: string | null;
  platform?: string | null;
  thumbnail_url?: string | null;
  coverage_notes?: string[];
  evidence?: Evidence[];
  status?: string;
  method?: "breast" | "bottle" | "other";
  amount?: number | null;
  unit?: "ml" | "oz";
  side?: "left" | "right" | "both";
  duration_minutes?: number | null;
  /** A running feed's actions; everything else about it is derived from them, here and on the server. */
  actions?: FeedAction[];
  state?: "running" | "finished" | "unknown_end";
  /** What's in a bottle. Stored in the API's words; shown as Breast milk or Formula. */
  contents?: "breast_milk" | "formula" | null;
  /** A new formula bottle: how much was made. `amount` stays what she drank (lib/bottle-leftover.ts). */
  made?: BottleSize | null;
  /** A formula feed from an earlier bottle's leftover: that feed's id. It keeps that bottle's hour. */
  from_bottle?: string | null;
  end_at?: string | null;
  /** Movements felt in a kick session, from its actions. */
  count?: number;
  session_actions?: SessionAction[];
  end_set?: EndSet;
  /** A contraction: how strong it felt and where she was, her own notes, both optional. Sent as null to clear (ContractionData). */
  strength?: "mild" | "medium" | "strong" | null;
  position?: "up" | "lying" | null;
  type?: "wet" | "dirty" | "both" | "dry" | "spit_up" | "vomit";
  size?: "small" | "half" | "most";
  feed_id?: string | null;
  bile?: boolean;
  blood?: boolean;
  /** A poo's colour, as the API stores it. */
  color?: "black" | "green" | "yellow" | "brown" | "red" | "white" | null;
  texture?: "runny" | "seedy" | "soft" | "formed" | "hard" | "sticky" | "other" | null;
  texture_note?: string | null;
  /** A diaper logged from the widget: the only kind its Undo takes back. */
  source?: "widget";
  routine_type?: "checklist" | "schedule";
  items?: RoutineItem[];
  reminder_at?: string;
  timezone?: string;
  repeat?: "none" | "daily" | "weekly";
  enabled?: boolean;
  attachment_ids?: string[];
  record_ids?: string[];
  relevance?: Relevance | null;
  suggested_category?: SuggestedCategory | null;
  /** An event's start is its `occurred_at`, and no child means the whole family. `timezone` is its own calendar. */
  end?: string | null;
  all_day?: boolean;
  category?: EventCategory | null;
  /** Her own name for the kind of event. Only a category of "other", or none, shows it. */
  category_label?: string | null;
  location?: string | null;
  attendees?: string[];
  /** Minutes before the start; for an all-day event, before 9 AM on its first day. */
  reminder_minutes?: number[];
  recurrence?: EventRecurrence | null;
  exceptions?: EventException[];
  [key: string]: unknown;
}
export interface BabyRecord {
  /** Local finished-feed create only. A pending backfill must not hide a live timer. */
  preserve_running_feed?: true;
  cache_partial?: boolean;
  id: string;
  kind: Kind;
  title: string;
  body: string;
  child_id: string | null;
  occurred_at: string;
  data: RecordData;
  revision: number;
  created_at: string;
  updated_at: string;
  /** Where it lives, once the API lists spaces. Until then everything is personal. */
  space_id?: string;
  generation?: number;
  /** Who logged it, with spaces listed. Null once that account is gone, and missing while it's still queued here. */
  created_by?: string | null;
  /** For a caregiver, which of its photos are her own uploads, so a phone that didn't upload them keeps them (#988). */
  own_attachment_ids?: string[];
  /** For a caregiver, from an API that says: whether it's a parent's own visit, which they see and never change (Dec 10). */
  parents_visit?: boolean;
  /** Optional author-only labor association projection for capable readers (#1114). Never sent in generic `RecordWrite`. */
  labor_association?: LaborAssociation | null;
}
export type RecordWrite = Pick<BabyRecord, "preserve_running_feed" | "id" | "kind" | "title" | "body" | "child_id" | "occurred_at" | "data"> & {
  /** Explicit correction only. Omitted on ordinary timer edits, null for a cleared length. */
  feed_end_at?: string | null;
  revision?: number;
  space_id?: string;
  generation?: number;
};
export interface RecordPage {
  items: BabyRecord[];
  total: number;
  has_more: boolean;
  /** Parent-visible images on this page confirmed free of bottle-feed links anywhere in their space. */
  cover_attachment_ids?: string[];
  /** When the server answered, by the database clock that stamps `created_at`. An older API doesn't send it. */
  server_now?: string;
  timing?: { mode: "now" | "upcoming"; stage: "pregnancy" | "baby"; pregnancy_week?: number; pregnancy_day?: number;
    baby_age_weeks?: number; child_id?: string; basis: "child" | "query"; today?: string };
}
export type SuggestionStatus = "accepted" | "dismissed" | "conflict" | "no_suggestion" | "unavailable" | "category_full";
export interface SuggestionResult {
  results: { record_id: string; status: SuggestionStatus; collection_id?: string | null }[];
  records: BabyRecord[];
  collections: BabyRecord[];
}
export interface ImportJob {
  id: string;
  status: string;
  record_id?: string | null;
  error?: string | null;
  /** Private device snapshot taken durably before admission, never sent to the API. */
  baseline?: BabyRecord | null;
  automatic?: boolean;
  reconciled?: boolean;
  space_id?: string;
  generation?: number;
}
export interface Citation {
  id: string;
  title: string;
  excerpt: string;
  /** Present on newer responses; older stored conversations omit it. */
  kind?: Kind;
}
/** A link from the trusted list a new-Ask answer used. */
export interface WebSource {
  url: string;
  title: string;
  domain: string;
  ref?: string;
}
export type AskHelp = "urgent_maternal" | "harm" | "baby_unwell" | "mental_health" | "cant_answer";
export interface Proposal {
  kind: Kind;
  title: string;
  body: string;
  data: RecordData;
  /** A suggested event's start. Other kinds are dated when she saves them. */
  occurred_at?: string;
}
/** What one prepared change sets, or what it stood at before: the entry's own fields it names, and only those. */
export interface AskChangeFields { title?: string; body?: string; child_id?: string | null; occurred_at?: string; data: RecordData }
/** A log, change or delete Ask prepared (api/app/domains/baby/ask_changes.py). Nothing is saved until she taps Save. */
export interface AskChange {
  /** Also the queued change's id, so a second tap can't save it twice. */
  id: string;
  /** `tap` is the next tap on a feed's running timer. */
  action: "add" | "edit" | "delete" | "tap";
  record_id: string;
  kind: Kind;
  title: string;
  child_id: string | null;
  occurred_at: string;
  /** Everything it changes, in words: the API refuses a change with no line for it. */
  lines: { label: string; before: string | null; after: string | null }[];
  entry?: { body: string; data: RecordData };
  just_me?: boolean;
  /** Something much like it is already logged. */
  similar?: string;
  revision?: number;
  was?: AskChangeFields;
  now?: AskChangeFields;
  /** Only a timed feed's start or side changes, so its end stays where she tapped it. */
  keeps_timer?: boolean;
  /** A delete that takes every date of a repeating event. */
  every_date?: boolean;
  /** A tap's own values, and the feed's taps its card was made from. */
  tap?: Pick<FeedAction, "at" | "side"> & { action: Exclude<FeedAction["action"], "start"> };
  taps?: string[];
}
/** What she did with a prepared change on this phone. `saved` can still be undone for a while. `mutation` is the save Edit queued for it, with her own changes. */
export interface AskChangeKept { state: "saved" | "undone" | "removed"; at: string; mutation?: string }
export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  rich_message?: string;
  /** The answer as written, in simple Markdown (lib/answer-markdown.ts). */
  markdown?: string;
  citations?: Citation[];
  proposal?: Proposal;
  changes?: AskChange[];
  sources?: WebSource[];
  help?: AskHelp | null;
  id?: string;
}
export interface Conversation {
  id: string;
  scope: Scope;
  record_id: string | null;
  child_id: string | null;
  title?: string;
  updated_at?: string;
  /** Set when this chat was opened about one day. */
  focus_date?: string | null;
  messages?: ChatMessage[];
}
export interface ChatResult {
  /** Null only when an urgent reply couldn't be kept in the chat: she still gets the reply. */
  conversation_id: string | null;
  message: string;
  rich_message?: string;
  /** The answer as written, in simple Markdown (lib/answer-markdown.ts). */
  markdown?: string;
  citations: Citation[];
  proposal?: Proposal;
  changes?: AskChange[];
  sources?: WebSource[];
  help?: AskHelp | null;
}
/**
 * What a save or draft was built on: the queued changes to this record it already showed, oldest first. Only these can
 * move it to a newer revision. Copies kept by an earlier test build hold more here, which nothing reads.
 */
export interface SaveBase { after: string[] }
/** What became of a queued change: the revision it's proven to have made, or that it was discarded. Neither means not known. */
export interface SettledChange {
  /** The private destination of this create, even while sync is replacing the personal snapshot. */
  personalBirth?: { space_id: string; generation: number };
  made?: number; discarded?: boolean; made_for?: Record<string, number>;
  /** Discarded because its entry was already gone from the API, so a delete was as good as done. */
  gone?: boolean;
  /** Taken out for a private copy of its own, which this queued change saves. */
  copied?: string;
  /** A sleep's End taken back by Undo, and the end time it carried. A draft still holding exactly that time lets it go (`settledDraft`). */
  ended?: string }
/** How an open editor is changing a repeating event. `series` is the event as it was when she chose. */
export interface EventEdit {
  scope: "one" | "future";
  original_start: string;
  series: Pick<BabyRecord, "title" | "body" | "child_id" | "occurred_at" | "data">;
}
export type LogFormDraft = import("./more-logs").LogForm;
export const deviceVersion = 4;
/** Unfinished editor work is recovery content, never an outbox mutation. */
export interface HeldDraft {
  /** Source grant for a family Birth day note and its pending create, if any. */
  birthRecovery?: { mutationId?: string; grant: string | number; childId: string;
    confirmedPersonal?: { space_id: string; generation: number } };
  id: string;
  slot?: string;
  /** Only late autosaves replace this row; departure snapshots stay separate. */
  editor?: boolean;
  /** Old Retry erased whether Save was pressed. Requires an explicit send decision. */
  uncertain?: boolean;
  draft: EditorDraft;
  /** Legacy actions whose uncertain ancestor must be reviewed first. Never automatically replayed. */
  followups?: Mutation[];
}
/**
 * A labor alert as this phone keeps it (#991): the family and generation it was raised for, so a reset or leaving takes it with
 * that family even when its baby isn't in the snapshot, and the latest contraction its session was seen to reach, so history the
 * cache cut short after a relaunch isn't taken for a break of over 2 hours. Older alerts have neither.
 */
export type HeldLaborAlert = import("./labor-rule").LaborAlert & { space_id?: string; generation?: number; through?: string };
export interface EditorDraft {
  feed_timing?: import("./feed-timing").FeedTimingInput;
  id: string;
  /** An existing entry's space, copied with it into the draft. */
  space_id?: string;
  generation?: number;
  /** Shared with family or Just me, as she chose on a new entry. */
  shared?: boolean;
  kind: Kind;
  title: string;
  body: string;
  child_id: string | null;
  occurred_at: string;
  data: RecordData;
  revision?: number;
  files: LocalFile[];
  existing?: boolean;
  base?: SaveBase;
  /** What she's typed into a log's fields, kept even while it can't be saved. Never sent to the API. */
  log_form?: LogFormDraft;
  event_edit?: EventEdit;
  /** A new Photo she's marked as a first. It stays a journal draft while she edits, and Save sends a milestone (lib/entry-shape.ts). Never sent. */
  first?: boolean;
  /** A new Photo's "Show on Today", on unless she turns it off. Never sent. */
  on_today?: boolean;
  /** The birth date a new photo of the baby was put on (#1017), so a corrected date moves it along while it's unfinished. Never sent. */
  born_on?: string;
}
/** The API's codes for a photo upload refused because storage or today's allowance is used up. */
export type PhotoLimit = "baby_storage_full" | "baby_daily_files";
export type Mutation = {
  /** Local display only. An arrival edit or delete retains the access version it was queued under. */
  arrivalAccessVersion?: number;
  /** Recovery content from an editor, without Save intent. Never eligible for delivery. */
  draft_only?: boolean;
  localOnly?: boolean;
  /** The space it's for, and `generation` is that space's. None with the API's family flag off, or from an older build. */
  space_id?: string;
  /** The family it was for, once this account is out of it. It's kept to copy or discard, and never sent. */
  left_space?: string;
  /** How many times the API has said its row moved. */
  retargets?: number;
} & (
  | {
      id: string;
      generation: number;
      type: "save";
      record: RecordWrite;
      files: LocalFile[];
      base?: SaveBase;
      /** A parent confirmed attribution of a previously unassigned entry. */
      assignment?: boolean;
      /** A category chosen on the share sheet, filed once this lands. Best effort: it's saved either way. */
      file_into?: string;
      /** Waiting to try again after the service said not yet, or held on this phone while Undo shows. */
      hold_until?: string;
      attempts?: number;
      error?: string;
      conflict?: boolean;
      /** Ends a running sleep, setting only `end_at`. If the other phone ended it first, theirs stands (`sleepEndRefused`). */
      sleep_end?: boolean;
      /** Takes these photos off the entry, held on this phone while Undo shows (`lib/album.ts`). Edit opening on it sends it. */
      photo_removal?: string[];
      /** A new log Undo can take back while its request hasn't begun: a one-tap log, which goes at once, or a photo batch
       * part held with `hold_until` while its Undo shows. The sync loop marks it `sent` first, so Undo knows when to delete instead. */
      held_create?: boolean;
      /** An edit from an Ask card: the sync loop marks it sent before its request begins, so Undo can take it back until then. */
      marks_sent?: boolean;
      /** A held change or birth arrival whose request has begun. The API may have it. */
      sent?: boolean;
      /** Base revision of a dispatched arrival save whose reply was lost. */
      uncertainArrivalRevision?: number;
      /** Actual attachment list on that request, including newly uploaded photos. */
      uncertainArrivalAttachments?: string[];
      /** How many times an End has gone again on a version the other phone changed. Past the first, it backs off. */
      rebased?: number;
      /** An edit the API answered 404: its log was deleted, or this account can't see it now. It waits in Sync, and its copy isn't shown (`pendingRecords`). */
      gone?: boolean;
      /** Written by the Birth record's reconcile (`lib/birth-sync.ts`), not typed by her: a 409 or 410 settles quietly. */
      birth_sync?: boolean;
      /** A new diaper's photo upload stopped on this limit. Sync can offer to send the details without the photos. */
      photo_limit?: PhotoLimit;
    }
  | { id: string; generation: number; type: "delete"; record: BabyRecord; hold_until?: string; attempts?: number; error?: string; conflict?: boolean;
      /** Its request has begun, so the API may have it and Undo can no longer take it back. */
      sent?: boolean;
      /** What it deleted, in words ("Diaper"), so Undo can be offered again after a relaunch inside its window. */
      label?: string;
      /** Deleted together with others in one tap, all sharing this: Undo, now or after a relaunch, takes them all back. */
      batch?: string;
      /** How many deletes that tap made, so a relaunch can tell whether all of them are still here to take back. */
      batch_size?: number;
      /** The other phone changed this log first. While it's a conflict the log shows again, and she's asked whether to still delete it. */
      changed_elsewhere?: boolean;
      /** `/changes` said the row left its space while she was being asked. Gone and moved look the same there, so the sync loop reads it again. */
      recheck?: boolean }
  | {
      /** "All future" from a later date. One change, so the series can't end unless the next one starts. The id is the new event's, which makes a retry the same split. */
      id: string;
      generation: number;
      type: "event_split";
      /** The series as it'll be, for showing until this lands. The API works out its end again from what it holds. */
      series: RecordWrite;
      event: RecordWrite;
      from_start: string;
      files: LocalFile[];
      base?: SaveBase;
      hold_until?: string;
      attempts?: number;
      error?: string;
      conflict?: boolean;
    }
  | {
      /** The action's own id, which is what makes a retry idempotent. */
      id: string;
      generation: number;
      type: "feed_action";
      record_id: string;
      action: FeedAction;
      /** Stays on this phone until then: for Undo, or between retries. */
      hold_until?: string;
      /** Its request has begun, so the API may already have it. Undo can't take it back any more. */
      sent?: boolean;
      attempts?: number;
      error?: string;
      conflict?: boolean;
    }
  | {
      /** The action's own id, as on a feed action. */
      id: string;
      generation: number;
      type: "session_action";
      record_id: string;
      action: SessionAction;
      hold_until?: string;
      sent?: boolean;
      attempts?: number;
      error?: string;
      conflict?: boolean;
    }
  | {
      /** "Baby's here" with no signal: only the birth date changes, and only from the value it saw. */
      id: string;
      generation: number;
      type: "child_birth";
      child_id: string;
      birth_date: string | null;
      previous: string | null;
      /** From the birth flow: her name for the baby and the birth answers, sent with the date. */
      name?: string;
      details?: BirthDetails;
      /** What those were before, for Undo: null was nothing. */
      previous_name?: string;
      previous_details?: BirthDetails;
      hold_until?: string;
      sent?: boolean;
      attempts?: number;
      error?: string;
      conflict?: boolean;
    }
  | {
      /** A person's reminder settings. Only what's named changes. */
      id: string;
      generation: number;
      type: "reminder_prefs";
      patch: PrefsPatch;
      hold_until?: string;
      sent?: boolean;
      attempts?: number;
      error?: string;
      conflict?: boolean;
    }
  | {
      /** A "Buttons & cards" switch: only these keys change, and the API merges them key by key. */
      id: string;
      generation: number;
      type: "child_tracking";
      child_id: string;
      tracking: Record<string, boolean>;
      /** What each key was, for when it's discarded. Null means it was following its default. */
      previous: Record<string, boolean | null>;
      hold_until?: string;
      sent?: boolean;
      attempts?: number;
      error?: string;
      conflict?: boolean;
    }
  | {
      id: string;
      generation: number;
      type: "import";
      baseline?: BabyRecord | null;
      automatic?: boolean;
      automatic_epoch?: number;
      url?: string;
      text?: string;
      record_id?: string;
      attachment_ids?: string[];
      files: LocalFile[];
      child_id?: string | null;
      topics?: string[];
      error?: string;
      conflict?: boolean;
    }
);
/** A breastfeed being timed by an older build, on one device. It finishes the old way, then is gone. Active time is the sum of segments; a pause
 * closes the open segment. It belongs to one Baby space generation and is never synced. */
export interface FeedTimer {
  child_id: string;
  generation: number;
  started_at: string;
  segments: { side: "left" | "right"; started_at: string; ended_at?: string }[];
  paused_at?: string;
  /** The record this timer's feed was already saved as. Without one, it saves its own entry. */
  record_id?: string;
}
export type ReminderKind = "event" | "visit_prep" | "import" | "feed_interval" | "running_timer" | "pregnancy_week" | "milestone_window" | "well_visit" | "family_news";
export interface KindPref {
  enabled: boolean;
  /** Comes through quiet hours, as time-sensitive. */
  break_through: boolean;
  hours: number | null;
  feed_hours: number | null;
  sleep_hours: number | null;
}
export interface QuietHours {
  start: string;
  end: string;
  timezone: string;
}
export interface ReminderPrefs {
  quiet_hours: QuietHours | null;
  kinds: Partial<Record<ReminderKind, KindPref>>;
}
export interface PrefsPatch {
  quiet_hours?: QuietHours | null;
  kinds?: Partial<Record<ReminderKind, Partial<KindPref>>>;
}
/** One row of `/reminders/due`. Its words are for this person's own Today, never a lock screen. */
export interface DueReminder {
  id: string;
  kind: string;
  space_id?: string;
  text: string;
  due_at: string;
  delivery: string;
  identity: string;
  data: Record<string, unknown>;
}
/** One row of `/reminders/upcoming`: what a phone can hold as its offline copy. */
export interface UpcomingReminder {
  id: string;
  kind: string;
  space_id?: string;
  identity: string;
  fire_at: string;
  text: string;
  time_sensitive: boolean;
  data: Record<string, unknown>;
}
/** Sensitive local draft for "Other symptoms" on the hospital call sheet, scoped for access/lifecycle purge and excluded from backup. */
export interface CallSheetSymptomsDraft {
  text: string;
  owner: string;
  child_id: string;
  space_id?: string;
  generation?: number;
}

/** A daily check for one medicine, kept on this phone. It never holds a dose: only the name she logged and, if she chose one, when to remind her. */
export interface MedicineCheck {
  child_id: string;
  name: string;
  /** "HH:MM" on the family's clock (the profile's time zone), or none for no reminder. */
  remind_at?: string | null;
}
/**
 * Durable, bounded worklist of personal labor record IDs whose author-only visit links
 * need server revalidation after a confirmed family grant change (#1114).
 * Never stores family space IDs, child IDs, visit IDs, or medical content, and stays out of device text backups.
 */
export interface LaborLinkRefreshState {
  /** An unknown bootstrap interrupted paging. Wait for the personal feed to finish. */
  awaitingPersonalPage?: true;
  /** Continue an overflow scan in personal record ID order after relaunch. */
  scanAfter?: string;
  owner: string;
  generation: number;
  record_ids: string[];
}
export interface DeviceState {
  /** Display only. A unit toggle must never change the recorded measurement. */
  checkDisplayUnits?: Record<string, { unit: "lb" | "kg"; space_id?: string; generation?: number }>;
  visitDefaults?: Record<string, { doctor: string | null; location: string | null } | null>;
  /** Each family's active parents as last read, by `space:generation`, so a visit's "Who is it for?" names them from its first draw, offline too. Only while she's a parent there. */
  familyParents?: Record<string, { id: string; name: string }[]>;
  feedTimer?: FeedTimer;
  /** What the API said is waiting, for the offline copy. */
  upcomingReminders?: UpcomingReminder[];
  /** What the API last said is due, for Today with no signal. */
  dueReminders?: DueReminder[];
  /** Dismissed here and not heard yet. */
  dismissing?: string[];
  /** Labor and birth news she chose to send, kept here until the API has it. */
  pendingNews?: import("./family-news").PendingNews[];
  /** The API's copy of this person's settings. Only with its push flag on. */
  reminderPrefs?: ReminderPrefs;
  /** Taps the API couldn't apply, kept until she has seen why. */
  feedNotices?: string[];
  /** Ask has shown its reminder about sources on this device. */
  askNoticeSeen?: boolean;
  /** Ask's prepared changes she has saved, undone or taken off, by change id, newest last (`lib/ask-changes.ts`). */
  askChanges?: Record<string, AskChangeKept>;
  /** She's been told, at her first mic tap, that a recording goes to OpenAI to become text and isn't kept. */
  dictationNoticeSeen?: boolean;
  /** The contraction timer's list on this phone: by hour (the default, when unset) or one list, as she last chose. */
  contractionList?: "hours" | "one";
  /** Other symptoms typed on the hospital call sheet, kept locally by owner/child/space/generation so back and reload preserve authorized drafts. Excluded from backup. */
  callSheetSymptoms?: Record<string, CallSheetSymptomsDraft>;
  /** She's answered "so Kami can tell you the moment labor starts", either way: it's only asked once. */
  newsAskSeen?: boolean;
  /** She's answered Today's one-time "Turn on notifications", either way, on this phone. */
  notifyAskSeen?: boolean;
  /** The contraction timer's "your rule is met" alert on this phone, by child id: shown until she dismisses it (`lib/labor-rule.ts`). */
  laborAlerts?: Record<string, HeldLaborAlert>;
  /** Today's cards she chose to hide on this phone: "this_week", "age_card" (or "day_of_life" from before it), and per baby. */
  hiddenToday?: string[];
  /** Entries whose photos she asked to show on Today before they'd uploaded, by record and baby (`lib/today-photos.ts`). */
  todayPending?: { record: string; child: string; batch?: string; after?: string; before?: string; confirmed?: string[] }[];
  /** Where each baby's last "While you were away" look ended, by the server's `server_now`, on this phone, by child id. The next look starts there. */
  todaySeen?: Record<string, string>;
  /** Entries whose doctor line she's opened on this phone (`openedKey`), so Today's card for them is shorter. It never goes sooner for it. */
  doctorOpened?: string[];
  /** Medicines this person chose to check off each day on this phone, each with an optional reminder. Off unless she turns one on. */
  medicineChecks?: MedicineCheck[];
  routine_sync?: { owner: string; generation: number; complete: boolean; managed_ids: string[] };
  fileUploads: Record<string, string>;
  fileReleases?: string[];
  /** Where a released upload lives, by its id, when it was held by a queued change to a family. Missing means her own space. */
  fileReleaseFences?: Record<string, { generation: number; space_id: string }>;
  /** Local attachment URIs whose delete failed after access ended; retried on later commits/launches. */
  pendingFileDeletes?: string[];
  bootstrap?: Bootstrap;
  records: BabyRecord[];
  outbox: Mutation[];
  /** Recent changes that have left the outbox, for an editor opened before they did. */
  settled?: Record<string, SettledChange>;
  /**
   * The Birth record's Hep B shot and going-home weight this phone has made or found, by fixed id (`lib/birth-sync.ts`):
   * the row standing for it (a fresh one if she deleted it and changed the weight) and the details last applied to it.
   * Kept so a row she deleted is never made again from the same details.
   */
  birthSynced?: Record<string, { id: string; child: string; applied?: string }>;
  drafts: Record<string, EditorDraft>;
  heldDrafts?: HeldDraft[];
  /** By child id, or `new` for a profile not saved yet. Not in `drafts`: those are all records. */
  childDrafts?: Record<string, ChildDraft>;
  /** Doctor and delivery numbers typed and not saved yet, with the record they were typed for. */
  contactDraft?: import("./contacts").ContactDraft;
  /** Families this phone took itself out of (`withoutFamily`), by id, at the generation it last knew: one coming back at another generation is another family, and what's queued for the old one retires. */
  leftFamilies?: Record<string, number>;
  /** The people to call as she's changing them and hasn't saved, with the record and list she started from. */
  peopleDraft?: import("./contacts").PeopleDraft;
  /** Unfinished edits to each baby's doctor from People to call, by child id, stamped with the space they were typed for. */
  doctorDrafts?: Record<string, import("./contacts").DoctorDraft>;
  imports: ImportJob[];
  /** "Organize everything waiting", while it runs and until she dismisses what it did. */
  organizeRun?: import("./organize-waiting").OrganizeRun;
  /** After a run met the daily limit: "Organize all" isn't offered again until then. */
  organizeHeldUntil?: string;
  /** Saved posts a read showed can never be read as they are (private, gone, out of tries). "Organize all" leaves them out. */
  unreadableSources?: string[];
  selectedChild: string | null;
  /** Her own babies she's chosen to keep alongside a family's, so she's only asked once. */
  personalBabiesKept?: string[];
  /** What the API said was removed, newest last. It's the only proof a row is gone: not being here proves nothing. */
  removed?: string[];
  /** Reject in-flight visit reads across confirmed deletes and sync restores. */
  laborArrivalVersion?: number;
  /** Events, resets or removal history evictions that can make a complete calendar snapshot obsolete. */
  calendarVersion?: number;
  /** Resets and evictions can lose proof that an uncached event was deleted. */
  removalHistoryVersion?: number;
  /** Children whose Birth event was withheld after conflicting calendar and detail reads. */
  birthLookupPending?: string[];
  /** Which storage shape this was saved in. None means a build before spaces. */
  version?: number;
  /** How far `/changes` has come in each space, and the access versions that came with it. */
  /** `resync`: families whose snapshot was reset and isn't all in yet. Their babies and rows are being brought back, so nothing is concluded from them being missing (#979). */
  changes?: { memberships?: Record<string, string>; cursor: Record<string, number>; access: Record<string, number>; resync?: string[]; /** Pages of a pass are still to come: a baby missing now (moving between spaces, say) may be on a later one. */ more?: boolean; /** Which families' pages are still to come (a family's pages move when one of its rows is edited or deleted, so a half pass is no earlier state of it). Absent on a phone that last wrote `more` before this: then it means every family. */ moreSpaces?: string[] };
  /** Personal labor record IDs awaiting server visit-link revalidation after a confirmed family grant change (#1114). Excluded from backup. */
  laborLinkRefresh?: LaborLinkRefreshState;
  /** Newer family grants seen by detail reads. Never advance the sync cursor or its access version here. */
  laborGrantFloor?: Record<string, { generation: number; version: number }>;
}
/** Keep birth sync and paper lookup state only for babies still on this phone. */
export const birthSyncedFor = (state: Pick<DeviceState, "birthSynced" | "birthLookupPending">, keeps: (childId: string) => boolean) => {
  const kept = Object.entries(state.birthSynced ?? {}).filter(([, done]) => keeps(done.child));
  return {
    ...(kept.length ? { birthSynced: Object.fromEntries(kept) } : {}),
    ...(state.birthLookupPending ? { birthLookupPending: state.birthLookupPending.filter(keeps) } : {}),
  };
};
export const emptyState = (): DeviceState => ({
  version: deviceVersion,
  fileUploads: {},
  records: [],
  outbox: [],
  drafts: {},
  imports: [],
  selectedChild: null,
});
export const kindName: Record<Kind, string> = {
  source: "Saved post",
  journal: "Journal entry",
  feeding: "Feeding",
  sleep: "Sleep",
  diaper: "Diaper",
  spit_up: "Spit-up",
  routine: "Routine",
  question: "Doctor question",
  collection: "Category",
  contraction: "Contraction",
  kick_session: "Kick count",
  pumping: "Pumping",
  medicine: "Medicine",
  temperature: "Temperature",
  growth: "Growth",
  milestone: "Milestone",
  custom: "Entry",
  event: "Event",
};
/** A kind's name, for words built around it. A kind from a newer build has none yet, and must not crash the screen. */
export const kindWord = (kind: Kind) => kindName[kind] ?? "Entry";
export const careKinds: Kind[] = ["feeding", "sleep", "diaper", "spit_up"];
// Only the transient iOS SecureStore read failure. Other Keychain errors need separate review.
export function lockedKeychainRead(message: string) {
  return /getValueWithKeyAsync/i.test(message) && /user interaction is not allowed/i.test(message)
    && /KeyChainException|ExpoSecureStore/i.test(message);
}
/**
 * The Keychain shut by the phone's lock, for any SecureStore call: a read, a write (the vault's manifest is kept with
 * `setItemAsync`) or a delete, or the bare exception. Not only reads, as `lockedKeychainRead` is for upgrades.
 */
export function lockedKeychain(message: string) {
  return /user interaction is not allowed/i.test(message)
    && /KeyChainException|ExpoSecureStore|(get|set|delete)ValueWithKeyAsync/i.test(message);
}
/**
 * iOS refusing a file because the phone is locked (Data Protection): the POSIX error, Foundation's permission errors
 * (NSCocoaErrorDomain 257 and 513, with their own words), and expo-file-system's own words for a read or write it couldn't
 * do. Its legacy read of a locked file opens nothing, so it even says the file doesn't exist. Those words also fit a real
 * fault, so only trust this while the app isn't in front: in front, the phone is unlocked.
 */
export function lockedFileAccess(error: unknown) {
  if (!(error instanceof Error)) return false;
  const code = (error as { code?: unknown }).code, text = `${error.message} ${typeof code === "string" ? code : ""}`;
  return /\bEPERM\b|operation not permitted|NSCocoaErrorDomain\D{0,20}\b(257|513)\b|don[’']t have permission/i.test(text)
    || /protected data|data protection|protection class/i.test(text)
    || /File '.*' (is not readable|is not writable|does not exist)|Writing to '.*' file has failed/.test(text)
    || /Unable to (read from|write to) a file handle|Unable to write base64 data|ERR_FILE_NOT_(READABLE|WRITABLE|EXISTS)/.test(text);
}
/**
 * Storage the phone's lock is keeping shut: the Keychain, or a protected file, said by the error or the one it wraps
 * (`inVault`). Only trust it while the app isn't in front.
 */
export function lockedStorage(error: unknown, depth = 0): boolean {
  if (!(error instanceof Error)) return false;
  return lockedKeychain(error.message) || lockedFileAccess(error) || (depth < 2 && lockedStorage(error.cause, depth + 1));
}
export const unlockDeviceMessage ="Your phone couldn’t open secure storage. Unlock it and try again.";
export function messageFor(error: unknown) {
  if (error instanceof Error && lockedKeychain(error.message)) return unlockDeviceMessage;
  return error instanceof Error ? error.message : "Something interrupted this step. Your draft is safe. Try again.";
}
export function optimisticRecord(write: RecordWrite): BabyRecord {
  const now = new Date().toISOString();
  return { ...write, revision: write.revision ?? 0, created_at: now, updated_at: now };
}

function sourceDisplayText(value: unknown, maximum: number) {
  if (typeof value !== "string") return "";
  const text = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim();
  return text.length > maximum ? text.slice(0, maximum - 1) + "…" : text;
}
/** Match the API's 30 notes / 300 characters without exposing malformed object fields. */
export function sourceProcessingNotes(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const notes = [
    ...new Set(
      value
        .slice(0, 30)
        .map((note) => sourceDisplayText(note, 300))
        .filter(Boolean)
    ),
  ];
  // This exact extractor warning describes sampled frames, not complete video
  // coverage. Keep the source's timestamp spelling, including decimal precision.
  const sampled = notes.map((note) =>
    /^image:[0-7] sampled at ((?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?)s; samples do not cover every frame\.$/.exec(note)
  );
  const timestamps = sampled.flatMap((match) =>
    match && Number.isFinite(Number(match[1])) ? [match[1]] : []
  );
  if (timestamps.length < 2) return notes;
  const grouped = `${timestamps.length} video frames were sampled at ${timestamps.join(", ")} seconds. Details between frames may be missing.`;
  // Never shorten away timestamps to fit the existing display bound.
  if (grouped.length > 300) return notes;
  let inserted = false;
  return notes.flatMap((note, index) => {
    if (!sampled[index] || !Number.isFinite(Number(sampled[index]![1]))) return [note];
    if (inserted) return [];
    inserted = true;
    return [grouped];
  });
}
/** Only translate recognized acquisition locations; never display internal identifiers. */
export function sourceEvidenceLocation(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 160) return;
  const attachment = /^attachment:([0-7])(?::(.+))?$/.exec(value);
  const location = attachment ? attachment[2] : value;
  if (attachment && !location) return `Attachment ${Number(attachment[1]) + 1}`;
  const names: Record<string, string> = {
    caption: "Source caption",
    transcript: "Audio transcript",
    uploaded_transcript: "Audio transcript",
    pasted_text: "Text you added",
    provided_text: "Text you added",
    page_text: "Website text",
    document_text: "Document text",
  };
  let label = Object.hasOwn(names, location ?? "") ? names[location ?? ""] : undefined;
  const page = /^document_page:([1-9]\d{0,2})$/.exec(location ?? "");
  const image = /^image:(\d{1,2})$/.exec(location ?? "");
  const frame = /^uploaded_frame:(\d{1,4}(?:\.\d)?)s$/.exec(location ?? "");
  if (page) label = `Document page ${page[1]}`;
  if (image) label = `Source image ${Number(image[1]) + 1}`;
  if (frame && Number(frame[1]) <= 1800) label = `Sampled video frame at ${Number(frame[1])} seconds`;
  if (!label) return;
  return attachment ? `Attachment ${Number(attachment[1]) + 1} · ${label}` : label;
}
export function sourceEvidenceItems(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 100).flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const text = sourceDisplayText(entry.text, 12000) || sourceDisplayText(entry.excerpt, 12000);
    return text
      ? [
          {
            text,
            location: sourceEvidenceLocation(entry.location),
            timestamp: sourceDisplayText(entry.timestamp, 80),
            source: sourceDisplayText(entry.source, 160),
          },
        ]
      : [];
  });
}

/** "1 pending change" / "3 pending changes". */
export function pendingChanges(count: number) {
  return `${count} pending ${count === 1 ? "change" : "changes"}`;
}

/**
 * One item in Recently Deleted: a whole entry, or a file taken off one. In a family both parents get what either deleted
 * there; a caregiver only their own milestones and photos; a personal space's only its owner.
 */
export interface TrashItem {
  id: string;
  kind: "entry" | "file";
  space_id: string;
  record_id: string;
  deleted_at: string;
  purge_after: string;
  /** `deleted` marks photos whose entry was deleted (#1241); nothing ever says who deleted it. */
  entry: { kind: Kind; occurred_at: string | null; child_id: string | null; title?: string; body?: string; moment?: boolean; concern?: boolean; deleted?: boolean; original_only?: boolean };
  files: { id: string; name: string; mime_type: string }[];
}

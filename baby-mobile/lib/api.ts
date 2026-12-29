import type {
  Attachment,
  Bootstrap,
  BabyRecord,
  ChatResult,
  DueReminder,
  EventOccurrence,
  SuggestionResult,
  Child,
  Conversation,
  FeedAction,
  ImportJob,
  Kind,
  PrefsPatch,
  CareContacts,
  CareContactsChange,
  CareContactsState,
  Profile,
  ReminderPrefs,
  SessionAction,
  RecordPage,
  RecordWrite,
  Scope,
  TrashItem,
  UpcomingReminder,
} from "./models";
import type { CareDay } from "./tracker";
import type { CareStats, StatsChoice } from "./care-stats";
import type { ChangesAnswer } from "./changes";
import { LABOR_LINK_REFRESH_MAX_BATCH_SIZE, type LaborLinkRefreshReply } from "./labor-link-refresh";
import type { LaborCheckWire, QueuedLaborCheck } from "./labor-check-request";
import { sendLaborCheck } from "./labor-check-transport";
import { disclosureVersion, type FamilyInvite, type FamilyMember, type FamilyReadiness, type InvitePreview } from "./family";
import type { TappedReminder } from "./notification-route";
import type { Moved } from "./outbox";
import { rowFence, spacesLive, unavailableMessage } from "./spaces";
import { dailyAiLimitMessage, sourceRefusalMessages } from "./import-status";
/**
 * What this build tells the API it understands, as `X-Baby-Client`. 2 reads and writes every current kind and field, in
 * the personal space only, with no space header. Client 3 is every space, and writes name theirs.
 *
 * The API decides which applies. With its family flag off it treats client 3 as a legacy client, with no calendar, so a
 * build can't just send 3. Bootstrap is the one request that always does, as it answers the same either way and lists
 * spaces only with the flag on. Everything else follows the last answer this phone kept, so the build works on both
 * sides of the flag and takes up the change on its next bootstrap. Until then client 2 still reads and writes personal.
 */
export const babyClient = 2 as const;
export const familyClient = 3 as const;
export const laborHeader = "X-Baby-Labor" as const;
export const laborCapability = "1" as const;
export const sendsCareDetails = true;
const askAnswerHeaders = { "X-Baby-Answer-Format": "markdown-v1", "X-Baby-Ask-Changes": "changes-v1" };
/** What a write is fenced by: a generation, and the space it's for. A bare generation is the personal space's. */
export type Fence = number | { generation: number; space_id?: string | null };
type VideoState = Attachment & { state: "uploading" | "ready"; part_size: number; part_count: number; received: number[] };
type SignedPart = { number: number; size: number; url: string };
const videoPath = "/attachments/videos";
/**
 * Only what a screen is changing, never the whole cached profile. A phone may have read it a while ago, so sending all of
 * it could undo another phone's newer change, withdrawn AI permission included. The `never` keys below make a spread not compile.
 */
export type ProfileChange = Partial<Pick<Profile, "display_name" | "timezone" | "ai_consent" | "auto_process_shares" | "new_entries_shared" | "today_photos">> & {
  acknowledge_ai_consent_version?: number;
  choose_ask_search_age?: boolean;
  auto_process_epoch?: never;
  ai_consent_version?: never;
  ask_search_age?: never;
};
const seriesLimit = "You can keep up to 200 repeating events";
/** The API's answer to a Just me photo for the family's Today (today.py `NOT_SHARED`). */
export const notSharedDetail = "Just me photos can’t go on Today. Share the moment with the family first";
export const laborPhotoDetail = "Birth day photos can’t go on Today. Choose another photo";
const familyFileDetail = "A child entry uses a Birth day file. Remove the file from the child entry before starting a family";
export const familyFileMessage = `${familyFileDetail}.`;
export const seriesLimitMessage = `${seriesLimit}. Delete one you no longer need, or save this one without repeating.`;
/** The API's one refusal of a leftover feed's `from_bottle` (lifecycle.BOTTLE_LINK). */
export const bottleLinkDetail = "Choose a formula bottle for the same baby";
const spitUpLinkDetail = "Choose a feed of the same baby";
/** Fixed server-owned 422 messages that tell the parent what to do next. Any other detail stays private. */
const knownDetails = new Set([
  "Add the birth date to see what is relevant now",
  "Add a due date or birth date to see what is relevant now",
  "Add a due date to see what is relevant now",
  "Choose which child to show timing for",
  "Choose girl or boy, or leave it blank",
  "Enter a birth weight between 100 g and 10 kg",
  "Enter a birth length between 15 and 80 cm",
  "Enter weeks at birth between 20 and 45",
  "Choose nursing, bottle or both, or leave it blank",
  "Choose contractions 2 to 15 minutes apart, lasting 1 to 3 minutes, for 1 to 4 hours",
  seriesLimit,
  notSharedDetail,
  laborPhotoDetail,
  "This entry has a Birth day file. Remove it from this entry before sharing",
  familyFileDetail,
  "A Birth day file is on another entry. Remove it from the other entry before moving this one",
]);
export interface RecordFilters {
  kind?: Kind;
  kinds?: readonly Kind[];
  child_id?: string | null;
  include_general?: boolean;
  q?: string;
  collection_id?: string;
  topic?: string;
  uncategorized?: boolean;
  offset?: number;
  limit?: number;
  timing?: "now" | "upcoming";
  timing_child_id?: string;
  within_weeks?: number;
  /** Half-open, with an offset: from <= occurred_at < to. */
  occurred_from?: string;
  occurred_to?: string;
  /** Questions and notes linked to this event. */
  event_id?: string;
  /** Only records holding a file this account may open (#990). */
  files?: boolean;
  /** For a files read, ask which attachments are eligible for a parent's cover. */
  cover?: boolean;
  /** Only entries on no baby: logs, and notes or visits with photos or papers (#1207). An older API ignores it. */
  unassigned?: boolean;
}
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly local = false,
    readonly reason?: "related_space" | "parents_visit" | "bottle_link" | "spit_up_link",
    /** The API's own `detail.code`, for the answers a screen acts on (Recently Deleted's, `trashRefusals`). */
    readonly code?: string,
    /** For a Recently Deleted question (`restoreQuestion`), the API's `detail`, which that screen reads field by field. */
    readonly detail?: unknown
  ) {
    super(message);
  }
}
/**
 * Recently Deleted's answers, by the API's code (docs/hafa-baby/RECENTLY-DELETED.md), each said plainly. Only these
 * routes' codes are read, so nothing the API says elsewhere picks one.
 */
export const trashRefusals: Record<string, string> = {
  no_room: "Not enough room to restore this. Delete something first.",
  erased: "This was already erased.",
  already_back: "This is already back.",
  entry_gone: "Its milestone was deleted, so this photo can’t go back.",
  entry_full: "That entry is full. Remove a file from it first.",
  not_yours: "Only a parent can erase this.",
  confirm_destination: "Its entry changed. Check where this photo will go.",
  restricted_only: "This photo can’t go back on its entry.",
  needs_parent: "Its entry changed. A parent needs to restore this photo.",
  unverified_origin: "We can’t verify this older photo’s privacy settings. It stays in Recently Deleted until its expiry date.",
  stays_on_entry: "This file can only go back on its original entry.",
};
/**
 * Ask hasn't answered yet, which isn't being offline: the 45-second wait ran out, or the server is still working on this
 * `request_id` (chat.py's 409 while its lease runs). Sending the same question again picks up its answer.
 */
export const askWorking = "ask_working";
// Ask saves nothing she wrote when it fails, so the "safe on this phone" wording for a failed save doesn't fit.
export const askFailedMessage = "Ask couldn’t answer just now. Try again in a minute.";
const askWorkingError = (status: number) => new ApiError("Ask is still working on your question.", status, false, undefined, askWorking);
/** Sends one file as multipart and answers with the raw reply. Throws on no connection; a `TimeoutError` when out of time. */
export type DictationSender = (url: string, name: string, form: { headers: Record<string, string>; parameters: Record<string, string> },
  progress: (sent: number, total: number) => void, signal: AbortSignal, timeoutMs: number) => Promise<{ status: number; body: string; headers?: Record<string, string> }>;
/** The dictation route's own codes (docs/hafa-baby/ROADMAP.md, "Voice typing in Ask"). Anything else is read by status. */
const dictationCodes = new Set(["ai_consent_required", "dictation_unavailable", "dictation_too_long", "dictation_no_speech",
  "dictation_unreadable", "dictation_request_conflict", "baby_ai_daily_limit", "RATE_LIMITED"]);
/** A busy server's `Retry-After`, in seconds, held to 1–30 (5 when it doesn't say). */
export function retryAfterSeconds(headers: Record<string, string> | undefined) {
  const said = Object.entries(headers ?? {}).find(([name]) => name.toLowerCase() === "retry-after")?.[1], seconds = Number(said);
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(30, Math.max(1, Math.round(seconds))) : 5;
}
/** Ask's own guard on a question's request, in bytes. Dense emoji or other multibyte text reaches it before the character limit. */
export const askBodyBytes = 120000;
export const askTooLargeMessage = "This question is too long to send as written. It’s kept here. Shorten it a little, then try again.";
/** The API's refusals of a new family baby (#1203): never answered by refreshing the list on her behalf. */
export const rosterChanged = "roster_changed", rosterReviewRequired = "roster_review_required";
export const rosterRefusal = (failure: unknown) =>
  failure instanceof ApiError && failure.status === 409 && (failure.code === rosterChanged || failure.code === rosterReviewRequired);
/** The row isn't in the space this write named. `moved` says where it went, so the write can follow it. */
export class MovedError extends ApiError {
  constructor(readonly moved: Moved) {
    super("This entry moved. It’s being sent to where it lives now.", 409);
  }
}
/** The contacts changed on another phone after this one read them. `current` is what's saved now. */
export class ContactsChanged extends ApiError {
  constructor(readonly current: CareContactsState) {
    super("These numbers were just changed on another phone. The newest are showing, with what you typed kept. Check them, then save again.", 409);
  }
}
/** Birth news reached the API before the birth date did. It's kept and sent again once the birth has synced. */
export class NotBornYet extends ApiError {
  constructor() {
    super("The birth hasn’t reached Håfa Baby yet. Your news will go once it has.", 409);
  }
}
/** Create family was refused because a phone signed in to this account hasn't updated. */
export class PhonesNotReady extends ApiError {
  constructor(readonly readiness: FamilyReadiness) {
    super("Update your other phones first. Nothing has moved.", 409);
  }
}
/** A Clerk API error that says the session itself was refused (401/403), as opposed to a network failure on the way. */
const clerkRefused = (error: unknown) => {
  const e = error as { clerkError?: unknown; status?: unknown } | null;
  return e?.clerkError === true && (e.status === 401 || e.status === 403);
};
export function createBabyApi(
  base: string,
  getToken: (options?: { skipCache: boolean }) => Promise<string | null>,
  current: () => boolean,
  transport: (input: string, init?: RequestInit) => Promise<Response> = fetch,
  /** The bootstrap this phone holds, saved or fresh, which sets the client level. */
  known: () => Pick<Bootstrap, "spaces" | "personal_space_id" | "visit_import_available" | "labor_links_available" | "labor_writes_available" | "active"> | undefined = () => undefined,
  onSignInRequired: (required: boolean) => void = () => {}
) {
  let epoch = 0,
    knownGeneration: number | undefined,
    laborLinksAvailable = false, videoUploadEpoch = -1;
  const canReadLaborLinks = (held: ReturnType<typeof known>) =>
    laborLinksAvailable && spacesLive(held) && held?.labor_links_available !== false;
  /**
   * Private labor writes (#1114): granted only by the newest bootstrap this client sent, answering with
   * `labor_writes_available: true` beside readable links, and only for the family spaces it names her a parent of, at
   * their generation. Any epoch change, enroll, erase, fence or newer bootstrap ends it; a held copy alone never grants it.
   */
  let laborWrites: { epoch: number; personalId?: string | null; memberships: Map<string, string | undefined>; spaces: Map<string, number> } | undefined;
  const canWriteLabor = (held: ReturnType<typeof known>, fence?: Fence) => {
    if (!laborWrites || laborWrites.epoch !== epoch || !canReadLaborLinks(held)) return false;
    if (held?.labor_writes_available !== true || held.labor_links_available !== true || held.active === false) return false;
    if (typeof fence !== "object" || !fence.space_id || fence.space_id === held.personal_space_id) return false;
    const { space_id, generation } = fence;
    return laborWrites.spaces.get(space_id) === generation &&
      !!held.spaces?.some((space) => space.id === space_id && space.kind === "family" && space.role === "parent" && space.generation === generation);
  };
  /**
   * A queued private Check (#1114) under the same live grant: a family child's space at its generation, or this phone's
   * own personal space. Never the generic save's fence.
   */
  const canWriteLaborCheck = (body: LaborCheckWire) => {
    const held = known(), { association, membership_key } = body;
    if (!laborWrites || laborWrites.personalId !== body.personal_space_id || knownGeneration !== body.personal_generation) return false;
    if (membership_key !== undefined) {
      return laborWrites.memberships.get(association.child_space_id) === membership_key &&
        canWriteLabor(held, { space_id: association.child_space_id, generation: association.child_generation });
    }
    return laborWrites.epoch === epoch && canReadLaborLinks(held) &&
      held?.labor_writes_available === true && held.labor_links_available === true && held.active !== false &&
      association.child_space_id === held.personal_space_id &&
      !!held.spaces?.some((space) => space.id === association.child_space_id && space.kind === "personal" &&
        space.role === "parent" && space.generation === association.child_generation);
  };
  /** A journal birth step: the only rows whose family saves ask for the private labor representation. */
  const birthStep = (row: { kind: Kind; data: RecordWrite["data"] }) =>
    row.kind === "journal" && typeof row.data.birth_step === "string" && !!row.data.birth_step;
  /** By space, so joining one takes nothing away and only that space's own change ends what's under way. */
  const knownGenerations = new Map<string, number>();
  /**
   * Bootstraps answer in any order, and an older one can carry a grant that's since been taken away (a parent made a
   * caregiver, same space and generation). Each is numbered as it's sent; one answering after a later-sent one has, or
   * naming a space at an `access_version` below one already seen at its generation, is stopped like an older account.
   */
  let bootstrapsSent = 0, newestBootstrap = 0, fencedThrough = 0;

  // A response still decoding when sign-in fails cannot clear that failure.
  let refusals = 0;
  function signInReporter() {
    const atStart = refusals;
    return (required: boolean) => {
      if (required) refusals++;
      else if (atStart !== refusals) return;
      onSignInRequired(required);
    };
  }

  const bootstrapOrder = new WeakMap<object, number>(), accessVersions = new Map<string, number>();
  // Scope newer Check replies to this client without rejecting a bootstrap that is still catching up.
  const checkVersions = new Map<string, number>();
  const rejectedCheckGrants = new Set<string>();
  const checkRefusals = new Map<string, number>();
  const lease = () => epoch;
  const assertLease = (captured: number) => {
    if (captured !== epoch)
      throw new ApiError("This request belongs to an earlier Baby space and was stopped.", 410, true);
  };
  const check = () => {
    if (!current()) throw new ApiError("Your account changed. This request was stopped.", 409);
  };
  async function request<T>(
    path: string,
    method = "GET",
    body?: unknown,
    fence?: Fence,
    idempotencyKey?: string,
    extraHeaders?: Record<string, string>,
    laborRead = false,
    laborWrite = false,
    /**
     * Once it aborts, the request lets go: its fetch stops, and whatever it answers changes nothing here (no bootstrap
     * order, generations or epoch), so an answer that comes late can't stop requests sent since (`assertLease`).
     */
    signal?: AbortSignal
  ): Promise<T> {
    check();
    const letGo = () => {
      if (signal?.aborted) throw new ApiError("This request was let go.", 0, true);
    };
    letGo();
    // A bootstrap under way may take back what the last one granted, so writes wait for its answer.
    if (path === "/bootstrap") laborWrites = undefined;
    let reportSignIn = signInReporter();
    const captured = epoch, sent = path === "/bootstrap" ? ++bootstrapsSent : 0,
      generation = typeof fence === "object" ? fence.generation : fence,
      held = known(),
      live = spacesLive(held),
      sendLabor = path === "/bootstrap" || (laborRead && canReadLaborLinks(held)) || (laborWrite && canWriteLabor(held, fence)),
      // A bootstrap names no space. Read-only labor refresh and routes outside Baby have none.
      space = live && method !== "GET" && path !== "/bootstrap" && path !== "/labor/links/refresh" && !path.startsWith("/api/")
        ? (typeof fence === "object" && fence.space_id) || held?.personal_space_id : undefined;
    if (!base) throw new ApiError("This build needs its Håfa service configuration.", 0);
    const offline = () => new ApiError(
      "Could not connect. You’re offline. Your work is saved on this phone and can retry when you reconnect.",
      0
    );
    let timer: ReturnType<typeof setTimeout> | undefined, inFlight: AbortController | undefined, timedOut = false;
    const stop = () => inFlight?.abort();
    signal?.addEventListener("abort", stop);
    async function send(options?: { skipCache: boolean }) {
      check();
      assertLease(captured);
      letGo();
      let token: string | null;
      try {
        token = await getToken(options);
      } catch (error) {
        check();
        assertLease(captured);
        letGo();
        // Clerk refusing the session outright isn't being offline: she needs to sign in again, and Settings and Sync only offer that then.
        if (clerkRefused(error)) {
          reportSignIn(true);
          throw new ApiError("Sign in again to continue.", 401);
        }
        throw offline();
      }
      check();
      assertLease(captured);
      letGo();
      if (token === null) {
        reportSignIn(true);
        throw new ApiError("Sign in again to continue.", 401);
      }
      // A bootstrap can change the grant while either token request is pending.
      // Never retry an intended private save as a legacy shared write.
      if (laborWrite && sendLabor !== canWriteLabor(known(), fence)) {
        throw new ApiError("Birth day access changed. Retry this save after syncing.", 503);
      }
      const abort = inFlight = new AbortController();
      timer = setTimeout(() => { timedOut = true; abort.abort(); }, body instanceof FormData ? 90000 : 45000);
      const response = await transport(
        `${base.replace(/\/$/, "")}${path.startsWith("/api/") ? path : "/api/v1/baby" + path}`,
        {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            ...(body instanceof FormData ? {} : { "Content-Type": "application/json" }),
            // Bootstrap asks as 3 to hear what's on. A credential asks as 3 so this build is never counted as an old phone: the API treats a client below 3 asking as one, and takes back its readiness.
            "X-Baby-Client": String(live || path === "/bootstrap" || path === "/share/session" ? familyClient : babyClient),
            ...(!path.startsWith("/api/") ? { "X-Baby-Feed-Pause": "1" } : {}),
            ...(space ? { "X-Baby-Space": space } : {}),
            ...(generation === undefined ? {} : { "X-Baby-Generation": String(generation) }),
            ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
            ...extraHeaders,
            ...(sendLabor ? { [laborHeader]: laborCapability } : {}),
          },
          ...(body === undefined ? {} : { body: body instanceof FormData ? body : JSON.stringify(body) }),
          signal: abort.signal,
        }
      );
      check();
      assertLease(captured);
      letGo();
      return response;
    }
    try {
      let response = await send();
      // A stale token or a temporary signing-key outage can both return 401.
      if (response.status === 401) {
        clearTimeout(timer);
        reportSignIn = signInReporter();
        response = await send({ skipCache: true });
      }
      if (!response.ok) {
        if (response.status === 401) reportSignIn(true);
        // Only this exact server-owned code selects a fixed local message.
        // Never reflect arbitrary backend/provider detail into private screens.
        let dailyLimit = false, relatedSpace = false, parentsVisit = false, bottleLink = false, spitUpLink = false,
          known = "", refusal = "", code = "", question: unknown;
        const trash = path.startsWith("/trash/") && [403, 409, 410, 429].includes(response.status);
        if (trash) {
          try {
            const error = await response.json();
            check();
            assertLease(captured);
            code = typeof error?.detail?.code === "string" && Object.hasOwn(trashRefusals, error.detail.code) ? error.detail.code : "";
            refusal = trashRefusals[code] ?? "";
            if (code === "confirm_destination" || code === "restricted_only") question = error.detail;
          } catch (failure) {
            if (failure instanceof ApiError) throw failure;
          }
        }
        if (response.status === 422) {
          try {
            const error = await response.json();
            check();
            assertLease(captured);
            if (path.endsWith("/today-photos") && Array.isArray(error?.detail) &&
                error.detail.some((issue: { type?: string; loc?: string[] }) => issue?.type === "extra_forbidden" && ["after", "automatic"].includes(issue.loc?.at(-1) ?? "")))
              throw new ApiError("Today’s photos can’t be changed on this server version. Try again later.", 409, true);
            if (/^\/(records|search)\?/.test(path) && Array.isArray(error?.detail) &&
                error.detail.some((issue: { type?: string; loc?: unknown[]; input?: unknown }) =>
                  issue.type === "literal_error" && issue.loc?.[0] === "query" && ["kind", "kinds"].includes(String(issue.loc[1])) && issue.input === "spit_up"))
              throw new ApiError("Spit-up logs are unavailable on this server version.", 422, false, undefined, "spit_up_kind");
            relatedSpace = error?.detail === "Related items must be in the same Baby space";
            // A leftover feed's bottle that's gone, moved or no longer a formula bottle (#1289): the outbox saves it without the link.
            bottleLink = error?.detail === bottleLinkDetail;
            spitUpLink = error?.detail === spitUpLinkDetail;
            known = knownDetails.has(error?.detail) ? error.detail : "";
            refusal = sourceRefusalMessages[error?.detail?.code] ?? "";
          } catch (failure) {
            if (failure instanceof ApiError) throw failure;
          }
        }
        if (response.status === 403 && !trash) {
          try {
            const error = await response.json();
            check();
            assertLease(captured);
            // A parent's own visit, which a caregiver sees and never changes: a refusal for good, said plainly.
            parentsVisit = error?.detail === "Only parents can change their own visits";
          } catch (failure) {
            if (failure instanceof ApiError) throw failure;
          }
        }
        if (response.status === 429 && !trash) {
          try {
            const error = await response.json();
            check();
            assertLease(captured);
            if (path === "/attachments" && error?.detail?.code === "baby_storage_full")
              throw new ApiError("Baby file storage is full. Free up space, then retry this upload.", 429, false, undefined, "baby_storage_full");
            if (path === videoPath && error?.detail?.code === "baby_video_storage_full")
              throw new ApiError("Video storage is full. To free space now, permanently delete a clip from Recently Deleted, then retry.", 429, false, undefined, "baby_video_storage_full");
            if ((path === "/attachments" || path === videoPath) && error?.detail === "Daily file allowance reached")
              throw new ApiError(path === videoPath ? "Daily upload limit reached. Try sending this video tomorrow." : "Daily upload limit reached. Photos will retry later.", 429, false, undefined, "baby_daily_files");
            // Earlier servers used one response for both daily and total limits.
            if (path === "/attachments" && error?.detail === "Private file allowance reached; remove unused attachments")
              throw new ApiError("Upload limit reached. Check available storage or retry tomorrow.", 429, false, undefined, "baby_storage_full");
            dailyLimit = error?.detail?.code === "baby_ai_daily_limit";
            refusal = sourceRefusalMessages[error?.detail?.code] ?? "";
          } catch (failure) {
            if (failure instanceof ApiError) throw failure;
          }
        }
        if (response.status === 409 && !trash) {
          let detail: { code?: string; phones?: FamilyReadiness["phones"]; older_client_at?: string | null } & Partial<Moved> = {};
          try {
            // A move comes back as the body itself. Any other coded refusal is under `detail`.
            const body = await response.json();
            detail = body?.code ? body : body?.detail ?? {};
            check();
            assertLease(captured);
          } catch (failure) {
            if (failure instanceof ApiError) throw failure;
          }
          refusal = sourceRefusalMessages[detail.code ?? ""] ?? "";
          if (detail.code === "moved" && detail.space_id && detail.generation !== undefined && detail.record)
            throw new MovedError({ space_id: detail.space_id, generation: detail.generation, revision: detail.revision ?? null, record: detail.record });
          if (detail.code === "phones_not_ready") throw new PhonesNotReady({ ready: false, phones: detail.phones ?? [], older_client_at: detail.older_client_at });
          if (detail.code === "feed_running")
            throw new ApiError("A feed is running for this baby. Your earlier feed is saved on this phone. Check the times before retrying.", 409, false, undefined, detail.code);
          if (detail.code === "recovery_unavailable")
            throw new ApiError("Recently Deleted is unavailable. This entry wasn’t deleted. Try again later.", 409, false, undefined, detail.code);
          if (detail.code === "baby_video_incomplete")
            throw new ApiError("Some video parts are still missing.", 409, false, undefined, detail.code);
          if (detail.code === "not_born") throw new NotBornYet();
          if (detail.code === "contacts_changed") throw new ContactsChanged(detail as unknown as ConstructorParameters<typeof ContactsChanged>[0]);
          // A new family baby checked against a list that changed, or sent without one: she reviews the family again.
          if (path === "/children" && method === "POST" && (detail.code === rosterChanged || detail.code === rosterReviewRequired))
            throw new ApiError("Your family’s babies changed. Check them again before saving.", 409, false, undefined, detail.code);
          const said: unknown = detail;
          // Only this one: "Another answer is processing" and a request ID reused with other content are real refusals.
          if (path === "/chat" && typeof said === "string" && said.startsWith("This answer is still processing")) throw askWorkingError(409);
          if (detail.code === "family_exit_required") throw new ApiError("Leave your family first. Your family’s data isn’t erased from here.", 409);
        }
        const safe = refusal || (
          response.status === 409
            ? "This record or account changed elsewhere. Your local version is safe. Review it before saving again."
            : response.status === 410
              ? "Your Baby data was cleared. Older device drafts will not be uploaded."
              : response.status === 401
                ? "Couldn’t verify your sign-in. Sign in again or wait for sync to retry."
                : response.status === 403
                  ? parentsVisit ? "Only parents can change their own visits." : "This action is unavailable. Check your account and AI permission."
                  : response.status === 413
                    ? path === "/chat" ? askTooLargeMessage : "This file is too large. Choose a smaller file."
                    : response.status === 422
                      ? known === seriesLimit ? seriesLimitMessage : known ? `${known}.` : "Some details need review. Check your entries and try again."
                      : response.status === 429
                        ? dailyLimit
                          ? dailyAiLimitMessage
                          : "Please wait a moment before trying again."
                        : response.status === 404
                          ? unavailableMessage
                          : response.status >= 500
                            ? path === "/attachments"
                              ? "Håfa Baby could not upload this attachment. It is safe on this phone. Retry the upload later."
                              : path === "/chat"
                                ? askFailedMessage
                                : "Håfa Baby could not save this change. It is safe on this phone. Retry later."
                            : "Håfa Baby could not accept this change. Review its details before retrying.");
        throw new ApiError(safe, response.status, false, relatedSpace ? "related_space" : parentsVisit ? "parents_visit" : bottleLink ? "bottle_link" : spitUpLink ? "spit_up_link" : undefined, code || undefined, question);
      }
      if (response.status === 204) {
        reportSignIn(false);
        return undefined as T;
      }
      const value = (await response.json()) as T;
      check();
      assertLease(captured);
      letGo();
      reportSignIn(false);
      if (path === "/bootstrap" || path === "/enroll") {
        const answer = value as Bootstrap, generation = answer.generation, stale = new ApiError("An older account response was stopped.", 410, true);
        if (knownGeneration !== undefined && generation < knownGeneration) throw stale;
        if (path === "/bootstrap") {
          if (sent < newestBootstrap || sent <= fencedThrough) throw stale;
          for (const { id, generation: now, access_version: version } of answer.spaces ?? []) {
            const before = accessVersions.get(`${id}:${now}`);
            if (before !== undefined && version < before) throw stale;
          }
        }
        let ended = generation !== knownGeneration;
        for (const { id, generation: now } of answer.spaces ?? []) {
          const before = knownGenerations.get(id);
          if (before !== undefined && now < before) throw stale;
          ended ||= before !== undefined && before !== now;
        }
        if (path === "/bootstrap") {
          newestBootstrap = sent;
          bootstrapOrder.set(answer, sent);
          for (const { id, generation: now, access_version: version } of answer.spaces ?? []) accessVersions.set(`${id}:${now}`, version);
          ended ||= !![...knownGenerations.keys()].some((id) => !answer.spaces?.some((space) => space.id === id));
          knownGenerations.clear();
          for (const { id, generation: now } of answer.spaces ?? []) knownGenerations.set(id, now);
          laborLinksAvailable = answer.labor_links_available === true && spacesLive(answer) && answer.active !== false;
        } else {
          laborLinksAvailable = false;
        }
        knownGeneration = generation;
        if (ended) epoch++;
        videoUploadEpoch = path === "/bootstrap" && "video_uploads_available" in answer &&
          answer.video_uploads_available === true && answer.active !== false ? epoch : -1;
        laborWrites = path === "/bootstrap" && laborLinksAvailable && answer.labor_writes_available === true &&
          sent === bootstrapsSent && sent > fencedThrough
          ? {
            epoch,
            personalId: answer.spaces?.find(space => space.kind === "personal" && space.role === "parent" &&
              space.id === answer.personal_space_id && space.generation === generation)?.id,
            memberships: new Map((answer.spaces ?? []).map(space => [space.id, space.membership_key])),
            spaces: new Map((answer.spaces ?? [])
              .filter((space) => space.kind === "family" && space.role === "parent")
              .map((space) => [space.id, space.generation])),
          }
          : undefined;
      }
      return value;
    } catch (e) {
      check();
      letGo();
      if (e instanceof ApiError) throw e;
      if (timedOut && path === "/chat") throw askWorkingError(0);
      throw offline();
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
    }
  }
  async function recordPage(path: "/records" | "/search", filters: RecordFilters & { q?: string }) {
    const captured = lease();
    const read = (values: typeof filters) => request<RecordPage>(path + "?" + query({ ...values }));
    try { return await read(filters); } catch (error) {
      if (!(error instanceof ApiError) || error.code !== "spit_up_kind") throw error;
      assertLease(captured);
      const kinds = filters.kinds?.filter(kind => kind !== "spit_up");
      if (filters.kind === "spit_up" || !kinds?.length) return { items: [], total: 0, has_more: false };
      return read({ ...filters, kinds });
    }
  }

  function query(values: Record<string, string | number | boolean | readonly string[] | undefined | null>) {
    return Object.entries(values)
      .flatMap(([key, value]) => (Array.isArray(value) ? value : [value])
        .filter((part) => part !== undefined && part !== null && part !== "")
        .map((part) => `${encodeURIComponent(key)}=${encodeURIComponent(String(part))}`))
      .join("&");
  }

  function parseLaborLinkRefreshReply(raw: unknown, requestedIds: readonly string[]): LaborLinkRefreshReply {
    const invalid = () => new ApiError("Håfa Baby returned an invalid labor link refresh response.", 502);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw invalid();
    const body = raw as { records?: unknown; gone_ids?: unknown };
    if (!Array.isArray(body.records) || !Array.isArray(body.gone_ids)) throw invalid();
    const requested = new Set(requestedIds);
    const seen = new Set<string>();
    const records: BabyRecord[] = [];
    for (const item of body.records) {
      if (!item || typeof item !== "object" || Array.isArray(item)) throw invalid();
      const record = item as BabyRecord;
      const { id, kind, created_by, space_id, generation, data, revision } = record;
      if (
        typeof id !== "string" || !id.trim() || kind !== "journal" ||
        typeof created_by !== "string" || !created_by ||
        typeof space_id !== "string" || !space_id ||
        !Number.isSafeInteger(generation) ||
        typeof record.title !== "string" || typeof record.body !== "string" ||
        (record.child_id !== null && typeof record.child_id !== "string") ||
        ![record.occurred_at, record.created_at, record.updated_at].every(
          (time) => typeof time === "string" && Number.isFinite(Date.parse(time))
        ) ||
        !data || typeof data !== "object" || Array.isArray(data) ||
        !Number.isSafeInteger(revision) || revision < 1
      ) throw invalid();
      if (!requested.has(id) || seen.has(id)) throw invalid();
      seen.add(id);
      records.push(record);
    }
    const goneIds: string[] = [];
    for (const item of body.gone_ids) {
      if (typeof item !== "string" || !item.trim() || !requested.has(item) || seen.has(item)) {
        throw invalid();
      }
      seen.add(item);
      goneIds.push(item);
    }
    if (seen.size !== requested.size) throw invalid();
    return { records, goneIds };
  }

  /**
   * One dictation take, `POST /dictation` (multipart `file` and `request_id`). The file goes through `send` (a native
   * upload task with progress, lib/dictation-native.ts), so it isn't read into memory and a quick trip out of the app
   * doesn't end it. The same `request_id` on a retry asks for the same words. Only the API's own codes pick a reason;
   * nothing it says is shown as is.
   */
  async function dictate(take: { name: string; requestId: string }, send: DictationSender,
    options: { progress: (sent: number, total: number) => void; signal: AbortSignal; timeoutMs: number }) {
    check();
    const captured = epoch;
    let reportSignIn = signInReporter();
    if (!base) throw new ApiError("This build needs its Håfa service configuration.", 0);
    const url = `${base.replace(/\/$/, "")}/api/v1/baby/dictation`;
    const attempt = async (skipCache: boolean) => {
      let token: string | null;
      try { token = await getToken(skipCache ? { skipCache } : undefined); } catch (error) {
        check(); assertLease(captured);
        if (clerkRefused(error)) { reportSignIn(true); throw new ApiError("Sign in again to continue.", 401); }
        throw new ApiError("Could not connect.", 0, false, undefined, "dictation_offline");
      }
      check(); assertLease(captured);
      if (token === null) { reportSignIn(true); throw new ApiError("Sign in again to continue.", 401); }
      if (options.signal.aborted) throw new ApiError("This request was let go.", 0, true);
      return send(url, take.name, {
        headers: { Authorization: `Bearer ${token}`, "X-Baby-Client": String(spacesLive(known()) ? familyClient : babyClient) },
        parameters: { request_id: take.requestId },
      }, options.progress, options.signal, options.timeoutMs);
    };
    let reply: { status: number; body: string; headers?: Record<string, string> };
    try {
      reply = await attempt(false);
      // As request() does: what the fresh token's answer says about her sign-in counts from now.
      if (reply.status === 401) { reportSignIn = signInReporter(); reply = await attempt(true); }
    } catch (failure) {
      check(); assertLease(captured);
      if (failure instanceof ApiError) throw failure;
      if (failure instanceof Error && failure.name === "TimeoutError") throw new ApiError("Dictation timed out.", 0, false, undefined, "dictation_timeout");
      throw new ApiError("Could not connect.", 0);
    }
    check(); assertLease(captured);
    let body: { request_id?: unknown; text?: unknown; code?: unknown; detail?: unknown } | null = null;
    try { body = JSON.parse(reply.body); } catch { body = null; }
    if (reply.status === 200) {
      reportSignIn(false);
      if (body?.request_id !== take.requestId || typeof body.text !== "string") throw new ApiError("Håfa Baby returned an invalid dictation response.", 502);
      return { text: body.text };
    }
    if (reply.status === 401) reportSignIn(true);
    const detail = body?.detail as { code?: unknown } | string | undefined,
      said = typeof body?.code === "string" ? body.code : typeof detail === "string" ? detail : typeof detail?.code === "string" ? detail.code : "",
      code = dictationCodes.has(said) ? said : undefined;
    throw new ApiError("Dictation failed.", reply.status, false, undefined, code,
      code === "RATE_LIMITED" ? { retryAfter: retryAfterSeconds(reply.headers) } : undefined);
  }
  return {
    request: <T>(
      path: string,
      method?: string,
      body?: unknown,
      fence?: Fence,
      idempotencyKey?: string,
      extraHeaders?: Record<string, string>
    ) => request<T>(path, method, body, fence, idempotencyKey, extraHeaders),
    lease,
    assertLease,
    laborLinksAvailable: () => canReadLaborLinks(known()),
    identity: () => request<{ id: string }>("/api/users/me/identity"),
    onboard: (installationId: string) => request<{ status: "created" | "existing"; app_user_id: string }>(
      "/api/auth/clerk-transition/onboard", "POST", { installation_id: installationId, intent: "create_account" }),
    readBootstrap: () => request<Bootstrap>("/bootstrap", "GET"),
    /** `signal`: the light pull's (lib/change-pull.ts). Aborted, the answer changes nothing here. */
    bootstrap: (signal?: AbortSignal) => request<Bootstrap>("/bootstrap", "POST", {}, undefined, undefined, undefined, false, false, signal),
    /** When a bootstrap was sent, among this client's: a later one's answer is newer. 0 for one this client didn't fetch. */
    bootstrapOrder: (answer: Bootstrap) => bootstrapOrder.get(answer) ?? 0,
    /**
     * Something newer than every bootstrap sent so far has been applied (`/changes` removing a family), so none of their
     * answers may land over it: each is stopped, and `bootstrapFence` tells a merge already under way.
     */
    fenceBootstraps: () => { fencedThrough = bootstrapsSent; laborWrites = undefined; },
    bootstrapFence: () => fencedThrough,
    enroll: (g: number) => {
      epoch++;
      laborWrites = undefined;
      return request<Bootstrap>("/enroll", "POST", {}, g);
    },
    profile: (change: ProfileChange, g: Fence) => request<Profile>("/profile", "PATCH", change, g),
    /**
     * The older save, for a draft typed against an API without /care-contacts. It names the record the draft was typed
     * for, `personal` or a family's id, so an API that has rolled forward since saves it only there, or turns it down
     * (409 `contacts_changed`). An older API ignores the header.
     */
    contacts: (value: CareContacts, g: Fence, destination: "personal" | string) =>
      request<CareContacts>("/profile/contacts", "PATCH", value, g, undefined, { "X-Baby-Contacts-Destination": destination }),
    /** Only at an API that sent `care_contacts`. One rolled back has no such route and turns it down, so nothing is half-saved. */
    careContacts: (value: CareContactsChange, g: Fence) => request<CareContactsState>("/care-contacts", "PATCH", value, g),
    /** `roster` goes only with a new baby, as the proof of the family list a parent reviewed (#1204). */
    child: (value: Partial<Child>, g: Fence, roster?: string) =>
      request<Child>(
        value.revision !== undefined ? `/children/${value.id}` : "/children",
        value.revision !== undefined ? "PATCH" : "POST",
        {
          ...Object.fromEntries(Object.entries(value).filter(([key]) => key !== "space_id" && key !== "generation" && (value.revision === undefined || key !== "id"))),
          ...(roster && value.revision === undefined ? { roster } : {}),
        },
        g
      ),
    /** A family's babies as its parent reviews them before adding one, read for that family alone. */
    childRoster: (space: string) =>
      request<unknown>("/children/roster", "GET", undefined, undefined, undefined, { "X-Baby-Space": space }),
    /**
     * Adds and takes off photos on one baby's shared Today, at an API with `shared_today`: only these change, so the other
     * parent's change made meanwhile stays. Sending it again changes nothing more. The answer is the baby, with its list.
     */
    todayPhotos: (child: Pick<Child, "id" | "space_id" | "generation">, change: { add: string[]; remove: string[]; after?: string; before?: string; before_fallback?: string[]; automatic?: string[] }, g: number) =>
      // Even an unanchored removal needs the expanded-list handler. A
      // rolled-back server rejects this key before it can truncate the list.
      request<Child>(`/children/${child.id}/today-photos`, "POST", { ...change, after: change.after ?? null }, rowFence(child, g)),
    deleteChild: (child: Child, g: Fence) =>
      request<void>(`/children/${child.id}?revision=${child.revision}`, "DELETE", undefined, typeof g === "number" ? rowFence(child, g) : g),
    records: (filters: RecordFilters = {}) =>
      recordPage("/records", filters),
    search: (q: string, kind?: Kind, child_id?: string | null,
      filters: Pick<RecordFilters, "kinds" | "include_general" | "offset" | "limit" | "collection_id" | "topic" | "uncategorized"> = {}) =>
      recordPage("/search", { q, kind, child_id, limit: 100, ...filters }),
    visitDefaults: (g: Fence) => request<{ doctor: string | null; location: string | null } | null>("/visit-defaults/read", "POST", {}, g),
    record: (id: string) => request<BabyRecord>(`/records/${encodeURIComponent(id)}`, "GET", undefined, undefined, undefined, undefined, true),
    /** Totals and dots per calendar day, inclusive, on the profile's clock. No child means the logs that have none. */
    careSummary: (from: string, to: string, child_id?: string | null) =>
      request<{ days: CareDay[] }>("/care/summary?" + query({ from, to, child_id })),
    /** One range's totals, averages and days. Every Stats number comes from here. */
    careStats: (choice: StatsChoice, child_id?: string | null) => request<CareStats>("/care/stats?" + query({ ...choice, child_id })),
    /** Dated occurrences on these calendar days, inclusive. With a child: theirs and the whole family's. */
    events: (from: string, to: string, child_id?: string | null) =>
      request<{ items: EventOccurrence[]; complete: boolean }>("/events?" + query({ from, to, child_id })),
    /** Ends a repeat before this date and starts the next: both or neither. Sending it again gets the same answer. */
    splitEvent: (series: string, { revision, from_start, event: { id, kind, title, body, child_id, occurred_at, data } }: { revision: number; from_start: string; event: RecordWrite }, g: Fence) =>
      request<{ series: BabyRecord | null; event: BabyRecord }>(`/events/${encodeURIComponent(series)}/split`, "POST",
        { revision, from_start, event: { id, kind, title, body, child_id, occurred_at, data } }, g),
    save: (value: RecordWrite, g: Fence) => {
      const { id, kind, title, body, child_id, occurred_at, data, revision } = value;
      if (data.paste_origin && known()?.visit_import_available !== true)
        return Promise.reject(new ApiError("This service cannot keep reviewed visit imports yet. Your save stays on this phone and will retry.", 503));
      // A row read from the API says where it lives, and a write has to go there.
      if (typeof g === "number") g = rowFence(value as { generation?: number; space_id?: string }, g);
      // Repair optional links at the wire boundary, including durable outbox
      // retries created by earlier share capture code. Keep nonblank bytes intact
      // so an accepted create with a lost response keeps the same replay hash.
      const payloadData = kind === "source" && typeof data.url === "string" && !data.url.trim()
        ? { ...data, url: null }
        : data;
      // A feed's actions only ever change through feed-action. An edit from an older copy must not put them back.
      if (revision && kind === "feeding") {
        const { actions: _a, state: _s, end_at: _e, ...edit } = payloadData;
        return request<BabyRecord>(`/records/${id}`, "PATCH", { title, body, child_id, occurred_at, data: edit, revision, feed_end_at: value.feed_end_at }, g);
      }
      // Only the header changes for a family birth step: the same id, child, body and fence go either way.
      return request<BabyRecord>(
        revision ? `/records/${id}` : "/records",
        revision ? "PATCH" : "POST",
        revision
          ? { title, body, child_id, occurred_at, data: payloadData, revision }
          : { id, kind, title, body, child_id, occurred_at, data: payloadData,
            ...(kind === "feeding" && value.preserve_running_feed ? { preserve_running_feed: true } : {}) },
        g,
        undefined,
        undefined,
        false,
        birthStep(value)
      ).catch(async (failure: unknown) => {
        if (!(failure instanceof ApiError) || failure.status !== 422 || !data.paste_origin) throw failure;
        // Support can disappear after sync's bootstrap. Recheck it rather than
        // treating every validation error as retryable or dropping original words.
        const captured = lease(), initialized = knownGeneration !== undefined;
        const support = await request<Bootstrap>("/bootstrap", "POST", {});
        if (initialized) assertLease(captured);
        if (support.visit_import_available !== true)
          throw new ApiError("This service cannot keep reviewed visit imports yet. Your save stays on this phone and will retry.", 503);
        throw failure;
      });
    },
    feedAction: (recordId: string, value: FeedAction, g: Fence) =>
      request<BabyRecord>(`/records/${recordId}/feed-action`, "POST",
        { action_id: value.id, action: value.action, at: value.at, ...((value.action === "switch" || value.action === "start") && value.side ? { side: value.side } : {}) }, g),
    sessionAction: (recordId: string, value: SessionAction, g: Fence) =>
      request<BabyRecord>(`/records/${recordId}/session-action`, "POST",
        { action_id: value.id, action: value.action, at: value.at, ...(value.target ? { target: value.target } : {}), ...(value.base ? { base: value.base } : {}) }, g),
    /** Accept or dismiss suggested categories; each item reports its own result. */
    decideSuggestions: (items: { record_id: string; revision: number }[], g: Fence, action: "accept" | "dismiss" = "accept") =>
      request<SuggestionResult>("/suggested-categories", "POST", { action, items }, g),
    remove: (value: BabyRecord, g: Fence) =>
      request<void>(`/records/${value.id}?revision=${value.revision}`, "DELETE", undefined, typeof g === "number" ? rowFence(value, g) : g,
        undefined, undefined, false, birthStep(value)),
    import: (
      value: {
        id: string;
        automatic?: boolean; automatic_epoch?: number;
        url?: string;
        text?: string;
        record_id?: string;
        attachment_ids?: string[];
        child_id?: string | null;
        topics?: string[];
      },
      g: Fence
    ) => request<ImportJob>("/imports", "POST", value, g),
    job: (id: string) => request<ImportJob>(`/imports/${id}`),
    retryJob: (id: string, g: Fence) => request<ImportJob>(`/imports/${id}/retry`, "POST", {}, g),
    cancelJob: (id: string, g: Fence) => request<ImportJob>(`/imports/${id}/cancel`, "POST", {}, g),
    dictate,
    upload: (body: FormData, g: Fence, id: string) => request<Attachment>("/attachments", "POST", body, g, id),
    canUploadVideo: () => current() && videoUploadEpoch === epoch,
    startVideo: (body: Pick<Attachment, "id" | "name" | "size" | "mime_type">, fence: Fence) =>
      request<VideoState>(videoPath, "POST", body, fence),
    videoStatus: (id: string) => request<VideoState>(videoPath + "/" + id),
    finishVideo: (id: string, fence: Fence) => request<VideoState>(videoPath + "/" + id + "/complete", "POST", {}, fence),
    async videoParts(id: string, numbers: number[], fence: Fence) {
      const lease = epoch;
      const { parts } = await request<{ parts: SignedPart[] }>(videoPath + "/" + id + "/parts", "POST", { numbers }, fence);
      if (parts.some(part => !part.url.startsWith("/") && new URL(part.url).protocol !== "https:"))
        throw Error("Video storage returned an invalid upload address.");
      if (parts.every(part => !part.url.startsWith("/"))) return parts as (SignedPart & { headers?: Record<string, string> })[];
      const endpoint = new URL(base);
      const token = await getToken();
      assertLease(lease);
      if (!token) throw new ApiError("Sign in again to upload this video.", 401);
      return parts.map((part): SignedPart & { headers?: Record<string, string> } => {
        if (!part.url.startsWith("/")) return part;
        if (!["localhost", "127.0.0.1"].includes(endpoint.hostname) || part.url !== `/api/v1/baby${videoPath}/${id}/parts/${part.number}`)
          throw Error("Video storage returned an invalid local upload address.");
        const generation = typeof fence === "object" ? fence.generation : fence;
        const space = typeof fence === "object" ? fence.space_id : undefined;
        const live = spacesLive(known());
        return { ...part, url: endpoint.origin + part.url, headers: { Authorization: `Bearer ${token}`,
          "X-Baby-Client": String(live ? familyClient : babyClient), "X-Baby-Generation": String(generation),
          ...(live && (space || known()?.personal_space_id) ? { "X-Baby-Space": (space || known()?.personal_space_id)! } : {}) } };
      });
    },
    attachment: (id: string) => request<Attachment>(`/attachments/${encodeURIComponent(id)}/metadata`),
    async videoPlayback(id: string): Promise<{ uri: string; expiresAt: number; headers?: Record<string, string> }> {
      const lease = epoch, path = `/attachments/${encodeURIComponent(id)}/playback`;
      const { url, expires_in } = await request<{ url: string; expires_in: number }>(path);
      const expiresAt = Date.now() + expires_in * 1000;
      if (!url.startsWith("/")) {
        if (new URL(url).protocol !== "https:") throw Error("The video address is unavailable.");
        return { uri: url, expiresAt };
      }
      const endpoint = new URL(base);
      if (!["127.0.0.1", "localhost"].includes(endpoint.hostname) || url !== "/api/v1/baby" + path + "/file")
        throw Error("The video address is unavailable.");
      const token = await getToken();
      assertLease(lease);
      if (!token) throw new ApiError("Sign in again to play this video.", 401);
      return { uri: endpoint.origin + url, expiresAt, headers: { Authorization: `Bearer ${token}`,
        "X-Baby-Client": String(spacesLive(known()) ? familyClient : babyClient) } };
    },
    releaseAttachment: (id: string, g: Fence) =>
      request<void>(`/attachments/${encodeURIComponent(id)}/release`, "POST", {}, g),
    /** A file comes by its own download, not `request`, and the API needs the same client level to find a family's. */
    fileHeaders: () => ({ "X-Baby-Client": String(spacesLive(known()) ? familyClient : babyClient) }),
    attachmentUrl: (id: string) => `${base.replace(/\/$/, "")}/api/v1/baby/attachments/${id}`,
    chat: (
      body: {
        conversation_id?: string;
        request_id?: string;
        message: string;
        scope?: Scope;
        record_id?: string;
        child_id?: string | null;
        ask_v2?: boolean;
        focus_date?: string;
      },
      g: number
    ) => request<ChatResult>("/chat", "POST", body, g, undefined, askAnswerHeaders),
    conversations: () => request<{ items: Conversation[] }>("/conversations"),
    conversation: (id: string) => request<Conversation>(`/conversations/${id}`, "GET", undefined, undefined, undefined, askAnswerHeaders),
    /** What's changed in each space since these cursors. A bigger access version than the last means start again. */
    changes: (cursor: Record<string, number>, access: Record<string, number>, signal?: AbortSignal) =>
      request<ChangesAnswer>("/changes?" + query({ cursor: JSON.stringify(cursor), access_version: JSON.stringify(access) }), "GET", undefined, undefined, undefined, undefined, true, false, signal),
    /** Read-only bounded refresh of author-only labor associations for personal originals (#1114). */
    refreshLaborLinks: async (recordIds: readonly string[], personalGeneration: number): Promise<LaborLinkRefreshReply> => {
      if (!canReadLaborLinks(known())) {
        throw new ApiError("Baby labor link refresh is unavailable.", 503, true);
      }
      if (!Number.isSafeInteger(personalGeneration) || personalGeneration < 1) {
        throw new ApiError("Invalid personal generation for labor link refresh.", 400, true);
      }
      if (!recordIds.length || recordIds.length > LABOR_LINK_REFRESH_MAX_BATCH_SIZE) {
        throw new ApiError("Invalid batch size for labor link refresh.", 400, true);
      }
      const seen = new Set<string>();
      for (const id of recordIds) {
        if (typeof id !== "string" || !id.trim() || seen.has(id)) {
          throw new ApiError("Invalid record IDs for labor link refresh.", 400, true);
        }
        seen.add(id);
      }
      const raw = await request<unknown>(
        "/labor/links/refresh",
        "POST",
        { record_ids: [...recordIds] },
        personalGeneration,
        undefined,
        undefined,
        true
      );
      return parseLaborLinkRefreshReply(raw, recordIds);
    },
    /**
     * Sends one queued private Check to `POST /labor/checks` exactly as built, rechecking it against `state` before each
     * attempt. Answers with an outcome, never a thrown detail. See `sendLaborCheck`.
     */
    laborCheck: (queued: QueuedLaborCheck, state: Parameters<typeof sendLaborCheck>[2], author: string) =>
      sendLaborCheck({
        url: base ? `${base.replace(/\/$/, "")}/api/v1/baby/labor/checks` : "",
        getToken, current, transport, lease, clerkRefused, signInReporter,
        writable: canWriteLaborCheck,
        rejectedGrants: rejectedCheckGrants,
        refusals: checkRefusals,
        versionFloor: (space, generation, observed) => {
          const key = `${space}:${generation}`;
          const floor = Math.max(accessVersions.get(key) ?? 0, checkVersions.get(key) ?? 0);
          if (observed !== undefined && observed > floor) checkVersions.set(key, observed);
          return Math.max(floor, observed ?? 0);
        },
      }, queued, state, author),
    /** A phone's push token, under the personal space's generation. What comes back is what its sign-out sends. */
    registerPushDevice: (installation: string, token: string, platform: "ios" | "android", generation: number) =>
      request<{ registration: string }>(`/push/devices/${encodeURIComponent(installation)}`, "PUT", { token, platform }, generation),
    /** Ends this sign-in's dictation on the API, before Clerk's sign-out (`endDictationSession` in lib/dictation.ts). */
    endDictationSession: (signal?: AbortSignal) =>
      request<void>("/dictation/session", "DELETE", undefined, undefined, undefined, undefined, false, false, signal),
    unregisterPushDevice: (installation: string, registration: string) =>
      request<void>(`/push/devices/${encodeURIComponent(installation)}?` + query({ registration }), "DELETE"),
    dueReminders: () => request<{ items: DueReminder[] }>("/reminders/due"),
    upcomingReminders: () => request<{ items: UpcomingReminder[] }>("/reminders/upcoming"),
    dismissReminder: (id: string) => request<void>(`/reminders/${encodeURIComponent(id)}/dismiss`, "POST", {}),
    /** Labor or birth news, pushed to the family members named. The same id is the same news. `push` says, per person, whether a phone will show it. */
    familyNews: (body: { id: string; news: "labor" | "birth"; child_id: string; to: string[] }) =>
      request<import("./family-news").NewsAnswer>("/family/news", "POST", body),
    tappedReminder: (id: string) => request<TappedReminder>(`/reminders/${encodeURIComponent(id)}/tap`),
    pushPrefs: () => request<ReminderPrefs>("/push/prefs"),
    savePushPrefs: (patch: PrefsPatch, g: Fence) => request<ReminderPrefs>("/push/prefs", "PATCH", patch, g),
    /** What this phone has scheduled for itself, replacing what it said before. */
    reportRoutines: (installation: string, holds: Record<string, string>) =>
      request<{ held: number }>(`/push/devices/${encodeURIComponent(installation)}/routines`, "PUT", { holds }),
    readiness: (installation_id?: string) => request<FamilyReadiness>("/family/readiness?" + query({ installation_id })),
    /** She says the older phone is updated or gone. This phone's own credential stays. */
    confirmPhones: (installation_id?: string) => request<unknown>("/family/phones/confirm", "POST", installation_id ? { installation_id } : {}),
    /** The first one creates the family, and only with `publish` set: she's seen what becomes shared. */
    createInvite: (role: "parent" | "caregiver", publish: boolean, g: Fence) =>
      // The version rides in the query: an API from before 3 refuses a 3 in the body, and ignores the query.
      request<FamilyInvite>("/family/invites?" + query({ disclosure_version: disclosureVersion }), "POST", { role, publish_shared: publish }, g),
    /** Asks for this build's words; an API from before version 3 ignores the query and sends 2's. */
    previewInvite: (code: string) => request<InvitePreview>("/family/invites/preview?" + query({ disclosure_version: disclosureVersion }), "POST", { code }),
    /** Answers with the version the preview showed, so an older API that sent 2's words still takes it. */
    acceptInvite: (code: string, version: number, g: Fence) =>
      request<{ space_id: string; generation: number; role: string; access_version: number }>("/family/invites/accept", "POST", { code, disclosure_version: version }, g),
    familyMembers: (space: string) => request<{ items: FamilyMember[] }>(`/family/${encodeURIComponent(space)}/members`),
    familyInvites: (space: string) => request<{ items: FamilyInvite[] }>(`/family/${encodeURIComponent(space)}/invites`),
    revokeInvite: (space: string, id: string, g: Fence) => request<unknown>(`/family/${encodeURIComponent(space)}/invites/${encodeURIComponent(id)}`, "DELETE", undefined, g),
    removeMember: (space: string, actor: string, g: Fence) => request<unknown>(`/family/${encodeURIComponent(space)}/members/${encodeURIComponent(actor)}`, "DELETE", undefined, g),
    leaveFamily: (space: string, g: Fence) => request<unknown>(`/family/${encodeURIComponent(space)}/leave`, "POST", {}, g),
    deleteFamily: (space: string, g: Fence) => request<unknown>(`/family/${encodeURIComponent(space)}`, "DELETE", undefined, g),
    /** Shared with family or Just me. The row goes to `destination`, and the fence is where it lives now. */
    moveRecord: (row: BabyRecord, destination: string, g: Fence) =>
      request<BabyRecord>(`/records/${encodeURIComponent(row.id)}/move`, "POST", { space_id: destination, revision: row.revision }, g),
    renameConversation: (id: string, title: string, g: Fence) =>
      request<Conversation>(`/conversations/${encodeURIComponent(id)}`, "PATCH", { title }, g),
    deleteConversation: (id: string, g: Fence) =>
      request<void>(`/conversations/${encodeURIComponent(id)}`, "DELETE", undefined, g),
    export: () => request<unknown>("/export"),
    erase: (g: number) => {
      epoch++;
      laborLinksAvailable = false;
      laborWrites = undefined;
      return request<unknown>(`/data?generation=${g}`, "DELETE", undefined, g);
    },
    deleteAccount: () => request<unknown>("/api/users/me", "DELETE"),
    /** What she deleted in the last 30 days, newest first, a page at a time. Only at an API that sends `recently_deleted`.
     * `next` starts the following page; an API without paging sends none and its one page is everything. */
    trash: (page: { limit?: number; before?: string } = {}) => {
      const query = [page.limit ? `limit=${page.limit}` : "", page.before ? `before=${encodeURIComponent(page.before)}` : ""].filter(Boolean).join("&");
      return request<{ items: TrashItem[]; days: number; next?: string | null }>(query ? `/trash?${query}` : "/trash");
    },
    trashFileUrl: (item: string, file: string) => `${base.replace(/\/$/, "")}/api/v1/baby/trash/${encodeURIComponent(item)}/files/${encodeURIComponent(file)}`,
    /** Back where it was, in its own space: the entry as it reads now. */
    /** `to: "restricted"` keeps a photo apart; `confirm` is the token a `confirm_destination` answer gave (#1239). */
    restoreTrash: (item: Pick<TrashItem, "id" | "space_id">, g: Fence, choice: { to?: "original" | "restricted" | "preview"; confirm?: string } = {}) =>
      request<{ record: BabyRecord }>(`/trash/${encodeURIComponent(item.id)}/restore${choice.confirm || choice.to === "restricted" || choice.to === "preview" ? "-choice" : ""}`, "POST", choice, g),
    /** Gone for good, now. */
    deleteTrash: (item: Pick<TrashItem, "id" | "space_id">, g: Fence) =>
      request<void>(`/trash/${encodeURIComponent(item.id)}`, "DELETE", undefined, g),
  };
}
export type BabyApi = ReturnType<typeof createBabyApi>;

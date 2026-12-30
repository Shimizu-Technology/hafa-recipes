import { sanitizeFamilyAccess } from "./family-access";
import { heldReleased } from "./held-release";
import {
  installRoutineSnapshot,
  readAllRoutines,
  routineReminderScope,
  routineStateChanged,
  trackRoutineIntents,
} from "./routine-sync";
import { importFinished } from "./import-status";
import { openingAccount } from "./startup";
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type PropsWithChildren } from "react";
import { AppState } from "react-native";
import { useClerk } from "@clerk/expo";
import { useOfflineAccount } from "./offline-account";
import { useAccount } from "./use-account";
import * as Crypto from "expo-crypto";
import NetInfo from "@react-native-community/netinfo";
import { configuration } from "./config";
import { ApiError, MovedError, createBabyApi, type BabyApi } from "./api";
import { undoableDelete } from "./quick-care";
import { createVault, inVault, openDeviceVault, storageKey } from "./vault";
import { createDeviceVault } from "./device-vault";
import { secret } from "./device-secret";
import { defaultDisplayUnits, type DisplayUnits } from "./units";
import {
  emptyState,
  messageFor,
  lockedKeychainRead,
  lockedStorage,
  type BabyRecord,
  type BabySpace,
  type Bootstrap,
  type DeviceState,
  type EditorDraft,
  type Child,
  type ChildDetails,
  type LocalFile,
  type Mutation,
} from "./models";
import {
  addMutation,
  blockedDiaperPhotos,
  visitWriteProblem,
  visitLinkMessage,
  visitLinkWords,
  visitLinked,
  holdEditor,
  withoutHeldDraft,
  draftsBeforeFamily,
  fencedState,
  localFileUris,
  localFiles,
  retiredSpaces,
  rejoined,
  promotedInFamily,
  retargeted,
  retryUnavailable,
  upgradedState,
  withKnownSpaces,
  withoutFamily,
  withoutReturned,
  heldUntil,
  withHeldReleased,
  mutationRecordId,
  settledSplit,
  pendingRecords,
  replaceRecord,
  shouldRetry,
  birthExtrasPending,
  advancePending,
  acknowledgedBirthDrafts,
  settledRecord,
  advanceAfterImport,
  birthStep,
  feedEdit,
  finishedFeedNotice,
  matchesDiaperEdit,
  rejectedAction,
  rejectedNotice,
  producedRevision,
  retriedSave,
  retryLater,
  feedTapTooLate,
  unresolvedAttempts,
  queueRemovedUploads,
  diaperPhotoLimit,
  photoLimitWords,
  uploadedReferences,
  waitingForEarlier,
  careFirst,
  quickCare,
  waitingForImport,
  withNotice,
  withPendingBirths,
  withPendingTracking,
  withoutTracking,
  trackingStep,
  withSettled,
  withoutBirth,
  withoutChain,
  askingAgain,
  withoutQueued,
  withRereadRow,
  heldAsBefore,
  rereadHeld,
  withEndReread,
  withoutOwnVisit,
  withoutFollowedVisit,
  afterBottle,
  withoutFeed,
} from "./outbox";
import { keepTakenOff } from "./visit-papers";
import { revokeShareSession } from "./share-session-state";
import { clearPendingShares } from "../modules/hafa-baby-share/src";
import { clearFiles, forgetDictationFor, forgetDictationWords, removeLocal, uploadFile, wipeDictation } from "./files";
import { endDictationSession } from "./dictation";
import { advanceVideo, cancelVideoParts, clearVideoParts, multipartVideo, removedVideoIds } from "./video-upload";
import { inTurns } from "./upload-turns";
import { clearReminders, reconcileCopies, reconcileMedicineReminders, reconcileReminders, scheduledNotifications } from "./reminders";
import { medicineRemindersFor } from "./medicine-checks";
import { isLaborArrivalStep } from "./labor-association";
import { heldRoutines } from "./routine-report";
import { applyChanges, reportRemovals, keepBirthRemovals, confirmedLaborRemoval, currentListRows, changePagesPerPass, readAccessKey, readStillFits, removedFrom, sameChanges, seededAccess, unlistedSpaces } from "./changes";
import {
  applyLaborLinkRefreshReply,
  LABOR_LINK_REFRESH_BATCH_SIZE,
  LABOR_LINK_REFRESH_MAX_BATCHES_PER_PASS,
  nextLaborLinkRefreshBatch,
  type ApplyLaborLinkRefreshResult,
} from "./labor-link-refresh";
import { withUploads } from "./moments";
import { forgetInvite } from "./family";
import { nativePushDevice } from "./push-native";
import { createCareWidget } from "./care-widget";
import { refreshDue, refreshUpcoming, sendDismissals } from "./reminder-due";
import { wantedCopies } from "./reminder-copies";
import { changeCategory } from "./categories";
import { purgeEndedFamilies } from "./contacts";
import { rememberAttachmentType } from "./concerns";
import { clearPhotoCaches, revokePhotoAccess } from "./photo-cache";
import { clearSearches, pruneSearches } from "./journal-search";
import { clearStatsChoice } from "./stats-choice";
import { rememberUploadDigest, uploadAsset } from "./upload-digests";
import { remindersOn, stampedDraft, fenceOf, familySpaces, generationOf, goneBabyMessage, herLog, rowFence, spacesLive, stuckTapMessage } from "./spaces";
import { bootstrapChildren, withSavedChild } from "./child-today";
import { parentsVisitLine, readParents } from "./visits";
import { abandonable, changePuller, pullsFor } from "./change-pull";
const familyWork = (state: DeviceState, space?: string) => familySpaces(state.bootstrap).some((known) => known.id === space);
interface BabyContext {
  api: BabyApi;
  owner: string;
  state: DeviceState;
  records: BabyRecord[];
  ready: boolean;
  units: DisplayUnits;
  setUnits: (units: DisplayUnits) => Promise<void>;
  error: string;
  needsSignIn: boolean;
  syncing: boolean;
  online: boolean;
  /** The last sync or refresh couldn't reach Håfa. Nothing has gone wrong with her work, which waits on this phone. */
  unreachable: boolean;
  /** Open offline because sign-in can't be reached (lib/offline-account.ts): nothing can send until it's back. */
  signInUnreachable: boolean;
  /** Moves on when another phone's changes arrive, so a screen showing what the API worked out reads again. */
  changeTick: number;
  refresh: () => Promise<void>;
  /** Explicit profile navigation needs to distinguish a failed read from a missing child. */
  refreshProfiles: () => Promise<boolean>;
  sync: () => Promise<void>;
  commit: (change: (s: DeviceState) => DeviceState) => Promise<void>;
  /** What this phone holds now. A screen's render can be a step behind, after a write it awaited or one that landed meanwhile. */
  latest: () => DeviceState;
  /** Earlier saves become visible to latest() only after the vault write completes. */
  pendingWrites: () => Promise<unknown>;
  queue: (m: Mutation) => Promise<void>;
  /** Takes later queued changes to the same record with it. `server` is the record as read just now: null if it's gone. `child` is the same for a birth change. */
  discardQueued: (id: string, server?: BabyRecord | null, child?: Child) => Promise<void>;
  discardHeld: (id: string) => Promise<void>;
  saveDraft: (key: string, draft: EditorDraft | null, valid?: () => boolean) => Promise<void>;
  getToken: (options?: { skipCache: boolean }) => Promise<string | null>;
  current: () => boolean;
  /** Still this account's, and not signing out or erasing: whether what it reads may be kept in memory (lib/photo-cache.ts). */
  keeps: () => boolean;
  signInAgain: () => Promise<void>;
  signOut: () => Promise<void>;
  erase: () => Promise<void>;
  enroll: () => Promise<void>;
  /** After she's allowed notifications: this phone goes on the list now, not on the next pass. */
  registerPush: () => Promise<boolean>;
  refreshPrefs: () => Promise<void>;
  /** A Stop from the widget or Lock Screen for this feed, queued or just sent, that the rows may not show yet (M4). Null: couldn't check. */
  careStopped: (recordId: string) => boolean | null;
  /**
   * The bootstrap this phone holds was read since the app opened for this account and since it last came back online, so
   * it has what another phone changed meanwhile. A write built on her profile without her tapping waits for this.
   */
  bootstrapFresh: () => boolean;
}
const Context = createContext<BabyContext | null>(null);
export function useBaby() {
  const context = useContext(Context);
  if (!context) throw Error("Baby account unavailable");
  return context;
}
/** For the few screens also reachable signed out, where no account exists. */
export function useBabyIfSignedIn() {
  return useContext(Context);
}
/** The cleanup mark for a sign-out before this phone knew whose data it was: still a mark, matching no account's files. */
export const unknownOwner = "(owner unknown)";
type FeedMutation = Extract<Mutation, { type: "feed_action" }>;
type LeavingFeed = {
  api: BabyApi;
  lease: ReturnType<BabyApi["lease"]>;
  mutation: FeedMutation;
  outcome?: { record?: BabyRecord; moved?: MovedError };
};

function acknowledgeFeedAction(s: DeviceState, next: FeedMutation, row: BabyRecord): DeviceState {
  const current = s.records.find(r => r.id === row.id);
  return {
    ...(feedTapTooLate(next.action, row) ? withNotice(s, finishedFeedNotice) : s),
    settled: withSettled(s, next.id, settledRecord(s, next, row)).settled,
    records: !current || row.revision >= current.revision ? replaceRecord(s.records, row) : s.records,
    outbox: s.outbox.filter(m => m.id !== next.id).map(m => advancePending(m, next, row)),
  };
}

function applyLeavingFeed(s: DeviceState, entry: LeavingFeed): DeviceState {
  const { mutation, outcome } = entry;
  const next = s.outbox.find(m => m.id === mutation.id);
  if (next?.type !== "feed_action" || next.action.id !== mutation.action.id ||
      next.space_id !== mutation.space_id || next.generation !== mutation.generation ||
      next.generation !== generationOf(s.bootstrap, next.space_id) || next.left_space || next.localOnly) return s;
  if (outcome?.record) return acknowledgeFeedAction(s, next, outcome.record);
  const sent = { ...next, sent: true, hold_until: undefined };
  const released = { ...s, outbox: s.outbox.map(m => m === next ? sent : m) };
  const moved = outcome?.moved?.moved;
  // The leave POST can see a family change before bootstrap does. Keep the original fence until the sync pass refreshes it.
  if (moved && generationOf(s.bootstrap, moved.space_id) === moved.generation)
    return retargeted(released, sent, moved, Crypto.randomUUID);
  return released;
}

const unitsKey = (id: string) => storageKey("display-units:" + configuration.apiBase + ":" + id);
const displayChoice = (saved: string | null) => saved === "us" || saved === "metric" ? saved : defaultDisplayUnits();

export function BabyProvider({ children }: PropsWithChildren) {
  const { getToken, userId, sessionId, offline } = useAccount(),
    offlineAccount = useOfflineAccount(),
    clerk = useClerk(),
    token = useRef(getToken),
    // Open from what's on this phone while sign-in can't be reached (lib/offline-account.ts): Clerk has no session to
    // compare, and nothing is sent. Read when called, so what started offline checks Clerk's session once it's back.
    offlineRef = useRef(offline);
  token.current = getToken;
  offlineRef.current = offline;
  // Keep the existing Baby storage namespace (hb.* in this app's sandbox)
  // so updates reopen the same vault for this Clerk instance and user.
  const [units, setDisplayUnits] = useState(defaultDisplayUnits);
  const binding = `${configuration.clerkEnvironment}:${configuration.clerkKey}:${userId}`,
    alive = useRef(true),
    liveBinding = useRef(binding),
    reauthenticating = useRef(false);
  liveBinding.current = binding;
  // Clerk can switch the session before React unmounts the previous account.
  const current = () => alive.current && liveBinding.current === binding && !!sessionId &&
    (offlineRef.current || (clerk.session?.id === sessionId && clerk.session.user.id === userId));
  // Read when called: `closing` and `deleting` are set up below.
  const keeps = () => current() && !closing.current && !deleting.current;
  const api: BabyApi = useMemo(() => createBabyApi(
    configuration.apiBase,
    (options) => token.current(options ?? {}),
    () => current() && !reauthenticating.current,
    fetch,
    () => ref.current.bootstrap,
    (required) => {
      if (required) revokePhotoAccess(api);
      setNeedsSignIn(required);
    }
  ), [binding, sessionId]);
  const identityVault = useMemo(() => createVault(secret, "identity:" + binding, Crypto.randomUUID), [binding]);
  const pushDevice = useMemo(() => nativePushDevice(api, secret, binding, () => onlineRef.current, Crypto.randomUUID), [binding]);
  // The care widgets' token and snapshot (care-widget.ts). The token is asked for as this account, for the widget's space.
  const careWidget = useMemo(() => createCareWidget({
    secret, account: binding, apiBase: configuration.apiBase, uuid: Crypto.randomUUID,
    issue: (installation, to) => api.request("/care/credentials", "POST", { installation_id: installation, child_id: to.child_id }, { generation: to.generation, space_id: to.space_id }),
    revoke: (installation) => api.request(`/care/credentials/${encodeURIComponent(installation)}`, "DELETE"),
  }), [binding, api]),
    care = useRef(careWidget), careActivitiesPending = useRef(false);
  care.current = careWidget;
  const [owner, setOwner] = useState(""),
    [state, setState] = useState<DeviceState>(emptyState),
    [ready, setReady] = useState(false),
    [error, setError] = useState(""),
    [needsSignIn, setNeedsSignIn] = useState(false),
    [syncing, setSyncing] = useState(false),
    [online, setOnline] = useState(true),
    [unreachable, setUnreachable] = useState(false),
    [foreground, setForeground] = useState(0),
    [changeTick, setChangeTick] = useState(0);
  const ref = useRef(state),
    // The newest bootstrap merged, by when this client sent it (api.bootstrapOrder). A new client counts afresh.
    mergedBootstrap = useRef<{ api?: BabyApi; order: number }>({ order: 0 }),
    // Times this phone has come back online, and which of them the last bootstrap merged for this client was read in.
    reconnects = useRef(0), freshIn = useRef<{ api?: BabyApi; at: number }>({ at: -1 }),
    vault = useRef<ReturnType<typeof createDeviceVault> | null>(null),
    serialized = useRef<Promise<unknown>>(Promise.resolve()),
    leavingFeeds = useRef(new Map<string, LeavingFeed>()),
    leavingSend = useRef<Promise<unknown> | null>(null),
    leaveGeneration = useRef(0),
    removing = useRef(new Set<string>()),
    removingVideos = useRef(new Set<string>()),
    dailyPhotoRetry = useRef<{ api: BabyApi; until: number } | null>(null),
    busy = useRef(false),
    pushRegistered = useRef(false),
    reporting = useRef(false),
    reportAgain = useRef(false),
    lastReport = useRef(""),
    rerun = useRef(false),
    // Passes begun, and the answers held back for naming an unlisted family, by the pass they were held in (`pullChanges`).
    passes = useRef(0), heldAnswers = useRef({ pass: -1, count: 0 }),
    /** A pass asked for while leaving the app found one running: its rerun runs in the background too, once. */
    rerunLeaving = useRef(false),
    onlineRef = useRef(true),
    ownerRef = useRef(""),
    storageReady = useRef(false),
    deleting = useRef(false),
    closing = useRef(false),
    routineVersion = useRef(0),
    restoringRoutines = useRef<Promise<void> | null>(null),
    heldSync = useRef<ReturnType<typeof setTimeout> | undefined>(undefined),
    initializing = useRef(false),
    // The light `/changes` pull between passes (lib/change-pull.ts), for this account while it's open.
    puller = useRef<ReturnType<typeof changePuller> | null>(null),
    initializer = useRef<() => Promise<void>>(async () => {});
  const commit = (change: (s: DeviceState) => DeviceState, lease = api.lease()): Promise<void> => {
    const next = serialized.current
      .catch(() => undefined)
      .then(async () => {
        if (!current() || closing.current || !vault.current) throw Error("Your account changed.");
        if (!storageReady.current)
          throw Error("Restore your private device data before saving. Existing files have not been overwritten.");
        api.assertLease(lease);
        const before = ref.current;
        // A leave send can finish while the vault is locked. Fold its result into the next writable
        // commit. Even before the result comes back, an Undo racing the POST sees that it started.
        const leaving = [...leavingFeeds.current.values()].filter(entry => entry.api === api && entry.lease === lease);
        const sending = !!leavingSend.current;
        const candidate = change(leaving.reduce((s, entry) =>
          applyLeavingFeed(s, sending ? { ...entry, outcome: undefined } : entry), before));
        const clean = sanitizeFamilyAccess(candidate, { previous: before, currentUserId: ownerRef.current });
        const value = withPendingTracking(withPendingBirths(trackRoutineIntents(before, clean, ownerRef.current)));
        if (deleting.current && value.bootstrap) throw Error("Baby data deletion is in progress.");
        if (value.outbox.some((m) => { const known = generationOf(value.bootstrap, m.space_id); return known !== undefined && m.generation !== known && !(m.space_id && !spacesLive(value.bootstrap)); }) || (!value.bootstrap && value.outbox.length))
          throw Error("Older changes cannot be saved after Baby data is cleared.");
        // A family's own work can wait here while the personal space is started again.
        if (value.bootstrap?.active === false && (value.outbox.some((m) => !familyWork(value, m.space_id)) || Object.values(value.drafts).some((draft) => !familyWork(value, draft.space_id)) || Object.keys(value.childDrafts ?? {}).length))
          throw Error("Start a new Baby space deliberately before saving.");
        // Clean files displaced by the access fence, including files in a late write.
        // Persist any displaced URIs first so failed deletes survive crashes and are retried on later commits/launches.
        const staying = localFileUris(value);
        const purged = new Set([...localFileUris(candidate)].filter((uri) => !staying.has(uri)));
        for (const file of localFiles(before).filter(multipartVideo)) if (!staying.has(file.uri)) purged.add(file.uri);
        if (before.bootstrap && before.bootstrap.spaces !== value.bootstrap?.spaces) {
          const previousAccess = sanitizeFamilyAccess({
            ...before,
            bootstrap: { ...before.bootstrap, spaces: value.bootstrap?.spaces, active: value.bootstrap?.active },
          }, { previous: before, currentUserId: ownerRef.current });
          const stillAllowed = localFileUris(previousAccess);
          for (const uri of localFileUris(before)) {
            if (!stillAllowed.has(uri) && !staying.has(uri)) purged.add(uri);
          }
        }
        const pendingDeletes = [...new Set([...(value.pendingFileDeletes ?? []), ...purged])].filter((uri) => !staying.has(uri));
        const persisted: DeviceState = pendingDeletes.length
          ? { ...value, pendingFileDeletes: pendingDeletes }
          : (() => { const { pendingFileDeletes: _, ...rest } = value; return rest; })();
        const kept = new Set(persisted.outbox.map(m => m.id));
        const removed = before.outbox.filter(m => m.type === "feed_action" && !kept.has(m.id));
        for (const m of removed) removing.current.add(m.id);
        const videos = removedVideoIds(before, persisted);
        for (const id of videos) removingVideos.current.add(id);
        try {
          // Fence in-flight preparation before asking iOS to cancel, including when the phone is offline.
          if (videos.length) await Promise.all(videos.map(id => cancelVideoParts(id, true)));
          await vault.current.write(persisted);
          api.assertLease(lease);
          if (!current() || closing.current) return;
          if (!sending) {
            for (const entry of leaving)
              if (entry.outcome && leavingFeeds.current.get(entry.mutation.id) === entry) leavingFeeds.current.delete(entry.mutation.id);
          }
          if (routineStateChanged(before, persisted)) routineVersion.current++;
          ref.current = persisted;
          setState(persisted);
        } finally {
          for (const m of removed) removing.current.delete(m.id);
          for (const id of videos) removingVideos.current.delete(id);
        }
        if (pendingDeletes.length) {
          const results = await Promise.allSettled(pendingDeletes.map((uri) => removeLocal(ownerRef.current, uri)));
          const remaining = pendingDeletes.filter((_, index) => results[index].status === "rejected");
          if (remaining.length !== pendingDeletes.length && current() && !closing.current && vault.current) {
            const afterDeletes: DeviceState = remaining.length
              ? { ...persisted, pendingFileDeletes: remaining }
              : (() => { const { pendingFileDeletes: _, ...rest } = persisted; return rest; })();
            try {
              await vault.current.write(afterDeletes);
              api.assertLease(lease);
              if (current() && !closing.current) {
                ref.current = afterDeletes;
                setState(afterDeletes);
              }
            } catch {
              /* Remaining deletes will be reconciled on the next commit. */
            }
          }
        }
      });
    serialized.current = next;
    return next;
  };
  async function restoreRoutines() {
    if (restoringRoutines.current) return restoringRoutines.current;
    const capturedOwner = ownerRef.current,
      generation = ref.current.bootstrap?.generation,
      lease = api.lease(),
      version = routineVersion.current;
    const valid = () =>
      current() &&
      !closing.current &&
      !deleting.current &&
      storageReady.current &&
      ownerRef.current === capturedOwner &&
      !!capturedOwner &&
      generation !== undefined &&
      ref.current.bootstrap?.generation === generation &&
      ref.current.bootstrap.active !== false &&
      api.lease() === lease &&
      routineVersion.current === version;
    if (!valid()) return;
    const work = (async () => {
      const rows = await readAllRoutines((filters) => api.records(filters), valid);
      if (!rows || !valid()) return;
      await commit((s) => (valid() ? installRoutineSnapshot(s, rows, capturedOwner) : s), lease);
    })();
    restoringRoutines.current = work;
    try {
      await work;
    } finally {
      if (restoringRoutines.current === work) restoringRoutines.current = null;
    }
  }
  async function mergeBootstrap(bootstrap: Bootstrap) {
    if (!current() || closing.current || deleting.current) return false;
    const lease = api.lease();
    const staying = fencedState(ref.current, bootstrap), before = ref.current.bootstrap?.generation;
    // Merges wait on files and reminders before they write, so two can finish out of order: an answer to a bootstrap sent
    // before the one this phone already merged is older, and isn't merged over it.
    const order = api.bootstrapOrder?.(bootstrap) ?? 0;
    const older = () => (mergedBootstrap.current.api === api && order < mergedBootstrap.current.order) || (order > 0 && order <= (api.bootstrapFence?.() ?? 0));
    // Erased on another phone, or erased and started again there (a newer enrollment): every voice recording here goes
    // first, whatever the cleanup below does. Never on an older answer, which would take what she recorded since.
    if (!older() && (bootstrap.active === false
      || (typeof before === "number" && typeof bootstrap.generation === "number" && bootstrap.generation > before)))
      await wipeDictation();
    if (bootstrap.active === false || staying !== ref.current) {
      setReady(false);
      // Only what's retiring goes. With a family this account is still in, captures and its files can still go there.
      // What was shared under no account isn't this account's, so its space being cleared doesn't take it. Sign-out and erase here still do.
      if (!familySpaces(bootstrap).length) clearPendingShares(true, ownerRef.current);
      await clearReminders(ownerRef.current);
      await clearFiles(ownerRef.current, () => localFileUris(fencedState(ref.current, bootstrap)), () => {
        const keep = localFileUris(fencedState(ref.current, bootstrap));
        return new Set([...localFileUris(ref.current)].filter((uri) => !keep.has(uri)));
      });
    }
    let stale = false;
    await commit((s) => {
      // Nor over a family's removal that /changes applied after it was sent (api.fenceBootstraps).
      if (older()) {
        stale = true;
        return s;
      }
      mergedBootstrap.current = { api, order };
      freshIn.current = { api, at: reconnects.current };
      const fenced = fencedState(s, bootstrap),
        grew = familySpaces(bootstrap).some((space) => !familySpaces(s.bootstrap).some((known) => known.id === space.id)),
        // With no spaces listed the API has stopped saying, which isn't the same as this account being out of one.
        left = retiredSpaces(fenced, bootstrap).reduce((rows, space) => withoutFamily(rows, space, Crypto.randomUUID), fenced),
        next = withKnownSpaces(grew ? draftsBeforeFamily(retryUnavailable(rejoined(left, bootstrap)), bootstrap)
          : promotedInFamily(s.bootstrap, bootstrap) ? rejoined(left, bootstrap, false) : left, bootstrap),
        familyBaby = bootstrap.children.find((child) => familySpaces(bootstrap).some((space) => space.id === child.space_id));
      // Whatever this says she's no longer an active parent of, same family id or not (a parent made a caregiver), its contacts go.
      return purgeEndedFamilies(withoutReturned(upgradedState({
        ...next,
        bootstrap: { ...bootstrap, personal_space_id: bootstrap.personal_space_id ?? s.bootstrap?.personal_space_id, children: bootstrapChildren(s.bootstrap, bootstrap) },
        selectedChild: grew && familyBaby && !familySpaces(bootstrap).some((space) => space.id === bootstrap.children.find((child) => child.id === next.selectedChild)?.space_id)
          // Joining: what she logs next is for the family's baby. Her own stays, and queued work and drafts keep their destinations.
          ? familyBaby.id
          : bootstrap.children.some((child) => child.id === next.selectedChild) ? next.selectedChild : null,
      }), bootstrap));
    }, lease);
    if (stale || !current() || closing.current || deleting.current) return false;
    setReady(true);
    // The server has just said AI permission is off for her, here or on another phone while this app was closed: the
    // voice recordings she kept on this phone go. Only an answer that was merged says so; a failed or cached one never does.
    if (bootstrap.active !== false && bootstrap.profile?.ai_consent === false) {
      try { void forgetDictationFor(ownerRef.current)?.catch?.(() => undefined); } catch { /* Never in the way of the merge. */ }
    }
    return true;
  }
  /** Erased on another phone: sync stops for an inactive account, so the widgets are told here, or they'd keep the snapshot. */
  function widgetsInactive() {
    if (storageReady.current && !reauthenticating.current)
      void care.current.publish(ref.current, pendingRecords(ref.current), ownerRef.current,
        () => current() && !closing.current && !deleting.current, new Date());
  }
  function noteFailure(e: unknown) {
    if (!current() || reauthenticating.current) return;
    setUnreachable(e instanceof ApiError && e.status === 0);
    setError(e instanceof ApiError && e.status === 401 ? "" : messageFor(e));
  }
  async function refreshBootstrap() {
    const fresh = await api.bootstrap();
    if (!current() || closing.current || deleting.current) return null;
    const old = ref.current.bootstrap?.generation;
    if (!(await mergeBootstrap(fresh))) return null;
    setError("");
    if (fresh.active === false) widgetsInactive();
    if (old !== undefined && old !== fresh.generation) await clearReminders(ownerRef.current);
    return fresh;
  }
  async function refresh(opening = false) {
    try {
      if (deleting.current || reauthenticating.current) return;
      if (closing.current) {
        if (vault.current) await signOut();
        else await initializer.current();
        return;
      }
      if (!vault.current) {
        await initializer.current();
        return;
      }
      if (!storageReady.current) {
        if (!vault.current) throw Error("Connect once to restore your private account before retrying.");
        const [saved, choice] = await Promise.all([
          openDeviceVault<DeviceState>(vault.current),
          inVault(() => secret.getItemAsync(unitsKey(ownerRef.current!))),
        ]);
        if (!current() || closing.current || deleting.current) return;
        if (saved) {
          const upgraded = sanitizeFamilyAccess(upgradedState(saved), { currentUserId: ownerRef.current });
          ref.current = upgraded;
          setState(upgraded);
        }
        storageReady.current = true;
        setDisplayUnits(displayChoice(choice));
        setReady(true);
        if (ref.current.pendingFileDeletes?.length) void commit((s) => s).catch(() => undefined);
      }
      const fresh = await refreshBootstrap();
      if (!fresh || fresh.active === false || !current() || closing.current || deleting.current) return;
      const lease = api.lease(), access = readAccessKey(fresh);
      const arrivalVersion = ref.current.laborArrivalVersion;
      const page = await api.records({ limit: 100 });
      const recent = page.items.filter((r) => r.kind !== "routine");
      await commit(
        // A read from before she lost access can't put rows back, nor one from before what she may see changed (#988).
        (s) => {
          if (!readStillFits(s, fresh, access)) return s;
          const merged = currentListRows(s, recent, arrivalVersion);
          const ids = new Set(merged.map((row) => row.id));
          return { ...s, records: [...merged, ...s.records.filter((row) => !ids.has(row.id))], changes: seededAccess(s.changes, fresh) };
        },
        lease
      );
      await restoreRoutines();
      setError("");
    } catch (e) {
      if (opening) throw e;
      if (alive.current) noteFailure(e);
    }
  }
  /**
   * Tells the API which routines this phone fires for itself, so it pushes only the ones it doesn't. Nothing is cancelled
   * here or anywhere else for this, so a phone that can't report, or reports late, carries on exactly as it was.
   */
  async function reportRoutines() {
    if (reporting.current) { reportAgain.current = true; return; }
    const owner = ownerRef.current;
    if (!pushRegistered.current || !owner || !ref.current.bootstrap?.reminders?.routines || ref.current.bootstrap.active === false || closing.current) return;
    reporting.current = true;
    try {
      const generation = ref.current.bootstrap.generation,
        holds = heldRoutines(await scheduledNotifications(owner), owner, generation, ref.current),
        said = JSON.stringify(Object.entries(holds).sort());
      if (said === lastReport.current) return;
      await api.reportRoutines(await pushDevice.installation(), holds);
      lastReport.current = said;
    } catch (failure) {
      // Dropped on the API's side, say by a token Apple retired. The next pass registers it again.
      if (failure instanceof ApiError && !failure.local && failure.status === 404) {
        pushRegistered.current = false;
        lastReport.current = "";
        pushDevice.forget();
      }
    } finally {
      reporting.current = false;
      if (reportAgain.current) { reportAgain.current = false; void reportRoutines(); }
    }
  }
  async function refreshPrefs() {
    if (!remindersOn(ref.current.bootstrap)) return;
    const lease = api.lease();
    try {
      const saved = await api.pushPrefs();
      await commit((s) => ({ ...s, reminderPrefs: saved }), lease);
    } catch { /* Quiet: with the flag off or no signal, the switches stay where they were. */ }
  }
  /**
   * What other phones did. A failure is quiet: everything here stays as it is and the next pass asks from the same place.
   * `light`: the light pull's own (lib/change-pull.ts). It throws a failure instead, so its next pull waits longer, and
   * lets go as soon as the signal aborts (the app left the front), so the pass for leaving needn't wait for its request.
   */
  async function pullChanges(light?: AbortSignal) {
    let lease = api.lease();
    // Whether the bootstrap was read again in this pull because an answer named a family it doesn't list.
    let askedBootstrap = false;
    try {
      for (let page = 0; page < changePagesPerPass; page++) {
        // A long first snapshot doesn't carry on once she's left, or under another account.
        if (!current() || closing.current || deleting.current || AppState.currentState === "background" || light?.aborted) return;
        const start = ref.current, arrivalVersion = start.laborArrivalVersion;
        const held = start.changes, answer = await abandonable(api.changes(held?.cursor ?? {}, held?.access ?? {}, light), light);
        // An answer that names a family this phone's bootstrap doesn't list (one just made or joined, mid-pass) is held back whole (`applyChanges`): nothing of it is taken in, and
        // nothing is committed. Read the bootstrap again, once, and ask again from the same place. If it still doesn't list it, this pull ends, never taking in half an answer, and the
        // next timed pass tries again (no rerun: that would spin). /bootstrap and /changes read the same membership, so a family that stays unlisted is a server fault: after three
        // timed passes in a row the ordinary sync error shows, while it keeps being held.
        if (unlistedSpaces(ref.current, answer).length) {
          if (askedBootstrap) {
            if (heldAnswers.current.pass !== passes.current) heldAnswers.current = { pass: passes.current, count: heldAnswers.current.count + 1 };
            if (heldAnswers.current.count >= 3 && current()) setError("Couldn’t sync — retrying");
            return;
          }
          askedBootstrap = true;
          if (light?.aborted) return;
          // Its signal too: one let go of changes nothing in the API client, so a pass's bootstrap sent since isn't stopped by it.
          const fresh = await abandonable(api.bootstrap(light), light);
          if (!(await mergeBootstrap(fresh))) return;
          // No pass follows a light pull to tell the widgets, and an inactive account stops every later one before it would.
          if (light && fresh.active === false) return void widgetsInactive();
          lease = api.lease();
          continue;
        }
        if (light?.aborted) return;
        heldAnswers.current = { pass: -1, count: 0 };
        let result: ReturnType<typeof applyChanges> | undefined, removedDuringRestore = false;
        let kept: Set<string> | undefined;
        await commit((s) => {
          // Retry from the same cursor if this page predates a confirmed deletion.
          if (s.laborArrivalVersion !== arrivalVersion) {
            // A restore must never suppress revocation. Apply access losses
            // now, leaving ordinary pages at their previous cursors.
            const resets = answer.spaces.filter(page => page.reset);
            kept = new Set();
            const safe = keepBirthRemovals(start, s, answer, kept);
            if (!answer.removed_space_ids.length && !resets.length) {
              removedDuringRestore = safe !== s;
              return safe;
            }
            result = applyChanges(safe, { ...answer, spaces: resets, has_more: true }, Crypto.randomUUID);
            if (answer.removed_space_ids.length && !result.unknown) api.fenceBootstraps?.();
            return result.state;
          }
          result = applyChanges(s, answer, Crypto.randomUUID);
          // A bootstrap sent before this removal can't bring the family back.
          if (answer.removed_space_ids.length && !result.unknown) api.fenceBootstraps?.();
          return result.state;
        }, lease);
        if (!result?.unknown && current()) reportRemovals(api, answer, kept);
        if ((removedDuringRestore || result?.changed) && current()) {
          setChangeTick((tick) => tick + 1);
          // Another phone is busy: look again every few seconds for a while.
          puller.current?.brisk();
        }
        // An answer that says there's more without moving on would only ask the same thing forever.
        // Against what the phone now holds (after sanitizing), field by field: the answer is the same as last time only if the marks are.
        if (!result || result.unknown?.length) return false;
        if (!result.more) return true;
        if (sameChanges(ref.current.changes, held)) return false;
      }
      rerun.current = true;
    } catch (failure) {
      // The next pass carries on from the saved cursor.
      if (light) throw failure;
    }
  }
  /**
   * Revalidates queued personal labor visit links in bounded sequential batches after `/changes` (#1114).
   * Waits for fresh `labor_links_available`, avoids repeats and active paging, retains stale grant floors
   * via `commit`, and keeps queued work on any failure (including 409/503) for a later bootstrap.
   */
  async function refreshLaborLinks() {
    if (typeof api.refreshLaborLinks !== "function") return;
    const capturedOwner = ownerRef.current;
    if (!capturedOwner) return;
    const lease = api.lease();
    const attemptedIds = new Set<string>();
    const canCommit = () =>
      current() &&
      !closing.current &&
      !deleting.current &&
      !reauthenticating.current &&
      ownerRef.current === capturedOwner &&
      api.lease() === lease;
    for (let step = 0; step < LABOR_LINK_REFRESH_MAX_BATCHES_PER_PASS; step++) {
      if (!canCommit() || !onlineRef.current || AppState.currentState === "background") return;
      const currentState = ref.current;
      const boot = currentState.bootstrap;
      if (
        !boot ||
        boot.active === false ||
        !spacesLive(boot) ||
        boot.labor_links_available !== true ||
        (typeof api.laborLinksAvailable === "function" && !api.laborLinksAvailable()) ||
        currentState.changes?.more ||
        (currentState.changes?.resync?.length ?? 0) > 0
      ) {
        return;
      }
      const batch = nextLaborLinkRefreshBatch(currentState, capturedOwner, {
        limit: LABOR_LINK_REFRESH_BATCH_SIZE,
        excludeIds: attemptedIds,
      });
      if (!batch) return;
      for (const id of batch.recordIds) attemptedIds.add(id);
      let reply;
      try {
        reply = await api.refreshLaborLinks(batch.recordIds, batch.personalGeneration);
      } catch {
        return;
      }
      if (!canCommit()) return;
      let applied: ApplyLaborLinkRefreshResult | undefined;
      try {
        await commit((s) => {
          if (!canCommit()) return s;
          applied = applyLaborLinkRefreshReply(s, batch, reply, capturedOwner);
          return applied.state;
        }, lease);
      } catch {
        return;
      }
      if (!applied) return;
      const progressed = applied.appliedIds.length > 0 || applied.clearedIds.length > 0;
      if (progressed && current()) setChangeTick((tick) => tick + 1);
      if (applied.stale || !progressed || !applied.remainingIds.length) return;
    }
  }
  /**
   * "Still delete?" deletes whose row `/changes` said left its space. That says the same for a deletion as for a move, so
   * the row is read again: gone, and the delete is done; still there, wherever it lives now, and she's still asked. One
   * that can't be read just now is read again on the next pass.
   */
  async function recheckDeletes() {
    for (const change of ref.current.outbox) {
      if (change.type !== "delete" || !change.recheck || !askingAgain(change)) continue;
      const before = ref.current.bootstrap?.spaces;
      let server: BabyRecord | null;
      try { server = await readRow(change.record.id); } catch { continue; }
      if (!current() || reauthenticating.current) return;
      // A purge while this read was out can't be undone by its answer (`withRereadRow`).
      await commit((s) => (s.outbox.some((m) => m.id === change.id && askingAgain(m)) ? withRereadRow(s, change.id, server, before) : s));
      if (current()) setChangeTick((tick) => tick + 1);
    }
  }
  /** A row as the API has it now, or null once it's gone. Anything else it says goes to the caller, as the change's own failure. */
  const readRow = (id: string) => api.record(id).catch((failure) => {
    if (failure instanceof ApiError && !failure.local && !(failure instanceof MovedError) && failure.status === 404) return null;
    throw failure;
  });
  function readyCare(boot: Bootstrap, tried?: Set<string>) {
    const state = ref.current;
    return state.outbox.find((m) => !tried?.has(m.id) && !leaveSending(m) && quickCare(m) &&
      m.generation === generationOf(boot, m.space_id) && !m.conflict && !m.error && !m.localOnly && !heldUntil(m) &&
      !waitingForEarlier(state.outbox, m) && !waitingForImport(state.imports, m));
  }
  function leaveSending(m: Mutation) {
    const entry = leavingFeeds.current.get(m.id);
    return m.type === "feed_action" && entry?.api === api && entry.lease === api.lease() && !!leavingSend.current;
  }
  function currentLeavingFeeds(lease = api.lease()) {
    const entries = leavingFeeds.current;
    for (const [id, entry] of entries)
      if (entry.api !== api || entry.lease !== lease) entries.delete(id);
    return [...entries.values()];
  }
  async function sendLeavingFeeds(releaseHolds: (state: DeviceState) => DeviceState, stillLeaving: () => boolean) {
    const lease = api.lease();
    const acknowledged = new Set(currentLeavingFeeds(lease).filter(entry => entry.outcome?.record).map(entry => entry.mutation.id));
    const tried = new Set<string>();
    while (stillLeaving() && keeps() && !reauthenticating.current && !offlineRef.current && onlineRef.current && api.lease() === lease) {
      const state = releaseHolds(ref.current);
      // Successful POSTs unblock the next tap on the same feed even while the vault can't save either answer.
      const outbox = state.outbox.filter(m => !acknowledged.has(m.id));
      const ready = outbox.filter((m): m is FeedMutation => {
        const previous = leavingFeeds.current.get(m.id);
        return m.type === "feed_action" && !tried.has(m.id) && !removing.current.has(m.id) &&
          (!previous || (!!previous.outcome && !previous.outcome.moved)) &&
          m.generation === generationOf(state.bootstrap, m.space_id) &&
          !m.conflict && !m.error && !m.localOnly && !m.left_space && !heldUntil(m) &&
          !waitingForEarlier(outbox, m) && !waitingForImport(state.imports, m);
      });
      if (!ready.length) return;
      await Promise.all(ready.map(async mutation => {
        if (!stillLeaving() || removing.current.has(mutation.id)) return;
        tried.add(mutation.id);
        const entry: LeavingFeed = { api, lease, mutation };
        leavingFeeds.current.set(mutation.id, entry);
        let outcome: LeavingFeed["outcome"];
        try {
          outcome = { record: await api.feedAction(mutation.record_id, mutation.action, fenceOf(mutation)) };
          acknowledged.add(mutation.id);
        } catch (failure) {
          outcome = failure instanceof MovedError ? { moved: failure } : {};
        }
        if (leavingFeeds.current.get(mutation.id) === entry) leavingFeeds.current.set(mutation.id, { ...entry, outcome });
      }));
    }
  }
  function sync() {
    return pass(false);
  }
  /** Whether a light pull has anything to ask: the same stops as a pass, and only once families are live. */
  function pullReady() {
    return !deleting.current && !closing.current && !reauthenticating.current && !initializing.current && !offlineRef.current &&
      !needsSignIn && current() && onlineRef.current && pullsFor(ref.current.bootstrap);
  }
  async function withLeaveBackgroundTask<T>(work: () => Promise<T>) {
    const widget = care.current;
    const background = await widget.beginLeaveBackgroundTask();
    try { return await work(); }
    finally { await widget.endLeaveBackgroundTask(background); }
  }
  /** Run a pass queued during another pass or pull, renewing the iOS assertion if it was queued on leave. */
  function runAgain() {
    if (!rerun.current || !alive.current) return;
    const leaving = rerunLeaving.current, generation = leaveGeneration.current;
    rerun.current = false;
    rerunLeaving.current = false;
    if (leaving) void withLeaveBackgroundTask(() => funcs.current.pass(leaveGeneration.current === generation));
    else void funcs.current.pass(false);
  }
  /** One pass. `leavingNow`: the app is going to the background with held changes just released, so it runs anyway. */
  async function pass(leavingNow: boolean) {
    // A change queued mid-sync (for example Undo right after a quick log) runs on the next pass. So does one asked for
    // while a light pull is out (lib/change-pull.ts): the pull's end runs it.
    const pulling = !!puller.current?.pulling();
    if (busy.current || pulling) {
      rerun.current = true;
      if (leavingNow) rerunLeaving.current = true;
    }
    if (
      deleting.current ||
      closing.current ||
      reauthenticating.current ||
      initializing.current ||
      busy.current ||
      pulling ||
      offlineRef.current ||
      !current() ||
      !onlineRef.current ||
      (AppState.currentState === "background" && !leavingNow)
    )
      return;
    if (!ref.current.bootstrap) {
      await initializer.current();
      return;
    }
    if (ref.current.bootstrap.active === false && !needsSignIn) return;
    busy.current = true;
    passes.current += 1;
    setSyncing(true);
    let restoreAfterSync = false;
    // Set once this pass's bootstrap answered and merged: only then do the widgets learn anything from it.
    let confirmedAt: Date | null = null;
    try {
      if (!leavingSend.current && currentLeavingFeeds().length)
        await commit(s => s);
      // Widget taps the extension still holds go first, every online pass (foreground, back online, the 15-second timer
      // and Sync now), so a tap a 503 released is retried once the service is back, and the rows read below include it.
      await care.current.flush(onlineRef.current, ownerRef.current);
      const latest = await api.bootstrap();
      if (!(await mergeBootstrap(latest))) return;
      confirmedAt = new Date();
      if (alive.current) setError("");
      if (latest.active === false) return;
      if (latest.reminders?.push) {
        void pushDevice.ensure(latest.generation).then((registered) => {
          pushRegistered.current = registered;
          if (registered) void reportRoutines();
        });
        // Once, to know where the switches are. The screen itself asks again each time it's opened.
        if (!ref.current.reminderPrefs) void refreshPrefs();
      }
      restoreAfterSync = true;
      let serverChildren = latest.children;
      // Prioritize ready care inside this pass. A second pass can be blocked by routine reads
      // or iOS suspension. Resume interrupted uploads from the IDs already committed locally.
      const work = careFirst(ref.current.outbox);
      const tried = new Set<string>(), moved = new Set<string>();
      const firstAttempt = () => readyCare(latest, moved.size ? new Set([...tried, ...moved]) : tried);
      const careWaiting = () => firstAttempt() ?? (moved.size ? readyCare(latest, tried) : undefined);
      for (let index = 0; ; index++) {
        // An upload can reject while another worker yields. Check for care that became
        // ready even when the failing album was the last item in the original queue.
        const pending = work[index] ?? careWaiting();
        if (!pending) break;
        const next = ref.current.outbox.find((m) => m.id === pending.id);
        if (!next || tried.has(next.id) || leaveSending(next)) continue;
        if (!current() || reauthenticating.current) return;
        if (!onlineRef.current) break;
        if (next.generation !== generationOf(latest, next.space_id) || next.conflict || next.error || next.localOnly) continue;
        if (next.type === "import" && next.automatic &&
          (!(latest.profile.ai_consent && latest.profile.auto_process_shares) ||
            (next.automatic_epoch ?? 0) !== (latest.profile.auto_process_epoch ?? 0))) {
          // The preceding original-save mutation remains. A later opt-in must
          // not resurrect an automatic provider request that was withdrawn.
          await commit((s) => ({ ...s, outbox: s.outbox.filter((m) => m.id !== next.id) }));
          continue;
        }
        if (heldUntil(next) || waitingForEarlier(ref.current.outbox, next) || waitingForImport(ref.current.imports, next)) continue;
        // New picks and parts that were still inside Undo also respect the
        // account's upload pause once their own hold expires.
        const pause = dailyPhotoRetry.current;
        if (pause?.api === api && pause.until > Date.now() && next.type === "save" && next.record.kind === "journal" &&
            next.record.data.moment && next.files.some(f => !f.uploaded_id && !ref.current.fileUploads?.[f.id])) {
          await commit(s => ({ ...s, outbox: s.outbox.map(m => m.id === next.id && m.type === "save" && !heldUntil(m)
            ? { ...retryLater(m), hold_until: new Date(pause.until).toISOString() } : m) }));
          continue;
        }
        const quick = quickCare(next);
        const priority = quick ? moved.has(next.id) && firstAttempt() : careWaiting();
        if (priority) {
          work.splice(index, 0, priority);
          index--;
          continue;
        }
        tried.add(next.id);
        if (blockedDiaperPhotos(ref.current, next)) {
          await commit(s => ({ ...s, outbox: s.outbox.map(m => m.id === next.id && blockedDiaperPhotos(s, m)
            ? { ...m, error: "Only parents can add diaper photos. You can send the details without photos." } : m) }));
          continue;
        }
        if (visitWriteProblem(ref.current, next)) {
          await commit((s) => ({ ...s, outbox: s.outbox.map((m) => m.id === next.id ? { ...m, error: next.type === "save" ? visitLinkWords(next.record.kind) : visitLinkMessage, conflict: false } : m) }));
          continue;
        }
        const beforeWrite = ref.current.bootstrap?.spaces;
        try {
          let result: BabyRecord | undefined, reread: BabySpace[] | undefined, didReread = false, sentFiles: LocalFile[] = [], yielded = false;
          if (next.type === "event_split") {
            let done: Awaited<ReturnType<typeof api.splitEvent>>;
            try {
              done = await api.splitEvent(next.series.id, { revision: next.series.revision ?? 0, from_start: next.from_start, event: next.event }, fenceOf(next));
            } catch (failure) {
              if (!(failure instanceof ApiError) || failure instanceof MovedError || failure.local || !current() || (failure.status !== 409 && failure.status !== 410)) throw failure;
              // Gone means it landed once and the new event was removed since. Refused means nothing changed: the old dates all stay.
              await commit((s) => ({ ...s, outbox: failure.status === 410 ? s.outbox.filter((m) => m.id !== next.id)
                : s.outbox.map((m) => (m.id === next.id ? { ...m, conflict: true, error: "This event changed somewhere else, so nothing was changed. Discard this and make your change again." } : m)) }));
              continue;
            }
            await commit((s) => ({ ...s, settled: withSettled(s, next.id, settledSplit(next)).settled,
              records: replaceRecord(done.series ? replaceRecord(s.records, done.series) : s.records.filter((r) => r.id !== next.series.id), done.event),
              outbox: s.outbox.filter((m) => m.id !== next.id).map((m) => {
                const moved = done.series ? advancePending(m, next, done.series) : m;
                return advancePending(moved, next, done.event);
              }) }));
            continue;
          } else if (next.type === "delete") {
            // As for a tap: once the request begins the API may have it, and Undo sees this before it can take it back.
            let taken = false;
            await commit((s) => {
              taken = s.outbox.some((m) => m.id === next.id);
              return { ...s, outbox: s.outbox.map((m) => (m.id === next.id && m.type === "delete" ? { ...m, sent: true } : m)) };
            });
            if (!taken) continue;
            try { await api.remove(next.record, fenceOf(next)); }
            catch (failure) {
              if (!(failure instanceof ApiError) || failure.local || failure instanceof MovedError || !current() || ![404, 409].includes(failure.status)) throw failure;
              // Gone already counts as done: a lost response, or the other phone deleted it too. A log the other phone
              // changed shows again with their change, and she's asked where she deleted it whether to still delete it.
              if (failure.status === 409 && (failure.code === "recovery_unavailable" || !undoableDelete(next.record))) throw failure;
              const before = ref.current.bootstrap?.spaces,
                server = failure.status === 404 ? null : await readRow(next.record.id);
              if (!current() || reauthenticating.current) return;
              if (server) {
                await commit((s) => withRereadRow(s, next.id, server, before));
                continue;
              }
            }
          } else if (next.type === "child_birth") {
            const server = serverChildren.find((child) => child.id === next.child_id), step = birthStep(server, next);
            if (step === "gone" || step === "different") {
              await commit((s) => ({ ...s, outbox: s.outbox.map((m) => (m.id !== next.id ? m : { ...m,
                error: step === "gone" ? goneBabyMessage : "Another phone saved a different birth date. Discard this to keep that one." })) }));
              continue;
            }
            let taken = false;
            await commit((s) => {
              taken = s.outbox.some((m) => m.id === next.id);
              return { ...s, outbox: s.outbox.map((m) => (m.id === next.id && m.type === "child_birth" ? { ...m, sent: true } : m)) };
            });
            if (!taken) continue;
            let saved = server!;
            // The date may already be there from the other phone, with her name and time for the baby still to go.
            if (step === "send" || birthExtrasPending(server!, next)) {
              try {
                saved = await api.child({ id: server!.id, birth_date: next.birth_date, revision: server!.revision,
                  ...(next.name ? { name: next.name } : {}),
                  // The hospital's answers go as only the fields that changed; the API merges them field by field (#986).
                  ...(next.details ? { details: next.details as ChildDetails } : {}) }, rowFence(server!, next.generation));
              } catch (failure) {
                if (!(failure instanceof ApiError && !failure.local && failure.status === 409) || !current()) throw failure;
                // Something else on this child moved. The next pass reads it again and sends the date at its new revision.
                await commit((s) => ({ ...s, outbox: s.outbox.map((m) => (m.id === next.id && m.type === "child_birth" ? retryLater(m) : m)) }));
                continue;
              }
              serverChildren = serverChildren.map((child) => (child.id === saved.id ? saved : child));
            }
            await commit((s) => ({ ...s, outbox: s.outbox.filter((m) => m.id !== next.id), bootstrap: s.bootstrap && withSavedChild(s.bootstrap, saved) }));
            continue;
          } else if (next.type === "reminder_prefs") {
            // With the flag off there's nothing to send it to. It waits on this phone, and goes if the flag comes back.
            if (!latest.reminders?.push) continue;
            let taken = false;
            await commit((s) => {
              taken = s.outbox.some((m) => m.id === next.id);
              return { ...s, outbox: s.outbox.map((m) => (m.id === next.id && m.type === "reminder_prefs" ? { ...m, sent: true } : m)) };
            });
            if (!taken) continue;
            const saved = await api.savePushPrefs(next.patch, fenceOf(next));
            await commit((s) => ({ ...s, reminderPrefs: saved, outbox: s.outbox.filter((m) => m.id !== next.id) }));
            continue;
          } else if (next.type === "child_tracking") {
            const server = serverChildren.find((child) => child.id === next.child_id), step = trackingStep(server, next);
            if (step === "gone") {
              await commit((s) => ({ ...s, outbox: s.outbox.map((m) => (m.id === next.id ? { ...m, error: goneBabyMessage } : m)) }));
              continue;
            }
            let taken = false;
            await commit((s) => {
              taken = s.outbox.some((m) => m.id === next.id);
              return { ...s, outbox: s.outbox.map((m) => (m.id === next.id && m.type === "child_tracking" ? { ...m, sent: true } : m)) };
            });
            if (!taken) continue;
            let saved = server!;
            if (step === "send") {
              try {
                saved = await api.child({ id: server!.id, details: { tracking: next.tracking }, revision: server!.revision }, rowFence(server!, next.generation));
              } catch (failure) {
                if (!(failure instanceof ApiError && !failure.local && failure.status === 409) || !current()) throw failure;
                // Something else on this child moved. The next pass reads it again and sends the switch at its new revision.
                await commit((s) => ({ ...s, outbox: s.outbox.map((m) => (m.id === next.id && m.type === "child_tracking" ? retryLater(m) : m)) }));
                continue;
              }
              serverChildren = serverChildren.map((child) => (child.id === saved.id ? saved : child));
            }
            await commit((s) => ({ ...s, outbox: s.outbox.filter((m) => m.id !== next.id), bootstrap: s.bootstrap && withSavedChild(s.bootstrap, saved) }));
            continue;
          } else if (next.type === "feed_action" || next.type === "session_action") {
            // Once the request begins the API may have it, whatever comes back. Undo sees this before it can take it back.
            let taken = false;
            await commit((s) => {
              taken = s.outbox.some((m) => m.id === next.id);
              return { ...s, outbox: s.outbox.map((m) => (m.id === next.id && (m.type === "feed_action" || m.type === "session_action") ? { ...m, sent: true } : m)) };
            });
            if (!taken) continue;
            try {
              result = next.type === "feed_action"
                ? await api.feedAction(next.record_id, next.action, fenceOf(next))
                : await api.sessionAction(next.record_id, next.action, fenceOf(next));
            } catch (failure) {
              // A new end the API refuses outright never will go in: it's dropped like a stale one, and what waits behind it goes on.
              const refusedEnd = next.type === "session_action" && next.action.action === "set_end" && failure instanceof ApiError && !failure.local && failure.status === 422;
              if (failure instanceof MovedError || !(failure instanceof ApiError && !failure.local && (failure.status === 404 || failure.status === 409 || refusedEnd)) || !current()) throw failure;
              // A purge while this read is out can't be undone by its answer (`rereadHeld`).
              const before = ref.current.bootstrap?.spaces;
              let row: BabyRecord | null = null;
              try { row = await api.record(next.record_id); }
              catch (reading) {
                if (!(reading instanceof ApiError && !reading.local && reading.status === 404)) throw reading;
              }
              let outcome = rejectedAction(row, next.action);
              if (outcome === "removed" && spacesLive(latest)) {
                // Not readable isn't the same as gone, and nor is not being on this phone. The tap only goes once the API has said this row was removed.
                await pullChanges();
                // That pull may have ended her time in the family, which holds this as Not sent. It's hers to decide about.
                const held = ref.current.outbox.find((m) => m.id === next.id);
                if (!held || held.left_space) continue;
                if (!removedFrom(ref.current, next.space_id ?? ref.current.bootstrap?.personal_space_id, next.record_id)) outcome = "unresolved";
              }
              if (outcome === "unresolved") {
                // The feed still takes taps, so this was a passing race. It's kept, and asks her if it doesn't clear.
                const tries = (next.attempts ?? 0) + 1;
                await commit((s) => !rereadHeld(s, next.id, row, before) ? s : ({ ...s, records: row ? replaceRecord(s.records, row) : s.records,
                  outbox: s.outbox.map((m) => m.id !== next.id || (m.type !== "feed_action" && m.type !== "session_action") ? m
                    : tries >= unresolvedAttempts ? { ...m, error: stuckTapMessage } : retryLater(m)) }));
                continue;
              }
              await commit((s) => !rereadHeld(s, next.id, row, before) ? s : ({ ...(outcome === "applied" ? s : withNotice(s, rejectedNotice(next, outcome, refusedEnd))),
                settled: withSettled(s, next.id, outcome !== "applied" ? { discarded: true, ...(outcome === "removed" ? { gone: true } : {}) } : row ? { made: producedRevision(next, row) } : {}).settled,
                records: row ? replaceRecord(s.records, row) : s.records.filter((r) => r.id !== next.record_id),
                outbox: s.outbox.filter((m) => m.id !== next.id).map((m) => (row && outcome === "applied" ? advancePending(m, next, row) : m)),
              }));
              continue;
            }
          } else {
            let files = next.files.map((f) => ({
              ...f,
              uploaded_id: f.uploaded_id ?? ref.current.fileUploads?.[f.id],
            }));
            let videoWaiting = false;
            // Two go up at once, so one is sent while the API makes the last one ready. Each is kept as it lands, in the
            // save's own order, so one that failed, or a sync that stopped, sends only what hadn't gone.
            await inTurns(files.filter((file) => !file.uploaded_id), async (file) => {
              // One taken off while an earlier file uploaded isn't sent, so it can't fail the save that holds the others (#996).
              const holds = (s: DeviceState) => s.outbox.some((m) => m.id === next.id && "files" in m && m.files.some((f) => f.id === file.id));
              if (!holds(ref.current)) return;
              // The ones in flight land, and are kept; the rest wait for ready care.
              if (yielded || (!quick && careWaiting())) {
                yielded = true;
                return;
              }
              let uploaded: Awaited<ReturnType<typeof uploadFile>> | undefined;
              try {
                uploaded = multipartVideo(file)
                  ? await withLeaveBackgroundTask(() => advanceVideo(api, file, fenceOf(next), () => current() && holds(ref.current) && !removingVideos.current.has(file.video_upload_id)))
                  : await uploadFile(api, file, fenceOf(next));
              } catch (failure) {
                // Taken off while it failed: its failure isn't the save's, which goes on with the others.
                if (!holds(ref.current)) return;
                if (multipartVideo(file) && failure instanceof ApiError && !failure.local && failure.status === 410) {
                  await cancelVideoParts(file.video_upload_id, true);
                  const id = Crypto.randomUUID();
                  await commit(s => ({ ...s, outbox: s.outbox.map(m => !("files" in m) ? m : {
                    ...m, files: m.files.map(f => f.id === file.id ? { ...f, video_upload_id: id } : f),
                  }) }));
                  throw Error("This video upload expired. Retry to start it again from this phone.");
                }
                throw failure;
              }
              if (!uploaded) { videoWaiting ||= holds(ref.current); return; }
              // Its type is known now, so a concern's new photo still reads as a photo once it's saved.
              if (keeps()) rememberAttachmentType(uploaded.id, file.mime_type);
              // And its hash and library name, so picking it again for the entry it's saved on is caught (#1054). Memory only, cleared with the photos.
              rememberUploadDigest({ api, keeps }, ref.current, uploaded.id, file.sha256, uploadAsset({ api }, ref.current, file.id));
              files = files.map((f) => (f.id === file.id ? { ...f, uploaded_id: uploaded.id } : f));
              // Onto the files the change holds now, so one taken off while it uploaded stays off, and its copy on the
              // server is let go once nothing else on this phone holds it.
              await commit((s) => {
                const after = { ...s, fileUploads: { ...s.fileUploads, [file.id]: uploaded.id },
                  outbox: s.outbox.map((m) => (m.id === next.id && "files" in m ? { ...m, files: m.files.map((f) => (f.id === file.id ? { ...f, uploaded_id: uploaded.id } : f)) } : m)) };
                return holds(s) || uploadedReferences(after).has(uploaded.id) ? after
                  : { ...after, fileReleases: [...new Set([...(after.fileReleases ?? []), uploaded.id])],
                    ...(next.space_id && next.space_id !== s.bootstrap?.personal_space_id ? { fileReleaseFences: { ...after.fileReleaseFences, [uploaded.id]: { generation: next.generation, space_id: next.space_id } } } : {}) };
              });
            }, { busy: (failure) => failure instanceof ApiError && !failure.local && failure.status === 429 && failure.code !== "baby_storage_full" && failure.code !== "baby_video_storage_full" && failure.code !== "baby_daily_files" });
            if (videoWaiting) continue;
            // Check again after the last pair, before starting the album request.
            const waiting = !quick && careWaiting();
            if (yielded || waiting) {
              tried.delete(next.id);
              if (waiting) work.splice(index, 0, waiting);
              index--;
              continue;
            }
            const holding = ref.current.outbox.find((m) => m.id === next.id);
            if (holding && "files" in holding) files = files.filter((f) => holding.files.some((one) => one.id === f.id));
            sentFiles = files;
            const attachment_ids = [
              ...(next.type === "import" ? (next.attachment_ids ?? []) : []),
              ...files.map((f) => f.uploaded_id!).filter(Boolean),
            ];
            if (next.type === "save") {
              const value = { ...next.record, data: await withUploads(next.record, attachment_ids, (id) => api.record(id)) };
              if (next.sleep_end || next.held_create || next.marks_sent || next.photo_removal ||
                  (value.kind === "journal" && isLaborArrivalStep(value.data.birth_step))) {
                // As for a delete: once the request begins the API may have it, and Undo sees this before it can take it back.
                let taken = false;
                await commit((s) => {
                  taken = s.outbox.some((m) => m.id === next.id);
                  // Persist before dispatch. A process exit can lose the
                  // reply without ever reaching the transport error handler.
                  const arrival = value.kind === "journal" && isLaborArrivalStep(value.data.birth_step);
                  return { ...s, outbox: s.outbox.map(m => m.id === next.id && m.type === "save"
                    ? { ...m, sent: true, ...(arrival ? {
                        uncertainArrivalRevision: value.revision ?? 0,
                        uncertainArrivalAttachments: value.data.attachment_ids,
                      } : {}) }
                    : m) };
                });
                if (!taken) continue;
              }
              try {
                result = await api.save(feedEdit(value), fenceOf(next));
              } catch (failure) {
                // Her own visit link (on a note, or her numbers from a visit) is refused by an API from before it, by a family
                // space, and once she's no longer a parent there. Tried once more without it,
                // here only: just if that goes in do this record's queued saves drop it too. Refused again, the first refusal
                // stands. Anything else (no connection, say) goes to the usual recovery with the link still queued.
                // A follow-up's visit, deleted or moved to the other space before it synced, goes the same way.
                const relink = afterBottle(value, ref.current.records);
                const refused = failure instanceof ApiError && !failure.local && !(failure instanceof MovedError),
                  strip = refused && (value.kind === "journal" || herLog(value)) && "own_event_id" in value.data && failure.status === 422 && failure.reason !== "related_space" ? withoutOwnVisit
                    : refused && value.kind === "event" && "from_visit" in value.data && (failure.status === 422 && failure.reason === "related_space" || failure.status === 404) ? withoutFollowedVisit
                    : refused && value.kind === "feeding" && "from_bottle" in value.data && failure.status === 422 && failure.reason === "bottle_link" ? relink
                    : refused && value.kind === "spit_up" && value.data.feed_id && failure.status === 422 && failure.reason === "spit_up_link" ? withoutFeed : undefined;
                const lostFeedLink = strip === relink || strip === withoutFeed;
                const stripQueued = (s: DeviceState) => ({ ...s, outbox: s.outbox.map(m =>
                  strip && m.type === "save" && m.record.id === value.id && (strip !== withoutFeed || m.record.data.feed_id === value.data.feed_id) && (strip !== relink || m.record.data.from_bottle === value.data.from_bottle)
                    ? { ...m, record: strip(m.record) } : m) });
                // Keep the unlinked payload before sending it, so a lost reply retries the same write.
                if (lostFeedLink && current()) await commit(stripQueued);
                const bare = strip && current()
                  ? await api.save(feedEdit(strip(value)), fenceOf(next)).catch((again) => {
                    throw again instanceof ApiError && !again.local && !(again instanceof MovedError) && (again.status === 422 || strip === withoutFollowedVisit && again.status === 404) && !lostFeedLink ? failure : again;
                  }) : undefined;
                if (bare) {
                  result = bare;
                  await commit(stripQueued);
                } else {
                  if (next.sleep_end && failure instanceof ApiError && !failure.local && !(failure instanceof MovedError) && [404, 409].includes(failure.status) && current()) {
                    // Gone means the other phone deleted the sleep while this End was held. A purge while the read was out can't be undone by its answer.
                    const before = ref.current.bootstrap?.spaces,
                      server = failure.status === 404 ? null : await readRow(next.record.id).catch(() => undefined);
                    if (!current() || reauthenticating.current) return;
                    await commit((s) => withEndReread(s, next.id, server, before));
                    // Only an End that isn't waiting goes again in this sync.
                    const again = ref.current.outbox.find((m) => m.id === next.id);
                    if (again && !heldUntil(again)) rerun.current = true;
                    continue;
                  }
                  if (next.record.kind !== "diaper" || !next.record.revision || files.length ||
                      !(failure instanceof ApiError) || failure instanceof MovedError ||
                      failure.local || failure.reason || failure.status !== 409 || !current() || reauthenticating.current) throw failure;
                  reread = ref.current.bootstrap?.spaces;
                  didReread = true;
                  const saved = await api.record(value.id).catch(() => undefined);
                  if (!current() || reauthenticating.current) return;
                  if (!saved || !matchesDiaperEdit(next, saved)) throw failure;
                  result = saved;
                }
              }
              // Chosen on the share sheet. A category that's gone, full or in another space leaves the post unfiled in Saved.
              if (next.file_into) {
                const filed = await changeCategory(api, next.file_into, [result.id], next.generation).catch(() => undefined);
                if (filed) await commit((s) => ({ ...s, records: replaceRecord(s.records, filed.record) }));
              }
            } else {
              // Persist before the request: a lost admission response can replay
              // an already-completed job after a relaunch.
              const baseline = next.baseline === undefined
                ? ref.current.records.find(row => row.id === next.record_id) ?? null : next.baseline;
              if (next.baseline === undefined) await commit(s => ({ ...s,
                outbox: s.outbox.map(m => m.id === next.id ? { ...m, baseline } : m),
              }));
              const job = await api.import(
                {
                  id: next.id,
                  ...(next.automatic ? { automatic: true, automatic_epoch: next.automatic_epoch ?? 0 } : {}),
                  record_id: next.record_id,
                  url: next.url,
                  text: next.text,
                  child_id: next.child_id,
                  topics: next.topics,
                  attachment_ids,
                },
                fenceOf(next)
              );
              await commit((s) => ({ ...s, imports: [{ ...job, space_id: job.space_id ?? next.space_id, generation: job.generation ?? next.generation, baseline, automatic: next.automatic, reconciled: false },
                ...s.imports.filter((j) => j.id !== job.id)] }));
            }
          }
          if (next.type === "feed_action" && result) {
            const row = result;
            // A leave send can acknowledge this same tap while this pass is out.
            await commit(s => s.outbox.some(m => m.id === next.id) ? acknowledgeFeedAction(s, next, row) : s);
            continue;
          }
          // A diaper's 409 was settled by reading the row, fenced like any reread (`rereadHeld`).
          // A paper taken off while this save was on its way comes off again (`keepTakenOff`).
          const takenOff = Crypto.randomUUID();
          await commit((before) => { const s = result && next.type === "save" ? keepTakenOff(before, next, sentFiles, result, takenOff) : before; return didReread && !rereadHeld(s, next.id, result, reread) ? s : ({
            ...s,
            ...(result ? acknowledgedBirthDrafts(s, next, result) : {}),
            ...(result ? { settled: withSettled(s, next.id, settledRecord(s, next, result)).settled } : {}),
            ...(!result && next.type === "delete" ? confirmedLaborRemoval(s, next.record, next.space_id) : {}),
            records: result
              ? replaceRecord(s.records, result)
              : next.type === "delete"
                ? s.records.filter((r) => r.id !== next.record.id)
                : s.records,
            outbox: s.outbox.filter((m) => m.id !== next.id).map((m) => (result ? advancePending(m, next, result) : m)),
          }); });
          // A reopened draft may still reference a file. Free the large video copy once the last local edit lets it go.
          for (const file of sentFiles.filter(multipartVideo)) {
            if (!localFileUris(ref.current).has(file.uri)) await removeLocal(ownerRef.current, file.uri).catch(() => undefined);
          }
        } catch (e) {
          if (!current() || reauthenticating.current) return;
          // The phone can lock during a send or the vault write after it. Stop this pass
          // without writing another failure to the locked vault or blocking the next sync.
          // Nor restore routines or start a queued rerun against it: the next foreground or active pass retries.
          // New feeds and timer taps only, as on upgrade (`upgradedState`): both replay by ID. An edit carries a revision the
          // API may already have moved past, and other changes keep the usual failure and Retry while the app is in front.
          // Away from it (leaving, or a background wake) any change stops the same way on locked storage, a protected file
          // included: no failure she'd have to Retry, and the pass on coming back sends it.
          const feed = next.type === "feed_action" || (next.type === "save" && next.record.kind === "feeding" && !next.record.revision);
          if (e instanceof Error && !(e instanceof ApiError) &&
            ((feed && lockedKeychainRead(e.message)) || (AppState.currentState !== "active" && lockedStorage(e)))) {
            restoreAfterSync = false;
            rerun.current = false;
            rerunLeaving.current = false;
            return;
          }
          if (e instanceof ApiError && e.local) break;
          if (e instanceof MovedError && next.type === "save" && next.sleep_end) {
            // A sleep that's moved isn't this End's to finish, as for a 409 that finds it elsewhere (`withEndReread`).
            await commit((s) => ({ ...withoutQueued(s, [next.id]), records: s.records.filter((r) => r.id !== next.record.id) }));
            continue;
          }
          if (e instanceof MovedError) {
            // Retry quick care in this pass when the destination is already known.
            // retargeted bounds repeated moves and preserves the original action ID.
            await commit((s) => { const held = s.outbox.find((m) => m.id === next.id); return held ? retargeted(s, held, e.moved, Crypto.randomUUID) : s; });
            if (quick && e.moved.generation === generationOf(latest, e.moved.space_id)) {
              // Prioritize every first attempt even when an upload yielded mid-pass.
              moved.add(next.id);
              tried.delete(next.id);
            } else rerun.current = true;
            continue;
          }
          const status = e instanceof ApiError ? e.status : -1;
          // A caregiver's change to a parent's own visit, refused for good (Dec 10): it goes, with who can change it. So do
          // the changes built on it, such as an edit to a refused split's new dates, and the uploads nothing else holds.
          // What the page shows goes back to the visit as it is.
          if (status === 403 && e instanceof ApiError && e.reason === "parents_visit" && (next.type === "save" || next.type === "delete" || next.type === "event_split")) {
            await commit((s) => withNotice(withoutChain(s, next), parentsVisitLine(s.bootstrap, next.space_id ?? (next.type === "event_split" ? next.series.space_id : next.record.space_id))));
            continue;
          }
          // The Birth record's own write of a shot or going-home weight that another phone made differently, or she deleted: it stays as it is, with
          // no error (D4). Her own edit to that entry isn't one of these, and goes to review like any other.
          if ((status === 409 || status === 410) && next.type === "save" && next.birth_sync && !next.files.length) {
            await commit((s) => ({ ...s, outbox: s.outbox.filter((m) => m.id !== next.id), ...(status === 410 ? { records: s.records.filter((r) => r.id !== next.record.id) } : {}) }));
            continue;
          }
          // A replayed save whose entry was removed elsewhere. It would refuse every pass, and hold everything behind it. With a file, the upload may be what expired.
          if (status === 410 && next.type === "save" && !next.files.length) {
            await commit((s) => ({ ...s, outbox: s.outbox.filter((m) => m.id !== next.id), records: s.records.filter((r) => r.id !== next.record.id) }));
            continue;
          }
          if (status === 410) {
            await refresh();
            break;
          }
          if (status === 0 || status === 401) {
            noteFailure(e);
            if (status === 401) {
              restoreAfterSync = false;
              return;
            }
            break;
          }
          // The flag went off just now. The API refused it, so it can still take later changes and go when the flag's back.
          if (status === 404 && next.type === "reminder_prefs") {
            await commit((s) => ({ ...s, outbox: s.outbox.map((m) => (m.id === next.id && m.type === "reminder_prefs" ? { ...retryLater(m), sent: false } : m)) }));
            continue;
          }
          if ((next.type === "reminder_prefs" || next.type === "feed_action" || next.type === "session_action" || next.type === "child_birth" || next.type === "child_tracking" || next.type === "event_split" || next.type === "delete" || (next.type === "save" && next.sleep_end) || retriedSave(next)) && shouldRetry(status)) {
            await commit((s) => ({ ...s, outbox: s.outbox.map((m) => (m.id === next.id && m.type !== "import" ? retryLater(m) : m)) }));
            continue;
          }
          // Large photo selections can span the daily file allowance. Keep the
          // same file IDs and resume on a later pass, without blocking care.
          if (status === 429 && !(e instanceof ApiError && (e.code === "baby_storage_full" || e.code === "baby_video_storage_full")) && next.type === "save" && next.record.kind === "journal" && next.record.data.moment && next.files.length) {
            const now = Date.now();
            if (e instanceof ApiError && e.code === "baby_daily_files")
              dailyPhotoRetry.current = { api, until: Date.parse(retryLater(next, now).hold_until!) };
            await commit(s => ({ ...s, outbox: s.outbox.map(m => m.id === next.id && m.type === "save" ? retryLater(m, now) : m) }));
            continue;
          }
          // An edit 404 can come from an unavailable attachment rather than a deleted record.
          // Only mark `gone` and evict the cached row when a follow-up read confirms 404/410.
          let gone = false;
          if (status === 404 && next.type === "save" && !!next.record.revision) {
            try {
              await api.record(next.record.id);
            } catch (reading) {
              if (reading instanceof ApiError && !reading.local && (reading.status === 404 || reading.status === 410)) {
                gone = true;
              }
            }
            if (!current() || reauthenticating.current) return;
          }
          // No server row exists to compare for a refused backfill. Offer Retry with
          // the same guarded create, never the edit-conflict replacement flow.
          const waitingForFeed = e instanceof ApiError && e.code === "feed_running" && next.type === "save" &&
            next.record.kind === "feeding" && next.record.preserve_running_feed && !next.record.revision;
          const goneRecordId = gone && next.type === "save" ? next.record.id : undefined,
            // Nothing changed elsewhere: the API couldn't keep its photos (#1241), so it's a Retry, not a review.
            unkept = e instanceof ApiError && e.code === "recovery_unavailable",
            photoLimit = diaperPhotoLimit(next, status, e instanceof ApiError ? e.code : undefined);
          await commit((s) => {
            if (goneRecordId && (!s.outbox.some((m) => m.id === next.id && m.type === "save" && !m.left_space &&
              m.space_id === next.space_id && m.generation === next.generation) || !heldAsBefore(s, next, beforeWrite))) return s;
            return {
              ...s,
              ...(goneRecordId ? { records: s.records.filter((r) => r.id !== goneRecordId || (r.space_id ?? s.bootstrap?.personal_space_id) !== (next.space_id ?? s.bootstrap?.personal_space_id)) } : {}),
              outbox: s.outbox.map((m) =>
                m.id === next.id && photoLimit ? { ...m, error: photoLimitWords[photoLimit], photo_limit: photoLimit }
                : m.id === next.id ? { ...m, photo_limit: undefined, error: e instanceof ApiError && e.reason === "related_space" && next.type === "save" && visitLinked.includes(next.record.kind) && next.record.data.event_id ? visitLinkWords(next.record.kind) : messageFor(e), conflict: status === 409 && !waitingForFeed && !unkept,
                  // A definite rejection settles only this attempt, never a previous lost reply.
                  ...(status < 500 && next.type === "save" && m.type === "save" && m.uncertainArrivalRevision !== undefined
                    ? { uncertainArrivalRevision: next.uncertainArrivalRevision,
                        uncertainArrivalAttachments: next.uncertainArrivalAttachments } : {}),
                  ...(goneRecordId ? { gone: true } : {}) } : m
              ),
            };
          });
        }
      }
      // Before the releases: one that keeps failing mustn't stop the other phone's changes arriving.
      if (spacesLive(latest)) {
        const pulled = await pullChanges();
        // `/changes` was just asked: the light pull waits its full delay from now instead of asking again straight after.
        puller.current?.rested();
        if (pulled) await refreshLaborLinks();
      }
      await recheckDeletes();
      if (latest.reminders?.push) {
        await sendDismissals(api, commit, () => ref.current);
        await refreshDue(api, commit);
        await refreshUpcoming(api, commit);
      } else if (ref.current.upcomingReminders) {
        // The flag went off: what its copies were for isn't coming.
        await reconcileCopies(ownerRef.current, []);
        await commit((s) => { const { upcomingReminders: _, dueReminders: __, ...rest } = s; return rest; });
      }
      for (const id of ref.current.fileReleases ?? []) {
        if (uploadedReferences(ref.current).has(id)) continue;
        await cancelVideoParts(id);
        const fence = ref.current.fileReleaseFences?.[id];
        // A family she's left, or one begun again, isn't hers to tidy any more: asking would only be refused, every sync.
        if (!fence || generationOf(latest, fence.space_id) === fence.generation) try {
          await api.releaseAttachment(id, fence ?? latest.generation);
        } catch (failure) {
          // It moved with its record, or was retired when someone left. Either way there's nothing here to release. A
          // family's that's refused (access ended, or the family changed since) is the same: never a stop for the pass.
          if (!(failure instanceof ApiError && !failure.local && (failure.status === 404 || failure instanceof MovedError
            || (!!fence && (failure.status === 403 || failure.status === 409))))) throw failure;
        }
        await commit((s) => ({
          ...s,
          fileReleases: (s.fileReleases ?? []).filter((pending) => pending !== id),
          ...(s.fileReleaseFences?.[id] ? { fileReleaseFences: Object.fromEntries(Object.entries(s.fileReleaseFences).filter(([pending]) => pending !== id)) } : {}),
          fileUploads: Object.fromEntries(Object.entries(s.fileUploads).filter(([, uploaded]) => uploaded !== id)),
        }));
      }
      for (const job of [...ref.current.imports])
        if (job.status !== "deferred" && (!importFinished(job.status) || !job.reconciled)) {
          try {
            const fresh = importFinished(job.status) ? job : { ...job, ...await api.job(job.id), baseline: job.baseline, automatic: job.automatic };
            let row: BabyRecord | undefined;
            if (fresh.record_id) {
              try { row = await api.record(fresh.record_id); }
              catch (failure) {
                if (!(failure instanceof ApiError && failure.status === 404)) throw failure;
              }
            }
            // A terminal job and its refreshed source become durable together.
            // A failed fetch leaves the previous polling obligation intact.
            await commit((s) => ({ ...s,
              imports: s.imports.map((j) => (j.id === fresh.id ? { ...fresh, reconciled: importFinished(fresh.status) } : j)),
              records: row ? replaceRecord(s.records, row) : s.records,
              // Held edits use the import's final revision. Rejected edits still need review.
              outbox: row && importFinished(fresh.status)
                ? s.outbox.map(m => m.type === "save" && !m.error && !m.conflict ? advanceAfterImport(m, row!, fresh) : m)
                : s.outbox,
            }));
            if (row && importFinished(fresh.status) && ref.current.outbox.some(m =>
              m.type === "save" && m.record.id === row!.id && !m.error && !m.conflict && !m.localOnly))
              rerun.current = true;
          } catch {
            /* The next foreground attempt retries persisted jobs. */
          }
        }
    } catch (e) {
      // The phone locked under the pass while it was away: a vault write or protected file was refused. Nothing is said
      // or written about it, nothing more runs against the locked storage, and the pass on coming back tries again.
      if (AppState.currentState !== "active" && !(e instanceof ApiError) && lockedStorage(e)) {
        restoreAfterSync = false;
        rerun.current = false;
        rerunLeaving.current = false;
      } else if (current()) noteFailure(e);
    } finally {
      // A failed upload/release must not leave reminders stale on every subsequent sync.
      if (restoreAfterSync && !reauthenticating.current) {
        try {
          await restoreRoutines();
        } catch (e) {
          // Away, a vault the lock keeps shut says nothing: the pass on coming back restores them again. The API's own
          // refusal is said, whatever its words, as the queue's and the pass's own checks do.
          if (current() && !(AppState.currentState !== "active" && !(e instanceof ApiError) && lockedStorage(e))) setError(messageFor(e));
        }
      }
      // Whatever this pass merged, a family lost or a generation moved on included, the widgets follow it. A pass whose
      // bootstrap failed publishes nothing from the cache, and the widget's snapshot ages out instead.
      const canPublishCare = () => current() && !closing.current && !deleting.current && !reauthenticating.current && storageReady.current;
      if (confirmedAt && canPublishCare()) {
        const publish = () => care.current.publish(ref.current, pendingRecords(ref.current), ownerRef.current, canPublishCare, confirmedAt);
        const away = leavingNow || AppState.currentState !== "active";
        if (away || careActivitiesPending.current) {
          // Retire provisional Starts before push registration, while leave-sync still has background time.
          const activities = () => care.current.activities(ref.current, pendingRecords(ref.current), ownerRef.current);
          let completed = await activities();
          if (away && !completed && canPublishCare()) completed = await activities();
          careActivitiesPending.current = !completed;
          if (canPublishCare()) await publish();
        } else void publish();
      }
      busy.current = false;
      if (alive.current) setSyncing(false);
      // Come back for anything still inside its Undo window, not only on the next 15-second pass. Only while the app is in
      // front: away, leaving sends what's held (`release`), and coming back runs a pass anyway.
      const held = ref.current.outbox.map((change) => heldUntil(change)).filter(until => until > 0 && Number.isFinite(until));
      clearTimeout(heldSync.current);
      if (held.length && alive.current && AppState.currentState === "active")
        heldSync.current = setTimeout(() => void funcs.current.sync(), Math.max(0, Math.min(...held) - Date.now()) + 50);
      runAgain();
    }
  }
  /** Inactive can be Control Center. Send ready feed actions then, but keep Undo until the app actually backgrounds. */
  async function release(inactive: boolean) {
    const before = ref.current, boot = before.bootstrap, generation = leaveGeneration.current, lease = api.lease();
    if (!keeps() || reauthenticating.current || offlineRef.current || !onlineRef.current || !boot ||
        boot.active === false || initializing.current) return;
    const stillLeaving = () => leaveGeneration.current === generation && api.lease() === lease && keeps() &&
      !reauthenticating.current && !offlineRef.current && onlineRef.current;
    const releaseHolds = (s: DeviceState) => !inactive && stillLeaving() ? withHeldReleased(s) : s;
    const released = releaseHolds(before);
    if (released === before && !leavingSend.current && !readyCare(boot) && !currentLeavingFeeds(lease).length) return;
    await withLeaveBackgroundTask(async () => {
      // Background can follow inactive while its request is out. It still gets its own chance to send or retry.
      while (leavingSend.current && stillLeaving()) await leavingSend.current;
      if (!stillLeaving()) return;
      if (releaseHolds(ref.current) !== ref.current) heldReleased();
      leavingSend.current = sendLeavingFeeds(releaseHolds, stillLeaving).finally(() => { leavingSend.current = null; });
      await leavingSend.current;
      if (!stillLeaving()) {
        // Foreground sync may have skipped this in-flight POST. Let it now fold in the result.
        if (current() && api.lease() === lease && currentLeavingFeeds(lease).length) await funcs.current.sync();
        return;
      }
      if (releaseHolds(ref.current) !== ref.current || currentLeavingFeeds(lease).length) await commit(releaseHolds);
      if (stillLeaving()) await pass(true);
    });
  }
  const funcs = useRef({ refresh, sync, release, pass, pullChanges, pullReady, runAgain });
  funcs.current = { refresh, sync, release, pass, pullChanges, pullReady, runAgain };
  useLayoutEffect(() => {
    alive.current = true;
    // Another account, or none: no picture, file type or token read as this one is kept for the next.
    // Nor are the words of a voice recording, which live only in memory.
    return () => { alive.current = false; clearPhotoCaches(); clearSearches(); clearStatsChoice(); try { forgetDictationWords(); } catch { /* Not in every build. */ } };
  }, [binding]);
  // What she typed in Journal's search goes with a baby or family this account no longer sees, open or not (#1206).
  useEffect(() => { pruneSearches(api, owner, state.bootstrap, state.changes?.access); }, [api, owner, state.bootstrap, state.changes?.access]);
  useEffect(() => {
    let cancelled = false;
    const initialize = async () => {
      if (initializing.current || !current() || reauthenticating.current) return;
      initializing.current = true;
      try {
        const cleanupKey = storageKey(binding) + ".cleanup";
        const cleaning = await inVault(() => secret.getItemAsync(cleanupKey));
        if (cancelled || !current()) return;
        // Any mark at all, unknownOwner included: a sign-out left half done is finished, never skipped.
        if (cleaning !== null) {
          closing.current = true;
          setReady(false);
          // On its way beside the cleanup, and over before Clerk's sign-out (a moment at most, failures ignored).
          const endingDictation = offlineRef.current ? Promise.resolve() : endDictationSession((signal) => api.endDictationSession(signal));
          // A sign-out that didn't finish: nothing it read stays to show, whatever the rest of the cleanup does.
          clearPhotoCaches(); clearSearches(); clearStatsChoice();
          await wipeDictation();
          await pushDevice.end();
          await revokeShareSession();
          clearPendingShares();
          await care.current.clear();
          await clearReminders(cleaning);
          await clearVideoParts();
          await clearFiles(cleaning);
          await createDeviceVault(secret, "data:" + cleaning + ":" + binding, Crypto.randomUUID).clear();
          await identityVault.clear();
          await endingDictation;
          if (cancelled || !current()) return;
          await clerk.signOut();
          await secret.deleteItemAsync(cleanupKey);
          return;
        }
        let identity: { id: string } | null = null;
        try {
          if (!offlineRef.current) identity = await openingAccount(() => api.identity(), () => !cancelled && current());
        } catch (e) {
          if (e instanceof ApiError && !shouldRetry(e.status)) throw e;
        }
        // Kept for opening offline. A fresh answer that can't be kept is never swapped for an older one kept before.
        if (identity) await inVault(() => identityVault.write(identity!));
        else identity = await inVault(() => identityVault.read<{ id: string }>());
        if (cancelled || !current()) return;
        if (!identity) throw Error("Connect once to open your private Baby account.");
        ownerRef.current = identity.id;
        setOwner(identity.id);
        // Another account's widget state, left by a sign-in as someone else, goes now, offline or not.
        void care.current.adopt(identity.id);
        vault.current = createDeviceVault(secret, "data:" + identity.id + ":" + binding, Crypto.randomUUID);
        const [saved, choice] = await Promise.all([
          openDeviceVault<DeviceState>(vault.current),
          inVault(() => secret.getItemAsync(unitsKey(identity.id))),
        ]);
        if (cancelled || !current()) return;
        storageReady.current = true;
        closing.current = false;
        if (saved) {
          const upgraded = sanitizeFamilyAccess(upgradedState(saved), { currentUserId: ownerRef.current });
          ref.current = upgraded;
          setState(upgraded);
          if (upgraded.pendingFileDeletes?.length) void commit((s) => s).catch(() => undefined);
        }
        // Read alongside the vault, before AccountGate mounts any measurement screens.
        setDisplayUnits(displayChoice(choice));
        setReady(true);
        // Offline there's no token to ask with: what's saved is all there is until sign-in is back.
        if (offlineRef.current) return;
        await openingAccount(() => funcs.current.refresh(true), () => !cancelled && current());
      } catch (e) {
        if (!cancelled) noteFailure(e);
        return;
      } finally {
        initializing.current = false;
      }
      // sync() sends what the extension queued before it reads the rows back.
      await funcs.current.sync();
    };
    initializer.current = initialize;
    void initialize();
    // Between the 15-second passes: `/changes` alone. It never starts while a pass is `busy`, and a pass asked for while it's
    // out waits for it, so the two never overlap. Discarding a queued change isn't held up by it: a pull sends nothing.
    const pulls = changePuller({
      now: Date.now,
      active: () => alive.current && AppState.currentState === "active",
      busy: () => busy.current,
      ready: () => funcs.current.pullReady(),
      pull: (signal) => funcs.current.pullChanges(signal),
      settled: () => funcs.current.runAgain(),
    });
    puller.current = pulls;
    pulls.brisk();
    // The 15-second pass, only while the app is in front. React Native keeps timers in the background, and an overdue one
    // fires into JavaScript on every background wake (a Lock Screen tap, a finished upload), locked or not.
    let timer: ReturnType<typeof setInterval> | undefined;
    const stopTimer = () => { clearInterval(timer); timer = undefined; },
      startTimer = () => {
        stopTimer();
        timer = setInterval(() => {
          if (AppState.currentState === "active") void funcs.current.sync();
        }, 15000);
      };
    if (AppState.currentState === "active") startTimer();
    const app = AppState.addEventListener("change", (status) => {
      if (status === "active") {
        leaveGeneration.current++;
        rerunLeaving.current = false;
        setForeground(n => n + 1);
        // What the network did while she was away is shown now (NetInfo only notes it then).
        setOnline(onlineRef.current);
        startTimer();
        void funcs.current.sync();
        pulls.brisk();
      }
      else {
        // `inactive` too (Control Center, the app switcher, a call): nothing to show it to until she's back.
        stopTimer();
        clearTimeout(heldSync.current);
        pulls.stop();
        if (status === "background" || status === "inactive")
          void funcs.current.release(status === "inactive").catch(() => undefined);
      }
    });
    const net = NetInfo.addEventListener((network) => {
      const on = network.isConnected !== false && network.isInternetReachable !== false;
      if (on && !onlineRef.current) reconnects.current++;
      onlineRef.current = on;
      // Away, the network is only noted: nothing is drawn or synced on a background wake. Coming back does both.
      if (AppState.currentState !== "active") return;
      setOnline(on);
      // Back online: the sync sends the widget taps that waited first.
      if (on) void funcs.current.sync();
    });
    return () => {
      cancelled = true;
      vault.current?.retire();
      identityVault.retire();
      app.remove();
      net();
      stopTimer();
      clearTimeout(heldSync.current);
      pulls.close();
      if (puller.current === pulls) puller.current = null;
    };
  }, [binding]);
  // Sign-in is back for this account: what waited goes now, with a fresh token. A sync pass reads the bootstrap, sends and
  // pulls under `busy`, so nothing it sent is undone by a read that raced it. With nothing saved yet, the opening's read
  // runs first, as an opening (`initializing` holds passes off), and the pass only if it answered.
  const wasOffline = useRef(offline);
  useEffect(() => {
    if (!wasOffline.current || offline) {
      wasOffline.current = offline;
      return;
    }
    wasOffline.current = false;
    if (ref.current.bootstrap) {
      void funcs.current.sync();
      return;
    }
    if (initializing.current) return;
    initializing.current = true;
    void funcs.current.refresh(true).then(() => true, (e) => { noteFailure(e); return false; }).then((answered) => {
      initializing.current = false;
      if (answered) void funcs.current.sync();
    });
  }, [offline]);
  // While open offline, a reload of Clerk (a new provider) waits for what's being saved.
  useEffect(() => offlineAccount?.settles(() => serialized.current.catch(() => undefined)), [offlineAccount]);
  useEffect(() => {
    let cancelled = false;
    const lease = api.lease();
    if (ready && owner && state.bootstrap && !closing.current && state.bootstrap.active !== false)
      void reconcileReminders(owner, state.bootstrap.generation, pendingRecords(state), {
        ...routineReminderScope(state, owner),
        current: () =>
          !cancelled &&
          current() &&
          !closing.current &&
          !deleting.current &&
          ownerRef.current === owner &&
          api.lease() === lease,
      }).then(() => { if (!cancelled) void reportRoutines(); }, () => {
        if (!cancelled && current())
          setError(
            "Your entries are saved, but reminders need another attempt. Open Routines or check notification settings."
          );
      });
    return () => {
      cancelled = true;
    };
  }, [state, owner, ready]);
  // Each family she's a parent of has its parents read with it, so a visit's "Who is it for?" names the other parent from its
  // first draw, from any door and offline later. Read again when her place there changes; kept by family and generation.
  const parentFamilies = familySpaces(state.bootstrap).filter((space) => space.role === "parent").map((space) => `${space.id}:${space.generation}:${space.access_version}`).join();
  useEffect(() => {
    if (!ready || !owner || closing.current || !storageReady.current || !parentFamilies) return;
    for (const family of familySpaces(state.bootstrap).filter((space) => space.role === "parent"))
      void readParents({ api, commit }, family).catch(() => undefined);
  }, [parentFamilies, owner, ready]);
  // This phone's feed Live Activities follow every change to her rows: a feed started, switched or finished here (the
  // queued change is in pendingRecords at once), or a sync that merged another phone's change (M4).
  useEffect(() => {
    if (!ready || !owner || closing.current || deleting.current || !storageReady.current) return;
    void care.current.activities(state, pendingRecords(state), owner);
  }, [state, owner, ready]);
  const offlineNow = !online || (unreachable && !!error);
  useEffect(() => {
    // Off, with nothing kept, is a phone that has never heard of any of this: it doesn't even look.
    if (!ready || !owner || closing.current || (!remindersOn(state.bootstrap) && !state.upcomingReminders)) return;
    void reconcileCopies(owner, remindersOn(state.bootstrap) && state.bootstrap?.active !== false ? wantedCopies(state, offlineNow, new Date()) : []);
  }, [state.upcomingReminders, state.outbox, state.dismissing, state.reminderPrefs, state.bootstrap?.spaces, state.bootstrap?.reminders?.push, offlineNow, owner, ready]);
  useEffect(() => {
    // Never turned on here is nothing to look at. Once one has been, an empty list still clears what's held.
    if (!ready || !owner || closing.current || !state.medicineChecks || !state.bootstrap) return;
    void reconcileMedicineReminders(owner, medicineRemindersFor(state));
  }, [state.medicineChecks, state.records, state.outbox, state.bootstrap, owner, ready]);
  async function clean() {
    // First, while it can still reach the API as this person.
    await pushDevice.end();
    pushRegistered.current = false;
    lastReport.current = "";
    forgetInvite();
    heldAnswers.current = { pass: -1, count: 0 };
    await revokeShareSession();
    clearPendingShares();
    // After her decision about unsent work, which counts widget taps too (careTapCount).
    await care.current.clear();
    await clearReminders(ownerRef.current);
    await clearVideoParts();
    await clearFiles(ownerRef.current);
    await vault.current?.clear();
    await identityVault.clear();
    ref.current = emptyState();
    setState(emptyState());
  }
  async function signOut() {
    closing.current = true;
    puller.current?.stop();
    setReady(false);
    // Before anything that can fail: no picture, file type, token or voice recording of this person outlives her leaving.
    clearPhotoCaches();
    clearSearches(); clearStatsChoice();
    // Not waited on yet: the mark below must not wait for it (iOS ending the app meanwhile would leave her signed in).
    const wiping = wipeDictation();
    // The API ends this sign-in's dictation too, push or no push: sent now, beside the cleanup, while the token works,
    // and over before Clerk's sign-out. It never holds her up past a moment, and a failure or an older API is ignored.
    const endingDictation = offlineRef.current ? Promise.resolve() : endDictationSession((signal) => api.endDictationSession(signal));
    const key = storageKey(binding) + ".cleanup";
    try {
      // The mark that finishes this sign-out at the next open goes first; the recordings are gone before anything else.
      try { await secret.setItemAsync(key, ownerRef.current || unknownOwner); }
      finally { await wiping; }
      if (!current()) return;
      await clean();
      await endingDictation;
      if (!current()) return;
      // Clerk can't hear a sign-out now. This phone has been cleared, and the cleanup mark stays, so the next open that
      // reaches sign-in finishes it (the `cleaning` start-up above).
      if (offlineRef.current) return await offlineAccount?.end();
      await clerk.signOut();
      await secret.deleteItemAsync(key);
    } catch (e) {
      if (current()) setError("Device cleanup or sign-out needs another attempt. Your private space stays closed.");
      throw e;
    } finally {
      // Again, for anything a request already on its way put back while she was leaving.
      clearPhotoCaches();
    }
  }
  async function signInAgain() {
    if (!current() || closing.current || deleting.current || reauthenticating.current) return;
    reauthenticating.current = true;
    puller.current?.stop();
    try {
      // Let a local save already in progress finish before Clerk unmounts this account.
      await serialized.current.catch(() => undefined);
      // Pausing delivery only for account switches needs a device-level handoff:
      // local reminders use the app owner, and push revocation needs the old session or a native delivery stop.
      if (current()) await clerk.signOut();
    } catch {
      reauthenticating.current = false;
      // Still this account: the light pull goes on.
      puller.current?.brisk();
      throw Error("Couldn’t open sign-in. Check your connection and try again. Your saved changes are still on this phone.");
    }
  }
  const visible = useMemo(() => careWidget.visibleFeeds(state, pendingRecords(state), owner), [careWidget, owner, state, foreground, syncing]);
  return (
    <Context.Provider
      value={{
        api,
        owner,
        state,
        records: visible,
        ready,
        units,
        setUnits: async (choice) => {
          if (!keeps() || !ownerRef.current) throw Error("Your account changed.");
          await inVault(() => secret.setItemAsync(unitsKey(ownerRef.current!), choice));
          if (keeps()) setDisplayUnits(choice);
        },
        error,
        needsSignIn,
        syncing,
        online,
        unreachable: (unreachable && !!error) || offline,
        signInUnreachable: offline,
        changeTick,
        refresh,
        refreshProfiles: async () => (await refreshBootstrap()) !== null,
        sync,
        commit,
        latest: () => ref.current,
        pendingWrites: () => serialized.current,
        careStopped: (recordId) => care.current.stopped(recordId),
        bootstrapFresh: () => freshIn.current.api === api && freshIn.current.at === reconnects.current,
        current,
        keeps,
        // None while she signs out or erases, so nothing read then can be kept for a picture.
        getToken: async (options) => {
          if (!keeps() || reauthenticating.current) return null;
          const result = await token.current(options ?? {});
          return keeps() && !reauthenticating.current ? result : null;
        },
        discardQueued: async (id, server, child) => {
          let discardedHeld = false;
          await commit((s) => {
            const removed = s.outbox.find((m) => m.id === id);
            if (busy.current || (removed && leaveSending(removed)))
              throw Error("Wait for the current sync to finish before discarding a queued change.");
            if (!removed) return s;
            discardedHeld = !!removed.left_space;
            const left = withoutChain(s, removed, discardedHeld ? undefined : server);
            if (discardedHeld) return left;
            return removed.type === "child_birth" ? withoutBirth(left, removed, child) : removed.type === "child_tracking" ? withoutTracking(left, removed, child) : left;
          });
          if (!discardedHeld) void funcs.current.sync();
        },
        discardHeld: async (id) => {
          let removed: string[] = [];
          await commit((s) => {
            if (busy.current) throw Error("Wait for the current sync to finish before discarding a draft.");
            const next = withoutHeldDraft(s, id), staying = localFileUris(next);
            removed = [...localFileUris(s)].filter((uri) => !staying.has(uri));
            return next;
          });
          for (const uri of removed) if (!localFileUris(ref.current).has(uri)) await removeLocal(ownerRef.current, uri);
        },
        queue: async (m) => {
          await commit((s) => addMutation(s, m));
          void funcs.current.sync();
          // The other phone may answer it (a feed switched, a diaper logged back): look again every few seconds for a while.
          puller.current?.brisk();
        },
        saveDraft: async (key, draft, valid) => {
          if (valid && !valid()) return;
          const capturedGeneration = state.bootstrap?.generation;
          if (capturedGeneration !== ref.current.bootstrap?.generation || ref.current.bootstrap?.active === false)
            throw Error("This draft belongs to an earlier Baby space.");
          await commit((s) => {
            if (valid && !valid()) return s;
            const drafts = { ...s.drafts };
            if (draft) {
              const placed = stampedDraft(s, s.drafts[key], draft);
              if (!placed) {
                delete drafts[key];
                return queueRemovedUploads(s, { ...s, drafts });
              }
              if (placed.space_id && spacesLive(s.bootstrap) && !s.bootstrap!.spaces!.some((space) => space.id === placed.space_id))
                return queueRemovedUploads(s, holdEditor(s, key, placed, Crypto.randomUUID));
              drafts[key] = placed;
            }
            else delete drafts[key];
            return queueRemovedUploads(s, { ...s, drafts });
          });
          if (!draft) void funcs.current.sync();
        },
        signInAgain,
        signOut,
        erase: async () => {
          const g = ref.current.bootstrap?.generation;
          if (g === undefined) return;
          deleting.current = true;
          setReady(false);
          let removed = false,
            cleaned = false;
          try {
            await revokeShareSession();
            await api.erase(g);
            removed = true;
            // Her photos are gone from the API: none stays in memory to show, whatever the cleanup below does. Nor any recording.
            clearPhotoCaches(); clearSearches(); clearStatsChoice();
            await wipeDictation();
            clearPendingShares();
            // The widgets show none of the erased data, and their token goes with it.
            await care.current.erase();
            await clearReminders(ownerRef.current);
            await clearVideoParts();
            await clearFiles(ownerRef.current);
            await commit(() => emptyState());
            cleaned = true;
          } catch (e) {
            if (removed)
              setError("Your Baby data was erased. Device cleanup needs another attempt. Choose Try again.");
            throw e;
          } finally {
            // Again, for anything a request already on its way put back while it was erased.
            if (removed) { clearPhotoCaches(); clearSearches(); clearStatsChoice(); }
            deleting.current = false;
            setReady(!removed || cleaned);
          }
          await funcs.current.refresh();
        },
        refreshPrefs,
        registerPush: async () => {
          const held = ref.current.bootstrap;
          return held?.reminders?.push && held.active !== false && !closing.current ? pushDevice.ensure(held.generation) : false;
        },
        enroll: async () => {
          const g = ref.current.bootstrap?.generation;
          if (g === undefined) return;
          await api.enroll(g);
          await funcs.current.refresh();
        },
      }}
    >
      {children}
    </Context.Provider>
  );
}

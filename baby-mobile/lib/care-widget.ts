import * as Native from "../modules/hafa-baby-care/src";
import type { PendingCareTap } from "../modules/hafa-baby-care/src";
import { ApiError } from "./api";
import { diaperWords } from "./care-format";
import { careGlance, glanceChild, nextSide } from "./care-glance";
import { feedActivityState, newestFirst, orderActions, runningFeed, withRecordAction } from "./feed-reducer";
import type { BabyRecord, Bootstrap, Child, DeviceState } from "./models";
import { accessConfirmed, holdsSpace } from "./family-access";
import { spacesLive } from "./spaces";
import { dayRange, recordDay } from "./tracker";
import { careStage, type CareStage } from "./timing";
import { currentSession, ownContractions } from "./contractions";
import { storageKey, type SecretStorage } from "./vault";

/**
 * The care widgets' half in the app (design 2b–2d): the snapshot the Lock Screen reads, built from this phone's rows with
 * the same rules as Today, and the care token behind it. The extension sends its own taps; the JS outbox never does.
 */

const day = 24 * 60 * 60_000;
/** A token this close to its end is renewed on the next sync. Clerk sessions last a year now, so sign-in alone won't. */
export const renewalWindow = 7 * day;
/** A role or a flag that refused a token is asked again after this, or as soon as the binding changes. */
export const refusalPause = day;
/** After a token that couldn't be issued, written or used, the next try waits this long, doubling up to `backoffMax`. */
export const backoffBase = 60_000;
export const backoffMax = 60 * 60_000;
/** An unchanged snapshot is written again after this, so its "as of" stays true without a write every 15-second sync. */
export const republishAfter = 5 * 60_000;
/** How long the app's own sync waits on the flush before it. A send that's still out finishes on its own. */
export const flushWait = 5000;
/** How long sign-out waits for a token request still out, so its revocation comes after the token, not before. */
export const issueWait = 5000;
/** One per phone, kept through sign-outs, as push's is: it's the phone the API binds the token to. */
const installationKey = "hb.care.installation";
/** How long a care token's own revocation may take before sign-out goes on without it. */
export const revokeWait = 15_000;
/** The API's answer to a care token it no longer takes (care_credentials.py `unauthorized`): already of no use. */
const careRefusal = "Reconnect the widget in Håfa Baby";

export interface CareBinding { space_id: string; child_id: string; generation: number }
export interface CareSnapshot {
  as_of: string;
  signed_in: true;
  space_id: string;
  child_id: string;
  generation: number;
  time_zone: string;
  today_start: string;
  next_midnight: string;
  last_feed: { record_id: string; at: string; method: string | null; side: string | null; duration_minutes: number | null } | null;
  next_side: "left" | "right" | null;
  today: { feeds: number; total: number; wet: number; dirty: number; diapers: { at: string; type: string | null }[] };
  running: {
    record_id: string; kind: "feeding" | "sleep"; started_at: string; mine: boolean;
    paused?: boolean;
    segments?: { side: string; started_at: string; ended_at: string | null }[]; current_side?: string;
  }[];
  show_child_name: boolean;
  child_label: string;
  /** When this sync's bootstrap confirmed she still has access. The widgets show only "Open Håfa Baby" a day after it. */
  access_confirmed_at: string;
  /** #938: the widget follows the stage. Only "born" shows care and logs diapers or feeds. */
  stage: CareStage;
  /** While expecting: the due date, and the week, day and days to go on the profile's calendar today. */
  pregnancy: { due_date: string; week: number; day: number; days_to_go: number } | null;
  /** While expecting: the contraction session still going (how many, and when the last began), or null. */
  contractions: { count: number; last_at: string } | null;
}
export interface IssuedCareToken { credential_id: string; token: string; space_id: string; child_id: string; generation: number; expires_at: string }
interface Saved {
  token?: CareBinding & { credential_id: string; expires_at: string };
  refused?: CareBinding & { retry_after: string };
  /** Tokens that failed in a row for this binding and account, and when the next may be asked for. */
  failed?: CareBinding & { owner: string; attempts: number; retry_after: string };
}
type CareNative = Pick<typeof Native, "nativeCareAvailable" | "careSessionState" | "configureCareSession" | "publishCareSnapshot"
  | "pendingCareTaps" | "flushCareTaps" | "purgeCareSpace" | "dropCareSession" | "discardCareTaps" | "clearCareSession" | "evictForeignCare"
  | "feedChanges" | "reconcileFeedActivities" | "registerFeedCards" | "feedStoppedOutsideApp">;

const sameBinding = (a?: Partial<CareBinding> | null, b?: Partial<CareBinding> | null) =>
  !!a && !!b && a.space_id === b.space_id && a.child_id === b.child_id && a.generation === b.generation;

type ActivityState = Pick<DeviceState, "bootstrap" | "selectedChild"> & Partial<Pick<DeviceState, "records" | "outbox">>;

/** The baby the widget shows, Today's, in the space and generation its token is bound to. Null with nothing to show. */
export function careBinding(state: ActivityState): CareBinding | null {
  const bootstrap = state.bootstrap, child = glanceChild(state);
  if (!bootstrap || bootstrap.active === false || !spacesLive(bootstrap) || !child) return null;
  const space = bootstrap.spaces!.find((one) => one.id === (child.space_id ?? bootstrap.personal_space_id));
  return space ? { space_id: space.id, child_id: child.id, generation: space.generation } : null;
}

/**
 * Whether this phone may still hold a space's widget data and taps, by the same rule as sanitizeFamilyAccess
 * (#920/#923): her account active, and the space held (`holdsSpace`). A token is bound to its space's generation, so a
 * listed space at another generation is over too, the personal one included. Only asked once `accessConfirmed`.
 */
export const careSpaceLive = (bootstrap: Pick<Bootstrap, "active" | "spaces" | "personal_space_id">, space: string, generation: number) => {
  if (bootstrap.active === false || !holdsSpace(bootstrap, space, generation)) return false;
  const listed = bootstrap.spaces?.find((one) => one.id === space);
  return !listed || listed.generation === generation;
};

/** The design's snapshot (2c) and nothing more: times, sides and counts, and the first name only with the setting on. */
export function buildCareSnapshot(state: Pick<DeviceState, "bootstrap">, rows: BabyRecord[], binding: CareBinding,
                                  options: { owner: string; now: Date; showChildName: boolean; confirmedAt: Date }): CareSnapshot {
  const bootstrap = state.bootstrap!, zone = bootstrap.profile.timezone, { now } = options,
    child = bootstrap.children.find((one) => one.id === binding.child_id),
    glance = careGlance(rows, binding.child_id, now, zone),
    { from, to } = dayRange(recordDay(now.toISOString(), zone), zone),
    diapers = rows.filter((row) => row.kind === "diaper" && row.child_id === binding.child_id
      && Date.parse(row.occurred_at) >= Date.parse(from) && Date.parse(row.occurred_at) < Date.parse(to)).sort(newestFirst),
    feed = runningFeed(rows, binding.child_id, now),
    // Still queued here is this phone's own.
    mine = (row: BabyRecord) => row.created_by === undefined || row.created_by === options.owner,
    last = glance.lastFeed,
    running: CareSnapshot["running"] = [
      ...glance.openSleeps.map((sleep) => ({ record_id: sleep.id, kind: "sleep" as const, started_at: sleep.occurred_at, mine: mine(sleep) })),
      ...(feed ? [{
        record_id: feed.record.id, kind: "feeding" as const, started_at: feed.started_at, mine: mine(feed.record),
        segments: feed.segments.slice(-10).map((segment) => ({ side: segment.side, started_at: segment.started_at, ended_at: segment.ended_at ?? null })),
        ...(feed.paused ? { paused: true } : {}),
        current_side: feed.segments[feed.segments.length - 1].side,
      }] : []),
    ].sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at) || (a.record_id < b.record_id ? 1 : -1)).slice(0, 3);
  return {
    as_of: now.toISOString(),
    signed_in: true,
    ...binding,
    time_zone: zone,
    today_start: from,
    next_midnight: to,
    last_feed: last ? { record_id: last.id, at: last.occurred_at, method: last.data.method ?? null, side: last.data.side ?? null,
      duration_minutes: last.data.duration_minutes ?? null } : null,
    next_side: nextSide(rows, binding.child_id) ?? null,
    today: { feeds: glance.feeds, ...glance.diapers, diapers: diapers.map((row) => ({ at: row.occurred_at, type: row.data.type ?? null })) },
    running,
    show_child_name: options.showChildName,
    child_label: options.showChildName ? child?.name.trim().split(/\s+/)[0] ?? "" : "",
    access_confirmed_at: options.confirmedAt.toISOString(),
    ...stageOf(child, rows, binding.child_id, now, zone),
  };
}

/** The widget's stage, as the API's snapshot says it (care_stage, contraction_session): a removed child is "unknown". */
function stageOf(child: Child | undefined, rows: BabyRecord[], childId: string, now: Date, zone?: string | null) {
  const { stage, pregnancy } = child ? careStage(child, now, zone) : { stage: "unknown" as CareStage, pregnancy: null },
    session = stage === "expecting" ? currentSession(ownContractions(rows, childId), now) : [];
  return { stage, pregnancy, contractions: session.length ? { count: session.length, last_at: session[0].occurred_at } : null };
}

/** How far back the app's feeds are listed as known to it, for a Lock Screen tap it hasn't heard of yet. */
const knownFeedsFor = day;

/**
 * This phone's running feed for the baby the care widget is set up for (`careBinding`), as its Live Activity shows it.
 * Only that baby: the care token, snapshot and Lock Screen taps are bound to one baby, so another baby's card would send
 * its Stop with the wrong token and lose it. Stage 1: another parent's feed never gets one here. A feed still queued here
 * counts as this phone's. Before birth there's none (#938), whatever the rows say. The first name only with the setting
 * on. `known` is every feed of the last day the rows have, running or not, sorted so an unchanged list sends nothing.
 */
export function feedActivities(state: ActivityState, rows: BabyRecord[],
                               options: { owner: string; now: Date; showChildName: boolean }): Native.FeedActivities {
  const bootstrap = state.bootstrap, binding = careBinding(state), { now } = options;
  const known = rows.filter((row) => row.kind === "feeding" && now.getTime() - Date.parse(row.occurred_at) < knownFeedsFor).map((row) => row.id).sort();
  const child = bootstrap?.children.find((one) => one.id === binding?.child_id);
  if (!bootstrap || !binding || !child || careStage(child, now, bootstrap.profile.timezone).stage !== "born") return { feeds: [], known };
  const mine = (row: BabyRecord) => row.created_by === undefined || row.created_by === options.owner;
  const feed = runningFeed(rows, child.id, now);
  if (!feed || !mine(feed.record)) return { feeds: [], known };
  const label = options.showChildName ? child.name.trim().split(/\s+/)[0] ?? "" : "";
  return { feeds: [{ ...feedActivityState(feed, label), ...binding }], known };
}

/**
 * Due with no token, a token for another binding, account or installation (another parent signed in on this phone), one
 * the extension lost or holds a stranger to, or within the renewal window of its end.
 */
export function renewalDue(saved: Saved["token"], binding: CareBinding, session: Native.CareSessionState | null, now: Date,
                           who: { owner: string; installation: string }) {
  if (!saved || !sameBinding(saved, binding)) return true;
  if (!session?.has_token || session.requires_reconnect || !sameBinding(session, binding)) return true;
  if (session.owner !== who.owner || session.installation !== who.installation) return true;
  return Date.parse(saved.expires_at) - now.getTime() <= renewalWindow;
}

/** What the sign-out warning and Sync & recovery count: widget taps the API hasn't confirmed. */
export const careTapCount = (owner: string): number | null => {
  if (!Native.nativeCareAvailable) return 0;
  return Native.pendingCareTaps(owner)?.length ?? null;
};


/** "Diaper · Pee", "Feed started", "Switched sides", "Undo diaper": what a queued widget tap was, without its details. */
export function careTapLabel(tap: Pick<PendingCareTap, "kind" | "body">) {
  const body = tap.body as { kind?: string; data?: { type?: string }; action?: string };
  if (tap.kind === "log") {
    if (body.kind === "feeding") return "Feed started";
    const type = body.data?.type;
    return `Diaper · ${type === "both" || type === "dirty" ? diaperWords[type] : diaperWords.wet}`;
  }
  if (tap.kind === "feed_action") {
    if (body.action === "pause") return "Feed paused";
    if (body.action === "resume") return "Feed resumed";
    return body.action === "switch" ? "Switched sides" : "Feed finished";
  }
  if (tap.kind === "undo") return "Undo diaper";
  return "Timer tap";
}

/**
 * Revokes one care token with the token itself (#936, `DELETE /care/credentials/self`), so it can't touch a token issued
 * since, and works for an account no longer signed in here. "done" when the API revoked it or already refused it;
 * "unsupported" from an API before #936 (no such route, or its Clerk check refusing the care token), where the caller
 * revokes by installation as before; "failed" when it couldn't be asked (offline, or the API erred).
 */
export async function revokeCareToken(apiBase: string, token: string,
                                      transport: (input: string, init?: RequestInit) => Promise<Response> = fetch): Promise<"done" | "unsupported" | "failed"> {
  if (!apiBase) return "failed";
  const abort = new AbortController(), timer = setTimeout(() => abort.abort(), revokeWait);
  try {
    const response = await transport(`${apiBase.replace(/\/$/, "")}/api/v1/baby/care/credentials/self`,
      { method: "DELETE", headers: { Authorization: `Bearer ${token}` }, signal: abort.signal });
    if (response.ok) return "done";
    if (response.status === 401) {
      const detail = await response.json().then((body) => body?.detail, () => undefined);
      return detail === careRefusal ? "done" : "unsupported";
    }
    return [404, 405, 422].includes(response.status) ? "unsupported" : "failed";
  } catch {
    return "failed";
  } finally {
    clearTimeout(timer);
  }
}

export interface CareWidgetEnvironment {
  native?: CareNative;
  secret: SecretStorage;
  /** The account's storage binding: the token record is this account's on this phone. */
  account: string;
  apiBase: string;
  issue: (installation: string, binding: CareBinding) => Promise<IssuedCareToken>;
  /** By installation, as the signed-in account: for an API before #936, and when the phone has no token to present. */
  revoke: (installation: string) => Promise<unknown>;
  /** For `revokeCareToken`; the app's own fetch otherwise. */
  transport?: (input: string, init?: RequestInit) => Promise<Response>;
  uuid: () => string;
  now?: () => Date;
}

export function createCareWidget(env: CareWidgetEnvironment) {
  const native = env.native ?? Native, key = storageKey("care:" + env.account), nameKey = storageKey("care-name:" + env.account),
    clock = () => env.now?.() ?? new Date();
  let chain: Promise<unknown> = Promise.resolve(), retired = false, published = { content: "", at: 0 },
    // The feed activities last sent, so an unchanged list isn't sent again on every state change.
    activitiesSent = "",
    // The Live Activities' own queue, one reconcile at a time: never behind the publish chain, whose token request can
    // take up to 45 s, so a feed started during a renewal gets its card before she locks the phone.
    activityChain: Promise<unknown> = Promise.resolve(),
    // The latest rows `activities` was given, so a card that waited for the session is drawn from them, not from the
    // older rows a slow publish captured (#954).
    latest: { state: ActivityState; rows: BabyRecord[]; owner: string } | null = null,
    // Moved by erase(): a publish that began before it writes nothing after it.
    epoch = 0,
    // A token request still out. Sign-out waits for it, so the revocation is the last thing the API hears.
    issuing: Promise<IssuedCareToken> | null = null,
    // Tokens written so far: a late revocation for an old request is skipped once a newer one has been written.
    configured = 0;
  /** The token's own revocation (#936); by installation only where the API doesn't have it yet. */
  const revokeToken = async (token: string) => {
    if (await revokeCareToken(env.apiBase, token, env.transport) !== "unsupported") return true;
    await env.revoke(await installation()).catch(() => undefined);
    return false;
  };
  const readSaved = async (): Promise<Saved> => {
    try { return JSON.parse((await env.secret.getItemAsync(key)) ?? "{}"); } catch { return {}; }
  };
  const writeSaved = (saved: Saved) => (saved.token || saved.refused || saved.failed ? env.secret.setItemAsync(key, JSON.stringify(saved)) : env.secret.deleteItemAsync(key));
  async function installation() {
    const held = await env.secret.getItemAsync(installationKey);
    if (held) return held;
    const made = env.uuid();
    await env.secret.setItemAsync(installationKey, made);
    return made;
  }

  /**
   * #908 and #920's rule for what this phone holds: a family it's no longer in, or a generation that's over, keeps nothing.
   * Its taps go, and the token and snapshot with them if they were for it. Unknown isn't out: with no spaces listed, nothing
   * goes. Only `owner`'s session and taps are touched, and nothing after this publish stopped being current.
   */
  async function purgeLost(bootstrap: Bootstrap, owner: string, live: () => boolean) {
    const saved = await readSaved();
    // Another account configured, or erase or sign-out happened, while that was read: none of theirs is purged here.
    if (!live()) return false;
    const state = native.careSessionState();
    const session = state?.owner === owner ? state : null, taps = native.pendingCareTaps(owner),
      held = new Map<string, number[]>(), children = new Set(bootstrap.children.map((child) => child.id));
    // The queue couldn't be read: nothing is purged this time, rather than purging on a guess.
    if (taps === null) return false;
    const hold = (space?: string, generation?: number) => {
      if (space && generation !== undefined) held.set(space, [...(held.get(space) ?? []), generation]);
    };
    hold(saved.token?.space_id, saved.token?.generation);
    hold(session?.space_id, session?.generation);
    for (const tap of taps) hold(tap.space_id, tap.generation);
    for (const [space, generations] of held) {
      if (generations.every((generation) => careSpaceLive(bootstrap, space, generation))) continue;
      const live = bootstrap.active === false ? undefined : bootstrap.spaces?.find((one) => one.id === space)?.generation;
      native.purgeCareSpace(space, live, owner);
    }
    // A baby removed from a space that's still here: its taps would be refused, and wait forever otherwise.
    const gone = taps.filter(tap => careSpaceLive(bootstrap, tap.space_id, tap.generation) && !children.has(tap.child_id)).map(tap => tap.id);
    if (gone.length) native.discardCareTaps(gone, owner);
    // The widget's own baby removed: its snapshot and token go, so nothing of that baby stays on the Lock Screen.
    // An erased account has no further sync passes. Drop its owner-fenced session even if
    // status was unreadable and neither saved metadata nor queued taps named its space.
    if ((!state && bootstrap.active === false) ||
        (session?.child_id && careSpaceLive(bootstrap, session.space_id!, session.generation!) && !children.has(session.child_id)))
      native.dropCareSession(owner);
    if (saved.token && (!careSpaceLive(bootstrap, saved.token.space_id, saved.token.generation) || !children.has(saved.token.child_id))) {
      if (!live()) return false;
      // The API revoked it already when the membership ended, the generation moved or the baby went. Saying so again
      // costs nothing.
      await env.revoke(await installation()).catch(() => undefined);
      await writeSaved({});
    }
    return state !== null;
  }

  /**
   * Another account's widget state on this phone (a sign-in as someone else without a sign-out): its session, snapshot,
   * token and taps go before anything else, and its token is revoked with itself (#936), since the API lets the account
   * signed in now revoke only its own. `owner`'s own state is left as it is, so signing back in as the same person keeps
   * everything. False while any of the other account's state couldn't be cleared: then no token is set up for this one
   * (the Keychain holds one token, and writing this account's over theirs would lose it before it's revoked), and the
   * next sync tries again.
   */
  async function adopt(owner: string) {
    if (!native.nativeCareAvailable || retired || !owner) return true;
    let evicted: ReturnType<CareNative["evictForeignCare"]>;
    // A step that failed still hands back a token already off the phone (`failed`); the next adopt tries the rest again.
    try { evicted = native.evictForeignCare(owner); } catch { return false; }
    // An API before #936 can't revoke the other account's token from here: this installation's is revoked as this
    // account, as before, and theirs expires on its own (or with their sign-out or account deletion).
    if (evicted.token) await revokeToken(evicted.token);
    else if (evicted.evicted) await env.revoke(await installation()).catch(() => undefined);
    return !evicted.failed;
  }

  let knownFeedChanges: { owner: string; changes: Native.FeedChange[] } | undefined;
  function readFeedChanges(owner: string, wait = true) {
    const changes = native.feedChanges(owner, wait);
    if (changes !== null) knownFeedChanges = { owner, changes };
    return changes;
  }

  // Display only. Never move native taps into the JS outbox or write them back to the vault.
  function visibleFeeds(state: Pick<DeviceState, "bootstrap">, rows: BabyRecord[], owner: string, incoming?: Native.FeedChange[]) {
    const boot = state.bootstrap;
    if (!native.nativeCareAvailable || retired || !owner || !boot?.active || !rows.some(row => row.kind === "feeding")) return rows;
    const changes = incoming ?? readFeedChanges(owner, false) ?? (knownFeedChanges?.owner === owner ? knownFeedChanges.changes : null);
    if (!changes?.length) return rows;
    return rows.map(row => {
      if (row.kind !== "feeding" || !row.data.actions?.length) return row;
      return changes.reduce((current, change) => {
        // A provisional start has the queue's space but no server generation yet.
        if (change.record_id !== row.id || change.child_id !== row.child_id || change.space_id !== row.space_id ||
          (row.generation !== change.generation && !(row.revision === 0 && row.generation == null)) ||
          !careSpaceLive(boot, change.space_id, change.generation)) return current;
        const { id, at, action, side } = change;
        return withRecordAction(current, { id, at, action, ...(side ? { side } : {}) });
      }, row);
    });
  }

  /**
   * After every change to her rows (a feed started, switched or finished here, or a sync): this phone's feed Live
   * Activities follow (M4). One at a time on their own queue, and taken at the epoch it was asked in: nothing after
   * sign-out or an erase, checked again after each wait, so a late call can't bring one back. A card the system
   * wouldn't start (the app not in front, say) is asked for again on the next call. A card for a baby the native session
   * isn't set up for yet waits; the publish queues another call once it has set the session up.
   */
  function queueActivities(state: ActivityState, rows: BabyRecord[], owner: string) {
    if (!native.nativeCareAvailable || retired || !owner) return Promise.resolve(true);
    const at = epoch, live = () => !retired && epoch === at;
    const next = activityChain.catch(() => undefined).then(async () => {
      if (!live()) return true;
      const showChildName = (await env.secret.getItemAsync(nameKey)) === "on";
      if (!live()) return true;
      // The native queue flushes before the app outbox. Even if nothing on the
      // card changes, publish the transition from provisional to accepted Start.
      const binding = careBinding(state);
      const local = rows.filter((row) => binding && row.kind === "feeding" && row.revision === 0 &&
        row.child_id === binding.child_id && row.data.actions?.some((tap) => tap.action === "start")).map((row) => row.id).sort();
      const changes = readFeedChanges(owner);
      if (changes === null) return false;
      const merged = visibleFeeds(state, rows, owner, changes), now = clock();
      // Only a server row can retire a native receipt. A display merge never acknowledges itself.
      const observed = changes.filter(c => state.records?.some(r => r.id === c.record_id &&
        r.data.actions?.some(a => a.id === c.id))).map(c => c.id);
      const feed = binding && runningFeed(merged, binding.child_id, now);
      const edits = new Set(state.outbox?.flatMap(m => m.type === "feed_action" ? [m.record_id] : []));
      const projections = merged.flatMap(row => {
        if (!binding || row.kind !== "feeding" || row.child_id !== binding.child_id || row.space_id !== binding.space_id ||
          (row.generation !== binding.generation && row.revision !== 0)) return [];
        const included = changes.filter(c => c.record_id === row.id && row.data.actions?.some(a => a.id === c.id)).map(c => c.id);
        if (!included.length && !edits.has(row.id) && !local.includes(row.id)) return [];
        const active = feed && feed.record.id === row.id ? feed : undefined;
        return [{ binding, record_id: row.id, included, latest: orderActions(row.data.actions ?? []).at(-1)?.id,
          pending: edits.has(row.id) || local.includes(row.id), side: active?.segments.at(-1)?.side, paused: !!active?.paused }];
      });
      const desired = { ...feedActivities(state, merged, { owner, now, showChildName }), local, owner, observed, projections };
      const sent = JSON.stringify(desired);
      // A card for a baby the native session isn't set up for yet (the widget moving to another baby, as the publish
      // waits for): its Switch and Stop would be refused, so it waits. A revoked session goes through, so its cards end.
      const card = desired.feeds[0], session = native.careSessionState();
      if (!session) return false;
      const revoked = session.requires_reconnect && !session.has_snapshot;
      if (card && !revoked && !(session.has_token && sameBinding(session, card))) return false;
      // A revoked session ended its cards natively, so its list is never taken as sent: once a renewed token is set up,
      // the same running feed gets its card back (#954).
      if (sent === activitiesSent && !revoked) return true;
      activitiesSent = revoked ? "" : sent;
      const started = await native.reconcileFeedActivities(desired).catch(() => false);
      if (!started && activitiesSent === sent) activitiesSent = "";
      return started;
    });
    activityChain = next;
    return next.catch(() => false);
  }

  async function reconcile(state: DeviceState, rows: BabyRecord[], owner: string, alive: () => boolean, confirmedAt: Date | null, started: number) {
    const live = () => !retired && epoch === started && alive();
    // Before any early return: nothing of another account's survives a sync by this one, however that sync ends. Until it
    // has all gone, nothing of this account's is set up over it.
    if (!live()) return;
    if (!await adopt(owner) || !confirmedAt || !live()) return;
    const bootstrap = state.bootstrap;
    // Unknown is never loss: with no confirmed spaces (#923's rule), nothing is purged, issued or published.
    if (!native.nativeCareAvailable || retired || !bootstrap || !owner || !accessConfirmed(bootstrap)) return;
    if (!await purgeLost(bootstrap, owner, live) || !live()) return;
    // The API answered: a feed card's push token it hasn't taken yet goes again (each card waits its own turn natively),
    // whether or not the card has changed since the last list. After the purge, so a lost family's cards have ended first.
    native.registerFeedCards();
    const binding = careBinding(state);
    if (!binding || !live()) return;
    let session = native.careSessionState();
    if (!session) return;
    // Another baby, in this space or another she still holds: the first one's taps go first, under the token they were
    // queued with. While they can't go, the widget waits rather than stranding them behind another baby's token.
    const previous = session.has_token && session.owner === owner && session.space_id && session.child_id && session.generation !== undefined
      ? { space_id: session.space_id, child_id: session.child_id, generation: session.generation } : null;
    if (previous && !sameBinding(previous, binding) && careSpaceLive(bootstrap, previous.space_id, previous.generation)
      && bootstrap.children.some((child) => child.id === previous.child_id)) {
      const waiting = () => native.pendingCareTaps(owner)?.some(tap => sameBinding(tap, previous));
      const before = waiting();
      if (before === undefined) return;
      if (before) await native.flushCareTaps(owner).catch(() => null);
      if (waiting() !== false || !live()) return;
    }
    const changes = readFeedChanges(owner);
    if (changes === null) return;
    const now = clock(), saved = await readSaved(),
      snapshot = buildCareSnapshot(state, visibleFeeds(state, rows, owner, changes), binding, { owner, now, confirmedAt, showChildName: (await env.secret.getItemAsync(nameKey)) === "on" }),
      phone = await installation(),
      // "As of" and the confirmation move every sync; only a change in what the widget shows writes before republishAfter.
      { as_of: _, access_confirmed_at: __, ...content } = snapshot, contentKey = JSON.stringify(content),
      // A failure streak counts only for this baby and this account; another one starts afresh.
      failed = sameBinding(saved.failed, binding) && saved.failed!.owner === owner ? saved.failed : undefined;
    // Signed out, erased, or another account while those were read: no token is asked for, and nothing is written.
    if (!live()) return;
    const failing = async () => {
      if (!live()) return;
      const attempts = (failed?.attempts ?? 0) + 1,
        wait = Math.min(backoffBase * 2 ** (attempts - 1), backoffMax);
      const current = await readSaved();
      if (!live()) return;
      await writeSaved({ ...current, failed: { ...binding, owner, attempts, retry_after: new Date(now.getTime() + wait).toISOString() } });
    };
    /** `unhealthy`: a token is asked for because the one on this phone isn't working, which counts toward the backoff. */
    const issue = async (unhealthy: boolean) => {
      if (sameBinding(saved.refused, binding) && Date.parse(saved.refused!.retry_after) > now.getTime()) return;
      if (failed && Date.parse(failed.retry_after) > now.getTime()) return;
      let issued: IssuedCareToken;
      try {
        const request = env.issue(phone, binding);
        issuing = request;
        try { issued = await request; } finally { if (issuing === request) issuing = null; }
      } catch (failure) {
        if (!live()) return;
        // This role can't use widgets, or the flag is off: asked again tomorrow, or with a new binding. Offline asks next
        // sync. Anything else the API says (429, 5xx, 400, 422) backs off.
        if (failure instanceof ApiError && !failure.local && [403, 404, 409].includes(failure.status))
          await writeSaved({ ...saved, refused: { ...binding, retry_after: new Date(now.getTime() + refusalPause).toISOString() } });
        else if (failure instanceof ApiError && (failure.local || failure.status === 0)) { /* Offline: asked again next sync, no backoff. */ }
        else await failing();
        return;
      }
      if (!live() || !sameBinding(issued, binding)) return;
      try {
        native.configureCareSession(issued.token, env.apiBase, snapshot, owner, phone);
      } catch {
        await failing();
        return;
      }
      configured++;
      // The session is this baby's now: a card that waited for it goes (a twin switch, a sign-in, a renewal after a 401),
      // drawn from the latest rows (a Start or Done may have come while the token was out), and sent afresh: a card a
      // 401 ended natively comes back even though its list hasn't changed (#954).
      activitiesSent = "";
      if (live()) {
        const now = latest?.owner === owner ? latest : { state, rows, owner };
        void queueActivities(now.state, now.rows, owner);
      }
      // Just written: the same content isn't published again inside republishAfter.
      published = { content: contentKey, at: now.getTime() };
      await writeSaved({ token: { ...binding, credential_id: issued.credential_id, expires_at: issued.expires_at } });
      if (unhealthy) await failing();
    };
    // Read again just before deciding: the flush above may have changed it.
    session = native.careSessionState();
    if (!session) return;
    if (renewalDue(saved.token, binding, session, now, { owner, installation: phone })) {
      // Due though this baby's token is current: the one on this phone isn't usable (another account's, a stranger, refused).
      const unhealthy = !!saved.token && sameBinding(saved.token, binding) && Date.parse(saved.token.expires_at) - now.getTime() > renewalWindow;
      return issue(unhealthy);
    }
    if (!sameBinding(session, binding) || (contentKey === published.content && now.getTime() - published.at < republishAfter)) return;
    if (!live()) return;
    if (native.publishCareSnapshot(snapshot, owner, phone)) {
      published = { content: contentKey, at: now.getTime() };
      // It works: the next failure starts the backoff from the beginning.
      if (saved.failed) {
        const current = await readSaved();
        if (live()) await writeSaved({ ...current, failed: undefined });
      }
    }
    // Refused: the native session isn't this account's, installation's or token's after all. A new token fixes it, at
    // most as often as the backoff allows.
    else return issue(true);
  }

  /**
   * Sign-out and erase share this: the snapshot, taps and token go at once, then the revocation of each token, with
   * itself (#936). A token request still out is waited for (up to `issueWait`) and its token revoked too; one that takes
   * longer is revoked once it answers.
   */
  async function wipe() {
    // Sign-out and erase end the activities natively; the next list is sent afresh.
    activitiesSent = "";
    latest = null;
    knownFeedChanges = undefined;
    const pending = issuing, written = configured;
    let saved: Saved = {}, failure: unknown, held: string | null = null;
    try { saved = await readSaved(); } catch { /* Revoke anyway below: a token may exist. */ }
    // The server revocation runs even if local cleanup fails part-way; the local failure is still reported after it.
    let clearFailed = false;
    try { held = native.clearCareSession(); } catch (error) { failure = error; clearFailed = true; }
    published = { content: "", at: 0 };
    try { await env.secret.deleteItemAsync(key); } catch (error) { failure ??= error; }
    // A token request still out is waited for (up to `issueWait`): nothing was written for it, so its token is revoked
    // too, and on an API before #936 the installation-wide revocation comes after the API issued it. One that fails
    // issued nothing.
    const tokens = held ? [held] : [];
    let answered: Promise<string | null> | null = null;
    if (pending) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      answered = pending.then((issued) => issued.token, () => null);
      const token = await Promise.race([answered, new Promise<undefined>((done) => { timer = setTimeout(() => done(undefined), issueWait); })])
        .finally(() => clearTimeout(timer));
      if (token && token !== held) tokens.push(token);
      if (token !== undefined) answered = null;
    }
    // #936: each token is revoked with itself, so a revocation that lands late can't touch the one the next sign-in gets.
    // On an API before #936 it's by installation instead, once.
    let byInstallation = false;
    for (const token of tokens) if (!byInstallation && !await revokeToken(token)) byInstallation = true;
    // Slower: revoked when it answers, in the publish chain, so on an API before #936 the next token request waits for
    // the installation-wide DELETE, which is skipped if a newer token was written or asked for meanwhile (that renewal
    // rotated the old secret already). A token's own revocation can't touch another token, so it's never skipped.
    const late = answered;
    if (late) chain = chain.catch(() => undefined).then(async () => {
      const token = await late;
      if (!token || await revokeCareToken(env.apiBase, token, env.transport) !== "unsupported") return;
      // Checked when its turn comes, after every publish queued before it.
      if (configured === written && !issuing) await env.revoke(await installation()).catch(() => undefined);
    });
    // A token this phone had but couldn't hand over (the clear failed, or the extension had lost it): by installation, as
    // before #936.
    if ((saved.token || clearFailed) && !held && !byInstallation) await env.revoke(await installation()).catch(() => undefined);
    if (failure) throw failure;
  }

  return {
    beginLeaveBackgroundTask: () => Native.beginLeaveBackgroundTask(),
    endLeaveBackgroundTask: (id: string | null) => Native.endLeaveBackgroundTask(id),
    /**
     * After a sync whose bootstrap succeeded (`confirmedAt`): purge what this phone lost, renew the token if due, and publish
     * the snapshot. One at a time. A sync that couldn't reach the API passes null and changes nothing: not knowing isn't
     * a loss, and a cached state isn't proof of access, so the snapshot ages until the widget says "Open Håfa Baby".
     */
    publish(state: DeviceState, rows: BabyRecord[], owner: string, alive: () => boolean, confirmedAt: Date | null) {
      // Taken now, not when its turn comes: a publish queued before an erase writes nothing after it.
      const at = epoch;
      const next = chain.catch(() => undefined).then(() => reconcile(state, rows, owner, alive, confirmedAt, at));
      chain = next;
      return next.catch(() => undefined);
    },
    /**
     * On becoming active, before the app's own sync, so the synced rows include what the extension sent. Offline, the sync
     * doesn't wait on it at all; the app flushes again when it's back online.
     */
    flush: (online: boolean, owner: string) => {
      // Only the signed-in account's session sends (checked natively under the lock too).
      if (!native.nativeCareAvailable || retired || !online || !owner) return Promise.resolve(null);
      let timer: ReturnType<typeof setTimeout> | undefined;
      return Promise.race([native.flushCareTaps(owner).catch(() => null), new Promise<null>((done) => { timer = setTimeout(() => done(null), flushWait); })])
        .finally(() => clearTimeout(timer));
    },
    visibleFeeds,
    /** After every change to her rows: see `queueActivities`. */
    activities: (state: ActivityState, rows: BabyRecord[], owner: string) => {
      if (native.nativeCareAvailable && !retired && owner) latest = { state, rows, owner };
      return queueActivities(state, rows, owner);
    },
    /**
     * A Stop from the widget or Lock Screen for this feed, queued or just sent: the app's Done and Switch check it. Null
     * when the queue couldn't be read; false without the module or once signed out.
     */
    stopped: (recordId: string): boolean | null => (!native.nativeCareAvailable || retired ? false : native.feedStoppedOutsideApp(recordId)),
    /** As soon as the signed-in account is known (opening, offline too): another account's widget state goes. */
    adopt: (owner: string) => {
      const next = chain.catch(() => undefined).then(() => adopt(owner));
      chain = next;
      return next.catch(() => undefined);
    },
    /**
     * Sign-out, after her decision about unsent work: the snapshot, token and taps go at once, then the revocation. A
     * publish still in flight sees `retired` and writes nothing. A token request still out is waited for (up to
     * `issueWait`) before revoking, so the API never issues a token after it heard the revocation; one that takes longer is
     * revoked again once it answers.
     */
    async clear() {
      retired = true;
      if (!native.nativeCareAvailable) return;
      await wipe();
    },
    /**
     * Erasing her Baby data: the widget's snapshot, taps and token go, and the token is revoked. Unlike sign-out the account
     * stays, so the next sync after she starts again issues a new token. A publish already under way writes nothing.
     */
    async erase() {
      epoch++;
      if (!native.nativeCareAvailable) return;
      await wipe();
    },
    /** M6's Settings row: "Show baby's name on Lock Screen and widgets", off unless she turns it on, per phone. */
    showChildName: async () => (await env.secret.getItemAsync(nameKey)) === "on",
    /**
     * The next `activities` call sends the cards with or without the name (the label is in what it compares). Nothing
     * calls it on its own: M6's Settings row should call `activities` after this.
     */
    setShowChildName: (on: boolean) => (on ? env.secret.setItemAsync(nameKey, "on") : env.secret.deleteItemAsync(nameKey)),
  };
}
export type CareWidget = ReturnType<typeof createCareWidget>;

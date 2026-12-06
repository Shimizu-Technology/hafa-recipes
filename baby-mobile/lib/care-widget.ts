import * as Native from "../modules/hafa-baby-care/src";
import type { PendingCareTap } from "../modules/hafa-baby-care/src";
import { ApiError } from "./api";
import { careGlance, glanceChild, nextSide } from "./care-glance";
import { newestFirst, runningFeed } from "./feed-reducer";
import type { BabyRecord, Bootstrap, DeviceState } from "./models";
import { spacesLive } from "./spaces";
import { dayRange, recordDay } from "./tracker";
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
/** An unchanged snapshot is written again after this, so its "as of" stays true without a write every 15-second sync. */
export const republishAfter = 5 * 60_000;
/** How long the app's own sync waits on the flush before it. A send that's still out finishes on its own. */
export const flushWait = 5000;
/** How long sign-out waits for a token request still out, so its revocation comes after the token, not before. */
export const issueWait = 5000;
/** One per phone, kept through sign-outs, as push's is: it's the phone the API binds the token to. */
const installationKey = "hb.care.installation";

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
    segments?: { side: string; started_at: string; ended_at: string | null }[]; current_side?: string;
  }[];
  show_child_name: boolean;
  child_label: string;
  /** When this sync's bootstrap confirmed she still has access. The widgets show only "Open Håfa Baby" a day after it. */
  access_confirmed_at: string;
}
export interface IssuedCareToken { credential_id: string; token: string; space_id: string; child_id: string; generation: number; expires_at: string }
interface Saved {
  token?: CareBinding & { credential_id: string; expires_at: string };
  refused?: CareBinding & { retry_after: string };
}
type CareNative = Pick<typeof Native, "nativeCareAvailable" | "careSessionState" | "configureCareSession" | "publishCareSnapshot"
  | "pendingCareTaps" | "flushCareTaps" | "purgeCareSpace" | "discardCareTaps" | "clearCareSession">;

const sameBinding = (a?: Partial<CareBinding> | null, b?: Partial<CareBinding> | null) =>
  !!a && !!b && a.space_id === b.space_id && a.child_id === b.child_id && a.generation === b.generation;

/** The baby the widget shows, Today's, in the space and generation its token is bound to. Null with nothing to show. */
export function careBinding(state: Pick<DeviceState, "bootstrap" | "selectedChild">): CareBinding | null {
  const bootstrap = state.bootstrap, child = glanceChild(state);
  if (!bootstrap || bootstrap.active === false || !spacesLive(bootstrap) || !child) return null;
  const space = bootstrap.spaces!.find((one) => one.id === (child.space_id ?? bootstrap.personal_space_id));
  return space ? { space_id: space.id, child_id: child.id, generation: space.generation } : null;
}

/** Whether this phone may still hold a space's widget data and taps: its account active, and that space listed at that generation. */
export const careSpaceLive = (bootstrap: Pick<Bootstrap, "active" | "spaces">, space: string, generation: number) =>
  bootstrap.active !== false && !!bootstrap.spaces?.some((one) => one.id === space && one.generation === generation);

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
  };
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
export const careTapCount = () => (Native.nativeCareAvailable ? Native.pendingCareTaps().length : 0);

/** "Wet diaper", "Feed started", "Switched sides": what a queued widget tap was, without its details. */
export function careTapLabel(tap: Pick<PendingCareTap, "kind" | "body">) {
  const body = tap.body as { kind?: string; data?: { type?: string }; action?: string };
  if (tap.kind === "log") {
    if (body.kind === "feeding") return "Feed started";
    const type = body.data?.type;
    return type === "both" ? "Wet and dirty diaper" : type === "dirty" ? "Dirty diaper" : "Wet diaper";
  }
  if (tap.kind === "feed_action") return body.action === "switch" ? "Switched sides" : "Feed finished";
  return "Timer tap";
}

export interface CareWidgetEnvironment {
  native?: CareNative;
  secret: SecretStorage;
  /** The account's storage binding: the token record is this account's on this phone. */
  account: string;
  apiBase: string;
  issue: (installation: string, binding: CareBinding) => Promise<IssuedCareToken>;
  revoke: (installation: string) => Promise<unknown>;
  uuid: () => string;
  now?: () => Date;
}

export function createCareWidget(env: CareWidgetEnvironment) {
  const native = env.native ?? Native, key = storageKey("care:" + env.account), nameKey = storageKey("care-name:" + env.account),
    clock = () => env.now?.() ?? new Date();
  let chain: Promise<unknown> = Promise.resolve(), retired = false, published = { content: "", at: 0 },
    // A token request still out. Sign-out waits for it, so the revocation is the last thing the API hears.
    issuing: Promise<unknown> | null = null;
  const readSaved = async (): Promise<Saved> => {
    try { return JSON.parse((await env.secret.getItemAsync(key)) ?? "{}"); } catch { return {}; }
  };
  const writeSaved = (saved: Saved) => (saved.token || saved.refused ? env.secret.setItemAsync(key, JSON.stringify(saved)) : env.secret.deleteItemAsync(key));
  async function installation() {
    const held = await env.secret.getItemAsync(installationKey);
    if (held) return held;
    const made = env.uuid();
    await env.secret.setItemAsync(installationKey, made);
    return made;
  }

  /**
   * #908 and #920's rule for what this phone holds: a family it's no longer in, or a generation that's over, keeps nothing.
   * Its taps go, and the token and snapshot with them if they were for it. Unknown isn't out: with no spaces listed, nothing goes.
   */
  async function purgeLost(bootstrap: Bootstrap) {
    const saved = await readSaved(), session = native.careSessionState(), taps = native.pendingCareTaps(),
      held = new Map<string, number[]>();
    const hold = (space?: string, generation?: number) => {
      if (space && generation !== undefined) held.set(space, [...(held.get(space) ?? []), generation]);
    };
    hold(saved.token?.space_id, saved.token?.generation);
    hold(session?.space_id, session?.generation);
    for (const tap of taps) hold(tap.space_id, tap.generation);
    for (const [space, generations] of held) {
      if (generations.every((generation) => careSpaceLive(bootstrap, space, generation))) continue;
      const live = bootstrap.active === false ? undefined : bootstrap.spaces?.find((one) => one.id === space)?.generation;
      native.purgeCareSpace(space, live);
    }
    // A baby removed from a space that's still here: its taps would be refused, and wait forever otherwise.
    const gone = native.pendingCareTaps().filter((tap) => !bootstrap.children.some((child) => child.id === tap.child_id)).map((tap) => tap.id);
    if (gone.length) native.discardCareTaps(gone);
    if (saved.token && !careSpaceLive(bootstrap, saved.token.space_id, saved.token.generation)) {
      // The API revoked it already when the membership ended or the generation moved. Saying so again costs nothing.
      await env.revoke(await installation()).catch(() => undefined);
      await writeSaved({});
    }
  }

  async function reconcile(state: DeviceState, rows: BabyRecord[], owner: string, alive: () => boolean, confirmedAt: Date) {
    const bootstrap = state.bootstrap;
    if (!native.nativeCareAvailable || retired || !bootstrap || !owner || (bootstrap.active !== false && !spacesLive(bootstrap))) return;
    await purgeLost(bootstrap);
    const binding = careBinding(state);
    if (!binding || retired || !alive()) return;
    let session = native.careSessionState();
    // Another baby in the same space: the first one's taps go first, under the token they were queued with.
    if (session?.has_token && session.space_id === binding.space_id && session.generation === binding.generation && session.child_id !== binding.child_id) {
      const waiting = () => native.pendingCareTaps().some((tap) => tap.child_id === session!.child_id && tap.space_id === binding.space_id);
      if (waiting()) await native.flushCareTaps().catch(() => null);
      if (waiting() || retired || !alive()) return;
    }
    const now = clock(), saved = await readSaved(),
      snapshot = buildCareSnapshot(state, rows, binding, { owner, now, confirmedAt, showChildName: (await env.secret.getItemAsync(nameKey)) === "on" }),
      phone = await installation();
    // Signed out while those were read: no token is asked for, and nothing is written.
    if (retired || !alive()) return;
    const issue = async () => {
      if (sameBinding(saved.refused, binding) && Date.parse(saved.refused!.retry_after) > now.getTime()) return;
      let issued: IssuedCareToken;
      try {
        const request = env.issue(phone, binding);
        issuing = request;
        try { issued = await request; } finally { if (issuing === request) issuing = null; }
      } catch (failure) {
        // This role can't use widgets, or the flag is off: asked again tomorrow, or with a new binding. Offline asks next sync.
        if (failure instanceof ApiError && !failure.local && [403, 404, 409].includes(failure.status))
          await writeSaved({ ...saved, refused: { ...binding, retry_after: new Date(now.getTime() + refusalPause).toISOString() } });
        return;
      }
      // Signed out, or the account changed, while the request was out: nothing is written for it.
      if (retired || !alive() || !sameBinding(issued, binding)) return;
      native.configureCareSession(issued.token, env.apiBase, snapshot, owner, phone);
      published = { content: "", at: 0 };
      await writeSaved({ token: { ...binding, credential_id: issued.credential_id, expires_at: issued.expires_at } });
    };
    if (renewalDue(saved.token, binding, session, now, { owner, installation: phone })) return issue();
    session = native.careSessionState();
    // "As of" and the confirmation move every sync; only a change in what the widget shows writes before republishAfter.
    const { as_of: _, access_confirmed_at: __, ...content } = snapshot, key = JSON.stringify(content);
    if (!sameBinding(session, binding) || (key === published.content && now.getTime() - published.at < republishAfter)) return;
    if (retired || !alive()) return;
    if (native.publishCareSnapshot(snapshot, owner, phone)) published = { content: key, at: now.getTime() };
    // Refused: the native session isn't this account's, installation's or token's after all. A new token fixes it.
    else return issue();
  }

  return {
    /**
     * After a sync whose bootstrap succeeded (`confirmedAt`): purge what this phone lost, renew the token if due, and publish
     * the snapshot. One at a time. A sync that couldn't reach the API passes null and changes nothing: not knowing isn't
     * a loss, and a cached state isn't proof of access, so the snapshot ages until the widget says "Open Håfa Baby".
     */
    publish(state: DeviceState, rows: BabyRecord[], owner: string, alive: () => boolean, confirmedAt: Date | null) {
      if (!confirmedAt) return Promise.resolve();
      const next = chain.catch(() => undefined).then(() => reconcile(state, rows, owner, alive, confirmedAt));
      chain = next;
      return next.catch(() => undefined);
    },
    /**
     * On becoming active, before the app's own sync, so the synced rows include what the extension sent. Offline, the sync
     * doesn't wait on it at all; the app flushes again when it's back online.
     */
    flush: (online = true) => {
      if (!native.nativeCareAvailable || retired || !online) return Promise.resolve(null);
      let timer: ReturnType<typeof setTimeout> | undefined;
      return Promise.race([native.flushCareTaps().catch(() => null), new Promise<null>((done) => { timer = setTimeout(() => done(null), flushWait); })])
        .finally(() => clearTimeout(timer));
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
      const pending = issuing, saved = await readSaved(), had = !!saved.token || !!native.careSessionState()?.has_token || !!pending;
      native.clearCareSession();
      await env.secret.deleteItemAsync(key);
      if (!had) return;
      let late = false;
      if (pending) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        late = await Promise.race([pending.then(() => false, () => false), new Promise<boolean>((done) => { timer = setTimeout(() => done(true), issueWait); })])
          .finally(() => clearTimeout(timer));
      }
      const phone = await installation(), revoke = () => env.revoke(phone).catch(() => undefined);
      await revoke();
      if (late) void pending!.then(revoke, revoke);
    },
    /**
     * Erasing her Baby data: the widget's snapshot, taps and token go, and the token is revoked. Unlike sign-out the account
     * stays, so the next sync after she starts again issues a new token.
     */
    async erase() {
      if (!native.nativeCareAvailable) return;
      const saved = await readSaved(), had = !!saved.token || !!native.careSessionState()?.has_token || !!issuing;
      native.clearCareSession();
      published = { content: "", at: 0 };
      await env.secret.deleteItemAsync(key);
      if (had) await env.revoke(await installation()).catch(() => undefined);
    },
    /** M6's Settings row: "Show baby's name on Lock Screen and widgets", off unless she turns it on, per phone. */
    showChildName: async () => (await env.secret.getItemAsync(nameKey)) === "on",
    setShowChildName: (on: boolean) => (on ? env.secret.setItemAsync(nameKey, "on") : env.secret.deleteItemAsync(nameKey)),
  };
}
export type CareWidget = ReturnType<typeof createCareWidget>;

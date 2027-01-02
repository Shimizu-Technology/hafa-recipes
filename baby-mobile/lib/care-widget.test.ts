import { withRecordAction } from "./feed-reducer";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CareSessionState, FeedActivities, FeedChange, PendingCareTap } from "../modules/hafa-baby-care/src";
import { ApiError } from "./api";
import { accessConfirmed } from "./family-access";
import { backoffBase, backoffMax, buildCareSnapshot, careBinding, careSpaceLive, careTapCount, feedActivities, careTapLabel, createCareWidget, renewalDue, renewalWindow, revokeCareToken, type CareBinding, type IssuedCareToken } from "./care-widget";
import { emptyState, type BabyRecord, type Bootstrap, type DeviceState } from "./models";
import { storageKey } from "./vault";

// The module-level native bridge, for careTapCount; each widget below gets its own fake.
const bridge = vi.hoisted(() => ({ available: false, taps: [] as unknown[] | null, owner: "" }));
vi.mock("../modules/hafa-baby-care/src", () => ({
  get nativeCareAvailable() { return bridge.available; },
  pendingCareTaps: (owner: string) => { bridge.owner = owner; return bridge.taps; },
}));

const day = 24 * 60 * 60_000;
const now = new Date("2026-12-06T03:12:00Z"); // 1:12 p.m. on Dec 6 in Guam.
const family = { id: "family", kind: "family" as const, role: "parent" as const, generation: 4, access_version: 1 };
const personal = { id: "personal", kind: "personal" as const, role: "parent" as const, generation: 1, access_version: 1 };

function bootstrap(overrides: Partial<Bootstrap> = {}): Bootstrap {
  return {
    profile: { display_name: "Leon Shimizu", timezone: "Pacific/Guam", ai_consent: false },
    children: [
      { id: "baby", name: "Mia Rose", revision: 1, space_id: "family", generation: 4, birth_date: "2026-11-20" },
      { id: "own", name: "Ollie", revision: 1, space_id: "personal", generation: 1 },
    ],
    generation: 1, ai_available: false, active: true, personal_space_id: "personal", spaces: [personal, family],
    ...overrides,
  };
}
const state = (overrides: Partial<Bootstrap> = {}, selectedChild = "baby"): DeviceState => ({ ...emptyState(), bootstrap: bootstrap(overrides), selectedChild });

function row(id: string, kind: BabyRecord["kind"], occurred_at: string, data: BabyRecord["data"], extra: Partial<BabyRecord> = {}): BabyRecord {
  return { id, kind, title: kind, body: "Private note about her", child_id: "baby", occurred_at, data, revision: 1,
    created_at: occurred_at, updated_at: occurred_at, space_id: "family", generation: 4, created_by: "leon", ...extra };
}
const rows = [
  row("d1", "diaper", "2026-12-06T01:00:00Z", { type: "both", color: "yellow", texture: "seedy", notes: "rash" } as BabyRecord["data"]),
  row("d2", "diaper", "2026-12-05T23:00:00Z", { type: "wet" }),
  // Yesterday in Guam: not today's.
  row("d3", "diaper", "2026-12-05T13:30:00Z", { type: "dirty" }),
  row("f1", "feeding", "2026-12-05T20:00:00Z", { method: "breast", side: "left", duration_minutes: 14, notes: "sleepy",
    actions: [{ id: "a1", action: "start", at: "2026-12-05T20:00:00Z", side: "left" }, { id: "a2", action: "finish", at: "2026-12-05T20:14:00Z" }] } as BabyRecord["data"]),
  row("f2", "feeding", "2026-12-06T03:00:00Z", { method: "breast", side: "right", state: "running",
    actions: [{ id: "b1", action: "start", at: "2026-12-06T03:00:00Z", side: "right" }, { id: "b2", action: "switch", at: "2026-12-06T03:06:00Z", side: "left" }] }, { created_by: "kami" }),
  row("s1", "sleep", "2026-12-06T02:00:00Z", { location: "crib", notes: "fussy" } as BabyRecord["data"], { created_by: "kami" }),
  row("t1", "temperature", "2026-12-06T02:30:00Z", { value: 38.2 } as BabyRecord["data"]),
  row("other", "diaper", "2026-12-06T02:00:00Z", { type: "wet" }, { child_id: "own", space_id: "personal" }),
];
const binding: CareBinding = { space_id: "family", child_id: "baby", generation: 4 };
/** The token a configured session holds in the fake Keychain. */
const heldToken = "hfbc_v1.cred.held";

type FakeTap = PendingCareTap & { owner: string };
/**
 * The App Group as the native store keeps it, in memory, recording the order of what's called. As the Swift store: a
 * configure for another account, or with no session or queue identity left, starts a new queue and drops the old taps;
 * a purge or a dropped session keeps who the queue belongs to; reads and purges are scoped to one account.
 */
function fakeNative(initial: { session?: CareSessionState; taps?: FakeTap[] } = {}) {
  const calls: string[] = [];
  const store = { session: initial.session ?? null as CareSessionState | null, snapshot: null as Record<string, unknown> | null,
    taps: initial.taps ?? [] as FakeTap[], token: initial.session?.has_token ? heldToken : null as string | null,
    queue: null as { owner: string; installation: string } | null,
    // A Keychain token that isn't the session's own: the native store refuses every publish.
    stranger: false,
    // A native store that refuses every publish, however many tokens it's given.
    alwaysRefuse: false,
    // The queue file can't be read, or written.
    unreadable: false, discardFails: false, clearFails: false, evictFails: false as false | "keychain" | "queue" };
  const identity = () => (store.session?.owner ? { owner: store.session.owner, installation: store.session.installation! } : store.queue);
  const native = {
    nativeCareAvailable: true,
    careSessionState: vi.fn((): CareSessionState | null => store.session ?? { has_token: false, requires_reconnect: false, has_snapshot: false }),
    configureCareSession: vi.fn((token: string, _base: string, written: object, owner: string, installation: string) => {
      const snapshot = written as Record<string, unknown>, held = identity();
      calls.push(`configure ${owner}`);
      // Another account or installation, or none left to match: a new session ID, and the old queue's taps go.
      if (!held || held.owner !== owner || held.installation !== installation) store.taps = [];
      store.token = token;
      store.snapshot = snapshot;
      store.stranger = false;
      store.queue = null;
      store.session = { has_token: true, requires_reconnect: false, has_snapshot: true, owner, installation,
        space_id: snapshot.space_id as string, child_id: snapshot.child_id as string, generation: snapshot.generation as number };
    }),
    // As the Swift store: refused unless it's this session's account, installation and own token.
    publishCareSnapshot: vi.fn((snapshot: object, owner: string, installation: string) => {
      if (store.alwaysRefuse || store.stranger || store.session?.owner !== owner || store.session.installation !== installation) return false;
      calls.push("publish");
      store.snapshot = snapshot as Record<string, unknown>;
      return true;
    }),
    pendingCareTaps: vi.fn((owner: string): PendingCareTap[] | null => (store.unreadable ? null : store.taps.filter((tap) => tap.owner === owner))),
    flushCareTaps: vi.fn(async (_owner: string) => { calls.push("flush"); return null; }),
    // As the Swift store: another account's session, queue and taps go; this account's stay.
    feedChanges: vi.fn((_owner: string, _wait?: boolean): FeedChange[] | null => []),
    feedStoppedOutsideApp: vi.fn((recordId: string): boolean | null => recordId === "stopped-on-lock-screen"),
    reconcileFeedActivities: vi.fn(async (desired: FeedActivities) => { calls.push(`activities ${desired.feeds.map((one) => one.record_id).join(",")}`); return true; }),
    registerFeedCards: vi.fn(() => undefined),
    evictForeignCare: vi.fn((owner: string) => {
      let evicted = false, token: string | null = null;
      const held = identity();
      // As the Swift store: another account's state, or a token no session says is anyone's, is foreign.
      if ((held && held.owner !== owner) || (!held && store.token)) {
        token = store.token;
        store.session = null; store.snapshot = null; store.queue = null;
        // A Keychain delete that fails leaves the token where it was.
        if (store.evictFails !== "keychain") store.token = null;
        evicted = true;
      }
      const mine = store.taps.filter((tap) => tap.owner === owner);
      if (mine.length !== store.taps.length) { store.taps = mine; evicted = true; }
      if (evicted) calls.push(`evict for ${owner}`);
      // A Keychain delete that failed keeps the token here; a queue write that failed after it still hands it back.
      if (store.evictFails === "keychain") return { evicted, token: null, failed: true };
      return { evicted, token, failed: store.evictFails === "queue" };
    }),
    purgeCareSpace: vi.fn((space: string, keep: number | undefined, owner: string) => {
      calls.push(`purge ${space} ${keep ?? "-"}`);
      const before = store.taps.length;
      store.taps = store.taps.filter((tap) => tap.owner !== owner || tap.space_id !== space || tap.generation === keep);
      if (identity()?.owner === owner && store.session?.space_id === space && store.session.generation !== keep) {
        store.queue = identity();
        store.session = null; store.snapshot = null; store.token = null;
      }
      return before - store.taps.length;
    }),
    dropCareSession: vi.fn((owner: string) => {
      calls.push("drop");
      if (store.session?.owner !== owner) return;
      store.queue = identity();
      store.session = null; store.snapshot = null; store.token = null;
    }),
    discardCareTaps: vi.fn((ids: string[], owner: string) => {
      if (store.discardFails) throw new Error("The queue couldn't be written");
      calls.push(`discard ${ids.join(",")}`);
      store.taps = store.taps.filter((tap) => !(ids.includes(tap.id) && tap.owner === owner));
      return 0;
    }),
    clearCareSession: vi.fn(() => {
      calls.push("clear");
      const token = store.token;
      store.session = null; store.snapshot = null; store.token = null;
      // Part of it done, then the pending file couldn't be removed.
      if (store.clearFails) throw new Error("The pending file couldn't be removed");
      store.taps = []; store.queue = null;
      return token;
    }),
  };
  return { native, store, calls };
}
const tap = (id: string, space = "family", generation = 4, child = "baby", owner = "leon"): FakeTap => ({ id, kind: "log", body: { kind: "diaper", data: { type: "wet" } },
  created_at: now.toISOString(), attempts: 0, space_id: space, child_id: child, generation, owner });
const issued = (to: CareBinding, expires = new Date(now.getTime() + 30 * day), token = "hfbc_v1.cred.secret"): IssuedCareToken => ({
  credential_id: "cred", token, ...to, expires_at: expires.toISOString() });
/** The API's answers to DELETE /care/credentials/self: revoked, a token it no longer takes, and an API before #936. */
const revokedSelf = () => new Response(null, { status: 204 });
const careRefused = () => Response.json({ detail: "Reconnect the widget in Håfa Baby" }, { status: 401 });
const beforeSelf = () => Response.json({ detail: "Invalid or expired token" }, { status: 401 });

function fixture(native: ReturnType<typeof fakeNative>["native"], options: { issue?: (installation: string, to: CareBinding) => Promise<IssuedCareToken>; clock?: () => Date;
  saved?: Record<string, string>; account?: string; active?: () => boolean; slowName?: () => Promise<void>; slowSaved?: () => Promise<void>;
  answer?: (token: string) => Response | Promise<Response>; deleteFails?: boolean } = {}) {
  const secrets = new Map<string, string>(Object.entries(options.saved ?? {})), calls: string[] = [];
  const issue = vi.fn(options.issue ?? (async (_installation: string, to: CareBinding) => issued(to)));
  const revoke = vi.fn(async () => { calls.push("revoke"); });
  // DELETE /care/credentials/self, logged as "revoke <the token it presented>".
  const transport = vi.fn(async (url: string, init?: RequestInit) => {
    const token = String((init?.headers as Record<string, string>).Authorization).replace(/^Bearer /, "");
    expect([url, init?.method]).toEqual(["https://api.example.test/api/v1/baby/care/credentials/self", "DELETE"]);
    calls.push(`revoke ${token}`);
    return (await options.answer?.(token)) ?? revokedSelf();
  });
  const environment = {
    native, account: options.account ?? "account-a", apiBase: "https://api.example.test", uuid: () => "install-1", issue, revoke, transport,
    now: options.clock ?? (() => now), active: options.active,
    secret: { getItemAsync: async (key: string) => {
      if (options.slowName && key === storageKey("care-name:" + (options.account ?? "account-a"))) await options.slowName();
      if (options.slowSaved && key === storageKey("care:" + (options.account ?? "account-a"))) await options.slowSaved();
      return secrets.get(key) ?? null;
    },
      setItemAsync: async (key: string, value: string) => { secrets.set(key, value); },
      deleteItemAsync: async (key: string) => {
        if (options.deleteFails) throw new Error("SecureStore couldn't delete it");
        secrets.delete(key);
      } },
  };
  return { widget: createCareWidget(environment), secrets, issue, revoke, transport, calls };
}
const tokenKey = storageKey("care:account-a");
const savedFor = (to: CareBinding, expires: Date) => ({ [tokenKey]: JSON.stringify({ token: { ...to, credential_id: "cred", expires_at: expires.toISOString() } }) });
const liveSession = (to: CareBinding, owner = "leon"): CareSessionState => ({ has_token: true, requires_reconnect: false, has_snapshot: true, owner, installation: "install-1", ...to });
const me = { owner: "leon", installation: "install-1" };
const alive = () => true;

describe("the Lock Screen snapshot", () => {
  it("carries only times, sides and counts for the widget's baby, as the API's snapshot does", () => {
    const snapshot = buildCareSnapshot(state(), rows, binding, { owner: "leon", now, confirmedAt: now, showChildName: false });
    expect(snapshot).toEqual({
      as_of: "2026-12-06T03:12:00.000Z", signed_in: true, space_id: "family", child_id: "baby", generation: 4,
      time_zone: "Pacific/Guam", today_start: "2026-12-05T14:00:00.000Z", next_midnight: "2026-12-06T14:00:00.000Z",
      last_feed: { record_id: "f2", at: "2026-12-06T03:00:00Z", method: "breast", side: "right", duration_minutes: null },
      next_side: "left",
      today: { feeds: 2, total: 2, wet: 2, dirty: 1, diapers: [{ at: "2026-12-06T01:00:00Z", type: "both" }, { at: "2026-12-05T23:00:00Z", type: "wet" }] },
      running: [
        { record_id: "f2", kind: "feeding", started_at: "2026-12-06T03:00:00Z", mine: false, current_side: "left",
          segments: [{ side: "right", started_at: "2026-12-06T03:00:00Z", ended_at: "2026-12-06T03:06:00Z" }, { side: "left", started_at: "2026-12-06T03:06:00Z", ended_at: null }] },
        { record_id: "s1", kind: "sleep", started_at: "2026-12-06T02:00:00Z", mine: false },
      ],
      show_child_name: false, child_label: "", access_confirmed_at: "2026-12-06T03:12:00.000Z",
      stage: "born", pregnancy: null, contractions: null,
    });
    const text = JSON.stringify(snapshot);
    for (const word of ["Private note", "yellow", "seedy", "rash", "sleepy", "fussy", "crib", "38.2", "Mia", "Leon", "kami", "Ollie"]) expect(text).not.toContain(word);
  });
  it("names the baby, first name only, once this phone's setting is on", () => {
    expect(buildCareSnapshot(state(), rows, binding, { owner: "leon", now, confirmedAt: now, showChildName: true }).child_label).toBe("Mia");
  });
  it("counts a log still queued here as this phone's own", () => {
    const queued = row("s2", "sleep", "2026-12-06T03:10:00Z", {}, { created_by: undefined });
    expect(buildCareSnapshot(state(), [...rows, queued], binding, { owner: "leon", now, confirmedAt: now, showChildName: false }).running[0]).toMatchObject({ record_id: "s2", mine: true });
  });
  it("is for Today's baby, in that baby's space and generation, and for nothing while it can't be known", () => {
    expect(careBinding(state())).toEqual(binding);
    expect(careBinding(state({}, "own"))).toEqual({ space_id: "personal", child_id: "own", generation: 1 });
    expect(careBinding(state({ spaces: undefined }))).toBeNull();
    expect(careBinding(state({ active: false }))).toBeNull();
  });
  it("labels a queued tap without its details", () => {
    expect(careTapLabel(tap("x"))).toBe("Diaper · Pee");
    expect(careTapLabel({ kind: "log", body: { kind: "diaper", data: { type: "both" } } })).toBe("Diaper · Pee and poo");
    expect(careTapLabel({ kind: "log", body: { kind: "feeding" } })).toBe("Feed started");
    expect(careTapLabel({ kind: "feed_action", body: { action: "switch" } })).toBe("Switched sides");
    // The widget's Undo of a diaper the API already had, waiting to be sent.
    expect(careTapLabel({ kind: "undo", body: {} })).toBe("Undo diaper");
  });
});

describe("an expecting child (#938)", () => {
  const expecting = (due: string | null = "2026-12-10") => state({ children: [
    { id: "baby", name: "Mia Rose", revision: 1, space_id: "family", generation: 4, due_date: due },
    { id: "own", name: "Ollie", revision: 1, space_id: "personal", generation: 1 },
  ] });
  const contraction = (id: string, at: string) => row(id, "contraction", at, {}, { created_by: "leon" });
  it("says the week, day and days to go on the profile's calendar, and no care", () => {
    const snapshot = buildCareSnapshot(expecting(), [], binding, { owner: "leon", now, confirmedAt: now, showChildName: false });
    expect(snapshot).toMatchObject({ stage: "expecting", pregnancy: { due_date: "2026-12-10", week: 39, day: 3, days_to_go: 4 }, contractions: null,
      last_feed: null, today: { total: 0, wet: 0, dirty: 0, diapers: [] }, running: [] });
  });
  it("carries the contraction session still going", () => {
    const rows = [contraction("c1", "2026-12-06T02:47:00Z"), contraction("c2", "2026-12-06T02:57:00Z"), contraction("c3", "2026-12-06T03:07:00Z")];
    expect(buildCareSnapshot(expecting(), rows, binding, { owner: "leon", now, confirmedAt: now, showChildName: false }).contractions)
      .toEqual({ count: 3, last_at: "2026-12-06T03:07:00Z" });
  });
  it("is unknown with no dates, and born from the birth date on", () => {
    expect(buildCareSnapshot(expecting(null), [], binding, { owner: "leon", now, confirmedAt: now, showChildName: false }).stage).toBe("unknown");
    expect(buildCareSnapshot(state(), rows, binding, { owner: "leon", now, confirmedAt: now, showChildName: false }).stage).toBe("born");
  });
  it("binds and publishes for an expecting child, so the widget shows the pregnancy rather than care", async () => {
    expect(careBinding(expecting())).toEqual(binding);
    const { native, store } = fakeNative();
    const { widget, issue } = fixture(native);
    await widget.publish(expecting(), [], "leon", alive, now);
    expect(issue).toHaveBeenCalledWith("install-1", binding);
    expect(store.snapshot).toMatchObject({ stage: "expecting", pregnancy: { week: 39, day: 3, days_to_go: 4 } });
  });
});

describe("the care token's renewal", () => {
  it("is due within 7 days of its end, and not before", () => {
    const session = liveSession(binding), at = (left: number) => ({ ...binding, credential_id: "c", expires_at: new Date(now.getTime() + left).toISOString() });
    expect(renewalWindow).toBe(7 * day);
    expect(renewalDue(at(8 * day), binding, session, now, me)).toBe(false);
    expect(renewalDue(at(7 * day), binding, session, now, me)).toBe(true);
    expect(renewalDue(at(-day), binding, session, now, me)).toBe(true);
  });
  it("is due with no token, a token for another binding, or one the extension lost or had refused", () => {
    const saved = { ...binding, credential_id: "c", expires_at: new Date(now.getTime() + 20 * day).toISOString() };
    expect(renewalDue(undefined, binding, liveSession(binding), now, me)).toBe(true);
    expect(renewalDue({ ...saved, child_id: "other" }, binding, liveSession(binding), now, me)).toBe(true);
    expect(renewalDue(saved, binding, { ...liveSession(binding), has_token: false }, now, me)).toBe(true);
    expect(renewalDue(saved, binding, { ...liveSession(binding), requires_reconnect: true }, now, me)).toBe(true);
    expect(renewalDue(saved, binding, liveSession({ ...binding, generation: 3 }), now, me)).toBe(true);
  });
  it("is due when the native session is another account's or another installation's", () => {
    const saved = { ...binding, credential_id: "c", expires_at: new Date(now.getTime() + 20 * day).toISOString() };
    expect(renewalDue(saved, binding, liveSession(binding), now, me)).toBe(false);
    expect(renewalDue(saved, binding, liveSession(binding, "kami"), now, me)).toBe(true);
    expect(renewalDue(saved, binding, { ...liveSession(binding), installation: "install-2" }, now, me)).toBe(true);
    expect(renewalDue(saved, binding, { ...liveSession(binding), owner: undefined }, now, me)).toBe(true);
  });
  it("gives each parent their own session when they switch on one phone in the same family", async () => {
    const { native, store, calls } = fakeNative();
    const kami = fixture(native, { account: "account-kami" }), leon = fixture(native, { account: "account-leon" });
    await kami.widget.publish(state(), rows, "kami", alive, now);
    await leon.widget.publish(state(), rows, "leon", alive, now);
    expect(store.session).toMatchObject({ owner: "leon" });
    // Kami again, with her saved token still current for the same baby: the session on the phone is Leon's, so she gets her own.
    await kami.widget.publish(state(), rows, "kami", alive, now);
    expect(calls.filter((call) => call.startsWith("configure"))).toEqual(["configure kami", "configure leon", "configure kami"]);
    expect(store.session).toMatchObject({ owner: "kami", installation: "install-1" });
    expect(kami.issue).toHaveBeenCalledTimes(2);
  });
  it("asks for a new token without publishing when the Keychain token isn't the session's (has_token false)", async () => {
    const { native } = fakeNative({ session: { ...liveSession(binding), has_token: false } });
    const { widget, issue } = fixture(native, { saved: savedFor(binding, new Date(now.getTime() + 20 * day)) });
    await widget.publish(state(), rows, "leon", alive, now);
    expect(native.publishCareSnapshot).not.toHaveBeenCalled();
    expect(issue).toHaveBeenCalledWith("install-1", binding);
    expect(native.configureCareSession).toHaveBeenCalledTimes(1);
  });
  it("asks for a new token when the token changes after the state was read and the publish is refused", async () => {
    const { native, store } = fakeNative({ session: liveSession(binding) });
    // sessionState saw the session's own token; by the publish, another one is in the Keychain.
    native.careSessionState.mockImplementation(() => { const read = store.session; store.stranger = true; return read; });
    const { widget, issue } = fixture(native, { saved: savedFor(binding, new Date(now.getTime() + 20 * day)) });
    await widget.publish(state(), rows, "leon", alive, now);
    expect(native.publishCareSnapshot).toHaveBeenCalledTimes(1);
    expect(issue).toHaveBeenCalledWith("install-1", binding);
    expect(native.configureCareSession).toHaveBeenCalledTimes(1);
  });
  it("issues on the first sync, keeps expires_at, and only publishes on later syncs until the window", async () => {
    const { native, store } = fakeNative();
    let clock = now;
    const { widget, issue, secrets } = fixture(native, { clock: () => clock });
    await widget.publish(state(), rows, "leon", alive, now);
    expect(issue).toHaveBeenCalledWith("install-1", binding);
    expect(native.configureCareSession).toHaveBeenCalledWith("hfbc_v1.cred.secret", "https://api.example.test", expect.objectContaining({ child_id: "baby" }), "leon", "install-1");
    expect(JSON.parse(secrets.get(tokenKey)!).token.expires_at).toBe("2027-01-05T03:12:00.000Z");
    clock = new Date(now.getTime() + 22 * day);
    await widget.publish(state(), rows, "leon", alive, now);
    expect(issue).toHaveBeenCalledTimes(1);
    expect(native.publishCareSnapshot).toHaveBeenCalledTimes(1);
    expect(store.snapshot?.as_of).toBe(clock.toISOString());
    clock = new Date(now.getTime() + 23 * day + 1);
    await widget.publish(state(), rows, "leon", alive, now);
    expect(issue).toHaveBeenCalledTimes(2);
  });
  it("writes an unchanged snapshot again only once its \"as of\" would be 5 minutes old", async () => {
    const { native } = fakeNative({ session: liveSession(binding) });
    let clock = now;
    const { widget } = fixture(native, { clock: () => clock, saved: savedFor(binding, new Date(now.getTime() + 20 * day)) });
    // Each sync confirms access at its own time, as context.tsx does; that alone doesn't write.
    await widget.publish(state(), rows, "leon", alive, clock);
    clock = new Date(now.getTime() + 15_000);
    await widget.publish(state(), rows, "leon", alive, clock);
    expect(native.publishCareSnapshot).toHaveBeenCalledTimes(1);
    await widget.publish(state(), [...rows, row("d4", "diaper", "2026-12-06T03:12:00Z", { type: "dirty" })], "leon", alive, clock);
    expect(native.publishCareSnapshot).toHaveBeenCalledTimes(2);
    clock = new Date(now.getTime() + 15_000 + 5 * 60_000);
    await widget.publish(state(), [...rows, row("d4", "diaper", "2026-12-06T03:12:00Z", { type: "dirty" })], "leon", alive, clock);
    expect(native.publishCareSnapshot).toHaveBeenCalledTimes(3);
  });
  it("waits a day after a role or flag refuses a token, and asks at once for a new binding", async () => {
    const { native } = fakeNative();
    let clock = now;
    const { widget, issue } = fixture(native, { clock: () => clock, issue: async () => { throw new ApiError("This role can't use widgets", 403); } });
    await widget.publish(state(), rows, "leon", alive, now);
    await widget.publish(state(), rows, "leon", alive, now);
    expect(issue).toHaveBeenCalledTimes(1);
    await widget.publish(state({}, "own"), rows, "leon", alive, now);
    expect(issue).toHaveBeenCalledTimes(2);
    clock = new Date(now.getTime() + day + 1);
    await widget.publish(state(), rows, "leon", alive, now);
    expect(issue).toHaveBeenCalledTimes(3);
    expect(native.configureCareSession).not.toHaveBeenCalled();
  });
  it("tries again on the next sync when offline", async () => {
    const { native } = fakeNative();
    const { widget, issue } = fixture(native, { issue: async () => { throw new ApiError("offline", 0); } });
    await widget.publish(state(), rows, "leon", alive, now);
    await widget.publish(state(), rows, "leon", alive, now);
    expect(issue).toHaveBeenCalledTimes(2);
  });
});

describe("an offline phone while its token isn't working", () => {
  it("asks again on the next sync instead of backing off", async () => {
    const { native, store } = fakeNative({ session: liveSession(binding) });
    store.alwaysRefuse = true;
    const { widget, issue, secrets } = fixture(native, { saved: savedFor(binding, new Date(now.getTime() + 20 * day)), issue: async () => { throw new ApiError("offline", 0); } });
    await widget.publish(state(), rows, "leon", alive, now);
    await widget.publish(state(), [...rows, row("x", "diaper", "2026-12-06T03:11:40Z", { type: "wet" })], "leon", alive, now);
    expect(issue).toHaveBeenCalledTimes(2);
    expect(JSON.parse(secrets.get(tokenKey)!).failed).toBeUndefined();
  });
});

describe("a sign-in as someone else (signInAgain)", () => {
  const leonsPhone = () => fakeNative({ session: liveSession(binding), taps: [tap("leon-1"), tap("leon-2")] });
  it("never lets the new account flush, see or keep the previous account's taps and session", async () => {
    const { native, store, calls } = leonsPhone();
    const kami = fixture(native, { account: "account-kami" });
    await kami.widget.adopt("kami");
    await kami.widget.flush(true, "kami");
    // Kami's flush is hers only (the native claim checks the owner under the lock), and Leon's taps are gone first.
    expect(native.flushCareTaps).toHaveBeenCalledWith("kami");
    expect(calls.indexOf("evict for kami")).toBeLessThan(calls.indexOf("flush"));
    expect(store.taps).toEqual([]);
    expect(store.session).toBeNull();
    expect(native.pendingCareTaps("kami")).toEqual([]);
    // #936: Leon's token is revoked with itself, which Kami's session couldn't do by installation.
    expect(kami.calls).toEqual([`revoke ${heldToken}`]);
    expect(kami.revoke).not.toHaveBeenCalled();
  });
  it("revokes the previous account's token when another step of the eviction failed", async () => {
    const { native, store } = leonsPhone();
    store.evictFails = "queue";
    const kami = fixture(native, { account: "account-kami" });
    await kami.widget.adopt("kami");
    expect(kami.calls).toEqual([`revoke ${heldToken}`]);
  });
  it("presents no token it couldn't take off the phone (the next adopt tries again), revoking by installation as before", async () => {
    const { native, store } = leonsPhone();
    store.evictFails = "keychain";
    const kami = fixture(native, { account: "account-kami" });
    await kami.widget.adopt("kami");
    expect(kami.transport).not.toHaveBeenCalled();
    expect(kami.revoke).toHaveBeenCalledWith("install-1");
  });
  it("sets up no token for the new account while the previous one's couldn't be cleared, and does once it can", async () => {
    const { native, store } = leonsPhone();
    store.evictFails = "keychain";
    const kami = fixture(native, { account: "account-kami" });
    await kami.widget.publish(state(), rows, "kami", alive, now);
    // Leon's token is still in the Keychain: Kami's isn't written over it.
    expect(store.token).toBe(heldToken);
    expect(kami.issue).not.toHaveBeenCalled();
    expect(native.configureCareSession).not.toHaveBeenCalled();
    // The next sync clears it, revokes it with itself, and then sets Kami up.
    store.evictFails = false;
    await kami.widget.publish(state(), rows, "kami", alive, now);
    expect(kami.calls).toContain(`revoke ${heldToken}`);
    expect(native.configureCareSession).toHaveBeenCalledTimes(1);
    expect(store.session).toMatchObject({ owner: "kami" });
  });
  it("falls back to revoking this installation as the new account on an API before #936", async () => {
    const { native } = leonsPhone();
    const kami = fixture(native, { account: "account-kami", answer: beforeSelf });
    await kami.widget.adopt("kami");
    expect(kami.calls).toEqual([`revoke ${heldToken}`, "revoke"]);
    expect(kami.revoke).toHaveBeenCalledWith("install-1");
  });
  it("revokes by installation, as before, when only the previous account's taps were left (no token to present)", async () => {
    const { native } = fakeNative({ taps: [tap("leon-1")] });
    const kami = fixture(native, { account: "account-kami" });
    await kami.widget.adopt("kami");
    expect(kami.transport).not.toHaveBeenCalled();
    expect(kami.revoke).toHaveBeenCalledWith("install-1");
  });
  it.each([
    ["has no baby", state({ children: [] })],
    ["has an inactive account", state({ active: false, spaces: undefined })],
  ])("clears the previous account's snapshot and token when the new one %s", async (_case, signedIn) => {
    const { native, store } = leonsPhone();
    const kami = fixture(native, { account: "account-kami" });
    await kami.widget.publish(signedIn, rows, "kami", alive, now);
    expect(store.session).toBeNull();
    expect(store.snapshot).toBeNull();
    expect(store.taps).toEqual([]);
    expect(kami.calls).toEqual([`revoke ${heldToken}`]);
  });
  it("clears it on a sync that couldn't reach the API too (offline: no confirmed bootstrap)", async () => {
    const { native, store } = leonsPhone();
    const kami = fixture(native, { account: "account-kami" });
    await kami.widget.publish(state(), rows, "kami", alive, null);
    expect(store.session).toBeNull();
    expect(store.taps).toEqual([]);
    expect(kami.issue).not.toHaveBeenCalled();
  });
  it("keeps everything when the same person signs back in", async () => {
    const { native, store } = leonsPhone();
    const leon = fixture(native, { saved: savedFor(binding, new Date(now.getTime() + 20 * day)) });
    await leon.widget.adopt("leon");
    await leon.widget.publish(state(), rows, "leon", alive, null);
    expect(native.evictForeignCare).toHaveBeenCalledWith("leon");
    expect(store.taps.map((one) => one.id)).toEqual(["leon-1", "leon-2"]);
    expect(store.session).toMatchObject({ owner: "leon" });
    expect(leon.revoke).not.toHaveBeenCalled();
    expect(leon.transport).not.toHaveBeenCalled();
  });
});

describe("erasing while publishes are queued", () => {
  it("drops a publish queued before the erase, and doesn't revoke a token issued after it", async () => {
    vi.useFakeTimers();
    try {
      const { native } = fakeNative();
      const answers: ((value: IssuedCareToken) => void)[] = [];
      const { widget, issue, revoke, calls } = fixture(native, { issue: () => new Promise((resolve) => { answers.push(resolve); }) });
      void widget.publish(state(), rows, "leon", alive, now);
      await vi.waitFor(() => expect(answers).toHaveLength(1));
      // #2 is queued behind #1 with the pre-erase state.
      const second = widget.publish(state(), rows, "leon", alive, now);
      const erasing = widget.erase();
      // She starts again before the old request answers: #3 is queued after the erase.
      const third = widget.publish(state({}, "own"), rows, "leon", alive, now);
      await vi.advanceTimersByTimeAsync(5000);
      await erasing;
      // No token on the phone, and the one asked for hasn't answered: nothing to revoke yet.
      expect(calls).toEqual([]);
      answers[0](issued(binding, undefined, "hfbc_v1.cred.old"));
      await second;
      // #2 asked for nothing: it was queued before the erase.
      await vi.waitFor(() => expect(answers).toHaveLength(2));
      expect(issue.mock.calls.map((call) => call[1].child_id)).toEqual(["baby", "own"]);
      answers[1](issued({ space_id: "personal", child_id: "own", generation: 1 }, undefined, "hfbc_v1.cred.new"));
      await third;
      await vi.advanceTimersByTimeAsync(10);
      // The old token was revoked with itself once it answered; the new one, written after, never was.
      expect(native.configureCareSession).toHaveBeenCalledTimes(1);
      expect(calls).toEqual(["revoke hfbc_v1.cred.old"]);
      expect(revoke).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
});

describe("the feed Live Activity (M4)", () => {
  // From the fixture rows: f2 is Kami's running feed (right 03:00, switched left 03:06).
  const mineRunning = (by?: string) => row("f3", "feeding", "2026-12-06T03:05:00Z", { method: "breast", side: "left", state: "running",
    actions: [{ id: "c1", action: "start", at: "2026-12-06T03:05:00Z", side: "left" }, { id: "c2", action: "switch", at: "2026-12-06T03:09:00Z", side: "right" }] },
  { created_by: by });
  const options = { owner: "leon", now, showChildName: false };
  it.each([0, 2])("clears the local Start after the phone locks during its request (%s unreadable activity checks)", async (failures) => {
    const owner = "fixture-owner";
    const { native } = fakeNative({ session: liveSession(binding, owner) });
    let active = true, held: string[] = [], pushRegistered = false;
    native.reconcileFeedActivities.mockImplementation(async desired => { held = desired.local ?? []; return true; });
    native.registerFeedCards.mockImplementation(() => { pushRegistered = held.length === 0; });
    const { widget } = fixture(native, { active: () => active, saved: savedFor(binding, new Date(now.getTime() + 20 * day)) });
    const provisional = { ...mineRunning(owner), revision: 0 };
    await widget.activities(state(), [provisional], owner);
    expect(held).toEqual([provisional.id]);

    // The leave-sync POST answers on the locked phone. Its accepted row must
    // reach native activities, then push registration and snapshot publication.
    active = false;
    const accepted = { ...provisional, revision: 1 };
    const synced = { ...state(), records: [accepted] };
    for (let check = 0; check < failures; check++) native.feedChanges.mockReturnValueOnce(null);
    const reconcile = () => widget.activities(synced, [accepted], owner);
    const publish = () => widget.publish(synced, [accepted], owner, alive, now);
    if (failures) {
      expect(await reconcile()).toBe(false);
      expect(await reconcile()).toBe(false);
      await publish();
      expect(held).toEqual([provisional.id]);
      expect(pushRegistered).toBe(false);
      expect(native.publishCareSnapshot).toHaveBeenCalledOnce();
    }
    expect(await reconcile()).toBe(true);
    await publish();
    expect(held).toEqual([]);
    expect(pushRegistered).toBe(true);
    expect(native.publishCareSnapshot).toHaveBeenCalledOnce();
  });

  it("preserves the last visible Lock Screen change and sends no projection when its queue is unreadable", async () => {
    const owner = "fixture-owner", feed = mineRunning(owner);
    const { native } = fakeNative({ session: liveSession(binding, owner) });
    const { widget, issue } = fixture(native, { saved: savedFor(binding, new Date(now.getTime() + 20 * day)) });
    const change: FeedChange = { ...binding, record_id: feed.id, id: "fixture-pause", at: now.toISOString(), action: "pause" };
    native.feedChanges.mockReturnValueOnce([change]).mockReturnValue(null);
    expect(widget.visibleFeeds(state(), [feed], owner)[0].data.actions).toContainEqual(expect.objectContaining({ id: change.id }));
    expect(native.feedChanges).toHaveBeenCalledWith(owner, false);
    expect(widget.visibleFeeds(state(), [feed], owner)[0].data.actions).toContainEqual(expect.objectContaining({ id: change.id }));
    expect(await widget.activities(state(), [feed], owner)).toBe(false);
    await widget.publish(state(), [feed], owner, alive, now);
    expect(native.reconcileFeedActivities).not.toHaveBeenCalled();
    expect(native.publishCareSnapshot).not.toHaveBeenCalled();
    expect(issue).not.toHaveBeenCalled();
  });

  it.each(["purge", "before flush", "after flush"])("keeps the old binding when the queue is unreadable during %s", async phase => {
    const owner = "fixture-owner";
    const queued = tap("fixture-tap", binding.space_id, binding.generation, binding.child_id, owner);
    const { native } = fakeNative({ session: liveSession(binding, owner), taps: [queued] });
    const { widget, issue } = fixture(native, { saved: savedFor(binding, new Date(now.getTime() + 20 * day)) });
    const sequence = phase === "purge" ? [null] : phase === "before flush" ? [[queued], null] : [[queued], [queued], null];
    for (const read of sequence) native.pendingCareTaps.mockReturnValueOnce(read);
    await widget.publish(state({}, "own"), rows, owner, alive, now);
    expect(native.flushCareTaps).toHaveBeenCalledTimes(phase === "after flush" ? 1 : 0);
    if (phase === "purge") expect(native.registerFeedCards).not.toHaveBeenCalled();
    expect(native.configureCareSession).not.toHaveBeenCalled();
    expect(issue).not.toHaveBeenCalled();
  });

  it("falls back to installation revocation when the native status and clear are unavailable", async () => {
    const { native } = fakeNative();
    native.careSessionState.mockReturnValue(null);
    native.clearCareSession.mockImplementation(() => { throw Error("Unavailable"); });
    const { widget, revoke } = fixture(native);
    await expect(widget.clear()).rejects.toThrow("Unavailable");
    expect(revoke).toHaveBeenCalledOnce();
  });

  it("shows this phone's own running feed, with where it belongs, the side now, the time per side, the Still feeding? moment and the actions the rows have", () => {
    const { feeds } = feedActivities(state(), [...rows, mineRunning("leon")], options);
    expect(feeds).toEqual([{ record_id: "f3", space_id: "family", child_id: "baby", generation: 4, side: "right", started_at: "2026-12-06T03:05:00Z",
      side_started_at: "2026-12-06T03:09:00Z", left_seconds: 240, right_seconds: 0, stale_at: "2026-12-06T04:05:00.000Z", child_label: "",
      action_ids: ["c1", "c2"] }]);
  });
  it("freezes both totals at pause, then opens the same side with a later active-hour deadline", () => {
    const feed = mineRunning("leon"), at = "2026-12-06T03:10:00Z",
      snapshot = () => buildCareSnapshot(state(), [feed], binding, { ...options, confirmedAt: now }).running[0],
      activity = () => feedActivities(state(), [feed], options).feeds[0];
    feed.data.actions!.push({ id: "p", action: "pause", at });
    expect(snapshot()).toMatchObject({ paused: true, current_side: "right" });
    expect(snapshot().segments?.at(-1)?.ended_at).toBe(at);
    expect(activity()).toMatchObject({ paused: true, started_at: feed.occurred_at, side_started_at: at,
      left_seconds: 240, right_seconds: 60, action_ids: ["c1", "c2", "p"] });
    feed.data.actions!.push({ id: "r", action: "resume", at: now.toISOString() });
    expect(snapshot()).not.toHaveProperty("paused");
    expect(activity()).not.toHaveProperty("paused");
    expect(activity()).toMatchObject({ side: "right", side_started_at: now.toISOString(), left_seconds: 240,
      right_seconds: 60, stale_at: "2026-12-06T04:07:00.000Z" });
    expect(careTapLabel({ kind: "feed_action", body: { action: "pause" } })).toBe("Feed paused");
    expect(careTapLabel({ kind: "feed_action", body: { action: "resume" } })).toBe("Feed resumed");
  });
  it("keeps the full elapsed time after the snapshot drops older segments", () => {
    const feed = mineRunning("leon");
    const at = (seconds: number) => new Date(Date.parse("2026-12-06T03:09:00Z") + seconds * 1000).toISOString();
    for (let i = 0; i < 12; i++) {
      feed.data.actions!.push({ id: `pause-${i}`, action: "pause", at: at(10 * i + 5) });
      if (i < 11) feed.data.actions!.push({ id: `resume-${i}`, action: "resume", at: at(10 * i + 10) });
    }
    const running = buildCareSnapshot(state(), [feed], binding, { ...options, confirmedAt: now }).running[0];
    expect(running.segments).toHaveLength(10);
    expect(running.paused).toBe(true);
    expect(feedActivities(state(), [feed], options).feeds[0]).toMatchObject({
      paused: true, left_seconds: 240, right_seconds: 60, side_started_at: at(115),
    });
  });
  it("lists every feed of the last day the rows have as known, running or not, sorted, so a Lock Screen tap they lack stays", () => {
    const old = row("f0", "feeding", "2026-12-05T03:11:00Z", { method: "breast", side: "left" });
    // In an order that isn't sorted: the list still comes back sorted, so the same rows always send the same list.
    expect(feedActivities(state(), [mineRunning("leon"), old, ...rows], options).known).toEqual(["f1", "f2", "f3"]);
  });
  it("shows only the baby the care widget is set up for: another baby's card would send its Stop with the wrong token", () => {
    const twins = (selected: string) => state({ children: [
      { id: "baby", name: "Mia Rose", revision: 1, space_id: "family", generation: 4, birth_date: "2026-11-20" },
      { id: "twin", name: "Ana", revision: 1, space_id: "family", generation: 4, birth_date: "2026-11-20" },
    ] }, selected);
    const twinRunning = row("t3", "feeding", "2026-12-06T03:07:00Z", { method: "breast", side: "right", state: "running",
      actions: [{ id: "d1", action: "start", at: "2026-12-06T03:07:00Z", side: "right" }] }, { child_id: "twin" });
    const both = [...rows, mineRunning("leon"), twinRunning];
    expect(feedActivities(twins("baby"), both, options).feeds.map((one) => [one.record_id, one.child_id])).toEqual([["f3", "baby"]]);
    expect(feedActivities(twins("twin"), both, options).feeds.map((one) => [one.record_id, one.child_id])).toEqual([["t3", "twin"]]);
  });
  it("never starts one for the other parent's feed (stage 1), and counts one still queued here as this phone's", () => {
    expect(feedActivities(state(), rows, options).feeds).toEqual([]);
    expect(feedActivities(state(), [...rows, mineRunning(undefined)], options).feeds.map((one) => one.record_id)).toEqual(["f3"]);
  });
  it("shows nothing for a baby not born yet, or born later than today on the profile's calendar (#938)", () => {
    const expecting = (birth?: string) => state({ children: [{ id: "baby", name: "Mia Rose", revision: 1, space_id: "family", generation: 4,
      due_date: "2026-12-10", ...(birth ? { birth_date: birth } : {}) }] });
    expect(feedActivities(expecting(), [...rows, mineRunning("leon")], options)).toEqual({ feeds: [], known: ["f1", "f2", "f3"] });
    // 1:12 p.m. Dec 6 in Guam: a birth date of Dec 7 is tomorrow there.
    expect(feedActivities(expecting("2026-12-07"), [...rows, mineRunning("leon")], options).feeds).toEqual([]);
    expect(feedActivities(expecting("2026-12-06"), [...rows, mineRunning("leon")], options).feeds.map((one) => one.record_id)).toEqual(["f3"]);
  });
  it("shows nothing for a space that isn't live or an inactive account", () => {
    expect(feedActivities(state({ active: false }), [...rows, mineRunning("leon")], options).feeds).toEqual([]);
    expect(feedActivities(state({ spaces: [personal] }), [...rows, mineRunning("leon")], options).feeds).toEqual([]);
  });
  it("names the baby only with the setting on, first name only", () => {
    expect(feedActivities(state(), [...rows, mineRunning("leon")], { ...options, showChildName: true }).feeds[0].child_label).toBe("Mia");
  });
  it("shows a native pause offline only on the matching feed without changing the saved row", () => {
    const { native } = fakeNative({ session: liveSession(binding) }), { widget } = fixture(native);
    const row = mineRunning("leon");
    const change = { ...binding, record_id: row.id, id: "p1", action: "pause" as const, at: now.toISOString() };
    native.feedChanges.mockReturnValue([change, change, { ...change, generation: 3, id: "old" }]);
    const shown = widget.visibleFeeds(state(), [row], "leon");
    expect(shown[0].data.actions?.map(action => action.id)).toEqual(["c1", "c2", "p1"]);
    expect(row.data.actions).toHaveLength(2);
    const provisional = { ...row, revision: 0, generation: undefined };
    expect(widget.visibleFeeds(state(), [provisional], "leon")[0].data.actions?.map(a => a.id)).toEqual(["c1", "c2", "p1"]);
    expect(widget.visibleFeeds(state({ active: false }), [row], "leon")).toEqual([row]);
  });
  it("combines native Pause with offline app Done or Resume before drawing every surface", async () => {
    const { native } = fakeNative({ session: liveSession(binding) }), { widget } = fixture(native);
    const feed = mineRunning("leon"), pause = { ...binding, record_id: feed.id, id: "p1", action: "pause" as const, at: "2026-12-06T03:10:00Z" };
    native.feedChanges.mockReturnValue([pause]);
    const stopped = withRecordAction(feed, { id: "done", action: "finish", at: "2026-12-06T03:20:00Z" });
    expect(widget.visibleFeeds(state(), [stopped], "leon")[0].data.duration_minutes).toBe(5);
    const resumed = withRecordAction(feed, { id: "r1", action: "resume", at: now.toISOString() });
    await widget.activities(state(), [resumed], "leon");
    expect(native.reconcileFeedActivities.mock.calls[0][0]).toMatchObject({
      observed: [], projections: [{ included: ["p1"], latest: "r1", paused: false, side: "right" }],
      feeds: [{ left_seconds: 240, right_seconds: 60, action_ids: ["c1", "c2", "p1", "r1"] }],
    });
    const synced = withRecordAction(resumed, pause);
    await widget.activities({ ...state(), records: [synced] }, [synced], "leon");
    expect(native.reconcileFeedActivities.mock.calls[1][0]).toMatchObject({ observed: ["p1"] });
  });
  it("releases native controls after the app start lands even when the card looks the same", async () => {
    const { native } = fakeNative({ session: liveSession(binding) }), { widget } = fixture(native);
    for (const revision of [0, 1]) await widget.activities(state(), [{ ...mineRunning("leon"), revision }], "leon");
    expect(native.reconcileFeedActivities.mock.calls.map(([sent]) => sent.local)).toEqual([["f3"], []]);
  });
  it("sends the list after a change, not again while it's the same, and nothing after sign-out", async () => {
    const { native, calls } = fakeNative({ session: liveSession(binding) });
    const { widget } = fixture(native);
    await widget.activities(state(), [...rows, mineRunning("leon")], "leon");
    await widget.activities(state(), [...rows, mineRunning("leon")], "leon");
    expect(native.reconcileFeedActivities).toHaveBeenCalledTimes(1);
    // Finished here: the queued finish is in the rows at once, so the activity ends without waiting for a sync.
    const finished = mineRunning("leon");
    finished.data = { ...finished.data, actions: [...finished.data.actions!, { id: "c3", action: "finish", at: "2026-12-06T03:11:00Z" }] };
    await widget.activities(state(), [...rows, finished], "leon");
    expect(calls.filter((call) => call.startsWith("activities"))).toEqual(["activities f3", "activities "]);
    await widget.clear();
    await widget.activities(state(), [...rows, mineRunning("leon")], "leon");
    expect(native.reconcileFeedActivities).toHaveBeenCalledTimes(2);
  });
  it("sends nothing when sign-out or an erase lands while it waits, even after its wait", async () => {
    for (const end of ["clear", "erase"] as const) {
      const { native } = fakeNative({ session: liveSession(binding) });
      let release!: () => void;
      const gate = new Promise<void>((done) => { release = done; });
      const { widget } = fixture(native, { slowName: () => gate });
      const pending = widget.activities(state(), [...rows, mineRunning("leon")], "leon");
      // Let it reach its wait (reading the name setting) before the sign-out or erase lands.
      await new Promise((done) => setTimeout(done, 0));
      const ending = end === "clear" ? widget.clear() : widget.erase();
      release();
      await pending;
      await ending;
      expect(native.reconcileFeedActivities, end).not.toHaveBeenCalled();
    }
  });
  it("runs one at a time on its own queue, never behind a slow token request in the publish chain", async () => {
    const { native, calls } = fakeNative({ session: liveSession(binding) });
    let releaseIssue!: () => void, releaseFirst!: () => void;
    const issuing = new Promise<void>((done) => { releaseIssue = done; }), first = new Promise<void>((done) => { releaseFirst = done; });
    const { widget } = fixture(native, { issue: async (_installation, to) => { await issuing; return issued(to); } });
    // A publish that has to issue a token, and waits on it.
    const publishing = widget.publish(state(), rows, "leon", alive, now);
    native.reconcileFeedActivities.mockImplementationOnce(async () => { calls.push("activities first"); await first; calls.push("first done"); return true; });
    const one = widget.activities(state(), [...rows, mineRunning("leon")], "leon");
    const two = widget.activities(state(), rows, "leon");
    await new Promise((done) => setTimeout(done, 0));
    // The card goes while the token is still out, and the second waits for the first.
    expect(calls.filter((call) => call.startsWith("activities") || call === "first done")).toEqual(["activities first"]);
    releaseFirst();
    await Promise.all([one, two]);
    expect(calls.filter((call) => call.startsWith("activities") || call === "first done")).toEqual(["activities first", "first done", "activities "]);
    releaseIssue();
    await publishing;
  });
  it("sends a card's push token again after each sync the API answered, not on every change to her rows", async () => {
    const { native } = fakeNative({ session: liveSession(binding) });
    const { widget } = fixture(native, { saved: savedFor(binding, new Date(now.getTime() + 20 * day)) });
    // The same card on every change: the list goes once, and no change asks the native side to register.
    for (let i = 0; i < 3; i++) await widget.activities(state(), [...rows, mineRunning("leon")], "leon");
    expect(native.reconcileFeedActivities).toHaveBeenCalledTimes(1);
    expect(native.registerFeedCards).not.toHaveBeenCalled();
    // A sync that couldn't reach the API asks nothing; each one it answered does, with the card unchanged.
    await widget.publish(state(), rows, "leon", alive, null);
    expect(native.registerFeedCards).not.toHaveBeenCalled();
    await widget.publish(state(), rows, "leon", alive, now);
    await widget.publish(state(), rows, "leon", alive, now);
    expect(native.registerFeedCards).toHaveBeenCalledTimes(2);
    expect(native.reconcileFeedActivities).toHaveBeenCalledTimes(1);
  });
  it("asks again for a card the system wouldn't start", async () => {
    const { native } = fakeNative({ session: liveSession(binding) });
    const { widget } = fixture(native);
    native.reconcileFeedActivities.mockImplementationOnce(async () => false);
    await widget.activities(state(), [...rows, mineRunning("leon")], "leon");
    await widget.activities(state(), [...rows, mineRunning("leon")], "leon");
    expect(native.reconcileFeedActivities).toHaveBeenCalledTimes(2);
    // Started that time: the same list isn't sent a third time.
    await widget.activities(state(), [...rows, mineRunning("leon")], "leon");
    expect(native.reconcileFeedActivities).toHaveBeenCalledTimes(2);
  });
  it("sends the cards again after the name setting changes", async () => {
    const { native } = fakeNative({ session: liveSession(binding) });
    const { widget } = fixture(native);
    await widget.activities(state(), [...rows, mineRunning("leon")], "leon");
    await widget.setShowChildName(true);
    await widget.activities(state(), [...rows, mineRunning("leon")], "leon");
    expect(native.reconcileFeedActivities).toHaveBeenCalledTimes(2);
    expect(vi.mocked(native.reconcileFeedActivities).mock.calls[1][0].feeds[0].child_label).toBe("Mia");
  });
  it("tells the app's Done and Switch about a Stop from the Lock Screen, and nothing once signed out", async () => {
    const { native } = fakeNative({ session: liveSession(binding) });
    const { widget } = fixture(native);
    expect(widget.stopped("stopped-on-lock-screen")).toBe(true);
    expect(widget.stopped("f3")).toBe(false);
    await widget.clear();
    expect(widget.stopped("stopped-on-lock-screen")).toBe(false);
  });
  it("sends it afresh after an erase, which ended the activities natively", async () => {
    const { native } = fakeNative({ session: liveSession(binding) });
    const { widget } = fixture(native);
    await widget.activities(state(), [...rows, mineRunning("leon")], "leon");
    await widget.erase();
    // The next sync's publish sets the session up again; then the same card goes afresh.
    native.configureCareSession("hfbc_v1.cred.secret", "https://api.example.test", buildCareSnapshot(state(), rows, binding,
      { owner: "leon", now, confirmedAt: now, showChildName: false }), "leon", "install-1");
    await widget.activities(state(), [...rows, mineRunning("leon")], "leon");
    expect(native.reconcileFeedActivities).toHaveBeenCalledTimes(2);
  });
  it("draws a baby's card only once the native session is set up for that baby, so its controls aren't refused", async () => {
    const twins = (selected: string) => state({ children: [
      { id: "baby", name: "Mia Rose", revision: 1, space_id: "family", generation: 4, birth_date: "2026-11-20" },
      { id: "twin", name: "Ana", revision: 1, space_id: "family", generation: 4, birth_date: "2026-11-20" },
    ] }, selected);
    const twinRunning = row("t3", "feeding", "2026-12-06T03:07:00Z", { method: "breast", side: "right", state: "running",
      actions: [{ id: "d1", action: "start", at: "2026-12-06T03:07:00Z", side: "right" }] }, { child_id: "twin" });
    // The session is still the first baby's (her taps are going first).
    const { native } = fakeNative({ session: liveSession(binding) });
    const { widget } = fixture(native);
    await widget.activities(twins("twin"), [...rows, twinRunning], "leon");
    expect(native.reconcileFeedActivities).not.toHaveBeenCalled();
    // Once the publish has moved the session to the twin, the card goes.
    native.configureCareSession("hfbc_v1.cred.secret", "https://api.example.test", buildCareSnapshot(twins("twin"), rows,
      { space_id: "family", child_id: "twin", generation: 4 }, { owner: "leon", now, confirmedAt: now, showChildName: false }), "leon", "install-1");
    await widget.activities(twins("twin"), [...rows, twinRunning], "leon");
    expect(vi.mocked(native.reconcileFeedActivities).mock.calls.map(([sent]) => sent.feeds.map((one) => one.record_id))).toEqual([["t3"]]);
  });
  it("queues the reconcile from the publish itself, not only on the next change", async () => {
    const twins = state({ children: [{ id: "twin", name: "Ana", revision: 1, space_id: "family", generation: 4, birth_date: "2026-11-20" }] }, "twin");
    const twinRunning = row("t3", "feeding", "2026-12-06T03:07:00Z", { method: "breast", side: "right", state: "running",
      actions: [{ id: "d1", action: "start", at: "2026-12-06T03:07:00Z", side: "right" }] }, { child_id: "twin" });
    const { native } = fakeNative({ session: liveSession(binding) });
    const { widget } = fixture(native);
    await widget.publish(twins, [...rows, twinRunning], "leon", alive, now);
    // Let the queued reconcile run; no activities() call is made here.
    await new Promise((done) => setTimeout(done, 0));
    expect(vi.mocked(native.reconcileFeedActivities).mock.calls.map(([sent]) => sent.feeds.map((one) => one.record_id))).toEqual([["t3"]]);
  });
  it("lets a revoked session through, so its cards end rather than wait for a session that won't come", async () => {
    const revoked: CareSessionState = { ...liveSession(binding), has_token: false, requires_reconnect: true, has_snapshot: false };
    const { native } = fakeNative({ session: revoked });
    const { widget } = fixture(native);
    await widget.activities(state(), [...rows, mineRunning("leon")], "leon");
    expect(native.reconcileFeedActivities).toHaveBeenCalledTimes(1);
  });
  it("draws the card from the latest rows once a slow token is set up, not the rows the publish captured (#954)", async () => {
    const finished = mineRunning("leon");
    finished.data = { ...finished.data, actions: [...finished.data.actions!, { id: "c3", action: "finish", at: "2026-12-06T03:11:00Z" }] };
    for (const [captured, latest, card] of [[mineRunning("leon"), finished, ""], [finished, mineRunning("leon"), "f3"]] as const) {
      const { native, calls } = fakeNative();
      let answer!: (value: IssuedCareToken) => void;
      const { widget } = fixture(native, { issue: () => new Promise((resolve) => { answer = resolve; }) });
      const publishing = widget.publish(state(), [...rows, captured], "leon", alive, now);
      await vi.waitFor(() => expect(answer).toBeTypeOf("function"));
      // While the token is out she taps Done (or Start) in the app.
      await widget.activities(state(), [...rows, captured], "leon");
      await widget.activities(state(), [...rows, latest], "leon");
      answer(issued(binding));
      await publishing;
      await new Promise((done) => setTimeout(done, 0));
      const sent = calls.filter((call) => call.startsWith("activities"));
      expect(sent[sent.length - 1], card ? "a feed started meanwhile gets its card" : "a finished feed's card isn't brought back").toBe(`activities ${card}`);
    }
  });
  it("sends a revoked session's list every time, and the same running feed's card again once a renewed token is set up (#954)", async () => {
    const { native, store, calls } = fakeNative({ session: liveSession(binding) });
    const { widget } = fixture(native, { saved: savedFor(binding, new Date(now.getTime() + 20 * day)) });
    await widget.activities(state(), [...rows, mineRunning("leon")], "leon");
    // A 401: the native store takes the token and snapshot and ends every card.
    store.session = { ...liveSession(binding), has_token: false, requires_reconnect: true, has_snapshot: false };
    store.token = null;
    await widget.activities(state(), [...rows, mineRunning("leon")], "leon");
    await widget.activities(state(), [...rows, mineRunning("leon")], "leon");
    expect(calls.filter((call) => call === "activities f3")).toHaveLength(3);
    // The next sync renews the token: the still-running feed gets its card back.
    await widget.publish(state(), [...rows, mineRunning("leon")], "leon", alive, now);
    await new Promise((done) => setTimeout(done, 0));
    expect(native.configureCareSession).toHaveBeenCalledTimes(1);
    expect(calls.filter((call) => call === "activities f3")).toHaveLength(4);
    expect(calls.lastIndexOf("activities f3")).toBeGreaterThan(calls.indexOf("configure leon"));
  });
  it("lets the app's Done and Switch know when the Lock Screen's taps can't be read, rather than saying no Stop", () => {
    const { native } = fakeNative({ session: liveSession(binding) });
    const { widget } = fixture(native);
    vi.mocked(native.feedStoppedOutsideApp).mockReturnValueOnce(null);
    expect(widget.stopped("f3")).toBeNull();
  });
});

describe("counting widget taps", () => {
  afterEach(() => { bridge.available = false; bridge.taps = []; });
  it("counts this account's taps, says null when the queue can't be read, and 0 without the native module", () => {
    expect(careTapCount("leon")).toBe(0);
    bridge.available = true;
    bridge.taps = [{}, {}];
    expect(careTapCount("leon")).toBe(2);
    expect(bridge.owner).toBe("leon");
    bridge.taps = null;
    expect(careTapCount("leon")).toBeNull();
  });
});

describe("backing off a token that keeps failing", () => {
  /** 10 minutes of 15-second syncs; `vary` changes the rows each time, so the debounce never hides a refusal. */
  async function tenMinutes(widget: ReturnType<typeof fixture>["widget"], tick: (at: Date) => void, vary = false) {
    for (let step = 0; step <= 40; step++) {
      const at = new Date(now.getTime() + step * 15_000);
      tick(at);
      const extra = vary ? [row(`v${step}`, "diaper", new Date(now.getTime() - step * 1000).toISOString(), { type: "wet" })] : [];
      await widget.publish(state(), [...rows, ...extra], "leon", alive, at);
    }
  }
  it("asks for a few tokens, not one a sync, when the native store keeps refusing the snapshot", async () => {
    const { native, store } = fakeNative({ session: liveSession(binding) });
    store.alwaysRefuse = true;
    let clock = now;
    const { widget, issue, secrets } = fixture(native, { clock: () => clock, saved: savedFor(binding, new Date(now.getTime() + 20 * day)) });
    await tenMinutes(widget, (at) => { clock = at; }, true);
    // 0, 1, 3 and 7 minutes: 1 minute doubling.
    expect(issue.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(issue.mock.calls.length).toBeLessThanOrEqual(5);
    expect(JSON.parse(secrets.get(tokenKey)!).failed.attempts).toBeGreaterThanOrEqual(2);
    // The store takes it again: the first accepted snapshot ends the streak.
    store.alwaysRefuse = false;
    clock = new Date(clock.getTime() + 6 * 60_000);
    await widget.publish(state(), [...rows, row("ok", "diaper", "2026-12-06T03:11:30Z", { type: "dirty" })], "leon", alive, clock);
    expect(JSON.parse(secrets.get(tokenKey)!).failed).toBeUndefined();
  });
  it("backs off when writing the token keeps throwing", async () => {
    const { native } = fakeNative();
    native.configureCareSession.mockImplementation(() => { throw new Error("Keychain unavailable"); });
    let clock = now;
    const { widget, issue } = fixture(native, { clock: () => clock });
    await tenMinutes(widget, (at) => { clock = at; });
    expect(issue.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(issue.mock.calls.length).toBeLessThanOrEqual(5);
  });
  it.each([429, 500, 503, 400, 422])("backs off a %i from the API, and tries again once the wait is over", async (status) => {
    const { native } = fakeNative();
    let clock = now;
    const { widget, issue, secrets } = fixture(native, { clock: () => clock, issue: async () => { throw new ApiError("No", status); } });
    await widget.publish(state(), rows, "leon", alive, clock);
    expect(issue).toHaveBeenCalledTimes(1);
    const retryAt = Date.parse(JSON.parse(secrets.get(tokenKey)!).failed.retry_after);
    expect(retryAt - now.getTime()).toBe(backoffBase);
    clock = new Date(retryAt - 1);
    await widget.publish(state(), rows, "leon", alive, clock);
    expect(issue).toHaveBeenCalledTimes(1);
    clock = new Date(retryAt);
    await widget.publish(state(), rows, "leon", alive, clock);
    expect(issue).toHaveBeenCalledTimes(2);
    clock = now;
    await tenMinutes(widget, (at) => { clock = at; });
    expect(issue.mock.calls.length).toBeLessThanOrEqual(7);
    expect(native.configureCareSession).not.toHaveBeenCalled();
  });
  it("caps the wait at an hour, and starts afresh for another baby or after the snapshot is accepted", async () => {
    expect(backoffBase).toBe(60_000);
    expect(backoffMax).toBe(60 * 60_000);
    const { native } = fakeNative();
    let clock = now, failing = true;
    const { widget, issue, secrets } = fixture(native, { clock: () => clock,
      issue: async (_installation, to) => { if (failing) throw new ApiError("Busy", 503); return issued(to); } });
    for (let attempt = 0; attempt < 9; attempt++) {
      await widget.publish(state(), rows, "leon", alive, clock);
      clock = new Date(clock.getTime() + 61 * 60_000);
    }
    const streak = JSON.parse(secrets.get(tokenKey)!).failed;
    expect(streak.attempts).toBe(9);
    expect(Date.parse(streak.retry_after) - (clock.getTime() - 61 * 60_000)).toBe(60 * 60_000);
    // Another baby isn't held back by this one's streak.
    const before = issue.mock.calls.length;
    await widget.publish(state({}, "own"), rows, "leon", alive, clock);
    expect(issue.mock.calls.length).toBe(before + 1);
    // Working again: issued, accepted, and the streak is gone.
    failing = false;
    await widget.publish(state(), rows, "leon", alive, clock);
    clock = new Date(clock.getTime() + 6 * 60_000);
    await widget.publish(state(), [...rows, row("d9", "diaper", "2026-12-06T03:11:00Z", { type: "wet" })], "leon", alive, clock);
    expect(native.publishCareSnapshot).toHaveBeenCalled();
    expect(JSON.parse(secrets.get(tokenKey)!).failed).toBeUndefined();
  });
  it("doesn't publish again right after writing the token", async () => {
    const { native } = fakeNative();
    const { widget } = fixture(native);
    await widget.publish(state(), rows, "leon", alive, now);
    await widget.publish(state(), rows, "leon", alive, now);
    expect(native.configureCareSession).toHaveBeenCalledTimes(1);
    expect(native.publishCareSnapshot).not.toHaveBeenCalled();
  });
});

describe("what a sync confirmed", () => {
  it("changes nothing after a sync whose bootstrap failed: no purge, no token, no snapshot from the cache", async () => {
    const { native, store } = fakeNative({ session: liveSession(binding), taps: [tap("t-family")] });
    const { widget, issue, revoke } = fixture(native, { saved: savedFor(binding, new Date(now.getTime() + 20 * day)) });
    // A cached state that no longer lists the family, from a sync that never reached the API.
    await widget.publish(state({ spaces: [personal], children: bootstrap().children.slice(1) }, "own"), rows, "leon", alive, null);
    expect(native.purgeCareSpace).not.toHaveBeenCalled();
    expect(native.publishCareSnapshot).not.toHaveBeenCalled();
    expect(issue).not.toHaveBeenCalled();
    expect(revoke).not.toHaveBeenCalled();
    expect(store.taps).toHaveLength(1);
  });
  it("stamps the snapshot with when access was confirmed", async () => {
    const { native, store } = fakeNative({ session: liveSession(binding) });
    const { widget } = fixture(native, { saved: savedFor(binding, new Date(now.getTime() + 20 * day)) });
    const confirmed = new Date(now.getTime() - 1000);
    await widget.publish(state(), rows, "leon", alive, confirmed);
    expect(store.snapshot?.access_confirmed_at).toBe(confirmed.toISOString());
    expect(native.publishCareSnapshot).toHaveBeenCalledWith(expect.anything(), "leon", "install-1");
  });
});

describe("losing a family or a generation (#908, #920)", () => {
  it("drops the family's taps, snapshot and token when she leaves, revokes it, and moves the widget to her own baby", async () => {
    const { native, store, calls } = fakeNative({ session: liveSession(binding), taps: [tap("t-family"), tap("t-own", "personal", 1, "own")] });
    const { widget, revoke, issue, secrets } = fixture(native, { saved: savedFor(binding, new Date(now.getTime() + 20 * day)) });
    await widget.publish(state({ spaces: [personal], children: bootstrap().children.slice(1) }, "own"), rows, "leon", alive, now);
    expect(calls[0]).toBe("purge family -");
    expect(store.taps.map((one) => one.id)).toEqual(["t-own"]);
    expect(revoke).toHaveBeenCalledWith("install-1");
    expect(issue).toHaveBeenCalledWith("install-1", { space_id: "personal", child_id: "own", generation: 1 });
    expect(JSON.parse(secrets.get(tokenKey)!).token.space_id).toBe("personal");
  });
  it("ends the lost family's cards before asking for any card's token", async () => {
    const { native } = fakeNative({ session: liveSession(binding), taps: [tap("t-family")] });
    const { widget } = fixture(native, { saved: savedFor(binding, new Date(now.getTime() + 20 * day)) });
    await widget.publish(state({ spaces: [personal], children: bootstrap().children.slice(1) }, "own"), rows, "leon", alive, now);
    expect(native.registerFeedCards).toHaveBeenCalledTimes(1);
    expect(native.purgeCareSpace.mock.invocationCallOrder[0]).toBeLessThan(native.registerFeedCards.mock.invocationCallOrder[0]);
  });
  it("purges a confirmed lost space from the readable queue when session status is unavailable", async () => {
    const owner = "fixture-owner";
    const queued = tap("fixture-tap", binding.space_id, binding.generation, binding.child_id, owner);
    const { native, store } = fakeNative({ session: liveSession(binding, owner), taps: [queued] });
    native.careSessionState.mockReturnValueOnce(null);
    const { widget } = fixture(native);
    await widget.publish(state({ spaces: [personal], children: bootstrap().children.slice(1) }, "own"), rows, owner, alive, now);
    expect(native.purgeCareSpace).toHaveBeenCalledWith(binding.space_id, undefined, owner);
    expect(native.registerFeedCards).not.toHaveBeenCalled();
    expect(store.session).toBeNull();
    expect(store.taps).toEqual([]);
  });
  it("retires the erased account's session even when status is unavailable and no queue names the space", async () => {
    const owner = "fixture-owner";
    const { native, store } = fakeNative({ session: liveSession(binding, owner) });
    native.careSessionState.mockReturnValueOnce(null);
    const { widget } = fixture(native);
    await widget.publish(state({ active: false, spaces: [] }), rows, owner, alive, now);
    expect(native.dropCareSession).toHaveBeenCalledWith(owner);
    expect(native.registerFeedCards).not.toHaveBeenCalled();
    expect(store.session).toBeNull();
  });
  it("keeps the new generation's taps and replaces the token when the family's generation moves on", async () => {
    const { native, store, calls } = fakeNative({ session: liveSession(binding), taps: [tap("old"), tap("new", "family", 5)] });
    const { widget, issue } = fixture(native, { saved: savedFor(binding, new Date(now.getTime() + 20 * day)) });
    const moved = state({ spaces: [personal, { ...family, generation: 5 }] });
    await widget.publish(moved, rows, "leon", alive, now);
    expect(calls[0]).toBe("purge family 5");
    expect(issue).toHaveBeenCalledWith("install-1", { ...binding, generation: 5 });
    // The kept tap survives the purge and the new generation's configuration: the queue identity was kept.
    expect(native.configureCareSession).toHaveBeenCalledTimes(1);
    expect(store.taps.map((one) => one.id)).toEqual(["new"]);
  });
  it("keeps a tap for another space she still holds through a purge and the next configuration", async () => {
    const { native, store } = fakeNative({ session: liveSession(binding), taps: [tap("family-tap"), tap("own-tap", "personal", 1, "own")] });
    const { widget } = fixture(native, { saved: savedFor(binding, new Date(now.getTime() + 20 * day)) });
    // She left the family; her own baby's tap waits for its space's token.
    await widget.publish(state({ spaces: [personal], children: bootstrap().children.slice(1) }, "own"), rows, "leon", alive, now);
    expect(native.configureCareSession).toHaveBeenCalledWith(expect.any(String), expect.any(String), expect.objectContaining({ space_id: "personal" }), "leon", "install-1");
    expect(store.taps.map((one) => one.id)).toEqual(["own-tap"]);
  });
  it("clears everything when her Baby data was cleared, and issues nothing", async () => {
    const { native, store } = fakeNative({ session: liveSession(binding), taps: [tap("one")] });
    const { widget, issue } = fixture(native, { saved: savedFor(binding, new Date(now.getTime() + 20 * day)) });
    await widget.publish(state({ active: false }), rows, "leon", alive, now);
    expect(store.taps).toEqual([]);
    expect(store.session).toBeNull();
    expect(issue).not.toHaveBeenCalled();
  });
  it("drops the taps for a baby removed from a space she's still in", async () => {
    const { native, store } = fakeNative({ session: liveSession(binding), taps: [tap("gone", "family", 4, "removed"), tap("kept")] });
    const { widget } = fixture(native, { saved: savedFor(binding, new Date(now.getTime() + 20 * day)) });
    await widget.publish(state(), rows, "leon", alive, now);
    expect(native.discardCareTaps).toHaveBeenCalledWith(["gone"], "leon");
    expect(store.taps.map((one) => one.id)).toEqual(["kept"]);
  });
  it("clears the widget's snapshot and token when its baby is removed, and keeps the other babies' taps", async () => {
    const both = bootstrap({ children: [bootstrap().children[0], { id: "twin", name: "Noa", revision: 1, space_id: "family", generation: 4 }] });
    const { native, store, calls } = fakeNative({ session: liveSession(binding), taps: [tap("twin-tap", "family", 4, "twin")] });
    const { widget, revoke, issue } = fixture(native, { saved: savedFor(binding, new Date(now.getTime() + 20 * day)) });
    // "baby" is gone; the family and its generation stay.
    const after = { ...emptyState(), bootstrap: { ...both, children: both.children.slice(1) }, selectedChild: "baby" };
    await widget.publish(after, rows, "leon", alive, now);
    expect(calls).toContain("drop");
    expect(revoke).toHaveBeenCalledWith("install-1");
    expect(store.taps.map((one) => one.id)).toEqual(["twin-tap"]);
    // The widget moves to the baby who's still here, with that baby's own token.
    expect(issue).toHaveBeenCalledWith("install-1", { space_id: "family", child_id: "twin", generation: 4 });
    expect(store.session).toMatchObject({ child_id: "twin" });
  });
  it("sends the previous baby's taps first when the widget moves to a baby in another space", async () => {
    const { native, calls } = fakeNative({ session: liveSession(binding), taps: [tap("family-tap")] });
    const { widget, issue } = fixture(native, { saved: savedFor(binding, new Date(now.getTime() + 20 * day)) });
    await widget.publish(state({}, "own"), rows, "leon", alive, now);
    expect(calls).toEqual(["flush"]);
    expect(issue).not.toHaveBeenCalled();
  });
  it("purges nothing when the publish stops being current while it reads", async () => {
    const { native, store } = fakeNative({ session: liveSession(binding), taps: [tap("family-tap")] });
    let release!: () => void, reading = false, current = true;
    const gate = new Promise<void>((done) => { release = done; });
    const { widget } = fixture(native, { saved: savedFor(binding, new Date(now.getTime() + 20 * day)),
      slowSaved: () => { if (reading) return Promise.resolve(); reading = true; return gate; } });
    const publishing = widget.publish(state({ spaces: [personal], children: bootstrap().children.slice(1) }, "own"), rows, "leon", () => current, now);
    await vi.waitFor(() => expect(reading).toBe(true));
    current = false;
    release();
    await publishing;
    expect(native.purgeCareSpace).not.toHaveBeenCalled();
    expect(store.taps).toHaveLength(1);
    // Nor does it ask for a card's token just before whatever replaced it tears the cards down.
    expect(native.registerFeedCards).not.toHaveBeenCalled();
  });
  it("touches nothing for an inactive account that doesn't list its spaces: unknown is never loss (#923)", async () => {
    const { native, store } = fakeNative({ session: liveSession(binding), taps: [tap("one")] });
    const { widget, issue, revoke, secrets } = fixture(native, { saved: savedFor(binding, new Date(now.getTime() + 20 * day)) });
    await widget.publish(state({ active: false, spaces: undefined }), rows, "leon", alive, now);
    expect(native.purgeCareSpace).not.toHaveBeenCalled();
    expect(native.registerFeedCards).not.toHaveBeenCalled();
    expect(store.taps).toHaveLength(1);
    expect(store.session).not.toBeNull();
    expect(issue).not.toHaveBeenCalled();
    expect(revoke).not.toHaveBeenCalled();
    expect(secrets.has(tokenKey)).toBe(true);
  });
  it("holds a space by the sanitizer's rule, and a token only at its space's generation", () => {
    const held = bootstrap();
    expect(accessConfirmed(held)).toBe(true);
    expect(accessConfirmed({ ...held, spaces: undefined })).toBe(false);
    expect(accessConfirmed({ ...held, active: false, spaces: undefined })).toBe(false);
    expect(accessConfirmed({ ...held, active: false, spaces: [] })).toBe(true);
    expect(careSpaceLive(held, "family", 4)).toBe(true);
    expect(careSpaceLive(held, "family", 3)).toBe(false);
    expect(careSpaceLive({ ...held, spaces: [personal] }, "family", 4)).toBe(false);
    expect(careSpaceLive(held, "personal", 1)).toBe(true);
    expect(careSpaceLive(held, "personal", 0)).toBe(false);
    // The personal space is always hers (holdsSpace), listed or not.
    expect(careSpaceLive({ ...held, spaces: [family] }, "personal", 1)).toBe(true);
    expect(careSpaceLive({ ...held, active: false }, "family", 4)).toBe(false);
  });
  it("touches nothing while the API isn't listing spaces, which isn't the same as being out of one", async () => {
    const { native, store } = fakeNative({ session: liveSession(binding), taps: [tap("one")] });
    const { widget, issue, revoke } = fixture(native);
    await widget.publish(state({ spaces: undefined }), rows, "leon", alive, now);
    expect(native.purgeCareSpace).not.toHaveBeenCalled();
    expect(store.taps).toHaveLength(1);
    expect(issue).not.toHaveBeenCalled();
    expect(revoke).not.toHaveBeenCalled();
  });
  it("sends the first baby's taps before the widget moves to another in the same space, and waits while they can't go", async () => {
    const both = bootstrap({ children: [...bootstrap().children, { id: "twin", name: "Noa", revision: 1, space_id: "family", generation: 4 }] });
    const { native, calls } = fakeNative({ session: liveSession(binding), taps: [tap("first")] });
    const { widget, issue } = fixture(native, { saved: savedFor(binding, new Date(now.getTime() + 20 * day)) });
    await widget.publish({ ...emptyState(), bootstrap: both, selectedChild: "twin" }, rows, "leon", alive, now);
    expect(calls).toEqual(["flush"]);
    expect(issue).not.toHaveBeenCalled();
  });
});

describe("signing out", () => {
  it("clears the token, snapshot and taps before the network revocation", async () => {
    const { native, calls: nativeCalls } = fakeNative({ session: liveSession(binding), taps: [tap("one")] });
    const { widget, revoke, transport, secrets, calls } = fixture(native, { saved: { ...savedFor(binding, new Date(now.getTime() + 20 * day)), "hb.care.installation": "install-1" } });
    transport.mockImplementation(async () => { calls.push(`revoke after ${nativeCalls.join(",")}`); return revokedSelf(); });
    await widget.clear();
    expect(calls).toEqual(["revoke after clear"]);
    // #936: that exact token, with itself, never the installation's.
    expect((transport.mock.calls[0][1]?.headers as Record<string, string>).Authorization).toBe(`Bearer ${heldToken}`);
    expect(revoke).not.toHaveBeenCalled();
    expect(secrets.has(tokenKey)).toBe(false);
    // The phone's installation ID stays, as push's does.
    expect(secrets.get("hb.care.installation")).toBe("install-1");
  });
  it("waits for a first token still being issued, writes nothing for it, and revokes after it", async () => {
    const { native, store } = fakeNative();
    let answer!: (value: IssuedCareToken) => void;
    const { widget, revoke, calls } = fixture(native, { issue: () => new Promise((resolve) => { answer = resolve; }) });
    const publishing = widget.publish(state(), rows, "leon", alive, now);
    await vi.waitFor(() => expect(answer).toBeTypeOf("function"));
    const clearing = widget.clear();
    await new Promise((resolve) => setTimeout(resolve, 20));
    // The widgets are blank already; only the revocation waits.
    expect(native.clearCareSession).toHaveBeenCalled();
    expect(calls).toEqual([]);
    answer(issued(binding));
    calls.push("issued");
    await clearing;
    await publishing;
    // The API heard the issue first and that token's revocation last, so no token outlives the sign-out.
    expect(calls).toEqual(["issued", "revoke hfbc_v1.cred.secret"]);
    expect(revoke).not.toHaveBeenCalled();
    expect(native.configureCareSession).not.toHaveBeenCalled();
    expect(store.session).toBeNull();
    await widget.publish(state(), rows, "leon", alive, now);
    expect(native.configureCareSession).not.toHaveBeenCalled();
  });
  it("stops waiting for a slow first token after 5 seconds, and revokes again once it answers", async () => {
    vi.useFakeTimers();
    try {
      const { native } = fakeNative({ session: liveSession(binding) });
      let answer!: (value: IssuedCareToken) => void;
      // A renewal still out when she signs out: the token on the phone goes at once, the new one once it answers.
      const saved = savedFor(binding, new Date(now.getTime() + 2 * day));
      const renewing = fixture(native, { saved, issue: () => new Promise((resolve) => { answer = resolve; }) });
      void renewing.widget.publish(state(), rows, "leon", alive, now);
      await vi.waitFor(() => expect(answer).toBeTypeOf("function"));
      const clearing = renewing.widget.clear();
      await vi.advanceTimersByTimeAsync(5000);
      await clearing;
      expect(renewing.calls).toEqual([`revoke ${heldToken}`]);
      answer(issued(binding));
      await vi.waitFor(() => expect(renewing.calls).toEqual([`revoke ${heldToken}`, "revoke hfbc_v1.cred.secret"]));
      expect(native.configureCareSession).not.toHaveBeenCalled();
      expect(renewing.revoke).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
  it("asks for no token when sign-out lands while the publish is still reading", async () => {
    const { native } = fakeNative();
    let release!: () => void, reading = false;
    const gate = new Promise<void>((done) => { release = done; });
    const { widget, issue } = fixture(native, { slowName: () => { reading = true; return gate; } });
    const publishing = widget.publish(state(), rows, "leon", alive, now);
    // Parked on the name setting, past every earlier check.
    await vi.waitFor(() => expect(reading).toBe(true));
    await widget.clear();
    release();
    await publishing;
    expect(issue).not.toHaveBeenCalled();
    expect(native.configureCareSession).not.toHaveBeenCalled();
  });
  it("publishes nothing when the account changes while the publish is still reading", async () => {
    const { native } = fakeNative({ session: liveSession(binding) });
    let release!: () => void, current = true, reading = false;
    const gate = new Promise<void>((done) => { release = done; });
    const { widget, issue } = fixture(native, { slowName: () => { reading = true; return gate; }, saved: savedFor(binding, new Date(now.getTime() + 20 * day)) });
    const publishing = widget.publish(state(), rows, "leon", () => current, now);
    await vi.waitFor(() => expect(reading).toBe(true));
    current = false;
    release();
    await publishing;
    expect(native.publishCareSnapshot).not.toHaveBeenCalled();
    expect(issue).not.toHaveBeenCalled();
  });
  it("erases the widget's data and token with her Baby data, and issues a new one when she starts again", async () => {
    const { native, store, calls: nativeCalls } = fakeNative({ session: liveSession(binding), taps: [tap("one")] });
    const { widget, transport, secrets, issue, calls } = fixture(native, { saved: savedFor(binding, new Date(now.getTime() + 20 * day)) });
    transport.mockImplementation(async () => { calls.push(`revoke after ${nativeCalls.join(",")}`); return revokedSelf(); });
    await widget.erase();
    expect(calls).toEqual(["revoke after clear"]);
    expect(store.session).toBeNull();
    expect(store.taps).toEqual([]);
    expect(secrets.has(tokenKey)).toBe(false);
    await widget.publish(state(), rows, "leon", alive, now);
    expect(issue).toHaveBeenCalledTimes(1);
    expect(store.session).toMatchObject({ owner: "leon" });
  });
  it("erasing while a token is being issued writes nothing for it afterwards, and revokes after it", async () => {
    const { native, store } = fakeNative();
    let answer!: (value: IssuedCareToken) => void;
    const { widget, revoke, calls, secrets } = fixture(native, { issue: () => new Promise((resolve) => { answer = resolve; }) });
    const publishing = widget.publish(state(), rows, "leon", alive, now);
    await vi.waitFor(() => expect(answer).toBeTypeOf("function"));
    // The same epoch is used by the publish still out; erase() moves it.
    const erasing = widget.erase();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls).toEqual([]);
    answer(issued(binding));
    calls.push("issued");
    await erasing;
    await publishing;
    expect(calls).toEqual(["issued", "revoke hfbc_v1.cred.secret"]);
    expect(revoke).not.toHaveBeenCalled();
    expect(native.configureCareSession).not.toHaveBeenCalled();
    expect(store.session).toBeNull();
    expect(secrets.has(tokenKey)).toBe(false);
    // Not signed out: the next sync issues a new token and writes it.
    const first = answer;
    const again = widget.publish(state(), rows, "leon", alive, now);
    await vi.waitFor(() => expect(answer).not.toBe(first));
    answer(issued(binding));
    await again;
    expect(native.configureCareSession).toHaveBeenCalledTimes(1);
    expect(store.session).toMatchObject({ owner: "leon" });
  });
  it("writes no refusal for a token request that fails after sign-out", async () => {
    const { native } = fakeNative();
    let refuse!: (failure: unknown) => void;
    const { widget, secrets } = fixture(native, { issue: () => new Promise((_resolve, reject) => { refuse = reject; }) });
    const publishing = widget.publish(state(), rows, "leon", alive, now);
    await vi.waitFor(() => expect(refuse).toBeTypeOf("function"));
    const clearing = widget.clear();
    // clear() has wiped the widget and its saved token, and now waits on this request.
    await vi.waitFor(() => expect(native.clearCareSession).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 10));
    refuse(new ApiError("This role can't use widgets", 403));
    await clearing;
    await publishing;
    expect(secrets.has(tokenKey)).toBe(false);
  });
  it("still revokes on the server when clearing the phone fails part-way, and reports the failure", async () => {
    const { native, store } = fakeNative({ session: liveSession(binding), taps: [tap("one")] });
    store.clearFails = true;
    const { widget, revoke } = fixture(native, { saved: savedFor(binding, new Date(now.getTime() + 20 * day)) });
    await expect(widget.clear()).rejects.toThrow("couldn't be removed");
    expect(revoke).toHaveBeenCalledWith("install-1");
  });
  it("sends a slow old token's late revocation before the next token request", async () => {
    vi.useFakeTimers();
    try {
      // An API before #936: revocation is by installation only.
      const { native } = fakeNative({ session: liveSession(binding) });
      const answers: ((value: IssuedCareToken) => void)[] = [], order: string[] = [];
      const { widget, revoke } = fixture(native, { saved: savedFor(binding, new Date(now.getTime() + 2 * day)), answer: beforeSelf,
        issue: () => { order.push("issue"); return new Promise((resolve) => { answers.push(resolve); }); } });
      // The late DELETE is slow: the next POST must wait for it to finish, not just to start.
      let finishLate!: () => void;
      const lateDone = new Promise<void>((done) => { finishLate = done; });
      revoke.mockImplementation(async () => { order.push("revoke"); if (order.filter((step) => step === "revoke").length === 2) await lateDone; });
      void widget.publish(state(), rows, "leon", alive, now);
      await vi.waitFor(() => expect(answers).toHaveLength(1));
      // Erase (not sign-out) gives up on the old request after 5 seconds and revokes once.
      const erasing = widget.erase();
      await vi.advanceTimersByTimeAsync(5000);
      await erasing;
      expect(order).toEqual(["issue", "revoke"]);
      // She starts again while the old request is still out; then it answers.
      const again = widget.publish(state(), rows, "leon", alive, now);
      answers[0](issued(binding));
      await vi.waitFor(() => expect(order).toEqual(["issue", "revoke", "revoke"]));
      await vi.advanceTimersByTimeAsync(50);
      expect(answers).toHaveLength(1);
      finishLate();
      await vi.waitFor(() => expect(answers).toHaveLength(2));
      // The installation-wide DELETE went before the new POST, so it can't cancel the new token.
      expect(order).toEqual(["issue", "revoke", "revoke", "issue"]);
      answers[1](issued(binding));
      await again;
      expect(native.configureCareSession).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });
  it("can't revoke the token the next sign-in gets with a late sign-out revocation (#936)", async () => {
    const { native, store } = fakeNative({ session: liveSession(binding) });
    let land!: () => void;
    const landed = new Promise<void>((done) => { land = done; });
    // Sign-out's revocation is slow to reach the API.
    const out = fixture(native, { saved: savedFor(binding, new Date(now.getTime() + 20 * day)), answer: async () => { await landed; return revokedSelf(); } });
    const clearing = out.widget.clear();
    await vi.waitFor(() => expect(out.transport).toHaveBeenCalled());
    // She signs back in meanwhile, and the new instance is issued a new token.
    const back = fixture(native, { issue: async (_installation, to) => issued(to, undefined, "hfbc_v1.cred.next") });
    await back.widget.publish(state(), rows, "leon", alive, now);
    expect(store.token).toBe("hfbc_v1.cred.next");
    land();
    await clearing;
    // The late one named only the token it was for; nothing was revoked by installation.
    expect(out.calls).toEqual([`revoke ${heldToken}`]);
    expect([out.revoke.mock.calls, back.revoke.mock.calls, back.transport.mock.calls]).toEqual([[], [], []]);
  });
  it("revokes by installation once on an API before #936, and not at all when the revocation couldn't be asked", async () => {
    for (const [answer, installation] of [[beforeSelf, 1], [() => new Response(null, { status: 404 }), 1], [careRefused, 0],
      [() => new Response(null, { status: 503 }), 0], [() => { throw new TypeError("Network request failed"); }, 0]] as const) {
      const { native } = fakeNative({ session: liveSession(binding) });
      const { widget, revoke, transport } = fixture(native, { saved: savedFor(binding, new Date(now.getTime() + 20 * day)), answer });
      await widget.clear();
      expect(transport).toHaveBeenCalledTimes(1);
      expect(revoke).toHaveBeenCalledTimes(installation);
    }
  });
  it("tells a revoked token from an API without the route, and from one it couldn't ask", async () => {
    const asked = (answer: () => Response) => revokeCareToken("https://api.example.test/", "hfbc_v1.cred.held", async () => answer());
    expect(await asked(revokedSelf)).toBe("done");
    expect(await asked(careRefused)).toBe("done");
    expect(await asked(beforeSelf)).toBe("unsupported");
    expect(await asked(() => new Response(null, { status: 404 }))).toBe("unsupported");
    expect(await asked(() => new Response(null, { status: 405 }))).toBe("unsupported");
    expect(await asked(() => new Response(null, { status: 422 }))).toBe("unsupported");
    expect(await asked(() => new Response(null, { status: 500 }))).toBe("failed");
    expect(await revokeCareToken("https://api.example.test", "t", async () => { throw new TypeError("offline"); })).toBe("failed");
    expect(await revokeCareToken("", "t", async () => revokedSelf())).toBe("failed");
  });
  it("finishes a sign-out whose phone cleanup failed part-way on the next try, without revoking again", async () => {
    const { native, store } = fakeNative({ session: liveSession(binding), taps: [tap("one")] });
    store.clearFails = true;
    const saved = savedFor(binding, new Date(now.getTime() + 20 * day));
    const first = fixture(native, { saved });
    await expect(first.widget.clear()).rejects.toThrow("couldn't be removed");
    // The token was gone from the Keychain, but not handed over: revoked by installation, as before #936.
    expect(first.revoke).toHaveBeenCalledTimes(1);
    expect(store.taps).toHaveLength(1);
    // The app's cleanup marker runs sign-out again at the next launch (context.tsx `initialize`).
    store.clearFails = false;
    const retry = fixture(native);
    await retry.widget.clear();
    expect(store.taps).toEqual([]);
    expect([retry.revoke.mock.calls, retry.transport.mock.calls]).toEqual([[], []]);
  });
  it("still revokes the token when SecureStore can't delete the saved record, reports it, and revokes by installation on the retry", async () => {
    const { native, store } = fakeNative({ session: liveSession(binding), taps: [tap("one")] });
    const saved = savedFor(binding, new Date(now.getTime() + 20 * day));
    const first = fixture(native, { saved, deleteFails: true });
    await expect(first.widget.clear()).rejects.toThrow("SecureStore couldn't delete it");
    expect(first.calls).toEqual([`revoke ${heldToken}`]);
    expect([store.session, store.token, store.taps]).toEqual([null, null, []]);
    // The record that stayed says a token was here, and none is left to present.
    const retry = fixture(native, { saved });
    await retry.widget.clear();
    expect(retry.secrets.has(tokenKey)).toBe(false);
    expect(retry.revoke).toHaveBeenCalledTimes(1);
  });
  it("doesn't revoke what this phone never had", async () => {
    const { native } = fakeNative();
    const { widget, revoke } = fixture(native);
    await widget.clear();
    expect(native.clearCareSession).toHaveBeenCalled();
    expect(revoke).not.toHaveBeenCalled();
  });
  it("doesn't hold the sync up when the app already knows it's offline", async () => {
    const { native } = fakeNative();
    native.flushCareTaps.mockImplementation(() => new Promise(() => {}));
    const { widget } = fixture(native);
    await expect(widget.flush(false, "leon")).resolves.toBeNull();
    expect(native.flushCareTaps).not.toHaveBeenCalled();
  });
  it("flushes only while signed in", async () => {
    const { native } = fakeNative();
    const { widget } = fixture(native);
    await widget.flush(true, "leon");
    await widget.clear();
    await widget.flush(true, "leon");
    expect(native.flushCareTaps).toHaveBeenCalledTimes(1);
  });
  it("lets the app's sync go ahead after 5 seconds when a flush is slow", async () => {
    vi.useFakeTimers();
    try {
      const { native } = fakeNative();
      native.flushCareTaps.mockImplementation(() => new Promise(() => {}));
      const { widget } = fixture(native);
      const waiting = widget.flush(true, "leon");
      await vi.advanceTimersByTimeAsync(5000);
      await expect(waiting).resolves.toBeNull();
    } finally { vi.useRealTimers(); }
  });
  it("keeps the name setting off unless she turns it on", async () => {
    const { native } = fakeNative();
    const { widget } = fixture(native);
    expect(await widget.showChildName()).toBe(false);
    await widget.setShowChildName(true);
    await widget.publish(state(), rows, "leon", alive, now);
    expect(native.configureCareSession.mock.calls[0][2]).toMatchObject({ show_child_name: true, child_label: "Mia" });
  });
});

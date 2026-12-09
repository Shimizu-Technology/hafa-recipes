import type { BabyRecord, Child, DeviceState, HospitalDetails, Mutation, RecordWrite } from "./models";
import { addMutation, pendingRecords, withPendingBirths } from "./outbox";
import { canChangeBaby } from "./spaces";
import { recordDay, zonedInstant } from "./tracker";
import { shotLabel } from "./trackers";

/**
 * The Birth record feeds Shots and the Growth chart (D4): a Hep B tick becomes a shot, and a going-home weight with its
 * day becomes a Growth entry. A parent's phone makes them, with fixed ids and one canonical payload, so two phones (or a
 * retry) send the same create and the API keeps one row. It only creates or edits, never deletes, and a 409 or 410 to
 * one of its own saves (`birth_sync`) settles quietly (`lib/context.tsx`). What this phone has done is in `birthSynced`,
 * so it never makes one twice. It never touches a birth still being saved or inside its Undo (`birthSettling`).
 */

const k = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];
function utf8(text: string) {
  const bytes: number[] = [];
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (code < 0x80) bytes.push(code);
    else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 63));
    else if (code < 0x10000) bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
    else bytes.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 63), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
  }
  return bytes;
}
/**
 * SHA-256 of a string's UTF-8 bytes, as hex. Synchronous, because "At birth" is worked out while drawing and
 * `expo-crypto`'s digests are async only. `birth-sync.test.ts` pins it byte for byte against expo-crypto's.
 */
export function sha256(text: string) {
  const bytes = utf8(text), length = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  for (let shift = 56; shift >= 0; shift -= 8) bytes.push(shift >= 32 ? Math.floor(length / 2 ** shift) & 0xff : (length >>> shift) & 0xff);
  const h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19], w = new Array<number>(64);
  const rotate = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let at = 0; at < bytes.length; at += 64) {
    for (let i = 0; i < 16; i++) w[i] = (bytes[at + i * 4] << 24) | (bytes[at + i * 4 + 1] << 16) | (bytes[at + i * 4 + 2] << 8) | bytes[at + i * 4 + 3];
    for (let i = 16; i < 64; i++) {
      const s0 = rotate(w[i - 15], 7) ^ rotate(w[i - 15], 18) ^ (w[i - 15] >>> 3), s1 = rotate(w[i - 2], 17) ^ rotate(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = (hh + (rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)) + ((e & f) ^ (~e & g)) + k[i] + w[i]) | 0,
        t2 = ((rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      [hh, g, f, e, d, c, b, a] = [g, f, e, (d + t1) | 0, c, b, a, (t1 + t2) | 0];
    }
    [a, b, c, d, e, f, g, hh].forEach((value, i) => { h[i] = (h[i] + value) | 0; });
  }
  return h.map((value) => (value >>> 0).toString(16).padStart(8, "0")).join("");
}

export type BirthKey = "hep_b" | "discharge_weight";
const ids = new Map<string, string>();
/** The fixed id: SHA-256 of the child id and what it's for, as a UUID with the version-4 and variant bits. */
export function birthSyncId(childId: string, key: BirthKey) {
  const name = `${childId}:birth:${key}`, known = ids.get(name);
  if (known) return known;
  const hex = sha256(name), variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16),
    id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
  ids.set(name, id);
  return id;
}
/** The going-home weight's title, which no screen lets her change: with the fixed id, it's what marks one made again. */
export const goingHomeTitle = "Going home";
/** The going-home weight, which is never the measurement at birth, even on the birth day. */
export const isGoingHome = (row: Partial<Pick<BabyRecord, "id" | "child_id" | "title">> & Pick<BabyRecord, "kind">) =>
  row.kind === "growth" && (row.title === goingHomeTitle || (!!row.child_id && row.id === birthSyncId(row.child_id, "discharge_weight")));

/**
 * Built only from the stored details, at noon of its day on the profile's clock, as a milestone or a birth is dated:
 * every phone on that profile sends the same bytes, and the day reads the same in any zone.
 */
const noon = (day: string, timeZone?: string | null) => zonedInstant(day, 12, 0, timeZone).toISOString();
export const hepBWrite = (child: Pick<Child, "id">, day: string, timeZone?: string | null, id = birthSyncId(child.id, "hep_b")): RecordWrite =>
  ({ id, kind: "custom", title: "Hep B", body: "", child_id: child.id, occurred_at: noon(day, timeZone), data: { label: shotLabel } });
export const goingHomeWrite = (child: Pick<Child, "id">, h: Required<Pick<HospitalDetails, "discharge_weight_g" | "discharge_date">>, timeZone?: string | null,
  id = birthSyncId(child.id, "discharge_weight")): RecordWrite =>
  ({ id, kind: "growth", title: goingHomeTitle, body: "", child_id: child.id, occurred_at: noon(h.discharge_date, timeZone), data: { weight: h.discharge_weight_g / 1000, weight_unit: "kg" } });
/** What the going-home weight has to say, or null with no weight or no day: without the day it isn't made. */
export const goingHomeOf = (h: HospitalDetails | null | undefined) =>
  h?.discharge_weight_g != null && h.discharge_date ? { discharge_weight_g: h.discharge_weight_g, discharge_date: h.discharge_date } : null;

/** Shot names compared as she'd say them: "Hep B", "hep  b" and "Hepatitis B" are the same shot. */
export const shotName = (title: string) => title.trim().toLowerCase().replace(/\s+/g, " ").replace(/^hepatitis /, "hep ");
/** Any Hep B shot for this baby on the birth day, newest first, whichever phone made it, by hand or from the Birth record. */
export const hepBShot = (rows: readonly BabyRecord[], child: Pick<Child, "id" | "birth_date">, timeZone?: string | null) =>
  rows.filter((row) => row.kind === "custom" && row.data.label === shotLabel && row.child_id === child.id && shotName(row.title) === "hep b" && recordDay(row.occurred_at, timeZone) === child.birth_date)
    .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at) || b.created_at.localeCompare(a.created_at))[0];
/** The Birth record's own Hep B shot: the fixed one, or the one a tick made again. Only this one can come off with the tick. */
export const ownHepB = (state: DeviceState, rows: readonly BabyRecord[], childId: string) => {
  const fixed = birthSyncId(childId, "hep_b"), again = state.birthSynced?.[fixed]?.id;
  return rows.find((row) => row.kind === "custom" && (row.id === fixed || row.id === again));
};
/** The going-home Growth entry this phone knows: the fixed one, or the one made again after she deleted it. */
export const goingHomeRow = (state: DeviceState, rows: readonly BabyRecord[], childId: string) => {
  const fixed = birthSyncId(childId, "discharge_weight"), id = state.birthSynced?.[fixed]?.id ?? fixed;
  return rows.find((row) => row.id === id && row.kind === "growth");
};

/**
 * A birth this phone is still saving, or one inside its Undo: a birth change queued for the baby, or birth news or the
 * birth's measurements held for Undo (`now` is the wall clock, as those holds are saved). Nothing is made from its
 * papers until it's settled, so Undo never leaves a shot or a weight on a baby who isn't born.
 */
export function birthSettling(state: DeviceState, childId: string, now: number) {
  const holding = (until?: string) => !!until && Date.parse(until) > now;
  return state.outbox.some((m) => (m.type === "child_birth" && m.child_id === childId) || (m.type === "save" && !!m.held_create && m.record.child_id === childId && holding(m.hold_until))) ||
    (state.pendingNews ?? []).some((news) => news.news === "birth" && news.child_id === childId && holding(news.hold_until));
}

/** The longest the runner waits before looking again, so a clock gone wrong can never park it (or overflow a timer). */
export const longestWait = 60_000;
/**
 * The babies whose birth change this phone saw less than `window` ago, by a monotonic clock (`performance.now()`), so a
 * wall clock corrected forward or back while Undo shows neither ends the wait early nor stalls it. Ones past it are
 * dropped from `seen`. `wait` is how long until the next one leaves it, never more than `longestWait`.
 */
export function undoWindows(seen: Map<string, number>, now: number, window: number) {
  const recent = new Set<string>();
  let next = Infinity;
  for (const [id, at] of seen) {
    const left = at + window - now;
    if (left > 0) { recent.add(id); next = Math.min(next, left); } else seen.delete(id);
  }
  return { recent, wait: next === Infinity ? undefined : Math.min(Math.max(0, next) + 50, longestWait) };
}

const weightSignature = (h: { discharge_weight_g: number; discharge_date: string }) => `${h.discharge_weight_g}@${h.discharge_date}`;
const sameInstant = (a: string, b: string) => Date.parse(a) === Date.parse(b);
/** A going-home entry as the reconcile made it: never edited, so details changed elsewhere may move it. */
const untouched = (row: BabyRecord, timeZone?: string | null) => (row.revision ?? 0) <= 1 && row.title === goingHomeTitle && row.data.weight_unit === "kg" &&
  row.data.length == null && row.data.head == null && sameInstant(row.occurred_at, noon(recordDay(row.occurred_at, timeZone), timeZone));
export type BirthChange = { hep_b?: boolean; weight?: boolean };

/**
 * What the birth details still need in Shots and Growth, queued on this phone, or the same state when nothing does.
 * Only a parent's phone, only for a born baby. Each fixed id is made once per phone: once it's here, made, refused or
 * deleted, it's never made again from the same details.
 *
 * In the background (no `changed`) it reads the babies as the API has them, never a birth still queued here. `changed`
 * is her own Save on the Birth record, read with that Save: a Hep B she ticked again, or a going-home weight she changed
 * after deleting it, is made fresh with `random`'s id, and the weight is edited to what she saved.
 *
 * A going-home entry that no longer matches the details is edited to match only when this phone applied other details to
 * it before, or nobody has edited it since it was made. An edit she made in Growth, on any phone, stays.
 */
export function reconcileBirth(state: DeviceState, childId: string, random: () => string, changed?: BirthChange): DeviceState {
  const held = changed ? withPendingBirths(state) : state, child = held.bootstrap?.children.find((one) => one.id === childId), timeZone = held.bootstrap?.profile.timezone;
  if (!child?.birth_date || !canChangeBaby(held.bootstrap, child)) return state;
  const h = child.details?.hospital, rows = pendingRecords(state), generation = state.bootstrap!.generation;
  let next = state;
  const mark = (fixed: string, done: { id: string; applied?: string }) => { next = { ...next, birthSynced: { ...next.birthSynced, [fixed]: { ...done, child: child.id } } }; };
  // Queued only if the outbox takes it, with the tag that lets its 409 or 410 settle quietly.
  const queue = (record: RecordWrite) => {
    const change: Mutation = { id: random(), generation, type: "save", record, files: [], birth_sync: true }, queued = addMutation(next, change);
    if (!queued.outbox.some((m) => m.id === change.id)) return false;
    next = queued;
    return true;
  };

  const hepId = birthSyncId(child.id, "hep_b");
  if (h?.hep_b && !hepBShot(rows, child, timeZone)) {
    if (!state.birthSynced?.[hepId] && !rows.some((row) => row.id === hepId)) { if (queue(hepBWrite(child, child.birth_date, timeZone))) mark(hepId, { id: hepId }); }
    else if (changed?.hep_b) { const fresh = hepBWrite(child, child.birth_date, timeZone, random()); if (queue(fresh)) mark(hepId, { id: fresh.id }); }
  } else if (h?.hep_b && !state.birthSynced?.[hepId]) mark(hepId, { id: hepId });

  const weightId = birthSyncId(child.id, "discharge_weight"), home = goingHomeOf(h), done = state.birthSynced?.[weightId];
  if (home) {
    const signature = weightSignature(home), row = goingHomeRow(state, rows, child.id), wanted = goingHomeWrite(child, home, timeZone, row?.id);
    if (row) {
      const differs = !sameInstant(row.occurred_at, wanted.occurred_at) || row.data.weight !== wanted.data.weight || row.data.weight_unit !== "kg",
        mine = !!changed?.weight || (!!done?.applied && done.applied !== signature) || untouched(row, timeZone);
      if (done?.applied === signature && done.id === row.id) return next;
      if (differs && mine) { if (queue({ ...row, occurred_at: wanted.occurred_at, data: { ...row.data, ...wanted.data } })) mark(weightId, { id: row.id, applied: signature }); }
      else mark(weightId, { id: row.id, applied: signature });
    } else if (!done) { if (queue(wanted)) mark(weightId, { id: weightId, applied: signature }); }
    else if (changed?.weight) { const fresh = goingHomeWrite(child, home, timeZone, random()); if (queue(fresh)) mark(weightId, { id: fresh.id, applied: signature }); }
  }
  return next;
}

/** The background pass over every baby on this phone, skipping a birth that's still settling or still inside its Undo window (`recent`, from `undoWindows`). */
export const reconcileBirths = (state: DeviceState, random: () => string, now: number, recent: ReadonlySet<string> = new Set()) =>
  (state.bootstrap?.children ?? []).reduce((next, child) => recent.has(child.id) || birthSettling(next, child.id, now) ? next : reconcileBirth(next, child.id, random), state);

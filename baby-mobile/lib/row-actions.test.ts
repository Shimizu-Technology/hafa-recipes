import { describe, expect, it, vi } from "vitest";
vi.mock("expo-crypto", () => ({ randomUUID: () => "id" }));
import { optimisticRecord, type BabyRecord, type Bootstrap, type FeedAction } from "./models";
import { rowActions } from "./row-actions";

const now = new Date("2026-12-21T20:00:00.000Z"), minutesAgo = (n: number) => new Date(now.getTime() - n * 60_000).toISOString();
const juniper = { id: "juniper", name: "Juniper", birth_date: "2026-12-01", revision: 1, space_id: "family" };
const boot = (role: "parent" | "caregiver" = "parent", child: Record<string, unknown> = {}) => ({
  generation: 1, active: true, ai_available: false, profile: { display_name: "K", timezone: "Pacific/Guam", ai_consent: false },
  children: [{ ...juniper, ...child }], personal_space_id: "me",
  spaces: [{ id: "me", kind: "personal", role: "owner", generation: 1 }, { id: "family", kind: "family", role, generation: 1 }],
}) as unknown as Bootstrap;
const row = (kind: BabyRecord["kind"], data: BabyRecord["data"] = {}, extra: Partial<BabyRecord> = {}): BabyRecord =>
  ({ ...optimisticRecord({ id: kind, kind, title: kind, body: "", child_id: "juniper", occurred_at: minutesAgo(30), data }), space_id: "family", generation: 1, ...extra });
const start = (minutes: number, id = "s"): FeedAction => ({ id, action: "start", at: minutesAgo(minutes), side: "left" });
const ids = (record: BabyRecord, more: Partial<Parameters<typeof rowActions>[1]> = {}) =>
  rowActions(record, { bootstrap: boot(), owner: "k", rows: [record], held: true, now, ...more });

describe("a Tracker row's long-press actions", () => {
  it("gives a saved bottle Edit, the spit-up submenu, Add a photo, then Delete, and a nursing feed no photo", () => {
    expect(ids(row("feeding", { method: "bottle", amount: 4, unit: "oz" }))).toEqual(["edit", "spit_up_small", "spit_up_details", "add_photo", "delete"]);
    expect(ids(row("feeding", { method: "breast" }))).toEqual(["edit", "spit_up_small", "spit_up_details", "delete"]);
  });
  it("gives a running or paused feed timer nothing, and a forgotten one (no end) the full menu", () => {
    const running = row("feeding", { method: "breast", actions: [start(20)] }, { id: "running", occurred_at: minutesAgo(20) });
    expect(ids(running)).toEqual([]);
    const paused = { ...running, data: { ...running.data, actions: [start(20), { id: "p", action: "pause", at: minutesAgo(10) } as FeedAction] } };
    expect(ids(paused)).toEqual([]);
    const forgotten = row("feeding", { method: "breast", actions: [start(300, "old")] }, { id: "forgotten", occurred_at: minutesAgo(300) });
    expect(ids(forgotten, { rows: [forgotten, running] })).toEqual(["edit", "spit_up_small", "spit_up_details", "delete"]);
  });
  it("offers no spit-up after a feed for a baby not born yet, or after a feed dated ahead", () => {
    const feed = row("feeding", { method: "bottle" });
    expect(ids(feed, { bootstrap: boot("parent", { birth_date: null, due_date: "2027-01-10" }) })).toEqual(["edit", "add_photo", "delete"]);
    expect(ids({ ...feed, occurred_at: new Date(now.getTime() + 2 * 3600_000).toISOString() })).toEqual(["edit", "add_photo", "delete"]);
  });
  it("keeps the one-tap spit-up to the feed's own space, which is where a new one lands", () => {
    // A Just me feed: a new spit-up would go to the family, and the API refuses a link across spaces.
    expect(ids(row("feeding", { method: "bottle", just_me: true }, { space_id: "me" }))).toEqual(["edit", "add_photo", "delete"]);
  });
  it("gives a diaper and a spit-up Edit, Add a photo, then Delete, and other finished care Edit then Delete", () => {
    for (const kind of ["diaper", "spit_up"] as const) expect(ids(row(kind))).toEqual(["edit", "add_photo", "delete"]);
    for (const kind of ["pumping", "medicine", "temperature"] as const) expect(ids(row(kind))).toEqual(["edit", "delete"]);
    expect(ids(row("sleep", { end_at: minutesAgo(5) }))).toEqual(["edit", "delete"]);
  });
  it("gives an open sleep Finish sleep now, then Edit", () => {
    expect(ids(row("sleep"))).toEqual(["finish_sleep", "edit"]);
  });
  it("gives a caregiver what the family lets them change, and nothing for what they only see", () => {
    expect(ids(row("diaper"), { bootstrap: boot("caregiver") })).toEqual(["edit", "delete"]);
    expect(ids(row("feeding", { method: "bottle" }), { bootstrap: boot("caregiver") })).toEqual(["edit", "spit_up_small", "spit_up_details", "delete"]);
    // A family moment or note is the parents' (#988): nothing, and notes aren't on this menu anyway.
    expect(ids(row("journal"), { bootstrap: boot("caregiver") })).toEqual([]);
  });
  it("never offers Delete, Add a photo or Finish on a copy held only in part, nor Delete or Finish on one this phone doesn't hold", () => {
    expect(ids(row("diaper", {}, { cache_partial: true }))).toEqual(["edit"]);
    expect(ids(row("sleep", {}, { cache_partial: true }))).toEqual(["edit"]);
    // Not held here (a search result): no Delete, which reads the phone's copy; its photos are added in the editor, which reads it first.
    expect(ids(row("diaper"), { held: false })).toEqual(["edit", "add_photo"]);
    expect(ids(row("sleep"), { held: false })).toEqual(["edit"]);
    expect(ids(row("sleep", { end_at: minutesAgo(5) }), { held: false })).toEqual(["edit"]);
    // Nor a spit-up linked to it: the editor checks the link against the phone's own whole copy.
    expect(ids(row("feeding", { method: "bottle" }, { cache_partial: true }))).toEqual(["edit"]);
    expect(ids(row("feeding", { method: "bottle" }), { held: false })).toEqual(["edit", "add_photo"]);
  });
  it("keeps Add a photo the parents': a caregiver's diaper, spit-up or bottle has none, as on its page", () => {
    for (const record of [row("diaper"), row("spit_up"), row("feeding", { method: "bottle" })])
      expect(ids(record, { bootstrap: boot("caregiver") })).not.toContain("add_photo");
    expect(ids(row("diaper"), { bootstrap: boot("parent") })).toContain("add_photo");
  });
  it("has no menu on events, notes, recovered photos, a contraction being timed or a kick count still counting", () => {
    expect(ids(row("event"))).toEqual([]);
    expect(ids(row("question"))).toEqual([]);
    expect(ids(row("diaper", { private_recovery: true }))).toEqual([]);
    expect(ids(row("contraction", {}, { occurred_at: minutesAgo(0.5) }))).toEqual([]);
    expect(ids(row("contraction", { end_at: minutesAgo(29) }))).toEqual(["edit", "delete"]);
    expect(ids(row("kick_session", {}, { occurred_at: minutesAgo(10) }))).toEqual([]);
    expect(ids(row("kick_session", { end_at: minutesAgo(5) }))).toEqual(["edit", "delete"]);
  });
});

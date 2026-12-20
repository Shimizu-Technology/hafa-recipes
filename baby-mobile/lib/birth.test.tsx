import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, NotBornYet } from "./api";
import { birthInstant, birthMeasured, birthParts, birthWrite, gramsFrom, hospitalEdit, hospitalForm, hospitalReverse, withHospital, hospitalIn, hospitalLines, hospitalRead, measuresIn, noMeasures, sameHospital, welcome } from "./birth";
import { defaultRecipients, deliveredWords, newsAvailable, partnersFor, queueNews, readyToSend, recipientWords, sendPending, skippedWords, tellable, type FamilyNow } from "./family-news";
import { newsAskFor } from "./news-ask";
import { addMutation, birthExtrasPending, withPendingBirths } from "./outbox";
import { emptyState, type Child, type DeviceState } from "./models";
import type { FamilyMember } from "./family";

const m = vi.hoisted(() => ({ baby: null as any, toast: vi.fn(), back: vi.fn(), params: {} as Record<string, string>, reader: false }));
vi.mock("react-native", () => ({ View: "View", AccessibilityInfo: { isScreenReaderEnabled: async () => m.reader }, useWindowDimensions: () => ({ fontScale: 1 }) }));
vi.mock("expo-crypto", () => ({ randomUUID: () => `id-${Math.random().toString(36).slice(2)}` }));
vi.mock("expo-router", () => ({ router: { back: m.back }, useLocalSearchParams: () => m.params }));
vi.mock("@/lib/context", () => ({ useBaby: () => m.baby }));
vi.mock("@/components/date-field", () => ({ DateField: "DateField" }));
vi.mock("@/components/time-field", () => ({ TimeField: "TimeField" }));
vi.mock("@/components/expecting-ask", () => ({ ExpectingAsk: "ExpectingAsk" }));
vi.mock("@/components/disclosure", () => ({ Disclosure: "Disclosure" }));
vi.mock("@/components/hospital-fields", () => ({ HospitalFields: "HospitalFields" }));
vi.mock("@/components/ui", () => ({ Button: "Button", Chips: "Chips", Choice: "Choice", Copy: "Copy", Field: "Field", Notice: "Notice",
  Screen: "Screen", Section: "Section", tap: vi.fn(), useToast: () => m.toast }));
import Birth from "../app/birth";

const member = (id: string, role: "parent" | "caregiver", name = id, status: FamilyMember["status"] = "active"): FamilyMember =>
  ({ app_user_id: id, role, status, access_version: 1, display_name: name });
const people = [member("kami", "parent", "Kami"), member("leon", "parent", "Leon"), member("nana", "caregiver", "Grandma"), member("old", "parent", "Old", "left")];
const baby = { id: "c", name: "Baby", due_date: "2026-12-10", birth_date: null, revision: 3, space_id: "fam",
  details: { sex: "girl", expecting_member: "kami", expecting_confirmed: true } } as unknown as Child;

describe("the birth's own answers", () => {
  it("are on her profile's clock: 11:40 PM in Guam is that day", () => {
    // 13:40 UTC is 11:40 PM in Guam.
    expect(birthParts("2026-12-08T13:40:00.000Z", "Pacific/Guam", true)).toEqual({ birth_date: "2026-12-08", birth_time: "23:40" });
    expect(birthParts("2026-12-08T14:10:00.000Z", "Pacific/Guam", true)).toEqual({ birth_date: "2026-12-09", birth_time: "00:10" });
    expect(birthParts("2026-12-08T13:40:00.000Z", "Pacific/Guam", false).birth_time).toBeNull();
  });
  it("read pounds and ounces, blank as nothing", () => {
    expect(gramsFrom("", "")).toBeNull();
    expect(gramsFrom("7", "8")).toBe(3402);
    expect(gramsFrom("7", "")).toBe(3175);
    expect(gramsFrom("7", "16")).toBe("invalid");
    expect(gramsFrom("seven", "")).toBe("invalid");
    expect(gramsFrom("40", "")).toBe("invalid");
  });
  it("send only what she gave", () => {
    expect(birthWrite(baby, "Baby", null, null)).toEqual({});
    expect(birthWrite(baby, "  Mia ", "23:40", 3402)).toEqual({ name: "Mia", details: { birth_time: "23:40", weight_at_birth_g: 3402 } });
    expect(birthWrite(baby, "Baby", null, null, 50.8)).toEqual({ details: { length_at_birth_cm: 50.8 } });
    expect(welcome("")).toBe("Welcome, little one.");
  });
  it("read the hospital's measurements once, for her baby's details and the first Growth entry", () => {
    expect(birthMeasured(noMeasures("imperial"))).toEqual({ grams: null, cm: null, growth: null });
    expect(birthMeasured({ ...noMeasures("imperial"), lb: "7", oz: "8", length: "20", head: "13.5" })).toEqual({ grams: 3402, cm: 50.8,
      growth: { weight: 3.402, weight_unit: "kg", length: 50.8, length_unit: "cm", head: 34.3, head_unit: "cm" } });
    // Head size has no place in the details, so it's only on the entry.
    expect(birthMeasured({ ...noMeasures("metric"), head: "34,5" })).toEqual({ grams: null, cm: null, growth: { head: 34.5, head_unit: "cm" } });
    expect(birthMeasured({ ...noMeasures("metric"), kg: "3.4", length: "50.5" })).toEqual({ grams: 3400, cm: 50.5, growth: { weight: 3.4, weight_unit: "kg", length: 50.5, length_unit: "cm" } });
    expect(birthMeasured({ ...noMeasures("imperial"), lb: "7", oz: "16" })).toEqual({ error: "Check the weight: pounds, and ounces under 16. Or leave it blank." });
    expect(birthMeasured({ ...noMeasures("metric"), kg: "34" })).toEqual({ error: "Check the weight: 0.1 to 10 kg. Or leave it blank." });
    expect(birthMeasured({ ...noMeasures("imperial"), length: "50" })).toEqual({ error: "Check the length: 6 to 31 in. Or leave it blank." });
    expect(birthMeasured({ ...noMeasures("metric"), head: "13.5" })).toEqual({ error: "Check the head size: 20 to 60 cm. Or leave it blank." });
    expect(birthMeasured({ ...noMeasures("imperial"), head: "about 13" })).toEqual({ error: "Check the head size: 8 to 23 in. Or leave it blank." });
  });
  it("carry over to the other units, and are dated at the birth, never ahead of now", () => {
    expect(measuresIn({ ...noMeasures("imperial"), lb: "7", oz: "8", length: "20", head: "13.5" }, "metric")).toMatchObject({ unit: "metric", lb: "", oz: "", kg: "3.402", length: "50.8", head: "34.3" });
    expect(measuresIn({ ...noMeasures("metric"), kg: "3.402", length: "50.8" }, "imperial")).toMatchObject({ unit: "imperial", lb: "7", oz: "8", kg: "", length: "20", head: "" });
    // The exact value rides along, so the smallest weight there is survives a round trip instead of rounding to 99 g.
    const there = measuresIn({ ...noMeasures("metric"), kg: "0.1" }, "imperial"), back = measuresIn(there, "metric");
    expect(back.kg).toBe("0.1");
    expect(birthMeasured(there)).toMatchObject({ grams: 100 });
    expect(birthMeasured(back)).toMatchObject({ grams: 100 });
    // A typo isn't converted into something else: it stays to be fixed.
    const typo = { ...noMeasures("imperial"), length: "50" };
    expect(measuresIn(typo, "metric")).toBe(typo);
    const later = new Date("2026-12-10T00:00:00.000Z");
    expect(birthInstant("2026-12-08", "23:40", "Pacific/Guam", later).toISOString()).toBe("2026-12-08T13:40:00.000Z");
    expect(birthInstant("2026-12-08", null, "Pacific/Guam", later).toISOString()).toBe("2026-12-08T02:00:00.000Z");
    // West of Greenwich too: 11:40 PM in Los Angeles is the next morning in UTC.
    expect(birthInstant("2026-12-08", "23:40", "America/Los_Angeles", later).toISOString()).toBe("2026-12-09T07:40:00.000Z");
    expect(birthInstant("2026-12-08", null, "America/Los_Angeles", later).toISOString()).toBe("2026-12-08T20:00:00.000Z");
    const now = new Date("2026-12-08T00:30:00.000Z");
    expect(birthInstant("2026-12-08", null, "Pacific/Guam", now)).toBe(now);
  });
  it("show on this phone at once and keep going until the API has them", () => {
    const state = { ...emptyState(), bootstrap: { generation: 1, children: [baby] } as unknown as DeviceState["bootstrap"],
      outbox: [{ id: "b", generation: 1, type: "child_birth", child_id: "c", birth_date: "2026-12-08", previous: null, name: "Mia", details: { birth_time: "23:40" } }] } as DeviceState;
    const shown = withPendingBirths(state).bootstrap!.children[0];
    expect(shown).toMatchObject({ name: "Mia", birth_date: "2026-12-08", details: { sex: "girl", birth_time: "23:40" } });
    const mutation = state.outbox[0] as Extract<DeviceState["outbox"][number], { type: "child_birth" }>;
    // The other phone set the same date first: her name and time still go.
    expect(birthExtrasPending({ ...baby, birth_date: "2026-12-08" } as Child, mutation)).toBe(true);
    expect(birthExtrasPending({ ...baby, name: "Mia", details: { birth_time: "23:40" } } as Child, mutation)).toBe(false);
  });
});

describe("what's on the hospital papers (#986)", () => {
  const papers = { place: "Guam Memorial", delivery: "c_section", apgar_1: 8, apgar_5: 9, blood_type: "O+", newborn_screening: true,
    hearing: "recheck", vitamin_k: true, hep_b: true, discharge_weight_g: 3200, discharge_date: "2026-12-12", notes: "Jaundice check Friday." } as const;
  it("reads back exactly what was saved, and nothing typed is nothing saved", () => {
    expect(hospitalRead(hospitalForm(null, "imperial"), "imperial")).toEqual({ hospital: null });
    expect(hospitalRead(hospitalForm(papers, "imperial"), "imperial")).toEqual({ hospital: papers });
    expect(hospitalRead(hospitalForm(papers, "metric"), "metric")).toEqual({ hospital: papers });
    expect(hospitalForm(papers, "imperial")).toMatchObject({ lb: "7", oz: "0.9", apgar1: "8", blood: "O+", home: "2026-12-12" });
    expect(hospitalForm(papers, "metric").kg).toBe("3.2");
    // Pasted with a line break or a control character, it's still one line the API takes (#986 review).
    expect(hospitalRead({ ...hospitalForm(null, "imperial"), place: " Guam\nMemorial\u0007 Hospital\u2028 " }, "imperial")).toEqual({ hospital: { place: "Guam Memorial Hospital" } });
    // Unticked is "not written down", never "not given".
    expect(hospitalRead({ ...hospitalForm(null, "imperial"), place: "  Home ", hepB: false }, "imperial")).toEqual({ hospital: { place: "Home" } });
  });
  it("says what to fix rather than guess, and carries the going-home weight across units", () => {
    expect(hospitalRead({ ...hospitalForm(null, "imperial"), apgar1: "11" }, "imperial")).toEqual({ error: "Check the Apgar scores: each is 0 to 10. Or leave them blank." });
    expect(hospitalRead({ ...hospitalForm(null, "imperial"), apgar5: "nine" }, "imperial")).toHaveProperty("error");
    expect(hospitalRead({ ...hospitalForm(null, "imperial"), lb: "7", oz: "17" }, "imperial")).toHaveProperty("error");
    expect(hospitalRead({ ...hospitalForm(null, "metric"), kg: "32" }, "metric")).toEqual({ error: "Check the going-home weight: 0.1 to 10 kg. Or leave it blank." });
    const typed = { ...hospitalForm(null, "imperial"), lb: "7", oz: "1" }, metric = hospitalIn(typed, "imperial", "metric");
    expect(metric).toMatchObject({ kg: "3.203", lb: "", grams: 3203 });
    expect(hospitalRead(hospitalIn(metric, "metric", "imperial"), "imperial")).toEqual({ hospital: { discharge_weight_g: 3203 } });
    const typo = { ...hospitalForm(null, "imperial"), oz: "17" };
    expect(hospitalIn(typo, "imperial", "metric")).toBe(typo);
  });
  it("go with the birth only when they change something, as just the fields that changed", () => {
    expect(birthWrite(baby, "Baby", null, null, null, undefined)).toEqual({});
    expect(birthWrite(baby, "Baby", null, null, null, { place: "Home" })).toEqual({ details: { hospital: { place: "Home" } } });
    const had = { ...baby, details: { ...baby.details, hospital: { delivery: "vaginal", place: "Home" } } } as Child;
    expect(birthWrite(had, "Baby", null, null, null, { place: "Home" })).toEqual({});
    expect(birthWrite(had, "Baby", null, null, null, { place: null })).toEqual({ details: { hospital: { place: null } } });
    expect(sameHospital({ place: "Home", delivery: "vaginal" }, { delivery: "vaginal", place: "Home" })).toBe(true);
    // Waiting only on the fields it changes: others on the API's copy aren't its to wait for.
    const m = { id: "m", generation: 1, type: "child_birth", child_id: "c", birth_date: "2026-12-08", previous: "2026-12-08", details: { hospital: { place: "Home", apgar_1: null } } } as const;
    expect(birthExtrasPending({ name: "Baby", details: { hospital: { place: "Home", blood_type: "O+" } } }, m)).toBe(false);
    expect(birthExtrasPending({ name: "Baby", details: { hospital: { place: "Home", apgar_1: 8 } } }, m)).toBe(true);
    expect(birthExtrasPending({ name: "Baby", details: {} }, m)).toBe(true);
  });
  it("send only the fields she changed, null for one she emptied, and nothing when untouched (#986 round 4)", () => {
    const opened = { place: "Home", apgar_1: 8, hep_b: false, vitamin_k: false, newborn_screening: false } as const, form = hospitalForm(opened, "imperial");
    expect(hospitalEdit(opened, form, "imperial")).toEqual({ hospital: undefined });
    expect(hospitalEdit(null, hospitalForm(null, "imperial"), "imperial")).toEqual({ hospital: undefined });
    expect(hospitalEdit(opened, { ...form, apgar5: "9" }, "imperial")).toEqual({ hospital: { apgar_5: 9 } });
    // Emptying the fields she sees sends null for just those: never a whole clear, and the false answers aren't in it.
    expect(hospitalEdit(opened, { ...form, place: "", apgar1: "" }, "imperial")).toEqual({ hospital: { place: null, apgar_1: null } });
    expect(hospitalEdit(opened, { ...form, hepB: true }, "imperial")).toEqual({ hospital: { hep_b: true } });
    expect(hospitalEdit(opened, { ...form, apgar1: "12" }, "imperial")).toHaveProperty("error");
  });
  it("apply field by field, as the API does, and undo only what they changed", () => {
    const partner = { place: "GMH", apgar_1: 8, hep_b: false } as const;
    // Neon's first case: her phone never saw the partner's answers; her change to one field leaves them.
    expect(withHospital(partner, { blood_type: "O+" })).toEqual({ ...partner, blood_type: "O+" });
    // Neon's second: clearing the one field she sees leaves the partner's fields and a saved false.
    expect(withHospital(partner, { place: null })).toEqual({ apgar_1: 8, hep_b: false });
    expect(withHospital({ place: "GMH" }, { place: null })).toBeNull();
    expect(withHospital(partner, null)).toBeNull();
    // Undo puts back only the fields the change touched.
    expect(hospitalReverse({ place: "Home", blood_type: "O+" }, partner)).toEqual({ place: "GMH", blood_type: null });
  });
  it("read as plain lines, only what she wrote down", () => {
    expect(hospitalLines(null)).toEqual([]);
    expect(hospitalLines(papers)).toEqual(["Born at Guam Memorial", "C-section", "Apgar 8 at 1 minute, 9 at 5 minutes", "Blood type O+",
      "Done in hospital: newborn screening, vitamin K, hep B shot", "Hearing test needs a recheck", "Went home December 12, 2026 at 7 lb 0.9 oz",
      "Notes: Jaundice check Friday."]);
    expect(hospitalLines({ apgar_5: 9, discharge_weight_g: 3200 }, "kg")).toEqual(["Apgar 9 at 5 minutes", "Went home at 3.2 kg"]);
  });
});

describe("family news", () => {
  it("goes to the other parents by default, never her or someone who left", () => {
    expect(tellable(people, "kami").map((p) => p.app_user_id)).toEqual(["leon", "nana"]);
    expect(defaultRecipients(people, "kami", "kami")).toEqual(["leon"]);
    expect(recipientWords(people, ["leon"])).toBe("Leon");
    expect(recipientWords(people, ["leon", "nana"])).toBe("Leon and Grandma");
  });
  it("lists parents first, and never ticks the person it's about, without hiding her", () => {
    const grandmaFirst = [member("nana", "caregiver", "Grandma"), member("kami", "parent", "Kami"), member("leon", "parent", "Leon"), member("tita", "caregiver", "Tita")];
    expect(tellable(grandmaFirst, "kami").map((p) => p.app_user_id)).toEqual(["leon", "nana", "tita"]);
    // On Leon's phone: Kami is listed (if the profile's creator isn't her, she's one tick away), but not his default.
    expect(tellable(grandmaFirst, "leon").map((p) => p.app_user_id)).toEqual(["kami", "nana", "tita"]);
    expect(defaultRecipients(grandmaFirst, "leon", "kami")).toEqual([]);
    // Her own phone: "about" is her, which changes nothing.
    expect(defaultRecipients(grandmaFirst, "kami", "kami")).toEqual(["leon"]);
  });
  it("says who'll get a notification only when their phone will show it", () => {
    const name = (id: string) => ({ leon: "Leon", nana: "Grandma", tita: "Tita" })[id]!;
    expect(deliveredWords(["leon"], { leon: true }, name)).toBe("Leon will get a notification.");
    expect(deliveredWords(["leon"], { leon: false }, name)).toBe("Leon hasn’t turned on notifications yet, so it’ll be waiting in Håfa Baby.");
    expect(deliveredWords(["leon", "nana", "tita"], { leon: true, nana: false, tita: false }, name))
      .toBe("Leon will get a notification. Grandma and Tita haven’t turned on notifications yet, so it’ll be waiting in Håfa Baby.");
    expect(deliveredWords(["leon", "nana", "tita"], { leon: true, nana: true, tita: true }, name)).toBe("Leon, Grandma and Tita will get a notification.");
    // An API that doesn't say promises nothing.
    expect(deliveredWords(["leon"], undefined, name)).toBe("Sent to Leon.");
    // In Leon's quiet hours, with family news set to wait for them: when it'll come.
    expect(deliveredWords(["leon"], { leon: "after_quiet_hours" }, name, { at: { leon: "2026-12-08T21:00:00Z" }, clock: () => "7:00 AM" }))
      .toBe("Leon will get it at 7:00 AM, after their quiet hours.");
    expect(skippedWords(["nana"], name)).toBe("Grandma is no longer in your family, so the news didn’t go to them.");
  });
  it("hands back what the API said about each person's phone", async () => {
    let state = queueNews(emptyState(), { id: "n", news: "labor", child_id: "c", to: ["leon"], queued_at: new Date().toISOString(), names: { leon: "Leon" } });
    const commit = async (change: (s: DeviceState) => DeviceState) => { state = change(state); };
    const { sent } = await sendPending(state, async () => ({ id: "n", sent_to: ["leon"], push: { leon: false } }), commit);
    expect(sent).toMatchObject([{ item: { id: "n", names: { leon: "Leon" } }, to: ["leon"], push: { leon: false } }]);
  });
  it("needs the API's word and a family she's a parent in", () => {
    expect(newsAvailable({ reminders: { push: true }, spaces: [{ kind: "family", role: "parent" }] } as never)).toBe(false);
    expect(newsAvailable({ reminders: { family_news: true }, spaces: [{ kind: "family", role: "caregiver" }] } as never)).toBe(false);
    expect(newsAvailable({ reminders: { family_news: true }, spaces: [{ kind: "family", role: "parent" }] } as never)).toBe(true);
    // A parent in another family, but a caregiver in this baby's, can't tell this one.
    const two = { reminders: { family_news: true }, spaces: [{ id: "mine", kind: "family", role: "parent" }, { id: "theirs", kind: "family", role: "caregiver" }] } as never;
    expect(newsAvailable(two, "mine")).toBe(true);
    expect(newsAvailable(two, "theirs")).toBe(false);
  });
  it("waits for the birth date to land, keeps going through no signal, and drops what's refused", async () => {
    const at = new Date().toISOString();
    let state = queueNews(queueNews(emptyState(), { id: "n1", news: "birth", child_id: "c", to: ["leon"], queued_at: at }),
      { id: "n2", news: "labor", child_id: "c", to: ["leon"], queued_at: at });
    expect(queueNews(state, { id: "n3", news: "labor", child_id: "c", to: [], queued_at: at })).toBe(state);
    const commit = async (change: (s: DeviceState) => DeviceState) => { state = change(state); };
    const withBirth = { ...state, outbox: [{ id: "b", type: "child_birth", child_id: "c" }] } as unknown as DeviceState;
    expect(readyToSend(withBirth, state.pendingNews![0])).toBe(false);
    const send = vi.fn(async () => { throw new ApiError("offline", 0, true); });
    await sendPending({ ...state, outbox: withBirth.outbox }, send, commit);
    expect(send).toHaveBeenCalledTimes(1); // Only the labor news was ready, and it waits.
    expect(state.pendingNews).toHaveLength(2);
    // The baby gone from this family: it can't go, and she's told rather than left thinking it went.
    const refused = vi.fn(async () => { throw new ApiError("no", 404); });
    const { dropped } = await sendPending(state, refused, commit);
    expect(state.pendingNews).toHaveLength(0);
    // These were queued without names: it doesn't guess one.
    expect(dropped.map((one) => one.message)).toEqual(["Your news couldn’t be sent to the people you picked. Tell them another way if it can’t wait.",
      "Your news couldn’t be sent to the people you picked. Tell them another way if it can’t wait."]);
    state = queueNews(state, { id: "old", news: "labor", child_id: "c", to: ["leon"], queued_at: "2026-11-01T00:00:00.000Z", names: { leon: "Leon" } });
    const ok = vi.fn(async () => ({}));
    const late = await sendPending(state, ok, commit);
    expect(ok).not.toHaveBeenCalled();
    expect(state.pendingNews).toHaveLength(0);
    expect(late.dropped[0].message).toBe("Your news to Leon couldn’t be sent within a day, so it wasn’t. Tell them another way.");
  });
  it("keeps who \"the other parents\" turned out to be before sending, so a retry is the same news to the same people", async () => {
    let state = queueNews(emptyState(), { id: "n", news: "labor", child_id: "c", to: [], parents: true, queued_at: new Date().toISOString() });
    const commit = async (change: (s: DeviceState) => DeviceState) => { state = change(state); };
    let family: FamilyNow = { active: ["kami", "leon"], parents: ["leon"], names: { leon: "Leon" } };
    // The first answer is lost on the way back.
    const send = vi.fn(async () => { throw new ApiError("offline", 0, true); });
    await sendPending(state, send, commit, async () => family);
    expect(state.pendingNews).toMatchObject([{ id: "n", to: ["leon"], names: { leon: "Leon" } }]);
    expect(state.pendingNews![0].parents).toBeUndefined();
    // Someone joins before the retry: it still goes to Leon alone, as the API already has it.
    family = { active: ["kami", "leon", "tita"], parents: ["leon", "tita"], names: { leon: "Leon", tita: "Tita" } };
    const again = vi.fn(async () => ({ sent_to: ["leon"] }));
    await sendPending(state, again, commit, async () => family);
    expect(again).toHaveBeenCalledWith({ id: "n", news: "labor", child_id: "c", to: ["leon"] });
  });
  it("someone left out on a try whose answer is lost is still named when a retry gets through", async () => {
    let state = queueNews(emptyState(), { id: "n", news: "labor", child_id: "c", to: ["leon", "nana"], queued_at: new Date().toISOString(),
      names: { leon: "Leon", nana: "Grandma" } });
    const commit = async (change: (s: DeviceState) => DeviceState) => { state = change(state); };
    const family = async (): Promise<FamilyNow> => ({ active: ["kami", "leon"], parents: ["leon"], names: { leon: "Leon" } });
    // Grandma has left: today's API refuses the whole message, it's read again, and the send to Leon alone loses its answer.
    const first = vi.fn(async (body: { to: string[] }) => {
      throw body.to.includes("nana") ? new ApiError("Choose people in this family", 422) : new ApiError("offline", 0, true);
    });
    const lost = await sendPending(state, first, commit, family);
    expect([lost.sent, lost.dropped]).toEqual([[], []]);
    // Kept on the phone together: the smaller set, and who was left out.
    expect(state.pendingNews).toMatchObject([{ id: "n", to: ["leon"], skipped: ["nana"], names: { nana: "Grandma" } }]);
    // The retry gets through, to Leon, and still says Grandma wasn't told.
    const retry = vi.fn(async () => ({ sent_to: ["leon"], push: { leon: true } }));
    const { sent } = await sendPending(state, retry, commit, family);
    expect(retry).toHaveBeenCalledWith({ id: "n", news: "labor", child_id: "c", to: ["leon"] });
    expect(sent).toMatchObject([{ to: ["leon"], skipped: ["nana"] }]);
    expect(skippedWords(sent[0].skipped, (id) => sent[0].item.names?.[id] ?? id)).toBe("Grandma is no longer in your family, so the news didn’t go to them.");
    expect(state.pendingNews).toEqual([]);
  });
  it("a write that fails partway still says what already happened", async () => {
    const old = "2026-11-01T00:00:00.000Z";
    let state = queueNews(queueNews(emptyState(), { id: "a", news: "labor", child_id: "c", to: ["leon"], queued_at: old, names: { leon: "Leon" } }),
      { id: "b", news: "labor", child_id: "c", to: ["nana"], queued_at: old, names: { nana: "Grandma" } });
    let writes = 0;
    const commit = async (change: (s: DeviceState) => DeviceState) => {
      if (++writes > 1) throw Error("Storage full");
      state = change(state);
    };
    const { dropped } = await sendPending(state, vi.fn(), commit);
    // The first was let go and is said; the second couldn't be, so it's still on the phone and nothing is said of it.
    expect(dropped.map((one) => one.item.id)).toEqual(["a"]);
    expect(state.pendingNews!.map((one) => one.id)).toEqual(["b"]);
  });
  it("too many this hour, or the birth not on the API yet: kept, and tried again later", async () => {
    const at = new Date().toISOString(), now = Date.now();
    let state = queueNews(queueNews(emptyState(), { id: "busy", news: "labor", child_id: "c", to: ["leon"], queued_at: at }),
      { id: "early", news: "birth", child_id: "c", to: ["leon"], queued_at: at });
    const commit = async (change: (s: DeviceState) => DeviceState) => { state = change(state); };
    const send = vi.fn(async (body: { id: string }) => { throw body.id === "busy" ? new ApiError("Please wait", 429) : new NotBornYet(); });
    const { sent, dropped } = await sendPending(state, send, commit, undefined, now);
    expect([sent, dropped]).toEqual([[], []]);
    expect(state.pendingNews!.map((one) => [one.id, new Date(one.hold_until!).getTime() - now])).toEqual([["busy", 300_000], ["early", 60_000]]);
    // Not before then.
    await sendPending(state, send, commit, undefined, now + 1000);
    expect(send).toHaveBeenCalledTimes(2);
  });
  it("someone who left since she picked them: the rest are told, and she's told who wasn't", async () => {
    let state = queueNews(emptyState(), { id: "n", news: "labor", child_id: "c", to: ["leon", "nana"], queued_at: new Date().toISOString(),
      names: { leon: "Leon", nana: "Grandma" } });
    const commit = async (change: (s: DeviceState) => DeviceState) => { state = change(state); };
    const family = async (): Promise<FamilyNow> => ({ active: ["kami", "leon"], parents: ["leon"], names: { leon: "Leon" } });
    // Today's API refuses the whole message for her: it's read again and sent to Leon alone.
    const send = vi.fn(async (body: { to: string[] }) => {
      if (body.to.includes("nana")) throw new ApiError("Choose people in this family", 422);
      return { sent_to: body.to, push: { leon: true } };
    });
    const { sent } = await sendPending(state, send, commit, family);
    expect(send).toHaveBeenLastCalledWith({ id: "n", news: "labor", child_id: "c", to: ["leon"] });
    expect(sent).toMatchObject([{ to: ["leon"], skipped: ["nana"], push: { leon: true } }]);
    expect(state.pendingNews).toEqual([]);
    // The next API sends to who's still here and names the rest.
    state = queueNews(state, { id: "m", news: "labor", child_id: "c", to: ["leon", "nana"], queued_at: new Date().toISOString() });
    const next = await sendPending(state, async () => ({ sent_to: ["leon"], skipped: ["nana"], push: { leon: true } }), commit, family);
    expect(next.sent).toMatchObject([{ to: ["leon"], skipped: ["nana"] }]);
    // Everyone she picked has left: nothing goes, and she's told.
    state = queueNews(state, { id: "o", news: "labor", child_id: "c", to: ["nana"], queued_at: new Date().toISOString(), names: { nana: "Grandma" } });
    const none = await sendPending(state, async () => ({ sent_to: [], skipped: ["nana"] }), commit, family);
    expect(none.dropped[0].message).toBe("Grandma is no longer in your family, so the news didn’t go to them.");
  });
  it("says so when there's no one else in the family to tell", async () => {
    let state = queueNews(emptyState(), { id: "n", news: "labor", child_id: "c", to: [], parents: true, queued_at: new Date().toISOString() });
    const commit = async (change: (s: DeviceState) => DeviceState) => { state = change(state); };
    const { dropped } = await sendPending(state, vi.fn(), commit, async () => ({ active: ["kami"], parents: [], names: {} }));
    expect(dropped[0].message).toBe("No one else is in your family yet, so no one was told.");
  });
});

describe("asking her partner's phone, once", () => {
  const kids = (expecting_member?: string, birth_date: string | null = null) => [{ ...baby, birth_date, details: { expecting_member, expecting_confirmed: false } }];
  const state = (over: Record<string, unknown> = {}) => ({ ...emptyState(), bootstrap: { generation: 1, children: kids("kami"), people: { kami: "Kami", leon: "Leon" },
    reminders: { push: true, family_news: true }, spaces: [{ id: "fam", kind: "family", role: "parent" }] }, ...over }) as unknown as DeviceState;
  it("names who'll tell them, on Leon's phone before the birth, once the family has said it's Kami", () => {
    const said = state();
    said.bootstrap!.children = [{ ...baby, details: { expecting_member: "kami", expecting_confirmed: true } }];
    expect(newsAskFor(said, "leon")).toEqual({ name: "Kami", reason: "So Kami can tell you the moment labor starts, even with Håfa Baby closed." });
    // A guess isn't enough to name her: "So Leon can tell you…" on Kami's phone must never happen.
    expect(newsAskFor(state(), "leon")).toBeNull();
    const leonGuessed = state();
    leonGuessed.bootstrap!.children = kids("leon");
    expect(newsAskFor(leonGuessed, "kami")).toBeNull();
  });
  it("isn't asked of her, after the birth, twice, or with family news off", () => {
    const said = (over: Record<string, unknown> = {}, birth_date: string | null = null) => {
      const one = state(over);
      one.bootstrap!.children = [{ ...baby, birth_date, details: { expecting_member: "kami", expecting_confirmed: true } }];
      return one;
    };
    expect(newsAskFor(said(), "kami")).toBeNull();
    expect(newsAskFor(said({ newsAskSeen: true }), "leon")).toBeNull();
    expect(newsAskFor(said({}, "2026-12-08"), "leon")).toBeNull();
    expect(newsAskFor(said({ reminderPrefs: { quiet_hours: null, kinds: { family_news: { enabled: false } } } }), "leon")).toBeNull();
    // Nobody has said who's expecting: that's asked on the labor and birth screens first.
    const unknown = state();
    unknown.bootstrap!.children = kids(undefined);
    expect(newsAskFor(unknown, "leon")).toBeNull();
  });
});

describe("held, and told with no signal", () => {
  it("waits out the Undo window, then looks up the other parents as it goes", async () => {
    let state = queueNews(emptyState(), { id: "n", news: "labor", child_id: "c", to: [], parents: true, queued_at: new Date().toISOString(),
      hold_until: new Date(Date.now() + 5000).toISOString() });
    const commit = async (change: (s: DeviceState) => DeviceState) => { state = change(state); };
    const send = vi.fn(async () => ({})), parents = vi.fn(async () => ({ active: ["kami", "leon"], parents: ["leon"], names: { leon: "Leon" } }));
    await sendPending(state, send, commit, parents);
    expect(send).not.toHaveBeenCalled();
    await sendPending(state, send, commit, parents, Date.now() + 6000);
    expect(send).toHaveBeenCalledWith({ id: "n", news: "labor", child_id: "c", to: ["leon"] });
    expect(state.pendingNews).toEqual([]);
  });
  it("keeps it when the family can't be read yet", async () => {
    let state = queueNews(emptyState(), { id: "n", news: "labor", child_id: "c", to: [], parents: true, queued_at: new Date().toISOString() });
    const commit = async (change: (s: DeviceState) => DeviceState) => { state = change(state); };
    await sendPending(state, vi.fn(), commit, async () => { throw new ApiError("offline", 0, true); });
    expect(state.pendingNews).toHaveLength(1);
  });
});

describe("the screen", () => {
  let renderer: ReactTestRenderer | undefined;
  const all = (type: string) => renderer!.root.findAll((node) => String(node.type) === type);
  function setup() {
    let state = { ...emptyState(), bootstrap: { generation: 4, profile: { timezone: "Pacific/Guam" }, children: [baby],
      reminders: { push: true, family_news: true }, spaces: [{ id: "fam", kind: "family", role: "parent", generation: 1 }] } } as unknown as DeviceState;
    m.baby = { owner: "kami", get state() { return state; }, sync: vi.fn(), api: { familyMembers: vi.fn(async () => ({ items: people })) },
      commit: vi.fn(async (change: (s: DeviceState) => DeviceState) => { state = change(state); }) };
  }
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); m.toast.mockClear(); m.back.mockClear(); m.params = { id: "c" }; m.reader = false; setup();
    // One fixed moment for every screen test (Dec 10, noon in Guam), so none depends on the day it's run. The tests
    // about a day's edge set their own.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-10T02:00:00.000Z"));
  });
  afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); });
  const mount = async () => { await act(async () => { renderer = create(<Birth />); }); };
  const save = () => act(async () => { await all("Screen")[0].props.footer.props.onPress(); });

  it("saves the day, time, name and weight in one change, and tells Leon by default", async () => {
    await mount();
    expect(all("Choice").map((c) => [c.props.label, c.props.selected])).toEqual([["Leon", true], ["Grandma", false]]);
    await act(async () => { all("Field")[0].props.onChange("Mia"); all("Field")[1].props.onChange("7"); all("Field")[2].props.onChange("8"); });
    expect(all("TimeField")[0].props).toMatchObject({ value: null, placeholder: "Add the time of birth" });
    await act(async () => { all("DateField")[0].props.onChange("2026-12-08"); });
    await act(async () => { all("TimeField")[0].props.onChange("23:40"); });
    await save();
    const [change] = m.baby.state.outbox;
    expect(change).toMatchObject({ type: "child_birth", child_id: "c", birth_date: "2026-12-08", previous: null, name: "Mia",
      details: { birth_time: "23:40", weight_at_birth_g: 3402 } });
    expect(m.baby.state.pendingNews).toMatchObject([{ news: "birth", child_id: "c", to: ["leon"] }]);
    expect(m.toast.mock.calls[0][0]).toBe("Welcome, Mia. Telling Leon.");
    expect(m.back).toHaveBeenCalled();
    expect(m.baby.state.pendingNews[0].hold_until).toBeTruthy();
    // Undo before it's sent: nothing happened, name, time and weight included.
    await act(async () => { await m.toast.mock.calls[0][1].onPress(); });
    expect(m.baby.state.outbox).toHaveLength(0);
    expect(m.baby.state.pendingNews).toHaveLength(0);
  });
  it("makes the hospital's measurements the first Growth entry, at the birth, on the baby, and Undo takes it all back", async () => {
    await mount();
    const field = (label: string) => all("Field").find((one) => one.props.label === label)!;
    await act(async () => { field("lb").props.onChange("7"); field("oz").props.onChange("8"); });
    await act(async () => { field("Length, in").props.onChange("20"); field("Head circumference, in").props.onChange("13.5"); });
    await act(async () => { all("DateField")[0].props.onChange("2026-12-08"); all("TimeField")[0].props.onChange("23:40"); });
    await save();
    const [birth, growth] = m.baby.state.outbox;
    // Settings keeps weight and length as it always has, from the same numbers.
    expect(birth).toMatchObject({ type: "child_birth", details: { birth_time: "23:40", weight_at_birth_g: 3402, length_at_birth_cm: 50.8 } });
    expect(growth).toMatchObject({ type: "save", held_create: true, record: { kind: "growth", child_id: "c", occurred_at: "2026-12-08T13:40:00.000Z",
      data: { weight: 3.402, weight_unit: "kg", length: 50.8, length_unit: "cm", head: 34.3, head_unit: "cm" } } });
    // In the baby's family space, like any other entry of theirs.
    expect(growth.space_id).toBe("fam");
    expect(growth.hold_until).toBeTruthy();
    await act(async () => { await m.toast.mock.calls[0][1].onPress(); });
    expect(m.baby.state.outbox).toHaveLength(0);
  });
  it("once the measurements have gone, Undo removes the entry like any other", async () => {
    await mount();
    await act(async () => { all("Field").find((one) => one.props.label === "Head circumference, in")!.props.onChange("13.5"); });
    await save();
    m.baby.state.outbox[0].sent = true;
    m.baby.state.outbox[1].sent = true;
    const entry = m.baby.state.outbox[1].record.id;
    await act(async () => { await m.toast.mock.calls[0][1].onPress(); });
    expect(m.baby.state.outbox.slice(2).map((change: any) => [change.type, change.record?.id ?? change.birth_date])).toEqual([["child_birth", null], ["delete", entry]]);
  });
  it("takes kilograms and centimetres, carrying over what's typed", async () => {
    await mount();
    await act(async () => { all("Field").find((one) => one.props.label === "lb")!.props.onChange("7"); });
    await act(async () => { all("Chips")[0].props.onChange("metric"); });
    expect(all("Field").find((one) => one.props.label === "kg")!.props.value).toBe("3.175");
    await act(async () => { all("Chips").find((one) => one.props.label === "Birth length unit")!.props.onChange("cm"); });
    await act(async () => { all("Field").find((one) => one.props.label === "Length, cm")!.props.onChange("50"); });
    await save();
    expect(m.baby.state.outbox[0].details).toMatchObject({ weight_at_birth_g: 3175, length_at_birth_cm: 50 });
    expect(m.baby.state.outbox[1].record.data).toEqual({ weight: 3.175, weight_unit: "kg", length: 50, length_unit: "cm" });
  });
  it("says when a measurement can't be read, and saves nothing", async () => {
    await mount();
    await act(async () => { all("Field").find((one) => one.props.label === "Head circumference, in")!.props.onChange("34"); });
    await save();
    expect(m.toast.mock.calls[0][0]).toBe("Check the head size: 8 to 23 in. Or leave it blank.");
    expect(m.baby.state.outbox).toHaveLength(0);
    // A units switch with something unreadable says so, and keeps the units and what she typed.
    await act(async () => { all("Chips")[0].props.onChange("metric"); });
    expect(m.toast.mock.calls[1][0]).toBe("Check the head size: 8 to 23 in. Or leave it blank.");
    expect(all("Chips")[0].props.value).toBe("imperial");
    expect(all("Field").find((one) => one.props.label === "Head circumference, in")!.props.value).toBe("34");
  });
  it("saves what Settings already had exactly as it was, when she doesn't change it", async () => {
    m.baby.state.bootstrap.children = [{ ...baby, details: { ...baby.details, weight_at_birth_g: 3500, length_at_birth_cm: 52 } }];
    await mount();
    // Shown rounded, as 7 lb 11.5 oz and 20.5 in, but those aren't what's sent.
    expect(all("Field").find((one) => one.props.label === "Length, in")!.props.value).toBe("20.5");
    await save();
    expect(m.baby.state.outbox[0].details).toMatchObject({ weight_at_birth_g: 3500, length_at_birth_cm: 52 });
  });
  it("keeps the names she saw, so the result can say who'll get a notification", async () => {
    await mount();
    await save();
    expect(m.baby.state.pendingNews[0].names).toEqual({ leon: "Leon", nana: "Grandma" });
  });
  it("on Leon's phone, lists Kami unticked (she gave birth) rather than hiding her", async () => {
    m.baby.owner = "leon";
    m.baby.state.bootstrap.children = [baby];
    await mount();
    expect(all("Choice").map((c) => [c.props.label, c.props.selected])).toEqual([["Kami", false], ["Grandma", false]]);
  });
  it("is a parent's to save: a caregiver is told so and has no Save (#986 review)", async () => {
    m.baby.state.bootstrap.spaces = [{ id: "fam", kind: "family", role: "caregiver", generation: 1 }];
    await mount();
    expect(all("Notice")[0].props.children).toBe("Only a parent can add the birth. You can log for the baby once it’s added.");
    expect(all("Screen")[0].props.footer).toBeUndefined();
  });
  it("opened for a baby who's no longer on this phone, it says so and records nothing on another baby", async () => {
    const other = { ...baby, id: "other", name: "Leo" } as Child;
    m.baby.state.bootstrap.children = [other];
    await mount();
    expect(all("Notice")[0].props.children).toContain("This baby’s profile isn’t on this phone any more");
    expect(all("Screen")[0].props.footer).toBeUndefined();
    expect(all("Field")).toHaveLength(0);
    expect(m.baby.state.outbox).toHaveLength(0);
  });
  it("opened with no baby named, it takes the one still expected", async () => {
    m.params = {};
    m.baby.state.bootstrap.children = [{ ...baby, id: "born", birth_date: "2026-01-01" }, baby];
    await mount();
    await save();
    expect(m.baby.state.outbox[0]).toMatchObject({ type: "child_birth", child_id: "c" });
  });
  it("unticking \"Your partner\" while the family is loading stays unticked once it's read", async () => {
    let finish!: (value: { items: FamilyMember[] }) => void;
    m.baby.api.familyMembers = vi.fn(() => new Promise((done) => { finish = done; }));
    await mount();
    expect(all("Choice").map((c) => [c.props.label, c.props.selected])).toEqual([["Your partner", true]]);
    await act(async () => { all("Choice")[0].props.onPress(); });
    await act(async () => { finish({ items: people }); });
    // Leon is listed, and not ticked: her "no" stands.
    expect(all("Choice").map((c) => [c.props.label, c.props.selected])).toEqual([["Leon", false], ["Grandma", false]]);
    await save();
    expect(m.baby.state.pendingNews ?? []).toHaveLength(0);
  });
  it("ticked again while loading, it's her partners once the family's read", async () => {
    let finish!: (value: { items: FamilyMember[] }) => void;
    m.baby.api.familyMembers = vi.fn(() => new Promise((done) => { finish = done; }));
    await mount();
    await act(async () => { all("Choice")[0].props.onPress(); });
    await act(async () => { all("Choice")[0].props.onPress(); });
    await act(async () => { finish({ items: people }); });
    expect(all("Choice").map((c) => [c.props.label, c.props.selected])).toEqual([["Leon", true], ["Grandma", false]]);
  });
  it("starts with no time, and sends one only if she chose it", async () => {
    await mount();
    await act(async () => { all("DateField")[0].props.onChange("2026-12-07"); });
    await save();
    expect(m.baby.state.outbox[0]).toMatchObject({ birth_date: "2026-12-07" });
    expect(m.baby.state.outbox[0].details).toBeUndefined();
  });
  it("a time she set can be taken back off", async () => {
    await mount();
    await act(async () => { all("TimeField")[0].props.onChange("04:10"); });
    await act(async () => { all("Button").find((n) => n.props.title === "Remove the time")!.props.onPress(); });
    expect(all("TimeField")[0].props.value).toBeNull();
  });
  it("won't take a time today that hasn't come yet", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-08T00:00:00.000Z")); // 10:00 AM, Dec 8, in Guam.
    await mount();
    await act(async () => { all("TimeField")[0].props.onChange("23:40"); });
    await save();
    // Said in a toast, so nothing on the form moves under her thumb (UI-07, #1009).
    expect(m.toast.mock.calls.at(-1)![0]).toContain("That time hasn’t come yet today");
    expect(all("Notice")).toEqual([]);
    expect(m.baby.state.outbox).toHaveLength(0);
    vi.useRealTimers();
  });
  it("with VoiceOver on, holds the news as long as Undo is really on screen", async () => {
    m.reader = true;
    await mount();
    const before = Date.now();
    await save();
    const hold = new Date(m.baby.state.pendingNews[0].hold_until).getTime() - before, until = m.toast.mock.calls[0][1].until - before;
    expect(hold).toBeGreaterThanOrEqual(20_500);
    expect(hold).toBeLessThan(21_500);
    // Undo goes from the toast before the news leaves the phone, never after.
    expect(until).toBeGreaterThanOrEqual(20_000);
    expect(until).toBeLessThan(hold);
    // Worked out once: the news leaves exactly half a second after Undo goes, however long the save took.
    expect(hold - until).toBe(500);
  });
  it("until the family says who's expecting, asks, and ticks nobody", async () => {
    // Kami added the pregnancy, so the API guessed her, but nobody has said so: on her own phone that's not settled.
    m.baby.state.bootstrap.children = [{ ...baby, details: { expecting_member: "kami", expecting_confirmed: false } }];
    await mount();
    expect(all("ExpectingAsk")).toHaveLength(1);
    expect(all("Choice").map((c) => [c.props.label, c.props.selected])).toEqual([["Leon", false], ["Grandma", false]]);
    // She answers Me (the profile updates): Leon is ticked, as her partner.
    m.baby.state.bootstrap.children = [baby];
    await act(async () => { renderer!.update(<Birth />); });
    expect(all("ExpectingAsk")).toHaveLength(0);
    expect(all("Choice").map((c) => [c.props.label, c.props.selected])).toEqual([["Leon", true], ["Grandma", false]]);
  });
  it("on Leon's phone, an unconfirmed guess of Kami is still a guess: he's asked too, and nobody is ticked", async () => {
    m.baby.owner = "leon";
    m.baby.state.bootstrap.children = [{ ...baby, details: { expecting_member: "kami", expecting_confirmed: false } }];
    await mount();
    expect(all("ExpectingAsk")).toHaveLength(1);
    expect(all("Choice").map((c) => [c.props.label, c.props.selected])).toEqual([["Kami", false], ["Grandma", false]]);
  });
  it("Leon added the pregnancy (the API guessed him): on Kami's phone she's asked, and Leon isn't treated as expecting", async () => {
    m.baby.state.bootstrap.children = [{ ...baby, details: { expecting_member: "leon", expecting_confirmed: false } }];
    await mount();
    expect(all("ExpectingAsk")).toHaveLength(1);
    // Leon listed, not ticked until she says, and not hidden as "the one in labor".
    expect(all("Choice").map((c) => [c.props.label, c.props.selected])).toEqual([["Leon", false], ["Grandma", false]]);
  });
  it("the same, with no signal: \"Your partner\" is offered, and goes to Leon when it's sent", async () => {
    const leonGuessed = { ...baby, details: { expecting_member: "leon", expecting_confirmed: false } } as Child;
    m.baby.state.bootstrap.children = [leonGuessed];
    m.baby.api.familyMembers = vi.fn(async () => { throw new ApiError("offline", 0, true); });
    await mount();
    expect(all("Choice").map((c) => [c.props.label, c.props.selected])).toEqual([["Your partner", true]]);
    await save();
    expect(m.baby.state.pendingNews).toMatchObject([{ news: "birth", parents: true }]);
    // What the runner resolves "your partner" to once it can read the family: Leon, not "No one else is in your family".
    expect(partnersFor(people, "kami", leonGuessed)).toEqual(["leon"]);
  });
  it("lists Leon above Grandma whatever order the family comes in", async () => {
    m.baby.api.familyMembers = vi.fn(async () => ({ items: [people[2], people[0], people[1]] }));
    await mount();
    expect(all("Choice").map((c) => c.props.label)).toEqual(["Leon", "Grandma"]);
  });
  it("with no signal, still tells her partner once she's back online", async () => {
    m.baby.api.familyMembers = vi.fn(async () => { throw new ApiError("offline", 0, true); });
    await mount();
    expect(all("Choice").map((c) => [c.props.label, c.props.selected])).toEqual([["Your partner", true]]);
    await save();
    expect(m.baby.state.pendingNews).toMatchObject([{ news: "birth", to: [], parents: true }]);
    expect(m.toast.mock.calls[0][0]).toBe("Welcome, Baby. Telling your partner.");
  });
  it("saves the birth alone: no photos ride with it, and photos of the baby added offline stay when the birth is undone (Dec 9)", async () => {
    m.baby.api.familyMembers = vi.fn(async () => { throw new ApiError("offline", 0, true); });
    await mount();
    // The screen is as it was: nothing on it picks photos, and Save is still the only thing that saves.
    expect(all("Button")).toHaveLength(0);
    expect(all("Screen")[0].props.footer.props.title).toBe("Save");
    await act(async () => { all("Field")[0].props.onChange("Mia"); });
    await save();
    expect(m.baby.state.outbox.map((change: any) => change.type)).toEqual(["child_birth"]);
    m.baby.state.bootstrap.children = withPendingBirths(m.baby.state).bootstrap!.children;
    // From Today's welcome, with no signal: a moment with a photo waits on this phone, like any other.
    const photo = { id: "f1", uri: "file:///mia.jpg", name: "mia.jpg", mime_type: "image/jpeg" },
      moment = { id: "moment", kind: "journal", title: "Journal", body: "", child_id: "c", occurred_at: "2026-12-10T02:00:00.000Z", data: { moment: true } };
    await act(async () => { await m.baby.commit((s: DeviceState) => addMutation(s, { id: "m1", generation: 4, type: "save", record: moment, files: [photo] } as never)); });
    await act(async () => { await m.toast.mock.calls[0][1].onPress(); });
    // Undo takes back the birth and its news only. Her photos are kept, on a moment for the baby, still waiting to upload.
    expect(m.baby.state.bootstrap.children[0]).toMatchObject({ name: "Baby", birth_date: null });
    expect(m.baby.state.outbox.map((change: any) => [change.type, change.record?.id])).toEqual([["save", "moment"]]);
    expect(m.baby.state.outbox[0].files).toEqual([photo]);
    expect(m.baby.state.pendingNews).toHaveLength(0);
  });
  it("undoes before it's sent, leaving the profile as it was", async () => {
    await mount();
    await act(async () => { all("Field")[0].props.onChange("Mia"); });
    await save();
    m.baby.state.bootstrap.children = withPendingBirths(m.baby.state).bootstrap!.children;
    await act(async () => { await m.toast.mock.calls[0][1].onPress(); });
    expect(m.baby.state.bootstrap.children[0]).toMatchObject({ name: "Baby", birth_date: null, details: { sex: "girl" } });
    expect(m.baby.state.bootstrap.children[0].details.birth_time).toBeUndefined();
  });
  it("adds Grandma in one tap, or tells no one", async () => {
    await mount();
    await act(async () => { all("Choice")[1].props.onPress(); });
    await act(async () => { all("Choice")[0].props.onPress(); });
    await save();
    expect(m.baby.state.pendingNews[0].to).toEqual(["nana"]);
  });
  it("just the day, with nothing else, still works", async () => {
    await mount();
    await act(async () => { all("DateField")[0].props.onChange("2026-12-07"); });
    await act(async () => { all("Choice")[0].props.onPress(); });
    await save();
    expect(m.baby.state.outbox[0]).toMatchObject({ birth_date: "2026-12-07" });
    expect(m.baby.state.outbox[0].details).toBeUndefined();
    // No measurements, no Growth entry: the flow is as short as it was.
    expect(m.baby.state.outbox).toHaveLength(1);
    expect(m.baby.state.pendingNews ?? []).toHaveLength(0);
  });
  it("undoes by going back the same way once the request has begun, because the API may have it", async () => {
    await mount();
    await save();
    m.baby.state.outbox[0].sent = true;
    await act(async () => { await m.toast.mock.calls[0][1].onPress(); });
    expect(m.baby.state.outbox.map((c: any) => [c.birth_date, c.previous])).toEqual([[expect.any(String), null], [null, m.baby.state.outbox[0].birth_date]]);
  });
  it("undoes the name, time and weight too, sent or not", async () => {
    await mount();
    await act(async () => { all("Field")[0].props.onChange("Mia"); all("Field")[1].props.onChange("7"); all("DateField")[0].props.onChange("2026-11-14"); all("TimeField")[0].props.onChange("04:10"); });
    await save();
    // As the provider shows it while it waits.
    const shown = withPendingBirths(m.baby.state).bootstrap!.children[0];
    expect(shown).toMatchObject({ name: "Mia", details: { birth_time: expect.any(String), weight_at_birth_g: 3175 } });
    m.baby.state.bootstrap.children = [shown];
    m.baby.state.outbox[0].sent = true;
    await act(async () => { await m.toast.mock.calls[0][1].onPress(); });
    expect(m.baby.state.outbox[1]).toMatchObject({ birth_date: null, name: "Baby", details: { birth_time: null, weight_at_birth_g: null } });
  });
  it("starts on the family's day, not the phone's", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-08T14:30:00.000Z")); // Dec 9, 12:30 AM in Guam.
    await mount();
    await save();
    expect(m.baby.state.outbox[0]).toMatchObject({ birth_date: "2026-12-09" });
    vi.useRealTimers();
  });
  it("says why when this phone can't keep it, and stays open", async () => {
    await mount();
    m.baby.commit = vi.fn(async () => { throw Error("Restore your private device data before saving."); });
    await save();
    expect(m.toast).toHaveBeenLastCalledWith("Restore your private device data before saving.");
    expect(all("Notice")).toEqual([]);
    expect(m.back).not.toHaveBeenCalled();
  });
  it("keeps the hospital papers folded away last, and sends them only when she fills them in", async () => {
    await mount();
    const section = all("Disclosure")[0];
    expect(section.props).toMatchObject({ title: "Add more from the hospital papers" });
    expect(section.props.startOpen).toBeFalsy();
    // Nothing comes after it, so opening it never moves what she's filled in (UI-07).
    const screen = all("Screen")[0].props.children.flat(Infinity).filter(Boolean);
    expect(screen[screen.length - 1].props.title).toBe("Add more from the hospital papers");
    await save();
    expect(m.baby.state.outbox[0].details).toBeUndefined();
  });
  it("saves the hospital's answers with the birth, in its units, and Undo takes them back", async () => {
    await mount();
    await act(async () => { all("HospitalFields")[0].props.onChange({ place: "Guam Memorial", apgar1: "8", apgar5: "9", hepB: true, lb: "7", oz: "1" }); });
    // A units switch carries the going-home weight too.
    await act(async () => { all("Chips")[0].props.onChange("metric"); });
    expect(all("HospitalFields")[0].props).toMatchObject({ unit: "metric", form: { kg: "3.203" } });
    await save();
    expect(m.baby.state.outbox[0]).toMatchObject({ type: "child_birth", details: { hospital: { place: "Guam Memorial", apgar_1: 8, apgar_5: 9, hep_b: true, discharge_weight_g: 3203 } },
      previous_details: { hospital: { place: null, apgar_1: null, apgar_5: null, hep_b: null, discharge_weight_g: null } } });
    await act(async () => { await m.toast.mock.calls[0][1].onPress(); });
    expect(m.baby.state.outbox).toHaveLength(0);
  });
  it("a closed section never clears the other parent's answers that arrived while it was open (CodeRabbit on #1000)", async () => {
    await mount();
    m.baby.state.bootstrap.children = [{ ...baby, details: { ...baby.details, hospital: { place: "Guam Memorial", apgar_1: 8 } } }];
    await save();
    expect(m.baby.state.outbox[0].details).toBeUndefined();
  });
  it("what she changes goes over the other parent's answers, which stay (CodeRabbit on #1000)", async () => {
    await mount();
    m.baby.state.bootstrap.children = [{ ...baby, details: { ...baby.details, hospital: { place: "Guam Memorial", apgar_1: 8 } } }];
    await act(async () => { all("HospitalFields")[0].props.onChange({ hepB: true }); });
    await save();
    // Only her change goes; the API, and this phone meanwhile, put it over the other parent's answers.
    expect(m.baby.state.outbox[0].details).toEqual({ hospital: { hep_b: true } });
    expect(withPendingBirths(m.baby.state).bootstrap!.children[0].details!.hospital).toEqual({ place: "Guam Memorial", apgar_1: 8, hep_b: true });
  });
  it("says when an Apgar can't be read, and saves nothing", async () => {
    await mount();
    await act(async () => { all("HospitalFields")[0].props.onChange({ apgar1: "12" }); });
    await save();
    expect(m.toast.mock.calls[0][0]).toBe("Check the Apgar scores: each is 0 to 10. Or leave them blank.");
    expect(m.baby.state.outbox).toHaveLength(0);
  });
  it("says when the weight can't be read, and saves nothing", async () => {
    await mount();
    await act(async () => { all("Field")[2].props.onChange("17"); });
    await save();
    // In a toast: nothing on the screen moves for it (UI-07).
    expect(m.toast.mock.calls[0][0]).toContain("Check the weight");
    expect(all("Notice")).toHaveLength(0);
    expect(m.baby.state.outbox).toHaveLength(0);
  });
});

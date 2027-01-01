import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BabyRecord, Child } from "./models";

const m = vi.hoisted(() => ({ params: {} as { child?: string }, children: [] as unknown[], spaces: undefined as unknown, care: [] as unknown[], growth: [] as unknown[],
  events: [] as unknown[], tips: [] as unknown[], tipsFor: [] as unknown[],
  kept: () => Promise.resolve(true as boolean), careError: "", growthError: "", refresh: vi.fn(async (_options?: { keepError?: boolean }) => undefined), selected: null as string | null,
  read: true, reads: [] as { kinds?: string[]; poll?: boolean; skip?: boolean }[],
  care_: (options: { kinds?: string[]; poll?: boolean; skip?: boolean } = {}) => {
    m.reads.push(options);
    const growth = !!options.kinds?.includes("growth");
    return { all: options.skip ? [] : growth ? m.growth : m.care, read: m.read, error: growth ? m.growthError : m.careError, loading: false, refresh: m.refresh };
  }, push: vi.fn(), navigate: vi.fn(), addVisit: vi.fn(), online: true, ask: true, now: new Date("2026-12-25T06:00:00+10:00") }));
vi.mock("react-native", () => ({ View: "View", Text: "Text", Linking: { openURL: vi.fn(async () => undefined) }, useWindowDimensions: () => ({ fontScale: 1 }) }));
vi.mock("expo-router", () => ({ router: { push: m.push, navigate: m.navigate }, useLocalSearchParams: () => m.params }));
vi.mock("@/lib/context", () => ({ useBaby: () => ({ online: m.online, unreachable: false, units: "us", state: { selectedChild: m.selected, outbox: [], bootstrap: {
  children: m.children, spaces: m.spaces, personal_space_id: "p", ask_consent_version: m.ask ? 2 : undefined, profile: { timezone: "Pacific/Guam", ai_consent: true, ai_consent_version: 2 } } } }) }));
vi.mock("@/lib/today-care", () => ({ useTodayCare: m.care_ }));
vi.mock("../lib/today-care", () => ({ useTodayCare: m.care_ }));
vi.mock("../lib/use-timing-tips", () => ({ useTimingTips: (...args: unknown[]) => { m.tipsFor = args; return { rows: m.tips }; } }));
vi.mock("../lib/outbox", () => ({ pendingRecords: () => m.events }));
vi.mock("../lib/use-events", () => ({ keepEvents: () => m.kept() }));
vi.mock("../lib/visit-titles", () => ({ useVisitInfo: () => () => undefined }));
vi.mock("../components/add-visit", () => ({ useAddVisit: () => m.addVisit }));
vi.mock("../components/call-contact", () => ({ CallContact: "CallContact" }));
vi.mock("../components/care-glance", () => ({ useMinuteClock: () => m.now }));
vi.mock("../components/disclosure", () => ({ Disclosure: ({ children, ...props }: { children: React.ReactNode }) => React.createElement("Disclosure", props, children) }));
vi.mock("../components/health-note", () => ({ HealthNote: "HealthNote" }));
vi.mock("../components/medical-source", () => ({ MedicalSource: "MedicalSource" }));
vi.mock("../components/record-row", () => ({ kindIcon: {} }));
vi.mock("../components/ui", () => ({ Button: "Button", Copy: "Copy", Grouped: "Grouped", Notice: "Notice", Row: "Row", Section: "Section",
  Screen: ({ children, ...props }: { children: React.ReactNode }) => React.createElement("Screen", props, children) }));
import AgeScreen from "../app/age";
import { feverLine } from "./age-guide";
import { typicalNote } from "./this-week";

const juniper = { id: "juniper", name: "Juniper", revision: 1, birth_date: "2026-12-04", due_date: null, space_id: "f",
  details: { doctor: { name: "Dr. Cruz", phone: "671-555-0100" } } } as unknown as Child;
const row = (id: string, kind: BabyRecord["kind"], occurred_at: string, data: BabyRecord["data"] = {}, child_id = "juniper"): BabyRecord =>
  ({ id, kind, title: "", body: "", child_id, occurred_at, data, revision: 1, created_at: occurred_at, updated_at: occurred_at }) as BabyRecord;
const family = (role: "parent" | "caregiver") => [{ id: "p", kind: "personal", role: "parent" }, { id: "f", kind: "family", role }];
let renderer: ReactTestRenderer | undefined;
const mount = () => act(async () => { renderer = create(<AgeScreen />); });
const words = () => JSON.stringify(renderer!.toJSON());
const all = (type: string) => renderer!.root.findAll((n) => String(n.type) === type);
const sections = () => all("Section").map((n) => n.props.title);
const buttons = () => all("Button").map((n) => n.props.title);
/** What a part of the page says, in order: titles, details and words. */
const textIn = (node: ReturnType<typeof all>[number]) => node.findAll((n) => typeof n.type === "string")
  .flatMap((n) => [n.props.title, n.props.detail, typeof n.props.children === "string" ? n.props.children : ""]).filter(Boolean).join(" | ");
const rowTitled = (title: string) => all("Row").find((n) => n.props.title === title);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.assign(m, { params: { child: "juniper" }, children: [juniper], spaces: family("parent"), care: [], growth: [], events: [], tips: [], online: true, ask: true, read: true, reads: [], kept: () => Promise.resolve(true), careError: "", growthError: "", selected: null,
    now: new Date("2026-12-25T06:00:00+10:00") });
  m.push.mockClear(); m.navigate.mockClear(); m.addVisit.mockClear(); m.refresh.mockClear();
});
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); });

describe("Juniper at 3 weeks", () => {
  it("goes in the agreed order, opening what's common with the note, and calls 911 first", async () => {
    await mount();
    expect(all("Screen")[0].props).toMatchObject({ title: "Juniper at 3 weeks", subtitle: "Juniper · born Dec 4" });
    expect(sections()).toEqual(["Right now", "Common around 3 weeks", "Next checkup", "Keeping safe", "When to call the doctor", "Saved for this age"]);
    expect(words()).toContain(typicalNote);
    const call = all("Section").find((n) => n.props.title === "When to call the doctor")!, said = textIn(call);
    expect(said.indexOf("Call 911")).toBeLessThan(said.indexOf(feverLine.text));
    expect(said).toContain("Any time you’re worried, call the doctor.");
    expect(all("CallContact")[0].props.line).toMatchObject({ heading: "Juniper’s doctor", contact: { phone: "671-555-0100" } });
    expect(all("HealthNote")).toHaveLength(1);
    expect(all("Disclosure")[0].props.title).toBe("Sources");
  });
  it("shows her latest logs once each, never a count, total or comparison", async () => {
    m.care = [row("f1", "feeding", "2026-12-25T01:40:00+10:00", { method: "breast", side: "left" }), row("f0", "feeding", "2026-12-24T23:00:00+10:00", { method: "bottle" }),
      row("d1", "diaper", "2026-12-25T02:00:00+10:00", { type: "wet" }), row("d0", "diaper", "2026-12-25T00:00:00+10:00", { type: "dirty" })];
    m.growth = [row("g1", "growth", "2026-12-20T10:00:00+10:00", { weight: 8.125, weight_unit: "lb" })];
    await mount();
    const facts = all("Row").map((n) => n.props.title);
    expect(facts.slice(0, 4)).toEqual(["Last feed 1:40 AM", "Last diaper 2:00 AM", "Latest weight 8\u00A0lb\u00A02\u00A0oz", "Next visit around Jan 4, 2027"]);
    const rightNow = textIn(all("Section")[0]);
    expect(rightNow).not.toMatch(/\b\d+ (feeds?|diapers?)\b|today|percentile|average|on track|behind|normal/i);
    await act(async () => rowTitled("Last feed 1:40 AM")!.props.onPress());
    expect(m.push).toHaveBeenCalledWith({ pathname: "/record/[id]", params: { id: "f1" } });
  });
  it("offers a parent the question, the calendar and a way to add weeks at birth", async () => {
    await mount();
    expect(buttons()).toEqual(expect.arrayContaining(["Write a question for it", "Add to calendar", "Born early? Add weeks at birth"]));
    await act(async () => all("Button").find((n) => n.props.title === "Add to calendar")!.props.onPress());
    expect(m.addVisit).toHaveBeenCalledWith(expect.objectContaining({ title: "1-month well visit" }), "juniper", "2027-01-04", "2026-12-04");
  });
  it("opens the profile's edit form, not its overview, to add weeks at birth or the birth date", async () => {
    await mount();
    await act(async () => all("Button").find((n) => n.props.title === "Born early? Add weeks at birth")!.props.onPress());
    expect(m.push).toHaveBeenCalledWith({ pathname: "/child", params: { id: "juniper", edit: "1", field: "weeks" } });
    await act(async () => renderer!.unmount());
    m.children = [{ ...juniper, birth_date: null, due_date: "2027-02-01" }];
    await mount();
    await act(async () => all("Button").find((n) => n.props.title === "Add the birth date")!.props.onPress());
    expect(m.push).toHaveBeenCalledWith({ pathname: "/child", params: { id: "juniper", edit: "1" } });
  });
  it("lists up to three of her saved posts, each opening its own, and says so quietly when there are none", async () => {
    await mount();
    expect(words()).toContain("Tips you save for this age show up here.");
    await act(async () => renderer!.unmount());
    m.tips = ["a", "b", "c", "d"].map((id) => ({ ...row(id, "source", "2026-12-20T00:00:00+10:00"), title: `Tip ${id}` }));
    await mount();
    const saved = all("Section").find((n) => n.props.title === "Saved for this age")!;
    expect(saved.findAll((n) => String(n.type) === "Row").map((n) => n.props.title)).toEqual(["Tip a", "Tip b", "Tip c", "See all in Saved"]);
    await act(async () => rowTitled("Tip b")!.props.onPress());
    expect(m.push).toHaveBeenCalledWith({ pathname: "/record/[id]", params: { id: "b" } });
    await act(async () => rowTitled("See all in Saved")!.props.onPress());
    expect(m.navigate).toHaveBeenCalledWith({ pathname: "/library", params: expect.objectContaining({ view: "now" }) });
    expect(m.navigate.mock.calls[0][0].params).not.toHaveProperty("child");
  });
  it("in a two-baby family with the other baby on Today, lists her posts but doesn't send her to Saved's For now", async () => {
    m.children = [juniper, { ...juniper, id: "kai", name: "Kai" }];
    m.selected = "kai";
    m.tips = ["a", "b", "c", "d"].map((id) => ({ ...row(id, "source", "2026-12-20T00:00:00+10:00"), title: `Tip ${id}` }));
    await mount();
    expect(rowTitled("Tip a")).toBeDefined();
    // Hers and the ones for no one in particular, never the other baby's.
    expect(m.tipsFor).toEqual([expect.objectContaining({ id: "juniper" }), "now", 5, expect.any(Date), true]);
    expect(rowTitled("See all in Saved")).toBeUndefined();
  });
  it("waits for the calendar read before saying a checkup isn't booked or offering to add it, except offline", async () => {
    let answer!: (value: boolean) => void;
    m.kept = () => new Promise((resolve) => { answer = resolve; });
    await mount();
    const visit = () => all("Row").find((n) => String(n.props.title).startsWith("Next visit"))!.props.detail;
    expect(visit()).toBe("1-month well visit");
    expect(buttons()).not.toContain("Add to calendar");
    await act(async () => answer(true));
    expect(visit()).toBe("1-month well visit · not booked yet");
    expect(buttons()).toContain("Add to calendar");
    await act(async () => renderer!.unmount());
    m.kept = () => Promise.reject(new Error("no signal"));
    await mount();
    expect(buttons()).toContain("Add to calendar");
    await act(async () => renderer!.unmount());
    m.kept = () => new Promise(() => undefined); m.online = false;
    await mount();
    expect(buttons()).toContain("Add to calendar");
  });
  it("says when the logs couldn't be read and there's nothing on the phone, with Try again", async () => {
    m.careError = "No connection"; m.growthError = "No connection";
    await mount();
    expect(words()).toContain("The latest logs couldn’t be read");
    await act(async () => all("Button").find((n) => n.props.title === "Try again")!.props.onPress());
    expect(m.refresh).toHaveBeenCalledTimes(2);
    // The message and its button stay put while it tries, so nothing jumps.
    expect(m.refresh).toHaveBeenCalledWith({ keepError: true });
    await act(async () => renderer!.unmount());
    // The weight from the birth details isn't a log: a failed read is still said.
    m.careError = ""; m.children = [{ ...juniper, details: { weight_at_birth_g: 3200 } }];
    await mount();
    expect(words()).toContain("The latest logs couldn’t be read");
    m.careError = "No connection"; m.children = [juniper];
    await act(async () => renderer!.unmount());
    // What the phone has still shows, and nothing says it's missing.
    m.care = [row("f1", "feeding", "2026-12-25T01:40:00+10:00", { method: "bottle" })];
    m.growth = [row("g1", "growth", "2026-12-20T10:00:00+10:00", { weight: 8.125, weight_unit: "lb" })];
    await mount();
    expect(words()).not.toContain("couldn’t be read");
    expect(rowTitled("Last feed 1:40 AM")).toBeDefined();
  });
  it("keeps each fact's row in place while the logs are read, reads once with no polling, and skips feeds from 4", async () => {
    m.read = false;
    m.care = [row("f1", "feeding", "2026-12-25T01:40:00+10:00", { method: "bottle" })];
    await mount();
    const rows = all("Row").slice(0, 4);
    expect(rows.map((n) => n.props.title)).toEqual(["Last feed 1:40 AM", "Last diaper", "Sleep", "Latest weight"]);
    expect(rows.slice(1).map((n) => [n.props.detail, n.props.onPress])).toEqual(Array(3).fill(["Checking the logs…", undefined]));
    expect(m.reads.every((read) => read.poll === false || read.kinds?.includes("growth"))).toBe(true);
    expect(m.reads.some((read) => !read.kinds && read.poll === false && !read.skip)).toBe(true);
    await act(async () => renderer!.unmount());
    m.online = false;
    await mount();
    expect(words()).not.toContain("Checking the logs");
    await act(async () => renderer!.unmount());
    m.online = true; m.reads = [];
    m.children = [{ ...juniper, birth_date: "2022-06-01" }];
    await mount();
    expect(m.reads.find((read) => !read.kinds)).toMatchObject({ skip: true, poll: false });
    expect(all("Row").map((n) => n.props.title)).not.toEqual(expect.arrayContaining(["Last feed", "Last diaper", "Sleep"]));
  });
  it("names each source's page in Sources", async () => {
    await mount();
    const listed = all("Disclosure")[0].findAll((n) => String(n.type) === "MedicalSource").map((n) => n.props.source);
    expect(listed.length).toBeGreaterThan(1);
    expect(new Set(listed).size).toBe(listed.length);
    // The fever line's source already names its page; every other one gets its page's name after the publisher.
    for (const source of listed) expect(["CDC", "MedlinePlus", "AAP, HealthyChildren.org"]).not.toContain(source);
    expect(listed.join(" ")).not.toContain("undefined");
  });
  it("doesn't ask for weeks at birth when a saved due date already says she came at term", async () => {
    m.children = [{ ...juniper, due_date: "2026-12-06" }];
    await mount();
    expect(buttons()).not.toContain("Born early? Add weeks at birth");
  });
  it("opens Ask with the question in the box, not sent", async () => {
    await mount();
    const ask = rowTitled("Ask about 3 weeks")!;
    expect(ask.props.detail).toBe("“What’s common at 3 weeks for Juniper?”");
    await act(async () => ask.props.onPress());
    expect(m.push).toHaveBeenCalledWith({ pathname: "/ask-entry", params: { question: "What’s common at 3 weeks for Juniper?", child: "juniper" } });
    await act(async () => renderer!.unmount());
    m.online = false;
    await mount();
    expect(rowTitled("Ask about 3 weeks")!.props.detail).toContain("Ask needs a connection");
    await act(async () => renderer!.unmount());
    m.ask = false;
    await mount();
    expect(rowTitled("Ask about 3 weeks")).toBeUndefined();
  });
  it("says “May start doing” counts from the due date for a baby born early, and stops offering to add weeks", async () => {
    m.children = [{ ...juniper, birth_date: "2026-10-30", details: { ...juniper.details, weeks_at_birth: 34 } }];
    await mount();
    expect(words()).toContain("Born at 34 weeks, so “May start doing” counts from the due date.");
    expect(all("Screen")[0].props.subtitle).toMatch(/from due date$/);
    expect(buttons()).not.toContain("Born early? Add weeks at birth");
  });
});

describe("a caregiver", () => {
  beforeEach(() => { m.spaces = family("caregiver"); });
  it("sees the page and the doctor's number, with no parent's actions and no Ask", async () => {
    await mount();
    expect(sections()).toContain("When to call the doctor");
    expect(all("CallContact")).toHaveLength(1);
    expect(buttons()).not.toEqual(expect.arrayContaining(["Write a question for it"]));
    expect(buttons().filter((title) => ["Write a question for it", "Add to calendar", "Born early? Add weeks at birth", "Add the doctor’s number"].includes(title))).toEqual([]);
    expect(rowTitled("Ask about 3 weeks")).toBeUndefined();
  });
  it("offers Ask only for a baby you're a parent of", async () => {
    m.spaces = family("parent");
    m.children = [{ ...juniper, space_id: "elsewhere" }];
    await mount();
    expect(rowTitled("Ask about 3 weeks")).toBeUndefined();
  });
  it("is told where numbers are when no doctor's number is saved, where a parent can add one", async () => {
    m.children = [{ ...juniper, details: {} }];
    await mount();
    expect(all("CallContact")).toHaveLength(0);
    expect(words()).toContain("No doctor’s number saved yet.");
    await act(async () => renderer!.unmount());
    m.spaces = family("parent");
    await mount();
    await act(async () => all("Button").find((n) => n.props.title === "Add the doctor’s number")!.props.onPress());
    expect(m.push).toHaveBeenCalledWith({ pathname: "/people", params: { doctor: "juniper" } });
  });
});

describe("other ages and children", () => {
  it("keeps every topic from 2, and from 6 has only checkups, safety and when to call", async () => {
    m.children = [{ ...juniper, birth_date: "2024-06-01" }];
    await mount();
    expect(rowTitled("Firsts & memories")).toBeDefined();
    expect(sections()).toContain("Common around 2 years");
    await act(async () => renderer!.unmount());
    m.children = [{ ...juniper, birth_date: "2019-06-01" }];
    await mount();
    expect(sections()).toEqual(["Right now", "Next checkup", "Keeping safe", "When to call the doctor", "Saved for this age"]);
    expect(words()).toContain("Yearly checkup");
  });
  it("gives each twin their own page, with their own logs", async () => {
    const kai = { ...juniper, id: "kai", name: "Kai" };
    m.children = [juniper, kai];
    m.care = [row("f1", "feeding", "2026-12-25T01:40:00+10:00", { method: "bottle" }), row("f2", "feeding", "2026-12-25T05:00:00+10:00", { method: "bottle" }, "kai")];
    m.params = { child: "kai" };
    await mount();
    expect(all("Screen")[0].props.title).toBe("Kai at 3 weeks");
    expect(rowTitled("Last feed 5:00 AM")).toBeDefined();
    expect(rowTitled("Last feed 1:40 AM")).toBeUndefined();
  });
  it("asks a parent for the birth date, and tells a caregiver a parent adds it; a gone profile says so", async () => {
    m.children = [{ ...juniper, birth_date: null, due_date: "2027-02-01" }];
    await mount();
    expect(words()).toContain("Add Juniper’s birth date to see what’s common at this age.");
    await act(async () => renderer!.unmount());
    m.children = [{ ...juniper, birth_date: "2027-01-10" }];
    m.spaces = family("caregiver");
    await mount();
    expect(words()).toContain("A parent adds the baby’s details");
    await act(async () => renderer!.unmount());
    m.params = { child: "gone" };
    await mount();
    expect(words()).toContain("That baby’s profile is no longer available.");
  });
  it("speaks plainly about an unnamed baby", async () => {
    m.children = [{ ...juniper, name: "" }];
    await mount();
    expect(all("Screen")[0].props.title).toBe("At 3 weeks");
    expect(all("CallContact")[0].props.line.heading).toBe("The baby’s doctor");
    expect(rowTitled("Ask about 3 weeks")!.props.detail).toBe("“What’s common at 3 weeks?”");
  });
});

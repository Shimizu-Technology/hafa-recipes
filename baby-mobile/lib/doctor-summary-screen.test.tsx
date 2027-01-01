import { ApiError } from "./api";
import React, { useEffect } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyChanges } from "./changes";
import { answer, day } from "./care-stats-fixtures";
import type { StatsChoice } from "./care-stats";
import { emptyState, optimisticRecord, type BabyRecord } from "./models";

const mock = vi.hoisted(() => ({ pages: 0, baby: null as any, push: vi.fn(), opened: vi.fn(), params: {} as Record<string, string>, stats: undefined as any, error: undefined as string | undefined, refresh: vi.fn(), readChoice: null as StatsChoice | null, shared: [] as string[], fitWait: null as Promise<void> | null, exportWait: null as Promise<void> | null, result: { level: 0, fits: true }, shareFits: true, dispatch: vi.fn(), guard: null as null | ((event: { data: { action: { type: string } } }) => void) }));
vi.mock("react-native", () => ({ Linking: { openURL: async (url: string) => mock.opened(url) }, View: "View", Text: "Text", Pressable: "Pressable", Switch: "Switch", useWindowDimensions: () => ({ fontScale: 1 }) }));
vi.mock("expo-router", () => ({
  Stack: { Screen: ({ options }: any) => options?.headerRight?.() ?? null },
  router: { push: mock.push, setParams: (params: Record<string, string>) => Object.assign(mock.params, params) },
  useLocalSearchParams: () => mock.params,
  useNavigation: () => ({ dispatch: mock.dispatch, canGoBack: () => false }),
}));
vi.mock("expo-router/react-navigation", () => ({
  usePreventRemove: (enabled: boolean, handler: typeof mock.guard) => { mock.guard = enabled ? handler : null; },
}));
vi.mock("@/components/tab-stack", () => ({ CareActions: "CareActions", headerActions: (element: unknown) => ({ headerRight: () => element }) }));
vi.mock("@/lib/context", () => ({ useBaby: () => mock.baby }));
vi.mock("@/lib/care-stats", () => import("./care-stats"));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/care-format", () => import("./care-format"));
vi.mock("@/lib/doctor-summary", () => import("./doctor-summary"));
vi.mock("@/lib/timing", () => import("./timing"));
vi.mock("@/lib/tracker", () => import("./tracker"));
vi.mock("@/lib/use-care-stats", () => ({ useCareStats: (choice: StatsChoice | null, child: string | null) => {
  mock.readChoice = choice;
  return { stats: !choice ? undefined : typeof mock.stats === "function" ? mock.stats(child) : mock.stats,
    queueCurrent: true, error: mock.error, refresh: () => mock.refresh(choice, child) };
} }));
vi.mock("@/lib/family-access", () => import("./family-access"));
vi.mock("@/lib/files", () => ({
  fitOnePagePdf: async (html: (level: number) => string, _lastLevel: number, check: () => void) => {
    check();
    if (mock.fitWait) await mock.fitWait;
    check();
    return { level: mock.result.level, fits: mock.result.fits, html: html(mock.result.level) };
  },
  shareOnePagePdf: async (html: string, _owner: string, _name: string, check: () => void) => {
    check();
    if (mock.exportWait) await mock.exportWait;
    check();
    if (!mock.shareFits) return { fits: false };
    mock.shared.push(html);
    return { fits: true };
  },
}));
vi.mock("@/components/date-field", () => ({ DateField: "DateField" }));
vi.mock("@/components/sync-status", () => ({ SyncStatus: "SyncStatus" }));
vi.mock("@/components/ui", () => ({ PressTarget: "PressTarget", QuietRow: "QuietRow", Button: "Button", Card: "Card", Chips: "Chips", Choice: "Choice", Copy: "Copy", Grouped: "Grouped", Notice: "Notice", Row: "Row", Section: "Section",
  useColors: () => ({ action: "action" }),
  Screen: ({ children, footer }: { children: unknown; footer: unknown }) => { useEffect(() => { mock.pages++; }, []); return [children, footer]; } }));
import DoctorSummary from "../app/doctor-summary";
import { expectNothingAboveMoves } from "./expect-ui07";

const row = (id: string, kind: BabyRecord["kind"], body: string, title = "") => ({ ...optimisticRecord({ id, kind, title, body, child_id: "baby", occurred_at: new Date(Date.now() - 3_600_000).toISOString(), data: {} }), revision: 1 });
const secret = row("private", "journal", "So tired and scared tonight", "Tuesday night"), question = row("q", "question", "Is this rash fine?", "Rash"), note = row("n", "feeding", "Spit up after");
let renderer: ReactTestRenderer | undefined;
const choices = () => renderer!.root.findAll((n) => String(n.type) === "Choice");

const button = (title: string) => renderer!.root.findAll((n) => String(n.type) === "Button").find((n) => n.props.title === title);
const totals = () => renderer!.root.findAll((n) => String(n.type) === "Section").find((n) => n.props.title === "Totals");
const rangeChips = () => renderer!.root.findAll((n) => String(n.type) === "Chips").find((n) => n.props.label === "Summary range")!;
const footerButton = () => button("Preview")!;
const confirmButton = () => button("Confirm & share PDF");
const notices = () => renderer!.root.findAll((n) => String(n.type) === "Notice").map((n) => n.props.children);
async function mount() { await act(async () => { renderer = create(<DoctorSummary />); await new Promise((resolve) => setTimeout(resolve, 5)); }); }
const share = async () => {
  await act(async () => { await footerButton().props.onPress(); });
  if (confirmButton()) await act(async () => { await confirmButton()!.props.onPress(); });
};
const sharePicked = async () => {
  await act(async () => { await button("Share questions and notes")!.props.onPress(); });
  if (confirmButton()) await act(async () => { await confirmButton()!.props.onPress(); });
};
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
const later = <T,>() => { let resolve!: (value: T) => void, reject!: (error: unknown) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const child = (id: string, name: string) => ({ id, name, revision: 1, birth_date: "2026-10-10" });
const queued = (id: string, kind: BabyRecord["kind"], body: string, title = "") => ({ id: `m${id}`, generation: 1, type: "save", files: [], record: row(id, kind, body, title) });
const update = () => act(async () => { renderer!.update(<DoctorSummary />); await new Promise((resolve) => setTimeout(resolve, 5)); });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.spyOn(console, "error").mockImplementation(() => undefined);
  mock.params = {}; mock.shared = []; mock.fitWait = null; mock.exportWait = null; mock.result = { level: 0, fits: true }; mock.shareFits = true; mock.guard = null; mock.dispatch.mockClear(); mock.stats = answer([day("2026-11-04")]); mock.error = undefined; mock.refresh = vi.fn(async (choice, child) => mock.baby.api.careStats(choice, child).catch(() => undefined));
  mock.baby = { owner: "owner", latest: () => mock.baby.state, sync: vi.fn(async () => undefined), state: { ...emptyState(), bootstrap: { generation: 1, active: true, ai_available: false, children: [{ id: "baby", name: "Mia", revision: 1, birth_date: "2026-10-10" }], profile: { display_name: "", timezone: "Pacific/Guam", ai_consent: false } } },
    api: { record: vi.fn(async (id: string) => ({ ...row(id, "event", ""), child_id: mock.params.child ?? null,
      data: { for_member: mock.params.child ? undefined : mock.params.visitOnly ? "other" : "owner" } })),
      records: vi.fn(async (filters: any) => { const items = [secret, question, note].filter((item) => filters.kinds.includes(item.kind)); return { items, total: items.length, has_more: false }; }),
      careStats: vi.fn(async () => (typeof mock.stats === "function" ? mock.stats() : mock.stats)) } };
});
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("waits for a choice from Everything before reading a summary, even with another baby selected on Today", async () => {
  mock.baby.state.selectedChild = "baby";
  mock.baby.state.bootstrap.children.push(child("sister", "Ana"));
  mock.params = { choose: "1" };
  await mount();
  expect(mock.baby.api.records).not.toHaveBeenCalled();
  expect(button("Me")).toBeDefined();
  await act(async () => { button("Ana")!.props.onPress(); });
  await update();
  expect(mock.params.child).toBe("sister");
  const picker = () => renderer!.root.findAll((n) => String(n.type) === "Chips" && n.props.label === "Whose summary")[0];
  expect(picker().props.value).toBe("sister");
  await act(async () => picker().props.onChange("baby"));
  expect(mock.params.child).toBe("baby");
  await act(async () => renderer!.unmount());
  await mount();
  expect(picker().props.value).toBe("baby");
  expect(mock.baby.state.selectedChild).toBe("baby");
});

it("has Help in its header, once", async () => {
  await mount();
  expect(renderer!.root.findAll((n) => String(n.type) === "CareActions")).toHaveLength(1);
});

it("opens the care logs and this baby's visits it's made from, and keeps them off the preview", async () => {
  mock.push.mockClear();
  await mount();
  const link = (title: string) => renderer!.root.findAll((n) => String(n.type) === "QuietRow").find((n) => n.props.title === title);
  await act(async () => link("Care logs")!.props.onPress());
  expect(mock.push).toHaveBeenLastCalledWith({ pathname: "/care-logs", params: { filter: "care", child: "baby" } });
  await act(async () => link("Well visits & shots")!.props.onPress());
  expect(mock.push).toHaveBeenLastCalledWith({ pathname: "/well-visits", params: { child: "baby" } });
  await act(async () => { await footerButton().props.onPress(); });
  expect(confirmButton()).toBeDefined();
  expect(renderer!.root.findAll((n) => String(n.type) === "QuietRow")).toHaveLength(0);
});

it("leaves a private journal entry off the page unless she ticks it", async () => {
  await mount();
  const journal = () => choices().find((n) => n.props.label === "Tuesday night")!;
  expect(journal().props.selected).toBe(false);
  await share();
  expect(mock.shared[0]).not.toContain("So tired and scared tonight");
  await act(async () => journal().props.onPress());
  await share();
  expect(mock.shared[1]).toContain("So tired and scared tonight");
});
it("passes a texture-only Other note from the summary to the one-page PDF as escaped text", async () => {
  const diaper: BabyRecord = { ...row("diaper", "diaper", ""), data: { type: "dirty", texture: "other", texture_note: 'bits < & "specks"' } };
  mock.baby.api.records.mockImplementation(async (filters: { kinds: string[] }) =>
    ({ items: filters.kinds.includes("diaper") ? [diaper] : [], total: 1, has_more: false }));
  await mount();
  const choice = choices().find((n) => n.props.label === "Diaper");
  expect(choice?.props.detail).toContain('Other: bits < & "specks"');
  expect(choice?.props.selected).toBe(true);
  await share();
  expect(mock.shared[0]).toContain("Other: bits &lt; &amp; &quot;specks&quot;");
  expect(mock.shared[0]).not.toContain(diaper.data.texture_note);
});
describe("the newborn reference line", () => {
  const line = "CDC reference for newborns: 8–12 feeds a day, and 6 or more wet diapers a day from day 5.",
    words = () => renderer!.root.findAll((n) => String(n.type) === "Copy").map((n) => [n.props.children].flat().join(""));
  it("sits under a baby's totals with its CDC source, on the screen and on the page, and nowhere else", async () => {
    await mount();
    expect(words().filter((text) => text.includes("CDC reference"))).toEqual([line]);
    const copy = renderer!.root.findAll((n) => String(n.type) === "Copy").find((n) => n.props.children === line)!;
    expect(copy.props.tone).toBeUndefined();
    // The source is plain muted words: no accent colour and no link icon, but a tap still opens CDC's page.
    const source = renderer!.root.findAll((n) => String(n.type) === "PressTarget").find((n) => n.props.accessibilityLabel === "Source: CDC, Newborn Breastfeeding Basics")!;
    expect(source.findAll((n) => String(n.type) === "Copy").map((n) => [n.props.tone, n.props.children])).toEqual([["muted", "Source: CDC, Newborn Breastfeeding Basics"]]);
    expect(source.findAll((n) => String(n.type) === "Icon")).toHaveLength(0);
    expect(renderer!.root.findAll((n) => String(n.type) === "MedicalSource")).toHaveLength(0);
    await act(async () => source.props.onPress());
    expect(mock.opened).toHaveBeenCalledWith("https://www.cdc.gov/infant-toddler-nutrition/breastfeeding/newborn-basics.html");
    await share();
    expect(mock.shared[0]).toContain(`${line} Source: CDC, Newborn Breastfeeding Basics, www.cdc.gov/infant-toddler-nutrition/breastfeeding/newborn-basics.html.`);
  });
  it("is left off once the summary ends on or after the baby's day 28", async () => {
    // Born October 10, so a summary ending November 7 ends on day 28.
    mock.stats = answer([day("2026-11-07")]);
    await mount();
    expect(words().some((text) => text.includes("CDC reference"))).toBe(false);
    expect(renderer!.root.findAll((n) => n.props.accessibilityLabel === "Source: CDC, Newborn Breastfeeding Basics")).toHaveLength(0);
    await share();
    expect(mock.shared[0]).not.toContain("CDC reference");
  });
  it("isn't on a pregnancy's summary, or a page of only questions and notes", async () => {
    mock.baby.state.bootstrap.children = [{ id: "baby", name: "Mia", revision: 1, due_date: "2026-12-10" }];
    await mount();
    expect(words().some((text) => text.includes("CDC reference"))).toBe(false);
    mock.baby.state.bootstrap.children = [{ id: "baby", name: "Mia", revision: 1, birth_date: "2026-10-10" }];
    await update();
    await sharePicked();
    expect(mock.shared.at(-1)).not.toContain("CDC reference");
  });
});
describe("naming the doctor", () => {
  const offer = () => choices().find((n) => /at the top of the page/.test(n.props.label));
  it("isn't offered against an API without contacts", async () => {
    await mount();
    expect(offer()).toBeUndefined();
  });
  it("goes on the page only if she ticks it", async () => {
    mock.baby.state.bootstrap.contacts = {};
    mock.baby.state.bootstrap.children = [{ ...mock.baby.state.bootstrap.children[0], birth_date: "2026-10-10", details: { doctor: { name: "Dr. Lee", phone: "671-555-0102" } } }];
    await mount();
    expect(offer()!.props.label).toBe("Put Dr. Lee · 671-555-0102 at the top of the page");
    expect(offer()!.props.selected).toBe(false);
    await share();
    expect(mock.shared[0]).not.toContain("Dr. Lee");
    await act(async () => offer()!.props.onPress());
    await share();
    expect(mock.shared[1]).toContain("<p>For Dr. Lee · 671-555-0102</p>");
  });
  const setupDoctors = () => {
    mock.baby.state.bootstrap.contacts = {};
    mock.baby.state.bootstrap.children = [{ ...child("baby", "A"), details: { doctor: { name: "Dr. A" } } }, { ...child("sister", "B"), details: { doctor: { name: "Dr. B" } } }];
  };
  it("doesn't offer a retained baby's doctor after API rollback", async () => {
    setupDoctors(); delete mock.baby.state.bootstrap.contacts;
    await mount(); expect(offer()).toBeUndefined();
  });
  it("doesn't carry a doctor's opt-in to a replacement contact or another baby", async () => {
    setupDoctors(); await mount();
    await act(async () => offer()!.props.onPress());
    mock.baby.state.bootstrap.children[0].details.doctor = { name: "Dr. Replacement" };
    await update(); expect(offer()!.props.selected).toBe(false);
    await share(); expect(mock.shared.at(-1)).not.toContain("For Dr. Replacement");
    await act(async () => offer()!.props.onPress());
    await act(async () => renderer!.root.findAll((n) => String(n.type) === "Chips").find((n) => n.props.label === "Whose summary")!.props.onChange("sister"));
    await settle(); expect(offer()!.props.selected).toBe(false);
    await share(); expect(mock.shared.at(-1)).not.toContain("For Dr. B");
  });
  it("locks the doctor choice while preparing the preview and locks preview actions while a PDF share is in progress", async () => {
    setupDoctors(); await mount();
    const loading = later<any>(); mock.refresh = vi.fn(() => loading.promise);
    await act(async () => { void footerButton().props.onPress(); });
    expect(offer()!.props.disabled).toBe(true);
    await act(async () => loading.resolve(mock.stats));
    expect(confirmButton()).toBeDefined();
    const done = later<void>(); mock.exportWait = done.promise;
    await act(async () => { void confirmButton()!.props.onPress(); });
    expect(confirmButton()!.props.disabled).toBe(true);
    expect(button("Back to edit")!.props.disabled).toBe(true);
    await act(async () => done.resolve());
    expect(offer()!.props.disabled).toBe(false);
  });

});
describe("her own logs", () => {
  const pressure = { ...optimisticRecord({ id: "bp", kind: "custom", title: "118/76", body: "", child_id: null, occurred_at: new Date(Date.now() - 3_600_000).toISOString(), data: { label: "Blood pressure" } }), revision: 1 };
  const whose = () => renderer!.root.findAll((n) => String(n.type) === "Chips").find((n) => n.props.label === "Whose summary");
  const sections = () => renderer!.root.findAll((n) => String(n.type) === "Section").map((n) => n.props.title);
  beforeEach(() => {
    const read = mock.baby.api.records;
    mock.baby.api.records = vi.fn(async (filters: any) => { const answer = await read(filters); return filters.kinds.includes("custom") ? { ...answer, items: [...answer.items, pressure], total: answer.total + 1 } : answer; });
  });
  it("never go on a born baby's page, which says whose entries it holds (#1208)", async () => {
    await mount();
    expect(renderer!.root.findAll((n) => String(n.type) === "Switch")).toHaveLength(0);
    expect(sections()).not.toContain("Mom");
    expect(JSON.stringify(renderer!.toJSON())).toContain("Only Mia’s entries.");
    await share();
    expect(mock.shared[0]).not.toContain("118/76");
    expect(mock.shared[0]).not.toContain("<h2>Mom</h2>");
  });
  it("have a page of their own, with no child's totals, and each can be left off (#1208)", async () => {
    await mount();
    expect(whose()!.props.options.map((option: { label: string }) => option.label)).toEqual(["Mia", "Me"]);
    await act(async () => whose()!.props.onChange("me"));
    await settle();
    expect(mock.readChoice).toBeNull();
    expect(button("Preview")).toBeUndefined();
    expect(sections()).toContain("Your own logs");
    expect(JSON.stringify(renderer!.toJSON())).not.toContain("Only Mia’s entries.");
    await sharePicked();
    expect(mock.shared[0]).toContain("<h2>Her own logs</h2>");
    expect(mock.shared[0]).toContain("Blood pressure: 118/76");
    // Mia's question, log note and journal are hers, not her mother's.
    expect(mock.shared[0]).not.toMatch(/Is this rash fine|Spit up after|So tired/);
    expect(mock.shared[0]).not.toContain("Mia");
    await act(async () => choices().find((n) => n.props.label === "Blood pressure")!.props.onPress());
    expect(button("Share questions and notes")!.props.disabled).toBe(true);
  });
  it.each(["synced", "server only"])("blocks a Me PDF when a question moves to a child (%s)", async (source) => {
    mock.params = { child: "me" };
    let current: BabyRecord = { ...question, child_id: null };
    mock.baby.state.records = [current];
    mock.baby.api.records = vi.fn(async (filters: any) => ({
      items: filters.kinds.includes("question") ? [current] : [], has_more: false,
    }));
    await mount();
    await act(async () => { await button("Share questions and notes")!.props.onPress(); });
    expect(confirmButton()).toBeDefined();
    current = { ...current, revision: current.revision + 1, child_id: "baby" };
    if (source === "synced") {
      mock.baby.state = { ...mock.baby.state, records: [current] };
      await update();
    } else {
      await act(async () => { await confirmButton()!.props.onPress(); });
    }
    expect(mock.shared).toEqual([]);
    expect(confirmButton()).toBeUndefined();
  });
  it.each([401, 403, 404, 409, 410])("keeps cached Me sharing closed after refusal %s and another disconnect", async status => {
    mock.baby.state.records = [{ ...question, child_id: null, created_by: "owner" }];
    mock.baby.api.records = vi.fn().mockRejectedValue(new ApiError("Offline", 0));
    await mount();
    await act(async () => whose()!.props.onChange("me"));
    await settle();
    await act(async () => { await button("Share questions and notes")!.props.onPress(); });
    mock.baby.api.records.mockRejectedValue(new ApiError("Denied", status));
    await act(async () => { await confirmButton()!.props.onPress(); });
    mock.baby.api.records.mockRejectedValue(new ApiError("Offline", 0));
    await act(async () => { await button("Share questions and notes")!.props.onPress(); });
    expect(confirmButton()).toBeUndefined();
    await act(async () => { await button("Try again")!.props.onPress(); });
    await settle();
    await act(async () => { await button("Share questions and notes")!.props.onPress(); });
    expect(confirmButton()).toBeUndefined();
    mock.baby.api.records.mockResolvedValue({ items: mock.baby.state.records, has_more: false });
    await act(async () => { await button("Try again")!.props.onPress(); });
    await settle();
    await act(async () => { await button("Share questions and notes")!.props.onPress(); });
    expect(confirmButton()).toBeDefined();
    expect(mock.shared).toEqual([]);
  });
  it("keeps an account denial across an offline switch from Me to a child", async () => {
    mock.baby.state.records = [question, { ...question, id: "mine", child_id: null, created_by: "owner" }];
    mock.baby.api.records = vi.fn().mockRejectedValue(new ApiError("Offline", 0));
    await mount();
    await act(async () => whose()!.props.onChange("me"));
    await settle();
    await act(async () => { await button("Share questions and notes")!.props.onPress(); });
    mock.baby.api.records.mockRejectedValueOnce(new ApiError("Denied", 403));
    await act(async () => { await confirmButton()!.props.onPress(); });
    await act(async () => whose()!.props.onChange("baby"));
    await settle();
    await act(async () => { await button("Share questions and notes")!.props.onPress(); });
    expect(confirmButton()).toBeUndefined();
    expect(mock.shared).toEqual([]);
  });
  it("a successful sibling read cannot clear another child's refusal", async () => {
    mock.baby.state.bootstrap.children.push(child("noa", "Noa"));
    mock.baby.state.records = [question];
    mock.baby.api.records = vi.fn().mockRejectedValue(new ApiError("Unavailable", 404));
    await mount();
    mock.baby.api.records.mockResolvedValue({ items: [], has_more: false });
    await act(async () => whose()!.props.onChange("noa"));
    await settle();
    mock.baby.api.records.mockRejectedValue(new ApiError("Offline", 0));
    await act(async () => whose()!.props.onChange("baby"));
    await settle();
    await act(async () => { await button("Share questions and notes")!.props.onPress(); });
    expect(confirmButton()).toBeUndefined();
    expect(mock.shared).toEqual([]);
  });
  it("keeps changed Me records out of a second preview when the refresh goes offline", async () => {
    mock.baby.state.records = [{ ...question, child_id: null, created_by: "owner" }];
    mock.baby.api.records = vi.fn().mockRejectedValue(new ApiError("Offline", 0));
    await mount();
    await act(async () => whose()!.props.onChange("me"));
    await settle();
    await act(async () => { await button("Share questions and notes")!.props.onPress(); });
    const empty = { items: [], has_more: false };
    mock.baby.api.records.mockResolvedValueOnce(empty).mockResolvedValueOnce(empty);
    await act(async () => { await confirmButton()!.props.onPress(); });
    await settle();
    expect(confirmButton()).toBeUndefined();
    await act(async () => { await button("Share questions and notes")!.props.onPress(); });
    expect(confirmButton()).toBeUndefined();
    expect(mock.shared).toEqual([]);
  });
  it.each([0, 403])("blocks stale standalone Me notes after a failed read (%s)", async status => {
    mock.baby.state.records = [{ ...question, child_id: null, created_by: "owner" }];
    mock.baby.api.records = vi.fn().mockRejectedValue(new ApiError("Unavailable", status));
    await mount();
    await act(async () => whose()!.props.onChange("me"));
    await settle();
    await act(async () => { await button("Share questions and notes")!.props.onPress(); });
    if (status === 0) {
      expect(confirmButton()).toBeDefined();
      mock.baby.api.records.mockResolvedValue({ items: [], has_more: false });
      await act(async () => { await confirmButton()!.props.onPress(); });
    }
    expect(confirmButton()).toBeUndefined();
    expect(mock.shared).toEqual([]);
  });
  it.each([true, false])("keeps another parent's questions out of standalone Me (online %s)", async (online) => {
    const rows = [
      { ...question, id: "own", child_id: null, created_by: "owner", body: "My question", title: "Own" },
      { ...question, id: "other", child_id: null, created_by: "other", body: "Their question", title: "Other", data: { event_id: "other-visit" } },
      { ...question, id: "gone", child_id: null, created_by: null, body: "Former question", title: "Former" },
    ];
    mock.baby.state.records = rows;
    mock.baby.api.records = vi.fn(async (filters: any) => {
      if (!online) throw new ApiError("offline", 0);
      return { items: filters.kinds.includes("question") ? rows : [], has_more: false };
    });
    await mount();
    await act(async () => whose()!.props.onChange("me"));
    await settle();
    expect(choices().map(n => n.props.label)).toContain("Own");
    expect(choices().map(n => n.props.label)).not.toContain("Other");
    await sharePicked();
    expect(mock.shared[0]).toContain("My question");
    expect(mock.shared[0]).not.toMatch(/Their question|Former question/);
  });
  it("shares only linked questions for another parent's appointment", async () => {
    mock.params = { visit: "other", visitOnly: "1", visitTitle: "Other parent visit" };
    const read = mock.baby.api.records;
    mock.baby.api.records = vi.fn(async (filters: any) => filters.kinds.includes("question")
      ? { items: [{ ...question, child_id: null, data: { event_id: "other" }, body: "Shared visit question" }], has_more: false }
      : read(filters));
    await mount();
    expect(whose()).toBeUndefined();
    expect(mock.readChoice).toBeNull();
    expect(button("Preview")).toBeUndefined();
    expect(sections()).not.toContain("Your own logs");
    await sharePicked();
    expect(mock.shared[0]).toContain("Shared visit question");
    expect(mock.shared[0]).not.toMatch(/118\/76|Mia/);
  });
  it("blocks a parent appointment reassigned on the server after preview, before phone sync", async () => {
    mock.params = { visit: "parent", visitTitle: "Follow-up", at: new Date().toISOString() };
    await mount();
    await act(async () => { await button("Share questions and notes")!.props.onPress(); });
    expect(confirmButton()).toBeDefined();
    mock.baby.api.record.mockResolvedValue({ ...row("parent", "event", ""), child_id: null, revision: 2, data: { for_member: "other" } });
    await act(async () => { await confirmButton()!.props.onPress(); });
    expect(mock.shared).toEqual([]);
    expect(confirmButton()).toBeUndefined();
    expect(notices().join(" ")).toContain("appointment changed");
  });
  it("opens a parent visit on Me and leaves the visit there when switching to a child", async () => {
    mock.params = { visit: "parent", visitTitle: "Parent follow-up", at: new Date().toISOString() };
    await mount();
    expect(whose()!.props.value).toBe("me");
    expect(mock.readChoice).toBeNull();
    expect(button("Preview")).toBeUndefined();
    await sharePicked();
    expect(mock.shared[0]).toContain("Parent follow-up");
    expect(mock.shared[0]).not.toContain("Mia");
    await act(async () => whose()!.props.onChange("baby"));
    await settle();
    expect(JSON.stringify(renderer!.toJSON())).not.toContain("Parent follow-up");
    await share();
    expect(mock.shared[1]).toContain("Mia");
    expect(mock.shared[1]).not.toContain("Parent follow-up");
  });
  it("drops the visit title and linked question filter when switching to a sibling", async () => {
    mock.params = { child: "baby", visit: "visit-a", visitTitle: "Mia checkup", at: new Date().toISOString() };
    mock.baby.state.bootstrap.children.push(child("noa", "Noa"));
    await mount();
    mock.baby.api.records.mockClear();
    await act(async () => whose()!.props.onChange("noa"));
    await settle();
    expect(JSON.stringify(renderer!.toJSON())).not.toContain("For Mia checkup");
    await share();
    expect(mock.shared[0]).toContain("Noa");
    expect(mock.shared[0]).not.toContain("Mia checkup");
    expect(mock.baby.api.records).not.toHaveBeenCalledWith(expect.objectContaining({ event_id: "visit-a" }));
  });
  it("keeps a removed child's unassigned feed and the original visit off Me", async () => {
    mock.params = { child: "baby", visit: "visit-a", visitTitle: "Mia checkup", at: new Date().toISOString() };
    const read = mock.baby.api.records;
    mock.baby.api.records = vi.fn(async (filters: any) => {
      const result = await read(filters);
      const unassigned = { ...note, id: "removed", child_id: null, body: "Removed profile feeding" };
      return filters.kinds.includes("feeding") ? { ...result, items: [...result.items, unassigned] } : result;
    });
    await mount();
    expect(JSON.stringify(renderer!.toJSON())).toContain("For Mia checkup");
    await act(async () => whose()!.props.onChange("me"));
    await settle();
    await sharePicked();
    expect(mock.shared[0]).toContain("Blood pressure: 118/76");
    expect(mock.shared[0]).not.toMatch(/Removed profile feeding|Mia checkup/);
    expect(JSON.stringify(renderer!.toJSON())).not.toContain("For Mia checkup");
  });
  it("switch pages without moving anything above the choice (UI-07)", async () => {
    await mount();
    const find = (root: ReactTestInstance) => root.findAll((n) => String(n.type) === "Chips").find((n) => n.props.label === "Whose summary");
    await expectNothingAboveMoves(renderer!, find, () => act(async () => { whose()!.props.onChange("me"); await new Promise((resolve) => setTimeout(resolve, 5)); }));
    await expectNothingAboveMoves(renderer!, find, () => act(async () => { whose()!.props.onChange("baby"); await new Promise((resolve) => setTimeout(resolve, 5)); }));
  });
  it("stops reading and sharing Me on demotion", async () => {
    await mount();
    await act(async () => whose()!.props.onChange("me"));
    await settle();
    mock.baby.api.records.mockClear();
    mock.baby.state.bootstrap.spaces = [{ id: "fam", kind: "family", role: "caregiver", generation: 1, access_version: 2 }];
    await update();
    expect(mock.readChoice).toBeNull();
    expect(mock.baby.api.records).not.toHaveBeenCalled();
    expect(JSON.stringify(renderer!.toJSON())).toContain("This summary is no longer available");
    expect(button("Preview")).toBeUndefined();
    expect(button("Share questions and notes")).toBeUndefined();
  });
  it("aren't offered as a page to a caregiver", async () => {
    mock.baby.state.bootstrap.spaces = [{ id: "fam", kind: "family", role: "caregiver", generation: 1, access_version: 1 }];
    await mount();
    expect(whose()).toBeUndefined();
  });
  it("stay as they are before the birth: no switch, ticked, and under her own heading", async () => {
    mock.baby.state.bootstrap.children = [{ id: "baby", name: "Mia", revision: 1, due_date: "2026-12-10" }];
    await mount();
    expect(whose()).toBeUndefined();
    expect(renderer!.root.findAll((n) => String(n.type) === "Switch")).toHaveLength(0);
    expect(sections()).toContain("Your own logs");
    expect(JSON.stringify(renderer!.toJSON())).toContain("Entries only you can see (marked Just me) start unticked");
    await share();
    expect(mock.shared[0]).toContain("<h2>Her own logs</h2>");
    expect(mock.shared[0]).toContain("Blood pressure: 118/76");
  });
});
it("puts what she ticked ahead of log notes, so a full page never drops it first", async () => {
  await mount();
  await act(async () => choices().find((n) => n.props.label === "Tuesday night")!.props.onPress());
  await share();
  expect(mock.shared[0].indexOf("So tired and scared tonight")).toBeLessThan(mock.shared[0].indexOf("Spit up after"));
});
it("starts questions and log notes ticked, and an untick takes them off", async () => {
  await mount();
  await share();
  expect(mock.shared[0]).toContain("Is this rash fine?");
  expect(mock.shared[0]).toContain("Spit up after");
  await act(async () => choices().find((n) => n.props.label === "Rash")!.props.onPress());
  await share();
  expect(mock.shared[1]).not.toContain("Is this rash fine?");
});
it("opens on the dates and baby an appointment links with", async () => {
  mock.params = { child: "baby", from: "2026-10-01", to: "2026-10-15" };
  await mount();
  const fields = renderer!.root.findAll((n) => String(n.type) === "DateField");
  expect(fields.map((n) => n.props.value)).toEqual(["2026-10-01", "2026-10-15"]);
  expect(mock.baby.api.records.mock.calls.every(([filters]: any[]) => filters.child_id === "baby")).toBe(true);
});
it.each([true, false])("exports only completed clinic records before the profile day starts (linked %s)", async linked => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-03-09T23:00:00Z") });
  mock.baby.state.bootstrap.profile.timezone = "Pacific/Honolulu";
  mock.params = { child: "baby", from: "2027-03-10", to: "2027-03-10" };
  const records = [
    { ...row("visit", "event", ""), data: { completed_test: true, timezone: "Pacific/Kiritimati" } },
    { ...row("shot", "custom", "", "Clinic shot"), data: { label: "Shot", event_id: linked ? "visit" : undefined } },
    { ...row("other", "custom", "", "Unrelated"), occurred_at: "2027-03-10T22:00:00Z", data: { label: "Shot" } },
    question,
  ];
  mock.baby.api.records = vi.fn(async (filters: any) => {
    const items = records.filter(item => filters.kinds.includes(item.kind));
    return { items, total: items.length, has_more: false };
  });
  await mount();
  expect(totals()).toBeUndefined();
  if (!linked) {
    expect(notices()).toContain("Choose dates that have already started");
    expect(footerButton().props.disabled).toBe(true);
    return;
  }
  expect(footerButton().props.disabled).toBe(false);
  await share();
  expect(mock.shared[0]).toContain("Clinic shot</b> March 10, 2027");
  expect(mock.shared[0]).not.toMatch(/Unrelated|Is this rash fine|<h2>Totals/);
  expect(mock.baby.api.careStats).not.toHaveBeenCalled();
});

it.each(["fit", "handoff"].flatMap(stage => ["cached", "delete", "unlink", "delete visit"].map(change => [stage, change])))(
  "stops a clinic PDF during %s after a synced change (%s)", async (stage, change) => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-03-09T23:00:00Z") });
  mock.baby.state.bootstrap.profile.timezone = "Pacific/Honolulu";
  mock.params = { child: "baby", from: "2027-03-10", to: "2027-03-10" };
  const visit = { ...row("visit", "event", ""), data: { completed_test: true, timezone: "Pacific/Kiritimati" } };
  const shot = { ...row("shot", "custom", "", "Clinic shot"), data: { label: "Shot", event_id: "visit" } };
  const space = "mine";
  mock.baby.state.bootstrap.personal_space_id = space;
  mock.baby.state.bootstrap.spaces = [{ id: space, kind: "personal", role: "parent", generation: 1, access_version: 1 }];
  mock.baby.state.records = change === "cached" ? [visit, shot] : [];
  mock.baby.api.records = vi.fn(async (filters: any) => {
    const items = [visit, shot].filter(item => filters.kinds.includes(item.kind));
    return { items, total: items.length, has_more: false };
  });
  await mount();
  const pause = later<void>(), started = later<void>();
  const wait = { then(resolve: () => void) { started.resolve(); return pause.promise.then(resolve); } } as Promise<void>;
  if (stage === "fit") mock.fitWait = wait;
  else {
    await act(async () => { await footerButton().props.onPress(); });
    mock.exportWait = wait;
  }
  await act(async () => {
    const sharing = (stage === "fit" ? footerButton() : confirmButton()!).props.onPress();
    await started.promise;
    if (change === "cached") mock.baby.state = { ...mock.baby.state, records: stage === "fit"
      ? [visit, { ...shot, revision: 2, occurred_at: "2027-03-09T20:00:00Z", data: { ...shot.data, visit_time_edited: true } }]
      : [{ ...visit, revision: 2, data: { ...visit.data, timezone: "Pacific/Honolulu" } }, shot] };
    else {
      const unlinked = { ...shot, data: { label: "Shot" }, revision: 2, space_id: space, seq: 2, entity: "record" as const };
      const removed = { id: change === "delete" ? "shot" : "visit", removed: true as const, seq: 1 };
      mock.baby.state = applyChanges(mock.baby.state, {
        spaces: [{ id: space, generation: 1, access_version: 1, cursor: 2, has_more: false, reset: false,
          items: change === "delete" ? [removed] : change === "unlink" ? [unlinked] : [removed, unlinked] }],
        cursor: { [space]: 2 }, has_more: false, removed_space_ids: [],
      }, () => "new-id").state;
    }
    pause.resolve();
    await sharing;
  });
  expect(confirmButton()).toBeUndefined();
  expect(mock.shared).toEqual([]);
  expect(notices().join()).toContain("Nothing was shared");
});

describe("summary ranges", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-08T16:00:00Z") }); // November 9 in Guam.
  });
  const select = (value: string) => act(async () => rangeChips().props.onChange(value));
  const labels = () => rangeChips().props.options.map((option: { label: string }) => option.label);

  it("defaults to seven calendar days and can switch to birth or edit a custom range", async () => {
    await mount();
    expect(labels()).toEqual(["Last 7 days", "Since birth", "Custom"]);
    expect(rangeChips().props.value).toBe("week");
    expect(mock.readChoice).toEqual({ range: "custom", from: "2026-11-03", to: "2026-11-09" });
    await select("birth"); // October 10 through November 9 is 31 days inclusive.
    expect(mock.readChoice).toEqual({ range: "custom", from: "2026-10-10", to: "2026-11-09" });
    await select("custom");
    const from = renderer!.root.findAll((n) => String(n.type) === "DateField").find((n) => n.props.label === "From")!;
    await act(async () => from.props.onChange("2026-11-01"));
    expect(mock.readChoice).toEqual({ range: "custom", from: "2026-11-01", to: "2026-11-09" });
    await select("week");
    expect(mock.readChoice).toEqual({ range: "custom", from: "2026-11-03", to: "2026-11-09" });
  });

  it.each(["2026-10-09", "2026-11-10", undefined])("hides Since birth for birth date %s", async (birth) => {
    mock.baby.state.bootstrap.children[0].birth_date = birth;
    await mount();
    expect(labels()).toEqual(["Last 7 days", "Custom"]);
  });
});

it("won't make a page for more than a month, and says so", async () => {
  mock.params = { from: "2026-08-01", to: "2026-10-15" };
  await mount();
  expect(notices()).toContain("Choose 31 days or fewer");
  expect(footerButton().props.disabled).toBe(true);
});
it("opens the preview as a page of its own, at its top, and says nothing was shortened when it's only smaller print", async () => {
  mock.result = { level: 1, fits: true };
  await mount();
  const opened = mock.pages;
  await act(async () => { await footerButton().props.onPress(); });
  expect(mock.pages).toBe(opened + 1);
  expect(notices().join()).not.toContain("shortened or left out");
  await act(async () => { button("Back to edit")!.props.onPress(); });
  expect(mock.pages).toBe(opened + 2);
  mock.result = { level: 2, fits: true };
  await act(async () => { await footerButton().props.onPress(); });
  expect(notices().join()).toContain("shortened or left out");
});
it("tells her when notes had to go to keep to one page, and when it still doesn't fit", async () => {
  // Smaller print, with every word still there, isn't worth a notice.
  mock.result = { level: 1, fits: true };
  await mount();
  await share();
  expect(notices().join()).not.toContain("shortened or left out");
  mock.result = { level: 2, fits: true };
  await share();
  expect(notices().join()).toContain("shortened or left out");
  mock.result = { level: 3, fits: false };
  await share();
  expect(notices().join()).toMatch(/runs past a page.*fewer days/);
});

it("shares nothing when her family access changes while the totals load", async () => {
  const spaces = [{ id: "p", kind: "personal", role: "parent", generation: 1, access_version: 1 }, { id: "f", kind: "family", role: "parent", generation: 1, access_version: 1 }];
  mock.baby.state.bootstrap.spaces = spaces;
  await mount();
  const read = later<any>(), stats = mock.stats;
  mock.refresh = vi.fn(() => read.promise);
  const sharing = share();
  mock.baby.state = { ...mock.baby.state, bootstrap: { ...mock.baby.state.bootstrap, spaces: [{ ...spaces[1], role: "caregiver" }, spaces[0]] } };
  read.resolve(stats);
  await sharing;
  expect(mock.shared).toEqual([]);
  expect(notices().join()).toContain("Access changed");
});

describe("switching babies", () => {
  const twoBabies = () => {
    mock.baby.state.bootstrap.children = [child("baby", "Mia"), child("noa", "Noa")];
    const hers = later<any>(), rows: Record<string, any[]> = { baby: [secret, question, note] };
    mock.baby.api.records = vi.fn((filters: any) => {
      if (filters.child_id === "noa") return hers.promise.then((items: any[]) => { const list = items.filter((item) => filters.kinds.includes(item.kind)); return { items: list, total: list.length, has_more: false }; });
      const items = rows.baby.filter((item) => filters.kinds.includes(item.kind));
      return Promise.resolve({ items, total: items.length, has_more: false });
    });
    return hers;
  };
  const pick = (id: string) => act(async () => { renderer!.root.findAll((n) => String(n.type) === "Chips").find((n) => n.props.label === "Whose summary")!.props.onChange(id); await new Promise((resolve) => setTimeout(resolve, 5)); });
  it("won't share until the new baby's entries are in, and never carries the last one's words", async () => {
    const hers = twoBabies();
    await mount();
    await act(async () => choices().find((n) => n.props.label === "Tuesday night")!.props.onPress());
    await pick("noa");
    expect(footerButton().props.disabled).toBe(true);
    expect(choices().map((n) => n.props.label)).not.toContain("Rash");
    expect(choices().map((n) => n.props.label)).not.toContain("Tuesday night");
    await act(async () => { hers.resolve([]); await new Promise((resolve) => setTimeout(resolve, 5)); });
    expect(footerButton().props.disabled).toBe(false);
    await share();
    expect(mock.shared[0]).toContain("Noa: care summary");
    for (const words of ["Is this rash fine?", "So tired and scared tonight", "Spit up after"]) expect(mock.shared[0]).not.toContain(words);
  });
  it("won't share a read that arrives for the last baby after she has switched", async () => {
    const hers = twoBabies(), read = later<any>();
    await mount();
    mock.baby.api.careStats = vi.fn(() => read.promise);
    const pressed = footerButton().props.onPress();
    await pick("noa");
    await act(async () => { read.resolve(answer([day("2026-11-04")])); await pressed; });
    expect(mock.shared).toEqual([]);
    hers.resolve([]);
  });
  it("forgets her ticks, and never offers an entry with no child on either baby's page (#1208)", async () => {
    const general = { ...row("general", "journal", "For both", "General note"), child_id: null }, mine = row("mine", "journal", "Mia's own", "Mia note");
    mock.baby.state.bootstrap.children = [child("baby", "Mia"), child("noa", "Noa")];
    mock.baby.api.records = vi.fn(async (filters: any) => { const items = [general, mine].filter((item) => filters.kinds.includes(item.kind) && (!filters.child_id || filters.include_general || item.child_id === filters.child_id)); return { items, total: items.length, has_more: false }; });
    await mount();
    expect(choices().find((n) => n.props.label === "General note")).toBeUndefined();
    await act(async () => choices().find((n) => n.props.label === "Mia note")!.props.onPress());
    expect(choices().find((n) => n.props.label === "Mia note")!.props.selected).toBe(true);
    await pick("noa");
    expect(choices().find((n) => n.props.label === "General note")).toBeUndefined();
    expect(choices().find((n) => n.props.label === "Mia note")).toBeUndefined();
    await pick("baby");
    expect(choices().find((n) => n.props.label === "Mia note")!.props.selected).toBe(false);
  });
  it.each([["a new generation", (state: any) => { state.bootstrap = { ...state.bootstrap, generation: 2 }; }], ["a new time zone", (state: any) => { state.bootstrap = { ...state.bootstrap, profile: { ...state.bootstrap.profile, timezone: "Asia/Tokyo" } }; }]])("doesn't reuse entries after %s", async (_name, change) => {
    await mount();
    expect(footerButton().props.disabled).toBe(false);
    const read = later<any>();
    mock.baby.api.records = vi.fn(() => read.promise);
    change(mock.baby.state);
    mock.baby = { ...mock.baby, state: { ...mock.baby.state } };
    await update();
    expect(footerButton().props.disabled).toBe(true);
    read.resolve({ items: [], total: 0, has_more: false });
  });
});

describe("when the full page can't be right", () => {
  /** The real days around now, since a queued row here is an hour old. Guam is ten hours ahead. */
  const thisWeek = () => { const stats = answer([day(new Date(Date.now() + 36_000_000).toISOString().slice(0, 10), true)]); stats.range.start = new Date(Date.now() - 7 * 86_400_000).toISOString(); return stats; };
  const blocked = (reason: RegExp) => {
    expect(notices().join()).toMatch(reason);
    expect(totals()).toBeUndefined();
    expect(footerButton().props.disabled).toBe(true);
    expect(button("Try again")).toBeTruthy();
  };
  it("says why when Håfa can't be reached", async () => {
    mock.error = "You're offline.";
    await mount();
    blocked(/can’t be reached/);
  });
  it("won't use numbers kept from an earlier read when the latest failed", async () => {
    mock.stats = answer([day("2026-11-04")]); mock.error = "You're offline.";
    await mount();
    expect(footerButton().props.disabled).toBe(true);
  });
  it("says why when the API couldn't add up every log", async () => {
    mock.stats = { ...answer([day("2026-11-04")]), complete: false };
    await mount();
    blocked(/more logs in these days.*fewer days/);
  });
  it("says why when entries in these days are still waiting, and lets her see them", async () => {
    mock.stats = thisWeek();
    mock.baby.state.outbox = [queued("f", "feeding", "")];
    await mount();
    blocked(/1 entry is still waiting to sync.*leave it out/);
    expect(renderer!.root.findAll((n) => String(n.type) === "SyncStatus")).toHaveLength(1);
  });
  it("isn't held up by a queued question, which goes on the page from this phone", async () => {
    mock.stats = thisWeek();
    mock.baby.state.outbox = [queued("q2", "question", "Still queued", "New one")];
    await mount();
    expect(footerButton().props.disabled).toBe(false);
    await share();
    expect(mock.shared[0]).toContain("Still queued");
  });
  it("Try again syncs and reads again", async () => {
    mock.error = "You're offline.";
    await mount();
    const reads = mock.baby.api.records.mock.calls.length;
    await act(async () => { await button("Try again")!.props.onPress(); });
    expect(mock.baby.sync).toHaveBeenCalled();
    expect(mock.refresh).toHaveBeenCalled();
    expect(mock.baby.api.records.mock.calls.length).toBeGreaterThan(reads);
  });
  it("adds up afresh at the moment she shares, and puts those numbers on the page", async () => {
    const diapers = { count: 4, pee: 2, poo: 3, dry: 1 },
      first = day("2026-11-03", false, { diapers: { ...diapers, color_counts: { yellow: 2 }, texture_counts: { other: 2, seedy: 1 } } }),
      second = day("2026-11-04", true, { diapers: { ...diapers, color_counts: { yellow: 1, green: 2 }, texture_counts: { other: 1 } } });
    mock.stats = answer([first, second]);
    mock.stats.feeding.longest_gap_minutes = 95;
    await mount();
    const lines = totals()!.findAll((n) => String(n.type) === "Copy").map((n) => n.props.children);
    expect(lines).toEqual(expect.arrayContaining([
      "Diapers: 4 pee · 6 poo · 2 dry", "Longest gap between feeds: 1\u00A0h 35\u00A0min", "Poo colors: Green 2, Yellow 3", "Poo textures: Seedy 1, Other 3",
    ]));
    const latest = answer([first, { ...second, feeding: { ...second.feeding, count: 12 } }]);
    latest.feeding.longest_gap_minutes = 80;
    mock.baby.api.careStats = vi.fn(async () => latest);
    await share();
    expect(mock.baby.api.careStats).toHaveBeenCalledWith({ range: "custom", from: expect.any(String), to: expect.any(String) }, "baby");
    expect(mock.shared[0]).toContain("12 feeds");
    expect(mock.shared[0]).toContain("<b>Longest gap between feeds:</b> 1\u00A0h 20\u00A0min");
    expect(mock.shared[0]).toContain("<b>Poo colors:</b> Green 2, Yellow 3");
    expect(mock.shared[0]).toContain("<b>Poo textures:</b> Seedy 1, Other 3");
  });
  it.each([["can't be read", () => Promise.reject(Error("You're offline."))], ["comes back short", async () => ({ ...answer([day("2026-11-04")]), complete: false })]])("shares nothing if that last read %s", async (_name, read) => {
    await mount();
    mock.baby.api.careStats = vi.fn(read);
    await share();
    expect(mock.shared).toEqual([]);
    expect(mock.refresh).toHaveBeenCalled();
    expect(notices().join()).toContain("Nothing was shared");
  });
});

describe("questions and notes with no network", () => {
  const offline = () => { mock.error = "You're offline."; mock.stats = undefined; mock.baby.api.careStats = vi.fn(() => Promise.reject(Error("You're offline."))); mock.baby.api.records = vi.fn(() => Promise.reject(new ApiError("You're offline.", 0))); };
  const outgoing = () => button("Share questions and notes")!;
  const send = () => sharePicked();
  function cachedVisit(parent = false) {
    offline();
    const child_id = parent ? null : "baby";
    mock.params = { ...(parent ? {} : { child: "baby" }), visit: "v1", visitTitle: "Checkup", at: new Date().toISOString() };
    const visit = { ...row("v1", "event", "", "Checkup"), child_id, data: parent ? { for_member: "owner" } : {} };
    mock.baby.state.records = [visit, { ...question, child_id, data: { event_id: "v1" } }];
    mock.baby.api.records = vi.fn().mockRejectedValue(new ApiError("offline", 0));
    mock.baby.api.record = vi.fn().mockRejectedValue(new ApiError("offline", 0));
    return visit;
  }
  it.each([false, true])("shares cached visit notes offline (parent %s)", async parent => {
    cachedVisit(parent);
    await mount();
    await send();
    expect(mock.shared[0]).toContain("Is this rash fine?");
    expect(mock.baby.api.record).toHaveBeenCalledTimes(1);
  });
  it("a personal Me read cannot authorize another parent's cached visits", async () => {
    mock.params = { visitOnly: "1", visit: "first" };
    mock.baby.api.records.mockRejectedValue(new ApiError("Denied", 403));
    await mount();
    await act(async () => renderer!.unmount());
    mock.params = { child: "me" };
    mock.baby.api.records.mockResolvedValue({ items: [], has_more: false });
    await mount();
    await act(async () => renderer!.unmount());
    const visit = cachedVisit(true);
    mock.params.visitOnly = "1";
    mock.baby.state.records[0] = { ...visit, data: { for_member: "other" } };
    await mount();
    await send();
    expect(mock.shared).toEqual([]);
  });

  it.each(["load", "confirmation"])("keeps a checkup conflict at %s blocked after disconnect", async phase => {
    const visit = { ...row("visit", "event", ""), data: { completed_test: true, timezone: "Pacific/Guam" } };
    const linked = { ...question, data: { event_id: visit.id } };
    mock.params = { child: "baby", visit: visit.id, completedTest: "1", eventZone: visit.data.timezone, at: visit.occurred_at };
    mock.baby.state.records = [visit, linked];
    mock.baby.api.records = vi.fn(async (f: any) => ({ items: f.kinds.includes("question") ? [linked] : [], has_more: false }));
    const moved = { ...visit, child_id: "sibling", revision: 2 };
    if (phase === "confirmation") mock.baby.api.records.mockRejectedValueOnce(new ApiError("Offline", 0));
    mock.baby.api.record.mockResolvedValue(moved);
    await mount();
    if (phase === "confirmation") {
      await act(async () => { await outgoing().props.onPress(); });
      // Visit validation succeeds, but the subsequent record read sees a reassignment.
      mock.baby.api.record.mockResolvedValueOnce(visit);
      await act(async () => { await confirmButton()!.props.onPress(); });
    }
    offline();
    mock.baby.api.record.mockRejectedValue(new ApiError("Offline", 0));
    await act(async () => { await button("Try again")?.props.onPress(); });
    await settle();
    await send();
    expect(confirmButton()).toBeUndefined();
    expect(mock.shared).toEqual([]);
  });

  it("a successful list retry cannot clear a visit refusal from the initial load", async () => {
    cachedVisit(true);
    mock.baby.api.records.mockRejectedValueOnce(new ApiError("Access changed", 403));
    await mount();
    mock.baby.api.records.mockResolvedValue({ items: [], has_more: false });
    await act(async () => { await button("Try again")!.props.onPress(); });
    await settle();
    offline();
    await act(async () => { await button("Try again")!.props.onPress(); });
    await settle();
    await send();
    expect(mock.shared).toEqual([]);
  });
  it("keeps Try again when an older successful read finishes after a refusal", async () => {
    mock.baby.state.records = [question];
    offline();
    await mount();
    const earlier = later<{ items: BabyRecord[]; has_more: boolean }>();
    mock.baby.api.records.mockReturnValueOnce(earlier.promise);
    await act(async () => { await button("Try again")!.props.onPress(); });
    await settle();
    await act(async () => { await outgoing().props.onPress(); });
    mock.baby.api.records.mockRejectedValueOnce(new ApiError("Denied", 403));
    await act(async () => { await confirmButton()!.props.onPress(); });
    mock.error = undefined;
    mock.baby.api.records.mockResolvedValue({ items: [], has_more: false });
    await act(async () => earlier.resolve({ items: [question], has_more: false }));
    await settle();
    expect(button("Try again")).toBeDefined();
    expect(mock.shared).toEqual([]);
  });
  it.each([true, false])("requires a fresh visit after a 404 at confirmation or preview (confirmation %s)", async confirming => {
    const visit = cachedVisit(true);
    const linked = mock.baby.state.records[1];
    const online = () => mock.baby.api.records.mockImplementation(async ({ kinds }: { kinds: string[] }) =>
      ({ items: kinds.includes("question") ? [linked] : [], has_more: false }));
    if (!confirming) online();
    await mount();
    mock.baby.api.record.mockRejectedValueOnce(new ApiError("Unavailable", 404));
    await act(async () => { await outgoing().props.onPress(); });
    if (confirming) await act(async () => { await confirmButton()!.props.onPress(); });
    expect(mock.baby.api.record).toHaveBeenCalled();
    expect(confirmButton()).toBeUndefined();
    online();
    await act(async () => { await button("Try again")!.props.onPress(); });
    await settle();
    offline();
    await act(async () => { await button("Try again")!.props.onPress(); });
    await settle();
    await act(async () => { await outgoing().props.onPress(); });
    expect(confirmButton()).toBeUndefined();
    expect(mock.shared).toEqual([]);
    online();
    mock.baby.api.record.mockResolvedValue(visit);
    await act(async () => { await button("Try again")!.props.onPress(); });
    await settle();
    await send();
    expect(mock.shared[0]).toContain("Is this rash fine?");
  });
  it("keeps a full PDF read refusal in force for offline notes", async () => {
    mock.baby.state.records = [question];
    await mount();
    mock.baby.api.records.mockRejectedValue(new ApiError("Denied", 403));
    await share();
    expect(mock.shared).toEqual([]);
    offline();
    await act(async () => { await button("Try again")!.props.onPress(); });
    await settle();
    await send();
    expect(mock.shared).toEqual([]);
    expect(confirmButton()).toBeUndefined();
  });
  it("blocks a cached parent preview after reconnect before local sync", async () => {
    const visit = cachedVisit(true);
    await mount();
    await act(async () => { await outgoing().props.onPress(); });
    expect(confirmButton()).toBeDefined();
    mock.baby.api.record.mockResolvedValue({ ...visit, revision: 2, data: { for_member: "other" } });
    await act(async () => { await confirmButton()!.props.onPress(); });
    expect(mock.shared).toEqual([]);
    expect(confirmButton()).toBeUndefined();
  });
  it("rechecks linked notes after reconnect even if the appointment is unchanged", async () => {
    const visit = cachedVisit();
    await mount();
    await act(async () => { await outgoing().props.onPress(); });
    expect(confirmButton()).toBeDefined();
    mock.baby.api.record.mockResolvedValue(visit);
    mock.baby.api.records.mockResolvedValue({ items: [], has_more: false });
    await act(async () => { await confirmButton()!.props.onPress(); });
    expect(mock.shared).toEqual([]);
    expect(confirmButton()).toBeUndefined();
  });
  it("does not treat denied access as an offline appointment", async () => {
    const visit = cachedVisit();
    mock.baby.api.record.mockResolvedValue(visit);
    mock.baby.api.records.mockRejectedValue(new ApiError("Denied", 403));
    await mount();
    await send();
    expect(mock.shared).toEqual([]);
  });
  it.each(["sibling", null])("rejects offline notes for a completed test now linked to %s", async child_id => {
    const visit = cachedVisit();
    mock.params.completedTest = "1";
    mock.params.eventZone = "Pacific/Guam";
    mock.baby.state.records[0] = { ...visit, child_id, data: { completed_test: true, timezone: "Pacific/Guam" } };
    await mount();
    await send();
    expect(mock.shared).toEqual([]);
    expect(notices().join(" ")).toContain("appointment changed");
  });
  it("checks the cached appointment again at offline confirmation", async () => {
    const visit = cachedVisit();
    await mount();
    await act(async () => { await outgoing().props.onPress(); });
    expect(confirmButton()).toBeDefined();
    mock.baby.state.records = [{ ...visit, child_id: "sibling", revision: 2 }, question];
    await act(async () => { await confirmButton()!.props.onPress(); });
    expect(mock.shared).toEqual([]);
  });
  it.each([true, false])("requires an explicit choice for a detached appointment (chosen %s)", async chosen => {
    mock.params = { child: "baby", visit: "v1", ...(chosen ? { detached: "1" } : {}) };
    mock.baby.api.record = vi.fn(async () => ({ ...row("v1", "event", ""), child_id: null, created_by: "other" }));
    await mount();
    await send();
    expect(mock.shared).toHaveLength(chosen ? 1 : 0);
  });
  it("lists what's on this phone and what's queued, and shares the ones ticked after checking for reconnection", async () => {
    offline();
    mock.baby.state.records = [question, secret];
    mock.baby.state.outbox = [queued("q2", "question", "Still queued", "New one")];
    await mount();
    expect(footerButton().props.disabled).toBe(true);
    expect(outgoing().props.disabled).toBe(false);
    mock.baby.api.records.mockClear();
    await send();
    expect(mock.baby.api.records).toHaveBeenCalled();
    expect(mock.baby.api.careStats).not.toHaveBeenCalled();
    expect(mock.shared[0]).toContain("Mia: questions and notes");
    expect(mock.shared[0]).toContain("Is this rash fine?");
    expect(mock.shared[0]).toContain("Still queued");
    expect(mock.shared[0]).not.toContain("So tired and scared tonight");
    expect(mock.shared[0]).not.toContain("<h2>Totals</h2>");
  });
  it("shows them before the network has answered at all", async () => {
    mock.stats = undefined; mock.baby.api.records = vi.fn(() => new Promise(() => undefined));
    mock.baby.state.records = [question];
    await mount();
    expect(choices().map((n) => n.props.label)).toContain("Rash");
    expect(outgoing().props.disabled).toBe(false);
  });
  it("has nothing to send when nothing is ticked", async () => {
    offline();
    mock.baby.state.records = [question];
    await mount();
    await act(async () => choices().find((n) => n.props.label === "Rash")!.props.onPress());
    expect(outgoing().props.disabled).toBe(true);
  });
  it("tells her what to do when it runs over a page", async () => {
    offline();
    mock.baby.state.records = [question];
    mock.result = { level: 4, fits: false };
    await mount();
    await send();
    expect(notices().join()).toMatch(/runs past a page/);
  });
});

describe("the extra logs on the screen", () => {
  const at = "2026-11-03T02:00:00.000Z";
  const log = (id: string, kind: BabyRecord["kind"], title: string, data: object, body = "", child: string | null = "baby") => ({ ...optimisticRecord({ id, kind, title, body, child_id: child, occurred_at: at, data: data as never }), revision: 1 });
  const dose = log("dose", "medicine", "Tylenol", { name: "Tylenol" }), pressure = log("bp", "custom", "118/76", { label: "Blood pressure" }, "", null);
  function setupWith(child: object, items: BabyRecord[]) {
    mock.stats = answer([day("2026-11-03")]);
    mock.params = { child: "baby", from: "2026-11-03", to: "2026-11-03" };
    mock.baby = { owner: "o", latest: () => mock.baby.state, state: { ...emptyState(), records: items, bootstrap: { generation: 1, children: [{ id: "baby", name: "Noa", revision: 1, ...child }], profile: { timezone: "Pacific/Guam" } } },
      api: { records: vi.fn(async ({ kinds }: { kinds: string[] }) => ({ items: items.filter((row) => kinds.includes(row.kind)), total: items.length, has_more: false })), careStats: vi.fn(async () => mock.stats) }, sync: vi.fn() };
  }
  it("lets her untick her own logs on an expecting summary, and puts what's ticked on the page", async () => {
    setupWith({ due_date: "2026-12-10" }, [dose, pressure]);
    await mount();
    expect(choices().find((n) => n.props.label === "Blood pressure")!.props.selected).toBe(true);
    await share();
    expect(mock.shared.at(-1)).toContain("Blood pressure: 118/76");
    await act(async () => choices().find((n) => n.props.label === "Blood pressure")!.props.onPress());
    await share();
    expect(mock.shared.at(-1)).not.toContain("118/76");
  });
  it("doesn't offer her logs for a baby who's here, and says the logs are on the page", async () => {
    setupWith({ birth_date: "2026-10-10" }, [dose, pressure]);
    await mount();
    expect(choices().some((n) => n.props.label === "Blood pressure")).toBe(false);
    expect(JSON.stringify(renderer!.toJSON())).toContain("1 medicine");
    await share();
    expect(mock.shared.at(-1)).toContain("Tylenol");
    expect(mock.shared.at(-1)).not.toContain("118/76");
  });
  it("leaves logs off a page of just questions and notes, since this phone may not hold them all", async () => {
    setupWith({ birth_date: "2026-10-10" }, [dose, log("q", "question", "Rash", {}, "Is this fine?")]);
    await mount();
    await sharePicked();
    expect(mock.shared.at(-1)).toContain("Rash");
    expect(mock.shared.at(-1)).not.toContain("Tylenol");
  });
});


it("scopes appointment questions, names the visit and lets her read before ticking", async () => {
  mock.params = { visit: "visit-a", visitTitle: "Mia’s check", at: new Date().toISOString(), child: "baby" };
  const linked = { ...question, data: { event_id: "visit-a" } }, other = { ...question, id: "other", title: "Another visit", data: { event_id: "visit-b" } };
  mock.baby.api.records = vi.fn(async (filters: any) => ({ items: [
    ...filters.kinds.includes("question") ? [linked, other] : [],
    ...filters.kinds.includes("journal") && !filters.event_id ? [{ ...secret, data: { ...secret.data, attachment_ids: ["photo"] } }] : [],
  ], has_more: false }));
  await mount();
  expect(mock.baby.api.records).toHaveBeenCalledWith(expect.objectContaining({ event_id: "visit-a", kinds: ["question"] }));
  expect(choices().some((n) => n.props.label === "Another visit")).toBe(false);
  expect(JSON.stringify(renderer!.toJSON())).toContain("For Mia’s check");
  const reader = renderer!.root.findAll((n) => String(n.type) === "QuietRow").find((n) => n.props.spokenDetail === "Tuesday night")!;
  await act(async () => reader.props.onPress());
  expect(mock.push).toHaveBeenCalledWith({ pathname: "/record/[id]", params: { id: "private", fromVisit: "visit-a", visitAt: mock.params.at } });
  expect(choices().find((n) => n.props.label === "Tuesday night")!.props.selected).toBe(false);
  await act(async () => choices().find((n) => n.props.label === "Show other saved questions")!.props.onPress());
  await settle();
  expect(choices().find((n) => n.props.label === "Another visit")!.props.selected).toBe(false);
});
it("calls a repeating visit's questions what they are, in plain words (#909)", async () => {
  mock.params = { visit: "visit", visitTitle: "Weekly check", series: "1", at: new Date().toISOString() };
  await mount();
  expect(JSON.stringify(renderer!.toJSON())).toContain("Questions for this repeating visit");
  expect(JSON.stringify(renderer!.toJSON())).not.toContain("series");
});
it("does not request future totals for a future appointment", async () => {
  mock.params = { visit: "visit", visitTitle: "Next check", at: "2099-11-01T00:00:00Z" };
  await mount();
  const to = renderer!.root.findAll((n) => String(n.type) === "DateField").find((n) => n.props.label === "To")!;
  expect(to.props.value).toBe(new Date().toLocaleDateString("en-CA", { timeZone: "Pacific/Guam" }));
});

it("forgets a journal tick when the visit changes on the same mounted summary", async () => {
  mock.params = { child: "baby", visit: "v1", at: new Date().toISOString() };
  await mount();
  await act(async () => choices().find((n) => n.props.label === "Tuesday night")!.props.onPress());
  expect(choices().find((n) => n.props.label === "Tuesday night")!.props.selected).toBe(true);
  mock.params = { child: "baby", visit: "v2", at: new Date().toISOString() }; await update();
  expect(choices().find((n) => n.props.label === "Tuesday night")!.props.selected).toBe(false);
});
it("leaves a sibling's and an unassigned question on the same visit off this baby's screen and PDF (#1208)", async () => {
  mock.params = { visit: "visit", child: "baby", at: new Date().toISOString() };
  mock.baby.state.bootstrap.children.push({ id: "noa", name: "Noa", revision: 1 });
  const mia = { ...question, title: "Mia question", body: "Mia only words", data: { event_id: "visit" } }, noa = { ...question, id: "q-noa", child_id: "noa", title: "Noa question", body: "Noa only words", data: { event_id: "visit" } },
    general = { ...question, id: "q-general", child_id: null, title: "General question", body: "Nobody's words", data: { event_id: "visit" } };
  mock.baby.api.records = vi.fn(async (f: any) => ({ items: f.kinds.includes("question") ? [mia, noa, general] : [], total: 3, has_more: false }));
  await mount();
  expect(choices().map((n) => n.props.label)).not.toContain("Noa question");
  expect(choices().map((n) => n.props.label)).not.toContain("General question");
  expect(choices().find((n) => n.props.label === "Mia question")!.props.detail).toContain("For Mia");
  await sharePicked();
  expect(mock.shared[0]).toContain("Mia only words");
  expect(mock.shared[0]).not.toMatch(/For Mia:|Noa|Nobody's words|General:/);
});

it.each([
  { child: "baby", visit: "visit", at: "2026-11-14T14:00:00Z", visitAt: "2026-11-07T14:00:00Z" },
  { child: "baby", visit: "visit", at: "2026-11-14T14:00:00Z" },
  {},
] as Record<string, string>[])("keeps the occurrence return hint while opening a full entry, and leaves Stats unscoped (%j)", async (params) => {
  mock.params = params;
  const linked = { ...question, title: "Visit question", body: "Question marker", data: { event_id: "visit", attachment_ids: ["photo"] } },
    short = { ...linked, id: "short", title: "All of it is here", data: { event_id: "visit" } };
  mock.baby.api.records = vi.fn(async (filters: any) => ({ items: filters.kinds.includes("question") ? [linked, short] : [], has_more: false }));
  await mount();
  const readers = renderer!.root.findAll((n) => String(n.type) === "QuietRow" && n.props.title === "Read full entry"), [reader] = readers;
  // Only the one with more to it: a second row that repeats the words above it is noise.
  expect(readers.map((n) => n.props.spokenDetail)).toEqual(["Visit question"]);
  await act(async () => reader.props.onPress());
  expect(mock.push).toHaveBeenCalledWith({ pathname: "/record/[id]", params: { id: linked.id, ...(params.visit ? { fromVisit: params.visit, visitAt: params.visitAt ?? params.at } : {}) } });
});


it("never shows another baby's visit question, even among other saved questions (#1208)", async () => {
  const other = { ...question, id: "other-baby", child_id: "noa", title: "Noa question", data: { event_id: "visit" } };
  mock.params = { visit: "visit", child: "baby" };
  mock.baby.state.bootstrap.children.push(child("noa", "Noa"));
  mock.baby.api.records = vi.fn(async (f: any) => ({ items: f.kinds.includes("question") && (f.event_id === "visit" || !f.child_id) ? [other] : [], has_more: false }));
  await mount();
  expect(choices().find((n) => n.props.label === "Noa question")).toBeUndefined();
  await act(async () => choices().find((n) => n.props.label === "Show other saved questions")!.props.onPress());
  await settle();
  expect(choices().find((n) => n.props.label === "Noa question")).toBeUndefined();
});
it.each([true, false])("offers an unlinked private question on the upcoming visit day only on an expecting page, unticked, as a question without a future time (born %s)", async (born) => {
  const at = new Date(Date.now() + 3 * 86400000).toISOString(), kept = { ...question, id: "kept", child_id: null, title: "Question for Mia", body: "Private future question", occurred_at: at, data: { just_me: true } };
  if (!born) mock.baby.state.bootstrap.children = [{ id: "baby", name: "Mia", revision: 1, due_date: "2027-01-10" }];
  mock.params = { visit: "future", child: "baby", at };
  mock.baby.api.records = vi.fn(async (f: any) => ({ items: f.kinds.includes("question") && !f.event_id ? [kept] : [], has_more: false }));
  await mount();
  const entry = () => choices().find((n) => n.props.label === "Question for Mia");
  if (born) return expect(entry()).toBeUndefined();
  expect(entry()).toBeDefined();expect(entry()!.props.selected).toBe(false);
  await act(async () => entry()!.props.onPress());
  await sharePicked();
  const html = mock.shared.at(-1)!;
  expect(html).toContain("<h2>Questions for the doctor</h2>"); expect(html).toContain("Private future question");
  expect(html).not.toContain("<h2>Notes</h2>");
});
it("leaves private questions off a born baby's summary, and unticked on an expecting one", async () => {
  mock.baby.api.records = vi.fn(async (f: any) => ({ items: f.kinds.includes("question") ? [{ ...question, data: { just_me: true } }] : [], has_more: false }));
  await mount(); expect(choices().find((n) => n.props.label === "Rash")).toBeUndefined();
  await act(async () => renderer!.unmount());
  mock.baby.state.bootstrap.children = [{ id: "baby", name: "Mia", revision: 1, due_date: "2027-01-10" }];
  await mount(); expect(choices().find((n) => n.props.label === "Rash")!.props.selected).toBe(false);
});

describe("health concerns (#977)", () => {
  const photo = "11111111-2222-3333-4444-555555555555",
    concern = (id: string, title: string, space?: string) => ({ ...row(id, "journal", "Eyes and chest", title), ...(space ? { space_id: space } : {}), data: { concern: true, attachment_ids: [photo] } });
  const serve = (items: BabyRecord[]) => mock.baby.api.records.mockImplementation(async (filters: { kinds: string[] }) => {
    const found = items.filter((item) => filters.kinds.includes(item.kind));
    return { items: found, total: found.length, has_more: false };
  });
  it("lists a shared concern ticked, as words and a date, and says its photos stay in the app", async () => {
    mock.baby.state.bootstrap.children[0].space_id = "fam";
    mock.baby.state.bootstrap = { ...mock.baby.state.bootstrap, personal_space_id: "me", spaces: [{ id: "me", kind: "personal", role: "parent", generation: 1 }, { id: "fam", kind: "family", role: "parent", generation: 1 }] };
    serve([concern("c", "Looks yellow", "fam"), secret]);
    await mount();
    const section = renderer!.root.findAll((n) => String(n.type) === "Section").find((n) => n.props.title === "Health concerns");
    expect(section).toBeDefined();
    const item = choices().find((n) => n.props.label === "Looks yellow")!;
    expect(item.props.selected).toBe(true);
    // Counted as the album sorts it: a photo until this phone reads it isn't an image. The summary itself still says Attachments.
    expect(item.props.detail).toContain("1 photo");
    // A concern isn't also in the journal she ticks.
    const journal = renderer!.root.findAll((n) => String(n.type) === "Section").find((n) => n.props.title === "Your journal")!;
    expect(journal.findAll((n) => String(n.type) === "Choice").map((n) => n.props.label)).not.toContain("Looks yellow");
    await share();
    expect(mock.shared[0]).toContain("Looks yellow.</b> Eyes and chest. Attachments in the app.");
    expect(mock.shared[0]).not.toMatch(/<img|data:image/);
    expect(mock.shared[0]).not.toContain(photo);
  });
  it.each([
    ["with no family flag (spaces unset)", undefined, undefined, true],
    ["with the flag on and no family", [{ id: "me", kind: "personal", role: "parent", generation: 1 }], "me", true],
    ["in a family, kept as Just me", [{ id: "me", kind: "personal", role: "parent", generation: 1 }, { id: "fam", kind: "family", role: "parent", generation: 1 }], "me", false],
    ["in a family, shared", [{ id: "me", kind: "personal", role: "parent", generation: 1 }, { id: "fam", kind: "family", role: "parent", generation: 1 }], "fam", true],
  ])("starts a solo parent's concern ticked, and leaves a Just me one in a family off a family baby's page (#1208): %s", async (_, spaces, space, shown) => {
    mock.baby.state.bootstrap = { ...mock.baby.state.bootstrap, ...(spaces ? { personal_space_id: "me", spaces } : {}) };
    if (spaces?.length === 2) mock.baby.state.bootstrap.children[0].space_id = "fam";
    serve([concern("c", "Looks yellow", space as string | undefined)]);
    await mount();
    const item = choices().find((n) => n.props.label === "Looks yellow");
    if (!shown) return expect(item).toBeUndefined();
    expect(item!.props.selected).toBe(true);
    expect(item!.props.detail).not.toContain("Just me");
  });
  it("leaves a concern she kept to herself off a family baby's screen and PDF, online and offline", async () => {
    mock.baby.state.bootstrap = { ...mock.baby.state.bootstrap, personal_space_id: "me", spaces: [{ id: "me", kind: "personal", role: "parent", generation: 1 }, { id: "fam", kind: "family", role: "parent", generation: 1 }] };
    mock.baby.state.bootstrap.children[0].space_id = "fam";
    const kept = concern("c", "Just between us", "me");
    mock.baby.state.records = [kept];
    serve([kept]);
    await mount();
    expect(choices().find((n) => n.props.label === "Just between us")).toBeUndefined();
    await share();
    expect(mock.shared[0]).not.toContain("Just between us");
  });
});

describe("hospital details opt-in and exact preview (#1112)", () => {
  const familySpaces = (role: "parent" | "caregiver" = "parent") => ({
    personal_space_id: "me",
    spaces: [
      { id: "me", kind: "personal" as const, role: "parent" as const, generation: 1, access_version: 1 },
      { id: "fam", kind: "family" as const, role, generation: 1, access_version: 1 },
    ],
  });
  const recent = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
  const sharedCheckIn: BabyRecord = { ...row("h-in", "journal", "Arrived at L&D", "Checked in"), space_id: "fam", occurred_at: recent(3), data: { birth_step: "checked_in" } };
  const sharedCheck: BabyRecord = { ...row("h-chk", "journal", "Check note", "Check"), space_id: "fam", occurred_at: recent(2.5), data: { birth_step: "check", check: { dilation_cm: 2, dilation_to_cm: 3, weight: 189, weight_unit: "lb" } } };
  const sharedSentHome: BabyRecord = { ...row("h-home", "journal", "Rest at home", "Sent home"), space_id: "fam", occurred_at: recent(2), data: { birth_step: "sent_home", sent_home: { reasons: ["not_dilated_enough"], instructions: "Return at 5-1-1" } } };
  const privateBirthCheck: BabyRecord = { ...row("h-priv", "journal", "Private labor note", "Private check"), space_id: "me", occurred_at: recent(1.5), data: { birth_step: "check", check: { dilation_cm: 5, weight: 190, weight_unit: "lb" } } };
  const privateWater: BabyRecord = { ...row("h-water", "journal", "Private water note", "Water broke"), space_id: "me", occurred_at: recent(1.2), data: { birth_step: "other", water: { amount: "gush" } } };
  const ordinaryJournal: BabyRecord = { ...row("j-ord", "journal", "Walked in the park", "Park walk"), space_id: "fam", occurred_at: recent(1), data: {} };

  const allRecords = [sharedCheckIn, sharedCheck, sharedSentHome, privateBirthCheck, privateWater, ordinaryJournal, question];
  // Labor checks are hers: they're offered only on the expecting page, never on a born child's (#1208).
  const expecting = () => { mock.baby.state.bootstrap.children = [{ id: "baby", name: "Mia", revision: 1, due_date: "2027-01-10" }]; };
  const serveAll = () => {
    mock.baby.state.bootstrap = { ...mock.baby.state.bootstrap, ...familySpaces("parent"), children: mock.baby.state.bootstrap.children.map((one: import("./models").Child) => ({ ...one, space_id: "fam" })) };
    mock.baby.state.records = allRecords;
    mock.baby.api.records.mockImplementation(async (filters: { kinds: string[] }) => {
      const items = allRecords.filter((item) => filters.kinds.includes(item.kind));
      return { items, total: items.length, has_more: false };
    });
  };
  const section = (title: string) => renderer!.root.findAll((n) => String(n.type) === "Section").find((n) => n.props.title === title);
  const renderedText = () => JSON.stringify(renderer!.toJSON());

  it("never offers legacy hospital lines on a born child's page, or puts them in its preview or PDF (#1208)", async () => {
    serveAll();
    await mount();
    expect(section("Hospital visits & checks")).toBeUndefined();
    await act(async () => { await footerButton().props.onPress(); });
    expect(renderedText()).not.toMatch(/Last check|Return at 5-1-1|Hospital visits/);
    await act(async () => { await confirmButton()!.props.onPress(); });
    expect(mock.shared[0]).not.toMatch(/Last check|Return at 5-1-1|Hospital visits|Private labor note/);
  });

  it("excludes birth entries from Your journal, leaves legacy hospital lines unchecked, shows exact preview before share, and resets opt-in on each export", async () => {
    serveAll(); expecting();
    await mount();

    // Your journal contains only the ordinary journal entry, never birth entries.
    const journalChoices = section("Your journal")!.findAll((n) => String(n.type) === "Choice").map((n) => n.props.label);
    expect(journalChoices).toEqual(["Park walk"]);

    // Legacy shared hospital lines start unchecked; private entries and maternal weight are absent.
    const hospitalSection = section("Hospital visits & checks")!;
    const hospitalChoices = hospitalSection.findAll((n) => String(n.type) === "Choice");
    expect(hospitalChoices).toHaveLength(2);
    expect(hospitalChoices.every((n) => n.props.selected === false)).toBe(true);
    expect(hospitalChoices.map((n) => n.props.label).join(" ")).not.toContain("189");
    expect(hospitalChoices.map((n) => n.props.label).join(" ")).not.toContain("5 cm");
    expect(hospitalChoices.map((n) => n.props.label).join(" ")).not.toContain("Water");

    // Tapping Preview opens exact preview without calling system share yet.
    await act(async () => { await footerButton().props.onPress(); });
    expect(mock.shared).toEqual([]);
    expect(section("Exact preview")).toBeDefined();
    const initialPreviewText = section("Exact preview")!.findAll((n) => String(n.type) === "Copy").map((n) => n.props.children).join("\n");
    expect(initialPreviewText).not.toContain("Return at 5-1-1");
    expect(initialPreviewText).not.toContain("Last check:");
    expect(renderedText()).not.toContain("189");

    // Back to edit preserves form state without sharing (UX-05).
    await act(async () => { button("Back to edit")!.props.onPress(); });
    expect(mock.shared).toEqual([]);
    expect(section("Your journal")).toBeDefined();

    // Open preview again, opt in to only the first hospital line inside preview, verify exact preview updates, then confirm share.
    await act(async () => { await footerButton().props.onPress(); });
    const previewHospitalChoices = () => section("Hospital visits & checks")!.findAll((n) => String(n.type) === "Choice");
    expect(previewHospitalChoices().every((n) => n.props.selected === false)).toBe(true);
    await act(async () => { await previewHospitalChoices()[0].props.onPress(); await new Promise((resolve) => setTimeout(resolve, 5)); });
    const previewCardText = section("Exact preview")!.findAll((n) => String(n.type) === "Copy").map((n) => n.props.children).join("\n");
    expect(previewCardText).toContain("Last check: 2–3 cm");
    expect(previewCardText).not.toContain("Return at 5-1-1");
    expect(previewCardText).not.toContain("189");

    await act(async () => { await confirmButton()!.props.onPress(); });
    expect(mock.shared).toHaveLength(1);
    expect(mock.shared[0]).toContain("Last check: 2–3 cm");
    expect(mock.shared[0]).not.toContain("Return at 5-1-1");
    expect(mock.shared[0]).not.toContain("189");
    expect(mock.shared[0]).not.toContain("Private labor note");

    // After export, legacy hospital lines reset to unchecked for the next export.
    const afterExportChoices = section("Hospital visits & checks")!.findAll((n) => String(n.type) === "Choice");
    expect(afterExportChoices.every((n) => n.props.selected === false)).toBe(true);
  });

  it("applies the same exclusions, unchecked hospital opt-in, partial notice, and exact preview in offline questions-and-notes mode", async () => {
    serveAll(); expecting();
    mock.error = "You're offline.";
    mock.stats = undefined;
    mock.baby.api.careStats = vi.fn(() => Promise.reject(Error("You're offline.")));
    mock.baby.api.records = vi.fn(() => Promise.reject(new ApiError("You're offline.", 0)));
    await mount();

    expect(section("Your journal")!.findAll((n) => String(n.type) === "Choice").map((n) => n.props.label)).toEqual(["Park walk"]);
    expect(section("Hospital visits & checks")!.findAll((n) => String(n.type) === "Choice").every((n) => n.props.selected === false)).toBe(true);

    // Open offline questions-and-notes preview without hitting API or sharing yet.
    mock.baby.api.records.mockClear();
    await act(async () => { await button("Share questions and notes")!.props.onPress(); });
    expect(mock.shared).toEqual([]);
    expect(mock.baby.api.records).not.toHaveBeenCalled();
    const previewCardText = section("Exact preview")!.findAll((n) => String(n.type) === "Copy").map((n) => n.props.children).join("\n");
    expect(previewCardText).toContain("Built from this phone only. Earlier synced entries may be missing while offline or still loading.");
    expect(previewCardText).not.toContain("Last check:");
    expect(previewCardText).not.toContain("Return at 5-1-1");

    await act(async () => { await confirmButton()!.props.onPress(); });
    expect(mock.shared).toHaveLength(1);
    expect(mock.shared[0]).toContain("Built from this phone only. Earlier synced entries may be missing while offline or still loading.");
    expect(mock.shared[0]).not.toContain("Hospital visits &amp; checks");
    expect(mock.shared[0]).not.toContain("189");
  });

  it("uses local-only coverage wording when opening questions-and-notes preview while server records are still loading", async () => {
    serveAll();
    const loading = later<any>();
    mock.baby.api.records = vi.fn(() => loading.promise);
    await mount();

    await act(async () => { await button("Share questions and notes")!.props.onPress(); });
    const previewCardText = section("Exact preview")!.findAll((n) => String(n.type) === "Copy").map((n) => n.props.children).join("\n");
    expect(previewCardText).toContain("Built from this phone only. Earlier synced entries may be missing while offline or still loading.");
    // Resolve pending fetch cleanly so no dangling promise remains; preview closes instead of silently mutating.
    await act(async () => { loading.resolve({ items: allRecords, total: allRecords.length, has_more: false }); await new Promise((resolve) => setTimeout(resolve, 5)); });
    expect(confirmButton()).toBeUndefined();
    expect(mock.shared).toEqual([]);
  });

  it("does not transfer hospital ticks when cache->server or retry reorders visits or replaces the latest check", async () => {
    mock.baby.state.bootstrap = { ...mock.baby.state.bootstrap, ...familySpaces("parent") }; expecting();
    // Start with local cache holding one visit and a 2-3 cm check.
    mock.baby.state.records = [sharedCheckIn, sharedCheck, sharedSentHome, ordinaryJournal, question];
    const serverFetch = later<any>();
    mock.baby.api.records = vi.fn((filters: { kinds: string[] }) =>
      filters.kinds.includes("journal") ? serverFetch.promise : Promise.resolve({ items: [], total: 0, has_more: false }),
    );
    await mount();

    const hospitalChoices = () => section("Hospital visits & checks")!.findAll((n) => String(n.type) === "Choice");
    expect(hospitalChoices()).toHaveLength(2);
    // Tick both latest check and Visit 1 from local cache.
    await act(async () => { hospitalChoices()[0].props.onPress(); hospitalChoices()[1].props.onPress(); });
    expect(hospitalChoices().every((n) => n.props.selected === true)).toBe(true);

    // Server responds with an earlier visit AND a newer 4 cm check: ticks must NOT transfer to either line.
    const earlierIn: BabyRecord = { ...row("h-early-in", "journal", "", "Checked in"), space_id: "fam", occurred_at: recent(6), data: { birth_step: "checked_in" } };
    const earlierOut: BabyRecord = { ...row("h-early-out", "journal", "", "Sent home"), space_id: "fam", occurred_at: recent(5), data: { birth_step: "sent_home", sent_home: { reasons: ["contractions_slowed"] } } };
    const newerCheck: BabyRecord = { ...row("h-chk-new", "journal", "", "Check"), space_id: "fam", occurred_at: recent(1.8), data: { birth_step: "check", check: { dilation_cm: 4 } } };
    await act(async () => {
      serverFetch.resolve({ items: [earlierIn, earlierOut, sharedCheckIn, sharedCheck, newerCheck, sharedSentHome, ordinaryJournal], total: 7, has_more: false });
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    expect(hospitalChoices().every((n) => n.props.selected === false)).toBe(true);
  });

  it("fits before previewing a shortened level (including doctor), confirms that frozen HTML, and aborts if confirm no longer fits", async () => {
    serveAll();
    mock.baby.state.bootstrap.contacts = {};
    mock.baby.state.bootstrap.children = [{ ...mock.baby.state.bootstrap.children[0], details: { doctor: { name: "Dr. Kim", phone: "555-0100" } } }];
    const manyNotes = Array.from({ length: 6 }, (_, i) => ({
      ...row(`note-${i}`, "feeding", `Long feeding note ${i} ${"detail ".repeat(25)}`),
      space_id: "fam", occurred_at: recent(0.5 + i * 0.1),
    }));
    mock.baby.api.records.mockImplementation(async (filters: { kinds: string[] }) => {
      const items = [...allRecords, ...manyNotes].filter((item) => filters.kinds.includes(item.kind));
      return { items, total: items.length, has_more: false };
    });
    await mount();

    // Tick doctor on page.
    await act(async () => { choices().find((n) => /Dr\. Kim/.test(n.props.label))!.props.onPress(); });
    // Simulate fitOnePagePdf needing level 5 (lastSummaryLevel) to fit on one page.
    mock.result = { level: 5, fits: true };
    await act(async () => { await footerButton().props.onPress(); });

    expect(mock.shared).toEqual([]);
    const previewCardText = section("Exact preview")!.findAll((n) => String(n.type) === "Copy").map((n) => n.props.children).join("\n");
    expect(previewCardText).toContain("For Dr. Kim · 555-0100");
    expect(previewCardText).toContain("4 more entries not on this page.");
    expect(notices().join()).toContain("shortened or left out");

    // If confirm print suddenly runs over one page, abort without sharing.
    mock.shareFits = false;
    await act(async () => { await confirmButton()!.props.onPress(); });
    expect(mock.shared).toEqual([]);
    expect(confirmButton()).toBeUndefined();
    expect(notices().join()).toContain("runs past a page");

    // When it still fits on confirm, share that exact frozen shortened HTML.
    mock.shareFits = true;
    await act(async () => { await footerButton().props.onPress(); });
    await act(async () => { await confirmButton()!.props.onPress(); });
    expect(mock.shared).toHaveLength(1);
    expect(mock.shared[0]).toContain("For Dr. Kim · 555-0100");
    expect(mock.shared[0]).toContain("4 more entries not on this page.");
  });

  it("aborts sharing if queued pending entries or stats change during async fitting or before confirm handoff", async () => {
    serveAll();
    await mount();

    // Case 1: outbox entry content changes during async fitOnePagePdf.
    const fitting = later<void>();
    mock.fitWait = fitting.promise;
    const opening = act(async () => { await footerButton().props.onPress(); });
    mock.baby.state = {
      ...mock.baby.state,
      outbox: [{ id: "m1", generation: 1, type: "save", files: [], record: { ...ordinaryJournal, body: "Edited offline" } }],
    };
    fitting.resolve();
    await opening;
    expect(confirmButton()).toBeUndefined();
    expect(mock.shared).toEqual([]);
    expect(notices().join()).toContain("Nothing was shared");

    // Case 2: outbox mutates with the same mutation ID right before confirm handoff.
    mock.fitWait = null;
    mock.baby.state = { ...mock.baby.state, outbox: [] };
    await update();
    await act(async () => { await button("Share questions and notes")!.props.onPress(); });
    expect(confirmButton()).toBeDefined();

    const handingOff = later<void>();
    mock.exportWait = handingOff.promise;
    const confirming = act(async () => { await confirmButton()!.props.onPress(); });
    mock.baby.state = {
      ...mock.baby.state,
      outbox: [{ id: "m-new", generation: 1, type: "save", files: [], record: { ...ordinaryJournal, body: "Changed before handoff" } }],
    };
    handingOff.resolve();
    await confirming;
    expect(mock.shared).toEqual([]);
    expect(confirmButton()).toBeUndefined();
    expect(notices().join()).toContain("Nothing was shared");
  });

  it.each(["GO_BACK", "POP", "REPLACE"])("keeps selections when leaving the preview with %s", async (type) => {
    serveAll();
    await mount();

    // Tick the ordinary journal entry so we can verify edit state is preserved.
    const parkChoice = () => choices().find((n) => n.props.label === "Park walk")!;
    expect(parkChoice().props.selected).toBe(false);
    await act(async () => { parkChoice().props.onPress(); });
    expect(parkChoice().props.selected).toBe(true);

    await act(async () => { await footerButton().props.onPress(); });
    expect(confirmButton()).toBeDefined();
    expect(mock.guard).toBeTypeOf("function");
    await act(async () => { mock.guard!({ data: { action: { type } } }); });
    expect(mock.dispatch).not.toHaveBeenCalled();
    expect(mock.guard).toBeNull();
    expect(confirmButton()).toBeUndefined();
    expect(parkChoice().props.selected).toBe(true);
    expect(mock.shared).toEqual([]);
  });

  it("excludes videos from screen details, preview, and exported PDF", async () => {
    const videoConcern: BabyRecord = { ...row("c-vid", "journal", "Short cough", "Cough"), space_id: "fam", occurred_at: recent(1), data: { concern: true } };
    const videoFile = { id: "v1", uri: "file:///cough.mov", name: "cough.mov", mime_type: "video/quicktime" };
    mock.baby.state.bootstrap = { ...mock.baby.state.bootstrap, ...familySpaces("parent"), children: mock.baby.state.bootstrap.children.map((one: import("./models").Child) => ({ ...one, space_id: "fam" })) };
    mock.baby.state.records = [videoConcern];
    mock.baby.state.outbox = [{ id: "mv", generation: 1, type: "save", record: videoConcern, files: [videoFile] }];
    mock.baby.api.records.mockImplementation(async (filters: { kinds: string[] }) => ({
      items: filters.kinds.includes("journal") ? [videoConcern] : [], total: 1, has_more: false,
    }));
    await mount();

    const concernChoice = choices().find((n) => n.props.label === "Cough")!;
    expect(concernChoice.props.detail).not.toContain("photo");
    expect(concernChoice.props.detail).not.toContain("paper");

    await sharePicked();
    expect(mock.shared[0]).toContain("Short cough");
    expect(mock.shared[0]).not.toContain("Attachments in the app");
    expect(mock.shared[0]).not.toContain("Photos in the app");
    expect(mock.shared[0]).not.toMatch(/video|cough\.mov/i);
  });

  it("blocks sharing and closes the preview if family access changes while preview is open", async () => {
    serveAll();
    await mount();

    await act(async () => { await footerButton().props.onPress(); });
    expect(confirmButton()).toBeDefined();

    // Demote to caregiver while preview is open.
    mock.baby.state = { ...mock.baby.state, bootstrap: { ...mock.baby.state.bootstrap, ...familySpaces("caregiver") } };
    await act(async () => { await confirmButton()!.props.onPress(); });

    expect(mock.shared).toEqual([]);
    expect(confirmButton()).toBeUndefined();
    expect(notices().join()).toContain("Access changed");
  });

  it("never shows hospital lines to a caregiver", async () => {
    serveAll();
    mock.baby.state.bootstrap = { ...mock.baby.state.bootstrap, ...familySpaces("caregiver") };
    await mount();
    expect(section("Hospital visits & checks")).toBeUndefined();
  });
});

it.each(["Preview", "Share questions and notes"])("blocks a completed checkup whose child link changes before confirming %s", async action => {
  const visit = { ...row("visit", "event", ""), data: { completed_test: true, timezone: "Pacific/Guam" } };
  mock.params = { child: "baby", visit: visit.id, visitTitle: "Screening", completedTest: "1",
    eventZone: visit.data.timezone, at: visit.occurred_at };
  mock.baby.api.record = vi.fn().mockResolvedValue(visit);
  mock.baby.api.records = vi.fn(async (f: any) => ({
    items: f.kinds.includes("question") ? [{ ...question, data: { event_id: visit.id } }] : [], has_more: false,
  }));
  await mount();
  await act(async () => { await button(action)!.props.onPress(); });
  expect(confirmButton()).toBeDefined();
  mock.baby.api.record.mockResolvedValue({ ...visit, child_id: action === "Preview" ? "sibling" : null, revision: 2 });
  await act(async () => { await confirmButton()!.props.onPress(); });
  expect(mock.shared).toEqual([]);
  expect(confirmButton()).toBeUndefined();
});

it.each([404, 410, 503])("keeps a detached shot exportable only after a terminal checkup lookup (%s)", async status => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-03-15T23:00:00Z") });
  mock.baby.state.bootstrap.profile.timezone = "Pacific/Honolulu";
  mock.params = { child: "baby", from: "2027-03-09", to: "2027-03-09", visit: "visit", visitTitle: "Old checkup",
    completedTest: "1", eventZone: "Pacific/Kiritimati", at: "2027-03-09T22:00:00Z" };
  const shot = { ...row("shot", "custom", "", "Unlinked shot"), occurred_at: mock.params.at, data: { label: "Shot" } };
  mock.baby.api.record = vi.fn().mockRejectedValue({ status });
  mock.baby.api.records = vi.fn(async (f: any) => ({
    items: !f.event_id && f.kinds.includes("custom") ? [shot] : [], total: 1, has_more: false,
  }));
  await mount();
  expect(footerButton().props.disabled).toBe(status === 503);
  if (status === 503) return;
  await share();
  expect(mock.shared[0]).toContain("Unlinked shot</b> March 9, 2027");
  expect(mock.shared[0]).not.toContain("Old checkup");
});

it.each([[404, true], [404, false], [503, true], [503, false], [410, true], [410, false]] as const)("rechecks a past linked summary (%s, already previewed %s)", async (status, previewed) => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-03-15T23:00:00Z") });
  mock.baby.state.bootstrap.profile.timezone = "Pacific/Honolulu";
  mock.params = { child: "baby", from: "2027-03-09", to: "2027-03-09", visit: "visit", visitTitle: "Old checkup",
    completedTest: "1", eventZone: "Pacific/Kiritimati", at: "2027-03-09T22:00:00Z" };
  const visit = { ...row("visit", "event", ""), occurred_at: mock.params.at, data: { completed_test: true, timezone: mock.params.eventZone } };
  let changed = false;
  mock.baby.api.record = vi.fn(async () => {
    if (changed) throw { status };
    return visit;
  });
  mock.baby.api.records = vi.fn(async (f: any) => {
    // For 410 the deletion happens after the broad read but before the linked one.
    if (changed && status === 410 && f.event_id) return { items: [], total: 0, has_more: false };
    if (changed && status === 503) throw { status };
    const shot = { ...row("shot", "custom", "", "Shot A"), occurred_at: mock.params.at, data: { label: "Shot", event_id: changed && status !== 410 ? null : "visit" } };
    const items = [visit, shot].filter(r => f.kinds.includes(r.kind) && !(changed && status !== 410 && (r === visit || f.event_id)));
    return { items, total: items.length, has_more: false };
  });
  await mount();
  if (previewed) {
    await act(async () => { await footerButton().props.onPress(); });
    expect(confirmButton()).toBeTruthy();
  }
  changed = true;
  await act(async () => { await (previewed ? confirmButton()! : footerButton()).props.onPress(); });
  expect(mock.shared).toEqual([]);
  expect(confirmButton()).toBeFalsy();
});

it.each(["2027-03-09", "2027-03-10"])("blocks a shot deleted between the broad and linked confirmation reads for %s", async day => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-03-09T23:00:00Z") });
  mock.baby.state.bootstrap.profile.timezone = "Pacific/Honolulu";
  mock.params = { child: "baby", from: day, to: day, visit: "visit", visitTitle: "Checkup",
    completedTest: "1", eventZone: "Pacific/Kiritimati", at: "2027-03-09T22:00:00Z" };
  const visit = { ...row("visit", "event", ""), occurred_at: mock.params.at, data: { completed_test: true, timezone: mock.params.eventZone } };
  const shot = { ...row("shot", "custom", "", "Shot A"), occurred_at: mock.params.at, data: { label: "Shot", event_id: "visit" } };
  let confirming = false;
  mock.baby.api.record = vi.fn(async () => visit);
  mock.baby.api.records = vi.fn(async (f: any) => {
    const items = [visit, shot].filter(r => f.kinds.includes(r.kind) && (!f.event_id || !confirming));
    return { items, total: items.length, has_more: false };
  });
  await mount();
  await act(async () => { await footerButton().props.onPress(); });
  expect(confirmButton()).toBeTruthy();
  confirming = true;
  await act(async () => { await confirmButton()!.props.onPress(); });
  expect(mock.shared).toEqual([]);
  expect(confirmButton()).toBeFalsy();
});

describe("changing whose summary or access while it's made (#1208)", () => {
  const whose = (id: string) => renderer!.root.findAll((n) => String(n.type) === "Chips").find((n) => n.props.label === "Whose summary")!.props.onChange(id);
  const siblings = () => {
    mock.baby.state.bootstrap.children = [child("baby", "Mia"), child("noa", "Noa")];
    const noa = { ...question, id: "q-noa", child_id: "noa", title: "Noa question", body: "Noa only words" };
    mock.baby.api.records = vi.fn(async (filters: any) => {
      const items = [secret, question, note, noa].filter((item) => filters.kinds.includes(item.kind) && (!filters.child_id || item.child_id === filters.child_id));
      return { items, total: items.length, has_more: false };
    });
  };
  it.each(["fit", "handoff"])("shares nothing when she switches to a sibling or to her own page during %s", async (stage) => {
    for (const next of ["noa", "me"]) {
      siblings();
      await mount();
      const pause = later<void>(), started = later<void>();
      const wait = { then(resolve: () => void) { started.resolve(); return pause.promise.then(resolve); } } as Promise<void>;
      if (stage === "fit") mock.fitWait = wait;
      else {
        await act(async () => { await footerButton().props.onPress(); });
        mock.exportWait = wait;
      }
      await act(async () => {
        const sharing = (stage === "fit" ? footerButton() : confirmButton()!).props.onPress();
        await started.promise;
        // The preview's header holds the choice away during handoff, so a late switch comes from a link or restore.
        if (stage === "fit") whose(next);
        else mock.baby.state = { ...mock.baby.state, bootstrap: { ...mock.baby.state.bootstrap, children: [child("noa", "Noa")] } };
        pause.resolve();
        await sharing;
      });
      await settle();
      expect(mock.shared).toEqual([]);
      expect(confirmButton()).toBeUndefined();
      await act(async () => renderer!.unmount());
      mock.fitWait = null; mock.exportWait = null;
    }
  });
  it("shares nothing when her access changes while the page is fitted", async () => {
    const spaces = [{ id: "p", kind: "personal", role: "parent", generation: 1, access_version: 1 }, { id: "f", kind: "family", role: "parent", generation: 1, access_version: 1 }];
    mock.baby.state.bootstrap = { ...mock.baby.state.bootstrap, personal_space_id: "p", spaces };
    await mount();
    const pause = later<void>();
    mock.fitWait = pause.promise;
    await act(async () => {
      const sharing = footerButton().props.onPress();
      mock.baby.state = { ...mock.baby.state, bootstrap: { ...mock.baby.state.bootstrap, spaces: [{ ...spaces[1], generation: 2 }, spaces[0]] } };
      pause.resolve();
      await sharing;
    });
    expect(confirmButton()).toBeUndefined();
    expect(mock.shared).toEqual([]);
    expect(notices().join()).toContain("Access changed");
  });
  it("names the child on the preview it will share, and only that child's entries", async () => {
    siblings();
    await mount();
    await act(async () => whose("noa"));
    await settle();
    await act(async () => { await footerButton().props.onPress(); });
    const preview = JSON.stringify(renderer!.toJSON());
    expect(preview).toContain("Noa: care summary");
    expect(preview).toContain("Noa only words");
    expect(preview).not.toMatch(/Is this rash fine|Spit up after|So tired/);
    await act(async () => { await confirmButton()!.props.onPress(); });
    expect(mock.shared[0]).toContain("Noa: care summary");
    expect(mock.shared[0]).not.toMatch(/Mia|Is this rash fine/);
  });
});

import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BabyRecord } from "./models";

const m = vi.hoisted(() => ({ children: [] as unknown[], spaces: undefined as unknown, outbox: [] as unknown[] }));
vi.mock("react-native", () => ({ View: "View", Text: "Text" }));
vi.mock("expo-router", () => ({ router: { push: vi.fn() } }));
vi.mock("@/lib/context", () => ({ useBaby: () => ({ owner: "kami", state: { outbox: m.outbox, bootstrap: { children: m.children, spaces: m.spaces, people: { kami: "Kami", leon: "Leon" }, profile: { timezone: "Pacific/Guam" } } } }) }));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/care-format", () => import("./care-format"));
vi.mock("../components/photo-viewer", () => ({ PhotoViewer: "PhotoViewer" }));
vi.mock("../components/ui", () => ({ PressTarget: "PressTarget", Row: "Row", fonts: {}, useColors: () => ({}) }));
vi.mock("../components/saved-post-row", () => ({ SavedPostRow: "SavedPostRow" }));
vi.mock("expo-image", () => ({ Image: "Image" }));
vi.mock("../components/saved-thumb", () => ({ SavedThumb: "SavedThumb" }));
import { RecordRow, kindIcon } from "../components/record-row";
import { rememberAttachmentType } from "./concerns";
import { trackers } from "./trackers";

const row = (kind: BabyRecord["kind"], data: Record<string, unknown>, title: string, body = "", child: string | null = "baby") =>
  ({ id: "x", kind, title, body, child_id: child, occurred_at: "2026-11-04T04:14:00.000Z", data, revision: 1, created_at: "", updated_at: "" }) as BabyRecord;
const now = new Date("2026-11-04T06:14:00.000Z");
let renderer: ReactTestRenderer | undefined;
async function shown(record: BabyRecord) {
  await act(async () => { renderer = create(<RecordRow record={record} now={now} />); });
  return renderer!.root.findByType("Row" as never).props as { title: string; detail: string };
}
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); m.children = [{ id: "baby", name: "Mia" }]; m.outbox = []; });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); });

it("2: reads a log on the family's clock, as Tracker and its Last do", async () => {
  expect((await shown(row("medicine", { name: "Tylenol" }, "Tylenol"))).detail).toBe("2:14 PM");
});
it("6: shows the reading and the note, and never says Entry", async () => {
  expect(await shown(row("custom", { label: "Blood pressure" }, "118/76", "left arm", null))).toEqual(expect.objectContaining({ title: "Blood pressure", detail: "118/76 · left arm · 2:14 PM · For you" }));
  await act(async () => renderer!.unmount());
  expect(await shown(row("custom", { label: "Note" }, "Note", "Spit up"))).toEqual(expect.objectContaining({ title: "Note", detail: "Spit up · 2:14 PM" }));
  await act(async () => renderer!.unmount());
  expect((await shown(row("custom", { label: "Vitamins and medicine" }, "Prenatal", "", null))).detail).toBe("Prenatal · 2:14 PM · For you");
});
it("7: shows a shot by its name, on its date, with no storage noon", async () => {
  const seen = await shown(row("custom", { label: "Shot" }, "Hep B"));
  expect(seen.title).toBe("Hep B");
  expect(seen.detail).toContain("Shot");
  expect(seen.detail).toContain("November 4, 2026");
  expect(seen.detail).not.toMatch(/AM|PM|Entry/);
});
it("13: says when a log's baby was removed", async () => {
  expect((await shown(row("medicine", { name: "Tylenol" }, "Tylenol", "", null))).detail).toBe("2:14 PM · From a removed profile");
});
it("lists kicks and contractions by what they were", async () => {
  const seen = await shown(row("kick_session", { count: 10, end_at: "2026-11-04T04:30:00.000Z" }, "Kick count"));
  expect(seen.title).toBe("Kick count");
  expect(seen.detail).toContain("10");
});

it("marks a bloody spit-up's row until it's corrected, whichever parent logged it", async () => {
  const mark = async (data: object) => {
    const seen = await shown({ ...row("spit_up", { type: "spit_up", size: "most", ...data }, "Spit-up"), created_by: "leon" } as BabyRecord) as { mark?: string };
    await act(async () => renderer!.unmount());
    return seen.mark;
  };
  expect([await mark({ blood: true }), await mark({ bile: true }), await mark({})]).toEqual(["Call your pediatrician now", "Call your pediatrician now", undefined]);
});

it("keeps a custom entry's own title beside its numbers", async () => {
  expect(await shown(row("custom", { label: "Bath", value: 2, unit: "min" }, "First bath with Dad"))).toEqual(expect.objectContaining({ title: "Bath · 2 min", detail: "First bath with Dad · 2:14 PM" }));
});

describe("Family or Just me, on writing", () => {
  const family = (role: string) => { m.spaces = [{ id: "me", kind: "personal", role: "parent" }, { id: "fam", kind: "family", role }]; };
  afterEach(() => { m.spaces = undefined; });
  const words = async (kind: BabyRecord["kind"], space?: string) => {
    const seen = await shown({ ...row(kind, {}, "Tonight", "", null), space_id: space });
    await act(async () => renderer!.unmount());
    return seen.detail as string;
  };
  it("doesn't say the day beside the block that already shows it, unless the year matters", async () => {
    const seen = await shown({ ...row("journal", {}, "Tonight", "", null), occurred_at: "2026-01-05T09:00:00.000Z" });
    expect(seen.detail).not.toMatch(/Jan/);
    await act(async () => renderer!.unmount());
    const older = await shown({ ...row("journal", {}, "Tonight", "", null), occurred_at: "2024-01-05T09:00:00.000Z" });
    expect(older.detail).toMatch(/2024/);
    await act(async () => renderer!.unmount());
  });
  it("tells a family's parent which is which, on an entry and a question", async () => {
    family("parent");
    const says = (text: string, label: "Just me" | "Family") => { expect(text).toContain(label); expect(text).not.toContain(label === "Just me" ? "Family" : "Just me"); };
    says(await words("journal", "me"), "Just me");
    says(await words("journal", "fam"), "Family");
    says(await words("question", "fam"), "Family");
    says(await words("question", "me"), "Just me");
    // From before there was a family, when everything was personal.
    says(await words("journal"), "Just me");
  });
  it("says nothing to a caregiver, or with no family at all", async () => {
    family("caregiver");
    expect(await words("journal", "me")).not.toMatch(/Just me|Family/);
    m.spaces = undefined;
    expect(await words("journal", "me")).not.toMatch(/Just me|Family/);
  });
  it("names who wrote a shared entry, You for her own, and nobody on a private one", async () => {
    family("parent");
    const by = async (space: string, created_by?: string) => {
      const seen = await shown({ ...row("journal", {}, "Tonight", "", null), space_id: space, ...(created_by ? { created_by } : {}) });
      await act(async () => renderer!.unmount());
      return seen.detail;
    };
    expect(await by("fam", "leon")).toMatch(/^Journal entry · Leon · .* · Family$/);
    expect(await by("fam", "kami")).toMatch(/^Journal entry · You · .* · Family$/);
    expect(await by("fam")).toMatch(/^Journal entry · You · /);
    expect(await by("me", "kami")).not.toMatch(/You|Kami|Leon/);
  });
  it("keeps the name ahead of a long entry, so the two lines can't cut it off", async () => {
    family("parent");
    const long = "We had a long night and I want to remember every part of it, from the first cry to the last feed at dawn.";
    const seen = await shown({ ...row("journal", {}, "Night", long, null), space_id: "fam", created_by: "leon" });
    expect(seen.detail).toContain("Leon");
    expect(seen.detail.indexOf("Leon")).toBeLessThan(seen.detail.indexOf("We had"));
  });
  it("names who logged a tracker row in a family, and nobody outside one", async () => {
    family("parent");
    expect((await shown({ ...row("diaper", { type: "wet" }, ""), space_id: "fam", created_by: "leon" })).detail).toBe("Leon · 2:14 PM");
    await act(async () => renderer!.unmount());
    m.spaces = undefined;
    expect((await shown({ ...row("diaper", { type: "wet" }, ""), space_id: "fam", created_by: "leon" })).detail).not.toMatch(/Leon|You/);
  });
  it("keeps the word off everything that isn't writing", async () => {
    family("parent");
    expect(await words("milestone", "fam")).not.toMatch(/Just me|Family/);
  });
});
it("never lists a journal entry's words twice, and shows what's under a title she chose", async () => {
  // A journal row keeps the phone's clock, so only the words are checked here.
  const detail = async (record: BabyRecord) => { const seen = await shown(record); await act(async () => renderer!.unmount()); return seen; };
  expect(await detail(row("journal", {}, "First day felt good", "First day felt good"))).toEqual(expect.objectContaining({ title: "First day felt good", detail: expect.stringMatching(/^Journal entry · \d/) }));
  expect((await detail(row("journal", {}, "First kick", "After dinner"))).detail).toMatch(/^After dinner · \d/);
  expect((await detail(row("journal", {}, "First day felt good", "First day felt good\nThen home"))).detail).toMatch(/^Then home · \d/);
  expect((await detail(row("journal", { provenance: "clinician_instruction" }, "What my doctor told me", "Rest"))).detail).toMatch(/^From your doctor · Rest · \d/);
});
it("#977: marks a diaper or concern with its photos, and leaves other rows as they were", async () => {
  const photo = "11111111-2222-3333-4444-555555555555";
  expect((await shown(row("diaper", { type: "dirty", attachment_ids: [photo] }, "Diaper"))).detail).toContain("1 photo");
  await act(async () => renderer!.unmount());
  expect((await shown(row("diaper", { type: "dirty" }, "Diaper"))).detail).not.toContain("photo");
  await act(async () => renderer!.unmount());
  const concern = await shown(row("journal", { concern: true, attachment_ids: [photo, photo + "0"] }, "Looks yellow", "Eyes and chest"));
  expect(concern.title).toBe("Looks yellow");
  // Counted as the album sorts them: photos until this phone reads one isn't an image (QA build 73 P1).
  expect(concern.detail).toMatch(/^Something I’m worried about · .*2 photos/);
  await act(async () => renderer!.unmount());
  // Any journal entry holds photos (#989), and one this phone hasn't read the type of counts as a photo, as in the album.
  expect((await shown(row("journal", { attachment_ids: [photo] }, "A walk", "In the park"))).detail).toContain("1 photo");
});
it("#977: counts a photo still waiting to upload, and names a photo-only concern by what it is", async () => {
  const diaper = row("diaper", { type: "dirty" }, "Diaper");
  m.outbox = [{ id: "m", generation: 1, type: "save", record: diaper, files: [{ id: "f", uri: "file:///f", name: "f.jpg", mime_type: "image/jpeg" }] }];
  expect((await shown(diaper)).detail).toContain("1 photo");
  await act(async () => renderer!.unmount());
  m.outbox = [];
  const photoOnly = await shown(row("journal", { concern: true, attachment_ids: ["p"] }, "Journal entry", ""));
  expect(photoOnly.title).toBe("Something I’m worried about");
  // Said once: the title already says what it is.
  expect(photoOnly.detail).not.toContain("Something I’m worried about");
  expect(photoOnly.detail).toContain("1 photo");
});

describe("#989: a journal entry's photo in the list", () => {
  const thumb = async (record: BabyRecord) => {
    await act(async () => { renderer = create(<RecordRow record={record} now={now} />); });
    const held = renderer!.root.findByType("Row" as never).props as { thumb?: React.ReactElement; detail: string };
    if (!held.thumb) return { held, shown: null };
    let inner: ReactTestRenderer;
    await act(async () => { inner = create(held.thumb!); });
    return { held, shown: inner!.root };
  };
  it("shows the first saved photo at the end of the row, and says it has one", async () => {
    const { held, shown } = await thumb(row("journal", { attachment_ids: ["a", "b"] }, "Park day"));
    expect(shown!.findByType("SavedThumb" as never).props.id).toBe("a");
    expect(shown!.findByType("SavedThumb" as never).props.previewLabel).toBeTruthy();
    expect(held.detail).toContain("2 photos");
  });
  it("shows one still waiting on this phone", async () => {
    const entry = row("journal", {}, "Park day");
    m.outbox = [{ id: "m", generation: 1, type: "save", record: entry, files: [{ id: "f", uri: "file:///f.jpg", name: "f.jpg", mime_type: "image/jpeg" }] }];
    const { held, shown } = await thumb(entry);
    expect(shown!.findByType("Image" as never).props.source).toEqual({ uri: "file:///f.jpg" });
    const open = shown!.findByType("PressTarget" as never);
    await act(async () => open.props.onPress());
    const viewer = shown!.findByType("PhotoViewer" as never);
    expect(viewer.props.photos[0].file.uri).toBe("file:///f.jpg");
    await act(async () => viewer.props.onClose());
    expect(held.detail).toContain("1 photo");
  });
  it("passes by an item known to be a file for the first photo, counting it as a paper, and still says photo once a thumbnail learns it", async () => {
    rememberAttachmentType("paper", "application/pdf");
    const { held: visit, shown } = await thumb(row("journal", { attachment_ids: ["paper", "pic"] }, "Visit"));
    expect(shown!.findByType("SavedThumb" as never).props.id).toBe("pic");
    expect(visit.detail).toContain("1 photo · 1 paper");
    await act(async () => renderer!.unmount());
    const { held, shown: fresh } = await thumb(row("journal", { attachment_ids: ["new"] }, "Park day"));
    expect(held.detail).toContain("1 photo");
    rememberAttachmentType("new", "image/webp");
    await act(async () => fresh!.findByType("SavedThumb" as never).props.onKnown());
    expect((renderer!.root.findByType("Row" as never).props as { detail: string }).detail).toContain("1 photo");
  });
  it("keeps the chevron for an entry with no photo, a caregiver's copy without them, and anything not in the journal", async () => {
    // A journal row with no photo keeps the photo's width for its chevron, so one arriving can't rewrap the words.
    expect((await thumb(row("journal", {}, "Words only"))).held.thumb).toBeNull();
    await act(async () => renderer!.unmount());
    expect((await thumb(row("diaper", { type: "dirty", attachment_ids: ["a"] }, "Diaper"))).held.thumb).toBeUndefined();
  });
});

describe("under a day's header on Stats' logs (#6)", () => {
  // The day before `now`, with a sibling, so the row would otherwise say the day, the kind and the baby.
  const bottle = { ...row("feeding", { method: "bottle", contents: "breast_milk", amount: 75, unit: "ml" }, "Bottle"), occurred_at: "2026-11-03T05:30:00.000Z" };
  beforeEach(() => { m.children = [{ id: "baby", name: "Mia" }, { id: "koa", name: "Koa" }]; });
  async function props(underDay: boolean) {
    await act(async () => { renderer = create(<RecordRow record={bottle} now={now} underDay={underDay} />); });
    const seen = renderer!.root.findByType("Row" as never).props as { title: string; detail: string };
    await act(async () => renderer!.unmount());
    return seen;
  }
  it("gives the time alone, without its day, kind or baby", async () => {
    const elsewhere = await props(false), here = await props(true);
    expect(elsewhere.detail).toBe("Bottle · Yesterday 3:30 PM · Mia");
    expect(here).toEqual(expect.objectContaining({ title: elsewhere.title, detail: "3:30 PM" }));
  });
  it("leaves out a time it can't read instead of failing the row", async () => {
    await act(async () => { renderer = create(<RecordRow record={{ ...bottle, occurred_at: "not a date" }} now={now} underDay />); });
    expect((renderer!.root.findByType("Row" as never).props as { detail: string }).detail).toBe("");
    await act(async () => renderer!.unmount());
  });
  it("shows a breastfeed as nursing, never a bottle (#14)", async () => {
    await act(async () => { renderer = create(<RecordRow record={row("feeding", { method: "breast", side: "left" }, "Breastfeeding")} now={now} />); });
    expect(renderer!.root.findByType("Row" as never).props.icon).toBe("care:mother-nurse");
    await act(async () => renderer!.unmount());
    await act(async () => { renderer = create(<RecordRow record={bottle} now={now} />); });
    expect(renderer!.root.findByType("Row" as never).props.icon).toBe("care:baby-bottle-outline");
  });
});

it("shows a saved entry with the icon its tracker has", () => {
  const kinds = ["diaper", "spit_up", "pumping", "medicine", "temperature"] as const;
  expect(kinds.map((kind) => kindIcon[kind])).toEqual(kinds.map((kind) => trackers.find((tracker) => tracker.id === kind)!.icon));
});

it("puts its pressable row in a long-press menu when given one, opening the entry's page, and never with its own tap", async () => {
  const menu = vi.fn(() => "menu"), record = row("diaper", { type: "wet" }, "Diaper");
  await act(async () => { renderer = create(<RecordRow record={record} now={now} menu={menu} />); });
  const props = renderer!.root.findByType("Row" as never).props as { title: string; menu?: (pressable: unknown) => unknown };
  expect(props.menu!("pressable")).toBe("menu");
  expect(menu).toHaveBeenCalledWith("pressable", { pathname: "/record/[id]", params: { id: "x" } }, props.title);
  await act(async () => renderer!.update(<RecordRow record={record} now={now} menu={menu} onPress={() => undefined} />));
  expect((renderer!.root.findByType("Row" as never).props as { menu?: unknown }).menu).toBeUndefined();
});

it("carries the doctor line in a few words of its own, whoever logged it, until it's corrected", async () => {
  m.children = [{ id: "baby", name: "Juniper", birth_date: "2026-10-20" }];
  const mark = async (record: BabyRecord) => { const seen = (await shown(record) as unknown as { mark?: string }).mark; await act(async () => renderer!.unmount()); return seen; };
  expect(await mark(row("diaper", { type: "dirty", color: "white" }, "Diaper"))).toBe("Needs your baby’s doctor");
  expect(await mark(row("diaper", { type: "dirty", color: "yellow" }, "Diaper"))).toBeUndefined();
  expect(await mark(row("temperature", { value: 100.4, unit: "f" }, "Temperature"))).toBe("Call your pediatrician now");
  expect(await mark(row("temperature", { value: 100.3, unit: "f" }, "Temperature"))).toBeUndefined();
});

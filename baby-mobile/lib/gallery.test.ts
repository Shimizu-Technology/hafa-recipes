import { describe, expect, it } from "vitest";
import { filterItems, galleryItems, galleryKinds, galleryReadRevisions, mergeRows, sourceOf, sourceWords } from "./gallery";
import { photoWords, rememberAttachmentType } from "./concerns";
import { canShow, stripItems } from "./today-photos";
import type { BabyRecord, Bootstrap, RecordData } from "./models";

const row = (id: string, kind: BabyRecord["kind"], data: RecordData, more: Partial<BabyRecord> = {}): BabyRecord => ({
  id, kind, title: id, body: "", child_id: "mia", occurred_at: "2026-12-01T00:00:00Z", data: { ...data, attachment_ids: [`${id}-file`] },
  revision: 1, created_at: "", updated_at: "", space_id: "fam", ...more,
});
it("orders album parts by instant when the API omits zero fractional seconds", () => {
  const items = galleryItems(["00Z", "00.001999Z", "00.002000Z", "00.001000Z"].map(s =>
    row(s, "journal", { moment: true }, { occurred_at: "2026-12-01T00:00:" + s })), undefined, "mia", new Set());
  expect(items.map(item => item.id)).toEqual(["00.002000Z-file", "00.001999Z-file", "00.001000Z-file", "00Z-file"]);
});
const kinds = [
  row("diaper", "diaper", { type: "dirty" }),
  row("concern", "journal", { concern: true }),
  row("journal", "journal", {}),
  row("moment", "journal", { moment: true }),
  row("shown-moment", "journal", { moment: true, caregivers: true }),
  row("milestone", "milestone", { milestone_id: "2m-1" }),
  row("shown-milestone", "milestone", { milestone_id: "2m-2", caregivers: true }),
  row("visit", "event", { category: "appointment" }),
  row("birth", "event", { birth_record: true }),
];
const boot = (role: "parent" | "caregiver") => ({ spaces: [{ id: "mine", kind: "personal", role: "parent" }, { id: "fam", kind: "family", role }] }) as unknown as Bootstrap;
const ids = (rows: BabyRecord[], role: "parent" | "caregiver", own: string[] = []) => galleryItems(rows, boot(role), "mia", new Set(own)).map((item) => item.id);

describe("Photos & papers", () => {
  it("names each entry's place", () => {
    expect(kinds.map(sourceOf)).toEqual(["diaper", "concern", "journal", "moment", "moment", "milestone", "milestone", "visit", "birth"]);
    expect(sourceOf(row("feed", "feeding", {}))).toBeUndefined();
  });
  it("#1242: keeps a saved bottle's photos in its order for a parent, under Feeds, off Today, and never a caregiver's", () => {
    const bottle = row("bottle", "feeding", { method: "bottle", amount: 90, unit: "ml" }, { occurred_at: "2026-12-06T00:00:00Z" });
    bottle.data.attachment_ids = ["b2", "b1"];
    const nursing = row("nursing", "feeding", { method: "breast", side: "left" });
    expect([sourceOf(bottle), sourceOf(nursing), sourceWords.feed]).toEqual(["feed", undefined, "Feeds"]);
    expect(galleryKinds).toContain("feeding");
    expect(ids([bottle, nursing], "parent")).toEqual(["b2", "b1"]);
    expect(ids([bottle], "caregiver")).toEqual([]);
    const items = galleryItems([bottle], boot("parent"), "mia", new Set());
    expect(items.map((item) => [item.source, canShow(item)])).toEqual([["feed", false], ["feed", false]]);
    expect([photoWords(bottle), photoWords(nursing)]).toEqual(["2 photos", ""]);
  });
  it("#1242: a photo a bottle also holds stays off Today though a newer moment shows it, even a sibling's bottle", () => {
    const moment = row("moment", "journal", { moment: true }, { occurred_at: "2026-12-07T00:00:00Z" });
    moment.data.attachment_ids = ["shared", "own"];
    const bottle = row("bottle", "feeding", { method: "bottle", amount: 90, unit: "ml" }, { child_id: "leo" });
    bottle.data.attachment_ids = ["shared"];
    const items = galleryItems([moment, bottle], boot("parent"), "mia", new Set());
    expect(items.map((item) => [item.id, item.source, canShow(item)])).toEqual([["shared", "moment", false], ["own", "moment", true]]);
    expect(stripItems(items, ["shared", "own"]).map((item) => item.id)).toEqual(["own"]);
  });
  it("shows a parent every kind, for this baby only, newest first, each file once", () => {
    const rows = [...kinds, row("other-baby", "diaper", {}, { child_id: "leo" }), row("newer", "diaper", {}, { occurred_at: "2026-12-05T00:00:00Z", data: { attachment_ids: ["moment-file", "newer-file"] } })];
    expect(ids(rows, "parent")).toEqual(["moment-file", "newer-file", ...kinds.filter((one) => one.id !== "moment").map((one) => `${one.id}-file`)]);
  });
  it("shows a caregiver only shown moments and milestones", () => {
    expect(ids(kinds, "caregiver")).toEqual(["shown-moment-file", "shown-milestone-file"]);
  });
  it("shows a caregiver their own milestone uploads, never their own id on a diaper, concern, visit, birth record or journal entry", () => {
    const own = kinds.map((one) => `${one.id}-file`);
    expect(ids(kinds, "caregiver", own)).toEqual(["shown-moment-file", "milestone-file", "shown-milestone-file"]);
  });
  it("keeps a caregiver's own entries in their personal space as theirs", () => {
    expect(ids([row("mine", "journal", {}, { space_id: "mine" })], "caregiver")).toEqual(["mine-file"]);
  });
  it("keeps photos on a pending move from a different baby outside the completed read", () => {
    const source = row("move", "journal", { moment: true }, { child_id: "leo" });
    const general = row("general", "journal", {}, { child_id: null });
    const cached = [source, general, row("here", "journal", {})];
    const readRevisions = galleryReadRevisions(cached, "mia", false);
    expect([...readRevisions.keys()]).toEqual(["here"]);
    expect(galleryReadRevisions(cached, "mia", true).has("general")).toBe(true);
    const moved = { ...source, child_id: "mia" };
    const merged = mergeRows([], [moved, ...cached.slice(1)], new Set(), {
      cached, readRevisions, pending: new Set([source.id]),
    });
    expect(ids(merged, "parent")).toEqual(["move-file"]);
  });
  it("puts this phone's copy over an older read, and leaves out an entry deleted here", () => {
    const read = [row("a", "diaper", {}), row("b", "diaper", {})];
    const local = [row("a", "diaper", {}, { revision: 2, data: { attachment_ids: ["a-new"] } })];
    expect(mergeRows(read, local, new Set(["b"])).map((one) => one.data.attachment_ids)).toEqual([["a-new"]]);
    expect(mergeRows([row("a", "diaper", {}, { revision: 3 })], local, new Set()).map((one) => one.revision)).toEqual([3]);
  });
  it("filters Photos and Papers, and by place", () => {
    rememberAttachmentType("journal-file", "application/pdf");
    const items = galleryItems(kinds, boot("parent"), "mia", new Set());
    expect(filterItems(items, "papers", "all").map((item) => item.id)).toEqual(["journal-file", "visit-file", "birth-file"]);
    expect(filterItems(items, "photos", "all").map((item) => item.id)).not.toContain("journal-file");
    expect(filterItems(items, "all", "milestone").map((item) => item.id)).toEqual(["milestone-file", "shown-milestone-file"]);
  });
});

it("excludes private recovery even when unassigned journal photos are included", () => {
  const kept = row("private", "journal", { private_recovery: true }, { child_id: null });
  expect(galleryItems([kept], undefined, "mia", new Set(), true)).toEqual([]);
});

import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("react-native", () => ({ Alert: { alert: vi.fn() } }));
import { Alert } from "react-native";
import { emptyState, type BabyRecord, type Bootstrap, type DeviceState, type RecordData } from "./models";
import { assignChoices, assigning, assignStillFits, confirmAssign, unassignedCount, unassignedEntries, unassignedFilter, unassignedLine } from "./unassigned";

const row = (id: string, kind: BabyRecord["kind"], data: RecordData = {}, more: Partial<BabyRecord> = {}): BabyRecord => ({
  id, kind, title: id, body: "", child_id: null, occurred_at: "2026-12-01T00:00:00Z", data, revision: 3, created_at: "", updated_at: "", space_id: "fam", ...more,
});
const kids = { older: { id: "older", name: "Synthetic Older", space_id: "fam", revision: 1 }, newborn: { id: "newborn", name: "Synthetic Newborn", space_id: "fam", revision: 1 } };
const boot = (children: object[], role: "parent" | "caregiver" = "parent", spaces = true) => ({
  personal_space_id: "mine", children,
  spaces: spaces ? [{ id: "mine", kind: "personal", role: "parent", generation: 1 }, { id: "fam", kind: "family", role, generation: 7 }] : undefined,
}) as unknown as Bootstrap;
const rows = [
  row("photo", "journal", { moment: true, attachment_ids: ["f1"] }, { occurred_at: "2026-11-01T00:00:00Z" }),
  row("feed", "feeding", { method: "bottle" }),
  row("diaper-photo", "diaper", { type: "dirty", attachment_ids: ["f2"] }),
  row("growth", "growth", { weight_kg: 4 }),
  row("note", "journal", {}),
  row("recovered", "journal", { private_recovery: true, attachment_ids: ["private"] }),
  row("assigned", "feeding", {}, { child_id: "older" }),
  row("kicks", "kick_session"),
  row("contraction", "contraction"),
  row("weight", "custom", { label: "My weight", value: 60 }),
  row("visit-papers", "event", { category: "appointment", attachment_ids: ["f3"] }),
  row("plain-event", "event", { category: "appointment" }),
  row("labor", "journal", { check: { dilation: 4 } } as RecordData),
  row("private-feed", "feeding", {}, { space_id: "mine" }),
  row("private-photo", "journal", { moment: true, attachment_ids: ["f4"] }, { space_id: "mine" }),
  row("left-family", "feeding", {}, { space_id: "gone" }),
];

describe("No child assigned", () => {
  it("is the same list before and after a sibling, and never assigns anything itself", () => {
    for (const children of [[kids.older], [kids.older, kids.newborn]]) {
      const entries = unassignedEntries(boot(children), rows);
      // A Just me journal photo could name a family baby in the ordinary editor, but not from here: it has no Just me baby.
      expect(entries.photos.map((one) => one.id)).toEqual(["diaper-photo", "photo"]);
      expect(entries.care.map((one) => one.id)).toEqual(["feed", "growth"]);
      expect([...entries.photos, ...entries.care].every((one) => one.child_id === null && one.revision === 3)).toBe(true);
    }
  });
  it("explains maternal entries and ones it can't move, and never lists a personal entry for a family baby", () => {
    const entries = unassignedEntries(boot([kids.older, kids.newborn]), rows);
    // Kicks, contractions, her weight and her visit's papers stay hers; an ordinary event or a note isn't counted at all.
    expect(entries.maternal).toBe(5);
    // A Just me feed and a Just me photo have no baby in their own space: nothing is shared or copied into the family.
    expect(entries.restricted).toBe(2);
    expect(unassignedCount(entries)).toBe(4);
  });
  it("offers a Just me entry to a Just me baby, in its own space", () => {
    const entries = unassignedEntries(boot([kids.older, { id: "mine-baby", name: "Synthetic Mine", space_id: "mine", revision: 1 }]), rows);
    expect(entries.care.map((one) => one.id)).toContain("private-feed");
    expect(entries.photos.map((one) => one.id)).toContain("private-photo");
    expect(entries.restricted).toBe(0);
  });
  it("drops entries in a space this account has lost, with their links", () => {
    const entries = unassignedEntries(boot([kids.older]), rows);
    expect([...entries.photos, ...entries.care].map((one) => one.id)).not.toContain("left-family");
    // Removed from the family: its baby and its entries leave this phone's list at once, and only Just me ones stay.
    const lost = { ...boot([{ id: "mine-baby", name: "Synthetic Mine", space_id: "mine", revision: 1 }]), spaces: [{ id: "mine", kind: "personal", role: "parent", generation: 1 }] } as unknown as Bootstrap,
      left = unassignedEntries(lost, rows);
    expect([...left.photos, ...left.care].map((one) => one.id)).toEqual(["private-photo", "private-feed"]);
  });
  it("is empty with no baby yet, and for a caregiver", () => {
    expect(unassignedCount(unassignedEntries(boot([]), rows))).toBe(0);
    const helper = unassignedEntries(boot([kids.older], "caregiver"), rows);
    expect(unassignedCount(helper) + helper.maternal + helper.restricted).toBe(0);
  });
  it("still works before spaces are listed", () => {
    expect(unassignedCount(unassignedEntries(boot([kids.older], "parent", false), rows))).toBe(7);
  });
  it("reads its filter from the link, so back and reload keep it", () => {
    expect([undefined, "photos", "care", "bogus"].map(unassignedFilter)).toEqual(["all", "photos", "care", "all"]);
    expect([0, 1, 3].map(unassignedLine)).toEqual(["Older photos and logs without a baby", "1 entry to choose a baby for", "3 entries to choose a baby for"]);
  });
});

describe("confirming a baby", () => {
  beforeEach(() => vi.mocked(Alert.alert).mockClear());
  it("asks only when an entry on no baby is given one", () => {
    expect(assigning({ child_id: null }, "older")).toBe(true);
    expect(assigning({ child_id: null }, null)).toBe(false);
    expect(assigning({ child_id: "older" }, "newborn")).toBe(false);
    expect(assigning(undefined, "older")).toBe(false);
  });
  it("names the baby and says the audience stays, and Cancel or dismissing saves nothing", async () => {
    const asked = confirmAssign(boot([kids.older, kids.newborn]), { space_id: "fam" }, "newborn");
    const [title, body, buttons, options] = vi.mocked(Alert.alert).mock.calls[0] as unknown as [string, string, { text: string; onPress: () => void }[], { onDismiss: () => void }];
    expect(title).toBe("Save this to Synthetic Newborn?");
    expect(body).toContain("stays shared with your family");
    buttons[0].onPress();
    expect(await asked).toBe(false);
    const dismissed = confirmAssign(boot([kids.older]), { space_id: "mine" }, "older");
    const [, privateBody, , dismiss] = vi.mocked(Alert.alert).mock.calls[1] as unknown as [string, string, unknown, { onDismiss: () => void }];
    expect(privateBody).toContain("It stays Just me.");
    dismiss.onDismiss();
    expect(await dismissed).toBe(false);
    expect(options).toBeDefined();
  });
  it("resolves true only from its own button", async () => {
    const asked = confirmAssign(boot([kids.older]), { space_id: "fam" }, "older");
    const [, , buttons] = vi.mocked(Alert.alert).mock.calls[0] as unknown as [string, string, { text: string; onPress: () => void }[]];
    expect(buttons[1].text).toBe("Save to Synthetic Older");
    buttons[1].onPress();
    expect(await asked).toBe(true);
  });
});

describe("same space only", () => {
  const both = boot([kids.older, kids.newborn, { id: "mine-baby", name: "Synthetic Mine", space_id: "mine", revision: 1 }]);
  it("offers only the entry's own space's babies, even for a Just me journal photo", () => {
    expect(assignChoices(both, { space_id: "fam" }).map((one) => one.id)).toEqual(["older", "newborn"]);
    expect(assignChoices(both, { space_id: "mine" }).map((one) => one.id)).toEqual(["mine-baby"]);
    expect(assignChoices(boot([kids.older]), { space_id: "mine" })).toEqual([]);
  });
  it("offers nothing to a caregiver there, or in a space this account has left", () => {
    expect(assignChoices(boot([kids.older], "caregiver"), { space_id: "fam" })).toEqual([]);
    expect(assignChoices(both, { space_id: "gone" })).toEqual([]);
  });
  const state = (records: BabyRecord[], bootstrap: Bootstrap = both, generation = 1): DeviceState =>
    ({ ...emptyState(), records, bootstrap: { ...bootstrap, generation } as Bootstrap });
  const entry = row("feed", "feeding", {}, { revision: 3 });
  it("still fits after confirming only when nothing changed meanwhile", () => {
    const before = state([entry]);
    expect(assignStillFits(before, state([entry]), entry, "newborn")).toBe(true);
    // The other phone saved it first: a newer revision, or already given a baby.
    expect(assignStillFits(before, state([{ ...entry, revision: 4 }]), entry, "newborn")).toBe(false);
    expect(assignStillFits(before, state([{ ...entry, child_id: "older", revision: 4 }]), entry, "newborn")).toBe(false);
    // Removed from the family, made a caregiver, signed into another account, or the entry is gone.
    expect(assignStillFits(before, state([entry], boot([kids.older, kids.newborn], "caregiver")), entry, "newborn")).toBe(false);
    expect(assignStillFits(before, state([entry], { ...both, spaces: [{ id: "mine", kind: "personal", role: "parent", generation: 1 }] } as unknown as Bootstrap), entry, "newborn")).toBe(false);
    expect(assignStillFits(before, state([entry], both, 2), entry, "newborn")).toBe(false);
    expect(assignStillFits(before, state([]), entry, "newborn")).toBe(false);
    // The baby moved to another space, or was never in this one.
    expect(assignStillFits(before, state([entry], boot([kids.older, { ...kids.newborn, space_id: "mine" }])), entry, "newborn")).toBe(false);
    expect(assignStillFits(before, state([entry]), entry, "mine-baby")).toBe(false);
  });
});

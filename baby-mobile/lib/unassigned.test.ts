import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("react-native", () => ({ Alert: { alert: vi.fn() } }));
import { Alert } from "react-native";
import type { BabyRecord, Bootstrap, RecordData } from "./models";
import { assigning, confirmAssign, unassignedCount, unassignedEntries, unassignedFilter, unassignedLine } from "./unassigned";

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
      // A Just me journal photo may name any baby and stays Just me (the API's personal journal rule).
      expect(entries.photos.map((one) => one.id)).toEqual(["diaper-photo", "private-photo", "photo"]);
      expect(entries.care.map((one) => one.id)).toEqual(["feed", "growth"]);
      expect([...entries.photos, ...entries.care].every((one) => one.child_id === null && one.revision === 3)).toBe(true);
    }
  });
  it("explains maternal entries and ones it can't move, and never lists a personal entry for a family baby", () => {
    const entries = unassignedEntries(boot([kids.older, kids.newborn]), rows);
    // Kicks, contractions, her weight and her visit's papers stay hers; an ordinary event or a note isn't counted at all.
    expect(entries.maternal).toBe(5);
    // A Just me feed has no baby in its own space: nothing is copied into the family.
    expect(entries.restricted).toBe(1);
    expect(unassignedCount(entries)).toBe(5);
  });
  it("offers a Just me entry to a Just me baby, in its own space", () => {
    const entries = unassignedEntries(boot([kids.older, { id: "mine-baby", name: "Synthetic Mine", space_id: "mine", revision: 1 }]), rows);
    expect(entries.care.map((one) => one.id)).toContain("private-feed");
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
    expect([0, 1, 3].map(unassignedLine)).toEqual(["Older photos and care on no baby", "1 entry to choose a baby for", "3 entries to choose a baby for"]);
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

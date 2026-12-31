import { describe, expect, it } from "vitest";
import { duplicateOf, duplicateHint, familyLine, lastChangeLine, loggedByName, loggedWord } from "./logged-by";
import { applyChanges } from "./changes";
import { pendingRecords } from "./outbox";
import { emptyState, optimisticRecord, type BabyRecord, type Bootstrap, type Mutation, type RecordData } from "./models";

const family = "f", personal = "p";
const boot = (): Bootstrap => ({ generation: 1, ai_available: false, children: [], profile: { display_name: "", timezone: "UTC", ai_consent: false }, personal_space_id: personal, people: { me: "Kami", them: "Leon", quiet: "" },
  spaces: [{ id: personal, kind: "personal", role: "parent", generation: 1, access_version: 1 }, { id: family, kind: "family", role: "parent", generation: 1, access_version: 1 }] });
const row = (id: string, created_by: string | null | undefined, over: Partial<BabyRecord> = {}, data: RecordData = { type: "wet" }): BabyRecord => ({ ...optimisticRecord({ id, kind: "diaper", title: "", body: "", child_id: "baby", occurred_at: "2026-11-05T02:00:00.000Z", data }), revision: 1, space_id: family, ...(created_by === undefined ? {} : { created_by }), ...over });
const at = (minutes: number) => new Date(Date.UTC(2026, 10, 5, 2, minutes)).toISOString();

describe("who logged it", () => {
  it("names the other parent", () => expect(loggedByName(row("a", "them"), boot(), "me")).toBe("Leon"));
  it("says you for your own, and for what's still queued on this phone", () => {
    expect(loggedByName(row("a", "me"), boot(), "me")).toBe("you");
    expect(loggedByName(row("a", undefined), boot(), "me")).toBe("you");
  });
  it("says former member once the account's gone", () => {
    expect(loggedByName(row("a", null), boot(), "me")).toBe("a former member");
    expect(loggedByName(row("a", "unknown-id"), boot(), "me")).toBe("a former member");
  });
  it("has a fallback for someone with no name", () => expect(loggedByName(row("a", "quiet"), boot(), "me")).toBe("a family member"));
  it("says nothing about her own space, or with the flag off", () => {
    expect(loggedByName(row("a", "me", { space_id: personal }), boot(), "me")).toBe("");
    expect(loggedByName(row("a", "them"), { ...boot(), spaces: undefined }, "me")).toBe("");
  });
});

describe("the same thing logged twice", () => {
  const mine = row("mine", "me"), theirs = (minutes: number, over: Partial<BabyRecord> = {}, data?: RecordData) => row("theirs", "them", { occurred_at: at(minutes), ...over }, data);
  it("finds the other parent's within ten minutes, either side", () => {
    expect(duplicateOf(mine, [mine, theirs(7)], "me")?.id).toBe("theirs");
    expect(duplicateOf({ ...mine, occurred_at: at(9) }, [theirs(0)], "me")?.id).toBe("theirs");
  });
  it("leaves two logged further apart alone", () => expect(duplicateOf(mine, [mine, theirs(11)], "me")).toBeUndefined());
  it("leaves two by the same person alone: that's a second diaper", () => expect(duplicateOf(mine, [mine, row("again", "me", { occurred_at: at(1) })], "me")).toBeUndefined());
  it("leaves another baby's alone", () => expect(duplicateOf(mine, [theirs(1, { child_id: "other" })], "me")).toBeUndefined());
  it("leaves another kind alone", () => expect(duplicateOf(mine, [theirs(1, { kind: "sleep" })], "me")).toBeUndefined());
  it("tells a bottle from a breastfeed, and one custom log from another", () => {
    const feed = row("f", "me", { kind: "feeding" }, { method: "breast" });
    expect(duplicateOf(feed, [row("g", "them", { kind: "feeding", occurred_at: at(1) }, { method: "bottle" })], "me")).toBeUndefined();
    expect(duplicateOf(feed, [row("g", "them", { kind: "feeding", occurred_at: at(1) }, { method: "breast" })], "me")).toBeDefined();
    const dose = row("d", "me", { kind: "medicine" }, { label: "A" } as RecordData);
    expect(duplicateOf(dose, [row("e", "them", { kind: "medicine", occurred_at: at(1) }, { label: "B" } as RecordData)], "me")).toBeUndefined();
  });
  it("tells a dry diaper from a dirty one", () => {
    expect(duplicateOf(mine, [theirs(1, {}, { type: "dirty" })], "me")).toBeUndefined();
  });
  it("tells formula from breast milk in a bottle", () => {
    const bottle = row("b", "me", { kind: "feeding" }, { method: "bottle", contents: "formula" });
    expect(duplicateOf(bottle, [row("c", "them", { kind: "feeding", occurred_at: at(1) }, { method: "bottle", contents: "breast_milk" })], "me")).toBeUndefined();
    expect(duplicateOf(bottle, [row("c", "them", { kind: "feeding", occurred_at: at(1) }, { method: "bottle", contents: "formula" })], "me")).toBeDefined();
  });
  it("doesn't let her own queued log, matching her own saved one, hide the other parent's", () => {
    const queued = row("queued", undefined);
    const mine2 = row("saved", "me", { occurred_at: at(1) }), theirs2 = row("theirs", "them", { occurred_at: at(2) });
    expect(duplicateOf(queued, [mine2, theirs2], "me")?.id).toBe("theirs");
    expect(duplicateOf(mine2, [queued, theirs2], "me")?.id).toBe("theirs");
  });
  it("counts her queued log as hers, so it isn't a duplicate of her saved one", () => {
    expect(duplicateOf(row("queued", undefined), [row("saved", "me", { occurred_at: at(1) })], "me")).toBeUndefined();
  });
  it("has nothing to say outside the family", () => {
    expect(duplicateOf({ ...mine, space_id: personal }, [theirs(1, { space_id: personal })], "me", new Set([family]))).toBeUndefined();
    expect(duplicateOf(mine, [theirs(1)], "me", new Set([family]))).toBeDefined();
  });
  it("doesn't count a kick session, event or note, where two at once are two", () => {
    for (const kind of ["kick_session", "event", "journal", "source"] as const) expect(duplicateOf(row("a", "me", { kind }), [row("b", "them", { kind, occurred_at: at(1) })], "me")).toBeUndefined();
  });
  it("asks rather than says, and says nothing about what's normal", () => {
    expect(duplicateHint(theirs(3), boot(), "me")).toBe("Leon logged one too, at about the same time. If it’s the same one, you can delete this one.");
  });
});

describe("a row's name", () => {
  it("names everyone in a family, her own and what's still queued as You", () => {
    expect(familyLine(row("a", "them"), [], boot(), "me")).toBe("Leon");
    expect(familyLine(row("a", "me"), [], boot(), "me")).toBe("You");
    expect(familyLine(row("a", undefined), [], boot(), "me")).toBe("You");
    expect(familyLine(row("a", null), [], boot(), "me")).toBe("A former member");
  });
  it("names nobody in her own space, or before there's a family", () => {
    expect(familyLine(row("a", "me", { space_id: personal }), [], boot(), "me")).toBe("");
    expect(familyLine(row("a", "them"), [], { ...boot(), spaces: undefined }, "me")).toBe("");
    expect(loggedWord(row("a", "me", { space_id: personal }), boot(), "me")).toBe("");
  });
  it("keeps the hint that the other parent logged one too after the name", () => {
    const mine = row("mine", "me"), theirs = row("theirs", "them", { occurred_at: at(3) });
    expect(familyLine(mine, [mine, theirs], boot(), "me")).toBe("You · Leon logged one too");
    expect(familyLine(theirs, [mine, theirs], boot(), "me")).toBe("Leon · You logged one too");
  });
  it("says one word for Today's last feed", () => {
    expect(loggedWord(row("a", "me"), boot(), "me")).toBe("You");
    expect(loggedWord(row("a", "them"), boot(), "me")).toBe("Leon");
  });
  it("gives Today's diaper row a second line in a family, before the first change too", () => {
    const baby = { space_id: family };
    expect(lastChangeLine(row("a", "them"), baby, boot(), "me")).toBe("Leon logged the last one");
    expect(lastChangeLine(row("a", undefined), baby, boot(), "me")).toBe("You logged the last one");
    expect(lastChangeLine(undefined, baby, boot(), "me")).toBe("No changes yet");
    // The fallbacks stay plain words mid-sentence.
    expect(lastChangeLine(row("a", null), baby, boot(), "me")).toBe("A former member logged the last one");
    expect(lastChangeLine(row("a", "me", { space_id: personal }), { space_id: personal }, boot(), "me")).toBe("");
    expect(lastChangeLine(undefined, {}, boot(), "me")).toBe("");
    expect(lastChangeLine(row("a", "them"), baby, { ...boot(), spaces: undefined }, "me")).toBe("");
  });
  it("falls back for a member whose name is empty or only spaces", () => {
    const named = (name: string) => ({ ...boot(), people: { me: "Kami", them: name } });
    expect(loggedWord(row("a", "them"), named(""), "me")).toBe("A family member");
    expect(loggedWord(row("a", "them"), named("   "), "me")).toBe("A family member");
    expect(loggedWord(row("a", "them"), named("  Leon "), "me")).toBe("Leon");
  });
  it("names everyone for a caregiver too", () => {
    const helper: Bootstrap = { ...boot(), people: { me: "Kami", them: "Leon", nana: "Nana" },
      spaces: [{ id: personal, kind: "personal", role: "parent", generation: 1, access_version: 1 }, { id: family, kind: "family", role: "caregiver", generation: 1, access_version: 1 }] };
    expect(familyLine(row("a", "me"), [], helper, "nana")).toBe("Kami");
    expect(familyLine(row("a", "nana"), [], helper, "nana")).toBe("You");
  });
  it("flips You when the other parent signs in on this phone", () => {
    const hers = row("a", "me"), his = row("b", "them");
    expect([hers, his].map((one) => loggedWord(one, boot(), "me"))).toEqual(["You", "Leon"]);
    expect([hers, his].map((one) => loggedWord(one, boot(), "them"))).toEqual(["Kami", "You"]);
  });
  it("names the other parent's entry that arrives from the other phone, and keeps it through her edit", () => {
    const theirs = row("theirs", "them");
    const { state } = applyChanges({ ...emptyState(), bootstrap: boot() },
      { spaces: [{ id: family, generation: 1, access_version: 1, cursor: 1, has_more: false, reset: false, items: [{ ...theirs, seq: 1, entity: "record" }] }], cursor: { [family]: 1 }, has_more: false, removed_space_ids: [] }, () => "id");
    expect(familyLine(state.records[0], state.records, boot(), "me")).toBe("Leon");
    const { created_by: _, ...write } = state.records[0];
    const edit: Mutation = { id: "e", generation: 1, type: "save", record: { ...write, data: { type: "dirty" } }, files: [] };
    const shown = pendingRecords({ ...state, outbox: [edit] });
    expect(familyLine(shown[0], shown, boot(), "me")).toBe("Leon");
  });
});

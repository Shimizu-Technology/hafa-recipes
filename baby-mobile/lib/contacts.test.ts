import { describe, expect, it } from "vitest";
import { summaryHtml, withDoctor } from "./doctor-summary";
import { afterHoursLabel, afterHoursOn, callLabel, callLines, contactChanges, contactDestination, contactFrom, contactRoute, draftDestination, contactPatch, contactProblem, contactsOn, contactsShared, deliveryLine, destinationHeader, movedUnder, typedSince, withContactDraft, withTypedSince, dialUrl, nextContactPrompt, phoneProblem, shownContact, summaryDoctor } from "./contacts";

const today = new Date(2026, 10, 6);
const expecting = { id: "e", name: "Noa", birth_date: null, due_date: "2026-12-10", revision: 1 };
const born = { id: "b", name: "Kai", birth_date: "2026-01-01", due_date: null, revision: 1 };
const account = (extra: object = {}) => ({ profile: {}, children: [], generation: 1, contacts: {}, ...extra }) as never;
const change = () => true;

describe("phone numbers", () => {
  it.each(["671-555-0100", "(671) 555-0100", "+1 671 555 0100", "6715550100", "555-0100", "671.555.0100", "671-555-0100 ext 12", "671-555-0100 x12", "671-555-0100 #12", "671-555-0100,12", "", "   "])("takes %s", (phone) => {
    expect(phoneProblem(phone)).toBe("");
  });
  it.each(["12345", "call the office", "671-555-0100; drop", "tel:6715550100", "1".repeat(16), "1-800-FLOWERS",
    "671\n555\n0100", "671\t555\t0100", "671-555\u0000-0100", "671-555-0100\u2028x12", "\u0666\u0667\u0661-555-0100"])("kindly turns down %s", (phone) => {
    expect(phoneProblem(phone)).toMatch(/Try just the digits/);
  });
  it.each([
    ["671-555-0100", "tel:6715550100"], ["(671) 555-0100", "tel:6715550100"], ["+1 671 555 0100", "tel:+16715550100"], ["671-555-0100 ext 12", "tel:6715550100"], ["671 x12", "tel:671"],
  ])("dials only digits for %s", (phone, url) => expect(dialUrl(phone)).toBe(url));
  // The same pairs are in api/tests/test_baby_contacts.py, so the app and the API agree.
  it.each([
    ["671\u2011555\u20110100", "671-555-0100"], ["671\u2013555\u20140100", "671-555-0100"], ["671\u2212555\uff0d0100", "671-555-0100"],
    ["671\u00a0555\u202f0100", "671 555 0100"], ["\u202a+1 671 555 0100\u202c", "+1 671 555 0100"], ["\ufeff671-555\u200b-0100", "671-555-0100"],
    ["\uff16\uff17\uff11-555-0100", "671-555-0100"], ["671-555-0100\n", "671-555-0100"],
  ])("cleans up what comes with a copied number: %j", (copied, kept) => {
    expect(phoneProblem(copied)).toBe("");
    expect(contactFrom("", copied)).toEqual({ phone: kept });
    expect(dialUrl(copied)).toBe(`tel:${kept.replace(/[^+\d]/g, "")}`);
  });
  it.each(["Dr.\u0000Cruz", "Dr.\nCruz", "Dr.\tCruz", "Dr.\u2028Cruz"])("turns down a name with control characters: %j", (name) => {
    expect(contactProblem(name, "")).toMatch(/line break/);
  });
  it("can't be made to do anything but dial", () => {
    expect(dialUrl("671;phone-context=evil?a=b#c")).toBe("tel:671");
    expect(dialUrl("")).toBeNull();
    expect(dialUrl(undefined)).toBeNull();
  });
  it("labels a call with only what she typed", () => {
    expect(callLabel({ name: " Dr. Cruz ", phone: "671-555-0100" })).toBe("Call Dr. Cruz\n671-555-0100");
    expect(callLabel({ phone: "671-555-0100" })).toBe("Call 671-555-0100");
  });
  it("turns two empty boxes into a clear", () => {
    expect(contactFrom(" ", "")).toBeNull();
    expect(contactFrom(" Dr. Cruz ", "")).toEqual({ name: "Dr. Cruz" });
  });
  it("mixes what she typed with the latest of what she didn't", () => {
    const saved = { doctor: { name: "Dr. B", phone: "671-555-0199" }, delivery: { name: "GMH" } };
    expect(shownContact(saved.doctor, { name: "Dr. Bea" })).toEqual({ name: "Dr. Bea", phone: "671-555-0199", after_hours_phone: "" });
    expect(contactChanges(saved, { doctor: { name: "Dr. Bea" } })).toEqual({ doctor: { name: "Dr. Bea", phone: "671-555-0199" } });
    expect(contactChanges(saved, { doctor: { name: "", phone: "" } })).toEqual({ doctor: null });
    expect(contactChanges(saved, {})).toEqual({});
  });
});

describe("an after-hours number", () => {
  const sheih = { name: "Dr. Sheih", phone: "671-555-0100", after_hours_phone: "671-555-0199" };
  it("says which button is the office and which is after hours", () => {
    expect(callLabel(sheih, true)).toBe("Call Dr. Sheih, office\n671-555-0100");
    expect(callLabel({ phone: "671-555-0100" }, true)).toBe("Call the office\n671-555-0100");
    expect(afterHoursLabel("671-555-0199")).toBe("Call after hours or emergency\n671-555-0199");
  });
  it("is sent only as the fields that changed, null where she emptied one", () => {
    expect(contactPatch({ doctor: sheih }, { doctor: { after_hours_phone: "671\u2011555\u20110188" } })).toEqual({ doctor: { after_hours_phone: "671-555-0188" } });
    expect(contactPatch({ doctor: sheih }, { doctor: { name: " Dr. Sheih ", phone: "671-555-0111" } })).toEqual({ doctor: { phone: "671-555-0111" } });
    expect(contactPatch({ doctor: sheih }, { doctor: { after_hours_phone: "" } })).toEqual({ doctor: { after_hours_phone: null } });
    expect(contactPatch({ doctor: sheih }, { doctor: { name: "Dr. Sheih" } })).toEqual({});
    expect(contactPatch({}, { delivery: { name: "GMH" } })).toEqual({ delivery: { name: "GMH" } });
  });
  it("is never sent to an older API", () => {
    expect(contactChanges({ doctor: sheih }, { doctor: { name: "Dr. Sheih MD", after_hours_phone: "671-555-0188" } })).toEqual({ doctor: { name: "Dr. Sheih MD", phone: "671-555-0100" } });
    expect(afterHoursOn(account())).toBe(false);
    expect(afterHoursOn(account({ care_contacts: { space_id: null, revision: 0, shared: false } }))).toBe(true);
  });
  it("is kept on this phone until it's saved, and only in the account generation that typed it", () => {
    const state = { bootstrap: { generation: 2, active: true, spaces: [{ id: "f", kind: "family", role: "parent" }] }, records: [] } as never, draft = { generation: 2, revision: 3, space_id: "f", edits: { doctor: { phone: "671" } } };
    expect(withContactDraft(state, draft, 2).contactDraft).toEqual(draft);
    // A family's draft is only kept for an active parent there (#905).
    for (const role of ["caregiver", undefined]) {
      const out = { bootstrap: { generation: 2, spaces: role ? [{ id: "f", kind: "family", role }] : [] }, records: [] } as never;
      expect(withContactDraft(out, draft, 2).contactDraft).toBeUndefined();
    }
    expect(withContactDraft(state, draft, 1)).toBe(state);
    expect(withContactDraft(withContactDraft(state, draft, 2), null, 2).contactDraft).toBeUndefined();
    expect(withContactDraft(state, { ...draft, edits: {} }, 2).contactDraft).toBeUndefined();
  });
  it("is checked like the office number", () => {
    expect(contactProblem("Dr. Sheih", "671-555-0100", "call her cell")).toMatch(/after-hours number/);
    expect(contactProblem("Dr. Sheih", "671-555-0100", "")).toBe("");
  });
  it("is a call on its own, and the doctor is the pregnancy doctor once it's on both parents' phones", () => {
    const family = { spaces: [{ id: "f", kind: "family", role: "parent" }] };
    expect(callLines(account({ contacts: { doctor: { after_hours_phone: "671-555-0199" } } }), today).map((line) => line.key)).toEqual(["doctor"]);
    expect(callLines(account({ contacts: { doctor: sheih }, ...family }), today)[0].heading).toBe("Your doctor");
    const familys = { care_contacts: { space_id: "f", revision: 1, shared: true } }, hers = { care_contacts: { space_id: null, revision: 1, shared: false } };
    expect(contactsShared(account(familys))).toBe(true);
    expect(contactsShared({ ...familys } as never)).toBe(false);
    expect(callLines(account({ contacts: { doctor: sheih }, ...familys, ...family }), today)[0].heading).toBe("Pregnancy doctor");
    expect(callLines(account({ contacts: { doctor: sheih }, ...hers, ...family }), today)[0].heading).toBe("Your doctor");
  });
  it("shows the family's from care_contacts, not the profile copy builds before #875 show", () => {
    const own = { doctor: { name: "Leon's own", phone: "671-555-0122" } }, theirs = { doctor: sheih, delivery: { name: "GMH", phone: "671-555-0103" } };
    const both = account({ contacts: own, care_contacts: { space_id: "f", revision: 2, shared: true, contacts: theirs } });
    expect(callLines(both, today).map((line) => line.contact)).toEqual([theirs.doctor, theirs.delivery]);
    expect(deliveryLine(both)?.contact).toEqual(theirs.delivery);
    expect(summaryDoctor(null, both, today)).toEqual(sheih);
    expect(callLines(account({ contacts: own }), today).map((line) => line.contact)).toEqual([own.doctor]);
  });
});

describe("where they show", () => {
  it("is nowhere until the API says it keeps them", () => {
    const old = { profile: {}, children: [expecting], generation: 1 } as never;
    expect(contactsOn(old)).toBe(false);
    expect(nextContactPrompt(old, today, change)).toBeNull();
    expect(callLines(old, today)).toEqual([]);
  });
  it("offers no call without a number", () => {
    expect(callLines(account({ contacts: { doctor: { name: "Dr. Cruz" } }, children: [{ ...born, details: { doctor: { name: "Dr. Lee" } } }] }), today)).toEqual([]);
  });
  it("drops where she planned to deliver from Help once the baby's here", () => {
    const delivery = { name: "GMH", phone: "671-555-0103" };
    expect(callLines(account({ contacts: { delivery }, children: [expecting] }), today).map((line) => line.key)).toEqual(["delivery"]);
    expect(callLines(account({ contacts: { delivery }, children: [] }), today).map((line) => line.key)).toEqual(["delivery"]);
    expect(callLines(account({ contacts: { delivery }, children: [born] }), today)).toEqual([]);
    expect(callLines(account({ contacts: { delivery }, children: [{ id: "n", name: "No dates", revision: 1 }] }), today).map((line) => line.key)).toEqual(["delivery"]);
    expect(callLines(account({ contacts: { delivery }, children: [{ ...expecting, due_date: "2025-01-01" }] }), today).map((line) => line.key)).toEqual(["delivery"]);
    expect(deliveryLine(account({ contacts: { delivery } }))?.contact).toEqual(delivery);
  });
  it("shows a doctor two babies share once, named for both", () => {
    const doctor = { name: "Dr. Lee", phone: "(671) 555-0102" }, same = { name: "Dr. Lee", phone: "671-555-0102" };
    expect(callLines(account({ children: [{ ...born, details: { doctor } }, { ...expecting, details: { doctor: same } }] }), today).map((line) => line.heading)).toEqual(["Kai and Noa’s doctor"]);
  });
  it("shows a baby's doctor with only an after-hours number, without breaking Help", () => {
    const late = { name: "Dr. Lee", after_hours_phone: "671-555-0199" };
    expect(callLines(account({ children: [{ ...born, details: { doctor: late } }] }), today).map((line) => [line.heading, line.contact])).toEqual([["Kai’s doctor", late]]);
  });
  it("keeps each baby's after-hours number when two share an office line", () => {
    const one = { name: "Dr. Lee", phone: "671-555-0102", after_hours_phone: "671-555-0199" }, two = { name: "Dr. Lee", phone: "671-555-0102", after_hours_phone: "671-555-0188" };
    expect(callLines(account({ children: [{ ...born, details: { doctor: one } }, { ...expecting, details: { doctor: two } }] }), today).map((line) => line.contact)).toEqual([one, two]);
  });
  it("asks for nothing before the API keeps a list, since People to call is the only place to add one", () => {
    expect(nextContactPrompt(account({ children: [expecting] }), today, change)).toBeNull();
    expect(nextContactPrompt(account({ children: [born] }), today, change)).toBeNull();
  });
  it("names a page for her doctor before the birth and the baby's after", () => {
    const hers = { name: "Dr. Cruz" }, theirs = { name: "Dr. Lee" };
    expect(summaryDoctor({ birth_date: null, details: { doctor: theirs } }, account({ contacts: { doctor: hers } }))).toEqual(hers);
    expect(summaryDoctor({ birth_date: "2026-01-01", details: { doctor: theirs } }, account({ contacts: { doctor: hers } }))).toEqual(theirs);
    expect(summaryDoctor({ birth_date: "2026-01-01", details: {} }, account({ contacts: { doctor: hers } }))).toBeNull();
    expect(summaryDoctor({ birth_date: null, details: { doctor: theirs } }, account({ contacts: { doctor: hers }, spaces: [{ id: "f", kind: "family", role: "caregiver" }] }))).toEqual(theirs);
    expect(summaryDoctor(null, account({ contacts: { doctor: hers } }))).toEqual(hers);
  });
});

describe("the doctor on a summary's page", () => {
  const page = summaryHtml({ stats: null, child: null, timezone: "Pacific/Guam", prepared: new Date(2026, 10, 6), questions: [], notes: [] });
  it("is left off unless it's asked for", () => expect(withDoctor(page, null)).toBe(page));
  it("is what she typed, escaped, under the heading", () => {
    const html = withDoctor(page, { name: "Dr. <b>Cruz</b> $& Co", phone: "671-555-0101" });
    expect(html).toContain("</h1><p>For Dr. &lt;b&gt;Cruz&lt;/b&gt; $&amp; Co · 671-555-0101</p>");
  });
});

it("hides retained baby contacts against a rollback API", () => {
 const saved = account({ contacts: undefined, children: [{ ...born, details: { doctor: { name: "Dr. Retained", phone: "671-555-0100" } } }] });
 expect(callLines(saved, today)).toEqual([]);
 expect(summaryDoctor({ ...born, details: { doctor: { name: "Dr. Retained" } } }, saved)).toBeNull();
});
it("uses her doctor until a future birth date actually arrives", () => {
 const child = { ...born, birth_date: "2099-01-01", details: { doctor: { name: "Baby doctor" } } };
 expect(summaryDoctor(child, account({ contacts: { doctor: { name: "Her doctor" } } }))).toEqual({ name: "Her doctor" });
});

describe("what she typed while a write was under way", () => {
  const snapshot = { doctor: { phone: "671-555-0111" } };
  it("is every box that differs from the snapshot now", () => {
    expect(typedSince(snapshot, { doctor: { phone: "671-555-0111", name: "Dr. A" }, delivery: { name: "GMH" } })).toEqual({ doctor: { name: "Dr. A" }, delivery: { name: "GMH" } });
    expect(typedSince(snapshot, { doctor: { phone: "671-555-0122" } })).toEqual({ doctor: { phone: "671-555-0122" } });
    expect(typedSince(snapshot, snapshot)).toEqual({});
  });
  it("is laid over what the draft moved to", () => {
    expect(withTypedSince(snapshot, snapshot, { doctor: { phone: "671-555-0111", name: "Dr. A" } })).toEqual({ doctor: { phone: "671-555-0111", name: "Dr. A" } });
    expect(withTypedSince({}, snapshot, snapshot)).toEqual({});
  });
});
it("says the numbers under a contact she touched moved on, and ignores one she didn't", () => {
  const base = { doctor: { name: "Dr. A", phone: "671-555-0101" }, delivery: { name: "GMH" } };
  expect(movedUnder(base, base, { doctor: { name: "Dr. B" } })).toBe(false);
  expect(movedUnder(base, { ...base, delivery: { name: "Naval" } }, { doctor: { name: "Dr. B" } })).toBe(false);
  expect(movedUnder(base, { ...base, doctor: { name: "Dr. A", phone: "671-555-0100" } }, { doctor: { name: "Dr. B" } })).toBe(true);
  expect(movedUnder(base, { delivery: { name: "GMH" } }, { doctor: { name: "Dr. B" } })).toBe(true);
});
describe("where a draft is saved", () => {
  it("names it to the older save as a family's id or personal", () => {
    expect(destinationHeader({ kind: "family", space_id: "f", epoch: "e1", revision: 4 })).toBe("f");
    expect(destinationHeader({ kind: "personal", space_id: null, epoch: null, revision: null })).toBe("personal");
  });
  const family = { kind: "family", space_id: "f", epoch: "e1", revision: 4 } as const, own = { kind: "personal", space_id: null, epoch: null, revision: 2 } as const;
  const older = { kind: "personal", space_id: null, epoch: null, revision: null } as const;
  it("is decided from what bootstrap says, the same way for every save", () => {
    expect(contactDestination({})).toBeNull();
    expect(contactDestination({ contacts: {} })).toEqual(older);
    expect(contactDestination({ contacts: {}, care_contacts: { space_id: "f", epoch: "e1", revision: 4, shared: true } })).toEqual(family);
    expect(contactDestination({ contacts: {}, care_contacts: { space_id: null, revision: 0, shared: false, seed: "s" } })).toEqual({ ...own, revision: 0, seed: "s" });
  });
  it("only ever goes to the record it was typed for", () => {
    expect(contactRoute(family, family)).toEqual({ via: "care", to: family });
    expect(contactRoute(family, { ...family, epoch: "e2", revision: 2 })).toEqual({ via: "care", to: family });
    expect(contactRoute(family, own).via).toBe("stranded");
    expect(contactRoute(family, { ...family, space_id: "g" }).via).toBe("stranded");
    expect(contactRoute(family, older).via).toBe("stranded");
    expect(contactRoute(family, null).via).toBe("stranded");
    expect(contactRoute(older, family).via).toBe("stranded");
    expect(contactRoute(own, family).via).toBe("stranded");
    expect(contactRoute(own, older).via).toBe("stranded");
    expect(contactRoute(older, older)).toEqual({ via: "older" });
    expect(contactRoute(older, own)).toEqual({ via: "stale", now: own });
  });
  it("is known for a draft kept before it was recorded", () => {
    expect(draftDestination({ generation: 1, edits: {} })).toEqual(older);
    expect(draftDestination({ generation: 1, space_id: "f", revision: 4, edits: {} } as never)).toEqual({ ...family, epoch: null });
    expect(draftDestination({ generation: 1, to: family, edits: {} })).toBe(family);
  });
});

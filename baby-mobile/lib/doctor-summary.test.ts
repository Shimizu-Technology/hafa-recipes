import { describe, expect, it, vi } from "vitest";
import { answer, day } from "./care-stats-fixtures";
import { emptyState, optimisticRecord, type BabyRecord, type Mutation } from "./models";
import { visitSummaryRange, atBirthWords, isBirthEntry, isPrivateBirthEntry, isPrivateEntry, newbornReferenceShown, lastSummaryLevel, summaryShortened, localEntries, selectableHospitalLines, summaryEntries, SummaryTooLong, summaryFileName, summaryHtml, summaryPreview, summaryWords, withDoctor, withoutVideos, type SummaryPage } from "./doctor-summary";
import { forgetAttachmentTypes, photoWords, rememberAttachmentType } from "./concerns";

const row = (id: string, kind: BabyRecord["kind"], occurred_at: string, body = "", changes: Partial<BabyRecord> = {}) =>
  ({ ...optimisticRecord({ id, kind, title: kind === "journal" ? `Entry ${id}` : "", body, child_id: "baby", occurred_at, data: {} }), revision: 1, ...changes });
const page = (changes: Partial<SummaryPage> = {}): SummaryPage => ({
  stats: answer([day("2026-11-03", false, { feeding: { ...day("x").feeding, count: 9, left: 4, right: 3, both: 1, bottle_oz: 4, breast_minutes: 95 }, diapers: { count: 6, pee: 5, poo: 2, dry: 0 }, sleep: { total_minutes: 480, longest_minutes: 180 } }), day("2026-11-04"), day("2026-11-05", true)]),
  child: { name: "Mia", birth_date: "2026-10-10" }, timezone: "Pacific/Guam", prepared: new Date("2026-11-05T00:00:00Z"), questions: [], notes: [], ...changes,
});

describe("the newborn reference line", () => {
  const line = "CDC reference for newborns: 8–12 feeds a day, and 6 or more wet diapers a day from day 5. Source: CDC, Newborn Breastfeeding Basics, www.cdc.gov/infant-toddler-nutrition/breastfeeding/newborn-basics.html.";
  it("is one plain line under a baby's totals, with CDC's figures and where they're from", () => {
    const html = summaryHtml(page());
    expect(html).toContain(`<p class="small">${line}</p>`);
    expect(html.split("CDC reference").length - 1).toBe(1);
    expect(html.indexOf(line)).toBeGreaterThan(html.indexOf("<h2>Totals</h2>"));
    expect(html.indexOf(line)).toBeLessThan(html.indexOf("<h2>Day by day</h2>"));
  });
  it("never sets the baby beside the figures, whatever was logged", () => {
    const few = answer([day("2026-11-03", false, { feeding: { ...day("x").feeding, count: 3 }, diapers: { count: 1, pee: 1, poo: 0, dry: 0 } })]),
      html = summaryHtml(page({ stats: few })), around = html.slice(html.indexOf("<h2>Totals</h2>"), html.indexOf("<h2>Day by day</h2>"));
    expect(around).toContain(line);
    expect(around).not.toMatch(/below|above|fewer|more than|low|high|normal|within|range|concern|warning|✓|✗|class="(?!small)/i);
  });
  it("is only for a newborn: under 28 days old on the summary's last day", () => {
    // Born October 10, so November 6 is day 27 and November 7 is day 28.
    const ending = (date: string) => answer([day("2026-11-01"), day(date)]);
    expect(summaryHtml(page({ stats: ending("2026-11-06") }))).toContain(line);
    expect(summaryHtml(page({ stats: ending("2026-11-07") }))).not.toContain("CDC reference");
    expect(summaryHtml(page({ stats: ending("2026-12-20") }))).not.toContain("CDC reference");
    expect(newbornReferenceShown({ birth_date: "2026-10-10" }, answer([day("2026-10-10")]))).toBe(true);
    expect(newbornReferenceShown({ birth_date: "2026-10-10" }, answer([day("2026-10-09")]))).toBe(false);
  });
  it("is left off without a birth date", () => {
    expect(summaryHtml(page({ child: { name: "Mia", birth_date: null } }))).not.toContain("CDC reference");
    expect(newbornReferenceShown({ birth_date: undefined }, page().stats)).toBe(false);
  });
  it("stays off a page with no baby born yet, and off a page with no totals", () => {
    expect(summaryHtml(page({ child: { name: "Noa", due_date: "2026-12-10" } }))).not.toContain("CDC reference");
    expect(summaryHtml(page({ child: null }))).not.toContain("CDC reference");
    expect(summaryHtml(page({ stats: null }))).not.toContain("CDC reference");
  });
});

describe("the page", () => {
  it("carries daily totals, the baby and the dates, and leaves out days with nothing logged", () => {
    const html = summaryHtml(page());
    for (const text of ["Mia", "Born October 10, 2026", "November 3, 2026", "to November 5, 2026", "Pacific/Guam", "4 / 3 / 1", "4 oz", "8\u00A0h", "not a medical assessment"]) expect(html).toContain(text);
    expect(html).toContain("left out: 2 days of 3");
  });
  it("adds contractions and kicks only when there are some", () => {
    expect(summaryHtml(page())).not.toContain("Contractions");
    const stats = answer([day("2026-11-03", false, { contractions: { count: 2, timed: 2, average_seconds: 45 }, kicks: { sessions: 1, movements: 7 } })]);
    stats.contractions = { count: 2, timed: 2, average_seconds: 45 }; stats.kicks = { sessions: 1, movements: 7 };
    const html = summaryHtml(page({ stats, child: { name: "Noa", due_date: "2026-12-10" } }));
    for (const text of ["Due December 10, 2026", "Contractions", "45 sec", "Movements", "1 session, 7 movements"]) expect(html).toContain(text);
    expect(html).not.toContain("<th>Feeds</th>");
  });
  it("stays black on white: no colour, images or links, so it copies and prints", () => {
    const html = summaryHtml(page({ questions: [row("q", "question", "2026-11-03T00:00:00Z", "Ask?")] }));
    expect(html.match(/#[0-9a-f]{3,6}/gi)!.every((hex) => /^#(000|777|fff)$/i.test(hex))).toBe(true);
    expect(html).not.toMatch(/<img|https?:|<a |rgb\(|url\(/i);
  });
  it("escapes every word a parent wrote", () => {
    const html = summaryHtml(page({
      child: { name: "<b>Mia</b>" },
      questions: [row("q", "question", "2026-11-03T00:00:00Z", "a < b & \"c\"", { title: "<script>alert(1)</script>" })],
      notes: [row("n", "journal", "2026-11-03T00:00:00Z", "<img src=x onerror=y>")],
    }));
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<b>Mia</b>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("a &lt; b &amp; &quot;c&quot;");
  });
  it("marks a clinician's words as the parent's label, and a poo colour by name", () => {
    const html = summaryHtml(page({ notes: [
      row("c", "journal", "2026-11-03T00:00:00Z", "Keep going.", { data: { provenance: "clinician_instruction" } }),
      row("d", "diaper", "2026-11-03T01:00:00Z", "Looked dark", { data: { type: "dirty", color: "black" } }),
    ] }));
    expect(html).toContain("Clinician instruction, labelled by the parent");
    expect(html).toContain("color: black");
  });
  it("lists an Other texture note without a general log note, escaped and intact, but not a bare texture", () => {
    const diaper = row("d", "diaper", "2026-11-03T01:00:00Z", "", { data: { type: "dirty", texture: "other", texture_note: "<b>bits</b> & 'specks'" } });
    const sticky = row("s", "diaper", "2026-11-03T02:00:00Z", "", { data: { type: "both", texture: "sticky" } });
    const entries = localEntries({ ...emptyState(), records: [diaper, sticky] }, "baby", "2026-11-03", "2026-11-05", "Pacific/Guam");
    expect(entries.logNotes).toEqual([diaper]);
    const html = summaryHtml(page({ notes: [sticky, diaper] }), lastSummaryLevel);
    expect(html).toContain("Diaper · Sticky");
    expect(html).toContain("Diaper · Other: &lt;b&gt;bits&lt;/b&gt; &amp; &#39;specks&#39;");
    expect(html).not.toContain("<b>bits</b>");
  });
  it("gives up detail in steps, and says how many entries it left off", () => {
    const notes = Array.from({ length: 20 }, (_, n) => row(`n${n}`, "journal", "2026-11-03T00:00:00Z", "x".repeat(600)));
    const first = summaryHtml(page({ notes })), last = summaryHtml(page({ notes }), lastSummaryLevel);
    expect(first).toContain("6 more entries not on this page");
    expect(last).toContain("18 more entries not on this page");
    expect(last.length).toBeLessThan(first.length);
    expect(last).not.toContain("x".repeat(51));
    expect(last).toContain("x".repeat(50) + "…");
  });
  it("prints smaller, with every word still on it, before it shortens anything", () => {
    const logs = Array.from({ length: 7 }, (_, n) => row(`m${n}`, "medicine", `2026-11-0${n + 1}T00:00:00Z`, "", { data: { name: "Vitamin D drops", dose: "1 drop" } as never })),
      whole = page({ logs, questions: [row("q", "question", "2026-11-03T00:00:00Z", "Ask?")], notes: [row("n", "journal", "2026-11-03T00:00:00Z", "x".repeat(390))] }),
      words = (html: string) => html.slice(html.indexOf("<body>")).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    expect(words(summaryHtml(whole, 1))).toBe(words(summaryHtml(whole)));
    expect(summaryHtml(whole)).toContain("font:10pt/");
    expect(summaryHtml(whole, 1)).toContain("font:8.5pt/");
    expect([0, 1, 2, lastSummaryLevel].map(summaryShortened)).toEqual([false, false, true, true]);
  });
  it("keeps all 31 daily rows and checkup totals at the tightest fit level", () => {
    const month = answer(Array.from({ length: 31 }, (_, n) => day(`2026-10-${String(n + 1).padStart(2, "0")}`, false, {
      feeding: { ...day("x").feeding, count: 8 },
      diapers: { count: 4, pee: 1, poo: 2, dry: 1, color_counts: { yellow: 2 }, texture_counts: { other: 2 } },
    })));
    month.feeding.longest_gap_minutes = 120;
    const html = summaryHtml(page({ stats: month }), lastSummaryLevel);
    expect(html).toContain("font-size:7.5pt");
    expect(html.match(/<td class="day">/g)).toHaveLength(31);
    expect(html).toContain("<b>Longest gap between feeds:</b> 2\u00A0h");
    expect(html).toContain("<b>Poo colors:</b> Yellow 62");
    expect(html).toContain("<b>Poo textures:</b> Other 62");
    expect(summaryHtml(page())).toContain("font-size:8.5pt");
  });
  it("says a question or note typed straight on a visit once, whatever its length", () => {
    const words = "Is a tarry poo normal at three weeks, and should I bring a photo of it next time?";
    const typed = { title: `${[...words].slice(0, 59).join("").trimEnd()}…`, body: words };
    const html = summaryHtml(page({
      questions: [row("q", "question", "2026-11-03T00:00:00Z", "Is it normal?", { title: "Is it normal?" }), row("l", "question", "2026-11-03T00:00:00Z", words, typed)],
      notes: [row("n", "journal", "2026-11-03T00:00:00Z", "Come back in four weeks.", { title: "Come back in four weeks." })],
    }));
    expect(html.split("Is it normal?")).toHaveLength(2);
    expect(html.split("Is a tarry poo")).toHaveLength(2);
    expect(html.split("Come back in four weeks.")).toHaveLength(2);
    expect(summaryWords(typed)).toEqual({ title: words, detail: "" });
    expect(summaryWords({ title: "Rash", body: "Since Monday" })).toEqual({ title: "Rash", detail: "Since Monday" });
  });
  it("reads as sentences: no doubled punctuation", () => {
    const html = summaryHtml(page({ questions: [row("q", "question", "2026-11-03T00:00:00Z", "After feeds.", { title: "Is this rash fine?" }), row("r", "question", "2026-11-03T00:00:00Z", "Since Monday", { title: "Rash" })] }));
    expect(html).toContain("Is this rash fine? After feeds.");
    expect(html).toContain("Rash: Since Monday");
    expect(html).toContain("6 diapers (5 pee, 2 poo, 0 dry)");
    expect(html).toContain("Mia: care summary");
  });
  it("names the file with dates and no person", () => {
    expect(summaryFileName("2026-11-01", "2026-11-05")).toBe("care-summary-2026-11-01-to-2026-11-05.pdf");
    expect(summaryFileName("2026-11-01", "2026-11-05", "questions-and-notes")).toBe("questions-and-notes-2026-11-01-to-2026-11-05.pdf");
  });
  it("with no numbers from the API, makes a page of what she chose and says the totals aren't there", () => {
    const html = summaryHtml(page({ stats: null, questions: [row("q", "question", "2026-11-03T00:00:00Z", "After feeds.", { title: "Is this rash fine?" })] }));
    expect(html).toContain("Mia: questions and notes");
    expect(html).toContain("Is this rash fine? After feeds.");
    expect(html).toContain("Care totals aren’t on this page.");
    expect(html).not.toContain("<h2>Totals</h2>");
    expect(html).not.toContain("Day by day");
    expect(html).not.toContain("<p>.");
  });
});

describe("gathering it with no network", () => {
  const held = [row("old-q", "question", "2026-01-01T00:00:00.000Z", "Kept"), row("gone", "question", "2026-11-03T00:00:00.000Z", "Deleted"), row("in", "journal", "2026-11-03T04:00:00.000Z", "Inside"),
    row("out", "journal", "2026-10-01T04:00:00.000Z", "Outside"), row("sister", "question", "2026-11-03T04:00:00.000Z", "Hers", { child_id: "sister" })];
  const outbox: Mutation[] = [
    { id: "1", generation: 1, type: "save", files: [], record: row("new", "question", "2026-11-04T00:00:00.000Z", "Queued") },
    { id: "2", generation: 1, type: "delete", record: held[1] },
  ];
  it("takes what this phone holds with its queued changes applied, for this baby, in these dates", () => {
    const found = localEntries({ ...emptyState(), records: held, outbox }, "baby", "2026-11-01", "2026-11-05", "Pacific/Guam");
    expect(found.questions.map((item) => item.id)).toEqual(["new", "old-q"]);
    expect(found.journal.map((item) => item.id)).toEqual(["in"]);
  });
  it("#988: leaves a good moment off, in or out of the visit's dates", () => {
    const moment = row("moment", "journal", "2026-11-03T04:00:00.000Z", "Laughed at the dog", { data: { moment: true, attachment_ids: ["p1"] } });
    const recovery = { ...moment, id: "recovered", data: { private_recovery: true, attachment_ids: ["p2"] } };
    const found = localEntries({ ...emptyState(), records: [...held, moment, recovery], outbox }, "baby", "2026-11-01", "2026-11-05", "Pacific/Guam");
    expect(found.journal.map((item) => item.id)).toEqual(["in"]);
    expect(found.concerns).toEqual([]);
  });
});

describe("gathering what can go on it", () => {
  const api = (items: BabyRecord[]) => ({ records: vi.fn(async (filters: any) => {
    const list = items.filter((item) => filters.kinds.includes(item.kind)).filter((item) => !filters.occurred_from || (item.occurred_at >= filters.occurred_from && item.occurred_at < filters.occurred_to));
    return { items: list, total: list.length, has_more: false };
  }) });
  it("takes any open question, notes only from logs with some, and journal entries in the dates", async () => {
    const source = api([
      row("old-q", "question", "2026-01-01T00:00:00Z", "From months ago"),
      row("feed-note", "feeding", "2026-11-03T02:00:00.000Z", "Fussy"),
      row("feed-plain", "feeding", "2026-11-03T03:00:00.000Z"),
      row("in", "journal", "2026-11-03T04:00:00.000Z", "Inside"),
      row("general", "journal", "2026-11-03T05:00:00.000Z", "General", { child_id: null }),
      row("out", "journal", "2026-10-01T04:00:00.000Z", "Outside"),
      row("other", "journal", "2026-11-03T04:00:00.000Z", "Sister's", { child_id: "sister" }),
    ]);
    const found = await summaryEntries(source as never, emptyState(), "baby", "2026-11-01", "2026-11-05", "Pacific/Guam");
    expect(found.questions.map((item) => item.id)).toEqual(["old-q"]);
    expect(found.logNotes.map((item) => item.id)).toEqual(["feed-note"]);
    expect(found.journal.map((item) => item.id)).toEqual(["general", "in"]);
    expect(source.records.mock.calls.every(([filters]) => filters.child_id === "baby")).toBe(true);
  });
  it("refuses rather than quietly stopping when there are more entries than it can read", async () => {
    const endless = (kind: string) => ({ records: vi.fn(async (filters: any) => ({ items: [], total: 9999, has_more: filters.kinds.includes(kind) })) });
    const logs = endless("feeding"), questions = endless("question");
    const asked = summaryEntries(logs as never, emptyState(), "baby", "2026-11-01", "2026-11-05", "Pacific/Guam");
    await expect(asked).rejects.toBeInstanceOf(SummaryTooLong);
    await expect(asked).rejects.toThrow("Choose fewer days");
    await expect(summaryEntries(questions as never, emptyState(), "baby", "2026-11-01", "2026-11-05", "Pacific/Guam")).rejects.toThrow("more questions saved");
  });
  it("counts a queued question and drops a queued delete", async () => {
    const deleted = row("gone", "question", "2026-11-03T00:00:00.000Z", "Gone");
    const outbox: Mutation[] = [
      { id: "1", generation: 1, type: "save", files: [], record: row("new", "question", "2026-11-05T00:00:00.000Z", "Queued") },
      { id: "2", generation: 1, type: "delete", record: deleted },
    ];
    const found = await summaryEntries(api([deleted]) as never, { ...emptyState(), outbox }, "baby", "2026-11-01", "2026-11-05", "Pacific/Guam");
    expect(found.questions.map((item) => item.id)).toEqual(["new"]);
  });
  it("leaves another baby's care logs out, when asked about no baby", async () => {
    const found = await summaryEntries(api([row("feed", "feeding", "2026-11-03T02:00:00.000Z", "Hers")]) as never, emptyState(), null, "2026-11-01", "2026-11-05", "Pacific/Guam");
    expect(found.logNotes).toEqual([]);
  });
});

describe("the extra logs on the page", () => {
  const at = (hour: number) => `2026-11-03T${String(hour).padStart(2, "0")}:00:00.000Z`;
  const log = (id: string, kind: BabyRecord["kind"], hour: number, title: string, data: object, body = "", child: string | null = "baby") =>
    row(id, kind, at(hour), body, { title, data: data as never, child_id: child });
  const dose = log("dose", "medicine", 2, "Tylenol", { name: "Tylenol", dose: "2.5 mL" }, "after a feed"),
    temp = log("temp", "temperature", 3, "Temperature", { value: 99.1, unit: "f", method: "armpit" }),
    growth = log("grow", "growth", 4, "Growth", { weight: 7.5, weight_unit: "lb", length: 20, length_unit: "in", head: 35, head_unit: "cm" }),
    pumpOne = log("p1", "pumping", 1, "Pumping", { side: "left", amount: 3, unit: "oz" }),
    pumpTwo = log("p2", "pumping", 5, "Pumping", { side: "both", amount: 90, unit: "ml" }),
    pumpThree = log("p3", "pumping", 6, "Pumping", { side: "right", amount: 2.5, unit: "oz" }),
    bath = log("bath", "custom", 6, "Bath", { label: "Bath" }),
    note = log("note", "custom", 7, "Note", { label: "Note" }, "Spit up"),
    shot = log("shot", "custom", 2, "Hep B", { label: "Shot" }, "left leg"),
    pressure = log("bp", "custom", 2, "118/76", { label: "Blood pressure" }, "", null),
    weight = log("kg", "custom", 2, "My weight", { label: "My weight", value: 145.5, unit: "lb" }, "", null),
    feeling = log("fe", "custom", 3, "Tired", { label: "How I'm feeling" }, "long day", null),
    vitamin = log("vi", "custom", 4, "Prenatal", { label: "Vitamins and medicine" }, "", null),
    general = log("gen", "custom", 5, "Bath", { label: "Bath" }, "", null),
    rows = [dose, temp, growth, pumpOne, pumpTwo, pumpThree, bath, note, shot, pressure, weight, feeling, vitamin, general];
  const state = (records: BabyRecord[]) => ({ ...emptyState(), records });
  const found = () => localEntries(state(rows), "baby", "2026-11-03", "2026-11-03", "Pacific/Guam");
  const sorted = (list: BabyRecord[]) => list.map((item) => item.id).sort();
  it("keeps her logs off the baby's page, and a log with no baby isn't the baby's", () => {
    const entries = found();
    expect(sorted(entries.logs)).toEqual(["bath", "dose", "grow", "p1", "p2", "p3", "shot", "temp"]);
    expect(sorted(entries.her)).toEqual(["bp", "fe", "kg", "vi"]);
    expect(entries.logNotes.map((item) => item.id)).toEqual(["note"]);
    expect(entries.logs.map((item) => item.id)).not.toContain("gen");
  });
  it("lists each medicine with its name, dose, note and the family's clock", () => {
    const html = summaryHtml(page({ logs: found().logs }));
    expect(html).toContain("<h2>Medicine</h2>");
    expect(html).toContain("Tylenol, 2.5 mL");
    expect(html).toContain("after a feed");
    expect(html).toMatch(/Nov 3, 12:00 PM[^<]*<\/b> Tylenol/); // 02:00 UTC on Guam's clock.
  });
  it("lists a temperature with its unit and method, and a growth entry as a doctor says it", () => {
    const html = summaryHtml(page({ logs: found().logs }));
    expect(html).toContain("99.1 °F, armpit");
    expect(html).toContain("Weight 7 lb 8 oz · Length 20 in · Head circumference 35 cm");
  });
  it("labels a single measurement in both preview and print without filling in missing values", () => {
    const partial = page({ logs: [log("length", "growth", 4, "Growth", { length: 52, length_unit: "cm" })] });
    const lines = summaryPreview(partial).sections.find(section => section.title === "Growth")!.lines;
    expect(lines[0]).toContain("Length 52 cm");
    expect(lines[0]).not.toMatch(/Weight|Head circumference/);
    expect(summaryHtml(partial)).toContain("Length 52 cm");
  });
  it("switches from Length to Height on Juniper's second birthday in preview and print", () => {
    const length = row("length", "growth", "2026-11-03T13:59:00Z", "", { data: { length: 84, length_unit: "cm" } });
    const height = row("height", "growth", "2026-11-03T14:00:00Z", "", { data: { length: 85, length_unit: "cm" } });
    const summary = page({ child: { name: "Juniper", birth_date: "2024-11-04" }, logs: [height, length] });
    const lines = summaryPreview(summary).sections.find(section => section.title === "Growth")!.lines;
    expect(lines[0]).toContain("Height 85 cm");
    expect(lines[1]).toContain("Length 84 cm");
    expect(summaryHtml(summary)).toContain("Height 85 cm");
    expect(summaryHtml(summary)).toContain("Length 84 cm");
  });
  it("adds up pumping by day, keeping oz and mL apart", () => {
    const html = summaryHtml(page({ logs: found().logs }));
    expect(html).toContain("<h2>Pumping</h2>");
    expect(html).toMatch(/Tue, Nov 3[^<]*<\/b> 3 sessions, 5\.5 oz, 90 mL/);
  });
  it("prints a linked shot on the clinic day and unrelated shots on the profile day", () => {
    const shot = row("shot", "custom", "2027-03-10T02:00:00Z", "", { title: "First", data: { label: "Shot", event_id: "visit" } });
    const other = { ...shot, id: "other", title: "Second", data: { ...shot.data, event_id: "another" } };
    const weight = row("weight", "growth", "2027-03-09T16:30:00Z", "", { data: { event_id: "visit", weight: 8, weight_unit: "lb" } });
    const { logs } = localEntries({ ...emptyState(), records: [shot, other, weight] }, "baby", "2027-03-09", "2027-03-10",
      "America/Los_Angeles", "visit", "visit", "2027-03-10", null, "Pacific/Guam");
    const html = summaryHtml(page({ timezone: "America/Los_Angeles", logs }));
    expect(html).toContain("Mar 10, 2:30 AM Pacific/Guam");
    expect(html).toContain("First</b> March 10, 2027");
    expect(html).toContain("Second</b> March 9, 2027");
  });
  it("says a shot by name and date alone, and a custom log by its own label, never Entry", () => {
    const html = summaryHtml(page({ logs: found().logs, notes: found().logNotes }));
    expect(html).toContain("<h2>Shots</h2>");
    expect(html).toMatch(/Hep B<\/b> November 3, 2026/);
    expect(html).not.toContain("left leg");
    expect(html).toContain("Bath");
    expect(html).toMatch(/Note\.<\/b> Spit up/);
    expect(html).not.toContain("Entry");
  });
  it("lists a Hep B made by the Birth record and one typed on another phone the same day once (D4 review)", () => {
    const typed = log("typed", "custom", 3, "hepatitis B", { label: "Shot" }), other = log("other", "custom", 4, "Vitamin K", { label: "Shot" });
    const html = summaryHtml(page({ logs: [shot, typed, other] }));
    expect(html.match(/<li><b>[^<]*<\/b> November 3, 2026<\/li>/g)).toHaveLength(2);
  });
  it("keeps a custom entry's numbers, with or without a title of its own", () => {
    const html = summaryHtml(page({ logs: [log("a", "custom", 2, "Tummy time", { label: "Tummy time", value: 5, unit: "min" }), log("b", "custom", 3, "First bath", { label: "Bath", value: 2, unit: "min" }), log("c", "custom", 4, "Walk", { label: "Walk", value: 3 })] }));
    expect(html).toContain("Tummy time: 5 min");
    expect(html).toContain("Bath: First bath: 2 min");
    expect(html).toContain("Walk: 3");
  });
  it("gives her logs their own section on an expecting page, as she typed them, with nothing added", () => {
    const expecting = summaryHtml(page({ child: { name: "Noa", due_date: "2026-12-10" }, her: found().her }));
    expect(expecting).toContain("<h2>Her own logs</h2>");
    for (const text of ["Blood pressure: 118/76", "My weight: 145.5 lb", "How I&#39;m feeling: Tired", "long day", "Vitamins and medicine: Prenatal"]) expect(expecting).toContain(text);
    expect(expecting).not.toMatch(/normal|high|low\b|elevated|range|hypertens|should|warning/i);
    const high = summaryHtml(page({ child: { name: "Noa", due_date: "2026-12-10" }, her: [log("bp", "custom", 2, "190/120", { label: "Blood pressure" }, "", null)] }));
    expect(high).toContain("Blood pressure: 190/120");
    expect(high).not.toMatch(/normal|high|low\b|elevated|range|hypertens|should|warning/i);
  });
  it("gives her logs a Mom section on a page for a baby who's here, only when she's added them", () => {
    const added = summaryHtml(page({ her: found().her }));
    expect(added).toContain("<h2>Mom</h2>");
    expect(added).toContain("Blood pressure: 118/76");
    expect(added).not.toContain("Her own logs");
    expect(added).not.toMatch(/normal|high|low\b|elevated|range|hypertens|should|warning/i);
    expect(summaryHtml(page({ her: [] }))).not.toContain("<h2>Mom</h2>");
    expect(summaryHtml(page({}))).not.toContain("<h2>Mom</h2>");
  });
  it("escapes what she typed in every new section", () => {
    const html = summaryHtml(page({ logs: [log("x", "medicine", 2, "<b>", { name: "<script>", dose: "<i>" }), log("y", "custom", 2, "<img>", { label: "<u>" }), log("z", "custom", 2, "<svg>", { label: "Shot" })], child: { name: "Noa", due_date: "2026-12-10" }, her: [log("w", "custom", 2, "<em>", { label: "Blood pressure" }, "<a>", null)] }));
    expect(html).not.toMatch(/<script>|<i>|<u>|<img|<svg|<em>|<a>/);
  });
  it("gives up rows and says how many when a page runs short, as it does for notes", () => {
    const many = Array.from({ length: 30 }, (_, index) => log(`m${index}`, "medicine", 2, "Tylenol", { name: "Tylenol" }));
    const html = summaryHtml(page({ logs: many }), lastSummaryLevel);
    expect(html).toMatch(/\d+ more entries not on this page/);
    expect((html.match(/Tylenol/g) ?? []).length).toBeLessThan(30);
  });
  it("still refuses rather than quietly leaving logs out when there are too many to read", async () => {
    const records = vi.fn(async (filters: { kinds?: string[] }) => ({ items: [], total: 0, has_more: !filters.kinds?.includes("question") }));
    await expect(summaryEntries({ records } as never, state([]), "baby", "2026-11-03", "2026-11-03", "Pacific/Guam")).rejects.toBeInstanceOf(SummaryTooLong);
    const asked = records.mock.calls.map(([filters]) => filters.kinds ?? []).find((kinds) => kinds.includes("medicine"))!;
    for (const kind of ["medicine", "temperature", "growth", "pumping", "custom", "journal"]) expect(asked).toContain(kind);
  });
});

describe("the birth record on the page (#986)", () => {
  const hospital = { place: "Guam <Memorial>", delivery: "vaginal", apgar_1: 8, apgar_5: 9, blood_type: "O+", discharge_weight_g: 3200, notes: "x".repeat(600) } as const,
    baby = { name: "Noa", birth_date: "2026-11-01", details: { hospital } };
  it("is text only, escaped, and clipped like any note", () => {
    const html = summaryHtml(page({ child: baby, atBirth: true }));
    expect(html).toContain("<h2>Birth</h2><ul><li>Born at Guam &lt;Memorial&gt;</li><li>Vaginal birth</li><li>Apgar 8 at 1 minute, 9 at 5 minutes</li><li>Blood type O+</li><li>Went home at 7 lb 0.9 oz</li>");
    expect(html).not.toContain("<img");
    expect(html).toContain(`Notes: ${"x".repeat(393)}…`);
    expect(summaryHtml(page({ child: baby, atBirth: true }), lastSummaryLevel)).toContain(`Notes: ${"x".repeat(43)}…`);
  });
  it("is left off a questions-only page, before the birth, and with nothing written down", () => {
    expect(summaryHtml(page({ child: baby }))).not.toContain("<h2>Birth</h2>");
    expect(summaryHtml(page({ child: { ...baby, birth_date: null }, atBirth: true }))).not.toContain("<h2>Birth</h2>");
    expect(summaryHtml(page({ child: { name: "Noa", birth_date: "2026-11-01" }, atBirth: true }))).not.toContain("<h2>Birth</h2>");
  });
  it("is named on the screen before she shares it", () => {
    expect(atBirthWords(baby, [])).toBe("birth record");
    expect(atBirthWords({ ...baby, details: { ...baby.details, weight_at_birth_g: 3345 } }, [])).toBe("measurements at birth · birth record");
  });
});

describe("the measurement at birth on the page", () => {
  const baby = { name: "Noa", birth_date: "2026-11-01", details: { weight_at_birth_g: 3345, length_at_birth_cm: 50.8 } },
    logged = (data: Record<string, unknown>, at = "2026-11-01T03:00:00.000Z") => ({ id: at, kind: "growth", title: "Growth", body: "", child_id: "baby", occurred_at: at, data, revision: 1, created_at: at, updated_at: at }) as any;
  it("leads the growth section, in plain words", () => {
    const html = summaryHtml(page({ child: baby, atBirth: true }));
    expect(html).toContain("<h2>Growth</h2>");
    expect(html).toContain("<b>At birth.</b> 7 lb 6 oz, 20 in");
  });
  it("sits above what she logged, and stays when the page runs short", () => {
    const rows = Array.from({ length: 20 }, (_, at) => logged({ weight: 9, weight_unit: "lb" }, `2026-12-${String(at + 1).padStart(2, "0")}T03:00:00.000Z`)),
      html = summaryHtml(page({ child: baby, atBirth: true, logs: rows }), lastSummaryLevel);
    expect(html.indexOf("At birth.")).toBeLessThan(html.indexOf("9 lb"));
  });
  it("says only what she didn't also log that day", () => {
    expect(summaryHtml(page({ child: baby, atBirth: true, logs: [logged({ weight: 7.4, weight_unit: "lb" })] }))).toContain("<b>At birth.</b> 20 in");
    expect(summaryHtml(page({ child: baby, atBirth: true, logs: [logged({ weight: 7.4, weight_unit: "lb", length: 20, length_unit: "in" })] }))).not.toContain("At birth.");
  });
  it("uses the unit she logs in", () => {
    expect(summaryHtml(page({ child: baby, atBirth: true, logs: [logged({ weight: 5, weight_unit: "kg", length: 55, length_unit: "cm" }, "2026-12-01T03:00:00.000Z")] }))).toContain("<b>At birth.</b> 3.35 kg, 50.8 cm");
  });
  it("is left out of a questions-only page, and with no answers", () => {
    expect(summaryHtml(page({ child: baby }))).not.toContain("At birth.");
    expect(summaryHtml(page({ child: { name: "Noa", birth_date: "2026-11-01" }, atBirth: true }))).not.toContain("At birth.");
  });
  it("says it's on the page, on the screen before she shares it", () => {
    expect(atBirthWords(baby, [])).toBe("measurements at birth");
    expect(atBirthWords({ birth_date: "2026-11-01" }, [])).toBe("");
    expect(atBirthWords({ birth_date: "2026-11-01" }, [], undefined, [logged({ head: 13.5, head_unit: "in" })])).toBe("measurements at birth");
  });
  it("says what she corrected on the birth's Growth entry, head size too, and the details only for what it lacks (#978)", () => {
    // Setup said 7 lb 6 oz; she corrected the entry to 7 lb 12 oz. The page is for weeks later, without the birth day.
    const corrected = logged({ weight: 7.75, weight_unit: "lb", head: 13.75, head_unit: "in" }),
      html = summaryHtml(page({ child: baby, atBirth: true, birth: [corrected], logs: [logged({ weight: 9, weight_unit: "lb" }, "2026-12-01T03:00:00.000Z")] }));
    expect(html).toContain("<b>At birth.</b> 7 lb 12 oz, 20 in, head 13.75 in");
    expect(html).not.toContain("7 lb 6 oz");
    // When the birth day is in the page's dates, the entry is listed with the rest and isn't said twice.
    expect(summaryHtml(page({ child: baby, atBirth: true, birth: [corrected], logs: [corrected] }))).toContain("<b>At birth.</b> 20 in");
  });
  it("reads the birth day's Growth entry when the dates leave it out, and only then", async () => {
    const state = (records: BabyRecord[]) => ({ ...emptyState(), records, bootstrap: { active: true, children: [{ id: "baby" }] } as NonNullable<ReturnType<typeof emptyState>["bootstrap"]> });
    const entry = logged({ weight: 7.75, weight_unit: "lb" }), asked: Record<string, unknown>[] = [],
      records = vi.fn(async (filters: Record<string, unknown>) => { asked.push(filters); return { items: (filters.kinds as string[]).includes("growth") && filters.occurred_from === "2026-10-31T14:00:00.000Z" ? [entry] : [], total: 0, has_more: false }; });
    const later = await summaryEntries({ records } as never, state([]), "baby", "2026-12-01", "2026-12-07", "Pacific/Guam", undefined, undefined, undefined, "2026-11-01");
    const hidden = localEntries(state([{ ...entry, data: { ...entry.data, just_me: true } }]), "baby", "2026-12-01", "2026-12-07", "Pacific/Guam", undefined, undefined, undefined, "2026-11-01");
    expect(hidden.birth).toEqual([]);
    expect(later.birth.map((row) => row.id)).toEqual([entry.id]);
    expect(asked.filter((filters) => (filters.kinds as string[]).join() === "growth")).toEqual([{ kinds: ["growth"], child_id: "baby", occurred_from: "2026-10-31T14:00:00.000Z", occurred_to: "2026-11-01T14:00:00.000Z", limit: 100, offset: undefined }]);
    asked.length = 0;
    await summaryEntries({ records } as never, state([]), "baby", "2026-10-30", "2026-11-05", "Pacific/Guam", undefined, undefined, undefined, "2026-11-01");
    expect(asked.some((filters) => (filters.kinds as string[]).join() === "growth")).toBe(false);
    // On this phone, with no signal, from what it holds.
    expect(localEntries(state([entry]), "baby", "2026-12-01", "2026-12-07", "Pacific/Guam", undefined, undefined, undefined, "2026-11-01").birth).toHaveLength(1);
  });
});

describe("appointment summaries", () => {
  it("chooses a past visit's own week and clamps an upcoming visit to today", () => {
    expect(visitSummaryRange("2026-10-15T12:00:00Z", "2026-11-06", "Pacific/Guam")).toEqual({ from: "2026-10-08", to: "2026-10-15" });
    expect(visitSummaryRange("2026-12-15T12:00:00Z", "2026-11-06", "Pacific/Guam")).toEqual({ from: "2026-10-30", to: "2026-11-06" });
  });
  it("reads only this appointment's questions, including ones older than the dates", async () => {
    const mine = row("mine", "question", "2025-01-01T00:00:00Z", "For this visit", { data: { event_id: "visit" } }), other = row("other", "question", "2026-11-03T00:00:00Z", "Other", { data: { event_id: "elsewhere" } });
    const api = { records: vi.fn(async (filters: any) => ({ items: filters.kinds.includes("question") ? [mine, other] : [], has_more: false, total: 2 })) };
    const state = { ...emptyState(), records: [mine, other] };
    expect(localEntries(state, "baby", "2026-11-01", "2026-11-05", "UTC", "visit").questions.map((r) => r.id)).toEqual(["mine"]);
    const entries = await summaryEntries(api, state, "baby", "2026-11-01", "2026-11-05", "UTC", "visit");
    expect(entries.questions.map((r) => r.id)).toEqual(["mine"]);
    expect(api.records).toHaveBeenCalledWith(expect.objectContaining({ event_id: "visit" }));
  });
  it("names the visit on the exported page and escapes the parent's words", () => {
    expect(summaryHtml(page({ visitTitle: "Check <one>" }))).toContain("For Check &lt;one&gt;");
  });
});

it("offers an attached journal outside the totals dates once, still leaving selection to the screen", async () => {
  const note = row("late-note", "journal", "2026-11-06T00:00:00Z", "Written after the visit", { data: { event_id: "visit" } });
  const api = { records: vi.fn(async (filters: any) => ({ items: filters.kinds.includes("journal") ? [note] : [], has_more: false, total: 1 })) };
  const result = await summaryEntries(api, emptyState(), "baby", "2026-11-01", "2026-11-02", "UTC", "visit");
  expect(result.journal.map((r) => r.id)).toEqual(["late-note"]);
});

it("actually reads a visit-linked journal missing from the date window and phone cache", async () => {
  const late = row("late", "journal", "2026-11-10T00:00:00Z", "After the visit", { data: { event_id: "visit" } });
  const api = { records: vi.fn(async (f: any) => ({ items: f.event_id === "visit" && f.kinds.includes("journal") ? [late] : [], has_more: false, total: 1 })) };
  expect((await summaryEntries(api, emptyState(), "baby", "2026-11-01", "2026-11-02", "UTC", "visit")).journal.map((r) => r.id)).toEqual(["late"]);
});
it("offers a kept private journal on an upcoming visit day without requesting future log totals", async () => {
  const privateQuestion = row("private", "journal", "2026-12-15T01:00:00Z", "My private question", { data: { just_me: true } });
  const api = { records: vi.fn(async (f: any) => ({ items: f.kinds.includes("journal") && f.occurred_from === "2026-12-15T00:00:00.000Z" ? [privateQuestion] : [], has_more: false, total: 1 })) };
  const rows = await summaryEntries(api, emptyState(), "baby", "2026-11-01", "2026-11-07", "UTC", "visit", "visit", "2026-12-15");
  expect(rows.journal.map((r) => r.id)).toEqual(["private"]);
  const logs = api.records.mock.calls.find(([f]) => f.kinds.includes("feeding"))![0];
  expect(logs.occurred_to).toBe("2026-11-08T00:00:00.000Z");
});
it("uses an all-day appointment's event zone for the summary end date", () => {
  expect(visitSummaryRange("2026-11-14T14:00:00Z", "2026-12-01", "America/Los_Angeles", "Pacific/Guam", true)).toEqual({ from: "2026-11-08", to: "2026-11-15" });
});

it("labels PDF questions only when more than one baby's entries are in play", () => {
  const a = row("a", "question", "2026-11-01T00:00:00Z", "Mia question"), b = { ...a, id: "b", child_id: "noa", body: "Noa question" }, children = [{ id: "baby", name: "Mia" }, { id: "noa", name: "Noa" }];
  expect(summaryHtml(page({ children, questions: [a] }))).not.toMatch(/General:|For Mia:/);
  expect(summaryHtml(page({ children, questions: [a, b] }))).toContain("For Noa:");
});
it("does not present a future private journal's visit time as the time it was written", () => {
  const future = row("private", "journal", "2026-12-15T09:00:00Z", "Kept question", { data: { just_me: true } });
  expect(summaryHtml(page({ notes: [future] }))).not.toContain("7:00");
});

describe("health concerns and photos (#977)", () => {
  const photo = "11111111-2222-3333-4444-555555555555";
  const yellow = row("c1", "journal", "2026-11-03T05:30:00.000Z", "Eyes and chest", { title: "Looks yellow", data: { concern: true, attachment_ids: [photo] } }),
    rash = row("c2", "journal", "2026-11-04T01:00:00.000Z", "Small red dots on her cheek", { title: "Journal entry", data: { concern: true } }),
    photoOnly = row("c3", "journal", "2026-11-04T02:00:00.000Z", "", { title: "Journal entry", data: { concern: true, attachment_ids: [photo] } }),
    diary = row("j", "journal", "2026-11-03T06:00:00.000Z", "A quiet day"),
    poo = row("d", "diaper", "2026-11-03T07:00:00.000Z", "", { data: { type: "dirty", color: "yellow", attachment_ids: [photo] } }),
    plain = row("p", "diaper", "2026-11-03T08:00:00.000Z", "", { data: { type: "wet" } });
  it("gathers this baby's concerns on their own, apart from the journal she ticks", () => {
    const entries = localEntries({ ...emptyState(), records: [yellow, rash, photoOnly, diary, poo, plain, row("x", "journal", "2026-11-03T05:00:00.000Z", "Hers", { child_id: "sister", data: { concern: true } })] },
      "baby", "2026-11-03", "2026-11-05", "Pacific/Guam");
    expect(entries.concerns.map((item) => item.id)).toEqual(["c3", "c2", "c1"]);
    expect(entries.journal.map((item) => item.id)).toEqual(["j"]);
    // A diaper with a photo is worth a line even with no note. One without stays a count in the totals.
    expect(entries.logNotes.map((item) => item.id)).toEqual(["d"]);
  });
  it("lists each concern as a dated line of text, says where its photos are, and carries no image", () => {
    const html = summaryHtml(page({ concerns: [yellow, rash, photoOnly], notes: [poo] }));
    expect(html).toContain("<h2>Health concerns</h2>");
    expect(html).toContain("<li><b>Tue, Nov 3, 3:30 PM, Looks yellow.</b> Eyes and chest. Attachments in the app.</li>");
    expect(html).toContain("<li><b>Wed, Nov 4, 11:00 AM, Health concern.</b> Small red dots on her cheek</li>");
    expect(html).toContain("<li><b>Wed, Nov 4, 12:00 PM, Health concern.</b> Attachments in the app.</li>");
    expect(html).toMatch(/Diaper \(color: yellow\)\.<\/b> Photos in the app\./);
    expect(html).not.toMatch(/<img|data:image|background-image|url\(|https?:\/\/(?!www\.cdc)/i);
    expect(html).not.toContain(photo);
    expect(html.indexOf("Health concerns")).toBeGreaterThan(html.indexOf("Day by day"));
  });
  it("#1242: a bottle's photos are the parents' own and never reach the doctor, on the screen or in the PDF", () => {
    rememberAttachmentType(photo, "image/jpeg");
    const pictured = row("b1", "feeding", "2026-11-03T09:00:00.000Z", "", { data: { method: "bottle", amount: 90, unit: "ml", attachment_ids: [photo] } }),
      noted = row("b2", "feeding", "2026-11-03T10:00:00.000Z", "Spat up a little", { data: { method: "bottle", amount: 60, unit: "ml", attachment_ids: [photo] } });
    const entries = localEntries({ ...emptyState(), records: [pictured, noted, poo] }, "baby", "2026-11-03", "2026-11-05", "Pacific/Guam");
    // A photo alone doesn't make a bottle worth a line, as it does a diaper; her note still does.
    expect(entries.logNotes.map((item) => item.id)).toEqual(["b2", "d"]);
    // The screen's "1 photo" reads the same cleaned row.
    expect(photoWords(withoutVideos(noted, [{ mime_type: "image/jpeg" }]).row)).toBe("");
    expect(withoutVideos(noted, [{ mime_type: "image/jpeg" }]).waiting).toEqual([]);
    const html = summaryHtml(page({ notes: [noted, poo] }));
    expect(html).toMatch(/Spat up a little<\/li>/);
    expect(html).toMatch(/Diaper \(color: yellow\)\.<\/b> Photos in the app\./);
    expect(html.match(/in the app\./g)).toHaveLength(1);
    expect(html).not.toContain(photo);
    forgetAttachmentTypes();
  });
  it("D2: keeps a worry about herself off the baby's page, and on her own visit's, while her plain notes stay as they were", () => {
    const mine = row("me", "journal", "2026-11-04T03:00:00.000Z", "Headaches", { child_id: null, data: { concern: true } }),
      onVisit = row("mv", "journal", "2026-11-04T04:00:00.000Z", "Ask at the checkup", { child_id: null, data: { concern: true, event_id: "visit" } }),
      note = row("n", "journal", "2026-11-04T05:00:00.000Z", "Tired today", { child_id: null }),
      held = { ...emptyState(), records: [mine, onVisit, note, yellow] };
    const baby = localEntries(held, "baby", "2026-11-03", "2026-11-05", "Pacific/Guam");
    expect(baby.concerns.map((item) => item.id)).toEqual(["c1"]);
    expect(baby.journal.map((item) => item.id)).toEqual(["n"]);
    // Written on this visit, it's this visit's, whoever it was about.
    expect(localEntries(held, "baby", "2026-11-03", "2026-11-05", "Pacific/Guam", "visit").concerns.map((item) => item.id)).toEqual(["mv", "c1"]);
    expect(localEntries(held, null, "2026-11-03", "2026-11-05", "Pacific/Guam").concerns.map((item) => item.id)).toEqual(["mv", "me"]);
  });
  it("has no section when there are none", () => {
    expect(summaryHtml(page())).not.toContain("Health concerns");
  });
  it("finds a concern written on a visit, or on its day, the way her journal is found", () => {
    const onVisit = row("cv", "journal", "2026-10-01T05:00:00.000Z", "Ask about this", { title: "Looks yellow", data: { concern: true, event_id: "visit" } }),
      onDay = row("cd", "journal", "2026-11-10T01:00:00.000Z", "Same day", { title: "Rash", data: { concern: true } }),
      held = { ...emptyState(), records: [onVisit, onDay, yellow] };
    expect(localEntries(held, "baby", "2026-11-03", "2026-11-05", "Pacific/Guam", "visit").concerns.map((item) => item.id)).toEqual(["c1", "cv"]);
    expect(localEntries(held, "baby", "2026-11-03", "2026-11-05", "Pacific/Guam", undefined, undefined, "2026-11-10").concerns.map((item) => item.id)).toEqual(["cd", "c1"]);
    expect(localEntries(held, "baby", "2026-11-03", "2026-11-05", "Pacific/Guam").concerns.map((item) => item.id)).toEqual(["c1"]);
  });
  it("keeps a clinician's instruction labelled, and a sentence ends before its photos are named", () => {
    const told = row("ci", "journal", "2026-11-03T05:30:00.000Z", "Check the colour twice a day", { title: "Jaundice", data: { concern: true, provenance: "clinician_instruction", attachment_ids: [photo] } }),
      stops = row("cs", "journal", "2026-11-03T06:30:00.000Z", "Is it worse?", { title: "Rash", data: { concern: true, attachment_ids: [photo] } }),
      html = summaryHtml(page({ concerns: [told, stops] }));
    expect(html).toContain("Check the colour twice a day <i>Clinician instruction, labelled by the parent.</i> Attachments in the app.</li>");
    expect(html).toContain("Is it worse? Attachments in the app.</li>");
  });
  it("names a photo taken offline too, still waiting to upload (#977 round 2)", () => {
    const queuedPoo = row("dq", "diaper", "2026-11-03T09:00:00.000Z", "", { data: { type: "dirty" } }),
      file = { id: "f", uri: "file:///f.jpg", name: "f.jpg", mime_type: "image/jpeg" },
      state = { ...emptyState(), records: [queuedPoo], outbox: [{ id: "m", generation: 1, type: "save" as const, record: queuedPoo, files: [file] }] };
    expect(localEntries(state, "baby", "2026-11-03", "2026-11-05", "Pacific/Guam").logNotes.map((item) => item.id)).toEqual(["dq"]);
    const html = summaryHtml(page({ notes: [queuedPoo], concerns: [{ ...rash, data: { concern: true } }],
      waiting: { dq: [file], c2: [{ mime_type: "application/pdf" }] } }));
    expect(html).toContain("Diaper.</b> Photos in the app.</li>");
    expect(html).toContain("Small red dots on her cheek. Attachments in the app.</li>");
  });
  it("names photos for a diaper or any journal entry, as the screen does (#989), and not for a saved post", () => {
    const pictured = row("jp", "journal", "2026-11-03T06:00:00.000Z", "Park day", { data: { attachment_ids: [photo] } });
    expect(summaryHtml(page({ notes: [pictured] }))).toMatch(/Attachments in the app/);
    const post = row("sp", "source", "2026-11-03T06:00:00.000Z", "A post", { data: { attachment_ids: [photo] } });
    expect(summaryHtml(page({ notes: [post] }))).not.toMatch(/(Photos|Attachments) in the app/);
  });
  it("says Photos only for what's known to be images, and Attachments when a concern's items could be anything (#977)", () => {
    // A diaper takes photos only. A concern's saved items could be a PDF, which isn't a photo, so the page doesn't say so.
    expect(summaryHtml(page({ notes: [poo] }))).toContain("Photos in the app.");
    const onlyPdf = row("cp", "journal", "2026-11-03T07:30:00.000Z", "Lab letter", { title: "Bilirubin", data: { concern: true, attachment_ids: [photo] } });
    const html = summaryHtml(page({ concerns: [onlyPdf] }));
    expect(html).toContain("Lab letter. Attachments in the app.</li>");
    expect(html).not.toContain("Photos in the app");
  });
});

describe("child doctor summary hospital opt-in and privacy (#1112)", () => {
  const familyBootstrap = (role: "parent" | "caregiver" = "parent") => ({
    generation: 1,
    active: true,
    ai_available: false,
    personal_space_id: "me",
    spaces: [
      { id: "me", kind: "personal" as const, role: "parent" as const, generation: 1, access_version: 1 },
      { id: "fam", kind: "family" as const, role, generation: 1, access_version: 1 },
    ],
    children: [{ id: "baby", name: "Mia", revision: 1, due_date: "2026-12-10", space_id: "fam" }],
    profile: { display_name: "", timezone: "Pacific/Guam", ai_consent: false },
  });

  const sharedCheckIn = row("b-in", "journal", "2026-11-03T13:00:00Z", "Arrived at triage", {
    title: "Checked in", space_id: "fam", data: { birth_step: "checked_in" },
  });
  const sharedCheck = row("b-chk", "journal", "2026-11-03T13:05:00Z", "Exam note", {
    title: "Check", space_id: "fam",
    data: { birth_step: "check", check: { dilation_cm: 3, dilation_to_cm: 4, weight: 185, weight_unit: "lb" } },
  });
  const sharedSentHome = row("b-home", "journal", "2026-11-03T14:10:00Z", "", {
    title: "Sent home", space_id: "fam",
    data: { birth_step: "sent_home", sent_home: { reasons: ["not_dilated_enough"], instructions: "Return at 5-1-1" } },
  });
  const privateWater = row("b-water", "journal", "2026-11-03T13:30:00Z", "Private water detail", {
    title: "Water broke", space_id: "me", data: { birth_step: "other", water: { amount: "trickle" } },
  });
  const privateCheck = row("b-priv", "journal", "2026-11-03T13:45:00Z", "Private exam", {
    title: "Check", space_id: "me", data: { birth_step: "check", check: { dilation_cm: 5, weight: 186, weight_unit: "lb" } },
  });
  const justMeStep = row("b-justme", "journal", "2026-11-03T13:50:00Z", "Just me exam", {
    title: "Check", space_id: "fam", data: { birth_step: "check", just_me: true, check: { dilation_cm: 6 } },
  });
  const ordinaryNote = row("ord-1", "journal", "2026-11-03T15:00:00Z", "Baby slept well after walk", {
    title: "Afternoon note", space_id: "fam",
  });

  it("excludes all birth entries from Your journal and Health concerns, online and offline, while preserving ordinary notes", async () => {
    const birthConcern = row("b-conc", "journal", "2026-11-03T13:15:00Z", "Birth concern", {
      title: "Birth step concern", space_id: "fam", data: { birth_step: "labor", concern: true },
    });
    const all = [sharedCheckIn, sharedCheck, sharedSentHome, privateWater, privateCheck, justMeStep, birthConcern, ordinaryNote];
    const state = { ...emptyState(), bootstrap: familyBootstrap("parent"), records: all };

    const offline = localEntries(state, "baby", "2026-11-03", "2026-11-05", "Pacific/Guam");
    expect(offline.journal.map((item) => item.id)).toEqual(["ord-1"]);
    expect(offline.concerns).toEqual([]);
    expect(offline.hospitalSteps.map((item) => item.id)).toEqual(["b-in", "b-chk", "b-conc", "b-home"]);

    const api = { records: vi.fn(async (filters: { kinds: string[] }) => {
      const items = all.filter((item) => filters.kinds.includes(item.kind));
      return { items, total: items.length, has_more: false };
    }) };
    const online = await summaryEntries(api as never, state, "baby", "2026-11-03", "2026-11-05", "Pacific/Guam");
    expect(online.journal.map((item) => item.id)).toEqual(["ord-1"]);
    expect(online.concerns).toEqual([]);
    expect(online.hospitalSteps.map((item) => item.id)).toEqual(["b-in", "b-chk", "b-conc", "b-home"]);

    expect(isBirthEntry(sharedCheck)).toBe(true);
    expect(isBirthEntry(privateWater)).toBe(true);
    expect(isBirthEntry(ordinaryNote)).toBe(false);
    for (const water of [false, 0, "  ", {}]) {
      expect(isBirthEntry({ kind: "journal", data: { water } as BabyRecord["data"] })).toBe(true);
    }
  });

  it("excludes private birth entries, maternal weight, and caregiver access from selectable hospital lines and HTML", () => {
    const all = [sharedCheckIn, sharedCheck, sharedSentHome, privateWater, privateCheck, justMeStep];
    const parentLines = selectableHospitalLines(all, { name: "Mia", due_date: "2026-12-10" }, "Pacific/Guam", familyBootstrap("parent"));
    expect(parentLines.map((line) => line.text)).toEqual([
      "Last check: 3–4 cm at 11:05 PM",
      "Hospital visit 1: checked in 11:00 PM, 3–4 cm, sent home Wed 12:10 AM (not dilated enough). What they said to do: Return at 5-1-1",
    ]);
    for (const line of parentLines) {
      expect(line.text).not.toContain("185");
      expect(line.text).not.toContain("186");
      expect(line.text).not.toContain("5 cm");
      expect(line.text).not.toContain("6 cm");
      expect(line.text).not.toContain("Water");
    }

    // Caregivers never receive hospital lines.
    expect(selectableHospitalLines(all, { name: "Mia", due_date: "2026-12-10" }, "Pacific/Guam", familyBootstrap("caregiver"))).toEqual([]);
    const caregiverState = { ...emptyState(), bootstrap: familyBootstrap("caregiver"), records: all };
    expect(localEntries(caregiverState, "baby", "2026-11-03", "2026-11-05", "Pacific/Guam").hospitalSteps).toEqual([]);

    // Without explicit selections no hospital section can appear.
    const withoutOptIn = summaryHtml(page({ notes: [sharedCheck, ordinaryNote] }));
    expect(withoutOptIn).not.toContain("Hospital visits &amp; checks");
    expect(withoutOptIn).not.toContain("3–4 cm");
    expect(withoutOptIn).not.toContain("Exam note");
    expect(withoutOptIn).not.toContain("185");
    expect(withoutOptIn).toContain("Baby slept well after walk");

    // Selecting only one hospital line renders only that line and never maternal weight.
    const oneLine = summaryHtml(page({ hospitalLines: [parentLines[0]] }));
    expect(oneLine).toContain("<h2>Hospital visits &amp; checks</h2>");
    expect(oneLine).toContain("Last check: 3–4 cm at 11:05 PM");
    expect(oneLine).not.toContain("Return at 5-1-1");
    expect(oneLine).not.toContain("185");
  });

  it("excludes videos from summary entries, HTML, and preview while keeping non-video photos", () => {
    try {
      const videoId = "22222222-3333-4444-5555-666666666666";
      const photoId = "33333333-4444-5555-6666-777777777777";
      rememberAttachmentType(videoId, "video/mp4");
      rememberAttachmentType(photoId, "image/jpeg");

      const videoDiaper = row("d-vid", "diaper", "2026-11-03T08:00:00.000Z", "", { data: { type: "dirty", attachment_ids: [videoId] } });
      const queuedVideoDiaper = row("d-qvid", "diaper", "2026-11-03T09:00:00.000Z", "", { data: { type: "dirty" } });
      const videoFile = { id: "vf", uri: "file:///clip.mov", name: "clip.mov", mime_type: "video/quicktime" };
      const state = {
        ...emptyState(),
        records: [videoDiaper, queuedVideoDiaper],
        outbox: [{ id: "m1", generation: 1, type: "save" as const, record: queuedVideoDiaper, files: [videoFile] }],
      };
      expect(localEntries(state, "baby", "2026-11-03", "2026-11-05", "Pacific/Guam").logNotes).toEqual([]);

      const videoOnlyConcern = row("c-vid", "journal", "2026-11-03T10:00:00.000Z", "Cough clip", {
        title: "Cough", data: { concern: true, attachment_ids: [videoId] },
      });
      const mixedConcern = row("c-mix", "journal", "2026-11-03T10:30:00.000Z", "Rash check", {
        title: "Rash", data: { concern: true, attachment_ids: [videoId, photoId] },
      });
      const html = summaryHtml(page({
        concerns: [videoOnlyConcern, mixedConcern],
        waiting: { "c-vid": [videoFile], "c-mix": [videoFile] },
      }));
      expect(html).toContain("Health concern.</b> Cough clip</li>");
      expect(html).not.toContain("Cough clip. Attachments in the app.");
      expect(html).not.toContain("Cough clip. Photos in the app.");
      expect(html).toContain("Health concern.</b> Rash check. Photos in the app.</li>");
      expect(html).not.toMatch(/<video|video\/|clip\.mov/i);

      const preview = summaryPreview(page({
        concerns: [videoOnlyConcern, mixedConcern],
        waiting: { "c-vid": [videoFile], "c-mix": [videoFile] },
      }));
      const concernSection = preview.sections.find((sec) => sec.title === "Health concerns")!;
      expect(concernSection.lines[0]).toContain("Cough clip");
      expect(concernSection.lines[0]).not.toContain("in the app");
      expect(concernSection.lines[1]).toContain("Rash check. Photos in the app.");
    } finally {
      forgetAttachmentTypes();
    }
  });

  it("builds an exact preview matching HTML output, including doctor, selected hospital lines, and offline partial notice", () => {
    const selectedLine = { id: "latest", text: "Last check: 3–4 cm at 11:05 PM", kind: "latest_check" as const };
    const summary = page({
      stats: null,
      questions: [row("q1", "question", "2026-11-03T00:00:00Z", "Check jaundice?", { title: "Jaundice" })],
      notes: [ordinaryNote, sharedCheck],
      hospitalLines: [selectedLine],
      partial: true,
    });
    const preview = summaryPreview(summary, { name: "Dr. Kim", phone: "555-0100" });
    expect(preview.heading).toBe("Mia: questions and notes");
    expect(preview.meta).toContain("For Dr. Kim · 555-0100");
    expect(preview.meta).toContain("Care totals aren’t on this page.");
    expect(preview.meta).toContain("Built from this phone only. Earlier synced entries may be missing while offline or still loading.");
    expect(preview.sections.map((sec) => sec.title)).toEqual(["Hospital visits & checks", "Questions for the doctor", "Notes"]);
    expect(preview.sections[0].lines).toEqual(["Last check: 3–4 cm at 11:05 PM"]);
    expect(preview.sections[2].lines.join("\n")).toContain("Baby slept well after walk");
    expect(preview.sections[2].lines.join("\n")).not.toContain("Exam note");

    const html = summaryHtml(summary);
    expect(html).toContain("Built from this phone only. Earlier synced entries may be missing while offline or still loading.");
    expect(html).toContain("Last check: 3–4 cm at 11:05 PM");
    expect(html).not.toContain("Exam note");
  });

  it("keeps personal-space steps private even without a family, and fails closed on unknown or inactive access (L18)", () => {
    const soloPersonalBootstrap = {
      generation: 1,
      active: true,
      ai_available: false,
      personal_space_id: "me",
      spaces: [{ id: "me", kind: "personal" as const, role: "parent" as const, generation: 1, access_version: 1 }],
      children: [{ id: "baby", name: "Mia", revision: 1, due_date: "2026-12-10", space_id: "me" }],
      profile: { display_name: "", timezone: "Pacific/Guam", ai_consent: false },
    };
    const personalCheck = row("p-chk", "journal", "2026-11-03T13:05:00Z", "", {
      title: "Check", space_id: "me", data: { birth_step: "check", check: { dilation_cm: 4 } },
    });
    const unspacedCheck = row("u-chk", "journal", "2026-11-03T13:10:00Z", "", {
      title: "Check", data: { birth_step: "check", check: { dilation_cm: 2 } },
    });
    expect(isPrivateBirthEntry(personalCheck, soloPersonalBootstrap)).toBe(true);
    expect(isPrivateBirthEntry(unspacedCheck, soloPersonalBootstrap)).toBe(true);
    expect(selectableHospitalLines([personalCheck, unspacedCheck], { name: "Mia" }, "Pacific/Guam", soloPersonalBootstrap)).toEqual([]);

    // Unknown or inactive access fails closed.
    expect(isPrivateBirthEntry(sharedCheck, undefined)).toBe(true);
    expect(isPrivateBirthEntry(sharedCheck, null)).toBe(true);
    expect(isPrivateBirthEntry(sharedCheck, { active: false, spaces: familyBootstrap("parent").spaces })).toBe(true);
    expect(isPrivateBirthEntry(sharedCheck, { active: true, spaces: [] })).toBe(true);
    // Row with space_id when bootstrap has no spaces fails closed.
    expect(isPrivateBirthEntry(sharedCheck, { active: true })).toBe(true);
    expect(selectableHospitalLines([sharedCheck], { name: "Mia" }, "Pacific/Guam", undefined)).toEqual([]);
    expect(selectableHospitalLines([sharedCheck], { name: "Mia" }, "Pacific/Guam", { active: false })).toEqual([]);
    expect(localEntries({ ...emptyState(), records: [sharedCheck] }, "baby", "2026-11-03", "2026-11-05", "Pacific/Guam").hospitalSteps).toEqual([]);
  });

  it("binds selectable hospital line IDs to source records and rendered text so reorders or edits never inherit ticks", () => {
    const firstVisit = [sharedCheckIn, sharedCheck, sharedSentHome];
    const before = selectableHospitalLines(firstVisit, { name: "Mia" }, "Pacific/Guam", familyBootstrap("parent"));
    // Adding an earlier visit reorders visits so the previous Visit 1 becomes Visit 2.
    const earlierIn = row("b-early-in", "journal", "2026-11-03T10:00:00Z", "", { title: "Checked in", space_id: "fam", data: { birth_step: "checked_in" } });
    const earlierOut = row("b-early-out", "journal", "2026-11-03T11:00:00Z", "", { title: "Sent home", space_id: "fam", data: { birth_step: "sent_home", sent_home: { reasons: ["contractions_slowed"] } } });
    const afterReorder = selectableHospitalLines([earlierIn, earlierOut, ...firstVisit], { name: "Mia" }, "Pacific/Guam", familyBootstrap("parent"));
    expect(afterReorder.map((line) => line.id)).not.toContain(before[1].id);

    // Replacing latest check or editing its dilation changes its ID.
    const editedCheck: BabyRecord = { ...sharedCheck, data: { birth_step: "check", check: { dilation_cm: 4, dilation_to_cm: 5 } } };
    const afterEdit = selectableHospitalLines([sharedCheckIn, editedCheck, sharedSentHome], { name: "Mia" }, "Pacific/Guam", familyBootstrap("parent"));
    expect(afterEdit[0].id).not.toBe(before[0].id);
  });

  it("keeps HTML and preview in exact parity at shortened truncation levels including doctor", () => {
    const longNotes = Array.from({ length: 6 }, (_, i) =>
      row(`n-${i}`, "journal", `2026-11-03T1${i}:00:00Z`, `Long note ${i} ${"word ".repeat(30)}`, { title: `Note ${i}` }),
    );
    const summary = page({ stats: null, notes: longNotes });
    const doctor = { name: "Dr. Patel", phone: "671-555-0199" };
    const html = withDoctor(summaryHtml(summary, lastSummaryLevel), doctor);
    const preview = summaryPreview(summary, doctor, lastSummaryLevel);
    expect(preview.meta[0]).toBe("For Dr. Patel · 671-555-0199");
    expect(html).toContain("<p>For Dr. Patel · 671-555-0199</p>");
    const notesSection = preview.sections.find((sec) => sec.title === "Notes")!;
    // At lastSummaryLevel, limit.notes is 2 so 4 more entries are left off in BOTH HTML and preview.
    expect(notesSection.lines).toHaveLength(3);
    expect(notesSection.lines[2]).toBe("4 more entries not on this page.");
    expect(html).toContain("4 more entries not on this page.");
    expect(notesSection.lines[0]).toContain("…");
    expect(html).toContain("…");
  });
});

it("reads the recorded Guam day and linked checkup logs without expanding Los Angeles care totals", async () => {
  const question = row("question", "question", "2027-03-09T16:30:00Z", "Ask", { data: { just_me: true } });
  const note = row("note", "journal", question.occurred_at, "Private", { data: { just_me: true } });
  // VisitShots uses the midpoint of the overlapping Guam and LA dates.
  const shot = row("shot", "custom", "2027-03-10T11:00:00Z", "", { data: { label: "Shot", event_id: "visit" } });
  const corrected = { ...shot, id: "corrected", occurred_at: "2027-03-22T19:00:00Z" };
  // March 10 in LA but already March 11 at the clinic, even at profile noon.
  const noon = { ...shot, id: "noon", occurred_at: "2027-03-10T20:00:00Z" };
  const evening = { ...shot, id: "evening", occurred_at: "2027-03-11T02:00:00Z" };
  const sibling = { ...shot, id: "other", child_id: "other" };
  const unrelated = { ...shot, id: "different", data: { ...shot.data, event_id: "second" } };
  const api = { records: vi.fn(async (f: any) => ({
    items: f.event_id === "visit" && f.kinds.includes("custom") ? [shot, sibling, corrected, noon, evening] :
      f.occurred_from === "2027-03-09T14:00:00.000Z" && f.occurred_to === "2027-03-10T14:00:00.000Z" ? [question, note] : [],
    has_more: false, total: 2,
  })) };
  const args = ["baby", "2027-03-02", "2027-03-09", "America/Los_Angeles", "visit", "visit", "2027-03-10", null, "Pacific/Guam"] as const;
  const cached = { ...emptyState(), records: [question, note, shot, sibling, unrelated, corrected, noon, evening] };
  const phone = localEntries(cached, ...args);
  const oneDay = ["baby", "2027-03-09", "2027-03-09", "America/Los_Angeles", "visit", "visit", "2027-03-10", null, "Pacific/Guam"] as const;
  expect(localEntries(cached, "baby", "2027-03-01", "2027-03-08", "America/Los_Angeles", "visit", "visit", "2027-03-10", null, "Pacific/Guam").logs).toEqual([]);
  const server = await summaryEntries(api, emptyState(), ...args);
  for (const result of [phone, server, localEntries(cached, ...oneDay), await summaryEntries(api, emptyState(), ...oneDay)]) {
    expect(result.questions.map(one => one.id)).toEqual(["question"]);
    expect(result.journal.map(one => one.id)).toEqual(["note"]);
    expect(result.logs.map(one => one.id)).toEqual(["shot"]);
  }
  expect(api.records.mock.calls.find(([f]) => f.kinds.includes("feeding"))![0].occurred_to).toBe("2027-03-10T08:00:00.000Z");
});

it("respects an edited LA date even when it still falls on the Guam clinic day", async () => {
  const shot = row("edited", "custom", "2027-03-09T20:00:00Z", "", {
    data: { label: "Shot", event_id: "visit", visit_time_edited: true },
  });
  const api = { records: vi.fn(async () => ({ items: [shot], has_more: false, total: 1 })) };
  for (const day of ["2027-03-09", "2027-03-10"]) {
    const args = ["baby", day, day, "America/Los_Angeles", "visit", "visit", "2027-03-10", null, "Pacific/Guam"] as const;
    for (const result of [localEntries({ ...emptyState(), records: [shot] }, ...args), await summaryEntries(api, emptyState(), ...args)]) {
      expect(result.logs.map(one => one.id)).toEqual(day === "2027-03-09" ? ["edited"] : []);
    }
  }
});

it.each([
  ["Pacific/Honolulu", "Pacific/Kiritimati", "2027-03-09T22:00:00Z", "2027-03-09"],
  ["Pacific/Honolulu", "Pacific/Kiritimati", "2027-03-09T22:00:00Z", "2027-03-10"],
  ["Pacific/Kiritimati", "Pacific/Honolulu", "2027-03-10T22:00:00Z", "2027-03-10"],
])("keeps linked checkup records across the date line (%s, %s, %s, %s)", async (profile, clinic, at, day) => {
  const shot = row("shot", "custom", at, "", { data: { label: "Shot", event_id: "visit" } });
  const weight = row("weight", "growth", at, "", { data: { weight: 7, event_id: "visit" } });
  const records = [shot, weight];
  const api = { records: vi.fn(async () => ({ items: records, has_more: false, total: 2 })) };
  const args = ["baby", day, day, profile, "visit", "visit", "2027-03-10", null, clinic] as const;
  for (const result of [localEntries({ ...emptyState(), records }, ...args), await summaryEntries(api, emptyState(), ...args)]) {
    expect(result.logs.map(one => one.id).sort()).toEqual(["shot", "weight"]);
  }
});

it.each([
  ["Pacific/Honolulu", "Pacific/Kiritimati", "2027-03-09T22:00:00Z", "March 9"],
  ["Pacific/Kiritimati", "Pacific/Honolulu", "2027-03-10T22:00:00Z", "March 11"],
])("uses clinic dates for standalone summaries in %s", async (profile, timezone, at, adjacent) => {
  const records = [
    row("visit", "event", at, "", { data: { completed_test: true, timezone } }),
    row("shot", "custom", at, "", { title: "Example", data: { label: "Shot", event_id: "visit" } }),
    row("other", "custom", at, "", { title: "Example", data: { label: "Shot" } }),
  ];
  const api = { records: vi.fn(async (f: any) => ({ items: records.filter(r => f.kinds.includes(r.kind) &&
    Date.parse(r.occurred_at) >= Date.parse(f.occurred_from) && Date.parse(r.occurred_at) < Date.parse(f.occurred_to)), has_more: false, total: 3 })) };
  for (const narrow of [true, false]) {
    const args = ["baby", narrow ? "2027-03-10" : "2027-03-09", narrow ? "2027-03-10" : "2027-03-11", profile] as const;
    for (const { logs } of [localEntries({ ...emptyState(), records }, ...args), await summaryEntries(api, emptyState(), ...args)]) {
      expect(logs).toHaveLength(narrow ? 1 : 2);
      const html = summaryHtml(page({ timezone: profile, logs }));
      expect(html).toContain("Example</b> March 10, 2027");
      if (!narrow) expect(html).toContain("Example</b> " + adjacent + ", 2027");
    }
  }
});

it.each(["2027-03-10T22:00:00Z", "2027-03-23T22:00:00Z"])("ignores the old clinic date after the checkup moves to %s", async at => {
  const visit = row("visit", "event", at, "", { data: { completed_test: true, timezone: "Pacific/Kiritimati" } });
  const shot = row("shot", "custom", "2027-03-09T22:00:00Z", "", { title: "Example", data: { label: "Shot", event_id: "visit" } });
  const api = { record: vi.fn(async () => visit), records: vi.fn(async (f: any) => ({
    items: f.kinds.includes("event") && at < f.occurred_to ? [visit, shot] : f.kinds.includes("custom") ? [shot] : [],
    has_more: false, total: 2,
  })) };
  const timezone = "Pacific/Honolulu";
  for (const day of ["2027-03-09", "2027-03-10"]) {
    const args = ["baby", day, day, timezone, "visit", "visit", "2027-03-10", null, "Pacific/Kiritimati"] as const;
    for (const { logs } of [localEntries({ ...emptyState(), records: [visit, shot] }, ...args), await summaryEntries(api, emptyState(), ...args)]) {
      expect(logs).toHaveLength(day === "2027-03-09" ? 1 : 0);
      if (logs.length) expect(summaryHtml(page({ timezone, logs }))).toContain("Example</b> March 9, 2027");
    }
  }
});

it("refuses a standalone export when the wider read loses a shot from the date query", async () => {
  const shot = row("shot", "custom", "2027-03-09T22:00:00Z", "", { data: { label: "Shot", event_id: "visit" } });
  const api = { records: vi.fn(async (f: any) => ({
    items: f.kinds.includes("feeding") ? [shot] : [], total: 0, has_more: false,
  })) };
  await expect(summaryEntries(api, emptyState(), "baby", "2027-03-09", "2027-03-09", "Pacific/Honolulu"))
    .rejects.toThrow("Records changed");
});

describe("a born child's own page (#1208)", () => {
  const at = "2026-11-03T02:00:00.000Z", zone = "Pacific/Guam";
  const spaces = [{ id: "me", kind: "personal" as const, role: "parent" as const, generation: 1, access_version: 1 },
    { id: "fam", kind: "family" as const, role: "parent" as const, generation: 1, access_version: 1 }];
  const family = (children: { id: string; birth_date?: string; due_date?: string }[]) => ({ ...emptyState().bootstrap, generation: 1, active: true, personal_space_id: "me", spaces,
    children: children.map((one) => ({ name: one.id, revision: 1, space_id: "fam", ...one })), profile: { display_name: "", timezone: zone, ai_consent: false } }) as any;
  const of = (id: string, kind: BabyRecord["kind"], child: string | null, data: Record<string, unknown> = {}, space = "fam") =>
    row(id, kind, at, `${id} words`, { child_id: child, space_id: space, data });
  const visit = of("visit", "event", "baby", { completed_test: true, timezone: zone });
  const records = [
    visit,
    of("q-own", "question", "baby", { event_id: "visit" }), of("q-sib", "question", "sister", { event_id: "visit" }),
    of("q-none", "question", null, { event_id: "visit" }), of("q-mine", "question", "baby", { event_id: "visit", just_me: true }),
    of("j-own", "journal", "baby"), of("j-personal", "journal", "baby", {}, "me"), of("j-none", "journal", null, { event_id: "visit" }), of("j-sib", "journal", "sister", { event_id: "visit" }),
    of("c-own", "journal", "baby", { concern: true }), of("c-none", "journal", null, { concern: true, event_id: "visit" }), of("c-sib", "journal", "sister", { concern: true, event_id: "visit" }),
    of("bp", "custom", null, { label: "Blood pressure" }, "me"),
    of("shot-own", "custom", "baby", { label: "Shot", event_id: "visit" }), of("shot-sib", "custom", "sister", { label: "Shot", event_id: "visit" }),
    of("growth-none", "growth", null, { event_id: "visit", weight: 9 }),
    of("labor", "journal", "baby", { birth_step: "check", check: { dilation_cm: 3 } }),
    of("feed-own", "feeding", "baby"), of("feed-sib", "feeding", "sister"), of("feed-none", "feeding", null),
  ];
  const api = (items: BabyRecord[]) => ({ records: vi.fn(async (filters: any) => {
    const list = items.filter((item) => filters.kinds.includes(item.kind) && (filters.event_id ? item.data.event_id === filters.event_id
      : (!filters.child_id || item.child_id === filters.child_id || (filters.include_general && !item.child_id))));
    return { items: list, total: list.length, has_more: false };
  }) });
  const ids = (found: ReturnType<typeof localEntries>) => Object.fromEntries((["questions", "journal", "concerns", "logs", "logNotes", "her", "hospitalSteps"] as const)
    .map((key) => [key, found[key].map((item) => item.id).sort()]));
  const own = { questions: ["q-own"], journal: ["j-own"], concerns: ["c-own"], logs: ["shot-own"], logNotes: ["feed-own"], her: [], hospitalSteps: [] };

  it.each([
    ["two siblings", [{ id: "baby", birth_date: "2026-10-10" }, { id: "sister", birth_date: "2023-05-01" }]],
    ["one child", [{ id: "baby", birth_date: "2026-10-10" }]],
  ])("holds only this child's shared entries, cached and from the server, even on the same visit and day: %s", async (_, children) => {
    const state = { ...emptyState(), bootstrap: family(children), records };
    expect(ids(localEntries(state, "baby", "2026-11-01", "2026-11-05", zone, "visit", "visit", "2026-11-03", "2026-10-10"))).toEqual(own);
    const server = await summaryEntries(api(records) as never, { ...state, records: [] }, "baby", "2026-11-01", "2026-11-05", zone, "visit", "visit", "2026-11-03", "2026-10-10");
    expect(ids(server)).toEqual(own);
    // Clinic-only: the checkup's own linked logs, never a sibling's or an unassigned one on the same checkup.
    const clinic = await summaryEntries(api(records) as never, { ...state, records: [] }, "baby", "2026-11-01", "2026-11-05", zone, "visit", "visit", "2026-11-03", "2026-10-10", zone);
    expect(clinic.logs.map((item) => item.id)).toEqual(["shot-own"]);
  });
  it("keeps undated profiles separate from pregnancy and requires a current space", () => {
    const bootstrap = family([{ id: "baby" }]);
    const state = { ...emptyState(), bootstrap, records };
    expect(ids(localEntries(state, "baby", "2026-11-01", "2026-11-05", zone, "visit", "visit", "2026-11-03"))).toEqual(own);
    const mixed = { ...bootstrap, children: bootstrap.children.map((one: import("./models").Child) => ({ ...one, space_id: "me" })) };
    expect(isPrivateEntry(of("x", "question", "baby", {}, "me"), "baby", mixed)).toBe(true);
    expect(isPrivateEntry(of("x", "journal", "baby"), "baby", { ...bootstrap, spaces: [] })).toBe(true);
  });
  it("keeps a queued private entry off too, before it syncs", async () => {
    const outbox: Mutation[] = [{ id: "m", generation: 1, type: "save", files: [], record: of("q-queued", "question", "baby", { just_me: true }) }];
    const state = { ...emptyState(), bootstrap: family([{ id: "baby", birth_date: "2026-10-10" }]), outbox };
    const found = await summaryEntries(api([]) as never, state, "baby", "2026-11-01", "2026-11-05", zone, undefined, undefined, undefined, "2026-10-10");
    expect(found.questions).toEqual([]);
  });
  it("needs no family to tell private apart, and fails closed when access is unknown or gone", () => {
    const solo = { ...emptyState(), bootstrap: { ...family([{ id: "baby", birth_date: "2026-10-10" }]), spaces: undefined, personal_space_id: undefined },
      records: [of("j-solo", "journal", "baby", {}, undefined as never), of("j-kept", "journal", "baby", { just_me: true }, undefined as never)] };
    expect(localEntries(solo, "baby", "2026-11-01", "2026-11-05", zone, undefined, undefined, undefined, "2026-10-10").journal.map((item) => item.id)).toEqual(["j-solo"]);
    expect(localEntries({ ...solo, bootstrap: { ...solo.bootstrap, active: false } }, "baby", "2026-11-01", "2026-11-05", zone, undefined, undefined, undefined, "2026-10-10").journal).toEqual([]);
    expect(isPrivateEntry(of("x", "journal", "baby"), "removed", family([{ id: "baby" }]))).toBe(true);
  });
  it("leaves her expecting page as hers: her logs and entries with no child, never a sibling's", () => {
    const state = { ...emptyState(), bootstrap: family([{ id: "bump", due_date: "2027-01-10" }, { id: "sister", birth_date: "2023-05-01" }]),
      records: [...records, of("q-bump", "question", "bump"), of("visit", "event", "bump", { completed_test: true, timezone: zone })] };
    const found = localEntries(state, "bump", "2026-11-01", "2026-11-05", zone, "visit", "visit", "2026-11-03");
    expect(found.questions.map((item) => item.id).sort()).toEqual(["q-none"]);
    expect(found.her.map((item) => item.id)).toEqual(["bp"]);
    expect(found.journal.map((item) => item.id)).toEqual(["j-none"]);
    expect(found.concerns.map((item) => item.id)).toEqual(["c-none"]);
    const mine = localEntries(state, null, "2026-11-01", "2026-11-05", zone);
    expect(mine.her.map((item) => item.id)).toEqual(["bp"]);
    expect([...mine.questions, ...mine.journal, ...mine.concerns].some((item) => item.child_id)).toBe(false);
  });
  it("puts nothing of a sibling's, unassigned or hers in the preview or PDF, whatever the screen passes", () => {
    const leak = { questions: [of("q-own", "question", "baby"), of("q-sib", "question", "sister"), of("q-none", "question", null)],
      notes: [of("j-own", "journal", "baby"), of("j-none", "journal", null)], concerns: [of("c-sib", "journal", "sister", { concern: true })],
      logs: [of("shot-sib", "custom", "sister", { label: "Shot" })], her: [of("bp", "custom", null, { label: "Blood pressure" })],
      hospitalLines: [{ id: "h", text: "Last check: 3 cm", kind: "latest_check" as const }],
      children: [{ id: "baby", name: "Mia" }, { id: "sister", name: "Noa" }] };
    const child = { id: "baby", name: "Mia", birth_date: "2026-10-10" };
    const html = summaryHtml(page({ child, ...leak })), shown = JSON.stringify(summaryPreview(page({ child, ...leak })));
    for (const text of [html, shown]) {
      expect(text).toContain("q-own words");
      expect(text).toContain("j-own words");
      expect(text).not.toMatch(/q-sib|q-none|j-none|c-sib|shot-sib|Blood pressure|Last check|Noa|General:/);
    }
    // Her own page keeps them.
    expect(summaryHtml(page({ child: null, stats: null, her: leak.her, questions: [leak.questions[2]], notes: [] }))).toMatch(/Blood pressure[\s\S]*q-none words/);
  });
});

it("includes spit-up counts and selected-day flags without listing a sibling's event", () => {
  const flagged = row("flag", "spit_up", "2026-11-03T11:32:00Z", "", { data: { type: "vomit", size: "most", bile: true } });
  const rows = [flagged, { ...flagged, id: "sibling", child_id: "sibling" }, { ...flagged, id: "later", occurred_at: "2026-11-06T11:32:00Z" }];
  const { logNotes } = localEntries({ ...emptyState(), records: rows }, "baby", "2026-11-03", "2026-11-05", "Pacific/Guam");
  expect(logNotes.map(entry => entry.id)).toEqual(["flag"]);
  const spit_ups = { count: 2, vomits: 1, most: 1, flagged: 1 };
  const stats = { ...answer([day("2026-11-03", false, { spit_ups })]), spit_ups };
  const html = summaryHtml(page({ child: { name: "Juniper" }, stats, notes: logNotes }));
  expect(html).toContain("1 spit-up · 1 vomit · 1 most of a feed");
  expect(html).toContain("9:32 PM, Vomit · Green or yellow");
  expect(html).toContain("<td>1 spit-up · 1 vomit · 1 most of a feed · 1 with blood or green/yellow</td>");
});

it("counts a bottle finished over two feeds once, and feeds from a bottle for an API that can't say", () => {
  const said = (changes: object) => { const stats = answer([day("2026-11-03")]); Object.assign(stats.feeding, { count: 2, bottle_count: 2, bottle_ml: 60, ...changes }); return summaryHtml(page({ stats })); };
  expect(said({ bottles: 1 })).toContain("1 bottle: 60 mL");
  expect(said({})).toContain("2 bottles: 60 mL");
});

import { afterEach, describe, expect, it, vi } from "vitest";
import { ageBand, ageBands, ageGuide, agePage, feverLine, guideLine, guideVisible, sourceName, type GuideLine, type GuideTopic } from "./age-guide";
import { babyAge } from "./care-glance";
import { olderChild } from "./child-home";
import { babyFeverCallLine } from "./medical-wording";
import { milestones } from "./milestones";

afterEach(() => vi.unstubAllGlobals());
const at = (y: number, m: number, d: number) => new Date(y, m - 1, d, 15);
const band = (birth: string, now: Date, timeZone?: string) => ageBand(birth, now, timeZone)?.id;
const topics = ageGuide.topics;
const stored = ageBands.flatMap((one) => topics.flatMap((topic) => (one.topics[topic] ?? []).map((line) => ({ band: one, topic, line }))));
const shown: GuideLine[] = [ageGuide.emergency, ...ageBands.map((one) => one.card), ...stored.map(({ line }) => guideLine(line))];

describe("bands as bundled", () => {
  it("covers each age in the plan, in order, with the days and months they start", () => {
    expect(ageBands.map((one) => [one.id, one.starts])).toEqual([
      ["days-1-3", { days: 0 }], ["days-4-7", { days: 3 }], ["week-2", { days: 7 }], ["weeks-3-4", { days: 14 }],
      ...[1, 2, 3, 4, 6, 9, 12, 15, 18, 24, 30].map((months) => [`month-${months}`, { months }]),
      ["year-3", { months: 36 }], ["year-4", { months: 48 }], ["year-5", { months: 60 }], ["school-age", { months: 72 }],
    ]);
  });
  it("is approved for the family build, keeps its read date, and holds an unapproved batch in release and development", () => {
    expect(ageGuide.approved).toBe(true);
    expect(ageGuide.read_on).toBe("2026-12-26");
    expect(guideVisible()).toBe(true);
    vi.stubGlobal("__DEV__", false);
    expect(guideVisible(true, { approved: false })).toBe(false);
    vi.stubGlobal("__DEV__", true);
    expect(guideVisible(false, { approved: false })).toBe(false);
    expect(guideVisible(true, { approved: false })).toBe(true);
  });
});

describe("the band on the family's clock", () => {
  it("turns at every band's first day, and the band before holds until then", () => {
    const birth = "2026-12-10";
    for (const [index, one] of ageBands.entries()) {
      const first = "days" in one.starts ? at(2026, 12, 10 + one.starts.days) : at(2026 + Math.floor((11 + one.starts.months) / 12), (11 + one.starts.months) % 12 + 1, 10);
      expect(band(birth, first)).toBe(one.id);
      const before = new Date(first); before.setDate(before.getDate() - 1);
      expect(band(birth, before)).toBe(index ? ageBands[index - 1].id : undefined);
    }
  });
  it("counts day 1 as the birth day, so days 1 to 3 are the first three calendar days", () => {
    expect(band("2026-12-10", at(2026, 12, 12))).toBe("days-1-3");
    expect(band("2026-12-10", at(2026, 12, 13))).toBe("days-4-7");
    expect(band("2026-12-10", at(2026, 12, 23))).toBe("week-2"); // Day 14.
    expect(band("2026-12-10", at(2026, 12, 24))).toBe("weeks-3-4");
  });
  it("turns months as the age under their name does, on the next 1st in a month too short for the birth date", () => {
    expect(band("2026-10-31", at(2026, 11, 30))).toBe("weeks-3-4");
    expect(band("2026-10-31", at(2026, 12, 1))).toBe("month-1");
    expect(band("2026-12-31", at(2027, 2, 28))).toBe("month-1");
    expect(band("2026-12-31", at(2027, 3, 1))).toBe("month-2");
    for (const now of [at(2030, 2, 28), at(2030, 3, 1)]) {
      const child = { birth_date: "2028-02-29", due_date: null }, older = olderChild(child, now);
      expect(agePage(child.birth_date, { now })!.variant).toBe(older ? "older" : "baby");
      expect(babyAge(child, now)).toBe(older ? "2 years old" : "23 months old");
    }
  });
  it("uses the profile's calendar day, not the phone's", () => {
    const now = new Date("2026-12-13T05:00:00Z");
    expect(band("2026-12-10", now, "Pacific/Guam")).toBe("days-4-7"); // Dec 13 there: day 4.
    expect(band("2026-12-10", now, "Pacific/Honolulu")).toBe("days-1-3"); // Still Dec 12.
    expect(band("2026-12-10", new Date("2027-01-09T14:30:00Z"), "Pacific/Guam")).toBe("month-1");
    expect(band("2026-12-10", new Date("2027-01-09T14:30:00Z"), "America/Los_Angeles")).toBe("weeks-3-4");
  });
  it("has nothing with no birth date, an unreadable one, or one still to come", () => {
    for (const birth of [null, undefined, "", "2026-1-5", "2026-02-30", "2026-13-01", "Dec 10"]) expect(ageBand(birth, at(2026, 12, 20))).toBeNull();
    expect(ageBand("2026-12-21", at(2026, 12, 20))).toBeNull();
    expect(agePage("2026-12-21", { now: at(2026, 12, 20) })).toBeNull();
    expect(agePage(null)).toBeNull();
  });
  it("leaves no day without a page from birth to the sixth birthday and after, moving forward only", () => {
    const seen: string[] = [], day = at(2026, 12, 10);
    while (day <= at(2033, 1, 10)) {
      const page = agePage("2026-12-10", { now: day })!;
      expect(page.card.text).toBeTruthy();
      expect(page.topics.checkup.length && page.topics.safety.length).toBeTruthy();
      if (seen.at(-1) !== page.band.id) seen.push(page.band.id);
      day.setDate(day.getDate() + 1);
    }
    expect(seen).toEqual(ageBands.map((one) => one.id));
  });
});

describe("the page for a child", () => {
  it("takes 'May start doing' from the development date and everything else from the birth date", () => {
    const page = agePage("2026-12-10", { developmentDate: "2027-01-21", now: at(2027, 2, 15) })!;
    expect(page.band.id).toBe("month-2");
    expect(page.doingBand.id).toBe("weeks-3-4");
    expect(page.topics.doing).toEqual(ageBands[3].topics.doing!.map(guideLine));
    expect(page.topics.checkup).toEqual(ageBands[5].topics.checkup!.map(guideLine));
    expect(page.topics.call[0]).toBe(feverLine); // Actual age: under 12 weeks.
  });
  it("shows the first band's lines for a development date still to come, and actual age with none or an unreadable one", () => {
    expect(agePage("2026-12-10", { developmentDate: "2027-02-01", now: at(2027, 1, 15) })!.doingBand.id).toBe("days-1-3");
    for (const developmentDate of [null, undefined, "soon"]) expect(agePage("2026-12-10", { developmentDate, now: at(2027, 1, 15) })!.doingBand.id).toBe("month-1");
  });
  it("leads 'When to call' with the app's own fever line under 12 weeks only", () => {
    expect(feverLine.text).toBe(babyFeverCallLine);
    expect(feverLine.text).toContain("100.4°F (38.0°C)");
    expect(agePage("2026-12-10", { now: at(2027, 3, 3) })!.topics.call[0]).toBe(feverLine); // Day 83.
    expect(agePage("2026-12-10", { now: at(2027, 3, 4) })!.topics.call).not.toContain(feverLine); // Day 84.
    expect(JSON.stringify(ageGuide)).not.toMatch(/100\.4|38\s?°C/);
  });
  it("keeps the 911 line apart, so it can always show first", () => {
    const page = agePage("2026-12-10", { now: at(2027, 1, 15) })!;
    expect(page.emergency.text).toMatch(/^Call 911/);
    expect(Object.values(page.topics).flat().some((line) => /911/.test(line.text))).toBe(false);
  });
  it("is the full card under 2, the small card from 2, and only a yearly checkup and one safety line from 6", () => {
    expect(agePage("2026-12-10", { now: at(2028, 12, 9) })!.variant).toBe("baby");
    const older = agePage("2026-12-10", { now: at(2028, 12, 10) })!;
    expect(older.variant).toBe("older");
    expect(older.cardSafety).toEqual(older.topics.safety[0]);
    expect(older.topics.doing.length).toBeGreaterThan(0);
    const school = agePage("2026-12-10", { developmentDate: "2027-01-21", now: at(2032, 12, 10) })!;
    expect(school.variant).toBe("school");
    expect(Object.entries(school.topics).filter(([, lines]) => lines.length).map(([topic]) => topic)).toEqual(["checkup", "safety"]);
    expect(school.topics.safety).toHaveLength(1);
    expect(school.topics.checkup[0].text).toMatch(/once a year/);
  });
});

describe("content rules", () => {
  it("gives every line its words, a source name and an https page on CDC, MedlinePlus health topics or HealthyChildren", () => {
    for (const line of shown) {
      expect(line.text.trim()).toBe(line.text);
      expect(["CDC", "MedlinePlus", "AAP, HealthyChildren.org"]).toContain(line.source);
      expect(line.url).toMatch(/^https:\/\/(www\.cdc\.gov|medlineplus\.gov|www\.healthychildren\.org)\//);
      expect(line.url).not.toMatch(/medlineplus\.gov\/ency\/|kidshealth/);
      expect(line.page_date === null || typeof line.page_date === "string").toBe(true);
    }
  });
  it("keeps one idea a line, short enough for about two lines on a phone, and one or two lines a topic (three for a newborn's diapers, and for when to call in the first two weeks)", () => {
    for (const line of shown) expect(line.text.length, line.text).toBeLessThanOrEqual(110);
    for (const one of ageBands) {
      expect(Object.keys(one.topics).every((topic) => topics.includes(topic as GuideTopic))).toBe(true);
      for (const [topic, lines] of Object.entries(one.topics))
        expect(one.id === "days-1-3" && topic === "diapers" ? [3] : topic === "call" && ["days-4-7", "week-2"].includes(one.id) ? [1, 2, 3] : [1, 2],
          `${one.id} ${topic}`).toContain(lines.length);
    }
  });
  it("has a checkup, a safety line and a call line in every band before school age, and feeding and doing under 2", () => {
    for (const one of ageBands.slice(0, -1)) {
      for (const topic of ["checkup", "safety", "call", "doing"] as const) expect(one.topics[topic]?.length, `${one.id} ${topic}`).toBeTruthy();
      if ("days" in one.starts || one.starts.months < 24) expect(one.topics.feeding?.length, one.id).toBeTruthy();
    }
  });
  it("never uses the words the app avoids, a pronoun for the baby, a vaccine or a dose", () => {
    for (const line of shown) {
      expect(line.text).not.toMatch(/\b(should|normal|on track|behind|percentiles?|wake windows?|leaps?|vaccines?|shots?|immuni[sz]\w*|doses?|mg|IU)\b/i);
      expect(line.text).not.toMatch(/\b(he|she|his|her|hers|him|himself|herself)\b/i);
      expect(line.text).not.toMatch(/Juniper/);
    }
  });
  it("gives sleep patterns in words, never hours to aim for", () => {
    for (const { line, topic } of stored) if (topic === "sleep") expect(guideLine(line).text).not.toMatch(/\d+\s*(to|-|–)\s*\d+\s*hours|\d+\s*hours/);
  });
  it("keeps feed and diaper numbers to the first 14 days", () => {
    for (const { band: one, line, topic } of stored) {
      if ((topic !== "feeding" && topic !== "diapers") || ("days" in one.starts && one.starts.days < 14)) continue;
      expect(guideLine(line).text, one.id).not.toMatch(/\d+\s*(or more\s*)?(ounces?|oz|times|feeds?|wet|poops?|diapers?)\b|\d+\s*(a|per)\s*day/);
    }
  });
  it("matches the app's approved day 1 to 14 lines", () => {
    const text = (id: string, topic: GuideTopic) => ageBands.find((one) => one.id === id)!.topics[topic]!.map((line) => guideLine(line).text);
    expect(text("days-1-3", "diapers")[0]).toBe("On days 1 and 2, most babies have 1 or 2 poops a day, blackish and tarry.");
    expect(text("days-1-3", "checkup")[0]).toBe("AAP suggests a first checkup no more than 48 hours after you leave the hospital.");
    expect(text("days-4-7", "diapers")[0]).toMatch(/^By 5 to 7 days old, most babies have 6 or more wet diapers/);
    expect(text("days-4-7", "call")[0]).toMatch(/fewer than 6 pees and fewer than 3 poops/);
  });
  it("keeps CDC's signs of too little milk in when to call for the first two weeks, and asks for help with the head", () => {
    const text = (id: string, topic: GuideTopic) => ageBands.find((one) => one.id === id)!.topics[topic]!.map((line) => guideLine(line));
    for (const id of ["days-4-7", "week-2"]) {
      const line = text(id, "call").find((one) => /under 8 (times|breastfeeds) a day/.test(one.text))!;
      expect(line.text, id).toMatch(/weight (keeps|still) dropping after day 5/);
      expect(line.url).toBe("https://www.cdc.gov/infant-toddler-nutrition/breastfeeding/newborn-basics.html");
    }
    // CDC's "looks a bit yellow", for the days jaundice shows most.
    expect(text("days-4-7", "call").map((one) => one.text).join(" ")).toMatch(/skin a bit yellow/);
    expect(text("days-4-7", "body").map((one) => one.text).join(" ")).toMatch(/Support the head and neck when you lift or hold/);
  });
  it("names every source page, for the Sources list", () => {
    for (const line of shown) expect(sourceName(line), line.url).toMatch(/^(CDC|MedlinePlus|AAP, HealthyChildren\.org): \S/);
    expect(sourceName(feverLine)).toBe(feverLine.source);
    expect(Object.values(ageGuide.pages).every((name) => name.trim() && name.length <= 45)).toBe(true);
  });
  it("leaves vitamin D and iron to the baby's doctor, and keeps honey and water at the right ages", () => {
    for (const { band: one, line } of stored) {
      const { text } = guideLine(line), months = "months" in one.starts ? one.starts.months : 0;
      if (/vitamin d|iron\b/i.test(text) && !/anemia/i.test(text)) expect(text).toMatch(/Ask/);
      if (/honey/i.test(text)) expect(text).toMatch(/^No honey.*before 1 year/);
      if (/\bwater\b/i.test(text) && !/heater|in or near water|near water/.test(text)) expect(months, text).toBeGreaterThanOrEqual(6);
    }
  });
  it("says when a newborn's color needs care, and never that cutting makes nuts, popcorn or hard vegetables safe", () => {
    const text = (id: string, topic: GuideTopic) => ageBands.find((one) => one.id === id)!.topics[topic]!.map((line) => guideLine(line).text).join(" ");
    expect(text("days-1-3", "body")).toMatch(/first 24 hours.*right away/);
    expect(text("days-1-3", "call")).toMatch(/^Call right away for yellow skin in the first 24 hours/);
    expect(text("week-2", "body")).toMatch(/lips or tongue look blue, get emergency care/);
    expect(text("month-1", "diapers")).toMatch(/Call about hard poop, pain or blood/);
    for (const id of ["month-6", "month-24"]) expect(text(id, "safety")).toMatch(/Skip nuts, popcorn/);
    for (const { text: words } of shown) if (/\bnuts\b/i.test(words)) expect(words).toMatch(/^(Choking is still a risk\. )?Skip nuts/);
  });
  it("starts with safe sleep that matches AAP and CDC: back, firm and flat, nothing soft", () => {
    expect(guideLine(ageBands[0].topics.safety![0]).text).toMatch(/back.*firm, flat.*nothing soft/);
  });
  it("uses CDC's own milestone words from 2 months, from that age's list, and other sources worded 'may' before then", () => {
    for (const { band: one, line, topic } of stored) {
      if (topic !== "doing") continue;
      const months = "months" in one.starts ? one.starts.months : 0;
      if ("cdc_milestone" in line) {
        const list = milestones.ages.find((age) => age.domains.some((domain) => domain.items.some((item) => item.id === line.cdc_milestone)))!;
        expect(list.months, one.id).toBe(months);
        expect(guideLine(line)).toMatchObject({ source: "CDC", url: list.url, cdc_words: true });
      } else {
        expect(milestones.ages.some((age) => age.months === months), one.id).toBe(false);
        expect(guideLine(line).text).toMatch(/\bmay\b/);
      }
    }
    expect(() => guideLine({ cdc_milestone: "cdc-not-a-milestone" })).toThrow();
  });
});

it("keeps AAP's whole-body shaking warning beside the jittery movements at weeks 3 and 4", () => {
  const body = ageBands.find((band) => band.id === "weeks-3-4")!.topics.body!.map(guideLine);
  expect(body).toContainEqual(expect.objectContaining({ text: expect.stringMatching(/jittery.*whole body is shaking/),
    source: "AAP, HealthyChildren.org", url: "https://www.healthychildren.org/English/ages-stages/baby/Pages/Movement-Birth-to-Three-Months.aspx", page_date: "2020-08-12" }));
});

import { describe, expect, it, vi } from "vitest";
vi.mock("expo-crypto", () => ({ randomUUID: () => "id" }));
import { ageMonths, cdcGrowthSource, chartFromChild, leadingGrowth, curve, latestChange, plottedIn, growthNotes, lmsAt, measuredOn, normalCdf, percentile, percentileWords, referenceFor, visibleGrowthNotes, whoGrowth, zScore, type ChartSex, type Measure } from "./growth-chart";
import type { BabyRecord } from "./models";

const row = (data: Record<string, unknown>, at: string, child = "baby") =>
  ({ id: at, kind: "growth", title: "Growth", body: "", child_id: child, occurred_at: at, data, revision: 1, created_at: at, updated_at: at }) as BabyRecord;

describe("hand-checked percentiles", () => {
  // Worked by hand from one row of CDC's file. Each lands between the two columns CDC prints around it.
  it("boy, 6 months, 8.5 kg: 74th, between CDC's 50th (7.934) and 75th (8.539707)", () => {
    // WHO-Boys-Weight-for-age-Percentiles.csv, month 6: L 0.1257, M 7.934, S 0.10958.
    // z = ((8.5 / 7.934)^0.1257 - 1) / (0.1257 x 0.10958) = 0.00870 / 0.013774 = 0.6316, and Φ(0.6316) = 73.62%.
    expect(lmsAt("boys", "weight", 6)).toEqual({ L: 0.1257, M: 7.934, S: 0.10958 });
    expect(zScore(8.5, { L: 0.1257, M: 7.934, S: 0.10958 })).toBeCloseTo(0.6316, 3);
    const value = percentile("boys", "weight", 6, 8.5)!;
    expect(value).toBeCloseTo(73.62, 1);
    expect(percentileWords(value)).toBe("74th percentile");
  });
  it("girl, at birth, 7 lb 8 oz: 64th, between CDC's 50th (3.2322) and 75th (3.55035)", () => {
    // 7.5 lb = 3.40194 kg. Girls' file, month 0: L 0.3809, M 3.2322, S 0.14171. z = 0.3647, Φ = 64.23%.
    const value = percentile("girls", "weight", 0, 7.5 * 0.45359237)!;
    expect(value).toBeCloseTo(64.23, 1);
    expect(percentileWords(value)).toBe("64th percentile");
  });
  it("boy, 75 days, 60 cm long: 54th, with L, M and S read between two months of CDC's file", () => {
    // 75 / 30.4375 = 2.4641 months. Month 2: M 58.4249, S 0.03424. Month 3: M 61.4292, S 0.03328. L is 1.
    // At 0.4641 of the way: M = 59.8191, S = 0.033794. z = (60 / 59.8191 - 1) / 0.033794 = 0.0895, Φ = 53.57%.
    expect(ageMonths("2026-01-01", "2026-03-17")).toBeCloseTo(75 / 30.4375, 6);
    expect(percentile("boys", "length", 75 / 30.4375, 60)).toBeCloseTo(53.57, 1);
  });
  it("a negative L and a head size agree too", () => {
    expect(percentile("girls", "weight", 6, 7)).toBeCloseTo(36.65, 1);
    expect(percentile("girls", "head", 12, 45)).toBeCloseTo(53.04, 1);
  });
});

describe("CDC's own columns", () => {
  const z = [-2, -1.645, -1.282, -0.674, 0, 0.674, 1.282, 1.645, 2];
  it("puts every printed value in all six files back on its own percentile, so the file was bundled intact", () => {
    for (const sex of ["boys", "girls"] as ChartSex[]) for (const measure of ["weight", "length", "head"] as Measure[]) {
      expect(whoGrowth.charts[sex][measure]).toHaveLength(25);
      for (const line of whoGrowth.charts[sex][measure]) {
        const [month, L, M, S, ...printed] = line;
        printed.forEach((value, index) => expect(zScore(value, { L, M, S })).toBeCloseTo(z[index], 2));
        expect(lmsAt(sex, measure, month, "who")).toEqual({ L, M, S });
      }
    }
  });
  it("keeps the source, and the file hashes it was built from", () => {
    expect(whoGrowth.source.url).toBe("https://www.cdc.gov/growthcharts/who-data-files.htm");
    expect(Object.keys(whoGrowth.source.sha256)).toHaveLength(6);
    expect(whoGrowth.units).toEqual({ weight: "kg", length: "cm", head: "cm" });
  });
  it("draws a line from CDC's column in the unit she uses", () => {
    expect(curve("boys", "weight", 50, "kg")[6]).toEqual({ months: 6, value: 7.934 });
    expect(curve("boys", "length", 50, "in")[0].value).toBeCloseTo(49.8842 / 2.54, 6);
    expect(curve("boys", "weight", 98, "lb")[0].value).toBeCloseTo(4.419354 / 0.45359237, 6);
  });
});

describe("CDC growth from age two", () => {
  it.each([
    ["weight", 28.97979428, 22.86804258, "kg"],
    ["length", 129.1126986, 121.7616844, "cm"],
    ["bmi", 18.34873428, 15.45356545, "kg/m²"],
  ] as const)("matches the published girls' %s columns at 84.5 months", (measure, p90, median, unit) => {
    expect(percentile("girls", measure, 84.5, median)).toBeCloseTo(50, 4);
    expect(percentile("girls", measure, 84.5, p90)).toBeCloseTo(90, 1);
    expect(curve("girls", measure, 90, unit, "cdc").find(row => row.months === 84.5)?.value).toBe(p90);
  });

  it("uses the second birthday as the cutoff and includes the twentieth birthday", () => {
    const birth = "2019-12-01";
    expect(referenceFor("weight", ageMonths(birth, "2021-11-30"))).toBe("who");
    expect(ageMonths(birth, "2021-12-01")).toBe(24);
    expect(lmsAt("girls", "weight", 24.25)?.M).toBeCloseTo((12.05503983 + 12.13455523) / 2, 8);
    expect(lmsAt("boys", "weight", 24)?.M).toBe(12.6707633);
    expect(referenceFor("head", 24)).toBe("who");
    expect(referenceFor("head", 24.01)).toBeNull();
    expect(referenceFor("bmi", 23.99)).toBeNull();
    expect(lmsAt("girls", "bmi", ageMonths(birth, "2039-12-01"))?.M).toBe(21.71699934);
    expect(lmsAt("girls", "bmi", ageMonths(birth, "2039-12-02"))).toBeNull();
  });

  it("keeps interpolated stature percentiles accurate where L crosses zero", () => {
    const value = percentile("girls", "length", 57.76623278516685, 118)!;
    expect.soft(percentileWords(value, "cdc")).toBe("Above the 97th percentile line");
    expect.soft(zScore(118, { L: 1e-16, M: 108.54, S: 0.0419 })).toBeCloseTo(1.994, 3);
  });

  it("uses both readings from one child and entry for BMI, with metric or US units", () => {
    const child = { id: "juniper", birth_date: "2019-12-01" };
    const rows = [
      row({ weight: 23, weight_unit: "kg", length: 122, length_unit: "cm" }, "2026-12-01T12:00:00Z", child.id),
      row({ weight: 23 / 0.45359237, weight_unit: "lb", length: 122 / 2.54, length_unit: "in" }, "2026-12-02T12:00:00Z", child.id),
      row({ weight: 23, weight_unit: "kg" }, "2026-12-03T12:00:00Z", child.id),
      row({ length: 122, length_unit: "cm" }, "2026-12-03T12:00:00Z", child.id),
      row({ weight: 9, weight_unit: "kg", length: 74, length_unit: "cm" }, "2021-01-01T12:00:00Z", child.id),
      row({ weight: 23, weight_unit: "kg", length: 125, length_unit: "cm" }, "2026-12-04T12:00:00Z", "sibling"),
    ];
    const points = measuredOn(rows, child, "girls", "bmi", "Pacific/Guam");
    expect(points).toHaveLength(2);
    for (const point of points) {
      expect(point.metric).toBeCloseTo(23 / 1.22 ** 2, 8);
      expect(point).toMatchObject({ text: "15.5 kg/m²", onChart: true });
      expect(point.percentile).toBeCloseTo(50, 0);
    }
    expect(percentileWords(99, "cdc")).toBe("Above the 97th percentile line");
    expect(percentileWords(1, "cdc")).toBe("Below the 3rd percentile line");
    expect(cdcGrowthSource.files.bmi).toBe("https://www.cdc.gov/growthcharts/data/zscore/bmiagerev.csv");
  });
});

describe("the words", () => {
  it("names the percentile, and stops at the lines CDC draws", () => {
    expect(percentileWords(1)).toBe("Below the 2nd percentile line");
    expect(percentileWords(2.2)).toBe("Below the 2nd percentile line");
    expect(percentileWords(normalCdf(-2) * 100)).toBe("2nd percentile");
    expect(percentileWords(3.4)).toBe("3rd percentile");
    expect(percentileWords(11)).toBe("11th percentile");
    expect(percentileWords(21)).toBe("21st percentile");
    expect(percentileWords(50)).toBe("50th percentile");
    expect(percentileWords(normalCdf(2) * 100)).toBe("98th percentile");
    expect(percentileWords(98)).toBe("Above the 98th percentile line");
  });
  it("ships agent-reviewed private-family notes and still holds an unapproved batch", () => {
    expect(growthNotes.approved).toBe(true);
    expect(visibleGrowthNotes()).toEqual(growthNotes.notes);
    expect(visibleGrowthNotes({ approved: false, notes: ["held"] })).toEqual([]);
    expect(visibleGrowthNotes({ approved: true, notes: ["reviewed"] })).toEqual(["reviewed"]);
  });
  it("carries CDC's attribution and non-endorsement, and only CDC's words otherwise", () => {
    expect(growthNotes.cdc.attribution).toContain("Source: CDC");
    expect(growthNotes.cdc.attribution).toContain("available for free on CDC's website");
    expect(growthNotes.cdc.non_endorsement).toContain("does not imply endorsement");
    for (const line of growthNotes.cdc.lines) expect(line.url).toMatch(/^https:\/\/www\.cdc\.gov\//);
  });
});

describe("a baby's measurements", () => {
  const child = { id: "baby", birth_date: "2026-12-10" };
  it("plots each in chart units, by age, oldest first, for this baby and this measure only", () => {
    const rows = [
      row({ weight: 7.5, weight_unit: "lb", length: 20, length_unit: "in" }, "2027-01-10T02:00:00.000Z"),
      row({ weight: 3.4, weight_unit: "kg" }, "2026-12-10T02:00:00.000Z"),
      row({ length: 50, length_unit: "cm" }, "2026-12-20T02:00:00.000Z"),
      row({ weight: 9, weight_unit: "kg" }, "2027-01-05T02:00:00.000Z", "other"),
    ];
    const weights = measuredOn(rows, child, "girls", "weight", "Pacific/Guam");
    expect(weights.map((point) => point.day)).toEqual(["2026-12-10", "2027-01-10"]);
    expect(weights[0]).toMatchObject({ months: 0, text: "3.4 kg", metric: 3.4 });
    expect(weights[1].metric).toBeCloseTo(3.40194, 4);
    expect(weights[1]).toMatchObject({ text: "7 lb 8 oz" });
    expect(weights[1].percentile).toBeCloseTo(percentile("girls", "weight", 31 / 30.4375, 7.5 * 0.45359237)!, 6);
    expect(measuredOn(rows, child, "girls", "length", "Pacific/Guam").map((point) => point.text)).toEqual(["50 cm", "20 in"]);
  });
  it("counts age on the family's clock, not the phone's", () => {
    // 8 am on the 11th in Guam is still the 10th in UTC.
    const [point] = measuredOn([row({ weight: 3.4, weight_unit: "kg" }, "2026-12-10T22:00:00.000Z")], child, "girls", "weight", "Pacific/Guam");
    expect(point.day).toBe("2026-12-11");
    expect(point.months).toBeCloseTo(1 / 30.4375, 6);
  });
  it("gives no percentile outside the chart: before birth, past 20 years, or with no chart chosen", () => {
    const rows = [row({ weight: 3, weight_unit: "kg" }, "2026-12-01T02:00:00.000Z"), row({ weight: 55, weight_unit: "kg" }, "2047-01-01T02:00:00.000Z")];
    const points = measuredOn(rows, child, "girls", "weight", "Pacific/Guam");
    expect(points.map((point) => point.percentile)).toEqual([null, null]);
    expect(points.map((point) => point.onChart)).toEqual([false, false]);
    const [plain] = measuredOn([row({ weight: 3.4, weight_unit: "kg" }, "2026-12-10T02:00:00.000Z")], child, null, "weight", "Pacific/Guam");
    expect(plain).toMatchObject({ percentile: null, onChart: true, text: "3.4 kg" });
  });
  it("leaves off a stored value it can't read, rather than treating it as metric", () => {
    const at = "2026-12-20T02:00:00.000Z", child = { id: "baby", birth_date: "2026-12-10" };
    const rows = [row({ weight: 7.5, weight_unit: "g" }, at), row({ weight: 7.5, weight_unit: "oz" }, at), row({ weight: -1, weight_unit: "kg" }, at), row({ weight: Infinity, weight_unit: "kg" }, at)];
    expect(measuredOn(rows, child, "girls", "weight", "Pacific/Guam")).toEqual([]);
  });
  it("gives no percentile to a measurement dated after today", () => {
    const child = { id: "baby", birth_date: "2026-12-10" }, rows = [row({ weight: 3.4, weight_unit: "kg" }, "2027-01-20T02:00:00.000Z")];
    expect(measuredOn(rows, child, "girls", "weight", "Pacific/Guam", "2027-01-01")[0]).toMatchObject({ onChart: false, percentile: null });
    expect(measuredOn(rows, child, "girls", "weight", "Pacific/Guam", "2027-01-20")[0].percentile).not.toBeNull();
  });
});

describe("which chart a baby's profile points to", () => {
  it("reads the answer when there is one, and assumes nothing when there isn't", () => {
    expect(chartFromChild({ details: { sex: "girl" } })).toBe("girls");
    expect(chartFromChild({ details: { sex: "Boy" } })).toBe("boys");
    for (const child of [{}, { details: {} }, { details: { sex: null } }, { details: { sex: "not_sure" } }, { details: { sex: "Not sure yet" } }, { details: null }]) expect(chartFromChild(child)).toBeNull();
  });
});

it("converts a measurement to the chart's unit for plotting", () => {
  const [point] = measuredOn([row({ weight: 7.5, weight_unit: "lb" }, "2026-12-10T02:00:00.000Z")], { id: "baby", birth_date: "2026-12-10" }, "girls", "weight", "Pacific/Guam");
  expect(plottedIn(point, "lb")).toBeCloseTo(7.5, 6);
  expect(plottedIn(point, "kg")).toBeCloseTo(3.40194, 4);
});

describe("the measurement at birth", () => {
  const kid = (details: object) => ({ id: "baby", birth_date: "2026-11-01", details }), born = { weight_at_birth_g: 3345, length_at_birth_cm: 50.8 };
  it("comes first, from her setup answers, marked as the birth measurement, with no entry behind it", () => {
    const [first, later] = measuredOn([row({ weight: 10, weight_unit: "lb" }, "2026-12-01T03:00:00.000Z")], kid(born), "girls", "weight", "UTC", "2027-01-01");
    expect(first).toMatchObject({ atBirth: true, record: null, months: 0, day: "2026-11-01", onChart: true, unit: "lb", text: "7 lb 6 oz" });
    expect(first.metric).toBeCloseTo(3.345);
    expect(first.percentile).toBeCloseTo(percentile("girls", "weight", 0, 3.345)!);
    expect(later.atBirth).toBeFalsy();
  });
  it("reads in the unit she logs in, or else pounds and inches", () => {
    const logged = measuredOn([row({ length: 60, length_unit: "cm" }, "2026-12-01T03:00:00.000Z")], kid(born), "girls", "length", "UTC", "2027-01-01");
    expect(logged[0]).toMatchObject({ unit: "cm", text: "50.8 cm" });
    expect(measuredOn([], kid(born), "girls", "length", "UTC", "2027-01-01")[0]).toMatchObject({ unit: "in", text: "20 in" });
    expect(measuredOn([row({ weight: 4, weight_unit: "kg" }, "2026-12-01T03:00:00.000Z")], kid(born), null, "weight", "UTC", "2027-01-01")[0]).toMatchObject({ text: "3.35 kg", percentile: null });
  });
  it("isn't drawn twice when she also logged that measure on the birth day", () => {
    const same = row({ weight: 7.4, weight_unit: "lb" }, "2026-11-01T22:00:00.000Z");
    const points = measuredOn([same], kid(born), "girls", "weight", "UTC", "2027-01-01");
    expect(points).toHaveLength(1);
    expect(points[0].record).toBe(same);
    // A length logged that day says nothing about the weight.
    expect(measuredOn([row({ length: 51, length_unit: "cm" }, "2026-11-01T22:00:00.000Z")], kid(born), "girls", "weight", "UTC", "2027-01-01")[0].atBirth).toBe(true);
  });
  it.each(["metric", "us"] as const)("shows the same dual-unit text for either source of the birth measurement in %s", (units) => {
    const birth = kid({ weight_at_birth_g: 3010 }), entry = row({ weight: 3.01, weight_unit: "kg" }, "2026-11-01T22:00:00Z");
    const points = (rows: BabyRecord[]) => measuredOn(rows, birth, "girls", "weight", "UTC", undefined, undefined, units);
    expect(points([entry])).toHaveLength(1);
    expect(points([entry])[0].text).toBe(points([])[0].text);
    expect(points([entry])[0].text).toBe(units === "us" ? "6 lb 10.2 oz (3,010 g)" : "3,010 g (6 lb 10.2 oz)");
  });
  it("has nothing to add without an answer, a birth date, or for head", () => {
    expect(measuredOn([], kid({}), "girls", "weight", "UTC", "2027-01-01")).toEqual([]);
    expect(measuredOn([], { id: "baby", birth_date: null, details: born }, "girls", "weight", "UTC", "2027-01-01")).toEqual([]);
    expect(measuredOn([], kid(born), "girls", "head", "UTC", "2027-01-01")).toEqual([]);
    expect(measuredOn([], { id: "baby", birth_date: "2026-11-01" }, "girls", "weight", "UTC", "2027-01-01")).toEqual([]);
  });
});

describe("birth point changes", () => {
  const birth = { id: "baby", birth_date: "2026-11-01", details: { weight_at_birth_g: 3345, length_at_birth_cm: 50.8 } };
  it("adds the synthetic birth reading to WHO weight but never to CDC or BMI", () => {
    const reading = row({ weight: 22, weight_unit: "kg", length: 120, length_unit: "cm" }, "2033-11-01T12:00:00Z");
    expect(measuredOn([reading], birth, "girls", "weight", "UTC", undefined, undefined, undefined, "who")[0].atBirth).toBe(true);
    for (const measure of ["weight", "length", "bmi"] as const) {
      const points = measuredOn([reading], birth, "girls", measure, "UTC", undefined, undefined, undefined, "cdc");
      expect(points.map(point => point.record)).toEqual([reading]);
    }
    expect(measuredOn([], birth, "girls", "bmi")).toEqual([]);
  });
  it("reflects edited details, with no stale saved copy of the birth point", () => {
    expect(measuredOn([], birth, "girls", "weight")[0].metric).toBe(3.345);
    expect(measuredOn([], { ...birth, details: { ...birth.details, weight_at_birth_g: 3500 } }, "girls", "weight")[0].metric).toBe(3.5);
  });
  it("removing the birth date removes its synthetic point", () => {
    expect(measuredOn([], { ...birth, birth_date: null }, "girls", "weight")).toEqual([]);
  });
  it("suppresses a duplicate by the profile's local birth day", () => {
    // Oct 31 UTC is Nov 1 in Guam.
    const rows = [row({ weight: 3.4, weight_unit: "kg" }, "2026-10-31T22:00:00.000Z")];
    expect(measuredOn(rows, birth, "girls", "weight", "Pacific/Guam")).toHaveLength(1);
    expect(measuredOn(rows, birth, "girls", "weight", "Pacific/Guam")[0].atBirth).toBeUndefined();
  });
  it("never uses a second baby's same-day measure to suppress this baby's point", () => {
    const points = measuredOn([row({ weight: 4, weight_unit: "kg" }, "2026-11-01T02:00:00.000Z", "other")], birth, "girls", "weight", "Pacific/Guam");
    expect(points).toHaveLength(1); expect(points[0].atBirth).toBe(true);
  });
});

describe("the latest beside the one before", () => {
  const child = { id: "baby", birth_date: "2026-12-10" }, tz = "Pacific/Guam", now = new Date("2027-02-10T02:00:00.000Z");
  const compare = (rows: BabyRecord[], measure: Measure, details?: { weight_at_birth_g?: number }) =>
    latestChange(measuredOn(rows, { ...child, details: details as never }, null, measure, tz), measure, { child, entries: rows, now, timeZone: tz,
      source: (point) => (point.atBirth ? "At birth" : point.record?.data.event_id ? "2-month checkup" : "Logged"), dateWords: (day) => day })?.lines;
  it("says how much and over how long, in the latest one's unit, with each one's date and source", () => {
    expect(compare([row({ weight: 7.5, weight_unit: "lb" }, "2027-01-10T02:00:00.000Z"), row({ weight: 9.25, weight_unit: "lb", event_id: "visit" }, "2027-02-09T23:00:00.000Z")], "weight")).toEqual([
      "Latest: 9 lb 4 oz (2027-02-10, 2-month checkup)", "Before: 7 lb 8 oz (2027-01-10, Logged)", "Up 1 lb 12 oz over 31 days"]);
    expect(compare([row({ length: 20, length_unit: "in" }, "2027-01-10T02:00:00.000Z"), row({ length: 21.5, length_unit: "in" }, "2027-01-24T02:00:00.000Z")], "length")).toEqual([
      "Latest: 21.5 in (2027-01-24, Logged)", "Before: 20 in (2027-01-10, Logged)", "Up 1.5 in over 14 days"]);
  });
  it("reads one saved in another unit in the latest one's, and says what it was saved as", () => {
    expect(compare([row({ head: 35, head_unit: "cm" }, "2027-01-10T02:00:00.000Z"), row({ head: 14, head_unit: "in" }, "2027-02-01T02:00:00.000Z")], "head")).toEqual([
      "Latest: 14 in (2027-02-01, Logged)", "Before: 13.78 in, saved as 35 cm (2027-01-10, Logged)", "Up 0.22 in over 22 days"]);
    expect(compare([row({ weight: 7.5, weight_unit: "lb" }, "2027-01-10T02:00:00.000Z"), row({ weight: 3.2, weight_unit: "kg" }, "2027-01-11T02:00:00.000Z")], "weight")).toEqual([
      "Latest: 3.2 kg (2027-01-11, Logged)", "Before: 3.4 kg, saved as 7 lb 8 oz (2027-01-10, Logged)", "Down 0.2 kg over 1 day"]);
  });
  it("says no change for the same number, and no earlier one when there's only one", () => {
    expect(compare([row({ weight: 4, weight_unit: "kg" }, "2027-01-10T02:00:00.000Z"), row({ weight: 4, weight_unit: "kg" }, "2027-01-10T05:00:00.000Z")], "weight")!.at(-1)).toBe("No change on the same day");
    expect(compare([row({ head: 35, head_unit: "cm" }, "2027-01-10T02:00:00.000Z")], "head")).toEqual(["Latest: 35 cm (2027-01-10, Logged)", "No earlier head circumference to compare with."]);
    expect(compare([], "head")).toBeUndefined();
  });
  it("keeps the direction of changes smaller than the displayed precision", () => {
    for (const [unit, start, end, text] of [["kg", 3.4, 3.404, "Up less than 0.01 kg"], ["lb", 8, 7.999, "Down less than 0.1 oz"]] as const) {
      expect(compare([row({ weight: start, weight_unit: unit }, "2027-01-10T02:00:00Z"),
        row({ weight: end, weight_unit: unit }, "2027-01-11T02:00:00Z")], "weight")!.at(-1)).toBe(text + " over 1 day");
    }
  });
  it("keeps pre-birth entries out of the comparison beside a birth weight", () => {
    const rows = [row({ weight: 3.3, weight_unit: "kg" }, "2026-12-09T02:00:00Z")];
    expect(compare(rows, "weight", { weight_at_birth_g: 3400 })).toEqual([
      "Latest: 3.4 kg (2026-12-10, At birth)", "No earlier weight to compare with."]);
    expect(compare(rows, "weight")).toBeUndefined();
  });
  it("orders measurements and omitted values by the same clinic and profile calendar days", () => {
    const visitInfo = () => ({ child_id: child.id, occurred_at: "2027-01-11T01:00:00Z", data: { completed_test: true, timezone: "America/Los_Angeles" } });
    const entries = [row({ weight: 4, weight_unit: "kg", event_id: "visit" }, "2027-01-11T01:00:00Z"),
      row({ weight: 5, weight_unit: "kg" }, "2027-01-10T23:00:00Z"),
      row({ length: 55, length_unit: "cm", event_id: "visit" }, "2027-01-11T02:00:00Z")];
    const points = measuredOn(entries, child, null, "weight", tz, undefined, visitInfo);
    expect(latestChange(points, "weight", { child, entries, now, timeZone: tz, visitInfo, source: () => "", dateWords: day => day })?.lines)
      .toEqual(["Latest: 5 kg (2027-01-11)", "Before: 4 kg (2027-01-10)", "Up 1 kg over 1 day"]);
  });
  it("names a newer entry that left this measure out, rather than reading it as no change", () => {
    const rows = [row({ weight: 4, weight_unit: "kg", head: 35, head_unit: "cm" }, "2027-01-10T02:00:00.000Z"), row({ weight: 4.5, weight_unit: "kg", head: 36, head_unit: "cm" }, "2027-01-20T02:00:00.000Z"),
      row({ weight: 5, weight_unit: "kg" }, "2027-02-01T02:00:00.000Z")];
    expect(compare(rows, "head")).toEqual(["Latest: 36 cm (2027-01-20, Logged)", "Before: 35 cm (2027-01-10, Logged)", "Up 1 cm over 10 days", "The 2027-02-01 entry has no head circumference, so it isn’t compared."]);
    expect(compare(rows, "weight")).toHaveLength(3);
  });
  it("counts only this baby's, and only what has happened", () => {
    const rows = [row({ weight: 4, weight_unit: "kg" }, "2027-01-10T02:00:00.000Z"), row({ weight: 4.5, weight_unit: "kg" }, "2027-01-20T02:00:00.000Z"),
      row({ weight: 9, weight_unit: "kg" }, "2027-01-30T02:00:00.000Z", "other"), row({ length: 60, length_unit: "cm" }, "2027-02-01T02:00:00.000Z", "other"),
      row({ weight: 6, weight_unit: "kg" }, "2027-03-01T02:00:00.000Z")];
    expect(compare(rows, "weight")).toEqual(["Latest: 4.5 kg (2027-01-20, Logged)", "Before: 4 kg (2027-01-10, Logged)", "Up 0.5 kg over 10 days"]);
  });
  it("compares with the birth measurement from setup, marked as such", () => {
    expect(compare([row({ weight: 4, weight_unit: "kg" }, "2027-01-10T02:00:00.000Z")], "weight", { weight_at_birth_g: 3400 })).toEqual([
      "Latest: 4 kg (2027-01-10, Logged)", "Before: 3.4 kg (2026-12-10, At birth)", "Up 0.6 kg over 31 days"]);
  });
});


describe("leadingGrowth", () => {
  const row = (id: string, occurred_at: string, extra: Record<string, unknown> = {}) => ({ id, kind: "growth", title: "Growth", body: "", child_id: "baby",
    occurred_at, data: { weight: 4, weight_unit: "kg", ...extra }, revision: 1, created_at: "", updated_at: "" }) as unknown as BabyRecord;
  const now = new Date("2026-12-19T00:00:00Z"), child = { birth_date: "2026-12-10" };
  it("keeps readings already taken since birth, and drops future and pre-birth ones", () => {
    const rows = [row("past", "2026-12-12T00:00:00Z"), row("future", "2026-12-22T00:00:00Z"), row("before", "2026-12-08T00:00:00Z")];
    expect(leadingGrowth(rows, now, child, "Pacific/Guam").map((one) => one.id)).toEqual(["past"]);
    // Without a birth date nothing is pre-birth; the future still is.
    expect(leadingGrowth(rows, now, {}, "Pacific/Guam").map((one) => one.id)).toEqual(["past", "before"]);
  });
  it("dates a completed clinic visit's measurement by the clinic's calendar, so one on the birth day isn't pre-birth", () => {
    // 10:00 Dec 10 in Guam is Dec 9 in Los Angeles, the profile's zone.
    const visit = { child_id: "baby", occurred_at: "2026-12-10T00:00:00Z", data: { completed_test: true, timezone: "Pacific/Guam" } };
    const reading = row("clinic", "2026-12-10T00:00:00Z", { event_id: "visit" });
    expect(leadingGrowth([reading], now, child, "America/Los_Angeles").map((one) => one.id)).toEqual([]);
    expect(leadingGrowth([reading], now, child, "America/Los_Angeles", (id) => id === "visit" ? visit as never : undefined).map((one) => one.id)).toEqual(["clinic"]);
  });
});

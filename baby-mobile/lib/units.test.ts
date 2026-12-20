import { describe, expect, it } from "vitest";
import { displayMeasure, defaultDisplayUnits, gramsFromPounds, gramsPerPound, inches, metricWeightNumber, poundsFromGrams, storedCm } from "./units";
import { birthMeasured, gramsFrom, hospitalForm, hospitalRead, noMeasures } from "./birth";
import { formFor, measureProblem } from "./child-setup";
import { changeLengthUnit, changeWeightUnit, dataFrom, startForm } from "./more-logs";
import { maternalWeightWords } from "./hospital-visit";
import { careSummary } from "./care-format";
import { ownReading } from "./doctor-summary";
import { optimisticRecord, type RecordData } from "./models";

describe("measurement units", () => {
  it("defaults to US units in the US and its territories", () => {
    for (const locale of ["en-US", "es-Latn-US", "en_US", "en-GU", "en-PR", "en-VI", "en-AS", "en-MP", "en-UM", "GU", "US"]) {
      expect(defaultDisplayUnits(locale), locale).toBe("us");
    }
    for (const locale of ["en-GB", "ja", "fr-CA", "gu", "vi", "as", "en-GB-u-rg-uszzzz"]) {
      expect(defaultDisplayUnits(locale), locale).toBe("metric");
    }
  });

  it("carries 15.95 oz and round-trips a weight to the nearest tenth of an ounce", () => {
    expect(poundsFromGrams((6 + 15.95 / 16) * gramsPerPound)).toEqual({ lb: 7, oz: 0 });
    expect(poundsFromGrams((6 + 15.94 / 16) * gramsPerPound)).toEqual({ lb: 6, oz: 15.9 });
    expect(poundsFromGrams(gramsFromPounds(6, 10.2))).toEqual({ lb: 6, oz: 10.2 });
    expect(gramsFromPounds(0, 2.5)).toBe(71);
  });

  it("round-trips centimetres at supported inch precision", () => {
    expect(storedCm(20.25, "in")).toBe(51.4);
    expect(inches(51.4, 0.25)).toBe(20.25);
    expect(inches(51.4)).toBe(20.2);
    expect(inches(storedCm(13.3, "in"))).toBe(13.3);
  });

  it("shows each viewer their unit first for the same saved measurement", () => {
    expect(displayMeasure("weight", 3.01, "kg", "metric", true)).toBe("3,010 g (6 lb 10.2 oz)");
    expect(displayMeasure("weight", 3.01, "kg", "us", true)).toBe("6 lb 10.2 oz (3,010 g)");
    expect(displayMeasure("head", 13.5, "in", "metric")).toBe("34.3 cm");
  });

  it("shows maternal weights with one decimal in the viewer's units", () => {
    expect(maternalWeightWords(189, "lb", "us")).toBe("189.0 lb");
    expect(maternalWeightWords(189, "lb", "metric")).toBe("85.7 kg");
    const row = optimisticRecord({ id: "weight", kind: "custom", title: "My weight", body: "", child_id: null,
      occurred_at: "2026-11-01T12:00:00Z", data: { label: "My weight", value: 85.5, unit: "kg" } as unknown as RecordData });
    expect(careSummary(row.kind, row.data, "", undefined, undefined, "us")).toBe("My weight · 188.5 lb");
    expect(ownReading(row, "metric")).toBe("85.5 kg");
    expect(startForm("my_weight", [], null, "metric").myWeightUnit).toBe("kg");
  });

  it("saves mixed growth input in kg and cm without rounding a converted field twice", () => {
    const form = { ...startForm("growth", [], "juniper", "metric"), g: "3010", length: "51.4", head: "13.5", headUnit: "in" as const };
    const switched = changeLengthUnit(changeWeightUnit(changeWeightUnit(form, "lb"), "kg"), "length", "in");
    expect(dataFrom("growth", switched)).toEqual({ weight: 3.01, weight_unit: "kg", length: 51.4, length_unit: "cm", head: 34.3, head_unit: "cm" });
    expect(changeWeightUnit(switched, "g").g).toBe("3010");
  });

  it("saves mixed birth input with the same rounding in the profile and Growth", () => {
    expect(birthMeasured({ ...noMeasures("grams"), g: "3010", lengthUnit: "in", length: "20.25", head: "35.12" }))
      .toEqual({ grams: 3010, cm: 51.4, growth: { weight: 3.01, weight_unit: "kg", length: 51.4, length_unit: "cm", head: 35.1, head_unit: "cm" } });
  });

  it("reads decimal and grouping commas by locale when the weight could mean either", () => {
    expect(metricWeightNumber("3,402", "kg", "de-DE")).toBe(3.402);
    expect(metricWeightNumber("3,402", "kg", "en-US")).toBeNaN();
    expect(metricWeightNumber("3,010", "g", "en-US")).toBe(3010);
    expect(metricWeightNumber("3,010", "g", "de-DE")).toBeNaN();
    expect(metricWeightNumber("3,4", "kg", "de-DE")).toBe(3.4);
  });

  it("accepts ounces with a leading decimal point or two decimal places", () => {
    for (const oz of [".5", "10.5", "15.95"]) expect(gramsFrom("6", oz)).toBe(gramsFromPounds(6, Number(oz)));
    expect(gramsFrom("6", "16")).toBe("invalid");
  });

  it.each(["0", "-1", "0.4", "500001", "3,4,2"])("rejects an invalid grams input of %s in every weight form", (g) => {
    expect(birthMeasured({ ...noMeasures("grams"), g })).toHaveProperty("error");
    expect(hospitalRead({ ...hospitalForm(null, "grams"), g }, "grams")).toHaveProperty("error");
    expect(measureProblem({ ...formFor(undefined, "here", new Date(2026, 10, 1), "grams"), g }, ["weight"])).toContain("Check the birth weight");
    expect(() => dataFrom("growth", { ...startForm("growth", [], "baby", "metric"), g })).toThrow();
  });

  it("omits optional blank gram weights and requires at least one Growth measurement", () => {
    expect(birthMeasured(noMeasures("grams"))).toMatchObject({ grams: null });
    expect(hospitalRead(hospitalForm(null, "grams"), "grams")).toEqual({ hospital: null });
    expect(measureProblem(formFor(undefined, "here", new Date(2026, 10, 1), "grams"), ["weight"])).toBe("");
    expect(() => dataFrom("growth", startForm("growth", [], "baby", "metric"))).toThrow("Enter a measurement.");
  });

  it("refuses a unit change that would display a positive weight as zero", () => {
    const form = { ...startForm("growth", [], "baby", "metric"), g: "0.4" };
    expect(changeWeightUnit(form, "kg")).toBe(form);
    expect(() => dataFrom("growth", form)).toThrow("at least 1 g");
    const oneGram = { ...form, g: "1" };
    expect(changeWeightUnit(oneGram, "lb")).toBe(oneGram);
  });
});

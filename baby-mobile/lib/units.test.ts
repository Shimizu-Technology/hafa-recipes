import { describe, expect, it } from "vitest";
import { displayMeasure, defaultDisplayUnits, gramsFromPounds, gramsPerPound, inches, poundsFromGrams, storedCm } from "./units";
import { birthMeasured, noMeasures } from "./birth";
import { changeLengthUnit, changeWeightUnit, dataFrom, startForm } from "./more-logs";

describe("measurement units", () => {
  it("defaults to US only for a US region", () => {
    expect(["en-US", "es-Latn-US", "en-GB", "en-GU", "ja", "fr-CA"].map(defaultDisplayUnits))
      .toEqual(["us", "us", "metric", "metric", "metric", "metric"]);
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
    expect(displayMeasure("weight", 85.5, "kg", "us")).toBe("188 lb 7.9 oz");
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
});

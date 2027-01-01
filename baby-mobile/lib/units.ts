export type DisplayUnits = "metric" | "us";
export type WeightUnit = "g" | "kg" | "lb";
export type LengthUnit = "cm" | "in";

const usRegions = new Set(["US", "GU", "PR", "VI", "AS", "MP", "UM"]);

export function defaultDisplayUnits(locale = Intl.NumberFormat().resolvedOptions().locale): DisplayUnits {
  const tag = locale.trim().replaceAll("_", "-");
  const region = /^(?:[a-z]{2,3})(?:-[a-z]{4})?-([a-z]{2})(?:-|$)/i.exec(tag)?.[1]?.toUpperCase() ?? tag;
  return usRegions.has(region) ? "us" : "metric";
}

export const gramsPerPound = 453.59237;
export const cmPerInch = 2.54;
export const roundTo = (value: number, places: number) => Number(value.toFixed(places));
export const asGrams = (value: number, unit: WeightUnit) => value * (unit === "lb" ? gramsPerPound : unit === "kg" ? 1000 : 1);
/** Where a first bottle, pump or temperature starts. After one is logged, the unit last used starts the next. */
export const volumeUnit = (units: DisplayUnits) => units === "us" ? "oz" as const : "ml" as const;
export const temperatureUnit = (units: DisplayUnits) => units === "us" ? "f" as const : "c" as const;
export const adultWeightUnit = (units: DisplayUnits) => units === "us" ? "lb" : "kg";
export function displayAdultWeight(value: number, unit: unknown, units?: DisplayUnits) {
  if (unit !== "kg" && unit !== "lb") return typeof unit === "string" && unit ? `${value} ${unit}` : String(value);
  const target = units ? adultWeightUnit(units) : unit;
  const amount = target === unit ? value : asGrams(value, unit) / (target === "lb" ? gramsPerPound : 1000);
  return `${amount.toFixed(1)} ${target}`;
}
export const asCm = (value: number, unit: LengthUnit) => unit === "in" ? value * cmPerInch : value;
export const storedGrams = (value: number, unit: WeightUnit) => Math.round(asGrams(value, unit));
export const storedCm = (value: number, unit: LengthUnit) => Math.round(asCm(value, unit) * 10) / 10;
export const inches = (cm: number, step: 0.1 | 0.25 = 0.1) =>
  step === 0.25 ? Math.round(cm / cmPerInch * 4) / 4 : Math.round(cm / cmPerInch * 10) / 10;

/** A comma before three digits can be a decimal or a grouping separator. Use the device locale to tell. */
export function metricWeightNumber(text: string, unit: "g" | "kg", locale?: string) {
  const input = text.trim();
  if (!input) return null;
  if (/^\d+,\d{3}$/.test(input)) {
    const format = Intl.NumberFormat(locale);
    if (unit === "g") {
      const groupsWithComma = format.formatToParts(10000).some((part) => part.type === "group" && part.value === ",");
      return groupsWithComma && /^\d{1,3},\d{3}$/.test(input) ? Number(input.replace(",", "")) : NaN;
    }
    if (!format.formatToParts(1.1).some((part) => part.type === "decimal" && part.value === ",")) return NaN;
  }
  const decimal = input.replace(",", ".");
  return /^(\d+\.?\d*|\.\d+)$/.test(decimal) ? Number(decimal) : NaN;
}

export const metricWeightInputHint = (unit: "g" | "kg") => unit === "g"
  ? "Enter grams without a thousands separator."
  : "Try a decimal point, as in 3.402 kg.";

export function splitPounds(pounds: number) {
  // Round total tenths of an ounce before splitting, so 15.95 oz carries into pounds.
  const tenths = Math.round(pounds * 160 + 1e-9);
  return { lb: Math.floor(tenths / 160), oz: tenths % 160 / 10 };
}

export const poundsFromGrams = (grams: number) => splitPounds(grams / gramsPerPound);
export const gramsFromPounds = (lb: number, oz: number) => storedGrams(lb + oz / 16, "lb");
export const poundsText = ({ lb, oz }: ReturnType<typeof splitPounds>) => `${lb} lb ${oz} oz`;
const gramsText = (grams: number) => `${Math.round(grams).toLocaleString("en-US")} g`;

export function displayMeasure(measure: "weight" | "length" | "head", value: number, unit: unknown, units: DisplayUnits, dual = false) {
  let metric: string, us: string;
  if (measure === "weight" && (unit === "lb" || unit === "kg" || unit === "g")) {
    const grams = asGrams(value, unit);
    metric = dual || grams < 10_000 ? gramsText(grams) : `${roundTo(grams / 1000, 3)} kg`;
    us = poundsText(poundsFromGrams(grams));
  } else if (measure !== "weight" && (unit === "cm" || unit === "in")) {
    const cm = asCm(value, unit);
    metric = `${storedCm(cm, "cm")} cm`;
    us = `${inches(cm)} in`;
  } else return [value, typeof unit === "string" ? unit : ""].filter((part) => part !== "").join(" ");
  const [primary, secondary] = units === "us" ? [us, metric] : [metric, us];
  return dual ? `${primary} (${secondary})` : primary;
}

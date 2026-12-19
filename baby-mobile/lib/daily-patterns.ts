import type { BabyRecord } from "./models";
import { ozToMl } from "./care-format";
import { recordDay, zoneParts } from "./tracker";

export type PatternKind = "feeding" | "diaper" | "sleep";
const times = ["Midnight", "4 am", "8 am", "Noon", "4 pm", "8 pm", "midnight"];

function bottleMl({ kind, data }: BabyRecord) {
  if (kind !== "feeding" || data.method !== "bottle" || !data.amount || data.amount <= 0 || !Number.isFinite(data.amount)) return null;
  return data.amount * (data.unit === "oz" ? ozToMl : 1);
}

export function milkMix(rows: BabyRecord[]) {
  const values = [0, 0, 0];
  let missing = 0, nursing = 0, converted = false;
  for (const row of rows) {
    if (row.kind !== "feeding") continue;
    const { method, contents, unit } = row.data;
    if (method === "breast") nursing++;
    if (method !== "bottle") continue;
    const ml = bottleMl(row);
    if (ml === null) { missing++; continue; }
    if (unit === "oz") converted = true;
    values[contents === "formula" ? 0 : contents === "breast_milk" ? 1 : 2] += ml;
  }
  const total = values.reduce((a, b) => a + b, 0);
  const shares = ["Formula", "Breast milk", "Not marked"].flatMap((name, i) => {
    if (!total || (i === 2 && !values[i])) return [];
    return [{ name, ml: Math.round(values[i] * 10) / 10, pct: Math.round(1000 * values[i] / total) / 10 }];
  });
  const items = shares.map(({ name, ml, pct }) => `${name} · ${ml} mL · ${pct}%`),
    // Read aloud with plain punctuation, like the bottle count's split.
    spoken = shares.map(({ name, ml, pct }) => `${name}, ${ml} mL, ${pct}%`).join("; ");
  return { values, items, spoken, missing, nursing, converted };
}

export function byTime(rows: BabyRecord[], zone?: string | null) {
  const groups = Array.from({ length: 6 }, (): BabyRecord[] => []);
  for (const row of rows) {
    const instant = new Date(row.occurred_at);
    if (!Number.isFinite(instant.getTime())) continue;
    let hour = instant.getHours();
    try { if (zone) hour = zoneParts(instant, zone).hour; } catch { /* Match recordDay's local fallback. */ }
    groups[Math.floor(hour / 4)].push(row);
  }
  return groups.map((records, i) => {
    const amounts = records.flatMap(row => bottleMl(row) ?? []).sort((a, b) => a - b);
    const n = amounts.length, middle = Math.floor(n / 2);
    return {
      label: times[i] + " – " + times[i + 1], records,
      days: new Set(records.map(r => recordDay(r.occurred_at, zone))).size,
      bottleDays: new Set(records.filter(r => bottleMl(r) !== null).map(r => recordDay(r.occurred_at, zone))).size,
      amounts, median: n ? (amounts[middle] + amounts[Math.floor((n - 1) / 2)]) / 2 : null,
      total: amounts.reduce((a, b) => a + b, 0),
      pee: records.filter(r => r.data.type === "wet" || r.data.type === "both").length,
      poo: records.filter(r => r.data.type === "dirty" || r.data.type === "both").length,
    };
  });
}

// Don't single out a winner for a tie, a lone observation or one day's logs.
export function peak(groups: ReturnType<typeof byTime>, metric: "count" | "median") {
  // Sizes compare as shown (to 0.1 mL), so two bottles that read the same can't produce a winner from float drift.
  const score = (group: typeof groups[number]) => metric === "count" ? group.records.length : Math.round((group.median ?? 0) * 10) / 10;
  const [first, next] = [...groups].sort((a, b) => score(b) - score(a));
  return first && next && score(next) > 0 && (metric === "count" ? first.days : first.bottleDays) >= 2 && score(first) > score(next) ? first.label : null;
}

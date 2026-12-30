import type { BabyRecord } from "./models";
import { ozToMl } from "./care-format";
import { recordDay, zoneParts } from "./tracker";
import { statRows, type StatRange } from "./stat-details";
import type { Bar } from "../components/stat-bars";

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

// Don't single out a winner for a tie, a lone observation or one day's logs. Every count in one block over two days is a clear
// answer; a typical size needs another block's bottles to be larger than.
export function peak(groups: ReturnType<typeof byTime>, metric: "count" | "median") {
  // Sizes compare as shown (to 0.1 mL), so two bottles that read the same can't produce a winner from float drift.
  const score = (group: typeof groups[number]) => metric === "count" ? group.records.length : Math.round((group.median ?? 0) * 10) / 10;
  const [first, next] = [...groups].sort((a, b) => score(b) - score(a));
  return first && next && (metric === "count" || score(next) > 0) && (metric === "count" ? first.days : first.bottleDays) >= 2 && score(first) > score(next) ? first.label : null;
}

/** What a parent asks first: when each kind of log clusters. Each line uses the same rows as its chart below. */
export const busiestLines = [
  { kind: "feeding", filter: "All", label: "Feeds" },
  { kind: "diaper", filter: "Pee", label: "Pee diapers" },
  { kind: "diaper", filter: "Poo", label: "Poo diapers" },
  { kind: "sleep", filter: "All", label: "Sleep starts" },
] as const;

/** Logs that started inside the range. Stats' sleep lookback is left out: a sleep that began before the range isn't a start in it. */
export function patternRows(rows: readonly BabyRecord[], kind: PatternKind, child: string, owner: string, range: StatRange, filter: string) {
  return statRows(rows, kind, child, owner, range, filter).filter(row => Date.parse(row.occurred_at) >= range.from);
}

export function busiest(rows: readonly BabyRecord[], child: string, owner: string, range: StatRange, zone?: string | null) {
  return busiestLines.map(line => {
    const picked = patternRows(rows, line.kind, child, owner, range, line.filter), at = peak(byTime(picked, zone), "count");
    const answer = at ?? (picked.length ? "No clear busiest time yet" : "None logged");
    return { ...line, at, answer, spoken: `${line.label}, ${at ? "busiest " + spokenTime(at) : answer}` };
  });
}

const spokenTime = (label: string) => label.replace(" – ", " to ");
const starts = ["12 am", "4 am", "8 am", "12 pm", "4 pm", "8 pm"];

/** One and many, so VoiceOver says "1 feed" and "2 feeds". */
export type Noun = readonly [one: string, many: string];
const counted = (n: number, [one, many]: Noun) => `${n} ${n === 1 ? one : many}`;
const filterNouns: Record<string, Noun> = {
  Breast: ["nursing session", "nursing sessions"], Bottle: ["bottle feed", "bottle feeds"], Other: ["other feed", "other feeds"],
  "Breast milk": ["breast-milk bottle feed", "breast-milk bottle feeds"], Formula: ["formula feed", "formula feeds"],
  Pee: ["pee diaper", "pee diapers"], Poo: ["poo diaper", "poo diapers"], Dry: ["dry diaper", "dry diapers"],
};
export function timeNoun(kind: PatternKind, filter: string): Noun {
  return filterNouns[filter] ?? (kind === "feeding" ? ["feed", "feeds"] : kind === "sleep" ? ["sleep start", "sleep starts"] : ["diaper", "diapers"]);
}

/** Six bars, one per 4-hour block. Zero is a real count here, so an empty block says 0. */
export function timeBars(groups: ReturnType<typeof byTime>, noun: Noun): Bar[] {
  return groups.map(({ label, records, days }, i) => ({
    key: label, labels: [starts[i], "–" + starts[(i + 1) % 6]], values: [records.length], cap: String(records.length), partial: false,
    spoken: `${spokenTime(label)}. ${counted(records.length, noun)}${records.length ? `, on ${counted(days, ["day", "days"])}` : ""}.`,
  }));
}

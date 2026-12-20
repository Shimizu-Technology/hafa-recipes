import type { Child } from "./models";

/** Past two, where the age card and week-by-week tips end, the visits, shots and results lead a child's home. */
export const olderFrom = 24;

/** Whole calendar months, as the age under their name counts them, so the second birthday itself is the day it changes. */
export function olderChild(child: Pick<Child, "birth_date">, today: Date) {
  return atLeastMonthsOld(child, today, olderFrom);
}

/** Keep the infant care defaults through the toddler years. Visits and growth switch separately at two. */
export function olderCareChild(child: Pick<Child, "birth_date">, today: Date) {
  return atLeastMonthsOld(child, today, 48);
}

export function atLeastMonthsOld(child: Pick<Child, "birth_date">, today: Date, months: number) {
  const [year, month, date] = (child.birth_date ?? "").split("-").map(Number);
  if (!year || !month || !date) return false;
  return (today.getFullYear() - year) * 12 + today.getMonth() + 1 - month - (today.getDate() < date ? 1 : 0) >= months;
}

export type HomeLine = "visit" | "growth" | "stats" | "shots" | "firsts" | "birth" | "results" | "summary" | "care" | "journal" | "lists";

/**
 * The order of a child's home, as two groups: what leads, then the rest. A baby's lead with what changes week to week; an
 * older child's with their visits, shots, tests and the doctor's page, and their baby years stay under it, nothing dropped.
 * Before the birth there are no results, Stats or care logs to open yet. Stats sits by Growth: both are numbers over time. Journal and lists open on this child too (#1206), last.
 */
export function homeOrder(born: boolean, older: boolean): [HomeLine[], HomeLine[]] {
  if (!born) return [["visit", "growth", "shots", "firsts"], []];
  return older
    ? [["visit", "shots", "results", "summary", "growth", "stats", "firsts"], ["birth", "care", "journal", "lists"]]
    : [["visit", "growth", "stats", "shots", "firsts", "birth"], ["results", "care", "summary", "journal", "lists"]];
}

import { expect, it, vi } from "vitest";
vi.mock("expo-crypto", () => ({ randomUUID: () => "id" }));
import { atLatest, choiceWindow, customDraft, singleDay, stepView, viewAround, viewChoice, viewDays, viewTitle, type StatsView } from "./stats-choice";

// Noon on Dec 10 in Guam (UTC+10).
const now = new Date("2026-12-10T02:00:00Z"), zone = "Pacific/Guam", today = "2026-12-10", at = (iso: string) => Date.parse(iso);
const day = (key: string | null = null): StatsView => ({ unit: "day", day: key }), week = (key: string | null = null): StatsView => ({ unit: "week", day: key }), month = (key: string | null = null): StatsView => ({ unit: "month", day: key });

it("is one calendar day, or the 7 or 30 days counted back from today", () => {
  expect(viewDays(day(), today)).toEqual({ from: today, to: today });
  expect(viewDays(day("2026-12-09"), today)).toEqual({ from: "2026-12-09", to: "2026-12-09" });
  expect(viewDays(week(), today)).toEqual({ from: "2026-12-04", to: today });
  expect(viewDays(month(), today)).toEqual({ from: "2026-11-11", to: today });
  // A day anywhere in a week opens that same week: none overlap, and none are skipped.
  for (const key of ["2026-12-03", "2026-11-30", "2026-11-27"]) expect(viewDays(week(key), today)).toEqual({ from: "2026-11-27", to: "2026-12-03" });
  expect(viewDays(week("2026-12-04"), today).to).toBe(today);
  expect(viewDays(month("2026-11-10"), today)).toEqual({ from: "2026-10-12", to: "2026-11-10" });
});
it("asks the API for calendar days, one day as the same start and end", () => {
  expect(viewChoice(day("2026-12-09"), today)).toEqual({ range: "custom", from: "2026-12-09", to: "2026-12-09" });
  expect(viewChoice({ unit: "custom", from: "2026-12-01", to: "2026-12-03" }, today)).toEqual({ range: "custom", from: "2026-12-01", to: "2026-12-03" });
  expect([singleDay(day(), today), singleDay(week(), today), singleDay({ unit: "custom", from: "2026-12-02", to: "2026-12-02" }, today)]).toEqual([today, null, "2026-12-02"]);
});
it("steps by its own length, back over months and years, and never past today", () => {
  expect(stepView(day(), today, -1)).toEqual(day("2026-12-09"));
  expect(stepView(day("2026-12-09"), today, 1)).toEqual(day());
  expect(stepView(day(), today, 1)).toEqual(day());
  expect(stepView(day("2027-01-01"), "2027-01-02", -1)).toEqual(day("2026-12-31"));
  let view = week();
  const ends = [0, 1, 2].map(() => { view = stepView(view, today, -1); return viewDays(view, today); });
  expect(ends).toEqual([{ from: "2026-11-27", to: "2026-12-03" }, { from: "2026-11-20", to: "2026-11-26" }, { from: "2026-11-13", to: "2026-11-19" }]);
  expect(atLatest(view, today)).toBe(false);
  for (let n = 0; n < 3; n++) view = stepView(view, today, 1);
  expect(view).toEqual(week());
  expect(atLatest(view, today)).toBe(true);
});
it("follows the date past midnight on today, and stays on a day she stepped to", () => {
  expect(viewDays(day(), "2026-12-11").to).toBe("2026-12-11");
  expect(viewDays(day("2026-12-09"), "2026-12-11").to).toBe("2026-12-09");
  expect(viewAround("day", today, today)).toEqual(day());
});
it("names each view plainly, with the year once it isn't this one", () => {
  expect(viewTitle({ unit: "day", day: null }, today)).toMatchObject({ title: "Today", detail: "Thu, Dec 10", spoken: "Today, Thursday, December 10", note: "So far, since midnight" });
  expect(viewTitle({ unit: "day", day: "2026-12-09" }, today)).toMatchObject({ title: "Yesterday", detail: "Wed, Dec 9", note: "Midnight to midnight" });
  expect(viewTitle({ unit: "day", day: "2025-12-31" }, today).title).toContain("2025");
  expect(viewTitle({ unit: "week", day: null }, today)).toMatchObject({ title: "Last 7 days", detail: "Dec 4 – Dec 10" });
  expect(viewTitle({ unit: "week", day: "2026-12-03" }, today)).toMatchObject({ title: "Nov 27 – Dec 3", detail: "7 days" });
});

it("says the year once across a past year, so the dates fit between the arrows", () => {
  const title = (view: StatsView, on: string) => viewTitle(view as Parameters<typeof viewTitle>[0], on);
  expect(title(week("2025-12-27"), "2026-01-03").title).toBe("Dec 21–27, 2025");
  expect(title(week(), "2026-01-03").detail).toBe("Dec 28, 2025 – Jan 3");
  expect(title(month("2025-12-04"), "2026-01-03").title).toBe("Nov 5 – Dec 4, 2025");
  expect(title(week("2026-01-03"), "2027-01-09").title).toMatch(/^Dec \d+, 2025 – Jan \d+, 2026$/);
  // VoiceOver hears both dates whole.
  expect(title(week("2025-12-27"), "2026-01-03").spoken).toBe("7 days, Dec 21, 2025 to Dec 27, 2025");
});

it("works out the window the API reads, in whole days on the family's clock", () => {
  expect(choiceWindow(day(), now, zone)).toEqual({ from: at("2026-12-09T14:00:00Z"), to: now.getTime(), statsFrom: at("2026-12-09T14:00:00Z") });
  expect(choiceWindow(day("2026-12-09"), now, zone)).toEqual({ from: at("2026-12-08T14:00:00Z"), to: at("2026-12-09T14:00:00Z"), statsFrom: at("2026-12-08T14:00:00Z") });
  expect(choiceWindow(week(), now, zone)?.from).toBe(at("2026-12-03T14:00:00Z"));
  expect(choiceWindow(month(), now, zone)?.from).toBe(at("2026-11-10T14:00:00Z"));
  // Still Dec 9 in New York at that instant, so yesterday there is the 8th.
  expect(choiceWindow(day("2026-12-08"), now, "America/New_York")).toMatchObject({ from: at("2026-12-08T05:00:00Z"), to: at("2026-12-09T05:00:00Z") });
});
it("is a 25 or 23 hour day when the clocks change, and starts at 1:00 when midnight is skipped", () => {
  const hours = (key: string, timeZone: string) => { const range = choiceWindow(day(key), now, timeZone)!; return (range.to - range.from) / 3_600_000; };
  expect(hours("2026-11-01", "America/New_York")).toBe(25);
  expect(hours("2026-03-08", "America/New_York")).toBe(23);
  expect(hours("2026-09-06", "America/Santiago")).toBe(23);
  expect(choiceWindow(day("2026-09-06"), now, "America/Santiago")!.from).toBe(at("2026-09-06T04:00:00Z"));
});

it("ends custom dates at the last day's midnight, or now when they run through today", () => {
  const custom = (from: string, to: string): StatsView => ({ unit: "custom", from, to });
  expect(choiceWindow(custom("2026-12-01", "2026-12-03"), now, zone))
    .toEqual({ from: at("2026-11-30T14:00:00Z"), to: at("2026-12-03T14:00:00Z"), statsFrom: at("2026-11-30T14:00:00Z") });
  expect(choiceWindow(custom("2026-12-08", today), now, zone)?.to).toBe(now.getTime());
  expect(choiceWindow(custom("2026-12-05", "2026-12-01"), now, zone)).toBeNull();
  expect(choiceWindow(custom("2026-12-11", "2026-12-12"), now, zone)).toBeNull();
});
it("has nothing at the stroke of midnight for today only", () => {
  expect(choiceWindow(day(), new Date("2026-12-09T14:00:00Z"), zone)).toBeNull();
});
it("starts custom dates at the last two weeks until she picks her own", () => {
  expect(customDraft(null, today)).toEqual({ from: "2026-11-27", to: today });
  expect(customDraft({ from: "2026-12-01", to: "2026-12-02" }, today)).toEqual({ from: "2026-12-01", to: "2026-12-02" });
});

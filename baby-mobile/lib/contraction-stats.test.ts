import { describe, expect, it } from "vitest";
import { callSheet, callSheetText, clockWords, currentSession, fewestForAverage, firstToday, firstTodayWords, fullWords, lengthWords, minutesNumber, minutesWords, notesWords, nowStats, ownContractions, sessionStats, spreadWords, stickyPosition, stretchBreakMs, strongWords, trendOf, trendWords, whereWords, windowStats, withGaps, withTimerEnd } from "./contractions";
import { breakSpoken, breakWords, daysPerPage, earlierGroups, hourGroups, hourLabel, hourOpen, oneListItems, type ListItem, roughMinutes, roughSeconds, rowDuration, spanLabel, stretchWords, keepShown, ruleBeside, spacingPoints, spacingSummary, timingHint } from "./contraction-stats";
import { leonNow, leonRows, leonTimeZone } from "./contraction-fixtures";
import { optimisticRecord, type BabyRecord } from "./models";
import { defaultRule } from "./labor-rule";

const base = new Date("2026-12-12T10:00:00.000Z").getTime(), minute = 60_000;
/** A contraction `ago` minutes before `base`, `seconds` long (none: never stopped), by `who`. */
const row = (id: string, ago: number, seconds?: number, who?: string): BabyRecord => ({
  ...optimisticRecord({ id, kind: "contraction", title: "Contraction", body: "", child_id: "baby", occurred_at: new Date(base - ago * minute).toISOString(),
    data: seconds === undefined ? {} : { end_at: new Date(base - ago * minute + seconds * 1000).toISOString() } }), revision: 1, ...(who ? { created_by: who } : {}) });
const list = (rows: BabyRecord[]) => ownContractions(rows, "baby");
const now = new Date(base);

describe("the last hour and the last 30 minutes", () => {
  it("counts the stopped ones that started inside each window, a start exactly at its edge included", () => {
    const rows = list([row("a", 2, 40), row("b", 30, 40), row("c", 30.01, 40), row("d", 60, 40), row("e", 60.01, 40)]);
    expect(windowStats(rows, now, 30 * minute).count).toBe(2);
    expect(windowStats(rows, now, 60 * minute).count).toBe(4);
    expect(nowStats(rows, now).half.count).toBe(2);
    expect(nowStats(rows, now).hour.count).toBe(4);
    // The hour before takes over where the last hour ends, without counting its edge twice.
    expect(nowStats(rows, now).before.count).toBe(1);
  });
  it("measures spacing start to start, and lengths of the stopped ones", () => {
    const rows = list([row("a", 0, 50), row("b", 4, 40), row("c", 8, 30)]);
    expect(windowStats(rows, now, 60 * minute)).toMatchObject({ count: 3, averageApart: 240, averageSeconds: 40 });
  });
  it("shows no average with fewer than 3", () => {
    expect(fewestForAverage).toBe(3);
    const two = windowStats(list([row("a", 0, 50), row("b", 4, 40)]), now, 60 * minute);
    expect(two).toMatchObject({ count: 2, averageApart: undefined, averageSeconds: undefined });
    expect(spreadWords(two)).toBe("2 contractions, too few to average");
    expect(spreadWords(windowStats([], now, 60 * minute))).toBe("no contractions timed");
  });
  it("leaves out one still being timed, and one never stopped", () => {
    const rows = list([row("running", 0.5), row("a", 4, 40), row("b", 8, 40), row("forgotten", 45), row("c", 12, 40)]);
    expect(windowStats(rows, now, 60 * minute)).toMatchObject({ count: 3, averageApart: 240, averageSeconds: 40 });
  });
  it("counts both parents' rows, as the list shows them: the screen doesn't merge two phones' timings of one contraction", () => {
    // Leon and Kami both timed the 4-minute one. The list shows two rows, so the count is 4, and its spacing has a 10-second gap in it.
    const rows = list([row("k1", 0, 40, "kami"), row("k2", 4, 40, "kami"), row("l2", 4 - 10 / 60, 40, "leon"), row("k3", 8, 40, "kami")]);
    expect(windowStats(rows, now, 60 * minute).count).toBe(4);
    expect(windowStats(rows, now, 60 * minute).count).toBe(rows.length);
  });
  it("is the same whatever the family's time zone: windows are instants, not clock times", () => {
    const rows = leonRows();
    expect(nowStats(rows, leonNow)).toEqual(nowStats(rows.map((one) => ({ ...one, occurred_at: new Date(one.occurred_at).toISOString() })), leonNow));
    expect(nowStats(rows, leonNow).hour.count).toBe(16);
  });
});

describe("breaks", () => {
  it("are over 20 minutes start to start, and no average counts them", () => {
    expect(stretchBreakMs).toBe(20 * minute);
    const at = list([row("a", 0, 40), row("b", 20, 40), row("c", 25, 40)]), over = list([row("a", 0, 40), row("b", 20.5, 40), row("c", 25.5, 40)]);
    // A 20-minute gap is spacing; a second more is a break.
    expect(windowStats(at, now, 60 * minute).averageApart).toBe((20 * 60 + 5 * 60) / 2);
    expect(windowStats(over, now, 60 * minute).averageApart).toBeUndefined();
    expect(sessionStats(over)).toMatchObject({ averageApart: 300, breaks: 1 });
    expect(withGaps(over).map((gap) => [gap.apart, gap.breakBefore])).toEqual([[undefined, 1230], [300, undefined], [undefined, undefined]]);
  });
  it("read as a divider", () => {
    expect(breakWords(49 + 50 / 60)).toBe("Break of 50 minutes");
    expect(breakWords(70)).toBe("Break of 1 hour 10 minutes");
    expect(breakSpoken(49 + 50 / 60)).toBe("Break of 50 minutes");
    expect(breakSpoken(70)).toBe("Break of 1 hour 10 minutes");
  });
});

describe("the trend", () => {
  const spread = (averageApart?: number) => ({ count: 5, averageApart });
  it("compares the last hour's spacing with the hour before's, only when both have averages", () => {
    expect(trendOf(spread(212), spread(270))).toBe("closer");
    expect(trendOf(spread(300), spread(240))).toBe("farther");
    expect(trendOf(spread(250), spread(260))).toBe("same");
    expect(trendOf(spread(212), spread(undefined))).toBeUndefined();
    expect(trendOf(spread(undefined), spread(270))).toBeUndefined();
  });
  it("says only what was measured", () => {
    expect(Object.values(trendWords)).toEqual(["Closer together than the hour before", "Farther apart than the hour before", "About the same spacing as the hour before"]);
  });
});

describe("hours", () => {
  it("labels an hour as a clock reads it", () => {
    expect(hourLabel(19)).toBe("7–8 PM");
    expect(hourLabel(11)).toBe("11 AM–12 PM");
    expect(hourLabel(23)).toBe("11 PM–12 AM");
    expect(hourLabel(0)).toBe("12–1 AM");
  });
  it("groups by the family's hour, newest first, with each hour's count and averages", () => {
    const groups = hourGroups(leonRows(), leonTimeZone);
    expect(groups.map((group) => group.label)).toEqual(["8 PM", "7 PM", "6 PM", "5 PM"]);
    expect(groups.map((group) => group.stats.count)).toEqual([8, 13, 4, 10]);
    // Each row's own gap back: five of 2:00, then three of 3:50 (the last back to 7:59:30, in the hour before).
    // 2:41 is under 3 minutes, so the nearest half minute: "~2½ min". The exact values are what VoiceOver says.
    expect(groups[0].header).toBe("8 PM · 8 · every ~2½ min · ~40 sec each");
    expect(groups[0].parts.filter((part) => part.bold).map((part) => part.text)).toEqual(["8", "~2½ min", "~40 sec"]);
    expect(groups[1].header).toMatch(/^7 PM · 13 · every ~\d+ min · ~\d+ sec each$/);
    expect(groups[0].spoken).toBe("8 to 9 PM, 8 contractions, about 2 minutes 41 seconds apart, about 40 seconds long");
  });
  it("gives no averages to an hour with fewer than 3", () => {
    const groups = hourGroups(list([row("a", 1, 40), row("b", 5, 40), row("c", 70, 40), row("d", 74, 40), row("e", 78, 40)]), "UTC");
    expect(groups.map((group) => group.header)).toEqual(["9 AM · 2 contractions", "8 AM · 3 · every ~4 min · ~40 sec each"]);
  });
  it("puts a break inside its hour, or between two hours, never as spacing on a row", () => {
    const groups = hourGroups(leonRows(), leonTimeZone), six = groups[2];
    // 6:55 back to 6:05 is all inside 6–7 PM.
    expect(six.items.map((item) => item.kind === "row" ? item.row.apart === undefined ? "row" : `row ${clockWords(item.row.apart)}` : breakWords(item.gap.minutes)))
      .toEqual(["row 4:30", "row", "Break of 50 minutes", "row 4:30", "row 4:40"]);
    expect(groups.some((group) => group.breakAfter)).toBe(false);
    // 9:55 back to 8:50 crosses the hour: between them, so it shows whichever is open.
    const across = hourGroups(list([row("a", 1, 40), row("b", 5, 40), row("c", 70, 40)]), "UTC");
    expect(across[0].breakAfter?.minutes).toBe(65);
    expect(across.flatMap((group) => group.items).filter((item) => item.kind === "break")).toEqual([]);
  });
  it("keeps the newest hour, and any hour with one of the newest 5, open and pinned; older ones are closed until opened, for this visit", () => {
    const groups = hourGroups(leonRows(), leonTimeZone);
    expect(groups.map((group) => group.pinned)).toEqual([true, false, false, false]);
    expect(groups.map((group) => hourOpen(group, {}))).toEqual([true, false, false, false]);
    expect(groups.map((group) => hourOpen(group, { [groups[2].key]: true }))).toEqual([true, false, true, false]);
    // Closing the newest does nothing.
    expect(hourOpen(groups[0], { [groups[0].key]: false })).toBe(true);
    // Just past the hour, the hour before still holds the newest few, so they never fold away.
    expect(keepShown).toBe(5);
    const turn = hourGroups(list([row("new", 0, 40), row("a", 3, 40), row("b", 6, 40), row("c", 9, 40), row("d", 12, 40), row("e", 15, 40)]), "UTC");
    expect(turn.map((group) => [group.label, group.stats.count, group.pinned])).toEqual([["10 AM", 1, true], ["9 AM", 5, true]]);
  });
  it("follows the family's clock, not the phone's, including a half-hour zone", () => {
    const rows = list([row("a", 0, 40), row("b", 20, 40), row("c", 40, 40)]);
    expect(hourGroups(rows, "UTC").map((group) => group.label)).toEqual(["10 AM", "9 AM"]);
    expect(hourGroups(rows, "Pacific/Guam").map((group) => group.label)).toEqual(["8 PM", "7 PM"]);
    // Kolkata is UTC+5:30: 10:00 UTC is 3:30 PM there, 9:40 and 9:20 are 3:10 and 2:50 PM.
    expect(hourGroups(rows, "Asia/Kolkata").map((group) => [group.label, group.stats.count])).toEqual([["3 PM", 2], ["2 PM", 1]]);
    // A zone that can't be read falls back to the phone's clock rather than failing.
    expect(hourGroups(rows, "Not/AZone").flatMap((group) => group.items)).toHaveLength(3);
  });
});

describe("her rule beside her numbers", () => {
  it("gives the rule and the same window of her timing in the same units, and nothing about whether one meets the other", () => {
    const words = ruleBeside(defaultRule, leonRows(), leonNow);
    // Exact minutes and seconds in short form, never "3.5 minutes"; VoiceOver hears the long form.
    expect(words).toEqual({ rule: "Your rule: 5 min apart · 1 min long · for 1 hour.", timing: "Last hour: about 3 min 32 sec apart · about 39 sec long · timed for 54 min.",
      spoken: "Your rule: 5 minutes apart, 1 minute long, for 1 hour. Last hour: about 3 minutes 32 seconds apart, about 39 seconds long, timed for 54 minutes." });
    expect(ruleBeside({ apart_min: 3, long_min: 1, hours: 2 }, leonRows(), leonNow).rule).toBe("Your rule: 3 min apart · 1 min long · for 2 hours.");
    expect(ruleBeside({ apart_min: 3, long_min: 1, hours: 2 }, leonRows(), leonNow).timing).toMatch(/^Last 2 hours: about \d+ min( \d+ sec)? apart · about \d+ sec long · timed for \d+ min\.$/);
    // Whose rule, as the rest of the timer says it.
    expect(ruleBeside(defaultRule, leonRows(), leonNow, { name: "Kami" }).rule).toBe("Kami’s rule: 5 min apart · 1 min long · for 1 hour.");
    expect(ruleBeside(defaultRule, leonRows(), leonNow, "neutral").rule).toBe("The rule: 5 min apart · 1 min long · for 1 hour.");
    expect(ruleBeside(defaultRule, leonRows(), leonNow, { name: "Kami" }).spoken).toMatch(/^Kami’s rule: 5 minutes apart/);
    expect(ruleBeside(defaultRule, [], leonNow).timing).toBe("Last hour: 0 contractions timed, too few to average.");
  });
});

describe("the spacing chart", () => {
  it("plots the last 2 hours' spacing, with a break as a gap in the line, and says which way it went", () => {
    const points = spacingPoints(leonRows(), leonNow);
    // 6:23 PM is the edge, so 6:55 is the first in it, and the first point is 6:59:30, 4:30 after it.
    expect(points[0]).toMatchObject({ afterBreak: false, apart: 270 });
    expect(points.at(-1)).toMatchObject({ apart: 120 });
    expect(spacingSummary(points)).toMatch(/^Spacing over the last 2 hours, getting closer: from about 4 minutes 43 seconds to about 2 minutes 31 seconds apart$/);
    expect(spacingSummary([])).toBe("Spacing over the last 2 hours: too few to show a pattern");
  });
});

describe("Leon's phone, Dec 12 at 8:23 PM", () => {
  const rows = leonRows(), sheet = callSheet(rows, { week: 40, day: 2 }, leonNow, leonTimeZone);
  it("was 5:28 apart before: the session's span over its gaps, the break and all", () => {
    expect(rows).toHaveLength(35);
    const span = (new Date(rows[0].occurred_at).getTime() - new Date(rows[34].occurred_at).getTime()) / 1000 / 34;
    expect(clockWords(span)).toBe("5:28");
  });
  it("now leads with the last hour: 16, about 3:32 apart, about 0:39 long, closer together than the hour before", () => {
    const { hour, half, before, trend } = nowStats(rows, leonNow);
    expect(hour.count).toBe(16);
    expect(clockWords(hour.averageApart!)).toBe("3:32");
    expect(clockWords(hour.averageSeconds!)).toBe("0:39");
    expect([half.count, clockWords(half.averageApart!), clockWords(half.averageSeconds!)]).toEqual([10, "2:50", "0:40"]);
    expect([before.count, clockWords(before.averageApart!)]).toEqual([7, "4:30"]);
    expect(trend).toBe("closer");
  });
  it("leaves the 50-minute break out of the session's spacing", () => {
    expect(clockWords(sessionStats(rows).averageApart!)).toBe("4:08");
    expect(sessionStats(rows).breaks).toBe(1);
  });
  it("gives the call sheet the last hour, the last 30 minutes and the trend first, and never 5:28", () => {
    const text = callSheetText(sheet);
    expect(text).toBe([
      "Contraction timing",
      "Pregnancy: 40 weeks 2 days",
      "Last hour: 16 contractions, about 3 minutes 32 seconds apart, about 39 seconds long",
      "Last 30 minutes: 10 contractions, about 2 minutes 50 seconds apart, about 40 seconds long",
      "Closer together than the hour before",
      "Spacing is measured start to start.",
      "First contraction today: 5:15 PM",
      "Timed since 5:15 PM",
      "Since then: 35 contractions, average apart 4 minutes 8 seconds (1 break over 20 minutes left out), average length 39 seconds",
      "Last 5, newest first:",
      "8:21 PM, 34 seconds long, 2 minutes apart",
      "8:19 PM, 41 seconds long, 2 minutes apart",
      "8:17 PM, 44 seconds long, 2 minutes apart",
      "8:15 PM, 36 seconds long, 2 minutes apart",
      "8:13 PM, 42 seconds long, 2 minutes apart",
    ].join("\n"));
    expect(text).not.toMatch(/5:28|5 min 28 sec|5 minutes 28 seconds/);
  });
  it("marks a row across the break with the break, not its gap", () => {
    // At 7 PM: 6:55, then the 12 before the break.
    const after = callSheet(rows.slice(-13), null, new Date("2026-12-12T09:00:00.000Z"), leonTimeZone);
    expect(after.recent.map((line) => line.breakBefore === undefined ? "" : "break")).toContain("break");
    expect(callSheetText(after)).toContain("6:55 PM, 40 seconds long, after a break of 50 minutes");
  });
});

describe("words", () => {
  it("never reassure, never judge against her rule, and never say 'not yet' or 'met'", () => {
    const rows = leonRows(), sheet = callSheet(rows, { week: 40, day: 2 }, leonNow, leonTimeZone), beside = ruleBeside(defaultRule, rows, leonNow);
    const all = [callSheetText(sheet), beside.rule, beside.timing, timingHint, ...Object.values(trendWords), spacingSummary(spacingPoints(rows, leonNow)),
      ...hourGroups(rows, leonTimeZone).flatMap((group) => [group.header, group.spoken]), spreadWords({ count: 2 }), callSheetText(callSheet(rows.slice(0, 2), null, leonNow, leonTimeZone))].join("\n");
    expect(all).not.toMatch(/not yet|\bmet\b|not met|too early|too soon|keep waiting|no need|don’t need|don't need|you’re okay|you are okay|normal|fine|✓|✔/i);
  });
});

describe("her notes: how strong, and where she was (item 7)", () => {
  it("counts the strong ones and where she was in the window, and words them as counts, never a reading", async () => {
    const { leonLaterNow, leonLaterRows } = await import("./contraction-fixtures");
    const rows = leonLaterRows(), hour = windowStats(rows, leonLaterNow, 60 * minute);
    expect([hour.count, hour.marked, hour.strong, hour.up, hour.lying]).toEqual([13, 2, 2, 0, 0]);
    expect(strongWords(hour)).toBe("Strong: 2 of 13");
    expect(notesWords(hour)).toBe("2 of 13 marked strong");
    // Unmarked, there's nothing to say.
    expect(strongWords(windowStats(leonRows(), leonNow, 60 * minute))).toBe("");
    expect(notesWords(windowStats(leonRows(), leonNow, 60 * minute))).toBe("");
  });
  it("says where she was from the ones she said", () => {
    expect(whereWords({ up: 0, lying: 0 })).toBe("");
    expect(whereWords({ up: 0, lying: 5 })).toBe("lying down");
    expect(whereWords({ up: 3, lying: 0 })).toBe("up and moving");
    expect(whereWords({ up: 1, lying: 12 })).toBe("mostly lying down");
    expect(whereWords({ up: 9, lying: 2 })).toBe("mostly up and moving");
    expect(whereWords({ up: 2, lying: 2 })).toBe("some up and moving, some lying down");
    const rows = list([row("a", 0, 40), row("b", 4, 40), row("c", 8, 40), row("d", 12, 40)]).map((one, index) => ({ ...one, data: { ...one.data, position: index ? "lying" as const : "up" as const, ...(index < 2 ? { strength: "strong" as const } : {}) } }));
    expect(notesWords(windowStats(rows, now, 60 * minute))).toBe("2 of 4 marked strong; mostly lying down");
  });
  it("keeps 8:28 to 8:46 PM, 17:57, as spacing, not a break", async () => {
    const { leonLaterRows } = await import("./contraction-fixtures");
    const gaps = withGaps(leonLaterRows()), at846 = gaps.find((gap) => gap.record.id === "dec12-later-1")!;
    expect([at846.apart, at846.breakBefore]).toEqual([17 * 60 + 57, undefined]);
    expect(sessionStats(leonLaterRows()).breaks).toBe(1);
  });
  it("adds the strong count to its hour's header, rings them on the chart, and gives the call sheet her notes", async () => {
    const { leonLaterNow, leonLaterRows, leonTimeZone: zone } = await import("./contraction-fixtures");
    const rows = leonLaterRows(), groups = hourGroups(rows, zone);
    expect(groups[0].header).toMatch(/^8 PM · 13 · every ~\d+(½)? min · ~\d+ sec each · 2 strong$/);
    expect(groups[0].spoken).toMatch(/, 2 marked strong$/);
    expect(groups[1].header).not.toContain("strong");
    const points = spacingPoints(rows, leonLaterNow);
    expect(points.filter((point) => point.strong).map((point) => point.apart)).toEqual([17 * 60 + 57, 5 * 60]);
    expect(spacingSummary(points)).toMatch(/, 2 marked strong$/);
    const text = callSheetText(callSheet(rows, { week: 40, day: 2 }, leonLaterNow, zone));
    expect(text.split("\n").slice(2, 4)).toEqual([expect.stringMatching(/^Last hour: 13 contractions, about \d minutes( \d+ seconds)? apart, about \d+ seconds long$/), "Last hour notes: 2 of 13 marked strong"]);
    expect(text).not.toMatch(/not yet|\bmet\b|severe|worse|normal|fine|should/i);
  });
  it("starts the next one where she last said she was", () => {
    expect(stickyPosition([])).toBeUndefined();
    const rows = list([row("new", 0, 40), row("old", 5, 40)]);
    expect(stickyPosition(rows)).toBeUndefined();
    expect(stickyPosition([{ ...rows[0], data: { ...rows[0].data, position: "lying" } }, rows[1]])).toBe("lying");
    // Cleared on the newest: cleared for the next.
    expect(stickyPosition([{ ...rows[0], data: { ...rows[0].data, position: null } }, { ...rows[1], data: { ...rows[1].data, position: "up" } }])).toBeUndefined();
  });
  it("keeps her notes through an edit of a timed contraction on this phone", () => {
    const stored = { data: { end_at: "2026-12-12T10:00:40.000Z", session_actions: [{ id: "s", action: "finish" as const, at: "2026-12-12T10:00:40.000Z" }] } };
    expect(withTimerEnd({ end_at: "x", strength: "strong", position: "up" }, stored)).toMatchObject({ strength: "strong", position: "up", end_at: "2026-12-12T10:00:40.000Z" });
  });
});

describe("every contraction, earlier ones included (item 8)", () => {
  it("lists Leon's 4:21 AM one under Earlier today, closed, with its own line, and leaves the now numbers alone", async () => {
    const { leonDayRows } = await import("./contraction-fixtures");
    const rows = leonDayRows(), session = currentSession(rows, leonNow), groups = earlierGroups(rows, session, leonNow, leonTimeZone);
    expect(session).toHaveLength(35);
    expect(groups.today.map((one) => [one.summary, one.pinned, one.rows.length])).toEqual([["4:21 AM · 1 contraction · 52 sec", false, 1]]);
    expect(groups.today[0].spoken).toBe("4:21 AM, 1 contraction, 52 seconds long");
    expect(groups.days).toEqual([]);
    // The last hour, the trend and the session are as before.
    expect(nowStats(session, leonNow)).toEqual(nowStats(leonRows(), leonNow));
    expect(sessionStats(session).count).toBe(35);
  });
  it("tells the call sheet when the first one today was, and since when this stretch has been timed", async () => {
    const { leonDayRows } = await import("./contraction-fixtures");
    const rows = leonDayRows(), session = currentSession(rows, leonNow), text = callSheetText(callSheet(session, { week: 40, day: 2 }, leonNow, leonTimeZone, false, rows));
    expect(text).toContain("\nFirst contraction today: 4:21 AM\nTimed since 5:15 PM\nSince then: 35 contractions");
    expect(text).toContain("Last hour: 16 contractions, about 3 minutes 32 seconds apart, about 39 seconds long");
    expect(firstToday(rows, leonNow, leonTimeZone)?.id).toBe("dec12-early");
    // In UTC the same instants fall on Dec 11 and Dec 12 differently: 4:21 AM Guam is 6:21 PM on Dec 11 there.
    expect(firstToday(rows, leonNow, "UTC")?.occurred_at).toBe("2026-12-12T07:15:00.000Z");
  });
  it("sums a stretch of several as its time span, count, spacing and length", () => {
    const rows = list([row("c", 0, 50), row("b", 6, 40), row("a", 12, 45)]);
    expect(stretchWords(rows, "UTC").summary).toBe("9:48 AM · 3 · every ~6 min · ~45 sec each");
    expect(stretchWords(rows, "UTC").spoken).toBe("9:48 to 10:00 AM, 3 contractions, about 6 minutes apart, about 45 seconds long");
    expect(spanLabel(Date.parse("2026-12-12T11:40:00Z"), Date.parse("2026-12-12T12:10:00Z"), "UTC")).toBe("11:40 AM–12:10 PM");
  });
  it("groups earlier days by the day each stretch started, newest first, a stretch past midnight under the day it began", async () => {
    const { earlierDayRows } = await import("./contraction-fixtures");
    const rows = earlierDayRows(4), groups = earlierGroups(rows, [], leonNow, leonTimeZone);
    expect(groups.today).toEqual([]);
    expect(groups.days.map((day) => day.summary)).toEqual([
      "Fri, Dec 11 · 3 contractions · 1 stretch",
      // 11:50 PM to 12:02 AM: it began on Dec 10, so it stays whole there.
      "Thu, Dec 10 · 6 contractions · 2 stretches",
      "Wed, Dec 9 · 3 contractions · 1 stretch",
      "Tue, Dec 8 · 3 contractions · 1 stretch",
    ]);
    expect(groups.days[1].stretches.map((one) => one.summary)).toEqual(["11:50 PM · 3 · every ~6 min · ~45 sec each", "1:10 PM · 3 · every ~6 min · ~45 sec each"]);
    expect(groups.days[1].stretches[0].spoken).toBe("11:50 PM to 12:02 AM, 3 contractions, about 6 minutes apart, about 45 seconds long");
    expect(groups.days[1].spoken).toBe("Thu, Dec 10, 6 contractions, 2 stretches");
    // With nothing going now, the newest stretch is open and stays open; the rest are closed.
    expect(groups.days.map((day) => day.pinned)).toEqual([true, false, false, false]);
    expect(groups.days[0].stretches[0].pinned).toBe(true);
    expect(daysPerPage).toBe(7);
    // On a Los Angeles clock (18 hours behind Guam) every stretch starts a day earlier or so, and Dec 11's 1:10 PM joins
    // the midnight one on Dec 10: the family's zone decides the day, never the phone's.
    expect(earlierGroups(rows, [], leonNow, "America/Los_Angeles").days.map((day) => day.summary)).toEqual([
      "Thu, Dec 10 · 6 contractions · 2 stretches", "Wed, Dec 9 · 3 contractions · 1 stretch", "Tue, Dec 8 · 3 contractions · 1 stretch", "Mon, Dec 7 · 3 contractions · 1 stretch"]);
  });
  it("never folds the newest stretch: with a session going it's the current list; without one it's pinned open", async () => {
    const { leonDayRows } = await import("./contraction-fixtures");
    const later = new Date(leonNow.getTime() + 3 * 60 * 60_000), rows = leonDayRows();
    expect(currentSession(rows, later)).toEqual([]);
    const groups = earlierGroups(rows, [], later, leonTimeZone);
    expect(groups.today.map((one) => [one.rows.length, one.pinned])).toEqual([[35, true], [1, false]]);
    expect(hourOpen(groups.today[0], {})).toBe(true);
    expect(hourOpen(groups.today[1], {})).toBe(false);
  });
});

describe("each contraction once (Neon on #1095)", () => {
  const at = (minutes: number, seconds = 0) => new Date(Date.UTC(2026, 11, 12, 10, 0, 0) + minutes * 60_000 + seconds * 1000).toISOString();
  const row = (id: string, start: string, lengthSeconds: number | undefined, by: string): BabyRecord => ({
    id, kind: "contraction", child_id: "c", occurred_at: start, created_by: by,
    data: lengthSeconds === undefined ? {} : { end_at: new Date(new Date(start).getTime() + lengthSeconds * 1000).toISOString() },
  } as unknown as BabyRecord);
  it("counts a contraction both parents timed once, keeping the longer stopped save", async () => {
    const { onceEach } = await import("./contractions");
    const k1 = row("k1", at(8), 40, "kami"), l1 = row("l1", at(7, 50), 55, "leon"), k2 = row("k2", at(4), 40, "kami"), k3 = row("k3", at(0), 40, "kami");
    const kept = onceEach([k1, l1, k2, k3]);
    expect(kept.map((r) => r.id)).toEqual(["l1", "k2", "k3"]);
    const stats = windowStats(kept, new Date(at(10)), 60 * 60_000);
    expect(stats.count).toBe(3);
  });
  it("keeps a stopped save over one with no end, and never chains past a minute", async () => {
    const { onceEach } = await import("./contractions");
    expect(onceEach([row("run", at(5, 30), undefined, "leon"), row("done", at(5), 45, "kami")]).map((r) => r.id)).toEqual(["done"]);
    // 50 s, then another 50 s: the third is over a minute from the one kept, so it's its own contraction.
    expect(onceEach([row("a", at(2, 40), 30, "kami"), row("b", at(1, 50), 30, "leon"), row("c", at(1), 30, "kami")]).map((r) => r.id)).toEqual(["a", "c"]);
  });
});

describe("Neon's review of #1095", () => {
  it("counts and averages only stopped ones in a header, and still lists one that's timing", () => {
    const rows = list([row("running", 0.5), row("a", 4, 40), row("b", 8, 40), row("c", 12, 40)]), [group] = hourGroups(rows, "UTC", now);
    expect(group.items.filter((item) => item.kind === "row")).toHaveLength(4);
    expect(group.header).toBe("9 AM · 3 · every ~4 min · ~40 sec each");
    const [alone] = hourGroups(list([row("running", 0.5)]), "UTC", now);
    expect(alone.header).toBe("9 AM · timing now");
    // Left unended past the timing window, it's no longer timing (Neon on #1096).
    const [expired] = hourGroups(list([row("forgotten", 45)]), "UTC", now);
    expect(expired.header).toBe("9 AM · no end time");
    // A stretch with one never stopped counts the stopped ones.
    expect(stretchWords(list([row("a", 4, 40), row("open", 8), row("b", 12, 40), row("c", 16, 40)]), "UTC").summary).toMatch(/^9:44 AM · 3 · every /);
  });
  it("says the first one today only as definite when today's history is all here", async () => {
    const { leonDayRows } = await import("./contraction-fixtures");
    const rows = leonDayRows();
    expect(firstTodayWords(rows, leonNow, leonTimeZone)).toBe("4:21 AM");
    // The API had more, and the oldest read is from today: today may have begun before it.
    expect(firstTodayWords(rows, leonNow, leonTimeZone, true)).toBe("4:21 AM or earlier");
    // The API had more, but what was read already reaches back before today: today's first is known.
    const withYesterday = [...rows, ...list([row("yesterday", 24 * 60, 40)])];
    expect(firstTodayWords(withYesterday, leonNow, leonTimeZone, true)).toBe("4:21 AM");
    expect(firstTodayWords([], leonNow, leonTimeZone, true)).toBe("");
    const sheet = callSheet(rows.slice(0, 35), null, leonNow, leonTimeZone, false, rows, true);
    expect(callSheetText(sheet)).toContain("\nFirst contraction today: 4:21 AM or earlier\n");
  });
  it("says every number in whole words", () => {
    expect([fullWords(45), fullWords(60), fullWords(212), fullWords(3840), fullWords(3600)]).toEqual(["45 seconds", "1 minute", "3 minutes 32 seconds", "1 hour 4 minutes", "1 hour"]);
    expect([minutesNumber(212), minutesNumber(240), minutesNumber(170), minutesWords(60), minutesWords(270)]).toEqual(["3.5", "4", "2.8", "1 minute", "4.5 minutes"]);
    expect([lengthWords(39.4), lengthWords(1)]).toEqual(["39 seconds", "1 second"]);
  });
});

describe("the list, simpler to scan (Leon on build 82)", () => {
  it("rounds a summary's spacing to the minute from 3 minutes, and to the half minute under 3", () => {
    expect([179, 180, 209, 210, 291].map(roughMinutes)).toEqual(["~3 min", "~3 min", "~3 min", "~4 min", "~5 min"]);
    // Under 3 minutes: 2:45 and up is ~3; 2:15 to 2:44 is ~2½; and so on down to ~½.
    expect([165, 164, 150, 135, 134, 60, 45, 44, 10].map(roughMinutes)).toEqual(["~3 min", "~2½ min", "~2½ min", "~2½ min", "~2 min", "~1 min", "~1 min", "~½ min", "~½ min"]);
    expect([39.4, 40, 65].map(roughSeconds)).toEqual(["~39 sec", "~40 sec", "~1 min 5 sec"]);
  });
  it("keeps a row exact, in minutes and seconds that can't be read as a time of day", () => {
    // Every number keeps its unit, so a narrow column that wraps never leaves a lone "3" (Neon on #1096).
    expect([236, 44, 68, 240, 0, 1199, 423].map(rowDuration)).toEqual(["3 min 56 sec", "44 sec", "1 min 8 sec", "4 min", "0 sec", "19 min 59 sec", "7 min 3 sec"]);
  });
  it("gives a header a short label and a summary with its numbers bold, and VoiceOver the exact values", () => {
    const [eight] = hourGroups(leonRows(), leonTimeZone);
    expect(eight.label).toBe("8 PM");
    expect(eight.parts).toEqual([{ text: "8", bold: true }, { text: " · every " }, { text: "~2½ min", bold: true }, { text: " · " }, { text: "~40 sec", bold: true }, { text: " each" }]);
    expect(eight.spoken).toBe("8 to 9 PM, 8 contractions, about 2 minutes 41 seconds apart, about 40 seconds long");
  });
  it("lays the hours out as one list: a thin divider with each hour's time, the same rows, and every break where it fell", () => {
    const hours = hourGroups(leonRows(), leonTimeZone), items = oneListItems(hours);
    expect(items.filter((item) => item.kind === "hour").map((item) => item.kind === "hour" && [item.label, item.spoken])).toEqual([["8 PM", "8 to 9 PM"], ["7 PM", "7 to 8 PM"], ["6 PM", "6 to 7 PM"], ["5 PM", "5 to 6 PM"]]);
    const ids = (list: readonly ListItem[]) => list.flatMap((item) => item.kind === "row" ? [item.row.record.id] : []);
    expect(ids(items)).toEqual(hours.flatMap((group) => ids(group.items)));
    expect(ids(items)).toEqual(leonRows().map((row) => row.id));
    expect(items.filter((item) => item.kind === "break").map((item) => item.kind === "break" && breakWords(item.gap.minutes))).toEqual(["Break of 50 minutes"]);
    // A break across an hour sits between that hour's last row and the next hour's divider.
    const across = oneListItems(hourGroups(list([row("a", 1, 40), row("b", 5, 40), row("c", 70, 40)]), "UTC"));
    expect(across.map((item) => item.kind)).toEqual(["hour", "row", "row", "break", "hour", "row"]);
  });
});

describe("Neon's review of #1096", () => {
  it("counts strong only on the points the chart draws", () => {
    const at = (minutes: number) => base - minutes * minute;
    const points = [{ at: at(30), apart: 1800, afterBreak: true, strong: true }, { at: at(25), apart: 300, afterBreak: false, strong: false },
      { at: at(20), apart: 300, afterBreak: false, strong: true }, { at: at(15), apart: 300, afterBreak: false, strong: false }];
    expect(spacingSummary(points)).toMatch(/, 1 marked strong$/);
  });
});

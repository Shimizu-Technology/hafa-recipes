import { describe, expect, it } from "vitest";
import { callSheet, callSheetText, clockWords, contractionDetail, contractionEndProblem, contractionLimit, currentSession, doctorNote, endFollowsStops, isContractionTiming, ownContractions, recentGapLimit, restBefore, runningContractions, runningGap, secondsWords, sessionCutOff, sessionGap, startLocked, stopTime, timedStartProblem, sessionStats, sessions, sinceLastContraction, weeksDays, withGaps } from "./contractions";
import { withSessionAction } from "./session-actions";
import { contractionGuidance, contractionGuidanceList } from "./medical-wording";
import { optimisticRecord, type BabyRecord } from "./models";

const at = (minute: number, second = 0) => new Date(Date.UTC(2026, 10, 5, 2, minute, second)).toISOString();
const row = (id: string, start: string, end?: string, child: string | null = "baby"): BabyRecord =>
  optimisticRecord({ id, kind: "contraction", title: "Contraction", body: "", child_id: child, occurred_at: start, data: end ? { end_at: end } : {} });

describe("timing", () => {
  it("is running only while the newest has no end, and not forever", () => {
    expect(isContractionTiming(row("a", at(0)), new Date(at(1)))).toBe(true);
    expect(isContractionTiming(row("a", at(0), at(1)), new Date(at(2)))).toBe(false);
    expect(isContractionTiming(row("a", at(0)), new Date(new Date(at(0)).getTime() + contractionLimit))).toBe(false);
    expect(isContractionTiming(optimisticRecord({ id: "s", kind: "sleep", title: "Sleep", body: "", child_id: "baby", occurred_at: at(0), data: {} }), new Date(at(1)))).toBe(false);
    expect(runningContractions([row("a", at(0))], "baby", new Date(at(1))).map((r) => r.id)).toEqual(["a"]);
    expect(runningContractions([row("a", at(0), at(1))], "baby", new Date(at(2)))).toEqual([]);
    expect(runningContractions([row("a", at(0))], "baby", new Date(new Date(at(0)).getTime() + contractionLimit))).toEqual([]);
    expect(runningContractions([row("a", at(0), undefined, "other")], "baby", new Date(at(1)))).toEqual([]);
    // Two phones can each start one. Both stay in reach, newest first, whatever else has ended since.
    expect(runningContractions([row("a", at(0)), row("b", at(1)), row("c", at(2), at(3))], "baby", new Date(at(4))).map((r) => r.id)).toEqual(["b", "a"]);
  });
  it("measures how long each lasted, and the gap from the start of the one before", () => {
    const list = ownContractions([row("old", at(0), at(1)), row("new", at(5, 30), at(6, 15))], "baby");
    expect(withGaps(list)).toMatchObject([{ record: { id: "new" }, seconds: 45, apart: 330 }, { record: { id: "old" }, seconds: 60 }]);
    expect(withGaps(list)[1].apart).toBeUndefined();
    expect(contractionDetail(row("x", at(0)), new Date(at(1)))).toBe("Timing now");
    expect(contractionDetail(row("x", at(0)), new Date(at(40)))).toBe("No end time");
    expect(contractionDetail(row("x", at(0), at(0, 45)))).toBe("45 sec");
  });
  it("says durations plainly", () => {
    expect(secondsWords(45)).toBe("45 sec");
    expect(secondsWords(60)).toBe("1 min");
    expect(secondsWords(310)).toBe("5 min 10 sec");
    expect(secondsWords(3840)).toBe("1 h 4 min");
    expect(secondsWords(-5)).toBe("0 sec");
  });
  it("tracks time since the last start and the gap from the previous contraction within 12 hours", () => {
    const old = row("old", at(0), at(0, 50));
    const latest = row("latest", at(5, 10), at(6, 5));
    expect(sinceLastContraction([latest, old], new Date(at(9, 25)))).toEqual({ sinceStart: 255, lastDuration: 55 });
    expect(sinceLastContraction([], new Date(at(9, 25)))).toBeNull();
    expect(sinceLastContraction([latest], new Date(new Date(at(5, 10)).getTime() + recentGapLimit))).toBeNull();
    const active = row("active", at(10, 30));
    expect(runningGap([active, latest, old], active)).toBe(320);
    expect(runningGap([active], active)).toBeUndefined();
    const stalePrev = row("stale", new Date(new Date(at(10, 30)).getTime() - recentGapLimit).toISOString(), at(0));
    expect(runningGap([active, stalePrev], active)).toBeUndefined();
  });
});

const hours = (h: number, minute = 0) => new Date(Date.UTC(2026, 10, 5, 2 + h, minute)).toISOString();

describe("sessions", () => {
  // Braxton Hicks yesterday evening, then tonight's: two sessions, and never an "apart" between them.
  const tonight = [row("c", hours(5, 10), hours(5, 11)), row("b", hours(5, 5), hours(5, 6)), row("a", hours(5, 0), hours(5, 1))];
  const yesterday = [row("y2", hours(-20, 6), hours(-20, 7)), row("y1", hours(-20, 0), hours(-20, 0))];
  const all = ownContractions([...yesterday, ...tonight], "baby");
  it("starts a new session after a gap of over 2 hours, start to start", () => {
    expect(sessions(all).map((one) => one.map((r) => r.id))).toEqual([["c", "b", "a"], ["y2", "y1"]]);
    const edge = ownContractions([row("late", new Date(new Date(hours(0)).getTime() + sessionGap).toISOString()), row("early", hours(0))], "baby");
    expect(sessions(edge)).toHaveLength(1);
    const over = ownContractions([row("late", new Date(new Date(hours(0)).getTime() + sessionGap + 1000).toISOString()), row("early", hours(0))], "baby");
    expect(sessions(over)).toHaveLength(2);
  });
  it("keeps going across midnight, since a short gap is the same labor", () => {
    // 11:58 PM and 12:04 AM in Guam.
    const night = ownContractions([row("after", "2026-11-05T14:04:00.000Z", "2026-11-05T14:05:00.000Z"), row("before", "2026-11-05T13:58:00.000Z", "2026-11-05T13:59:00.000Z")], "baby");
    expect(sessions(night)).toHaveLength(1);
    expect(withGaps(night)[0].apart).toBe(360);
  });
  it("never shows an apart across sessions", () => {
    const gaps = withGaps(all);
    expect(gaps.find((gap) => gap.record.id === "a")!.apart).toBeUndefined();
    expect(gaps.find((gap) => gap.record.id === "b")!.apart).toBe(300);
    expect(gaps.find((gap) => gap.record.id === "y2")!.apart).toBe(360);
    expect(runningGap([row("next", hours(9)), ...all], row("next", hours(9)))).toBeUndefined();
  });
  it("counts the current session only while its newest started under 2 hours ago", () => {
    expect(currentSession(all, new Date(hours(6))).map((r) => r.id)).toEqual(["c", "b", "a"]);
    expect(currentSession(all, new Date(hours(7, 11)))).toEqual([]);
    expect(currentSession([], new Date(hours(6)))).toEqual([]);
  });
  it("averages length over the ones with an end, and spacing start to start, and reports without judging", () => {
    expect(sessionStats(tonight)).toEqual({ count: 3, averageSeconds: 60, averageApart: 300, breaks: 0 });
    expect(sessionStats([row("x", hours(0))])).toEqual({ count: 1, averageSeconds: undefined, averageApart: undefined, breaks: 0 });
    expect(sessionStats([])).toEqual({ count: 0, averageSeconds: undefined, averageApart: undefined, breaks: 0 });
  });
  it("finds the rest before one, from the end of the one before, within its session only", () => {
    expect(restBefore(all, all.find((r) => r.id === "b")!)).toBe(240);
    expect(restBefore(all, all.find((r) => r.id === "a")!)).toBeUndefined();
    expect(restBefore([row("now", hours(0, 5)), row("open", hours(0))], row("now", hours(0, 5)))).toBeUndefined();
  });
  it("says weeks and days, and short times for narrow columns", () => {
    expect(weeksDays({ week: 39, day: 3 })).toBe("39w 3d");
    expect(clockWords(62)).toBe("1:02");
    expect(clockWords(288)).toBe("4:48");
    expect(clockWords(5)).toBe("0:05");
    expect(clockWords(3725)).toBe("1:02:05");
  });
});

describe("the hospital call sheet", () => {
  const session = ownContractions(Array.from({ length: 7 }, (_, i) => row(`r${i}`, at(i * 5), at(i * 5, 50))), "baby");
  const sheet = callSheet(session, { week: 39, day: 3 }, new Date(at(40)), "UTC");
  it("has weeks and days, when timing began, the last 5 and the averages, in plain words", () => {
    expect(callSheetText(sheet, " Some fluid, baby moving ")).toBe([
      "Contraction timing",
      "Pregnancy: 39 weeks 3 days",
      "Last hour: 7 contractions, about 5 minutes apart, about 50 seconds long",
      "Last 30 minutes: 5 contractions, about 5 minutes apart, about 50 seconds long",
      "Spacing is measured start to start.",
      "First contraction today: 2:00 AM",
      "Timed since 2:00 AM",
      "Since then: 7 contractions, average apart 5 minutes, average length 50 seconds",
      "Last 5, newest first:",
      "2:30 AM, 50 seconds long, 5 minutes apart",
      "2:25 AM, 50 seconds long, 5 minutes apart",
      "2:20 AM, 50 seconds long, 5 minutes apart",
      "2:15 AM, 50 seconds long, 5 minutes apart",
      "2:10 AM, 50 seconds long, 5 minutes apart",
      "Other symptoms: Some fluid, baby moving",
    ].join("\n"));
  });
  it("leaves out what isn't known, and says so when nothing's timed", () => {
    expect(callSheetText(callSheet([], null, new Date(at(0)), "UTC"))).toBe("Contraction timing\nNo contractions timed yet");
    const one = callSheetText(callSheet([row("x", at(0))], { week: 38, day: 1 }, new Date(at(1)), "UTC"));
    expect(one).toContain("Pregnancy: 38 weeks 1 day");
    expect(one).toContain("2:00 AM, no end time");
    expect(one).not.toContain("Average");
    expect(callSheetText(callSheet([row("x", at(0))], { week: 40, day: 0 }, new Date(at(1)), "UTC"))).toContain("Pregnancy: 40 weeks\n");
  });
  it("never adds a rule, an instruction or a reading of the numbers, at any pace", () => {
    const fast = ownContractions(Array.from({ length: 12 }, (_, i) => row(`f${i}`, at(i * 3), at(i * 3, 59))), "baby");
    const text = callSheetText(callSheet(fast, { week: 39, day: 3 }, new Date(at(40)), "UTC"));
    expect(text).not.toMatch(/call|hospital|go in|labor|labour|normal|should|5-1-1|active|session|record/i);
  });
});

describe("a session longer than what's loaded", () => {
  const rows = ownContractions(Array.from({ length: 6 }, (_, i) => row(`r${i}`, at(i * 5), at(i * 5, 50))), "baby");
  it("is cut off only when the API had more and the session reaches the oldest one loaded", () => {
    expect(sessionCutOff(rows, rows, true)).toBe(true);
    expect(sessionCutOff(rows, rows, false)).toBe(false);
    expect(sessionCutOff(rows, rows.slice(0, 3), true)).toBe(false);
    expect(sessionCutOff([], [], true)).toBe(false);
  });
  it("then says what it covers instead of when timing began", () => {
    const text = callSheetText(callSheet(rows, { week: 39, day: 3 }, new Date(at(40)), "UTC", true));
    expect(text).toContain("Summary covers the last 6 contractions");
    expect(text).not.toMatch(/Timing began|Since then/);
    expect(callSheet([], null, new Date(at(0)), "UTC", true).partial).toBe(false);
  });
});

describe("changing a contraction's end", () => {
  const start = at(0), now = new Date(at(10));
  it("is left alone once it was stopped with the timer, since the API keeps the end its stops give (#887)", () => {
    expect(endFollowsStops(withSessionAction(row("s", start), { id: "stop1", action: "finish", at: at(1) }))).toBe(true);
    // A stop taken back still has its actions, and the API still keeps the end they give.
    expect(endFollowsStops(withSessionAction(withSessionAction(row("s", start), { id: "stop1", action: "finish", at: at(1) }), { id: "u", action: "undo", target: "stop1", at: at(2) }))).toBe(true);
    expect(endFollowsStops(row("plain", start, at(1)))).toBe(false);
    expect(endFollowsStops(row("running", start))).toBe(false);
    expect(endFollowsStops(undefined)).toBe(false);
  });
  // As the API stores them: its reducer takes the earliest stop still standing, and an end before the start is held to it.
  const skewed = (startAt: string, stopAt: string) => withSessionAction(row("k", startAt), { id: "stop1", action: "finish", at: stopAt });
  it("locks both times once the timer touched it, so no new start can move the end", () => {
    const normal = skewed(at(0), at(1));
    expect(stopTime(normal)).toBe(at(1));
    expect(startLocked(normal)).toBe(true);
    expect(timedStartProblem(normal, at(0))).toBe("");
    for (const moved of [at(0, 30), at(1), at(-1)]) expect(timedStartProblem(normal, moved)).toBe("This contraction’s start is set by the timer.");
  });
  it("locks it when a skewed clock stopped it before its start, both ways a new start would move the end", () => {
    // Stopped at 10:00:00 by one phone, started at 10:00:10 by another: the end is held to 10:00:10.
    const held = skewed(at(0, 10), at(0));
    expect(held.data.end_at).toBe(at(0, 10));
    expect(startLocked(held)).toBe(true);
    for (const moved of [at(0, 5), at(-1)]) {
      expect(withSessionAction({ ...held, occurred_at: moved, data: { ...held.data, session_actions: [] } }, held.data.session_actions![0]).data.end_at).not.toBe(held.data.end_at);
      expect(timedStartProblem(held, moved)).toBe("This contraction’s start is set by the timer.");
    }
    expect(timedStartProblem(held, at(0, 10))).toBe("");
  });
  it("stays locked with stops taken back, and only a contraction the timer never touched moves freely", () => {
    const two = withSessionAction(withSessionAction(skewed(at(0), at(2)), { id: "stop2", action: "finish", at: at(1) }), { id: "u", action: "undo", target: "stop2", at: at(3) });
    expect(stopTime(two)).toBe(at(2));
    expect(startLocked(two)).toBe(true);
    const allUndone = withSessionAction(skewed(at(0), at(1)), { id: "u", action: "undo", target: "stop1", at: at(2) });
    expect(allUndone.data.end_at).toBeUndefined();
    expect(startLocked(allUndone)).toBe(true);
    expect(timedStartProblem(allUndone, at(5))).toBe("This contraction’s start is set by the timer.");
    expect(startLocked(row("plain", at(0), at(1)))).toBe(false);
    expect(timedStartProblem(row("plain", at(0), at(1)), at(0, 30))).toBe("");
  });
  it("must end after it starts, and not in the future", () => {
    expect(contractionEndProblem(start, at(0, 45), now)).toBe("");
    expect(contractionEndProblem(start, null, now)).toBe("");
    expect(contractionEndProblem(start, start, now)).toBe("A contraction has to end after it starts.");
    expect(contractionEndProblem(at(2), at(1), now)).toBe("A contraction has to end after it starts.");
    expect(contractionEndProblem(start, at(20), now)).toBe("That time hasn’t happened yet. Choose an earlier one.");
  });
});

it("gives immediate preterm routing below 37 weeks and when the week is unknown", () => {
  for (const week of [undefined, 30, 36]) expect(contractionGuidance(week)).toContain("right away");
  for (const week of [37, 41]) expect(contractionGuidance(week)).toContain("Go to the hospital");
  for (const week of [undefined, 36, 37]) expect(contractionGuidance(week)).not.toMatch(/5-1-1|okay|normal|wait an hour/);
});
it("says the same guidance to whoever's reading: her, her partner by her name, or anyone while it isn't settled", () => {
  // Her own words are unchanged.
  expect(contractionGuidance(38)).toBe("If you think you’re in labor or aren’t sure, call your care team. Go to the hospital if your water breaks without contractions, you bleed heavily, have constant severe pain, or your baby moves less.");
  const kami = { name: "Kami" };
  expect(contractionGuidance(38, kami)).toBe("If labor might have started and you aren’t sure, call Kami’s care team. Go to the hospital if Kami’s water breaks without contractions, there’s heavy bleeding or constant severe pain, or the baby moves less.");
  expect(contractionGuidance(34, kami)).toContain("don’t wait if Kami has any signs of preterm labor. Call Kami’s care team right away");
  expect(contractionGuidance(34, kami)).toContain("or Kami’s water breaking with a gush or trickle.");
  for (const week of [34, 38]) {
    // The same advice: every sign and every reason to go in, only the person addressed changes.
    for (const voice of [kami, "neutral" as const]) {
      expect(contractionGuidance(week, voice)).not.toMatch(/\byour\b|\byou have\b|you bleed/);
      expect(contractionGuidance(week, voice).length).toBeGreaterThan(contractionGuidance(week).length * 0.8);
    }
    expect(contractionGuidance(week, "neutral")).toContain("the care team");
  }
  expect(contractionGuidance(34, "neutral")).toContain("a constant low, dull backache; or the water breaking with a gush or trickle.");
});

it("finds her note by its label, the newest copy, and nothing else", () => {
  const note = (id: string, when: string, provenance: "clinician_instruction" | "caregiver_observation" = "clinician_instruction", title = "What my doctor told me") =>
    optimisticRecord({ id, kind: "journal", title, body: id, child_id: null, occurred_at: when, data: { provenance } });
  expect(doctorNote([note("old", at(0)), note("new", at(5))], null)?.id).toBe("new");
  expect(doctorNote([note("mine", at(0), "caregiver_observation"), note("other", at(0), "clinician_instruction", "From my midwife")], null)).toBeUndefined();
  // Never another baby's.
  const sibling = { ...note("sister", at(9)), child_id: "sister" };
  expect(doctorNote([sibling], "baby")).toBeUndefined();
  expect(doctorNote([sibling, { ...note("mine", at(0)), child_id: "baby" }], "baby")?.id).toBe("mine");
});
it("lays the same guidance out as a short lead and a list of signs, keeping every word that matters (Neon on #1095)", () => {
  const voices = ["mine" as const, "neutral" as const, { name: "Kami" }];
  // Every clause of the sentence form, as the list says it: a list item is a clause, capitalised.
  const clauses = (text: string) => text.replace(/^.*?(Signs include |Go to the hospital if )/, "").replace(/\.$/, "")
    .split(/; or |; |, or |, /).map((clause) => clause.trim().toLowerCase()).filter(Boolean);
  for (const week of [undefined, 30, 36, 37, 41]) for (const voice of voices) {
    const sentence = contractionGuidance(week, voice), { lead, listLead, items } = contractionGuidanceList(week, voice), listed = [lead, listLead, ...items].join(" ").toLowerCase();
    // The lead is the sentence form's first sentences, word for word.
    expect(sentence.startsWith(lead)).toBe(true);
    // Every sign and every reason to go in is in the list.
    for (const clause of clauses(sentence)) expect(listed).toContain(clause.replace(/^(you |there’s |the |your |kami’s )?/, ""));
    expect(items.length).toBeGreaterThanOrEqual(3);
    expect(listed).not.toMatch(/okay|normal|wait an hour|not yet|5-1-1/);
  }
  expect(contractionGuidanceList(34)).toEqual({
    lead: "Before 37 weeks, don’t wait if you have any signs of preterm labor. Call your care team right away or go to the hospital.",
    listLead: "Signs include:",
    items: ["Regular or frequent contractions or tightening, often painless", "Mild abdominal cramps with or without diarrhea", "Watery, bloody or mucus discharge, or more discharge",
      "Pelvic or lower belly pressure", "A constant low, dull backache", "Your water breaking with a gush or trickle"],
  });
  expect(contractionGuidanceList(38)).toEqual({ lead: "If you think you’re in labor or aren’t sure, call your care team.", listLead: "Go to the hospital if:",
    items: ["Your water breaks without contractions", "You bleed heavily", "You have constant severe pain", "Your baby moves less"] });
  expect(contractionGuidanceList(38, { name: "Kami" }).items).toEqual(["Kami’s water breaks without contractions", "There’s heavy bleeding or constant severe pain", "The baby moves less"]);
});

import { useState } from "react";
import { AccessibilityInfo, Platform, View } from "react-native";
import { customProblem } from "../lib/care-stats";
import { atLatest, customDraft, setStatsChoice, stepView, useStatsChoice, viewAround, viewDays, viewTitle, type StatsUnit, type StatsView } from "../lib/stats-choice";
import { dayKey, keyDate } from "../lib/tracker";
import { Copy, FilterChips, Icon, Notice, PressTarget, useColors } from "./ui";
import { DateField, DatePicker } from "./date-field";
import { HeaderPill } from "./tab-stack";

const units = [{ label: "Day", value: "day" }, { label: "Week", value: "week" }, { label: "Month", value: "month" }, { label: "Choose dates", value: "custom" }];
const spans = { day: "day", week: "7 days", month: "30 days" } as const;

/** Day, Week or Month, and the arrows that move it. Stats and the logs it opens share one choice, so either page can change it. */
export function StatsRangePicker({ today, label = "Stats range", onChoose, selected = true }: {
  today: string;
  label?: string;
  /** False while the page shows a window of its own (one tapped day), so nothing looks chosen until she picks. */
  selected?: boolean;
  /** Told each view she chooses, after Stats has it. */
  onChoose?: (view: StatsView) => void;
}) {
  const { view, custom } = useStatsChoice(), draft = customDraft(custom, today),
    problem = view.unit === "custom" ? customProblem(draft.from, draft.to, today) : null,
    choose = (next: StatsView) => { setStatsChoice({ view: next }); onChoose?.(next); },
    // Stats only ever asks for dates the API takes: unfinished dates left from before start again at the default two weeks.
    pick = (value: string) => {
      // Week and Month open around the day she's on, and Day goes back to it.
      if (value !== "custom") return choose(viewAround(value as StatsUnit, view.unit === "custom" ? null : view.day, today));
      const dates = problem || customProblem(draft.from, draft.to, today) ? customDraft(null, today) : draft;
      // Keep the dates she accepted, so the fields hold still when today moves on past midnight.
      setStatsChoice({ custom: dates });
      choose({ unit: "custom", ...dates });
    },
    edit = (next: typeof draft) => { setStatsChoice({ custom: next }); if (!customProblem(next.from, next.to, today)) choose({ unit: "custom", ...next }); };
  return <View style={{ gap: 8 }}>
    <FilterChips label={label} value={selected ? view.unit : ""} onChange={pick} options={units} />
    {selected && (view.unit === "custom" ? <>
      <DateField dateOnly label="From" value={draft.from} onChange={(from) => edit({ ...draft, from })} />
      <DateField dateOnly label="To" value={draft.to} onChange={(to) => edit({ ...draft, to })} />
      {!!problem && <Notice>{problem}</Notice>}
    </> : <Stepper view={view} today={today} choose={choose} />)}
  </View>;
}

/** The date stops growing here, as the view switch above it does, so it still fits between the arrows on a small phone. */
const dateLimit = 1.6;
/** ‹ Yesterday ›. Its height and arrows hold still whatever the date says, so quick taps on ‹ keep landing on ‹ (UI-07). */
function Stepper({ view, today, choose }: { view: Exclude<StatsView, { unit: "custom" }>; today: string; choose: (view: StatsView) => void }) {
  const c = useColors(), [picking, setPicking] = useState(false), words = viewTitle(view, today), latest = atLatest(view, today), span = spans[view.unit],
    // VoiceOver stays on the arrow, so it's told the date it moved to. Android reads the live label.
    go = (next: StatsView) => { if (Platform.OS === "ios" && next.unit !== "custom") AccessibilityInfo.announceForAccessibility(viewTitle(next, today).spoken); choose(next); },
    arrow = (by: -1 | 1) => <PressTarget accessibilityRole="button" accessibilityLabel={`${by < 0 ? "Previous" : "Next"} ${span}`} disabled={by > 0 && latest} fadeDisabled={false}
      accessibilityState={{ disabled: by > 0 && latest }} onPress={() => go(stepView(view, today, by))}
      style={{ width: 52, minHeight: 56, alignItems: "center", justifyContent: "center" }}>
      {/* Stopped, it's plainly paler than ‹ and still there in the dark, where PressTarget's own fade lost it. */}
      <Icon name={by < 0 ? "chevron-back" : "chevron-forward"} size={24} color={by > 0 && latest ? `${c.muted}73` : c.text} />
    </PressTarget>;
  return <View>
    <View style={{ flexDirection: "row", alignItems: "center", borderRadius: 16, backgroundColor: c.surface }}>
      {arrow(-1)}
      <PressTarget accessibilityRole="button" accessibilityLabel={words.spoken} accessibilityHint="Chooses another date" accessibilityLiveRegion="polite" onPress={() => setPicking(true)}
        style={{ flex: 1, minHeight: 56, paddingVertical: 8, alignItems: "center", justifyContent: "center" }}>
        {/* One line each, shrinking to fit, so a long date is as tall as "Today". */}
        <Copy fit numeric limit={dateLimit} kind="label" align="center">{words.title}</Copy>
        <Copy fit numeric limit={dateLimit} kind="small" tone="muted" align="center">{words.detail}</Copy>
      </PressTarget>
      {arrow(1)}
    </View>
    {/* The way back keeps its room while she's on today. */}
    <View style={{ minHeight: 44, flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", columnGap: 8 }}>
      <Copy kind="small" tone="muted">{words.note}</Copy>
      {!latest && <HeaderPill title="Back to today" onPress={() => go({ unit: view.unit, day: null })} />}
    </View>
    {picking && <DatePicker label="Go to a day" value={keyDate(view.day ?? viewDays(view, today).to)} maximumDate={keyDate(today)}
      onPick={(date) => choose(viewAround(view.unit, dayKey(date), today))} onClose={() => setPicking(false)} />}
  </View>;
}

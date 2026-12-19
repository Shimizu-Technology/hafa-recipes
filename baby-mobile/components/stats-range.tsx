import { View } from "react-native";
import { customProblem, statsRanges, type StatsChoice } from "../lib/care-stats";
import { customDraft, setStatsChoice, useStatsChoice } from "../lib/stats-choice";
import { FilterChips, Notice } from "./ui";
import { DateField } from "./date-field";

/** Stats' range chips and custom dates. Stats and the logs it opens share one choice, so either page can change it. */
export function StatsRangePicker({ today, label = "Stats range", onChoose, selected = true }: {
  today: string;
  label?: string;
  /** False while the page shows a window of its own (one tapped day), so no range looks chosen until she picks one. */
  selected?: boolean;
  /** Told each range she chooses, after Stats has it. */
  onChoose?: (choice: StatsChoice) => void;
}) {
  const { choice, custom } = useStatsChoice(), draft = customDraft(custom, today),
    problem = choice.range === "custom" ? customProblem(draft.from, draft.to, today) : null,
    choose = (next: StatsChoice) => { setStatsChoice({ choice: next }); onChoose?.(next); },
    // Stats only ever asks for dates the API takes: unfinished dates left from before start again at the default two weeks.
    pick = (value: string) => {
      if (value !== "custom") return choose({ range: value as "24h" | "7d" | "30d" });
      const dates = problem || customProblem(draft.from, draft.to, today) ? customDraft(null, today) : draft;
      // Keep the dates she accepted, so the fields hold still when today moves on past midnight.
      setStatsChoice({ custom: dates });
      choose({ range: "custom", ...dates });
    },
    edit = (next: typeof draft) => { setStatsChoice({ custom: next }); if (!customProblem(next.from, next.to, today)) choose({ range: "custom", ...next }); };
  return <>
    <FilterChips label={label} value={selected ? choice.range : ""} onChange={pick} options={statsRanges} />
    {selected && choice.range === "custom" && <View style={{ gap: 8 }}>
      <DateField dateOnly label="From" value={draft.from} onChange={(from) => edit({ ...draft, from })} />
      <DateField dateOnly label="To" value={draft.to} onChange={(to) => edit({ ...draft, to })} />
      {!!problem && <Notice>{problem}</Notice>}
    </View>}
  </>;
}

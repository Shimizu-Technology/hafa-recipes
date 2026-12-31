import { router } from "expo-router";
import { useState } from "react";
import { View } from "react-native";
import { useBaby } from "@/lib/context";
import { useTodayCare } from "@/lib/today-care";
import { careSummary, friendlyTime } from "../lib/care-format";
import { doctorEntries, doctorFrom } from "../lib/doctor-line";
import type { Kind } from "../lib/models";
import { babyLabel } from "../lib/spaces";
import { StoolLine } from "./doctor-line";
import { FeverCall } from "./fever-call";
import { Card, Copy, Icon, PressTarget, useColors } from "./ui";

const kinds: readonly Kind[] = ["temperature", "diaper"];
/**
 * What Today's doctor lines are about: entries from today and yesterday, whoever logged them and whichever baby the page
 * shows. It's its own read, so a day of feeds can't push one out of the latest care. Today says when it fails and retries it.
 */
export function useDoctorLines(today: string, skip: boolean) {
  const b = useBaby(), from = doctorFrom(today, b.state.bootstrap?.profile.timezone),
    // Every baby's two days, past one page of them, so however many came after it an entry isn't cut off.
    care = useTodayCare({ kinds, child: null, occurred_from: from, skip, pages: 3, limit: 300 }), entries = skip ? [] : doctorEntries(care.all, from, b.state.bootstrap),
    ids = entries.map(({ record }) => record.id), [seen, setSeen] = useState(() => ({ ids, arrivals: 0 }));
  // Counted, so the page can say something new is at its top when she's further down it.
  if (ids.join() !== seen.ids.join()) setSeen({ ids, arrivals: seen.arrivals + (ids.some((id) => !seen.ids.includes(id)) ? 1 : 0) });
  return { care, entries, arrivals: seen.arrivals };
}
/** Nothing dismisses it: it goes when the entry is corrected or deleted, or the day after next. */
export function TodayDoctorLines({ entries, now }: { entries: ReturnType<typeof doctorEntries>; now: Date }) {
  const b = useBaby(), c = useColors(), bootstrap = b.state.bootstrap, timeZone = bootstrap?.profile.timezone;
  if (!entries.length) return null;
  return <Card>
    {entries.map(({ line, record }, at) => {
      const child = (bootstrap?.children.length ?? 0) > 1 && bootstrap!.children.find((one) => one.id === record.child_id),
        words = [child && babyLabel(child, bootstrap), careSummary(record.kind, record.data, record.occurred_at, now, timeZone, b.units), friendlyTime(record.occurred_at, now, timeZone)].filter(Boolean),
        // The doctor's numbers once for each baby.
        dialled = entries.slice(0, at).some((one) => one.record.child_id === record.child_id);
      return <View key={record.id} style={{ gap: 4 }}>
        {line === "fever" ? <FeverCall childId={record.child_id!} /> : <StoolLine childId={dialled ? undefined : record.child_id} />}
        <PressTarget accessibilityRole="button" accessibilityLabel={words.join(", ")} accessibilityHint="Opens this entry"
          onPress={() => router.push({ pathname: "/record/[id]", params: { id: record.id } })}
          style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View style={{ flex: 1 }}><Copy numeric kind="small" tone="muted">{words.join(" · ")}</Copy></View>
          <Icon name="chevron-forward" size={16} color={c.muted} />
        </PressTarget>
      </View>;
    })}
  </Card>;
}

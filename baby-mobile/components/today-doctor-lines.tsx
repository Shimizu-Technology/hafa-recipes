import { router } from "expo-router";
import { View } from "react-native";
import { useBaby } from "@/lib/context";
import { useTodayCare } from "@/lib/today-care";
import { careSummary, friendlyTime } from "../lib/care-format";
import { doctorEntries, doctorWindow } from "../lib/doctor-line";
import type { Kind } from "../lib/models";
import { StoolLine } from "./doctor-line";
import { FeverCall } from "./fever-call";
import { Card, Copy, Icon, PressTarget, useColors } from "./ui";

const kinds: readonly Kind[] = ["temperature", "diaper"];
/**
 * On Today, for entries from today and yesterday, whoever logged them. It has its own read, so a day of feeds can't push
 * the entry out of the latest care, and nothing dismisses it: it goes when the entry is corrected or deleted, or the day after next.
 */
export function TodayDoctorLines({ childId, today, now }: { childId: string; today: string; now: Date }) {
  const b = useBaby(), c = useColors(), timeZone = b.state.bootstrap?.profile.timezone, window = doctorWindow(today, timeZone),
    care = useTodayCare({ kinds, child: childId, occurred_from: window.from, occurred_to: window.to }),
    entries = doctorEntries(care.all, childId, window, b.state.bootstrap);
  if (!entries.length) return null;
  return <Card>
    {entries.map(({ line, record }) => {
      const what = careSummary(record.kind, record.data, record.occurred_at, now, timeZone, b.units), when = friendlyTime(record.occurred_at, now, timeZone);
      return <View key={line} style={{ gap: 4 }}>
        {/* The doctor's numbers once, under the first. */}
        {line === "fever" ? <FeverCall childId={childId} /> : <StoolLine childId={entries.length > 1 ? null : childId} />}
        <PressTarget accessibilityRole="button" accessibilityLabel={`${what}, ${when}`} accessibilityHint="Opens this entry"
          onPress={() => router.push({ pathname: "/record/[id]", params: { id: record.id } })}
          style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View style={{ flex: 1 }}><Copy numeric kind="small" tone="muted">{`${what} · ${when}`}</Copy></View>
          <Icon name="chevron-forward" size={16} color={c.muted} />
        </PressTarget>
      </View>;
    })}
  </Card>;
}

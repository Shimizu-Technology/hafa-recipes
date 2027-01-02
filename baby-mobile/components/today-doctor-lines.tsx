import { router } from "expo-router";
import { useState } from "react";
import { View } from "react-native";
import { useBaby } from "@/lib/context";
import { useTodayCare } from "@/lib/today-care";
import { careSummary, friendlyTime } from "../lib/care-format";
import { doctorEntries, doctorFrom, doctorReadFrom, isStoolCall, openedKey, type DoctorLine } from "../lib/doctor-line";
import { babyFeverCallTitle, spitUpCallTitle, stoolLines } from "../lib/medical-wording";
import type { Kind } from "../lib/models";
import { babyLabel } from "../lib/spaces";
import { SpitUpLine, StoolLine } from "./doctor-line";
import { FeverCall } from "./fever-call";
import { Card, Copy, Icon, PressTarget, useColors } from "./ui";

/** The line in a sentence: what to do, and for a diaper, which colour. */
const doctorSays = (line: DoctorLine) => (line === "fever" ? babyFeverCallTitle : isStoolCall(line) ? stoolLines[line] : spitUpCallTitle);
const kinds: readonly Kind[] = ["temperature", "diaper", "spit_up"];
/**
 * What Today's doctor lines are about: entries from today and yesterday, whoever logged them and whichever baby the page
 * shows. It's its own read, so a day of feeds can't push one out of the latest care. Today says when it fails and retries it.
 */
export function useDoctorLines(today: string, skip: boolean) {
  const b = useBaby(), from = doctorFrom(today, b.state.bootstrap?.profile.timezone),
    // Every baby's two days, past one page of them, so however many came after it an entry isn't cut off.
    care = useTodayCare({ kinds, child: null, occurred_from: doctorReadFrom(from), skip, pages: 3, limit: 300 }), entries = skip ? [] : doctorEntries(care.all, from, b.state.bootstrap),
    ids = entries.map(({ record, line }) => openedKey(record, line)), [seen, setSeen] = useState(() => ({ ids, arrivals: 0, arrived: [] as string[] })),
    fresh = ids.filter((id) => !seen.ids.includes(id));
  // Counted, so the page can say something new is at its top when she's further down it.
  if (ids.join() !== seen.ids.join()) setSeen({ ids, arrivals: seen.arrivals + (fresh.length ? 1 : 0), arrived: [...fresh, ...seen.arrived.filter((id) => !fresh.includes(id))] });
  // What those have to say, the newest first. One undone or deleted since, or opened on this phone, has nothing; any other still does.
  const waiting = seen.arrived.flatMap((id) => {
    const one = entries[ids.indexOf(id)];
    return one && !b.state.doctorOpened?.includes(id) ? [{ id: one.record.id, words: doctorSays(one.line) }] : [];
  });
  return { care, entries, arrivals: seen.arrivals, waiting };
}
/**
 * Nothing dismisses it: it goes when the entry is corrected or deleted, or the day after next. Once she's opened the entry
 * on this phone, its line is a row with what to do and the way back in, so when the baby last fed stays in sight.
 */
export function TodayDoctorLines({ entries, now }: { entries: ReturnType<typeof doctorEntries>; now: Date }) {
  const b = useBaby(), c = useColors(), bootstrap = b.state.bootstrap, timeZone = bootstrap?.profile.timezone;
  if (!entries.length) return null;
  return <Card>
    {entries.map(({ line, record }, at) => {
      const child = (bootstrap?.children.length ?? 0) > 1 && bootstrap!.children.find((one) => one.id === record.child_id),
        words = [child && babyLabel(child, bootstrap), careSummary(record.kind, record.data, record.occurred_at, now, timeZone, b.units), friendlyTime(record.occurred_at, now, timeZone)].filter(Boolean),
        short = (one: (typeof entries)[number]) => !!b.state.doctorOpened?.includes(openedKey(one.record, one.line)), opened = short(entries[at]),
        // The doctor's numbers once for each baby, on the first line that's still whole.
        dialled = entries.slice(0, at).some((one) => one.record.child_id === record.child_id && !short(one)),
        says = doctorSays(line);
      return <View key={`${record.id}:${line}`} style={{ gap: 4 }}>
        {!opened && (line === "fever" ? <FeverCall childId={record.child_id!} /> : isStoolCall(line) ? <StoolLine line={line} childId={dialled ? undefined : record.child_id} />
          : <SpitUpLine line={line} childId={dialled ? undefined : record.child_id} />)}
        <PressTarget accessibilityRole="button" accessibilityLabel={[opened && says.replace(/\.?$/, "."), words.join(", ")].filter(Boolean).join(" ")} accessibilityHint="Opens this entry"
          onPress={() => router.push({ pathname: "/record/[id]", params: { id: record.id } })}
          style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View style={{ flex: 1 }}>
            {opened && <Copy kind="label">{says}</Copy>}
            <Copy numeric kind="small" tone="muted">{words.join(" · ")}</Copy>
          </View>
          <Icon name="chevron-forward" size={16} color={c.muted} />
        </PressTarget>
      </View>;
    })}
  </Card>;
}

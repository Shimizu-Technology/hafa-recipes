import { maternalWeightWords } from "../lib/hospital-visit";
import type { DisplayUnits } from "../lib/units";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { router } from "expo-router";
import { useBaby } from "@/lib/context";
import { messageFor, type BabyRecord } from "@/lib/models";
import { profileToday, timingChild } from "@/lib/timing";
import { dayKey, recordDay } from "@/lib/tracker";
import { measuredAt, numbersLink, checkupZone, visitDayOf, visitIsSeries, visitMember, visitNumbers, type Visit } from "@/lib/visits";
import { trackerById } from "../lib/trackers";
import { useMinuteClock } from "./care-glance";
import { useLogFlow } from "./quick-log";
import { InSheet, TrackerPanel } from "./tracker-panel";
import { Copy, FilterChips, Grouped, Notice, Row, useClosingToast, useToast } from "./ui";

const kinds = [{ label: "My weight", value: "my_weight" }, { label: "Blood pressure", value: "blood_pressure" }] as const;
type Which = (typeof kinds)[number]["value"];
/** Her numbers stay in her own space (Leon's default, Batch D decision 3), and her sheet says so under its title. */
export const onlyYou = "Only you can see this.";

/** What she measured: a weight's title is only its label, so its value says it. */
function reading(row: BabyRecord, units?: DisplayUnits) {
  const { value, unit } = row.data as { value?: unknown; unit?: unknown };
  return row.data.label === "My weight" && typeof value === "number" ? maternalWeightWords(value, unit === "kg" ? "kg" : "lb", units) : row.title;
}

/**
 * Her own weight and blood pressure from her own visit, in the forms her Today tiles open (the BP one with its reviewed
 * words), saved as her own logs linked to the visit. Only on her phone: a visit for the other parent, or a baby's, has none.
 * On the page it lists them; `adding` is the Numbers sheet, which saves one and calls `onSaved`, with Undo in the toast.
 */
export function VisitNumbers({ visit, at, adding = false, arrived = true, onSaved }: { visit: Visit; at?: string; adding?: boolean; arrived?: boolean; onSaved?: () => void }) {
  const b = useBaby(), toast = useToast(), closing = useClosingToast(), now = useMinuteClock(), boot = b.state.bootstrap!, timeZone = boot.profile.timezone, today = dayKey(profileToday(now, checkupZone(visit.data, timeZone))),
    // The day this occurrence is shown on, which a moved date changes; `at` stays the one to come back to.
    when = visit.occurred_at ?? at, visitDay = when ? visitDayOf(when, visit.data, timeZone) : today,
    // On a series, each date shows its own, as a baby's measurements do.
    series = visitIsSeries(visit, b.records),
    rows = visitNumbers(b.records, visit.id).filter((row) => !series || recordDay(row.occurred_at, timeZone) === visitDay), mine = visitMember(visit, b.owner) === b.owner,
    // A visit on another day saves on that day, at the visit's time, as the baby's numbers do.
    pastDay = visitDay < today ? { key: visitDay, timezone: checkupZone(visit.data, timeZone) } : undefined,
    // What's still to log opens first, so her second number is as quick as her first. Settled once, so nothing switches under her.
    [which, setWhich] = useState<Which>(() => rows.some((row) => row.data.label === "My weight") && !rows.some((row) => row.data.label === "Blood pressure") ? "blood_pressure" : "my_weight"),
    flow = useLogFlow<string>(pastDay, (saved, current) => {
      if (current) onSaved?.();
      closing(`Saved: ${saved.label}`, { label: "Undo", until: saved.until, held: !!saved.held?.length, onPress: async () => {
        try { await saved.undo?.(); toast("Undone."); } catch (e) { toast(messageFor(e)); }
      } });
    }),
    // Her logs need no baby, so they can be kept before her baby has a profile.
    child = timingChild(b.state, profileToday(now, timeZone));
  // Her numbers are dated at the visit, and follow it if it moves while the sheet is open. A time she chose herself stays.
  const defaulted = useRef<string | null>(null);
  useEffect(() => {
    if (!adding || flow.at !== defaulted.current) return;
    const taken = when ? measuredAt(when, visit.data, timeZone, new Date()) : undefined,
      next = taken && Date.now() - taken.getTime() > 60_000 ? taken.toISOString() : null;
    defaulted.current = next;
    if (next !== flow.at) flow.change(next);
  }, [when, visit.data?.all_day, visit.data?.timezone]);
  if (!adding) return !mine || !rows.length ? null : <View style={{ gap: 10 }}>
    <Copy kind="heading">Your numbers</Copy>
    <Grouped>{rows.map((row) => <Row key={row.id} numericTitle title={reading(row, b.units)} detail={`${row.data.label} · ${onlyYou}`} icon={row.data.label === "My weight" ? "scale-outline" : "heart-outline"}
      onPress={() => router.push({ pathname: "/record/[id]", params: { id: row.id, fromVisit: visit.id, ...(at ? { visitAt: at } : {}) } })} />)}</Grouped>
  </View>;
  if (!mine) return <Notice>Numbers here are for the person this visit is for, on their own phone. Nothing has changed.</Notice>;
  // Her numbers come from the visit, as a baby's do, so they wait for its day.
  if (visitDay > today) return <Notice>Your numbers can be added from the day of the visit. Nothing has changed.</Notice>;
  return <View style={{ gap: 12 }}>
    <Copy kind="small" tone="muted">{onlyYou}</Copy>
    <FilterChips label="Which number" value={which} options={[...kinds]} onChange={(value) => setWhich(value as Which)} />
    <InSheet.Provider value={{ arrived, link: numbersLink(visit, boot.personal_space_id) }}>
      <TrackerPanel tracker={trackerById(which)!} child={child} now={now} pastDay={pastDay} flow={flow} />
    </InSheet.Provider>
  </View>;
}

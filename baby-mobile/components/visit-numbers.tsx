import { useEffect, useState } from "react";
import { View } from "react-native";
import { router } from "expo-router";
import { useBaby } from "@/lib/context";
import { messageFor, type BabyRecord } from "@/lib/models";
import { profileToday, timingChild } from "@/lib/timing";
import { dayKey } from "@/lib/tracker";
import { measuredAt, numbersLink, visitDayOf, visitMember, visitNumbers, type Visit } from "@/lib/visits";
import { trackerById } from "../lib/trackers";
import { useMinuteClock } from "./care-glance";
import { useLogFlow } from "./quick-log";
import { InSheet, TrackerPanel } from "./tracker-panel";
import { Copy, FilterChips, Grouped, Notice, Row, useToast } from "./ui";

const kinds = [{ label: "My weight", value: "my_weight" }, { label: "Blood pressure", value: "blood_pressure" }] as const;
type Which = (typeof kinds)[number]["value"];
/** Her numbers stay in her own space (Leon's default, Batch D decision 3), and her sheet says so under its title. */
export const onlyYou = "Only you can see this.";

/** What she measured: a weight's title is only its label, so its value says it. */
function reading(row: BabyRecord) {
  const { value, unit } = row.data as { value?: unknown; unit?: unknown };
  return row.data.label === "My weight" && value != null ? `${value} ${unit === "kg" ? "kg" : "lb"}` : row.title;
}

/**
 * Her own weight and blood pressure from her own visit, in the forms her Today tiles open (the BP one with its reviewed
 * words), saved as her own logs linked to the visit. Only on her phone: a visit for the other parent, or a baby's, has none.
 * On the page it lists them; `adding` is the Numbers sheet, which saves one and calls `onSaved`, with Undo in the toast.
 */
export function VisitNumbers({ visit, at, adding = false, arrived = true, onSaved }: { visit: Visit; at?: string; adding?: boolean; arrived?: boolean; onSaved?: () => void }) {
  const b = useBaby(), toast = useToast(), now = useMinuteClock(), boot = b.state.bootstrap!, timeZone = boot.profile.timezone, today = dayKey(profileToday(now, timeZone)),
    rows = visitNumbers(b.records, visit.id), mine = visitMember(visit, b.owner) === b.owner,
    when = visit.occurred_at ?? at, visitDay = when ? visitDayOf(when, visit.data, timeZone) : today,
    // A visit on another day saves on that day, at the visit's time, as the baby's numbers do.
    pastDay = visitDay < today ? { key: visitDay, timezone: timeZone } : undefined,
    // What's still to log opens first, so her second number is as quick as her first. Settled once, so nothing switches under her.
    [which, setWhich] = useState<Which>(() => rows.some((row) => row.data.label === "My weight") && !rows.some((row) => row.data.label === "Blood pressure") ? "blood_pressure" : "my_weight"),
    flow = useLogFlow<string>(pastDay, (saved, current) => {
      if (current) onSaved?.();
      toast(`Saved: ${saved.label}`, { label: "Undo", until: saved.until, held: !!saved.held?.length, onPress: async () => {
        try { await saved.undo?.(); toast("Undone."); } catch (e) { toast(messageFor(e)); }
      } });
    }),
    // Her logs ask for a baby only to know which stage's forms to offer; hers are offered in every stage.
    child = timingChild(b.state, profileToday(now, timeZone));
  useEffect(() => {
    const taken = when ? measuredAt(when, visit.data, timeZone, new Date()) : undefined;
    if (adding && taken && Date.now() - taken.getTime() > 60_000) flow.change(taken.toISOString());
  }, []);
  if (!adding) return !mine || !rows.length ? null : <View style={{ gap: 10 }}>
    <Copy kind="heading">Your numbers</Copy>
    <Grouped>{rows.map((row) => <Row key={row.id} numericTitle title={reading(row)} detail={`${row.data.label} · ${onlyYou}`} icon={row.data.label === "My weight" ? "scale-outline" : "heart-outline"}
      onPress={() => router.push({ pathname: "/record/[id]", params: { id: row.id, fromVisit: visit.id, ...(at ? { visitAt: at } : {}) } })} />)}</Grouped>
  </View>;
  if (!mine || !child) return <Notice>Numbers here are for the person this visit is for, on their own phone. Nothing has changed.</Notice>;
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

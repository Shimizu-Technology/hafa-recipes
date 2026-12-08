import { useState } from "react";
import { View } from "react-native";
import { router } from "expo-router";
import { useBaby } from "@/lib/context";
import { acceptableDay, dayOfRecord, milestoneInstant } from "@/lib/milestones";
import { messageFor, type BabyRecord } from "@/lib/models";
import { careWrite, logCare } from "@/lib/quick-care";
import { profileToday } from "@/lib/timing";
import { dayKey } from "@/lib/tracker";
import { measuredBaby, visitDayOf, type Visit } from "@/lib/visits";
import { shotLabel, visitShots } from "@/lib/well-visits";
import { ActionSheet } from "./detail-chrome";
import { Button, Copy, Field, Grouped, Notice, Row, tap, useToast } from "./ui";
import { useVisitPapers } from "./visit-papers";

/**
 * Shots given at this visit, each a Shot entry linked to it, dated the visit's day. Well visits & shots, Tracker and the
 * doctor summary list them as any other shot. The vaccine card is a photo in the visit's papers.
 */
export function VisitShots({ visit, event, at, adding = true }: { visit: Visit; event?: BabyRecord; at?: string; adding?: boolean }) {
  const b = useBaby(), toast = useToast(), timeZone = b.state.bootstrap?.profile.timezone ?? "", today = dayKey(profileToday(new Date(), timeZone)),
    // The day this occurrence is shown on, which a moved date changes; `at` stays the one to come back to.
    when = visit.occurred_at ?? at, visitDay = when ? visitDayOf(when, visit.data, timeZone) : today,
    // A shot is given to a born baby, from the birth date to today, as Well visits & shots has it.
    measured = measuredBaby(b.state.bootstrap?.children ?? [], visit, visitDay, today),
    child = adding && measured && acceptableDay(visitDay, measured.birth_date, today) ? measured : undefined,
    // A repeating visit's shots are each given on one of its dates, so each date shows only its own.
    rows = visitShots(b.records, visit.id).filter((row) => !visit.data?.recurrence || dayOfRecord(row, timeZone) === visitDay),
    [name, setName] = useState(""), [busy, setBusy] = useState(false), [problem, setProblem] = useState(""), [sheet, setSheet] = useState(false);
  if (!child && !rows.length) return null;
  async function save() {
    if (!child || !name.trim() || busy) return;
    const typed = name;
    setBusy(true);
    setProblem("");
    try {
      const undo = await logCare(b, { ...careWrite("custom", child.id, { label: shotLabel, event_id: visit.id }, milestoneInstant(visitDay, timeZone)), title: typed.trim(), body: "" });
      tap("success");
      // Only what was saved clears: a name typed while it saved stays.
      setName((now) => now === typed ? "" : now);
      toast("Shot saved on this visit.", { label: "Undo", onPress: async () => {
        try { await undo(); } catch (e) { toast(messageFor(e)); }
      } });
    } catch (e) { setProblem(messageFor(e)); } finally { setBusy(false); }
  }
  return <View style={{ gap: 10 }}>
    <Copy kind="heading">Shots at this visit</Copy>
    {/* The controls come first and the list below them, as in Papers & photos, so adding a shot never moves them. */}
    {child && <>
      <Field label="Which shot" value={name} onChange={setName} maxLength={120} placeholder="For example, DTaP" onSubmit={() => void save()} returnKeyType="done" />
      <Button secondary size="lg" icon="add" title="Add shot" disabled={!name.trim()} busy={busy} onPress={() => void save()} />
      {event && <VaccineCard event={event} open={sheet} setOpen={setSheet} />}
      {/* Under every button, so none moves when it shows or goes. */}
      {!!problem && <Notice error>{problem}</Notice>}
    </>}
    {rows.length > 0 && <Grouped>{rows.map((row) => <Row key={row.id} title={row.title} icon="medkit-outline"
      onPress={() => router.push({ pathname: "/record/[id]", params: { id: row.id, fromVisit: visit.id, ...(at ? { visitAt: at } : {}) } })} />)}</Grouped>}
  </View>;
}

function VaccineCard({ event, open, setOpen }: { event: BabyRecord; open: boolean; setOpen: (open: boolean) => void }) {
  const { add, busy, error, caregiver } = useVisitPapers(event);
  if (caregiver) return null;
  return <>
    <Button variant="ghost" icon="camera-outline" title="Add a photo of the vaccine card" busy={busy} onPress={() => setOpen(true)} />
    {!!error && <Notice error>{error}</Notice>}
    <ActionSheet visible={open} title="Add the vaccine card" message="It goes with this visit’s papers and photos." onClose={() => setOpen(false)} actions={[
      { title: "Take a photo", icon: "camera-outline", onPress: () => add("camera", "vaccine-card.jpg") },
      { title: "Choose from photos", icon: "images-outline", onPress: () => add("photo", "vaccine-card.jpg") },
    ]} />
  </>;
}

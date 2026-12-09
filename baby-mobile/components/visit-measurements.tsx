import { useState } from "react";
import { View } from "react-native";
import { router } from "expo-router";
import { useBaby } from "@/lib/context";
import { growthWords } from "@/lib/care-format";
import { messageFor } from "@/lib/models";
import { dataFrom, startForm, type LogForm } from "@/lib/more-logs";
import { careWrite, logCare } from "@/lib/quick-care";
import { bodyLimit, overBy, tooLongWords } from "@/lib/text-limits";
import { profileToday } from "@/lib/timing";
import { dayKey, recordDay } from "@/lib/tracker";
import { measuredAt, measuredBaby, visitBaby, visitDayOf, visitIsSeries, visitMeasurements, type Visit } from "@/lib/visits";
import { Button, Card, Copy, Field, Grouped, Notice, Row, tap, useToast } from "@/components/ui";
import { LogFields } from "./log-fields";

/**
 * What the baby measured at this visit, each a Growth entry linked to it, so the visit lists it and the Growth chart
 * plots it beside the birth and every other checkup. Numbers and a note about them only: her doctor's words go in
 * "What the doctor said", which stays hers, where a caregiver who can read Growth can't. Units are her last growth ones.
 * On a series, each date shows its own. `adding` is off where the event is no longer an appointment.
 */
export function VisitMeasurements({ visit, at, adding = true }: { visit: Visit & { repeats?: boolean }; at?: string; adding?: boolean }) {
  const b = useBaby(), toast = useToast(), timeZone = b.state.bootstrap?.profile.timezone ?? "", today = dayKey(profileToday(new Date(), timeZone)),
    visitDay = at ? visitDayOf(at, visit.data, timeZone) : today,
    child = adding ? measuredBaby(b.state.bootstrap?.children ?? [], visit, visitDay, today) : undefined,
    // A baby's checkup still to come says when these open, so they don't just seem missing. Shots open the same day.
    ahead = adding && visitDay > today && !!visitBaby(b.state.bootstrap?.children ?? [], visit, today),
    series = visitIsSeries(visit, b.records),
    rows = visitMeasurements(b.records, visit.id).filter((row) => !series || recordDay(row.occurred_at, timeZone) === visitDay),
    [form, setForm] = useState<LogForm | null>(null), [note, setNote] = useState(""), [problem, setProblem] = useState(""), [busy, setBusy] = useState(false);
  if (ahead && !rows.length) return <Copy kind="small" tone="muted">Measurements and shots open on the day of the visit.</Copy>;
  if (!child && !rows.length) return null;
  const close = () => { setForm(null); setNote(""); setProblem(""); };
  async function save() {
    if (!child || !form || busy) return;
    let data;
    try { data = dataFrom("growth", form); } catch (e) { return setProblem(messageFor(e)); }
    if (overBy(note, bodyLimit)) return setProblem(tooLongWords("note", overBy(note, bodyLimit)));
    const record = { ...careWrite("growth", child.id, { ...data, event_id: visit.id }, at ? measuredAt(at, visit.data, timeZone) : new Date()), body: note.trim() };
    setBusy(true); setProblem("");
    try {
      const undo = await logCare(b, record);
      tap("success");
      close();
      toast("Measurements saved, and on the Growth chart.", { label: "Undo", onPress: async () => {
        try { await undo(); } catch (e) { toast(messageFor(e)); }
      } });
    } catch (e) { setProblem(messageFor(e)); } finally { setBusy(false); }
  }
  return <View style={{ gap: 10 }}>
    <Copy kind="heading">Measurements</Copy>
    {rows.length > 0 && <Grouped>{rows.map((row) => <Row key={row.id} numericTitle title={growthWords(row.data as Record<string, unknown>)} detail={row.body.trim().split("\n")[0] || undefined} icon="trending-up-outline"
      onPress={() => router.push({ pathname: "/record/[id]", params: { id: row.id, fromVisit: visit.id, ...(at ? { visitAt: at } : {}) } })} />)}</Grouped>}
    {child && (form ? <Card style={{ gap: 12 }}>
      <LogFields id="growth" start={form} onChange={setForm} />
      <Field label="Note (optional)" value={note} onChange={setNote} multiline placeholder="Optional note about these measurements" />
      <Button size="lg" title="Save measurements" busy={busy} onPress={() => void save()} />
      <Button secondary title="Cancel" onPress={close} />
      {/* Under the buttons, and kept until the next Save, so neither moves when it shows or goes. */}
      {!!problem && <Notice error>{problem}</Notice>}
    </Card> : <Button secondary size="lg" icon="add" title="Add measurements" onPress={() => setForm(startForm("growth", b.records, child.id))} />)}
  </View>;
}

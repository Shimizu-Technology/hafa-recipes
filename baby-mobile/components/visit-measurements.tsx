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
import { measuredBaby, visitMeasurements, type Visit } from "@/lib/visits";
import { Button, Card, Copy, Field, Grouped, Notice, Row, tap, useToast } from "@/components/ui";
import { LogFields } from "./log-fields";

/**
 * What the baby measured at this visit, with her notes. Each is a Growth entry linked to the visit, so the visit lists it
 * and the Growth chart plots it beside the birth and every other checkup. Units are the ones she last used for growth.
 */
export function VisitMeasurements({ visit, at }: { visit: Visit; at?: string }) {
  const b = useBaby(), toast = useToast(), timeZone = b.state.bootstrap?.profile.timezone, today = dayKey(profileToday(new Date(), timeZone)),
    child = measuredBaby(b.state.bootstrap?.children ?? [], visit, at ? recordDay(at, timeZone) : today, today),
    rows = visitMeasurements(b.records, visit.id),
    [form, setForm] = useState<LogForm | null>(null), [note, setNote] = useState(""), [problem, setProblem] = useState(""), [busy, setBusy] = useState(false);
  if (!child && !rows.length) return null;
  async function save() {
    if (!child || !form || busy) return;
    let data;
    try { data = dataFrom("growth", form); } catch (e) { return setProblem(messageFor(e)); }
    if (overBy(note, bodyLimit)) return setProblem(tooLongWords("note", overBy(note, bodyLimit)));
    // Taken at the visit, or now if she's adding them before its time has come.
    const taken = at && new Date(at).getTime() < Date.now() ? new Date(at) : new Date(),
      record = { ...careWrite("growth", child.id, { ...data, event_id: visit.id }, taken), body: note.trim() };
    setBusy(true);
    try {
      const undo = await logCare(b, record);
      tap("success");
      setForm(null); setNote(""); setProblem("");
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
      <LogFields id="growth" start={form} onChange={(next) => { setForm(next); setProblem(""); }} />
      <Field label="Notes (optional)" value={note} onChange={setNote} multiline placeholder="What the doctor said" />
      {!!problem && <Notice error>{problem}</Notice>}
      <Button size="lg" title="Save measurements" busy={busy} onPress={() => void save()} />
      <Button secondary title="Cancel" onPress={() => { setForm(null); setProblem(""); }} />
    </Card> : <Button secondary size="lg" icon="add" title="Add measurements" onPress={() => setForm(startForm("growth", b.records, child.id))} />)}
  </View>;
}

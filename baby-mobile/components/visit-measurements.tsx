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
import { measuredAt, measuredBaby, checkupZone, visitDayOf, visitIsSeries, visitMeasurements, type Visit } from "@/lib/visits";
import { Button, Copy, Field, Grouped, Notice, Row, tap, useToast } from "@/components/ui";
import { LogFields } from "./log-fields";

/** What she's typed in the Numbers sheet, by visit, so closing it for a moment doesn't lose it. In memory only. */
const heldForms = new Map<string, { form: LogForm; note: string }>();

/**
 * What the baby measured at this visit, each a Growth entry linked to it, so the visit lists it and the Growth chart
 * plots it beside the birth and every other checkup. Numbers and a note about them only: her doctor's words go in
 * "What they said", which stays hers, where a caregiver who can read Growth can't. Units are her last growth ones.
 * On a series, each date shows its own. On the page it lists them; `adding` is the Numbers sheet, which saves and calls `onSaved`.
 */
export function VisitMeasurements({ visit, at, adding = false, onSaved }: { visit: Visit & { repeats?: boolean }; at?: string; adding?: boolean; onSaved?: () => void }) {
  const b = useBaby(), toast = useToast(), timeZone = b.state.bootstrap?.profile.timezone ?? "", today = dayKey(profileToday(new Date(), checkupZone(visit.data, timeZone))),
    // The day this occurrence is shown on, which a moved date changes; `at` stays the one to come back to.
    when = visit.occurred_at ?? at, visitDay = when ? visitDayOf(when, visit.data, timeZone) : today,
    child = adding ? measuredBaby(b.state.bootstrap?.children ?? [], visit, visitDay, today) : undefined,
    series = visitIsSeries(visit, b.records),
    rows = visitMeasurements(b.records, visit.id).filter((row) => !series || recordDay(row.occurred_at, timeZone) === visitDay),
    // By baby too: an appointment changed to another baby never brings back what was typed for the first.
    key = `${b.owner}:${visit.id}:${visit.child_id ?? ""}`, held = heldForms.get(key),
    [form, setTyped] = useState<LogForm | null>(() => held?.form ?? (child ? startForm("growth", b.records, child.id) : null)), [note, setWords] = useState(held?.note ?? ""),
    setForm = (next: LogForm) => { setTyped(next); heldForms.set(key, { form: next, note }); }, setNote = (next: string) => { setWords(next); if (form) heldForms.set(key, { form, note: next }); },
    [problem, setProblem] = useState(""), [busy, setBusy] = useState(false);
  if (adding) { if (!child || !form) return <Notice>Measurements can be added from the day of the visit, once the baby is born. Nothing has changed.</Notice>; }
  else if (!rows.length) return null;
  async function save() {
    if (!child || !form || busy) return;
    let data;
    try { data = dataFrom("growth", form); } catch (e) { return setProblem(messageFor(e)); }
    if (overBy(note, bodyLimit)) return setProblem(tooLongWords("note", overBy(note, bodyLimit)));
    const record = { ...careWrite("growth", child.id, { ...data, event_id: visit.id }, when ? measuredAt(when, visit.data, timeZone) : new Date()), body: note.trim() },
      sent = heldForms.get(key);
    setBusy(true); setProblem("");
    try {
      const undo = await logCare(b, record);
      tap("success");
      // Only what was sent goes: anything typed while it saved stays for next time.
      if (heldForms.get(key) === sent) heldForms.delete(key);
      toast("Measurements saved, and on the Growth chart.", { label: "Undo", onPress: async () => {
        try { await undo(); } catch (e) { toast(messageFor(e)); }
      } });
      onSaved?.();
    } catch (e) { setProblem(messageFor(e)); } finally { setBusy(false); }
  }
  if (adding) return <View style={{ gap: 12 }}>
    <LogFields id="growth" start={form!} onChange={setForm} />
    <Field label="Note (optional)" value={note} onChange={setNote} multiline placeholder="Optional note about these measurements" />
    <Button size="lg" title="Save measurements" busy={busy} onPress={() => void save()} />
    {/* Under the button, and kept until the next Save, so nothing moves when it shows or goes. */}
    {!!problem && <Notice error>{problem}</Notice>}
  </View>;
  return <View style={{ gap: 10 }}>
    <Copy kind="heading">Measurements</Copy>
    <Grouped>{rows.map((row) => <Row key={row.id} numericTitle title={growthWords(row.data as Record<string, unknown>)} detail={row.body.trim().split("\n")[0] || undefined} icon="trending-up-outline"
      onPress={() => router.push({ pathname: "/record/[id]", params: { id: row.id, fromVisit: visit.id, ...(at ? { visitAt: at } : {}) } })} />)}</Grouped>
  </View>;
}

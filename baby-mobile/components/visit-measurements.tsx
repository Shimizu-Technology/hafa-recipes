import { useReducer, useState } from "react";
import { View } from "react-native";
import { router } from "expo-router";
import { useBaby } from "@/lib/context";
import { measurementLabels } from "@/lib/care-format";
import { messageFor, type BabyRecord, type DeviceState } from "@/lib/models";
import { dataFrom, startForm, type LogForm } from "@/lib/more-logs";
import { occurrenceAt } from "../lib/events";
import { birthGrant } from "../lib/family-access";
import { pendingRecords } from "../lib/outbox";
import { careWrite, logCare } from "@/lib/quick-care";
import { bodyLimit, overBy, tooLongWords } from "@/lib/text-limits";
import { assignmentLabel, generationOf } from "../lib/spaces";
import { profileToday } from "@/lib/timing";
import { dayKey, keyDate, recordDay } from "@/lib/tracker";
import { leadingGrowth, measurementDay } from "../lib/growth-chart";
import { olderChild } from "../lib/child-home";
import { measuredAt, measuredBaby, checkupZone, visitDayOf, visitIsSeries, visitMeasurements, type Visit } from "@/lib/visits";
import { Button, Copy, Field, Grouped, Notice, Row, tap, useClosingToast, useToast } from "@/components/ui";
import { LogFields } from "./log-fields";

/**
 * What she's typed in the Numbers sheet, so closing it for a moment doesn't lose it. In memory only, and held by account,
 * by the baby's space as this phone may see it now, by visit, by date of a series and by baby: a sign-in, a change in
 * access, another date or another baby never brings back what was typed for the first, which waits for it instead.
 */
const sessions = new WeakMap<object, Map<string, { form: LogForm; note: string }>>();

function formsFor(session: object) {
  const existing = sessions.get(session);
  if (existing) return existing;
  const forms = new Map<string, { form: LogForm; note: string }>();
  sessions.set(session, forms);
  return forms;
}

// Sharing changes elsewhere advance the access version without changing who owns this draft.
function draftScope(state: DeviceState, id?: string) {
  const boot = state.bootstrap, space = boot?.spaces?.find(s => s.id === id);
  return [id, generationOf(boot, id), space?.role, space?.kind === "family" ? birthGrant(state, id) : undefined];
}

function accessStamp(state: DeviceState, id?: string) {
  const boot = state.bootstrap, space = boot?.spaces?.find(s => s.id === id);
  return JSON.stringify([boot?.generation, ...draftScope(state, id),
    Math.max(space?.access_version ?? 0, id ? state.changes?.access?.[id] ?? 0 : 0)]);
}

/**
 * What the baby measured at this visit, each a Growth entry linked to it, so the visit lists it and the Growth chart
 * plots it beside the birth and every other checkup. Numbers and a note about them only: her doctor's words go in
 * "What they said", which stays hers, where a caregiver who can read Growth can't. Units are her last growth ones.
 * On a series, each date shows its own. On the page it lists them; `adding` is the Numbers sheet, which saves and calls `onSaved`.
 */
export function VisitMeasurements({ visit, at, adding = false, onSaved }: { visit: Visit & { repeats?: boolean }; at?: string; adding?: boolean; onSaved?: () => void }) {
  const b = useBaby();
  const heldForms = formsFor(b.api);
  const toast = useToast(), closing = useClosingToast(), timeZone = b.state.bootstrap?.profile.timezone ?? "", now = new Date(), today = dayKey(profileToday(now, checkupZone(visit.data, timeZone))),
    // The day this occurrence is shown on, which a moved date changes; `at` stays the one to come back to.
    when = visit.occurred_at ?? at, visitToday = visitDayOf(now.toISOString(), visit.data, timeZone),
    visitDay = when ? visitDayOf(when, visit.data, timeZone) : visitToday,
    children = b.state.bootstrap?.children ?? [],
    child = adding ? measuredBaby(children, visit, visitDay, today, visitToday) : undefined,
    takenAt = when ? measuredAt(when, visit.data, timeZone, now) : now,
    visitInfo = () => when && visit.data ? { child_id: visit.child_id, occurred_at: when, data: visit.data } : undefined,
    standing = !!child && olderChild(child, keyDate(dayOfMeasurement({ occurred_at: takenAt.toISOString(), child_id: child.id, data: { event_id: visit.id } }))),
    series = visitIsSeries(visit, b.records),
    rows = visitMeasurements(b.records, visit.id).filter((row) => !series || recordDay(row.occurred_at, timeZone) === visitDay),
    // A series' date by the one it was opened for, which a moved date keeps. One visit is one, whatever its date.
    occurrence = series ? at ?? when ?? "" : "",
    // What this sheet drew with, for Save to check against what the phone holds by then.
    access = accessStamp(b.state, child?.space_id), listed = b.records.some(row => row.id === visit.id) || !!visit.data?.category,
    key = child ? JSON.stringify([b.owner, ...draftScope(b.state, child.space_id), visit.id, occurrence, child.id]) : "", held = heldForms.get(key),
    // Read from what's held on each render, so a change of baby, date or access shows that one's and never carries this one over.
    // Units come from readings already taken since birth, as on the growth sheet: never a future or pre-birth one.
    form = held?.form ?? (child ? startForm("growth", leadingGrowth(b.records, now, child, timeZone,
      (eventId) => b.records.find((row) => row.id === eventId && row.kind === "event")), child.id, b.units) : null), note = held?.note ?? "",
    [, redraw] = useReducer((n: number) => n + 1, 0),
    setForm = (next: LogForm) => { heldForms.set(key, { form: next, note: heldForms.get(key)?.note ?? note }); redraw(); },
    setNote = (next: string) => { if (form) heldForms.set(key, { form: heldForms.get(key)?.form ?? form, note: next }); redraw(); },
    [problem, setProblem] = useState(""), [busy, setBusy] = useState(false);
  function dayOfMeasurement(row: Pick<BabyRecord, "occurred_at" | "child_id" | "data">) {
    return measurementDay(row, recordDay(row.occurred_at, timeZone), timeZone, visitInfo);
  }
  if (adding) { if (!child || !form) return <Notice>Measurements can be added from the day of the visit, once the baby is born. Nothing has changed.</Notice>; }
  else if (!rows.length) return null;
  async function save() {
    if (!child || !form || busy) return;
    // Who it's for, checked against what this phone holds now: the visit may have moved to another baby or gone since
    // this sheet drew. Nothing is sent then, and what she typed stays with the baby it was typed for.
    const changed = "This visit changed while the sheet was open, so nothing was saved. What you typed is kept.";
    const valid = (state: DeviceState) => {
      const latest = pendingRecords(state).find(row => row.id === visit.id);
      if (!latest && listed) return false;
      if (latest) {
        // occurrenceAt falls back to the first date, even when that date was cancelled.
        const selected = Date.parse(at ?? latest.occurred_at);
        if (latest.data.exceptions?.some(item => item.cancelled && Date.parse(item.original_start) === selected)) return false;
        const shown = occurrenceAt(latest, at);
        if (latest.kind !== "event" || latest.space_id !== visit.space_id ||
            (when && Date.parse(shown.occurrence_start) !== Date.parse(when)) ||
            (series && at && Date.parse(shown.original_start) !== Date.parse(at)) ||
            !!shown.all_day !== !!visit.data?.all_day || latest.data.timezone !== visit.data?.timezone ||
            (visit.data?.category && latest.data.category !== visit.data.category)) return false;
      }
      const baby = measuredBaby(state.bootstrap?.children ?? [], latest ?? visit, visitDay, today, visitToday);
      return b.current() && !!baby && baby.id === child.id && accessStamp(state, baby.space_id) === access &&
        state.bootstrap?.profile.timezone === timeZone &&
        !state.bootstrap?.spaces?.some(space => space.id === baby.space_id && space.role === "caregiver");
    };
    if (!valid(b.latest())) return setProblem(changed);
    let data;
    try { data = dataFrom("growth", form); } catch (e) { return setProblem(messageFor(e)); }
    if (overBy(note, bodyLimit)) return setProblem(tooLongWords("note", overBy(note, bodyLimit)));
    const record = { ...careWrite("growth", child.id, { ...data, event_id: visit.id }, takenAt), body: note.trim() },
      sent = heldForms.get(key);
    setBusy(true); setProblem("");
    try {
      const undo = await logCare(b, record, state => {
        if (!valid(state)) throw Error(changed);
        return state;
      });
      tap("success");
      // Only what was sent goes: anything typed while it saved stays for next time.
      if (heldForms.get(key) === sent) heldForms.delete(key);
      closing("Measurements saved, and on the Growth chart.", { label: "Undo", onPress: async () => {
        try { await undo(); } catch (e) { toast(messageFor(e)); }
      } });
      onSaved?.();
    } catch (e) { setProblem(messageFor(e)); } finally { setBusy(false); }
  }
  if (adding) return <View style={{ gap: 12 }}>
    <Copy kind="heading">{`For ${assignmentLabel(child!, b.state.bootstrap!)}`}</Copy>
    <LogFields key={key} id="growth" start={form!} standing={standing} onChange={setForm} />
    <Field label="Note (optional)" value={note} onChange={setNote} multiline placeholder="Optional note about these measurements" />
    <Button size="lg" title="Save measurements" busy={busy} onPress={() => void save()} />
    {/* Under the button, and kept until the next Save, so nothing moves when it shows or goes. */}
    {!!problem && <Notice error>{problem}</Notice>}
  </View>;
  return <View style={{ gap: 10 }}>
    <Copy kind="heading">Measurements</Copy>
    <Grouped>{rows.map((row) => {
      const measured = children.find((one) => one.id === row.child_id);
      const date = dayOfMeasurement(row);
      return <Row key={row.id} wrap numericTitle title={measurementLabels(row.data, b.units, !!measured && olderChild(measured, keyDate(date)))} detail={row.body.trim().split("\n")[0] || undefined} icon="trending-up-outline"
        onPress={() => router.push({ pathname: "/record/[id]", params: { id: row.id, fromVisit: visit.id, ...(at ? { visitAt: at } : {}) } })} />;
    })}</Grouped>
  </View>;
}

import { useEffect, useRef, useState } from "react";
import { TextInput, View } from "react-native";
import { router } from "expo-router";
import { useBaby } from "@/lib/context";
import { acceptableDay, dayOfRecord, milestoneInstant } from "@/lib/milestones";
import { messageFor } from "@/lib/models";
import { careWrite, logCare } from "@/lib/quick-care";
import { assignmentLabel } from "../lib/spaces";
import { profileToday } from "@/lib/timing";
import { dayKey, dayRange } from "@/lib/tracker";
import { heldDrafts, holdDraft, measuredBaby, checkupZone, visitDayOf, type Visit } from "@/lib/visits";
import { shotLabel, shotNames, visitShots } from "@/lib/well-visits";
import { Button, Copy, Field, Grouped, Notice, Row, tap, useClosingToast, useToast } from "./ui";

// Shots are dates. Prefer the usual profile noon, but when that would
// shift the date at the clinic, use the middle of the overlapping hours.
function shotInstant(day: string, profile: string, clinic: string) {
  const noon = milestoneInstant(day, profile);
  if (profile === clinic) return noon;
  const local = dayRange(day, profile), there = dayRange(day, clinic);
  const start = Math.max(Date.parse(local.from), Date.parse(there.from));
  const end = Math.min(Date.parse(local.to), Date.parse(there.to));
  // Across the date line there may be no shared instant. Keep the clinic date.
  if (start >= end) return milestoneInstant(day, clinic);
  if (noon.getTime() >= start && noon.getTime() < end) return noon;
  return new Date((start + end) / 2);
}

/**
 * Shots given at this visit, each a Shot entry linked to it, dated the visit's day. Well visits & shots, Tracker and the
 * doctor summary list them as any other shot. The vaccine card is a paper, from Photo of a paper.
 * On the page it lists them; `adding` is the Shots sheet, which saves one and calls `onSaved`. `arrived` says the sheet is still.
 */
export function VisitShots({ visit, at, adding = false, arrived = true, onSaved }: { visit: Visit; at?: string; adding?: boolean; arrived?: boolean; onSaved?: () => void }) {
  const b = useBaby(), toast = useToast(), closing = useClosingToast(), timeZone = b.state.bootstrap?.profile.timezone ?? "", today = dayKey(profileToday(new Date(), checkupZone(visit.data, timeZone))),
    // The day this occurrence is shown on, which a moved date changes; `at` stays the one to come back to.
    when = visit.occurred_at ?? at, visitDay = when ? visitDayOf(when, visit.data, timeZone) : today,
    // A shot is given to a born baby, from the birth date to today, as Well visits & shots has it.
    measured = measuredBaby(b.state.bootstrap?.children ?? [], visit, visitDay, today),
    child = adding && measured && acceptableDay(visitDay, measured.birth_date, today) ? measured : undefined,
    // A repeating visit's shots are each given on one of its dates, so each date shows only its own.
    rows = visitShots(b.records, visit.id).filter((row) => !visit.data?.recurrence || dayOfRecord(row, timeZone) === visitDay),
    // Names this family already gave this baby, less what's on this date already. None the first time, and no names of ours.
    chips = child ? shotNames(b.records, child.id, rows.map((row) => row.title)) : [],
    // A name half-typed outlasts the sheet, as a question on the visit does.
    held = `${b.owner}:shot`, [name, setTyped] = useState(() => heldDrafts(held)[visit.id] ?? ""), setName = (next: (now: string) => string) => setTyped((now) => { const typed = next(now); holdDraft(held, visit.id, typed); return typed; }),
    [busy, setBusy] = useState(false), [problem, setProblem] = useState(""), field = useRef<TextInput>(null);
  // The first time there's nothing to tap, so the box takes the keyboard once the sheet is still.
  useEffect(() => { if (arrived && child && !chips.length) field.current?.focus(); }, [arrived]);
  if (adding ? !child : !rows.length) return adding ? <Notice>Shots can be added from the day of the visit, once the baby is born. Nothing has changed.</Notice> : null;
  async function save(typed: string) {
    if (!child || !typed.trim() || busy) return;
    setBusy(true);
    setProblem("");
    try {
      const undo = await logCare(b, { ...careWrite("custom", child.id, { label: shotLabel, event_id: visit.id }, shotInstant(visitDay, timeZone, checkupZone(visit.data, timeZone))), title: typed.trim(), body: "" });
      tap("success");
      // Only what was saved clears: a name typed while it saved stays.
      setName((now) => now === typed ? "" : now);
      closing("Shot saved on this visit.", { label: "Undo", onPress: async () => {
        try { await undo(); } catch (e) { toast(messageFor(e)); }
      } });
      onSaved?.();
    } catch (e) { setProblem(messageFor(e)); } finally { setBusy(false); }
  }
  if (!adding) return <View style={{ gap: 10 }}>
    <Copy kind="heading">Shots at this visit</Copy>
    <Grouped>{rows.map((row) => <Row key={row.id} title={row.title} icon="medkit-outline"
      onPress={() => router.push({ pathname: "/record/[id]", params: { id: row.id, fromVisit: visit.id, ...(at ? { visitAt: at } : {}) } })} />)}</Grouped>
  </View>;
  return <View style={{ gap: 10 }}>
    <Copy kind="heading">{`For ${assignmentLabel(child!, b.state.bootstrap!)}`}</Copy>
    {chips.length > 0 && <>
      <Copy kind="small" tone="muted">{`Given to ${child!.name.trim() || "this baby"} before. Tap one to add it.`}</Copy>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {chips.map((chip) => <Button key={chip} secondary icon="add" title={chip} maxFontSizeMultiplier={1.6} accessibilityLabel={`Add ${chip}`} disabled={busy} onPress={() => void save(chip)} />)}
      </View>
    </>}
    <Field label="Which shot?" value={name} onChange={(typed) => setName(() => typed)} inputRef={field} maxLength={120} onSubmit={() => void save(name)} returnKeyType="done" />
    <Button size="lg" icon="add" title="Add shot" disabled={!name.trim()} busy={busy} onPress={() => void save(name)} />
    {/* Under every button, so none moves when it shows or goes. */}
    {!!problem && <Notice error>{problem}</Notice>}
  </View>;
}

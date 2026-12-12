import { useRef, useState } from "react";
import { Modal, ScrollView, View } from "react-native";
import * as Crypto from "expo-crypto";
import { router } from "expo-router";
import { useBaby } from "@/lib/context";
import { messageFor, type BabyRecord, type Child } from "../lib/models";
import { amendCare, undoSaved } from "../lib/quick-care";
import { friendlyTime } from "../lib/care-format";
import { clockIn, keyDate, recordDay } from "../lib/tracker";
import { birthDayLines, birthSteps, bornAt, bornMeasures, byInstant, chooseWater, fixedSteps, isFalseAlarm, isWaterStep, laborSuggestion, recentWater, stepTitle, stepWrite, waterChoices, waterTitle, waterWords, type BirthStep, type WaterKey } from "../lib/birth-day";
import { waterCall, waterCallRoom, waterCallSources } from "../lib/medical-wording";
import type { Voice } from "../lib/labor";
import { DateField } from "./date-field";
import { useMinuteClock } from "./care-glance";
import { deleteWithUndo } from "./record-menu";
import { MedicalSource } from "./medical-source";
import { Button, Card, Chips, Choice, Copy, Grouped, QuietRow, Row, tap, useColors, useToast } from "./ui";

/**
 * One tap logs a step at this minute, with Undo. Kept on this phone first, so it saves with no signal in the delivery room.
 * Gives the new step's id, so the water breaking can open its sheet straight after.
 */
export function useBirthDayLog(child: Child | null) {
  const b = useBaby(), toast = useToast(), writing = useRef(false), timeZone = b.state.bootstrap!.profile.timezone;
  return async (step: BirthStep, title: string, at = new Date()): Promise<string | false> => {
    if (!child || writing.current || !title.trim()) return false;
    writing.current = true;
    try {
      const record = stepWrite(child, step, at, title);
      // In the baby's space, not her own journal's: a family's reaches the other parent.
      await b.queue({ id: Crypto.randomUUID(), generation: b.state.bootstrap!.generation, type: "save", record, files: [], ...(record.space_id ? { space_id: record.space_id } : {}) });
      const undo = undoSaved(b, record);
      tap("success");
      toast(`${record.title} · ${clockIn(at, timeZone)}`, { label: "Undo", onPress: async () => { try { await undo(); toast("Undone."); } catch (e) { toast(messageFor(e)); } } });
      return record.id;
    } catch (e) { toast(messageFor(e)); return false; }
    finally { writing.current = false; }
  };
}

/**
 * Left, checked in, labor and the birth: one big row each, the same height logged or not, so a tap only changes its own
 * words. A logged one opens its time to fix (`onEdit`). The birth is the baby's own, added on the birth screen.
 */
export function BirthDaySteps({ child, onEdit }: { child: Child; onEdit: (row: BabyRecord) => void }) {
  const b = useBaby(), now = useMinuteClock(), log = useBirthDayLog(child), timeZone = b.state.bootstrap!.profile.timezone,
    steps = birthSteps(b.records, child.id), born = bornAt(child, timeZone),
    labor = steps.some((row) => row.data.birth_step === "labor"), suggestion = labor ? null : laborSuggestion(b.records, child.id, now);
  return <View style={{ gap: 8 }}>
    <Grouped>
      {fixedSteps.map(({ step, title, icon }) => {
        const row = steps.find((one) => one.data.birth_step === step);
        return <Row key={step} title={title} icon={row ? "checkmark-circle" : icon} numericDetail detailLines={1}
          detail={row ? `${friendlyTime(row.occurred_at, now, timeZone)} · Tap to change` : "Tap when it happens"}
          onPress={() => row ? onEdit(row) : void log(step, title)} />;
      })}
      <Row title="Baby is here" icon={child.birth_date ? "checkmark-circle" : "heart-outline"} numericDetail detailLines={1}
        detail={child.birth_date ? `Born ${born ? friendlyTime(born.toISOString(), now, timeZone) : dayWords(child.birth_date)}` : "Add the day and time"}
        onPress={() => router.push({ pathname: child.birth_date ? "/birth-record" : "/birth", params: { id: child.id } })} />
    </Grouped>
    {/* Under the rows, so it going once labor is logged moves nothing she's reaching for. */}
    {!!suggestion && <Button secondary title={`Labor started ${clockIn(new Date(suggestion), timeZone)}`} accessibilityLabel={`Log labor started at ${clockIn(new Date(suggestion), timeZone)}, your first timed contraction`}
      onPress={() => void log("labor", "Labor started", new Date(suggestion))} />}
    {!!suggestion && <Copy kind="small" tone="muted">From the first contraction you timed.</Copy>}
  </View>;
}

/** Room under the buttons for what went wrong, kept from the start so a problem never moves them (UI-07). */
const roomForProblem = "That time couldn’t be saved. Check your connection and try again.";

/**
 * A logged step's time, to fix with the minute buttons or the picker, or to delete with Undo. It's a sheet over the page,
 * so opening it, or switching to another step, moves no row she's reaching for (UI-07, #1023). A toast would show behind
 * the sheet, so what went wrong is said in it, under the buttons. The water breaking's also asks amount, color and odor,
 * and, while she's expecting (`call`), when to call in `voice`'s words.
 */
export function StepEditor({ row, onDone, week, voice = "mine", call = true, logged = false }: { row: BabyRecord; onDone: () => void; week?: number; voice?: Voice; call?: boolean;
  /** Opened straight after the tap that logged it, over its toast's Undo: the sheet says it's saved, and how to take it back. */
  logged?: boolean }) {
  const b = useBaby(), c = useColors(), toast = useToast(), timeZone = b.state.bootstrap!.profile.timezone, [problem, setProblem] = useState("");
  // Undo stays as long as its toast does, which is longer with VoiceOver on (`deleteWithUndo`).
  async function remove() {
    setProblem("");
    try {
      if (!(await deleteWithUndo(b, toast, [row], row.title, onDone))) setProblem("That couldn’t be deleted. Try again.");
    } catch (e) { setProblem(messageFor(e)); }
  }
  const move = (iso: string) => {
    setProblem("");
    void amendCare(b, row.id, () => ({ occurred_at: iso })).catch((e) => setProblem(messageFor(e)));
  };
  // Each tap saves at once, as the time does; a tap on the one chosen takes it back off.
  const choose = (key: WaterKey, value: string) => {
    setProblem("");
    void amendCare(b, row.id, (record) => ({ data: { ...record.data, water: chooseWater(record.data.water, key, value) } })).catch((e) => setProblem(messageFor(e)));
  };
  // A false alarm, marked or taken back in one tap. Taken back as false, not left out, or the API keeps the mark it has.
  // One typed before details gets its empty `water` too, so it stays a water step if its title is changed in Journal.
  const markFalseAlarm = () => {
    setProblem("");
    void amendCare(b, row.id, (record) => ({ data: { ...record.data, water: record.data.water ?? {}, false_alarm: record.data.false_alarm !== true } })).catch((e) => setProblem(messageFor(e)));
  };
  const water = isWaterStep(row), falseAlarm = isFalseAlarm(row), said = waterCall(row.data.water, week, voice, falseAlarm), room = waterCallRoom(voice);
  return <Modal transparent animationType="slide" onRequestClose={onDone}>
    <View style={{ flex: 1, backgroundColor: c.scrim, justifyContent: "flex-end", padding: 18, paddingBottom: 36 }}>
      {/* The water breaking's is taller: it scrolls on an SE at the largest text, and the others fit as before. */}
      <ScrollView style={{ flexGrow: 0, flexShrink: 1 }} keyboardShouldPersistTaps="handled">
      <Card>
        <Copy kind="label">{row.title}</Copy>
        {/* From the sheet's first draw and never changing while it's open, so nothing under it moves (UI-07). */}
        {logged && <Copy kind="small" tone="muted">Saved. Delete takes it back.</Copy>}
        <DateField label="When" value={row.occurred_at} timeZone={timeZone} maximumDate={new Date()} nudges={() => ({ latest: new Date() })} onChange={move} />
        {water && waterChoices.map(({ key, label, options }) => <View key={key} style={{ gap: 6 }}>
          <Copy kind="small" tone="muted">{label}</Copy>
          <Chips label={label} value={row.data.water?.[key] ?? ""} options={options.map(({ value, label: words }) => ({ value, label: words }))} onChange={(value) => choose(key, value)} />
        </View>)}
        {/* Kept for the doctor rather than deleted. Only its tick changes, so nothing under it moves (UI-07). */}
        {water && <Choice label="It was a false alarm" selected={falseAlarm} onPress={markFalseAlarm} />}
        {/* Under the choices, in room kept for its longest, so it changing never moves Done or Delete (UI-07). */}
        {water && call && <View>
          <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ opacity: 0, gap: 2 }}>
            <Copy kind="label">{room.title}</Copy><Copy kind="small">{room.line}</Copy>
          </View>
          <View accessible style={{ position: "absolute", top: 0, left: 0, right: 0, gap: 2 }}>
            <Copy kind="label" tone={said.now ? "error" : undefined}>{said.title}</Copy><Copy kind="small">{said.line}</Copy>
          </View>
        </View>}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <Button title="Done" onPress={onDone} />
          <Button secondary icon="trash-outline" title="Delete" onPress={() => void remove()} />
        </View>
        <View>
          <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ opacity: 0 }}><Copy kind="small" lines={2}>{roomForProblem}</Copy></View>
          <View style={{ position: "absolute", top: 0, left: 0, right: 0 }}><Copy kind="small" tone="error" lines={2}>{problem}</Copy></View>
        </View>
        {water && call && <View>{waterCallSources.map(({ source, url }) => <MedicalSource key={url} source={source} url={url} />)}</View>}
      </Card>
      </ScrollView>
    </View>
  </Modal>;
}

/**
 * The water breaking, one tap at any week, on the contraction screen (Kami, Dec 12): it's logged at this minute and its
 * sheet opens for amount, color and odor. One from the last two days shows here instead, and opens, so a second tap never
 * logs it twice. The same height logged or not, so it changing moves nothing (UI-07). Parents only, as every step is.
 *
 * A false alarm is never the water breaking, so the row stays ready for a real one, and the latest false alarm gets a quiet
 * row of its own under it, to reopen: unmark it, fix its time, add details or delete it. Before 37 weeks it's the only way
 * back to it (Birth day isn't offered yet). It's kept beside a real one too, as the record of the scare. It only comes or
 * goes once the sheet she changed it in has closed, under the row she tapped, so nothing above it ever moves.
 */
export function WaterRow({ child, week, voice }: { child: Child; week?: number; voice: Voice }) {
  // The minute clock can be up to 30 seconds behind when the phone wakes; Date.now() never is.
  const b = useBaby(), minute = useMinuteClock(), now = new Date(Math.max(minute.getTime(), Date.now())), log = useBirthDayLog(child), timeZone = b.state.bootstrap!.profile.timezone,
    [open, setOpen] = useState<{ id: string; fresh: boolean } | null>(null), logged = recentWater(b.records, child.id, now),
    editing = open ? b.records.find((row) => row.id === open.id) : undefined, latestScare = recentWater(b.records, child.id, now, true),
    // Held as it was while a sheet is open; a delete closes the sheet, as its row is gone.
    scareShown = useRef(latestScare);
  if (!editing) scareShown.current = latestScare;
  const scare = scareShown.current;
  return <>
    <Grouped>
      <Row title={waterTitle} icon={logged ? "checkmark-circle" : "water-outline"} numericDetail detailLines={1}
        detail={logged ? `${friendlyTime(logged.occurred_at, now, timeZone)} · ${waterWords(logged.data.water) || "Tap to add details"}` : "Tap when it happens"}
        onPress={async () => { if (logged) return setOpen({ id: logged.id, fresh: false }); const id = await log("other", waterTitle); if (id) setOpen({ id, fresh: true }); }} />
    </Grouped>
    {!!scare && <QuietRow title={`False alarm · ${friendlyTime(scare.occurred_at, now, timeZone)}`} detail="Tap to change" onPress={() => setOpen({ id: scare.id, fresh: false })} />}
    {!!editing && <StepEditor key={editing.id} row={editing} week={week} voice={voice} logged={open!.fresh} onDone={() => setOpen(null)} />}
  </>;
}

const dayWords = (day: string) => keyDate(day).toLocaleDateString(undefined, { month: "short", day: "numeric" });
/** "Dec 9, 10:30 PM": a memory's time, not one relative to today. */
const whenWords = (iso: string, timeZone: string) => `${dayWords(recordDay(iso, timeZone))}, ${clockIn(new Date(iso), timeZone)}`;

/** The birth day in order, for the birth record: each step, the birth with what the hospital measured, and how long it all took. */
export function BirthTimeline({ child }: { child: Child }) {
  const b = useBaby(), timeZone = b.state.bootstrap!.profile.timezone, steps = birthSteps(b.records, child.id), born = bornAt(child, timeZone),
    measures = bornMeasures(b.records, child, timeZone), name = child.name.trim() || "Your baby",
    birth = child.birth_date ? [{ id: "born", at: born?.toISOString() ?? null, title: [`${name} was born`, measures].filter(Boolean).join(" · ") }] : [],
    // A birth with no time known goes last: everything else that day was before it.
    entries = [...steps.map((row) => ({ id: row.id, at: row.occurred_at as string | null, title: stepTitle(row) })), ...birth]
      .sort((one, two) => (one.at && two.at ? byInstant(one.at, two.at) : Number(!one.at) - Number(!two.at)));
  if (!entries.length) return <Copy kind="small" tone="muted">When you left, checked in and labor started, as you log them.</Copy>;
  return <View style={{ gap: 6 }}>
    {entries.map((entry) => <Copy key={entry.id} numeric>{`${entry.at ? whenWords(entry.at, timeZone) : dayWords(child.birth_date!)} · ${entry.title}`}</Copy>)}
    {birthDayLines(steps, born, child.name).map((line) => <Copy key={line} kind="label">{line}</Copy>)}
  </View>;
}

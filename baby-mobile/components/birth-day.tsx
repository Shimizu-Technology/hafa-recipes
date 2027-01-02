import { Fragment, useLayoutEffect, useRef, useState } from "react";
import { KeyboardAvoidingView, Modal, Platform, ScrollView, Text, View, useWindowDimensions } from "react-native";
import * as Crypto from "expo-crypto";
import { router } from "expo-router";
import { useBaby } from "@/lib/context";
import { messageFor, type BabyRecord, type CheckDetails, type Child, type RecordData, type SentHomeDetails, type SentHomeReason } from "../lib/models";
import { amendCare, undoSaved } from "../lib/quick-care";
import { friendlyTime } from "../lib/care-format";
import { startingUnit } from "../lib/child-setup";
import { adultWeightUnit } from "../lib/units";
import { clockIn, keyDate, recordDay } from "../lib/tracker";
import {
  activeVisit,
  birthDayLines,
  birthSteps,
  bornAt,
  bornMeasures,
  byInstant,
  chooseDilation,
  chooseDilationRange,
  chooseEffacement,
  chooseStation,
  chooseWater,
  commonDilationRanges,
  dilationValues,
  editWeightDraft,
  effacementValues,
  fixedSteps,
  initWeightDraft,
  isCheckStep,
  isFalseAlarm,
  isWaterStep,
  laborSuggestion,
  recentWater,
  sentHomeReasons,
  stationValues,
  stepTitle,
  stepWrite,
  switchWeightDraftUnit,
  toggleSentHomeReason,
  waterChoices,
  waterTitle,
  waterWords,
  type BirthStep,
  type WaterKey,
  type WeightUnit,
} from "../lib/birth-day";
import { statedExpecting } from "../lib/expecting";
import { waterCall, waterCallRoom, waterCallSources } from "../lib/medical-wording";
import type { Voice } from "../lib/labor";
import { CheckPhotos } from "./check-photos";
import { DateField } from "./date-field";
import { useMinuteClock } from "./care-glance";
import { deleteWithUndo } from "./record-menu";
import { MedicalSource } from "./medical-source";
import { Button, Card, Chips, Choice, Copy, Field, Grouped, PressTarget, QuietRow, Row, fonts, tap, useColors, useToast } from "./ui";
import { wordsLimit } from "../lib/text-limit";

/** Debounce delay before auto-saving typed text (note, weight, instructions) so a killed app doesn't lose them. */
export const STEP_SAVE_DEBOUNCE_MS = 600;

/**
 * One tap logs a step at this minute, with Undo. Kept on this phone first, so it saves with no signal in the delivery room.
 * Gives the new step's id, so Check, Sent home and Water broke can open their sheet straight after.
 */
export function useBirthDayLog(child: Child | null) {
  const b = useBaby(), toast = useToast(), writing = useRef(false), timeZone = b.state.bootstrap!.profile.timezone;
  return async (step: BirthStep, title: string, at = new Date(), extra?: { body?: string; data?: Partial<RecordData> }): Promise<string | false> => {
    if (!child || writing.current || !title.trim()) return false;
    writing.current = true;
    try {
      const record = stepWrite(child, step, at, title, extra);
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
 * words. After "Sent home", Left and Checked in reset for the next trip so she can log leaving again.
 */
export function BirthDaySteps({ child, onEdit }: { child: Child; onEdit: (row: BabyRecord) => void }) {
  const b = useBaby(), now = useMinuteClock(), log = useBirthDayLog(child), timeZone = b.state.bootstrap!.profile.timezone,
    steps = birthSteps(b.records, child.id), born = bornAt(child, timeZone), visit = activeVisit(steps, born),
    labor = steps.some((row) => row.data.birth_step === "labor"), suggestion = labor ? null : laborSuggestion(b.records, child.id, now);
  return <View style={{ gap: 8 }}>
    <Grouped>
      {fixedSteps.map(({ step, title, icon }) => {
        const source = step === "labor" ? steps : (visit?.steps ?? []);
        const row = source.find((one) => one.data.birth_step === step);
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

function parseWeight(text: string): number | null | "invalid" {
  const clean = text.trim().replace(",", ".");
  if (!clean) return null;
  if (!/^(\d+\.?\d*|\.\d+)$/.test(clean)) return "invalid";
  const value = Number(clean);
  return Number.isFinite(value) && value > 0 && value <= 1000 ? value : "invalid";
}

/** Horizontal multi-select chips for Sent home reasons (UI-01 single row, minHeight 44). */
function ReasonChips({ selected, onToggle }: { selected: readonly SentHomeReason[]; onToggle: (reason: SentHomeReason) => void }) {
  const c = useColors(), { fontScale, width } = useWindowDimensions();
  return <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
    {sentHomeReasons.map(({ value, label }) => {
      const on = selected.includes(value);
      return <PressTarget
        key={value}
        accessibilityRole="checkbox"
        accessibilityLabel={label}
        accessibilityState={{ checked: on }}
        onPress={() => { tap(); onToggle(value); }}
        style={{
          minHeight: 44,
          paddingHorizontal: 16,
          paddingVertical: 10,
          borderRadius: 999,
          justifyContent: "center",
          alignItems: "center",
          backgroundColor: on ? c.action : c.soft,
        }}
      >
        <Text key={fontScale} maxFontSizeMultiplier={wordsLimit(15, width)} style={{ fontFamily: fonts.semibold, fontSize: 15, lineHeight: 20, color: on ? c.onAction : c.text }}>
          {label}
        </Text>
      </PressTarget>;
    })}
  </ScrollView>;
}

/**
 * A logged step's sheet: time, step-specific details (Check, Sent home, Water broke), a note on any step, and Delete with
 * Undo. Uses KeyboardAvoidingView + automaticallyAdjustKeyboardInsets (matching components/sheet.tsx) so focused fields
 * and Done stay visible above the keyboard on an iPhone SE, and never moves the page behind it (UI-07).
 */
export function StepEditor({ row, onDone, onDraftText, week, voice = "mine", call = true, logged = false, autoFocus = false }: {
  row: BabyRecord;
  onDone: () => void;
  onDraftText?: (text: string) => void;
  week?: number;
  voice?: Voice;
  call?: boolean;
  /** Opened straight after the tap that logged it, over its toast's Undo: the sheet says it's saved, and how to take it back. */
  logged?: boolean;
  /** Focus the Note field straight away when opened from a row's one-tap Add/Edit note button. */
  autoFocus?: boolean;
}) {
  const b = useBaby(), c = useColors(), toast = useToast(), timeZone = b.state.bootstrap!.profile.timezone, [problem, setProblem] = useState(""),
    // Hers to call "My weight" only once the family has said who's expecting, which holds after the birth too. Anyone else, and
    // a phone that can't tell, says "Her weight".
    mine = !!b.owner && statedExpecting(b.state.bootstrap!.children.find((one) => one.id === row.child_id)) === b.owner,
    defaultWeightUnit: WeightUnit = b.units ? adultWeightUnit(b.units) : startingUnit(b.records) === "metric" ? "kg" : "lb",
    initialWeightInput = row.data.check?.weight != null ? String(row.data.check.weight) : "",
    initialWeightUnit: WeightUnit = row.data.check?.weight_unit ?? defaultWeightUnit,
    initialWeightDraft = switchWeightDraftUnit(initWeightDraft(initialWeightInput, initialWeightUnit),
      initialWeightInput ? b.state.checkDisplayUnits?.[row.id]?.unit ?? (b.units ? defaultWeightUnit : initialWeightUnit) : initialWeightUnit),
    initialInstructions = row.data.sent_home?.instructions ?? "",
    [note, setNote] = useState(row.body),
    [weightDraft, setWeightDraft] = useState(initialWeightDraft),
    [instructions, setInstructions] = useState(initialInstructions);
  const weightInput = weightDraft.input;
  const weightUnit = weightDraft.unit;

  const water = isWaterStep(row),
    falseAlarm = isFalseAlarm(row),
    isCheck = isCheckStep(row),
    isSentHome = row.data.birth_step === "sent_home",
    said = waterCall(row.data.water, week, voice, falseAlarm),
    room = waterCallRoom(voice);

  const draftRef = useRef({ note: row.body, weight: initialWeightDraft, instructions: initialInstructions });
  const savedRef = useRef({
    note: row.body.trim(),
    weight: row.data.check?.weight ?? null as number | null,
    weightUnit: (row.data.check?.weight_unit ?? null) as WeightUnit | null,
    instructions: initialInstructions.trim(),
  });
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  const clearPendingSave = () => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearPendingSave();
    };
  }, []);

  const saves = useRef(Promise.resolve(true));
  function persistDraft(strict: boolean) {
    // A dismissal must wait for a preceding autosave before comparing the last saved values.
    saves.current = saves.current.then(() => saveCurrentDraft(strict));
    return saves.current;
  }

  async function saveCurrentDraft(strict: boolean): Promise<boolean> {
    const draft = draftRef.current;
    const trimmedNote = draft.note.trim();
    const targetWeightInput = draft.weight.origin?.input ?? "";
    const targetWeightUnit = draft.weight.origin?.unit ?? draft.weight.unit;
    const noteChanged = trimmedNote !== savedRef.current.note;

    let checkWeightChanged = false;
    let parsedWeight: number | null = savedRef.current.weight;
    if (isCheck) {
      const parsed = parseWeight(targetWeightInput);
      if (parsed === "invalid") {
        if (strict) {
          setProblem("Enter a weight greater than 0, or leave it blank.");
          return false;
        }
      } else {
        parsedWeight = parsed;
        checkWeightChanged = parsedWeight !== savedRef.current.weight || (parsedWeight !== null && targetWeightUnit !== savedRef.current.weightUnit);
      }
    }

    const trimmedInstructions = draft.instructions.trim();
    const instructionsChanged = isSentHome && trimmedInstructions !== savedRef.current.instructions;

    try {
      if (isCheck) {
        const preferred = b.units ? defaultWeightUnit : targetWeightUnit;
        const display = parsedWeight !== null && draft.weight.unit !== preferred ? draft.weight.unit : undefined;
        if (b.latest().checkDisplayUnits?.[row.id]?.unit !== display) {
          await b.commit((state) => {
            const units = { ...state.checkDisplayUnits };
            if (display) units[row.id] = { unit: display, space_id: row.space_id, generation: row.generation };
            else delete units[row.id];
            return { ...state, checkDisplayUnits: units };
          });
        }
      }
      if (!noteChanged && !checkWeightChanged && !instructionsChanged) return true;
      // A reset can replace the sheet during the display-unit write, even when the same row returns.
      if (onDraftText && !mountedRef.current) return false;
      await amendCare(b, row.id, (record) => {
        if (onDraftText && !mountedRef.current) throw Error("This editor has closed.");
        // A create acknowledgment can move the step while this autosave waits for the vault.
        // Birth day recovers the unsent text separately. Never also amend the moved copy.
        if (onDraftText && (record.space_id !== row.space_id || record.child_id !== row.child_id))
          throw Error("This step moved while you were editing it.");
        let nextData = record.data;
        if (checkWeightChanged) {
          const { weight: _w, weight_unit: _u, ...restCheck } = record.data.check ?? {};
          const nextCheck: CheckDetails = parsedWeight !== null ? { ...restCheck, weight: parsedWeight, weight_unit: targetWeightUnit } : restCheck;
          nextData = { ...nextData, check: nextCheck };
        }
        if (instructionsChanged) {
          const { instructions: _i, ...restSent } = record.data.sent_home ?? {};
          const nextSent: SentHomeDetails = trimmedInstructions ? { ...restSent, instructions: trimmedInstructions } : restSent;
          nextData = { ...nextData, sent_home: nextSent };
        }
        return {
          ...(noteChanged ? { body: trimmedNote } : {}),
          ...(nextData !== record.data ? { data: nextData } : {}),
        };
      });
      if (noteChanged) savedRef.current.note = trimmedNote;
      if (checkWeightChanged) {
        savedRef.current.weight = parsedWeight;
        savedRef.current.weightUnit = parsedWeight !== null ? targetWeightUnit : null;
      }
      if (instructionsChanged) savedRef.current.instructions = trimmedInstructions;
      if (mountedRef.current) captureDraft();
      return true;
    } catch (e) {
      if (mountedRef.current) setProblem(messageFor(e));
      return false;
    }
  }

  // Capture only unsaved input, never the rest of the original entry.
  // Keep even partially typed weights as text, in the unit used to enter them.
  function captureDraft() {
    const { note, instructions, weight } = draftRef.current, saved = savedRef.current;
    const typed = weight.origin, lines: string[] = [];
    if (note.trim() !== saved.note) lines.push(note.trim() || "Unsent change: Clear note");
    if (isCheck && !typed && saved.weight !== null) lines.push("Unsent change: Clear weight");
    if (isCheck && typed?.input.trim() && (parseWeight(typed.input) !== saved.weight || typed.unit !== saved.weightUnit))
      lines.push(`Weight: ${typed.input} ${typed.unit}`);
    if (isSentHome && instructions.trim() !== saved.instructions)
      lines.push(instructions.trim() ? `What they said to do: ${instructions.trim()}` : "Unsent change: Clear instructions");
    onDraftText?.(lines.join("\n"));
  }

  const scheduleSave = () => {
    captureDraft();
    clearPendingSave();
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      void persistDraft(false);
    }, STEP_SAVE_DEBOUNCE_MS);
  };

  const onNoteChange = (text: string) => {
    setNote(text);
    draftRef.current.note = text;
    scheduleSave();
  };
  const onWeightChange = (text: string) => {
    const next = editWeightDraft(draftRef.current.weight, text);
    setWeightDraft(next);
    draftRef.current.weight = next;
    scheduleSave();
  };
  const onInstructionsChange = (text: string) => {
    setInstructions(text);
    draftRef.current.instructions = text;
    scheduleSave();
  };
  const onWeightUnitChange = (nextUnit: WeightUnit) => {
    if (nextUnit === draftRef.current.weight.unit) return;
    const next = switchWeightDraftUnit(draftRef.current.weight, nextUnit);
    setWeightDraft(next);
    draftRef.current.weight = next;
    clearPendingSave();
    setProblem("");
    void persistDraft(false);
  };

  async function remove() {
    clearPendingSave();
    setProblem("");
    try {
      if (!(await deleteWithUndo(b, toast, [row], row.title, onDone))) setProblem("That couldn’t be deleted. Try again.");
    } catch (e) { setProblem(messageFor(e)); }
  }
  const move = (iso: string) => {
    setProblem("");
    void amendCare(b, row.id, () => ({ occurred_at: iso })).catch((e) => setProblem(messageFor(e)));
  };
  const choose = (key: WaterKey, value: string) => {
    setProblem("");
    void amendCare(b, row.id, (record) => ({ data: { ...record.data, water: chooseWater(record.data.water, key, value) } })).catch((e) => setProblem(messageFor(e)));
  };
  const markFalseAlarm = () => {
    setProblem("");
    void amendCare(b, row.id, (record) => ({ data: { ...record.data, water: record.data.water ?? {}, false_alarm: record.data.false_alarm !== true } })).catch((e) => setProblem(messageFor(e)));
  };
  const updateCheck = (change: (current: CheckDetails | undefined) => CheckDetails) => {
    setProblem("");
    void amendCare(b, row.id, (record) => ({ data: { ...record.data, check: change(record.data.check) } })).catch((e) => setProblem(messageFor(e)));
  };
  const toggleReason = (reason: SentHomeReason) => {
    setProblem("");
    void amendCare(b, row.id, (record) => ({ data: { ...record.data, sent_home: toggleSentHomeReason(record.data.sent_home, reason) } })).catch((e) => setProblem(messageFor(e)));
  };

  async function finish() {
    clearPendingSave();
    setProblem("");
    if (await persistDraft(true) && mountedRef.current) onDone();
  }

  // Dilation chips: single value 0–10 by halves, plus one-tap range chips right underneath (always same 1-row height, UI-07).
  const curFrom = row.data.check?.dilation_cm;
  const curTo = row.data.check?.dilation_to_cm;
  const singleValue = curFrom != null && curTo == null ? String(curFrom) : "";
  const rangePairs: readonly [number, number][] = curFrom != null && curFrom < 10
    ? dilationValues.filter((v) => v > curFrom).map((to) => [curFrom, to] as [number, number])
    : commonDilationRanges;
  const rangeValue = curFrom != null && curTo != null ? `${curFrom}-${curTo}` : "";

  return <Modal transparent animationType="slide" statusBarTranslucent onRequestClose={() => void finish()}>
    <KeyboardAvoidingView
      behavior={Platform.OS === "ios" ? "padding" : undefined}
      style={{ flex: 1, backgroundColor: c.scrim, justifyContent: "flex-end", paddingHorizontal: 18, paddingTop: Platform.OS === "ios" ? 54 : 18, paddingBottom: 36 }}
    >
      {/* Scrolls cleanly on an SE above the keyboard so focused fields and Done stay reachable. */}
      <ScrollView style={{ flexGrow: 0, flexShrink: 1 }} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
        <Card>
          <Copy kind="label">{row.title}</Copy>
          {/* From the sheet's first draw and never changing while it's open, so nothing under it moves (UI-07). */}
          {logged && <Copy kind="small" tone="muted">Saved. Delete takes it back.</Copy>}
          <DateField label="When" value={row.occurred_at} timeZone={timeZone} maximumDate={new Date()} nudges={() => ({ latest: new Date() })} onChange={move} />

          {isCheck && <>
            <View style={{ gap: 6 }}>
              <Copy kind="small" tone="muted">Dilation (cm)</Copy>
              <Chips
                scroll
                label="Dilation (cm)"
                value={singleValue}
                options={dilationValues.map((val) => ({ value: String(val), label: `${val}` }))}
                onChange={(value) => updateCheck((current) => chooseDilation(current, Number(value)))}
              />
            </View>
            <View style={{ gap: 6 }}>
              <Copy kind="small" tone="muted">Or a range (cm)</Copy>
              <Chips
                scroll
                label="Dilation range (cm)"
                value={rangeValue}
                options={rangePairs.map(([from, to]) => ({ value: `${from}-${to}`, label: `${from}–${to}` }))}
                onChange={(value) => {
                  const [from, to] = value.split("-").map(Number);
                  updateCheck((current) => chooseDilationRange(current, from, to));
                }}
              />
            </View>
            <View style={{ gap: 6 }}>
              <Copy kind="small" tone="muted">Effacement % (optional)</Copy>
              <Chips
                scroll
                label="Effacement"
                value={row.data.check?.effacement_pct != null ? String(row.data.check.effacement_pct) : ""}
                options={effacementValues.map((val) => ({ value: String(val), label: `${val}%` }))}
                onChange={(value) => updateCheck((current) => chooseEffacement(current, Number(value)))}
              />
            </View>
            <View style={{ gap: 6 }}>
              <Copy kind="small" tone="muted">Station (optional)</Copy>
              <Chips
                scroll
                label="Station"
                value={row.data.check?.station != null ? String(row.data.check.station) : ""}
                options={stationValues.map((val) => ({ value: String(val), label: val > 0 ? `+${val}` : String(val) }))}
                onChange={(value) => updateCheck((current) => chooseStation(current, Number(value)))}
              />
            </View>
            <View style={{ gap: 8 }}>
              <Field
                label={`${mine ? "My" : "Her"} weight, ${weightUnit} (optional)`}
                value={weightInput}
                onChange={onWeightChange}
                numeric
                placeholder={weightUnit === "kg" ? "e.g. 85.5" : "e.g. 189"}
                maxLength={6}
              />
              <Chips
                scroll
                label="Weight unit"
                value={weightUnit}
                options={[{ value: "lb", label: "lb" }, { value: "kg", label: "kg" }]}
                onChange={(unit) => onWeightUnitChange(unit as "lb" | "kg")}
              />
            </View>
          </>}

          {isSentHome && <>
            <View style={{ gap: 6 }}>
              <Copy kind="small" tone="muted">Why sent home (optional)</Copy>
              <ReasonChips selected={row.data.sent_home?.reasons ?? []} onToggle={toggleReason} />
            </View>
            <Field
              label="What they said to do"
              value={instructions}
              onChange={onInstructionsChange}
              placeholder="Come back when 5-1-1 or water breaks"
              multiline
              maxLength={1000}
            />
          </>}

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

          {/* Every birth-day step can take a note right in its sheet. */}
          <Field
            label="Note (optional)"
            value={note}
            onChange={onNoteChange}
            placeholder={isCheck ? "e.g. Still about 2-3cm dilated" : isSentHome ? "Anything else to remember" : "Add a note"}
            multiline
            autoFocus={autoFocus}
          />

          {isCheck && <CheckPhotos row={row} onError={setProblem} />}

          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Button title="Done" onPress={() => void finish()} />
            <Button secondary icon="trash-outline" title="Delete" onPress={() => void remove()} />
          </View>
          <View>
            <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ opacity: 0 }}><Copy kind="small" lines={2}>{roomForProblem}</Copy></View>
            <View style={{ position: "absolute", top: 0, left: 0, right: 0 }}><Copy kind="small" tone="error" lines={2}>{problem}</Copy></View>
          </View>
          {water && call && <View>{waterCallSources.map(({ source, url }) => <MedicalSource key={url} source={source} url={url} />)}</View>}
        </Card>
      </ScrollView>
    </KeyboardAvoidingView>
  </Modal>;
}

/** Quick sheet for the "Add a note" button: logs a timed note (or custom step) without leaving empty entries on Cancel. */
export function QuickNoteSheet({ onSave, onDone, autoFocus = false }: {
  onSave: (title: string, note: string) => Promise<string | false>;
  onDone: () => void;
  autoFocus?: boolean;
}) {
  const c = useColors(), [note, setNote] = useState(""), [title, setTitle] = useState(""), [problem, setProblem] = useState(""), [saving, setSaving] = useState(false);

  async function save() {
    if (!note.trim() && !title.trim()) return;
    setProblem("");
    setSaving(true);
    try {
      const saved = await onSave(title.trim() || "Note", note.trim());
      if (saved) onDone();
      else setProblem("That note couldn’t be saved. Try again.");
    } catch (e) {
      setProblem(messageFor(e));
    } finally {
      setSaving(false);
    }
  }

  return <Modal transparent animationType="slide" statusBarTranslucent onRequestClose={onDone}>
    <KeyboardAvoidingView
      behavior={Platform.OS === "ios" ? "padding" : undefined}
      style={{ flex: 1, backgroundColor: c.scrim, justifyContent: "flex-end", paddingHorizontal: 18, paddingTop: Platform.OS === "ios" ? 54 : 18, paddingBottom: 36 }}
    >
      <ScrollView style={{ flexGrow: 0, flexShrink: 1 }} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
        <Card>
          <Copy kind="label">Add a note</Copy>
          <Field
            label="Note"
            value={note}
            onChange={setNote}
            placeholder="Cramps, spotting, what the doctor said…"
            multiline
            autoFocus={autoFocus}
          />
          <Field
            label="Label (optional)"
            value={title}
            onChange={setTitle}
            placeholder="Note"
            maxLength={80}
          />
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Button title="Save" busy={saving} disabled={!note.trim() && !title.trim()} onPress={() => void save()} />
            <Button secondary title="Cancel" onPress={onDone} />
          </View>
          <View>
            <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ opacity: 0 }}><Copy kind="small" lines={2}>{roomForProblem}</Copy></View>
            <View style={{ position: "absolute", top: 0, left: 0, right: 0 }}><Copy kind="small" tone="error" lines={2}>{problem}</Copy></View>
          </View>
        </Card>
      </ScrollView>
    </KeyboardAvoidingView>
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
    measures = bornMeasures(b.records, child, timeZone, b.units), name = child.name.trim() || "Your baby",
    birth = child.birth_date ? [{ id: "born", at: born?.toISOString() ?? null, title: `${name} was born` }] : [],
    // A birth with no time known goes last: everything else that day was before it.
    entries = [...steps.map((row) => ({ id: row.id, at: row.occurred_at as string | null, title: [stepTitle(row, born, b.units), row.data.sent_home?.instructions?.trim() && `What they said to do: ${row.data.sent_home.instructions.trim()}`, row.body.trim()].filter(Boolean).join(" · ") })), ...birth]
      .sort((one, two) => (one.at && two.at ? byInstant(one.at, two.at) : Number(!one.at) - Number(!two.at)));
  if (!entries.length) return <Copy kind="small" tone="muted">When you left, checked in and labor started, as you log them.</Copy>;
  return <View style={{ gap: 6 }}>
    {entries.map((entry) => <Fragment key={entry.id}>
      <Copy numeric>{`${entry.at ? whenWords(entry.at, timeZone) : dayWords(child.birth_date!)} · ${entry.title}`}</Copy>
      {/* Each measure on its own line, pounds and inches first, so both systems wrap whole at any text size. */}
      {entry.id === "born" && measures.map((line) => <Copy key={line} kind="small" numeric>{line}</Copy>)}
    </Fragment>)}
    {birthDayLines(steps, born, child.name).map((line) => <Copy key={line} kind="label">{line}</Copy>)}
  </View>;
}

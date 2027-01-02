import { maternalWeightWords } from "../lib/hospital-visit";
import { babyFeverLine, babyFeverUrl, babyTemperatureNote, babyIllnessUrl, cdcWarningSignsUrl, postpartumBloodPressureLine, postpartumBloodPressureRoute, postpartumBloodPressureUrl } from "../lib/medical-wording";
import { MedicalSource } from "./medical-source";
import { FeverCall } from "./fever-call";
import { OverPage, useOpenHelp } from "./over-page";
import { readingFever } from "../lib/fever-call";
import { bodyLimit, overBy } from "../lib/text-limits";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { Text, TextInput, View, useWindowDimensions } from "react-native";
import { useBaby } from "@/lib/context";
import { pendingRecords } from "../lib/outbox";
import { careWrite, lastAmountUnit, logCare, pumpStart, pumpStep, type AmountChoice, type BottleChoice } from "@/lib/quick-care";
import { volumeUnit } from "../lib/units";
import { friendlyTime, timeAgo } from "@/lib/care-format";
import { dataFrom, feelingWords, lastDose, lastLog, logTitle, noteLabel, recentCustomLabels, recentMedicines, recentVitamins, startForm, type LogForm } from "@/lib/more-logs";
import type { Tracker } from "@/lib/trackers";
import { messageFor, type Child, type RecordData } from "@/lib/models";
import { useTodayCare } from "@/lib/today-care";
import { Button, Copy, Field, KeyboardSave, OnSurface, tap, typeScale, useColors } from "./ui";
import { LogFields, sideWords } from "./log-fields";
import { AmountStepper, Option, Panel, longNames, SavedRow, keepPlace, usePlaceBackOnLeaving, type useLogFlow } from "./quick-log";
import type { PastDay } from "./quick-time";
import { babyLabel } from "../lib/spaces";
import { leadingGrowth } from "../lib/growth-chart";
import { olderChild } from "../lib/child-home";
import { keyDate, recordDay } from "../lib/tracker";
import { useVisitInfo } from "../lib/visit-titles";
import { doseNear } from "../lib/medicine-checks";
import { anotherDose } from "./another-dose";
import { feelingWhere, noteWhere } from "../lib/writing-places";
import { wordsLimit } from "../lib/text-limit";

type Flow = ReturnType<typeof useLogFlow<string>> & { /** Its sheet has saved and is closing. */ leaving?: () => boolean };
type PanelProps = Omit<React.ComponentProps<typeof Panel>, "title" | "detail" | "children">;

/**
 * What a sheet tells the panel in it. `arrived` is false while it slides up, so no field takes focus (and raises the
 * keyboard) under a sheet that's still moving. `typed` hears whether there's anything she'd lose by closing it.
 * Anywhere else the panel has already arrived, and nothing asks. `link` goes on what's saved: a visit's, from her Numbers.
 */
export const InSheet = createContext<{ arrived: boolean; typed?: (some: boolean) => void; link?: RecordData }>({ arrived: true });

/** Focus on opening, or once the sheet is still, unless she's already tapped into a field by then. */
function useOpeningFocus(wanted: boolean) {
  const { arrived } = useContext(InSheet), field = useRef<TextInput>(null), was = useRef(arrived), atOpen = useRef(arrived).current;
  useEffect(() => {
    if (!was.current && arrived && wanted && !TextInput.State?.currentlyFocusedInput?.()) field.current?.focus();
    was.current = arrived;
  }, [arrived]);
  // Fixed from the start: the field isn't remounted, so a field she's tapped keeps her caret.
  return { field, autoFocus: wanted && atOpen };
}

/** Tells a sheet whether closing now would lose what she's typed. */
function useReportTyped(some: boolean) {
  const { typed } = useContext(InSheet);
  useEffect(() => { typed?.(some); return () => typed?.(false); }, [some]);
}

/** A time ahead of the clock can't have happened, so it means now. */
const notAhead = (iso: string | null) => (iso && new Date(iso).getTime() > Date.now() ? null : iso);

/** What just saved, with Undo, wherever the panel was opened from. */
export function SavedLog({ flow, now, day, timeZone }: { flow: Flow; now: Date; day?: PastDay; timeZone?: string | null }) {
  const { saved, setSaved, notice, setNotice, panel, amend, undo } = flow, b = useBaby();
  // Leaving ends the fever line, so a row that fades while she's away can't bring it back when she returns. In a sheet
  // she only leaves it for Help on top, and the call line is still there when she's back.
  const over = useContext(OverPage);
  usePlaceBackOnLeaving((change) => { if (!over) setSaved(change); }, () => { if (!over) setNotice(null); });
  const fever = !!notice && readingFever(notice, b.state);
  return <>
    {saved && <SavedRow key={saved.key} saved={saved} compact={!!panel} now={now} day={day} timeZone={timeZone} onUndo={() => void undo()}
      // The tiles sit right under this one.
      onGone={() => setSaved(keepPlace(saved))}
      onMove={(iso) => {
        const moved = notAhead(iso) ?? new Date().toISOString();
        setSaved({ ...saved, at: moved }); setNotice((shown) => (shown?.key === saved.key ? { ...shown, at: moved } : shown));
        amend(() => ({ occurred_at: moved }));
      }}
      onColor={() => undefined} onNote={(body) => amend((row) => (row.body === body ? {} : { body }))} />}
    {fever && <FeverCall childId={notice.temperature!.childId} />}
  </>;
}

/** Fields and a Save, for what can't be one tap. A wrong entry is said here and nothing is queued. */
function FormPanel({ id, title, detail, start, panelProps, autoFocus, children, offers, hint, saveAs, standing }: { id: string; title: string; detail?: string; start: LogForm; autoFocus?: boolean; children?: React.ReactNode; standing?: boolean;
  /** What she can fill the form with in one tap. Save still records it. */
  offers?: (form: LogForm, fill: (change: Partial<LogForm>) => void) => React.ReactNode;
  /** A line under the fields that follows what she's typing. */
  hint?: (form: LogForm) => string | undefined;
  panelProps: PanelProps; saveAs: (form: LogForm) => void }) {
  // Follows `start` until she changes something, since what she last used can arrive after the panel opens.
  const c = useColors(), { fontScale, width } = useWindowDimensions(), focus = useOpeningFocus(!!autoFocus), [typed, setTyped] = useState<LogForm | null>(null), [problem, setProblem] = useState(""), [fills, setFills] = useState(0), form = typed ?? start,
    label = `Save ${title.toLowerCase()}`, onSave = () => { try { saveAs(form); } catch (e) { setProblem(messageFor(e)); } },
    // A new key, since the fields hold what she has typed and this replaces it.
    fill = (change: Partial<LogForm>) => { tap(); setTyped({ ...form, ...change }); setProblem(""); setFills(fills + 1); };
  useReportTyped(!!typed && JSON.stringify(typed) !== JSON.stringify(start));
  return <Panel title={title} detail={detail} {...panelProps}>
    {children}
    {offers?.(form, fill)}
    <OnSurface><KeyboardSave.Provider value={{ label, onPress: onSave }}><LogFields key={fills} id={id} start={form} standing={standing} autoFocus={focus.autoFocus} focusRef={focus.field} onChange={(next) => { setTyped(next); setProblem(""); }} /></KeyboardSave.Provider></OnSurface>
    {!!hint?.(form) && <Text key={`h:${fontScale}`} maxFontSizeMultiplier={wordsLimit(12, width)} style={{ ...typeScale.caption, color: c.muted }}>{hint(form)}</Text>}
    {!!problem && <Text accessibilityLiveRegion="polite" key={fontScale} maxFontSizeMultiplier={wordsLimit(12, width)} style={{ ...typeScale.caption, color: c.accentText }}>{problem}</Text>}
    <Button size="lg" icon="checkmark" title="Save" accessibilityLabel={label} onPress={onSave} />
  </Panel>;
}

/** What the API holds at most. */
const pumpMost = 10000;
/** The amount from last time, stepped or typed, and a side. Choosing a side saves it. */
function PumpPanel({ start, detail, panelProps, onSave }: { start: BottleChoice; detail?: string; panelProps: PanelProps; onSave: (side: keyof typeof sideWords, amount: Pick<BottleChoice, "amount" | "unit">) => void }) {
  // Follows `start` until she changes it, since the last amount can arrive after the panel opens.
  const [changed, setAmount] = useState<AmountChoice | null>(null), amount = changed ?? { amount: start.amount, unit: start.unit },
    same = start.fromLast && amount.amount === start.amount && amount.unit === start.unit,
    [empty, setEmpty] = useState(false), c = useColors(), { fontScale, width } = useWindowDimensions();
  return <Panel title="Pumping" detail={detail} {...panelProps}>
    <AmountStepper amount={amount} onChange={(next) => { setAmount(next); setEmpty(false); }} steps={pumpStep} note={same ? "Same as last time" : undefined} keep={start.fromLast ? "Same as last time" : undefined} />
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      {(["left", "right", "both"] as const).map((side) => <Option key={side} height={64} label={`Save ${sideWords[side].toLowerCase()}`} onPress={() => { if (amount.amount > 0 && amount.amount <= pumpMost) onSave(side, amount); else setEmpty(true); }} />)}
    </View>
    {empty && <Text accessibilityLiveRegion="polite" key={fontScale} maxFontSizeMultiplier={wordsLimit(12, width)} style={{ ...typeScale.caption, color: c.accentText }}>Enter the amount first.</Text>}
  </Panel>;
}

/** Where what's on this panel goes, in one quiet line. */
function WhereItGoes({ children }: { children: string }) {
  const c = useColors(), { fontScale, width } = useWindowDimensions();
  return <Text key={fontScale} maxFontSizeMultiplier={wordsLimit(12, width)} style={{ ...typeScale.caption, color: c.muted, paddingHorizontal: 2 }}>{children}</Text>;
}

function NotePanel({ detail, where, panelProps, onSave }: { detail?: string; where: string; panelProps: PanelProps; onSave: (text: string) => void }) {
  const c = useColors(), { fontScale, width } = useWindowDimensions(), focus = useOpeningFocus(true), [note, setNote] = useState(""), [empty, setEmpty] = useState(false),
    // The field says so when it's over the limit, and the words stay until she's shortened them.
    onPress = () => { const text = note.trim(); setEmpty(!text); if (text && !overBy(text, bodyLimit)) onSave(text); };
  useReportTyped(!!note.trim());
  return <Panel title="Note" detail={detail} {...panelProps}>
    <OnSurface><KeyboardSave.Provider value={{ label: "Save note", onPress }}><Field multiline label="What to remember" value={note} autoFocus={focus.autoFocus} inputRef={focus.field} onChange={(text) => { setNote(text); setEmpty(false); }} /></KeyboardSave.Provider></OnSurface>
    <WhereItGoes>{where}</WhereItGoes>
    {empty && <Text accessibilityLiveRegion="polite" key={fontScale} maxFontSizeMultiplier={wordsLimit(12, width)} style={{ ...typeScale.caption, color: c.accentText }}>Write the note first.</Text>}
    <Button size="lg" icon="checkmark" title="Save" accessibilityLabel="Save note" onPress={onPress} />
  </Panel>;
}

/** The panel's "Last" is only as good as the last look, so she hears when that didn't get through. */
function OnThisPhone() {
  const c = useColors(), { fontScale, width } = useWindowDimensions();
  return <Text accessibilityLiveRegion="polite" key={fontScale} maxFontSizeMultiplier={wordsLimit(12, width)} style={{ ...typeScale.caption, color: c.accentText }}>Showing what’s on this phone. Anything logged on another phone may be missing.</Text>;
}

const Choices = ({ children }: { children: React.ReactNode }) => <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>{children}</View>;

type TrackerPanelProps = { tracker: Tracker; /** Only her own logs go without a baby, as before her baby has a profile. */ child?: Child; now: Date; pastDay?: PastDay; flow: Flow };
/**
 * One tracker's form, as quick as a diaper: the time defaults to now, nothing goes back anywhere, and it works offline.
 * It opens only in the log sheet (`/log/[tracker]`), whichever page's tile opened it, and that sheet owns Save, Close and
 * the Undo toast. `SavedLog` takes its place there only when a fever reading keeps the sheet open.
 *
 * What's typed belongs to the baby it was typed for. If the baby changes while it's open, it starts again, so a dose can't
 * land on the other baby. A log about her isn't either baby's, so it carries on.
 */
export function TrackerPanel(props: TrackerPanelProps) {
  const owner = props.tracker.about === "her" ? "her" : props.child?.id, was = useRef(owner);
  useEffect(() => {
    if (was.current !== owner) { was.current = owner; props.flow.change(null); }
  }, [owner]);
  return <PanelFor key={`${props.tracker.id}:${owner}`} {...props} />;
}

function PanelFor({ tracker, child, now, pastDay, flow }: TrackerPanelProps) {
  const b = useBaby(), timeZone = b.state.bootstrap!.profile.timezone, id = tracker.id, { link } = useContext(InSheet), openHelp = useOpenHelp(),
    // What she logs about herself has no baby on it, and stays with her.
    childId = tracker.about === "her" ? null : child?.id ?? null,
    // Only this kind, so another kind's logs can't push a dose out of reach, and it keeps looking while the panel is open.
    care = useTodayCare({ kinds: [tracker.kind], poll: true, child: child?.id ?? null }), rows = care.all,
    behind = !!care.error || !!care.stale || b.online === false,
    // A dose on the wrong baby would make both babies' Last wrong, so with two she can see which this is.
    baby = tracker.about === "baby" && child && b.state.bootstrap!.children.length > 1 ? babyLabel(child, b.state.bootstrap) : "",
    who = baby ? `For ${baby}` : undefined,
    panelProps = { at: flow.at, now, day: pastDay, timeZone, needTime: flow.needTime, onTime: (iso: string | null) => flow.change(notAhead(iso)) },
    // Kept whole, so a narrow chip can't leave "3" on one line and "h ago" on the next.
    lastWords = (at: string) => `Last ${friendlyTime(at, now, timeZone)} · ${timeAgo(at, now).replace(/ /g, "\u00a0")}`,
    // A visit's measurement follows its clinic calendar, as on the growth screen.
    visitInfo = useVisitInfo(b, id === "growth" ? rows.map((row) => row.data.event_id as string | undefined) : [], care.answer?.seq),
    asking = useRef(false), open = useRef<string | null | undefined>(null),
    // This render's one instant, so a reading that just arrived is both counted and labelled against the same now.
    current = new Date();
  useEffect(() => { open.current = pastDay?.key; return () => { open.current = null; }; }, [pastDay?.key]);
  function log(data: RecordData, title: string, label: string, body = "") {
    const time = flow.when();
    if (!time) return;
    const record = { ...careWrite(tracker.kind, childId, { ...data, ...link }, time), title, body },
      near = doseNear(rows, record),
      reading = data as { value?: unknown; unit?: unknown },
      temperature = id === "temperature" && childId ? { childId, value: reading.value, unit: reading.unit } : undefined;
    const save = () => flow.save(baby ? `${label}, for ${baby}` : label, () => logCare(b, record, undefined, undefined, true), { recordId: record.id, at: record.occurred_at, ...(body ? {} : { follow: "note" as const }), ...(temperature ? { temperature } : {}) });
    // On its way out, the first Save's dose is there already: a second tap isn't another one.
    if (flow.leaving?.()) return;
    if (!near) return save();
    // The form stays as it was behind the question, and once is enough to ask it.
    if (asking.current) return;
    asking.current = true;
    // Answered after the sheet has gone, or for another baby or day, it was never this form's to save.
    return anotherDose([{ name: title, last: near }], timeZone).then((yes) => (yes && open.current === pastDay?.key ? save() : undefined)).finally(() => { asking.current = false; });
  }
  const saveForm = (form: LogForm, label: (data: Record<string, any>) => string) => {
    const data = dataFrom(id, form);
    return void log(data, logTitle(id, form), label(data as Record<string, any>));
  };
  // A future measurement, or one dated before birth, supplies neither the last reading nor the units for this one.
  const history = id === "growth" ? leadingGrowth(rows, current, child, timeZone, visitInfo) : rows;
  const standing = id === "growth" && !!child && olderChild(child, keyDate(
    flow.at ? recordDay(flow.at, timeZone) : pastDay?.key ?? recordDay(current.toISOString(), timeZone)));
  const start = startForm(id, history, childId, b.units), last = lastLog(history, id, childId);
  return <>
    {behind && <OnThisPhone />}
    {id === "temperature" && <>
      <Copy kind="small">{babyFeverLine}</Copy>
      <Copy kind="small">{babyTemperatureNote}</Copy>
      <MedicalSource source="AAP, fever in a young baby" url={babyIllnessUrl} />
      <MedicalSource source="AAP, fever and your baby" url={babyFeverUrl} />
      <Button secondary title="Open Help" onPress={openHelp} />
    </>}
    {id === "blood_pressure" && <>
      <Copy kind="small">This saves a reading without assessing it. During pregnancy, ask your care team what readings need a call and keep their plan.</Copy>
      <Copy kind="label">After delivery, ACOG says:</Copy>
      <Copy kind="small">{`“${postpartumBloodPressureLine}”`}</Copy>
      <Copy kind="small">{postpartumBloodPressureRoute}</Copy>
      <MedicalSource source="ACOG, after childbirth" url={postpartumBloodPressureUrl} />
      <MedicalSource source="CDC, urgent maternal warning signs" url={cdcWarningSignsUrl} />
      <Button secondary title="Open Help" onPress={openHelp} />
    </>}
    {(id === "medicine" || id === "vitamins") && <Copy kind="small" tone="muted">Past entries are records, not instructions. Check the current medicine and dose with your doctor or pharmacist.</Copy>}
    {id === "pumping" ? <PumpPanel start={pumpStart(rows, childId, lastAmountUnit(pendingRecords(b.state)) ?? volumeUnit(b.units))} detail={who} panelProps={panelProps} onSave={(side, amount) =>
      void log({ side, amount: amount.amount, unit: amount.unit }, "Pumping", `Pumping, ${sideWords[side]}, ${amount.amount} ${amount.unit === "oz" ? "oz" : "mL"}`)} />
    : id === "note" ? <NotePanel detail={who} where={child ? noteWhere(child, b.state.bootstrap) : ""} panelProps={panelProps} onSave={(text) => void log({ label: noteLabel }, noteLabel, noteLabel, text)} />
    : id === "feeling" ? <Panel title={tracker.label} {...panelProps}>
      <WhereItGoes>{feelingWhere}</WhereItGoes>
      <Choices>{feelingWords.map((word) => <Option key={word} height={64} wraps label={word} onPress={() => void log(dataFrom(id, { ...start, name: word }), word, word)} />)}</Choices>
    </Panel>
    : id === "medicine" ? <FormPanel id={id} title={tracker.label} detail={who} start={start} panelProps={panelProps} autoFocus={!recentMedicines(rows, childId).length} saveAs={(form) => saveForm(form, (data) => data.name)}
      hint={(form) => { const typed = lastDose(rows, childId, form.name); return typed && [typed.dose, lastWords(typed.at)].filter(Boolean).join(" · "); }}
      // Never one tap: half asleep, a tap could be a second dose. It fills the form, with the Last under it, and Save records it.
      offers={(form, fill) => !!recentMedicines(rows, childId).length && <Choices>{recentMedicines(rows, childId).map((one) => <Option key={one.name.toLowerCase()} height={64} wide={longNames(recentMedicines(rows, childId).map((each) => each.name))} label={one.name} detail={[one.dose, lastWords(one.at)].filter(Boolean).join(" · ")}
        strong={form.name.trim().toLowerCase() === one.name.trim().toLowerCase()} onPress={() => fill({ name: one.name, dose: "" })} />)}</Choices>} />
    : id === "vitamins" ? <FormPanel id={id} title={tracker.label} start={start} panelProps={panelProps} autoFocus={!recentVitamins(rows, childId).length} saveAs={(form) => saveForm(form, () => form.name.trim())}
      // It can hold a medicine too, so like Medicine a tap fills the form and only Save records it.
      offers={(form, fill) => !!recentVitamins(rows, childId).length && <Choices>{recentVitamins(rows, childId).map((one) => <Option key={one.name} height={64} wide={longNames(recentVitamins(rows, childId).map((each) => each.name))} label={one.name} detail={lastWords(one.at)}
        strong={form.name.trim().toLowerCase() === one.name.trim().toLowerCase()} onPress={() => fill({ name: one.name })} />)}</Choices>} />
    : id === "custom" ? <FormPanel id={id} title={tracker.label} detail={who} start={start} panelProps={panelProps} autoFocus={!recentCustomLabels(rows, childId).length} saveAs={(form) => saveForm(form, (data) => data.label)}>
      {!!recentCustomLabels(rows, childId).length && <Choices>{recentCustomLabels(rows, childId).map((label) => <Option key={label} height={64} wide={longNames(recentCustomLabels(rows, childId))} label={label} onPress={() => void log({ label }, label, label)} />)}</Choices>}
    </FormPanel>
    : id === "temperature" ? <FormPanel id={id} title={tracker.label} detail={who} start={start} panelProps={panelProps} autoFocus saveAs={(form) => saveForm(form, (data) => `${data.value} °${data.unit === "c" ? "C" : "F"}`)} />
    : id === "my_weight" ? <FormPanel id={id} title={tracker.label} start={start} panelProps={panelProps} autoFocus saveAs={(form) => saveForm(form, (data) => maternalWeightWords(Number(data.value), data.unit === "kg" ? "kg" : "lb", b.units))} />
    : id === "blood_pressure" ? <FormPanel id={id} title={tracker.label} start={start} panelProps={panelProps} autoFocus saveAs={(form) => saveForm(form, () => logTitle(id, form))} />
    : <FormPanel id={id} title={tracker.label} detail={[who, last && `Last: ${friendlyTime(last.occurred_at, id === "growth" ? current : now, timeZone)}`].filter(Boolean).join(" · ") || undefined} start={start} standing={standing} panelProps={panelProps} saveAs={(form) => saveForm(form, () => tracker.label)} />}
  </>;
}

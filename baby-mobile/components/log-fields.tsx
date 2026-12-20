import { useState, type RefObject } from "react";
import { AccessibilityInfo, Platform, View, useWindowDimensions, type TextInput } from "react-native";
import { methodWords } from "../lib/care-format";
import { changeLengthUnit, changeWeightUnit, type LogForm } from "../lib/more-logs";
import { Button, Chips, Copy, Field, Notice } from "@/components/ui";

export const sideWords = { left: "Left", right: "Right", both: "Both" } as const;

/** The fields for one kind of log. It holds what she has typed; the panel and the editor each decide what to do with it. */
export function LogFields({ id, start, autoFocus, focusRef, onChange, standing = false }: { id: string; start: LogForm; autoFocus?: boolean; standing?: boolean;
  /** The field that `autoFocus` would focus, for focusing it later. */
  focusRef?: RefObject<TextInput | null>; onChange?: (form: LogForm) => void }) {
  // Follows `start` until she changes something.
  const [unitProblem, setUnitProblem] = useState(""), [typed, setTyped] = useState<LogForm | null>(null), form = typed ?? start, { fontScale } = useWindowDimensions(),
    [showHead, setShowHead] = useState(() => !!start.head),
    lengthLabel = standing ? "Height" : "Length",
    // Side by side until the text is large, then one under the other, as on the birth screen and in Settings.
    pair = { flexDirection: fontScale >= 1.3 ? "column" as const : "row" as const, gap: 8 }, half = { flex: 1, flexBasis: "auto" as const },
    set = (change: Partial<LogForm>) => { const next = { ...form, ...change }; setUnitProblem(""); setTyped(next); onChange?.(next); },
    convert = (value: string, requested: string, converted: LogForm, field: string) => {
      if (requested === value) return;
      if (converted === form) {
        setUnitProblem(field);
        if (Platform.OS === "ios") AccessibilityInfo.announceForAccessibility(unitMessage(field));
        return;
      }
      set(converted);
    },
    unitMessage = (field: string) => `Check the ${field} or clear it before changing units.`,
    feedback = (field: string) => unitProblem === field && <View accessibilityLiveRegion="polite"><Notice error>{unitMessage(field)}</Notice></View>,
    unit = (value: string, options: [string, string][], change: (one: string) => void, label: string) =>
    <Chips label={label} value={value} onChange={change} options={options.map(([id, word]) => ({ value: id, label: word }))} />;
  if (id === "pumping") return <>
    {unit(form.side, Object.entries(sideWords), (side) => set({ side: side as LogForm["side"] }), "Side")}
    <Field numeric label="Amount (optional)" value={form.amount} onChange={(amount) => set({ amount })} />
    {unit(form.amountUnit, [["oz", "oz"], ["ml", "mL"]], (amountUnit) => set({ amountUnit: amountUnit as LogForm["amountUnit"] }), "Amount unit")}
    <Field numeric label="Minutes (optional)" value={form.minutes} onChange={(minutes) => set({ minutes })} />
  </>;
  if (id === "medicine") return <>
    <Field label="Name" value={form.name} maxLength={120} autoFocus={autoFocus} inputRef={focusRef} onChange={(name) => set({ name })} />
    <Field label="Dose (optional)" value={form.dose} maxLength={80} onChange={(dose) => set({ dose })} />
  </>;
  if (id === "temperature") return <>
    <Field numeric label="Temperature" value={form.value} autoFocus={autoFocus} inputRef={focusRef} onChange={(value) => set({ value })} />
    {unit(form.unit, [["f", "°F"], ["c", "°C"]], (next) => set({ unit: next as LogForm["unit"] }), "Scale")}
    {unit(form.method, [["", "Not set"], ...Object.entries(methodWords)], (method) => set({ method: method as LogForm["method"] }), "How it was taken")}
  </>;
  if (id === "custom") return <Field label="What is it?" value={form.label} maxLength={80} autoFocus={autoFocus} inputRef={focusRef} onChange={(label) => set({ label })} />;
  if (id === "feeling") return <Field label="How you’re feeling" value={form.name} maxLength={240} autoFocus={autoFocus} inputRef={focusRef} onChange={(name) => set({ name })} />;
  if (id === "vitamins") return <Field label="What you took" value={form.name} maxLength={240} autoFocus={autoFocus} inputRef={focusRef} onChange={(name) => set({ name })} />;
  if (id === "my_weight") return <>
    <Field numeric label={`Weight (${form.myWeightUnit})`} value={form.myWeight} autoFocus={autoFocus} inputRef={focusRef} onChange={(myWeight) => set({ myWeight })} />
    {unit(form.myWeightUnit, [["lb", "lb"], ["kg", "kg"]], (next) => set({ myWeightUnit: next as LogForm["myWeightUnit"] }), "Weight unit")}
    {feedback("weight")}
  </>;
  if (id === "blood_pressure") return <View style={{ flexDirection: "row", gap: 8 }}>
    <View style={{ flex: 1 }}><Field numeric label="Top number" value={form.top} autoFocus={autoFocus} inputRef={focusRef} onChange={(top) => set({ top })} /></View>
    <View style={{ flex: 1 }}><Field numeric label="Bottom number" value={form.bottom} onChange={(bottom) => set({ bottom })} /></View>
  </View>;
  return <>
    <Copy kind="small" tone="muted">Choose units first. Changing units converts the numbers you’ve entered.</Copy>
    {unit(form.weightUnit, [["g", "g"], ["kg", "kg"], ["lb", "lb & oz"]], (next) => convert(form.weightUnit, next, changeWeightUnit(form, next as LogForm["weightUnit"]), "weight"), "Weight unit")}
    {feedback("weight")}
    {form.weightUnit === "lb" ? <View style={pair}>
      <View style={half}><Field numeric label="Pounds" value={form.lb} onChange={(lb) => set({ lb })} /></View>
      <View style={half}><Field numeric label="Ounces" value={form.oz} onChange={(oz) => set({ oz })} /></View>
    </View> : <Field numeric label={`Weight in ${form.weightUnit}`} value={form[form.weightUnit] ?? ""} onChange={(value) => set({ [form.weightUnit]: value })} />}
    {/* Each its own unit, as a saved entry can be, and changing one converts the number rather than relabelling it. */}
    {unit(form.lengthUnit, [["in", "in"], ["cm", "cm"]], (next) => convert(form.lengthUnit, next, changeLengthUnit(form, "length", next as LogForm["lengthUnit"]), lengthLabel.toLowerCase()), `${lengthLabel} unit`)}
    {feedback(lengthLabel.toLowerCase())}
    <Field numeric label={`${lengthLabel} (${form.lengthUnit})`} placeholder={standing ? "Standing height" : undefined} value={form.length} onChange={(length) => set({ length })} />
    {standing && !showHead && !form.head ? <Button secondary title="Add head circumference (optional)" onPress={() => setShowHead(true)} /> : <>
      {unit(form.headUnit, [["in", "in"], ["cm", "cm"]], (next) => convert(form.headUnit, next, changeLengthUnit(form, "head", next as LogForm["headUnit"]), "head circumference"), "Head circumference unit")}
      {feedback("head circumference")}
      <Field numeric label={`Head circumference (${form.headUnit})`} value={form.head} onChange={(head) => { setShowHead(true); set({ head }); }} />
    </>}
  </>;
}

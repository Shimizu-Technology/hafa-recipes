import type { ReactNode } from "react";
import { View, useWindowDimensions } from "react-native";
import { birthWeightOptions, type BirthMeasures, type HospitalForm } from "../lib/birth";
import { DateField } from "./date-field";
import { Button, Chips, Choice, Copy, Field } from "./ui";

const bloodTypes = ["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"] as const;

/**
 * What's on the hospital papers, all optional, for the birth screen's "Add more" and the birth record. Tapping a chosen
 * answer again clears it. The going-home weight is in the screen's units. The Birth record passes `hepBRow` in place of
 * the Hep B tick and `weightNote` under the weight; the birth screen passes neither, so it draws as it always has.
 */
export function HospitalFields({ form, unit, onChange, onWeightUnitChange, hepBRow, weightNote }: { form: HospitalForm; unit: BirthMeasures["unit"]; onChange: (change: Partial<HospitalForm>) => void;
  onWeightUnitChange?: (unit: BirthMeasures["unit"]) => void; hepBRow?: ReactNode; weightNote?: ReactNode }) {
  const { fontScale } = useWindowDimensions(),
    pair = { flexDirection: fontScale >= 1.3 ? "column" as const : "row" as const, gap: 12 }, half = { flex: 1, flexBasis: "auto" as const },
    toggle = <K extends "delivery" | "blood" | "hearing">(key: K, value: string) => onChange({ [key]: form[key] === value ? "" : value } as Partial<HospitalForm>);
  return <View style={{ gap: 12 }}>
    <Field label="Hospital or birth place" value={form.place} onChange={(place) => onChange({ place })} maxLength={120} capitalize="words" />
    <View style={{ gap: 8 }}>
      <Copy kind="small">How baby was born</Copy>
      <Chips label="How baby was born" value={form.delivery ?? ""} onChange={(value) => toggle("delivery", value)}
        options={[{ label: "Vaginal birth", value: "vaginal" }, { label: "C-section", value: "c_section" }]} />
    </View>
    <View style={pair}>
      <View style={half}><Field label="Apgar at 1 minute" value={form.apgar1} onChange={(apgar1) => onChange({ apgar1 })} numeric maxLength={2} /></View>
      <View style={half}><Field label="Apgar at 5 minutes" value={form.apgar5} onChange={(apgar5) => onChange({ apgar5 })} numeric maxLength={2} /></View>
    </View>
    <View style={{ gap: 8 }}>
      <Copy kind="small">Baby’s blood type</Copy>
      <Chips label="Baby’s blood type" value={form.blood ?? ""} onChange={(value) => toggle("blood", value)}
        options={bloodTypes.map((type) => ({ label: type.replace("-", "−"), value: type }))} />
    </View>
    <View>
      <Copy kind="small">Done before going home</Copy>
      <Choice label="Newborn screening" detail="The heel-prick blood test" selected={form.screening} onPress={() => onChange({ screening: !form.screening })} />
      <Choice label="Vitamin K" selected={form.vitaminK} onPress={() => onChange({ vitaminK: !form.vitaminK })} />
      {hepBRow ?? <Choice label="Hep B shot" selected={form.hepB} onPress={() => onChange({ hepB: !form.hepB })} />}
    </View>
    <View style={{ gap: 8 }}>
      <Copy kind="small">Hearing test</Copy>
      <Chips label="Hearing test" value={form.hearing ?? ""} onChange={(value) => toggle("hearing", value)}
        options={[{ label: "Passed", value: "passed" }, { label: "Needs a recheck", value: "recheck" }]} />
    </View>
    <View style={{ gap: 8 }}>
      {onWeightUnitChange && <>
        <Copy kind="small">Going-home weight unit</Copy>
        <Chips label="Going-home weight unit" value={unit} options={birthWeightOptions}
          onChange={(value) => onWeightUnitChange(value as BirthMeasures["unit"])} />
      </>}
      {unit === "imperial" ? <View style={pair}>
        <View style={half}><Field label="Going-home weight, lb" value={form.lb} onChange={(lb) => onChange({ lb, grams: null })} numeric maxLength={2} /></View>
        <View style={half}><Field label="and oz" value={form.oz} onChange={(oz) => onChange({ oz, grams: null })} numeric maxLength={5} /></View>
      </View> : <Field label={unit === "grams" ? "Going-home weight, g" : "Going-home weight, kg"} value={(unit === "grams" ? form.g : form.kg) ?? ""} onChange={(value) => onChange({ [unit === "grams" ? "g" : "kg"]: value, grams: null })} numeric maxLength={6} />}
    </View>
    {weightNote}
    <DateField label="Day you went home" value={form.home} dateOnly optional maximumDate={new Date()} onChange={(home) => onChange({ home })} />
    {!!form.home && <Button variant="ghost" title="Remove the day" onPress={() => onChange({ home: null })} />}
    <Field label="Notes from the papers" value={form.notes} onChange={(notes) => onChange({ notes })} multiline maxLength={2000} />
  </View>;
}

import * as Crypto from "expo-crypto";
import { View } from "react-native";
import { MAX_PEOPLE, addPerson, canAddPerson, changePerson, deliveryId, moveOnSheet, movePerson, removePerson, toggleDeliveryPlace, toggleOnSheet } from "../lib/contacts";
import type { People, Person, PersonRole } from "../lib/models";
import { Button, Card, Choice, Copy, Field } from "@/components/ui";

const olderAs: Record<PersonRole, string> = {
  doctor: "your doctor’s office", doctor_after_hours: "your doctor’s after-hours number",
  delivery: "where you plan to deliver", delivery_after_hours: "the delivery place’s after-hours number",
};
const named = (one: Person, index: number) => one.name?.trim() || one.phone?.trim() || `Person ${index + 1}`;

/**
 * The people to call, changed in place, for 3am: big boxes, a plain choice for the call button and for the contraction
 * call sheet, and Up, Down and Remove on each. Below, the call sheet's own order. Nothing is saved until Save.
 * `change` takes an edit of the newest list, so a keystroke not rendered yet isn't lost. Without `callSheet` (the baby's
 * here and no other is on the way) the contraction call sheet's choices are hidden, and what they hold is kept.
 */
export function PeopleToCall({ people, roles, change, whoSees, callSheet = true }: { people: People; roles: Record<string, PersonRole>; change: (edit: (list: People) => People) => void; whoSees: string; callSheet?: boolean }) {
  const sheet = people.call_sheet.flatMap((id) => people.entries.filter((one) => one.id === id));
  return <View style={{ gap: 12 }}>
    <Copy kind="small" tone="muted">{`Help shows them in this order, under 911. ${whoSees}`}</Copy>
    {people.entries.map((one, index) => <Card key={one.id} tone="soft">
      <Field label="Name" capitalize="words" value={one.name ?? ""} maxLength={120} onChange={(name) => change((list) => changePerson(list, one.id, { name }))} />
      <Field label="Phone" purpose="phone" value={one.phone ?? ""} maxLength={40} onChange={(phone) => change((list) => changePerson(list, one.id, { phone }))} />
      <Field label="When to call" placeholder="Emergencies, or office hours" value={one.note ?? ""} maxLength={80} onChange={(note) => change((list) => changePerson(list, one.id, { note }))} />
      <Choice label="Call button" detail={callSheet ? "On Help and the call sheet" : "On Help"} selected={one.call} onPress={() => change((list) => changePerson(list, one.id, { call: !list.entries.find((it) => it.id === one.id)?.call }))} />
      {callSheet && <Choice label="On the contraction call sheet" selected={people.call_sheet.includes(one.id)} onPress={() => change((list) => toggleOnSheet(list, one.id))} />}
      {callSheet && <Choice label="Where we’ll deliver" selected={deliveryId(people) === one.id} onPress={() => change((list) => toggleDeliveryPlace(list, one.id))} />}
      {!!roles[one.id] && <Copy kind="small" tone="muted">{`Older versions of the app show this as ${olderAs[roles[one.id]]}.`}</Copy>}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <Button secondary icon="arrow-up" title="Up" accessibilityLabel={`Move ${named(one, index)} up`} disabled={index === 0} onPress={() => change((list) => movePerson(list, one.id, -1))} />
        <Button secondary icon="arrow-down" title="Down" accessibilityLabel={`Move ${named(one, index)} down`} disabled={index === people.entries.length - 1} onPress={() => change((list) => movePerson(list, one.id, 1))} />
        <Button variant="destructive" title="Remove" accessibilityLabel={`Remove ${named(one, index)}`} onPress={() => change((list) => removePerson(list, one.id))} />
      </View>
    </Card>)}
    {canAddPerson(people)
      ? <Button secondary size="lg" icon="add" title="Add someone to call" onPress={() => { const id = Crypto.randomUUID(); change((list) => addPerson(list, id)); }} />
      : <Copy kind="small" tone="muted">{`Up to ${MAX_PEOPLE} people fit here, besides the doctor and delivery numbers.`}</Copy>}
    {callSheet && sheet.length > 1 && <View style={{ gap: 8 }}>
      <Copy kind="label">Contraction call sheet order</Copy>
      {sheet.map((one, index) => <View key={one.id} style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <View style={{ flexGrow: 1, flexBasis: 140 }}><Copy>{`${index + 1}. ${named(one, people.entries.indexOf(one))}`}</Copy></View>
        <Button secondary icon="arrow-up" title="Up" accessibilityLabel={`Call ${named(one, people.entries.indexOf(one))} earlier`} disabled={index === 0} onPress={() => change((list) => moveOnSheet(list, one.id, -1))} />
        <Button secondary icon="arrow-down" title="Down" accessibilityLabel={`Call ${named(one, people.entries.indexOf(one))} later`} disabled={index === sheet.length - 1} onPress={() => change((list) => moveOnSheet(list, one.id, 1))} />
      </View>)}
    </View>}
  </View>;
}

import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import * as Crypto from "expo-crypto";
import { router, useLocalSearchParams } from "expo-router";
import { useBaby } from "@/lib/context";
import { addMutation } from "../lib/outbox";
import { messageFor } from "../lib/models";
import { canChangeBaby, familySpaces } from "../lib/spaces";
import { startingUnit } from "../lib/child-setup";
import { birthMoments, birthRecords, hospitalEdit, hospitalForm, hospitalReverse, newBirthRecord, type HospitalForm } from "../lib/birth";
import { HospitalFields } from "@/components/hospital-fields";
import { VisitPapers } from "@/components/visit-papers";
import { keepEvents } from "@/lib/use-events";
import { RecordRow } from "@/components/record-row";
import { BirthTimeline } from "@/components/birth-day";
import { Button, Copy, Grouped, Loading, Notice, Screen, tap, useToast } from "@/components/ui";

/**
 * The birth record, from the baby's profile: what's on the hospital papers, to add or change after the birth screen.
 * Saved like the birth's own answers, on this phone first, so it keeps with no signal. Parents only.
 */
export default function BirthRecord() {
  const b = useBaby(), toast = useToast(), { id } = useLocalSearchParams<{ id?: string }>(), bootstrap = b.state.bootstrap!,
    child = bootstrap.children.find((one) => one.id === id),
    // Fixed for this visit to the screen, so a bottle logged in other units meanwhile can't empty the weight she typed.
    [unit] = useState(() => startingUnit(b.records ?? [])),
    [form, setForm] = useState<HospitalForm>(() => hospitalForm(child?.details?.hospital, unit)),
    // What she opened: only the fields she changes from it are saved, and the API merges them over the other parent's.
    [opened] = useState(() => child?.details?.hospital ?? null),
    [error, setError] = useState(""), [saving, setSaving] = useState(false), saved = useRef(false),
    family = !!child && familySpaces(bootstrap).some((space) => space.id === child.space_id),
    // Made only when the first paper is added; until then this one, with the same id however often the screen draws.
    [fresh] = useState(() => Crypto.randomUUID()), records = child ? birthRecords(b.records ?? [], child.id) : [];
  // With none on this phone yet, every event is read first, so a birth record the other phone made isn't made twice.
  // With no signal, a new one is made, and both show (`birthRecords`).
  const [looked, setLooked] = useState(records.length > 0);
  useEffect(() => {
    if (looked) return;
    let active = true;
    void keepEvents(b).catch(() => undefined).finally(() => { if (active) setLooked(true); });
    return () => { active = false; };
  }, []);
  if (!child?.birth_date) return <Screen title="Birth record" back>
    <Notice>This baby’s birth isn’t on this phone. Add the birth from Today first.</Notice>
  </Screen>;
  const babyName = child.name.trim() || "your baby", moments = birthMoments(b.records ?? [], child, bootstrap.profile.timezone);
  if (!canChangeBaby(bootstrap, child)) return <Screen title="Birth record" back><Notice>Only a parent can see and change the birth record.</Notice></Screen>;
  async function save() {
    if (saved.current || !child?.birth_date) return;
    const read = hospitalEdit(opened, form, unit);
    // Said in a toast, so nothing on the screen moves under her thumb for it.
    if ("error" in read) return toast(read.error);
    const change = read.hospital;
    if (!change) return router.back();
    saved.current = true; setSaving(true); setError("");
    try {
      // A birth change with the date it already has: only the hospital fields she changed go, merged on the API (#986).
      await b.commit((s) => addMutation(s, { id: Crypto.randomUUID(), generation: bootstrap.generation, type: "child_birth", child_id: child.id,
        birth_date: child.birth_date!, previous: child.birth_date!, details: { hospital: change }, previous_details: { hospital: hospitalReverse(change, child.details?.hospital) } }));
      void b.sync();
      tap("success");
      toast("Birth record saved.");
      router.back();
    } catch (failure) {
      saved.current = false;
      setError(messageFor(failure));
    } finally { setSaving(false); }
  }
  return <Screen title="Birth record" back footer={<Button size="lg" title="Save" busy={saving} onPress={() => void save()} />}>
    <Copy tone="muted">{`The hospital papers and your baby’s photos. Everything here is optional.${family ? " Both parents see the papers; caregivers don’t." : ""}`}</Copy>
    {!!error && <Notice error>{error}</Notice>}
    {/* The papers first: what she came to add, and saved as soon as each is added, not by this screen's Save. */}
    {!looked && !records.length ? <Loading label="Looking for papers already saved…" /> : (records.length ? records : [newBirthRecord(child, fresh, bootstrap.profile.timezone)]).map((record) => <VisitPapers key={record.id} event={record} on="birth" />)}
    {/* The baby's photos stay moments, shared as each one says; this only lists the birth day's and adds one there. */}
    <View style={{ gap: 10 }}>
      <Copy kind="heading">{`Photos of ${babyName}`}</Copy>
      <Copy kind="small" tone="muted">{family ? "Kept as moments on the birth day. Shared with your family; caregivers see them only if you choose." : "Kept as moments on the birth day."}</Copy>
      {!!moments.length && <Grouped>{moments.map((row) => <RecordRow key={row.id} record={row} />)}</Grouped>}
      <Button secondary size="lg" icon="camera-outline" title={`Add photos of ${babyName}`}
        onPress={() => router.push({ pathname: "/edit", params: { kind: "journal", moment: "1", photo: "1", born: "1", child: child.id } })} />
    </View>
    {/* When they left, checked in and labor started, then the birth: logged on the day, fixed here. */}
    <View style={{ gap: 10 }}>
      <Copy kind="heading">Birth day</Copy>
      <BirthTimeline child={child} />
      <Button secondary size="lg" icon="time-outline" title="Add or change the birth day" onPress={() => router.push({ pathname: "/birth-day", params: { child: child.id } })} />
    </View>
    <Copy kind="heading">What the papers say</Copy>
    <HospitalFields form={form} unit={unit} onChange={(change) => setForm((current) => ({ ...current, ...change }))} />
  </Screen>;
}

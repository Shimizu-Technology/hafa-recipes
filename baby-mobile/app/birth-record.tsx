import { useEffect, useRef, useState } from "react";
import * as Crypto from "expo-crypto";
import { router, useLocalSearchParams } from "expo-router";
import { useBaby } from "@/lib/context";
import { addMutation } from "../lib/outbox";
import { messageFor } from "../lib/models";
import { canChangeBaby, familySpaces } from "../lib/spaces";
import { startingUnit } from "../lib/child-setup";
import { birthRecords, hospitalEdit, hospitalForm, newBirthRecord, type HospitalForm } from "../lib/birth";
import { HospitalFields } from "@/components/hospital-fields";
import { VisitPapers } from "@/components/visit-papers";
import { keepEvents } from "@/lib/use-events";
import { Button, Copy, Loading, Notice, Screen, tap, useToast } from "@/components/ui";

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
    // What she opened: only what she changes from it is saved, over whatever the other parent saved since.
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
  if (!canChangeBaby(bootstrap, child)) return <Screen title="Birth record" back><Notice>Only a parent can see and change the birth record.</Notice></Screen>;
  async function save() {
    if (saved.current || !child?.birth_date) return;
    const read = hospitalEdit(opened, form, unit, child.details?.hospital);
    // Said in a toast, so nothing on the screen moves under her thumb for it.
    if ("error" in read) return toast(read.error);
    const before = child.details?.hospital ?? null;
    if (read.hospital === undefined) return router.back();
    saved.current = true; setSaving(true); setError("");
    try {
      // A birth change with the date it already has: only the hospital's answers go, whole, at whatever revision the baby is on.
      await b.commit((s) => addMutation(s, { id: Crypto.randomUUID(), generation: bootstrap.generation, type: "child_birth", child_id: child.id,
        birth_date: child.birth_date!, previous: child.birth_date!, details: { hospital: read.hospital }, previous_details: { hospital: before } }));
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
    <Copy tone="muted">{`From the hospital papers. Everything here is optional.${family ? " Both parents see it; caregivers don’t." : ""}`}</Copy>
    {!!error && <Notice error>{error}</Notice>}
    {/* The papers first: what she came to add, and saved as soon as each is added, not by this screen's Save. */}
    {!looked && !records.length ? <Loading label="Looking for papers already saved…" /> : (records.length ? records : [newBirthRecord(child, fresh, bootstrap.profile.timezone)]).map((record) => <VisitPapers key={record.id} event={record} on="birth" />)}
    <Copy kind="heading">What the papers say</Copy>
    <HospitalFields form={form} unit={unit} onChange={(change) => setForm((current) => ({ ...current, ...change }))} />
  </Screen>;
}

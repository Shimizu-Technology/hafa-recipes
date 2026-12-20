import { useEffect, useRef, useState } from "react";
import { Alert, View } from "react-native";
import * as Crypto from "expo-crypto";
import { router, useLocalSearchParams } from "expo-router";
import { useBaby } from "@/lib/context";
import { addMutation } from "../lib/outbox";
import { messageFor } from "../lib/models";
import { canChangeBaby, familySpaces, startsShared } from "../lib/spaces";
import { startingUnit } from "../lib/child-setup";
import { birthMoments, birthRecords, birthWeightOptions, hospitalEdit, hospitalForm, hospitalIn, hospitalRead, hospitalReverse, newBirthRecord, type BirthMeasures, type HospitalForm } from "../lib/birth";
import { HospitalFields } from "@/components/hospital-fields";
import { VisitPapers } from "@/components/visit-papers";
import { keepEvents } from "@/lib/use-events";
import { useTodayCare } from "../lib/today-care";
import { dayRange } from "../lib/tracker";
import type { Child } from "../lib/models";
import { RecordRow } from "@/components/record-row";
import { BirthTimeline } from "@/components/birth-day";
import { goingHomeRow, hepBShot, ownHepB, reconcileBirth } from "../lib/birth-sync";
import { deleteWithUndo } from "../components/record-menu";
import { Button, Chips, Choice, Copy, Grouped, Loading, Notice, Screen, tap, useToast } from "@/components/ui";

/**
 * The birth record, from the baby's profile: what's on the hospital papers, to add or change after the birth screen.
 * Saved like the birth's own answers, on this phone first, so it keeps with no signal. Parents only.
 */
export default function BirthRecord() {
  const b = useBaby(), toast = useToast(), { id } = useLocalSearchParams<{ id?: string }>(), bootstrap = b.state.bootstrap!,
    child = bootstrap.children.find((one) => one.id === id),
    // Fixed for this visit to the screen, so a bottle logged in other units meanwhile can't empty the weight she typed.
    [unit, setUnit] = useState(() => startingUnit(b.records ?? [], b.units)),
    [form, setForm] = useState<HospitalForm>(() => hospitalForm(child?.details?.hospital, unit)),
    // What she opened: only the fields she changes from it are saved, and the API merges them over the other parent's.
    [opened] = useState(() => child?.details?.hospital ?? null),
    [saving, setSaving] = useState(false), saved = useRef(false),
    // She unticked Hep B and said to take it off Shots too: done with Save, with Undo.
    [dropShot, setDropShot] = useState(false),
    family = !!child && familySpaces(bootstrap).some((space) => space.id === child.space_id),
    // Made only when the first paper is added; until then this one, with the same id however often the screen draws.
    [fresh] = useState(() => Crypto.randomUUID()), records = child ? birthRecords(b.records ?? [], child.id) : [];
  // With none on this phone yet, every event is read first, so a birth record the other phone made isn't made twice.
  // With no signal, a new one is made, and both show (`birthRecords`).
  const [lookup, setLookup] = useState<"loading" | "retrying" | "ready" | "retry">(records.length ? "ready" : "loading");
  const disputed = !records.length && !!child && b.state.birthLookupPending?.includes(child.id);
  useEffect(() => {
    if (disputed && lookup === "ready") setLookup("retry");
  }, [disputed, lookup]);
  const hadPapers = useRef(records.length > 0);
  const lostPapers = hadPapers.current && !records.length;
  useEffect(() => {
    hadPapers.current = records.length > 0;
    if (lostPapers) setLookup("retrying");
  }, [records.length, lostPapers]);
  useEffect(() => {
    if (lookup !== "loading" && lookup !== "retrying") return;
    let active = true;
    void keepEvents(b, "birth", child?.id).then(
      result => {
        if (active) setLookup(result === false || (result === "offline" && lookup === "retrying") ? "retry" : "ready");
      },
      () => { if (active) setLookup("retry"); },
    );
    return () => { active = false; };
  }, [lookup, child?.id]);
  if (!child?.birth_date) return <Screen title="Birth record" back>
    <Notice>This baby’s birth isn’t on this phone. Add the birth from Today first.</Notice>
  </Screen>;
  const babyName = child.name.trim() || "your baby",
    // Any Hep B in Shots says "In Shots"; only the Birth record's own can come off with the tick, never one she typed.
    shot = hepBShot(b.records ?? [], child, bootstrap.profile.timezone), own = ownHepB(b.state, b.records ?? [], child.id),
    goingHome = goingHomeRow(b.state, b.records ?? [], child.id);
  if (!canChangeBaby(bootstrap, child)) return <Screen title="Birth record" back><Notice>Only a parent can see and change the birth record.</Notice></Screen>;
  async function save() {
    if (saved.current || !child?.birth_date) return;
    const read = hospitalEdit(opened, form, unit);
    // Said in a toast, so nothing on the screen moves under her thumb for it.
    if ("error" in read) return toast(read.error);
    const change = read.hospital;
    if (!change) return router.back();
    saved.current = true; setSaving(true);
    try {
      // A birth change with the date it already has: only the hospital fields she changed go, merged on the API (#986).
      // With it, in the same write, the Hep B shot and going-home weight she just put on it (D4).
      const changed = { hep_b: change.hep_b === true, weight: "discharge_weight_g" in change || "discharge_date" in change };
      await b.commit((s) => reconcileBirth(addMutation(s, { id: Crypto.randomUUID(), generation: bootstrap.generation, type: "child_birth", child_id: child.id,
        birth_date: child.birth_date!, previous: child.birth_date!, details: { hospital: change }, previous_details: { hospital: hospitalReverse(change, child.details?.hospital) } }),
        child.id, Crypto.randomUUID, changed));
      void b.sync();
      tap("success");
      if (dropShot && change.hep_b === null && own) await deleteWithUndo(b, toast, [own], "Hep B shot");
      else toast("Birth record saved.");
      router.back();
    } catch (failure) {
      saved.current = false;
      // In a toast, as a form problem is, so nothing appears over the papers and fields she's working in (UI-07).
      toast(messageFor(failure));
    } finally { setSaving(false); }
  }
  function toggleHepB() {
    if (!form.hepB) { setDropShot(false); return setForm((current) => ({ ...current, hepB: true })); }
    const untick = (drop: boolean) => { setDropShot(drop); setForm((current) => ({ ...current, hepB: false })); };
    if (!own) return untick(false);
    Alert.alert("Also take it off Shots?", "The Hep B shot stays in Shots unless you take it off.", [
      { text: "Keep in Shots", style: "cancel", onPress: () => untick(false) },
      { text: "Take it off", style: "destructive", onPress: () => untick(true) },
    ]);
  }
  // In place of the tick, at its height: a line always under it, and Open beside it only once the shot is there.
  const hepBRow = <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
    <View style={{ flex: 1 }}><Choice label="Hep B shot" selected={form.hepB} onPress={toggleHepB}
      detail={!form.hepB ? (dropShot ? "Comes off Shots when you save" : "Tick it to add it to Shots") : shot ? "In Shots" : opened?.hep_b ? "Not in Shots" : "Goes in Shots when you save"} /></View>
    {form.hepB && shot && <Button variant="ghost" title="Open" accessibilityLabel="Open the Hep B shot in Shots" onPress={() => router.push({ pathname: "/record/[id]", params: { id: shot.id } })} />}
  </View>;
  const weighed = !!(form.lb.trim() || form.oz.trim() || form.kg.trim() || form.g?.trim() || form.grams != null),
    // Drawn from the start at a fixed height, so typing the weight never moves the day or the notes under it.
    weightNote = <View style={{ minHeight: 50, flexDirection: "row", alignItems: "center", gap: 8 }}>
      <View style={{ flex: 1 }}><Copy kind="small" tone="muted">{weighed ? form.home ? "Also on the Growth chart" : "Add the day you went home to put this on the Growth chart"
        : goingHome ? "Still on the Growth chart" : ""}</Copy></View>
      {!weighed && goingHome && <Button variant="ghost" title="Remove" accessibilityLabel="Remove the going-home weight from the Growth chart"
        onPress={() => void deleteWithUndo(b, toast, [goingHome], "Going-home weight")} />}
    </View>;
  return <Screen title="Birth record" back footerBelow footer={<Button size="lg" title="Save" busy={saving} onPress={() => void save()} />}>
    <Copy tone="muted">{`The hospital papers and your baby’s photos. Everything here is optional.${family ? " Both parents see the papers; caregivers don’t." : ""}`}</Copy>
    {/* The papers first: what she came to add, and saved as soon as each is added, not by this screen's Save. */}
    {!records.length && (lookup === "retry" || (disputed && lookup === "ready")) ? <>
      <Notice>Birth records changed while loading. Check again before adding papers.</Notice>
      <Button secondary title="Try again" onPress={() => setLookup("retrying")} />
    </> : !records.length && (lostPapers || lookup !== "ready") ? <Loading label="Looking for papers already saved…" /> : (records.length ? records : [newBirthRecord(child, fresh, bootstrap.profile.timezone)]).map((record) => <VisitPapers key={record.id} event={record} on="birth" />)}
    <BirthPhotos child={child} babyName={babyName} family={family} />
    {/* When they left, checked in and labor started, then the birth: logged on the day, fixed here. */}
    <View style={{ gap: 10 }}>
      <Copy kind="heading">Birth day</Copy>
      <BirthTimeline child={child} />
      <Button secondary size="lg" icon="time-outline" title="Add or change the birth day" onPress={() => router.push({ pathname: "/birth-day", params: { child: child.id } })} />
    </View>
    <Copy kind="heading">What the papers say</Copy>
    <Chips label="Going-home weight unit" value={unit} options={birthWeightOptions} onChange={(value) => {
      const read = hospitalRead(form, unit), next = value as BirthMeasures["unit"];
      if ("error" in read) return toast(read.error);
      setForm(hospitalIn(form, unit, next));
      setUnit(next);
    }} />
    <HospitalFields form={form} unit={unit} onChange={(change) => setForm((current) => ({ ...current, ...change }))} hepBRow={hepBRow} weightNote={weightNote} />
    {/* Last, since they can arrive after the page opens: nothing she can see moves when they do (UI-07). */}
    <BirthDayMoments child={child} />
  </Screen>;
}

/** The baby's photos stay moments, shared as each one says; this adds one on the birth day. They're listed at the end (`BirthDayMoments`). */
function BirthPhotos({ child, babyName, family }: { child: Child; babyName: string; family: boolean }) {
  const b = useBaby(),
    // As her "New entries start as" says: a moment starts Just me when she's chosen that.
    shared = startsShared(b.state.bootstrap);
  return <View style={{ gap: 10 }}>
    <Copy kind="heading">{`Photos of ${babyName}`}</Copy>
    <Copy kind="small" tone="muted">{!family ? "Kept as moments on the birth day."
      : shared ? "Kept as moments on the birth day. Shared with your family; caregivers see them only if you choose."
      : "Kept as moments on the birth day. Each starts as Just me; you can share it when you save."}</Copy>
    <Button secondary size="lg" icon="camera-outline" title={`Add photos of ${babyName}`}
      onPress={() => router.push({ pathname: "/edit", params: { kind: "journal", mode: "photo", born: "1", child: child.id } })} />
  </View>;
}

/**
 * The birth day's moments and firsts, read for that day, so ones past the phone's newest 100 rows still list (#1017). With
 * none to show and a read that failed, it says so, with Try again; what's on the phone stays listed either way.
 */
function BirthDayMoments({ child }: { child: Child }) {
  const b = useBaby(), timeZone = b.state.bootstrap!.profile.timezone, day = dayRange(child.birth_date!, timeZone),
    care = useTodayCare({ kinds: ["journal", "milestone"], child: child.id, occurred_from: day.from, occurred_to: day.to, pages: 2, limit: 200, poll: false }),
    moments = birthMoments([...new Map([...care.all, ...b.records ?? []].map((row) => [row.id, row])).values()], child, timeZone);
  if (!moments.length && !care.error) return null;
  return <View style={{ gap: 10 }}>
    <Copy kind="heading">From the birth day</Copy>
    {moments.length ? <Grouped>{moments.map((row) => <RecordRow key={row.id} record={row} />)}</Grouped>
      : <>
        <Copy kind="small" tone="muted">Couldn’t load the birth day’s entries. They’re still in Journal and Photos & papers.</Copy>
        <Button secondary title="Try again" busy={care.loading} onPress={() => void care.refresh()} />
      </>}
  </View>;
}

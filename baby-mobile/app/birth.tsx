import type { LengthUnit } from "../lib/units";
import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, View, useWindowDimensions } from "react-native";
import * as Crypto from "expo-crypto";
import { router, useLocalSearchParams } from "expo-router";
import { useBaby } from "@/lib/context";
import { addMutation, withoutBirth } from "../lib/outbox";
import { messageFor } from "../lib/models";
import { canChangeBaby, familySpaces } from "../lib/spaces";
import { birthLengthUnit, birthWeightOptions, lengthOptions, birthInstant, birthMeasured, birthParts, birthWrite, hospitalEdit, hospitalForm, hospitalIn, hospitalRead, hospitalReverse, measuresIn, noMeasures, typedMeasure, welcome, type BirthMeasures, type HospitalForm } from "../lib/birth";
import { careWrite, undoSaved } from "../lib/quick-care";
import { lengthField, startingUnit, weightFields } from "../lib/child-setup";
import { defaultRecipients, memberName, newsAvailable, queueNews, recipientWords, tellable, withoutNews } from "../lib/family-news";
import { expectingFor } from "../lib/expecting";
import { ExpectingAsk } from "@/components/expecting-ask";
import { undoShown } from "../lib/running-feed";
import type { FamilyMember } from "../lib/family";
import { DateField } from "@/components/date-field";
import { TimeField } from "@/components/time-field";
import { Disclosure } from "@/components/disclosure";
import { HospitalFields } from "@/components/hospital-fields";
import { Button, Chips, Choice, Copy, Field, Notice, Screen, Section, tap, useToast } from "@/components/ui";

/**
 * "Baby is here": one calm screen, everything but the date optional. The time starts empty: a time of birth is only
 * ever one she chose. Saving keeps it all on this phone first, turns on newborn care at once, and tells the family
 * members she leaves ticked: her partner by default. The hospital's measurements are the first Growth entry, at the birth.
 */
export default function Birth() {
  const b = useBaby(), toast = useToast(), { id } = useLocalSearchParams<{ id?: string }>(), { fontScale } = useWindowDimensions(),
    bootstrap = b.state.bootstrap!, timezone = bootstrap.profile.timezone,
    // Opened for a baby, it's that baby or none: a refresh that took it away must never put this birth on another one.
    child = id ? bootstrap.children.find((one) => one.id === id) : bootstrap.children.find((one) => !one.birth_date && one.due_date);
  const [name, setName] = useState(child?.name ?? ""),
    [day, setDay] = useState(() => birthParts(new Date().toISOString(), timezone, false).birth_date),
    [time, setTime] = useState<string | null>(null),
    // What Settings already holds starts here, so it's never typed twice.
    [measures, setMeasures] = useState<BirthMeasures>(() => {
      const unit = startingUnit(b.records ?? [], b.units);
      return { ...noMeasures(unit), ...weightFields(child?.details?.weight_at_birth_g, unit), length: lengthField(child?.details?.length_at_birth_cm, unit),
        grams: child?.details?.weight_at_birth_g ?? null, cm: child?.details?.length_at_birth_cm ?? null };
    }),
    // From the hospital papers, all optional and folded away, so the short path stays short.
    [hospital, setHospital] = useState<HospitalForm>(() => hospitalForm(child?.details?.hospital, startingUnit(b.records ?? [], b.units))),
    // What the section held when the screen opened: only what she changes from it is sent (`hospitalEdit`).
    [opened] = useState(() => child?.details?.hospital ?? null),
    [members, setMembers] = useState<FamilyMember[] | null>(null), [read, setRead] = useState<FamilyMember[] | null>(null), [to, setTo] = useState<string[]>([]),
    [loadError, setLoadError] = useState(false), [tellParents, setTellParents] = useState(true), [saving, setSaving] = useState(false), saved = useRef(false);
  const family = familySpaces(bootstrap).find((space) => space.id === child?.space_id), canTell = !!family && newsAvailable(bootstrap, family.id),
    // No signal in a delivery room: "the other parents" still works, and who they are is read when it goes.
    unread = canTell && (!members || loadError);
  useEffect(() => {
    if (!canTell) return;
    let alive = true;
    b.api.familyMembers(family!.id).then(({ items }) => {
      if (!alive) return;
      // Whoever's phone this is, everyone is listed: the person who gave birth just isn't ticked.
      setMembers(tellable(items, b.owner));
      setRead(items);
    }).catch(() => { if (alive) setLoadError(true); });
    return () => { alive = false; };
  }, [canTell, family?.id]);
  // Ticked by default: the partners of whoever the family says is expecting, and nobody until that's said. Once it's
  // answered here, the ticks follow, unless she's already chosen. A choice she made while the family was loading
  // ("Your partner" unticked) carries over: her partners or no one, never the defaults back.
  const who = expectingFor(child, b.owner, { inFamily: !!family, members: read }), touched = useRef(false), earlyChoice = useRef<boolean | null>(null);
  useEffect(() => {
    if (!read) return;
    if (earlyChoice.current !== null) {
      setTo(earlyChoice.current ? defaultRecipients(read, b.owner, who.id ?? b.owner ?? null) : []);
      earlyChoice.current = null;
      touched.current = true;
    } else if (!touched.current) setTo(defaultRecipients(read, b.owner, who.id));
  }, [who.id, read]);
  if (id && !child) return <Screen title="Baby is here" back>
    <Notice>This baby’s profile isn’t on this phone any more. It may have been removed, or moved to another family. Nothing was saved.</Notice>
    <Button secondary title="Back to Today" onPress={() => router.back()} />
  </Screen>;
  if (!child) return <Screen title="Baby is here" back><Notice>Add your baby’s profile first, in Settings.</Notice></Screen>;
  if (!canChangeBaby(bootstrap, child)) return <Screen title="Baby is here" back><Notice>Only a parent can add the birth. You can log for the baby once it’s added.</Notice></Screen>;
  // Side by side until the text is large, then one under the other, as in Settings.
  const pair = { flexDirection: fontScale >= 1.3 ? "column" as const : "row" as const, gap: 12 }, half = { flex: 1, flexBasis: "auto" as const },
    measure = (change: Parameters<typeof typedMeasure>[1]) => setMeasures((current) => typedMeasure(current, change));
  const lengthUnit = measures.lengthUnit ?? birthLengthUnit(measures.unit), headUnit = measures.headUnit ?? birthLengthUnit(measures.unit);
  // A measurement she has to fix, or a save that failed, is said in a toast, so nothing on the screen moves under her thumb for it.
  function switchUnit(unit: BirthMeasures["unit"], length: LengthUnit, head: LengthUnit) {
    const read = birthMeasured(measures);
    if ("error" in read) return toast(read.error);
    const papers = hospitalRead(hospital, measures.unit);
    if ("error" in papers) return toast(papers.error);
    setMeasures(measuresIn(measures, unit, length, head));
    setHospital(hospitalIn(hospital, measures.unit, unit));
  }
  async function save() {
    if (saved.current || !child) return;
    const measured = birthMeasured(measures);
    if ("error" in measured) return toast(measured.error);
    const papers = hospitalEdit(opened, hospital, measures.unit);
    if ("error" in papers) return toast(papers.error);
    const today = birthParts(new Date().toISOString(), timezone, true);
    if (time && day === today.birth_date && time > today.birth_time!) return toast("That time hasn’t come yet today. Check the time of birth, or remove it.");
    saved.current = true; setSaving(true);
    // Sent only after Undo has gone from the screen, however long that is for her: VoiceOver keeps it up longer.
    // One moment for both, so the news always leaves after Undo has gone.
    const until = Date.now() + undoShown(await AccessibilityInfo.isScreenReaderEnabled().catch(() => false));
    const birth_date = day, birth_time = time, extras = birthWrite(child, name, birth_time, measured.grams, measured.cm, papers.hospital),
      // Its own entry, in the baby's space like any other, held as long as Undo shows so Undo can take it back unsent.
      growth = measured.growth && careWrite("growth", child.id, measured.growth, birthInstant(birth_date, birth_time, timezone)), growthChange = Crypto.randomUUID(),
      birth = Crypto.randomUUID(), news = Crypto.randomUUID(), previous = child.birth_date ?? null, generation = bootstrap.generation,
      // For Undo: each answer as it was, and of the hospital's only the fields this changed, so Undo takes off no one else's.
      before = Object.fromEntries(Object.keys(extras.details ?? {}).map((key) => [key, key === "hospital" ? hospitalReverse(extras.details!.hospital!, child.details?.hospital)
        : child.details?.[key as "birth_time"] ?? null])),
      undoFields = { ...(extras.name ? { previous_name: child.name } : {}), ...(extras.details ? { previous_details: before } : {}) };
    try {
      await b.commit((s) => {
        const born = addMutation(s, { id: birth, generation, type: "child_birth", child_id: child.id, birth_date, previous, ...extras, ...undoFields });
        return queueNews(growth ? addMutation(born, { id: growthChange, generation, type: "save", record: growth, files: [], hold_until: new Date(until).toISOString(), held_create: true }) : born,
        { id: news, news: "birth", child_id: child.id, to: canTell && !unread ? to : [], ...(unread && tellParents ? { parents: true } : {}),
          names: Object.fromEntries((members ?? []).map((member) => [member.app_user_id, memberName(member)])),
          queued_at: new Date().toISOString(), hold_until: new Date(until + 500).toISOString() });
      });
      void b.sync();
      tap("success");
      const told = unread ? (tellParents ? "your partner" : "") : canTell && members ? recipientWords(members, to) : "";
      toast(`${welcome(extras.name ?? child.name)}${told ? ` Telling ${told}.` : ""}`, { label: "Undo", until, onPress: async () => {
        try {
          await b.commit((s) => {
            const queued = s.outbox.find((m) => m.id === birth), unsent = withoutNews(s, news);
            if (queued?.type === "child_birth" && !queued.sent) return withoutBirth({ ...unsent, outbox: unsent.outbox.filter((m) => m.id !== birth) }, queued);
            // It may already be on the API. The date goes back the same way, and news of a birth that isn't there doesn't show.
            return addMutation(unsent, { id: Crypto.randomUUID(), generation, type: "child_birth", child_id: child.id, birth_date: previous, previous: birth_date,
              ...(extras.name ? { name: child.name } : {}), ...(extras.details ? { details: before } : {}) });
          });
          // The measurements go with it: taken back unsent, or removed like any entry once they've gone.
          if (growth) await undoSaved(b, growth, undefined, growthChange)();
          void b.sync();
          toast("Undone.");
        } catch (failure) { toast(messageFor(failure)); }
      } });
      router.back();
    } catch (failure) {
      saved.current = false;
      toast(messageFor(failure));
    } finally { setSaving(false); }
  }
  return <Screen title="Baby is here" back
    footerBelow
    footer={<Button size="lg" title="Save" busy={saving} onPress={() => void save()} />}>
    {/* One word that never breaks: at the largest text it shrinks to the width instead. */}
    <Copy tone="muted" fit>Congratulations.</Copy>
    <Copy tone="muted">Add what you know now. Everything here but the day can wait, and you can change it later in Settings.</Copy>
    <Field label="Baby’s name (optional)" value={name} onChange={setName} maxLength={120} capitalize="words" />
    <Section title="Born">
      <DateField label="Day" value={day} dateOnly maximumDate={new Date()} onChange={(value) => value && setDay(value)} />
      <TimeField label="Time of birth (optional)" value={time} placeholder="Add the time of birth" onChange={setTime} />
      {!!time && <Button variant="ghost" title="Remove the time" onPress={() => setTime(null)} />}
    </Section>
    <Section title="Measurements (optional)">
      <Copy kind="small" tone="muted">From the hospital. They start your baby’s Growth chart.</Copy>
      <Chips label="Birth weight unit" value={measures.unit} options={birthWeightOptions}
        onChange={(unit) => switchUnit(unit as BirthMeasures["unit"], lengthUnit, headUnit)} />
      {measures.unit === "imperial" ? <View style={pair}>
        <View style={half}><Field label="lb" value={measures.lb} onChange={(lb) => measure({ lb })} numeric maxLength={2} /></View>
        <View style={half}><Field label="oz" value={measures.oz} onChange={(oz) => measure({ oz })} numeric maxLength={5} /></View>
      </View> : <Field label={measures.unit === "grams" ? "g" : "kg"} value={(measures.unit === "grams" ? measures.g : measures.kg) ?? ""}
        onChange={(value) => measure(measures.unit === "grams" ? { g: value } : { kg: value })} numeric maxLength={6} />}
      <Chips label="Birth length unit" value={lengthUnit} options={lengthOptions}
        onChange={(unit) => switchUnit(measures.unit, unit as LengthUnit, headUnit)} />
      <Field label={`Length, ${lengthUnit}`} value={measures.length} onChange={(length) => measure({ length })} numeric maxLength={6} />
      <Chips label="Head circumference unit" value={headUnit} options={lengthOptions}
        onChange={(unit) => switchUnit(measures.unit, lengthUnit, unit as LengthUnit)} />
      <Field label={`Head circumference, ${headUnit}`} value={measures.head} onChange={(head) => measure({ head })} numeric maxLength={6} />
    </Section>
    {canTell && <Section title="Tell your family">
      {who.ask && !!read && <ExpectingAsk child={child} members={read} />}
      {unread ? <Choice label="Your partner" detail={loadError ? "No signal right now. They’ll be told once you’re back online." : "Loading your family…"}
          selected={tellParents} onPress={() => { earlyChoice.current = !tellParents; setTellParents(!tellParents); }} />
        : !members!.length ? <Copy kind="small" tone="muted">No one else is in your family yet.</Copy>
        : members!.map((member) => <Choice key={member.app_user_id} label={memberName(member)} detail={member.role === "parent" ? "Parent" : "Caregiver"}
          selected={to.includes(member.app_user_id)}
          onPress={() => { touched.current = true; setTo((all) => all.includes(member.app_user_id) ? all.filter((one) => one !== member.app_user_id) : [...all, member.app_user_id]); }} />)}
      <Copy kind="small" tone="muted">Who’s ticked sees it in Håfa Baby, and gets a notification if they’ve turned them on. Nothing is sent outside your family.</Copy>
    </Section>}
    {/* Last on the screen, so opening it never moves anything she's already filled in. */}
    <Disclosure title="Add more from the hospital papers" detail="Hospital, Apgar, blood type, checks and going home. All optional.">
      <Copy kind="small" tone="muted">{`Only what’s on the papers. You can add or change these later from your baby’s profile.${family ? " Caregivers don’t see them." : ""}`}</Copy>
      <HospitalFields form={hospital} unit={measures.unit} onChange={(change) => setHospital((current) => ({ ...current, ...change }))} />
    </Disclosure>
  </Screen>;
}

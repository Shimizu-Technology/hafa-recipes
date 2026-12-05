import { useEffect, useRef, useState } from "react";
import { View, useWindowDimensions } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { useBaby } from "@/lib/context";
import { contactChanges, contactPatch, contactProblem, contactsOn, contactsShared, deliveryMatters, herDoctorHeading, herDoctorMatters, savedContacts, shownContact, withContactDraft, type ContactDraft, type ContactEdits } from "../lib/contacts";
import { ContactsChanged } from "../lib/api";
import { messageFor, type Bootstrap } from "@/lib/models";
import { profileToday } from "@/lib/timing";
import { Button, Copy, Field, Notice, Screen, useToast } from "@/components/ui";
import { Disclosure } from "@/components/disclosure";
import { familyOpen } from "../lib/spaces";

/** Who she is to the app, opened from the row at the top of Settings. */
export default function ProfileDetails() {
  const b = useBaby(), toast = useToast(), profile = b.state.bootstrap!.profile, generation = b.state.bootstrap!.generation,
    // Help's quiet line opens the part it's talking about.
    { open } = useLocalSearchParams<{ open?: string }>(),
    saved = savedContacts(b.state.bootstrap), care = b.state.bootstrap!.care_contacts,
    // Nothing until she edits it, so what shows is the latest, and a save can't send an older value back.
    [edited, setEdited] = useState<string | null>(null),
    // Numbers she typed and hasn't saved are kept on this phone, with the revision she typed them against.
    [draft, setDraft] = useState<ContactDraft>(() => b.state.contactDraft?.generation === generation ? b.state.contactDraft : { generation, edits: {} }),
    edits = draft.edits,
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    working = useRef(false),
    finished = useRef(false);
  const on = contactsOn(b.state.bootstrap), shared = contactsShared(b.state.bootstrap), afterHours = !!care, today = profileToday(new Date(), profile.timezone),
    doctor = shownContact(saved?.doctor, edits.doctor), delivery = shownContact(saved?.delivery, edits.delivery),
    problem = (edits.doctor && contactProblem(doctor.name, doctor.phone, doctor.after_hours_phone)) || (edits.delivery && contactProblem(delivery.name, delivery.phone, delivery.after_hours_phone)) || "",
    // Who else sees these, said the way this API keeps them.
    whoSees = shared ? "The other parents in your family see it too. Caregivers don’t, and it isn’t sent to AI." : "It stays yours, and isn’t shared with family or sent to AI.",
    type = (key: keyof ContactEdits, field: "name" | "phone" | "after_hours_phone") => (value: string) => {
      setError("");
      setDraft((current) => ({
        // The first box she types in fixes what the save is made against.
        ...(Object.keys(current.edits).length ? current : { generation, space_id: care?.space_id ?? null, revision: care?.revision, seed: care?.seed }),
        edits: { ...current.edits, [key]: { ...current.edits[key], [field]: value } },
      }));
    };
  const latestContacts = useRef(saved), latestDraft = useRef(draft);
  latestContacts.current = saved;
  latestDraft.current = draft;
  const keep = () => finished.current ? undefined : void b.commit((s) => withContactDraft(s, latestDraft.current, generation)).catch(() => undefined);
  useEffect(() => {
    const timer = setTimeout(keep, 400);
    return () => clearTimeout(timer);
  }, [draft]);
  useEffect(() => () => keep(), []);
  /** What's saved now replaces what this phone had, and what she typed is done with. */
  const settle = async (next: Pick<Bootstrap, "contacts" | "care_contacts">) => {
    await b.commit((s) => withContactDraft({ ...s, bootstrap: { ...s.bootstrap!, ...next } }, null, generation));
    setDraft({ generation, edits: {} });
  };
  async function save() {
    if (working.current) return;
    if (problem) return setError(problem);
    working.current = true;
    setBusy(true);
    setError("");
    let unsaved = on && Object.keys(edits).length > 0;
    // Typed against /care-contacts, so it's only ever saved there, and only to the record it was typed for: never the
    // older way, which can't hold an after-hours number, and never a family's numbers into her own. An API rolled back,
    // or one whose family record is gone (069 reverted), keeps it waiting.
    const typedForCare = draft.revision !== undefined, record = typedForCare ? draft.space_id ?? null : care?.space_id ?? null,
      stranded = unsaved && typedForCare && (!care || care.space_id !== record),
      strandedMessage = () => `Can’t save ${Object.values(edits).some((typed) => typed?.after_hours_phone !== undefined) ? "the after-hours number" : "these numbers"} right now. What you typed is kept on this phone, so you can try Save again later.`;
    try {
      // Before the profile save, which can change which parent's numbers a family's first save is made against.
      if (unsaved && care && !stranded) {
        const change = contactPatch(latestContacts.current, edits), base = typedForCare ? draft : care;
        await settle(Object.keys(change).length ? { care_contacts: await b.api.careContacts({ space_id: base.space_id ?? null,
          expected_revision: base.revision!, ...(base.seed ? { seed: base.seed } : {}), ...change }, generation) } : {});
        unsaved = false;
      }
      const result = await b.api.profile(
        { ...(edited !== null ? { display_name: edited.trim() } : {}), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone },
        generation
      );
      await b.commit((s) => ({ ...s, bootstrap: { ...s.bootstrap!, profile: result } }));
      if (stranded) return setError(strandedMessage());
      if (unsaved) await settle({ contacts: await b.api.contacts(contactChanges(latestContacts.current, edits), generation) });
      finished.current = true;
      toast("Your details are saved.");
      router.back();
    } catch (e) {
      if (e instanceof ContactsChanged && e.current.space_id !== record) {
        // Her numbers are on another record now (the family's is gone): show it, and keep what she typed for the right one.
        await b.commit((s) => ({ ...s, bootstrap: { ...s.bootstrap!, care_contacts: e.current } })).catch(() => undefined);
        setError(strandedMessage());
      } else if (e instanceof ContactsChanged) {
        // A 409 never throws away what she typed, even when the revision went back (069 reverted and run again): the
        // newest numbers show under it, and the draft moves onto their revision so Save sends just her fields.
        const rebased = { ...latestDraft.current, space_id: e.current.space_id ?? null, revision: e.current.revision, seed: e.current.seed };
        await b.commit((s) => withContactDraft({ ...s, bootstrap: { ...s.bootstrap!, care_contacts: e.current } }, rebased, generation)).catch(() => undefined);
        setDraft(rebased);
        setError(e.message);
      } else setError(unsaved ? "Your numbers aren’t saved yet. What you typed is kept on this phone, so you can try Save again." : messageFor(e));
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  const { fontScale } = useWindowDimensions(), action = <View style={{ gap: 8 }}>
    {!!error && <Notice error>{error}</Notice>}
    <Button title="Save" size="lg" busy={busy} onPress={() => void save()} />
  </View>;
  // Docked, in reach of a thumb whichever parts are open. At large text it would take half the screen, so it goes at the end.
  return <Screen title="Your details" back footer={fontScale < 1.5 ? action : undefined}>
    <Field label="Your name" capitalize="words" value={edited ?? profile.display_name} onChange={setEdited} maxLength={120} autoFocus={!profile.display_name && !open}
      returnKeyType="done" onSubmit={() => void save()} />
    {familyOpen(b.state.bootstrap) && <Copy kind="small" tone="muted">Your family sees this on what you log.</Copy>}
    {on && (herDoctorMatters(b.state.bootstrap) || !!saved?.doctor) && <Disclosure title={herDoctorHeading(b.state.bootstrap)} detail="Adds a call button on Help" startOpen={open === "doctor" || !!saved?.doctor}>
      <Copy kind="small" tone="muted">{`Adds a call button on Help. ${whoSees}`}</Copy>
      <Field label="Doctor’s name" value={doctor.name} maxLength={120} onChange={type("doctor", "name")} />
      <Field label={afterHours ? "Office phone" : "Doctor’s phone"} purpose="phone" value={doctor.phone} maxLength={40} onChange={type("doctor", "phone")} />
      {afterHours && <Field label="After-hours or emergency phone (optional)" purpose="phone" value={doctor.after_hours_phone} maxLength={40} onChange={type("doctor", "after_hours_phone")} />}
    </Disclosure>}
    {on && (deliveryMatters(b.state.bootstrap, today) || !!saved?.delivery) && <Disclosure title="Where you plan to deliver" detail="Adds a call button on Help and the contraction timer" startOpen={open === "delivery" || !!saved?.delivery}>
      <Copy kind="small" tone="muted">{`Adds a call button on Help and the contraction timer. ${whoSees}`}</Copy>
      <Field label="Place’s name" value={delivery.name} maxLength={120} onChange={type("delivery", "name")} />
      <Field label={afterHours ? "Main phone" : "Place’s phone"} purpose="phone" value={delivery.phone} maxLength={40} onChange={type("delivery", "phone")} />
      {afterHours && <Field label="After-hours or emergency phone (optional)" purpose="phone" value={delivery.after_hours_phone} maxLength={40} onChange={type("delivery", "after_hours_phone")} />}
    </Disclosure>}
    <Copy kind="small" tone="muted">
      Time zone: {profile.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone}
    </Copy>
    {fontScale >= 1.5 && action}
  </Screen>;
}

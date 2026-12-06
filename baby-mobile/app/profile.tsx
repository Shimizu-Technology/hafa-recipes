import { useEffect, useRef, useState } from "react";
import { View, useWindowDimensions } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { useBaby } from "@/lib/context";
import { contactChanges, contactDestination, contactPatch, contactProblem, contactRoute, contactsOn, contactsShared, deliveryMatters, movedUnder, destinationHeader, draftDestination, draftHere, mayHold, purgeEndedFamilies, withCareContacts, herDoctorHeading, herDoctorMatters, mergedPeople, peopleDestination, peopleProblem, peopleToSend, samePeople, savedContacts, savedPeople, shownContact, typedSince, withContactDraft, withPeopleDraft, withTypedSince, type ContactDestination, type ContactDraft, type ContactEdits, type PeopleDraft } from "../lib/contacts";
import { ContactsChanged } from "../lib/api";
import { messageFor, type Bootstrap, type CareContacts, type CareContactsState, type People, type PersonRole } from "@/lib/models";
import { profileToday } from "@/lib/timing";
import { Button, Copy, Field, Notice, Screen, useToast } from "@/components/ui";
import { Disclosure } from "@/components/disclosure";
import { PeopleToCall } from "../components/people-to-call";
import { familyOpen } from "../lib/spaces";

/** Who she is to the app, opened from the row at the top of Settings. */
export default function ProfileDetails() {
  const b = useBaby(), toast = useToast(), profile = b.state.bootstrap!.profile, generation = b.state.bootstrap!.generation,
    // Help's quiet line opens the part it's talking about.
    { open } = useLocalSearchParams<{ open?: string }>(),
    saved = savedContacts(b.state.bootstrap), care = b.state.bootstrap!.care_contacts,
    // Nothing until she edits it, so what shows is the latest, and a save can't send an older value back.
    [edited, setEdited] = useState<string | null>(null),
    // Numbers she typed and hasn't saved are kept on this phone, with the record she typed them for, and only while that's
    // her own or a family she's an active parent of (mayHold): otherwise they're the family's, and aren't shown or kept.
    ours = (one: ContactDraft | undefined) => !!one && one.generation === generation && mayHold(b.state.bootstrap, draftDestination(one).space_id, draftDestination(one).space_generation),
    [draft, setDraft] = useState<ContactDraft>(() => ours(b.state.contactDraft) ? b.state.contactDraft! : { generation, edits: {} }),
    edits = ours(draft) ? draft.edits : {},
    // The people to call as she's changing them, with the record and list she started from (lib/contacts.ts). One started
    // for a record she no longer saves to holds someone else's list: it isn't shown, and the next write drops it.
    people = savedPeople(b.state.bootstrap),
    // One for a family she's still a parent of is held even while it isn't where she saves (a 069 revert), unshown.
    [peopleDraft, setPeopleDraft] = useState<PeopleDraft | null>(() => withPeopleDraft(b.state, b.state.peopleDraft ?? null, generation).peopleDraft ?? null),
    livePeople = draftHere(peopleDraft, b.state.bootstrap) ? peopleDraft : null,
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    working = useRef(false),
    finished = useRef(false);
  const on = contactsOn(b.state.bootstrap), shared = contactsShared(b.state.bootstrap), afterHours = !!care, today = profileToday(new Date(), profile.timezone),
    doctor = shownContact(saved?.doctor, edits.doctor), delivery = shownContact(saved?.delivery, edits.delivery),
    problem = (edits.doctor && contactProblem(doctor.name, doctor.phone, doctor.after_hours_phone)) || (edits.delivery && contactProblem(delivery.name, delivery.phone, delivery.after_hours_phone))
      || (livePeople && peopleProblem(livePeople.people, livePeople.base)) || "",
    shownPeople = livePeople?.people ?? people,
    roles = Object.fromEntries((people?.entries ?? []).flatMap((one) => one.role ? [[one.id, one.role]] : [])) as Record<string, PersonRole>,
    // Who else sees these, said the way this API keeps them.
    whoSees = shared ? "The other parents in your family see it too. Caregivers don’t, and it isn’t sent to AI." : "It stays yours, and isn’t shared with family or sent to AI.",
    type = (key: keyof ContactEdits, field: "name" | "phone" | "after_hours_phone") => (value: string) => {
      setError("");
      setDraft((current) => {
        // The first box she types in fixes where the save goes, and the numbers she's typing over, as they showed.
        const from = Object.keys(current.edits).length && ours(current) ? current : { generation, to: contactDestination(b.state.bootstrap) ?? undefined, base: saved ?? {}, edits: {} };
        return { ...from, edits: { ...from.edits, [key]: { ...from.edits[key], [field]: value } } };
      });
    };
  // Anything this phone still holds of a family she's no longer an active parent of goes now, whatever she does next.
  useEffect(() => void b.commit(purgeEndedFamilies).catch(() => undefined), []);
  const latestDraft = useRef(draft), flush = useRef(false);
  latestDraft.current = draft;
  const keep = () => finished.current ? undefined : void b.commit((s) => withContactDraft(s, latestDraft.current, generation)).catch(() => undefined);
  useEffect(() => {
    // A draft a save or a 409 just moved is kept at once; typing waits a moment.
    if (flush.current) {
      flush.current = false;
      return keep();
    }
    const timer = setTimeout(keep, 400);
    return () => clearTimeout(timer);
  }, [draft]);
  useEffect(() => () => keep(), []);
  const latestPeople = useRef(peopleDraft);
  latestPeople.current = peopleDraft;
  // Always, even once saved and leaving: a save clears it first, and a change made while the last request was out stays.
  const keepPeople = () => void b.commit((s) => withPeopleDraft(s, latestPeople.current, generation)).catch(() => undefined);
  useEffect(() => {
    const timer = setTimeout(keepPeople, 400);
    return () => clearTimeout(timer);
  }, [peopleDraft]);
  useEffect(() => () => keepPeople(), []);
  /** Her first change fixes the record it's for and the list it started from. */
  const changePeople = (edit: (list: People) => People) => {
    setError("");
    setPeopleDraft((current) => {
      const live = b.latest().bootstrap, saved = savedPeople(live) ?? people!,
        from = draftHere(current, live) ? current : { generation, to: peopleDestination(live)!, base: saved, people: saved };
      return { ...from, people: edit(from.people) };
    });
  };
  /** Moves the draft on (`next`, from the newest one) and keeps it on this phone with `care` as what's saved now. */
  const movePeople = async (next: (latest: PeopleDraft | null) => PeopleDraft | null, care: CareContactsState, spaceGeneration?: number) => {
    latestPeople.current = next(latestPeople.current);
    setPeopleDraft(next);
    await b.commit((s) => withPeopleDraft(withCareContacts(s, care, spaceGeneration), latestPeople.current, generation)).catch(() => undefined);
  };
  /**
   * The list, sent whole, only to the record it was started for and against the revision it was started on (contactRoute).
   * What she tells her is returned, or "" once it's saved or there's nothing to save. A 409 lays her changes over the
   * newest list, so she sees both before saving again; nothing she typed is dropped.
   */
  async function savePeople() {
    const started = latestPeople.current;
    if (!draftHere(started, b.latest().bootstrap) || samePeople(started.base, started.people)) return "";
    const route = contactRoute(started.to, peopleDestination(b.latest().bootstrap)), sent = started.people, startedFor = started.to;
    const stranded = "Can’t save the people to call right now. Your changes are kept on this phone, so you can try Save again later.";
    if (route.via !== "care") return stranded;
    const { space_id, epoch, revision, seed } = route.to;
    try {
      const saved = await b.api.careContacts({ space_id, expected_epoch: epoch, expected_revision: revision!, ...(seed ? { seed } : {}), people: peopleToSend(sent) }, generation),
        // The answer is for the family generation the save was made in, whatever this phone has heard since.
        to = { ...contactDestination({ contacts: {}, care_contacts: saved })!, ...(route.to.space_generation !== undefined ? { space_generation: route.to.space_generation } : {}) };
      // Anything changed while it saved stays, over what was just saved.
      await movePeople((latest) => latest && latest.people !== sent ? { generation, to, base: saved.people!, people: mergedPeople(sent, latest.people, saved.people!) } : null, saved, route.to.space_generation);
      return latestPeople.current && !samePeople(latestPeople.current.base, latestPeople.current.people) ? "Saved. What you changed while it was saving is kept here. Tap Save again to save it too." : "";
    } catch (e) {
      if (!(e instanceof ContactsChanged)) return "The people to call aren’t saved yet. Your changes are kept on this phone, so you can try Save again.";
      const after = { ...b.latest().bootstrap!, care_contacts: e.current }, now = peopleDestination(after), theirs = e.current.people;
      // Saved somewhere else now. Still a parent there (069 reverted, her own record in its place): it waits, unshown and
      // never sent to that record. Not a parent there any more: that list isn't hers to keep, so the draft goes.
      if (!draftHere(started, after)) {
        if (mayHold(b.latest().bootstrap, startedFor.space_id, startedFor.space_generation)) return stranded;
        await movePeople(() => null, e.current);
        return "Where these numbers are saved has changed, so your changes to the list weren’t kept. This is the list as it is now.";
      }
      if (!theirs || contactRoute(started.to, now).via === "stranded") {
        await b.commit((s) => withCareContacts(s, e.current)).catch(() => undefined);
        return stranded;
      }
      await movePeople((latest) => ({ generation, to: now!, base: theirs, people: mergedPeople(started.base, (latest ?? started).people, theirs) }), e.current, started.to.space_generation);
      return "Someone else just changed the people to call. Their changes are in, with yours kept. Check the list, then save again.";
    }
  }
  /**
   * The draft, on `to` over `against`, is `base` with every box she typed in since `snapshot` laid over it. The write it
   * waited on can take a while, and what she typed meanwhile stays, on screen and on this phone. Always by a functional
   * update, so a keystroke not rendered yet is kept too.
   */
  const advance = (to: ContactDestination | undefined, against: CareContacts | undefined, base: ContactEdits, snapshot: ContactEdits) => {
    const next = (latest: ContactDraft): ContactDraft => {
      const edits = withTypedSince(base, snapshot, latest.edits);
      return { generation, ...(to && Object.keys(edits).length ? { to, base: against ?? {} } : {}), edits };
    };
    latestDraft.current = next(latestDraft.current);
    flush.current = true;
    setDraft(next);
  };
  /**
   * What's saved now replaces what this phone had, and what she sent (`sent`, to `typedFor` over `typedOver`) is done with.
   * Anything typed since stays on the record that save went to, over what it saved there, never on where a save goes now,
   * which a refresh during the save can have moved. True if that's no longer where a save goes, so it waits.
   */
  const settle = async (next: Pick<Bootstrap, "contacts" | "care_contacts">, sent: ContactEdits, typedFor: ContactDestination, typedOver: CareContacts | undefined) => {
    const to = next.care_contacts ? { ...contactDestination({ contacts: {}, care_contacts: next.care_contacts })!, ...(typedFor.space_generation !== undefined ? { space_generation: typedFor.space_generation } : {}) } : typedFor,
      base = savedContacts(next) ?? typedOver ?? {},
      left = (): ContactDraft => ({ generation, to, base, edits: typedSince(sent, latestDraft.current.edits) });
    // Set before the write, so a draft kept while it's under way can't bring back what was just saved.
    latestDraft.current = left();
    await b.commit((s) => {
      const saved = next.care_contacts ? withCareContacts(s, next.care_contacts, typedFor.space_generation) : s;
      return withContactDraft(next.contacts ? { ...saved, bootstrap: { ...saved.bootstrap!, contacts: next.contacts } } : saved, left(), generation);
    });
    advance(to, base, {}, sent);
    return contactRoute(to, contactDestination(b.latest().bootstrap)).via === "stranded";
  };
  /** What she typed stays, over `base`, the newest numbers there, and moves onto `now` so her next Save sends just her fields. */
  const rebase = async (now: ContactDestination, base: CareContacts | undefined, current?: CareContactsState) => {
    const snapshot = latestDraft.current.edits;
    await b.commit((s) => withContactDraft(current ? withCareContacts(s, current, now.space_generation) : s, { generation, to: now, base: base ?? {}, edits: snapshot }, generation)).catch(() => undefined);
    advance(now, base, snapshot, snapshot);
  };
  async function save() {
    if (working.current) return;
    if (problem) return setError(problem);
    working.current = true;
    setBusy(true);
    setError("");
    let unsaved = on && Object.keys(edits).length > 0;
    // Only ever to the record it was typed for, by the way it was typed for (contactRoute): never a personal draft into a
    // family's record or a family's into hers or another family's, and never an after-hours number the older way. Where a
    // save goes is read from what this phone holds right then, and what's sent is built only from the draft's own base.
    const typedFor = draftDestination(draft), base = draft.base,
      check = () => {
        const live = b.latest().bootstrap, now = contactDestination(live), route = contactRoute(typedFor, now);
        // Kept by an older build, with no base: it shows over the newest numbers to look at before it's sent.
        return { now, against: savedContacts(live), route: !base && (route.via === "care" || route.via === "older") ? { via: "stale" as const, now: now! } : route };
      };
    let { now, against, route } = unsaved ? check() : { now: null, against: undefined, route: null }, held = false;
    const strandedMessage = () => `Can’t save ${Object.values(edits).some((typed) => typed?.after_hours_phone !== undefined) ? "the after-hours number" : "these numbers"} right now. What you typed is kept on this phone, so you can try Save again later.`;
    try {
      // First, like the numbers below, since the profile save can change which parent's list a family's first save is made against.
      const revision = b.latest().bootstrap?.care_contacts?.revision, listed = await savePeople();
      if (listed) return setError(listed);
      // The list save just moved the record on: a carried contacts draft for it goes against the revision it made, not
      // the one it was typed on, or it would be turned down by this phone's own save.
      const moved = contactDestination(b.latest().bootstrap);
      if (route?.via === "care" && moved && moved.revision !== revision && contactRoute(typedFor, moved).via === "care")
        route = { via: "care", to: { ...moved, ...(typedFor.space_generation !== undefined ? { space_generation: typedFor.space_generation } : {}) } };
      // Before the profile save, which can change which parent's numbers a family's first save is made against.
      if (route?.via === "care") {
        const change = contactPatch(base, edits), { space_id, epoch, revision, seed } = route.to;
        held = await settle(Object.keys(change).length ? { care_contacts: await b.api.careContacts({ space_id, expected_epoch: epoch,
          expected_revision: revision!, ...(seed ? { seed } : {}), ...change }, generation) } : {}, edits, route.to, base);
        unsaved = false;
      }
      if (route?.via === "stale") await rebase(route.now, against);
      const result = await b.api.profile(
        { ...(edited !== null ? { display_name: edited.trim() } : {}), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone },
        generation
      );
      await b.commit((s) => ({ ...s, bootstrap: { ...s.bootstrap!, profile: result } }));
      // A refresh while her name saved can move where a save goes, or the numbers under what she typed. Then it isn't sent.
      if (route?.via === "older") {
        ({ now, against, route } = check());
        if (route.via === "older" && movedUnder(base, against, edits)) route = { via: "stale", now: now! };
        if (route.via === "stale") await rebase(route.now, against);
      }
      if (route?.via === "stranded") return setError(strandedMessage());
      if (route?.via === "stale") return setError("These numbers changed since you started typing. The newest are showing, with what you typed kept. Check them, then save again.");
      // Named, so an API that has rolled forward since saves it only to the record it was typed for, or turns it down.
      if (route?.via === "older") held = await settle({ contacts: await b.api.contacts(contactChanges(base, edits), generation, destinationHeader(typedFor)) }, edits, typedFor, base);
      // A change to the list made while all that was out wasn't in the save: it's kept, and she's asked to save again.
      const after = latestPeople.current;
      if (after && draftHere(after, b.latest().bootstrap) && !samePeople(after.base, after.people)) {
        keepPeople();
        return setError("Saved. What you changed in the list while it was saving is kept here. Tap Save again to save it too.");
      }
      if (Object.keys(typedSince(edits, latestDraft.current.edits)).length) return setError(held
        ? "Saved. What you typed while it was saving is kept on this phone, but can’t be saved right now, so you can try Save again later."
        : "Saved. What you typed while it was saving is kept here. Tap Save again to save it too.");
      finished.current = true;
      toast("Your details are saved.");
      router.back();
    } catch (e) {
      if (e instanceof ContactsChanged) {
        // What's saved now shows. If it's still the record she typed for, the draft moves onto it, even when the epoch or
        // revision went back (069 reverted and run again), and keeps every typed value; if not, it waits for that record.
        const after = { ...b.latest().bootstrap!, care_contacts: e.current }, now = contactDestination(after);
        if (contactRoute(typedFor, now).via === "stranded") {
          await b.commit((s) => withCareContacts(s, e.current)).catch(() => undefined);
          setError(strandedMessage());
        } else {
          await rebase(now!, savedContacts(after), e.current);
          setError(e.message);
        }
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
    {!!shownPeople && (herDoctorMatters(b.state.bootstrap) || shownPeople.entries.length > 0) && <Disclosure title="People to call" detail="On Help and the contraction call sheet"
      startOpen={!!open || shownPeople.entries.length > 0}>
      <PeopleToCall people={shownPeople} roles={roles} change={changePeople} whoSees={whoSees} />
    </Disclosure>}
    {/* Before #905's API, or a draft typed on an older build that hasn't been saved yet. */}
    {on && (!people || !!edits.doctor) && (herDoctorMatters(b.state.bootstrap) || !!saved?.doctor) && <Disclosure title={herDoctorHeading(b.state.bootstrap)} detail="Adds a call button on Help" startOpen={open === "doctor" || !!saved?.doctor}>
      <Copy kind="small" tone="muted">{`Adds a call button on Help. ${whoSees}`}</Copy>
      <Field label="Doctor’s name" value={doctor.name} maxLength={120} onChange={type("doctor", "name")} />
      <Field label={afterHours ? "Office phone" : "Doctor’s phone"} purpose="phone" value={doctor.phone} maxLength={40} onChange={type("doctor", "phone")} />
      {afterHours && <Field label="After-hours or emergency phone (optional)" purpose="phone" value={doctor.after_hours_phone} maxLength={40} onChange={type("doctor", "after_hours_phone")} />}
    </Disclosure>}
    {on && (!people || !!edits.delivery) && (deliveryMatters(b.state.bootstrap, today) || !!saved?.delivery) && <Disclosure title="Where you plan to deliver" detail="Adds a call button on Help and the contraction timer" startOpen={open === "delivery" || !!saved?.delivery}>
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

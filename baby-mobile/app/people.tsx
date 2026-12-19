import { useEffect, useRef, useState } from "react";
import { useSaveBeforeReload } from "../lib/offline-account";
import { View, useWindowDimensions } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { useBaby } from "@/lib/context";
import { contactDestination, contactProblem, contactRoute, contactsShared, deliveryMatters, doctorDestination, doctorDraftHere, draftHere, mayHold, mergedPeople, peopleDestination, peopleProblem, peopleToSend, purgeEndedFamilies, samePeople, savedPeople, withCareContacts, withDoctorDrafts, withPeopleDraft, doctorFrom, type DoctorDraft, type DoctorEdit, type DoctorField, type PeopleDraft } from "../lib/contacts";
import { accessConfirmed } from "../lib/family-access";
import { ApiError, ContactsChanged } from "../lib/api";
import { messageFor, type CareContactsState, type Child, type People, type PersonRole } from "@/lib/models";
import { withSavedChild } from "../lib/child-today";
import { sameSpace } from "../lib/child-setup";
import { babyLabel, canChangeBaby, rowFence } from "../lib/spaces";
import { profileToday } from "../lib/timing";
import { Button, Card, Copy, Field, Notice, Screen, useToast } from "@/components/ui";
import { PeopleToCall } from "../components/people-to-call";

const doctorWords: Record<DoctorField, string> = { name: "doctor’s name", phone: "office phone", after_hours_phone: "after-hours phone" };
const savedField = (child: Child, field: DoctorField) => child.details?.doctor?.[field] ?? "";
const shownField = (child: Child, edit: DoctorEdit | undefined, field: DoctorField) => edit?.[field]?.value ?? savedField(child, field);
/** A box she typed in that another phone has changed since she started: its newer value, until she picks one. */
const clashOf = (child: Child, edit: DoctorEdit | undefined, field: DoctorField) => {
  const mine = edit?.[field], theirs = savedField(child, field);
  return mine && mine.over !== theirs && mine.value.trim() !== theirs ? theirs : null;
};
const clashed = (child: Child, edit: DoctorEdit | undefined) => (["name", "phone", "after_hours_phone"] as const).some((field) => clashOf(child, edit, field) !== null);
const doctorShown = (child: Child, edit: DoctorEdit | undefined) =>
  doctorFrom(shownField(child, edit, "name"), shownField(child, edit, "phone"), shownField(child, edit, "after_hours_phone"), !!savedField(child, "after_hours_phone"));
const withoutKey = <T,>(record: Record<string, T>, key: string) => Object.fromEntries(Object.entries(record).filter(([one]) => one !== key));
/**
 * A save's answer goes over the baby this phone holds only while that's the same baby, in the same space and generation it
 * was sent for, and only if it's newer. A refresh that landed first with a later revision (the other parent saved after
 * her) stays.
 */
const answerFits = (held: Child | undefined, sent: Child, result: Child) =>
  !!held && held.space_id === sent.space_id && held.generation === sent.generation && result.revision > held.revision;

/**
 * Everyone she'd call, in one place, opened from Help's Edit and from Settings: each baby's doctor at the top, as a card
 * like the people's, kept on the baby (`details.doctor`) so caregivers, the fever alert and the doctor summary have it too,
 * then the list Help and the contraction call sheet read. Opened for one baby's doctor (`doctor`), that card comes first.
 */
export default function PeopleScreen() {
  const b = useBaby(), toast = useToast(), generation = b.state.bootstrap!.generation,
    { doctor: forDoctor } = useLocalSearchParams<{ doctor?: string }>(),
    // Only babies she can change; a caregiver doesn't get the boxes, as on the baby's profile.
    babies = b.state.bootstrap!.children.filter((child) => canChangeBaby(b.state.bootstrap, child)),
    [doctorDrafts, setDoctorDrafts] = useState<Record<string, DoctorDraft>>(() => withDoctorDrafts(b.state, b.state.doctorDrafts, generation).doctorDrafts ?? {}),
    [restoredDoctors, setRestoredDoctors] = useState<Set<string>>(() => new Set(Object.keys(doctorDrafts))),
    liveDoctor = (child: Child): DoctorEdit | undefined => {
      const draft = doctorDrafts[child.id];
      return doctorDraftHere(draft, child, b.state.bootstrap) ? draft.edits : undefined;
    },
    // The people to call as she's changing them, with the record and list she started from (lib/contacts.ts). One started
    // for a record she no longer saves to holds someone else's list: it isn't shown, and the next write drops it.
    people = savedPeople(b.state.bootstrap),
    // One for a family she's still a parent of is held even while it isn't where she saves (a 069 revert), unshown.
    [peopleDraft, setPeopleDraft] = useState<PeopleDraft | null>(() => withPeopleDraft(b.state, b.state.peopleDraft ?? null, generation).peopleDraft ?? null),
    livePeople = draftHere(peopleDraft, b.state.bootstrap) ? peopleDraft : null,
    [busy, setBusy] = useState(false),
    working = useRef(false);
  const shared = contactsShared(b.state.bootstrap),
    problem = (livePeople && peopleProblem(livePeople.people, livePeople.base))
      || babies.map((child) => {
        const edit = liveDoctor(child);
        return edit && (clashed(child, edit)
          ? `${babyLabel(child, b.state.bootstrap)}’s doctor changed on another phone. Choose which to keep, then save.`
          : contactProblem(shownField(child, edit, "name"), shownField(child, edit, "phone"), shownField(child, edit, "after_hours_phone")));
      }).find(Boolean) || "",
    shownPeople = livePeople?.people ?? people,
    roles = Object.fromEntries((people?.entries ?? []).flatMap((one) => one.role ? [[one.id, one.role]] : [])) as Record<string, PersonRole>,
    // Who else sees these, said the way this API keeps them.
    whoSees = shared ? "The other parents in your family see it too. Caregivers don’t, and it isn’t sent to AI." : "It stays yours, and isn’t shared with family or sent to AI.";
  // Anything this phone still holds of a family she's no longer an active parent of goes now, whatever she does next.
  useEffect(() => void b.commit(purgeEndedFamilies).catch(() => undefined), []);
  const latestPeople = useRef(peopleDraft);
  latestPeople.current = peopleDraft;
  const latestDoctors = useRef(doctorDrafts);
  latestDoctors.current = doctorDrafts;
  // Always, even once saved and leaving: a save clears them first, and a change made while the last request was out stays.
  const saveDrafts = () => b.commit((s) => withDoctorDrafts(withPeopleDraft(s, latestPeople.current, generation), latestDoctors.current, generation)),
    keepDrafts = () => void saveDrafts().catch(() => undefined);
  // A reload of Clerk under an offline account closes this page: what's inside the pause above is saved first.
  useSaveBeforeReload(saveDrafts);
  useEffect(() => {
    const timer = setTimeout(keepDrafts, 400);
    return () => clearTimeout(timer);
  }, [peopleDraft, doctorDrafts]);
  useEffect(() => () => keepDrafts(), []);
  /** Her first change fixes the record it's for and the list it started from. */
  const changePeople = (edit: (list: People) => People) => {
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
  /** Her first keystroke in a box fixes the saved value she's typing over, stamped with the baby's space. */
  const typeDoctor = (child: Child, field: DoctorField) => (value: string) => {
    setDoctorDrafts((current) => {
      const live = b.latest().bootstrap,
        existing = current[child.id],
        edit = existing && doctorDraftHere(existing, child, live) ? existing.edits : {},
        over = edit[field]?.over ?? savedField(child, field);
      if (value === over && savedField(child, field) === over) {
        const { [field]: _, ...rest } = edit;
        return Object.keys(rest).length
          ? { ...current, [child.id]: { generation, ...doctorDestination(child, live), edits: rest } }
          : withoutKey(current, child.id);
      }
      return { ...current, [child.id]: { generation, ...doctorDestination(child, live), edits: { ...edit, [field]: { value, over } } } };
    });
  };
  /** Both phones changed this box: keep hers (now over the newer value), or take theirs and drop her edit of it. */
  const settleClash = (child: Child, field: DoctorField, keepMine: boolean) => {
    setDoctorDrafts((current) => {
      const live = b.latest().bootstrap, existing = current[child.id];
      if (!existing || !doctorDraftHere(existing, child, live) || !existing.edits[field]) return current;
      if (keepMine) {
        return { ...current, [child.id]: { ...existing, edits: { ...existing.edits, [field]: { value: existing.edits[field]!.value, over: savedField(child, field) } } } };
      }
      const { [field]: _, ...rest } = existing.edits;
      return Object.keys(rest).length ? { ...current, [child.id]: { ...existing, edits: rest } } : withoutKey(current, child.id);
    });
  };
  /** Drop a restored doctor draft for one baby and clear it from storage. */
  const discardDoctor = (id: string) => {
    const next = withoutKey(latestDoctors.current, id);
    latestDoctors.current = next;
    setDoctorDrafts(next);
    setRestoredDoctors((prev) => { const copy = new Set(prev); copy.delete(id); return copy; });
    void b.commit((s) => withDoctorDrafts(s, next, generation)).catch(() => undefined);
  };
  /**
   * Each baby's doctor she changed, through the baby's own update (only `details.doctor`, against the revision this phone
   * holds): the boxes she typed in, over the newest saved values for the rest. What she tells her is returned, or "" once
   * they're saved. A box both phones changed is never sent until she's chosen; a profile changed elsewhere is read again.
   */
  async function saveDoctors() {
    // Said once every baby's doctor has had its turn, so one baby's note never stops another's save.
    const notes: string[] = [];
    for (const [id, draft] of Object.entries(latestDoctors.current)) {
      const live = b.latest().bootstrap, child = live?.children.find((one) => one.id === id);
      if (!child || !doctorDraftHere(draft, child, live)) {
        // Keep a family draft untouched while access is unconfirmed; prune stale personal or confirmed-lost drafts.
        if (draft.space_id !== null && !accessConfirmed(live)) continue;
        latestDoctors.current = withoutKey(latestDoctors.current, id);
        setDoctorDrafts((current) => withoutKey(current, id));
        await b.commit((s) => withDoctorDrafts(s, latestDoctors.current, generation)).catch(() => undefined);
        continue;
      }
      const edit = draft.edits;
      if (clashed(child, edit)) return `${babyLabel(child, b.state.bootstrap)}’s doctor changed on another phone. Choose which to keep, then save.`;
      const doctor = doctorShown(child, edit);
      if (JSON.stringify(doctor) !== JSON.stringify(doctorShown(child, undefined))) {
        try {
          const result = await b.api.child({ id, details: { doctor }, revision: child.revision }, rowFence(child, generation)),
            // An API from before #893 keeps the rest and drops the after-hours number: it stays in its box, as she typed it,
            // over what's saved now, and she's told. Never lost without a word.
            dropped = !!doctor?.after_hours_phone && !result.details?.doctor?.after_hours_phone,
            kept: DoctorDraft = { ...draft, edits: { after_hours_phone: { value: edit.after_hours_phone?.value ?? doctor!.after_hours_phone!, over: "" } } },
            rest = (drafts: Record<string, DoctorDraft>) => dropped ? { ...drafts, [id]: kept } : withoutKey(drafts, id);
          await b.commit((s) => {
            const updated = sameSpace(s, generation) && answerFits(s.bootstrap!.children.find((one) => one.id === id), child, result)
              ? { ...s, bootstrap: withSavedChild(s.bootstrap!, result) } : s;
            return withDoctorDrafts(updated, rest(latestDoctors.current), generation);
          });
          // Only once the phone has kept the saved doctor, so a failed write leaves her typing to try again.
          latestDoctors.current = rest(latestDoctors.current);
          setDoctorDrafts(rest);
          if (dropped) notes.push(doctor!.name || doctor!.phone
            ? `${babyLabel(child, b.state.bootstrap)}’s doctor is saved, but not the after-hours number: Håfa needs an update before it can keep one. It’s still in its box.`
            : `${babyLabel(child, b.state.bootstrap)}’s after-hours number isn’t saved: Håfa needs an update before it can keep one. It’s still in its box.`);
        } catch (e) {
          if (e instanceof ApiError && (e.status === 409 || e.status === 404)) {
            // Save stays held until the newest copy is in, so a second tap can't go against the revision just turned down.
            try {
              await b.refresh();
            } catch {
              return `${babyLabel(child, b.state.bootstrap)}’s profile changed on another phone, and the newest copy couldn’t load. Your typing is kept. Try Save again in a moment.`;
            }
            return `${babyLabel(child, b.state.bootstrap)}’s profile just changed on another phone. Check their doctor, then save again.`;
          }
          return `${babyLabel(child, b.state.bootstrap)}’s doctor isn’t saved yet. ${messageFor(e)}`;
        }
      } else {
        latestDoctors.current = withoutKey(latestDoctors.current, id);
        setDoctorDrafts((current) => withoutKey(current, id));
        await b.commit((s) => withDoctorDrafts(s, latestDoctors.current, generation)).catch(() => undefined);
      }
    }
    return notes.join(" ");
  }
  /** What's wrong with Save, in a toast, so nothing appears over the boxes or pushes Save down (UI-07, #1009). */
  const fail = (message: string) => { if (message) toast(message); };
  async function save() {
    if (working.current) return;
    if (problem) return fail(problem);
    working.current = true;
    setBusy(true);
    try {
      const changed = (!!livePeople && !samePeople(livePeople.base, livePeople.people)) || babies.some((child) => !!liveDoctor(child)),
        listed = await savePeople() || await saveDoctors();
      if (listed) return fail(listed);
      if (changed) toast("People to call are saved.");
      router.back();
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  /** The newer value another phone saved, beside hers, and which to keep. Nothing's sent until she picks. */
  const doctorClash = (child: Child, field: DoctorField) => {
    const edit = liveDoctor(child), theirs = clashOf(child, edit, field), who = `${babyLabel(child, b.state.bootstrap)}’s ${doctorWords[field]}`;
    if (theirs === null) return null;
    return <View style={{ gap: 8 }}>
      <Notice>{`Changed on another phone to ${theirs || "nothing"}. Yours is ${shownField(child, edit, field) || "empty"}. Which should stay?`}</Notice>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <Button secondary title="Keep mine" accessibilityLabel={`Keep your ${who}`} disabled={busy} onPress={() => settleClash(child, field, true)} />
        <Button secondary title="Use theirs" accessibilityLabel={`Use the newer ${who}`} disabled={busy} onPress={() => settleClash(child, field, false)} />
      </View>
    </View>;
  };
  // One card per baby, at the top of the list, in place of a form of its own at the bottom (#909 Q7).
  const babyDoctors = babies.length > 0 && <View style={{ gap: 12 }}>
    {/* The baby it was opened for first, then the rest in their usual order. */}
    {[...babies.filter((child) => child.id === forDoctor), ...babies.filter((child) => child.id !== forDoctor)].map((child) => <Card key={child.id} tone="soft">
      <Copy kind="label">{`${babyLabel(child, b.state.bootstrap)}’s doctor`}</Copy>
      <Copy kind="small" tone="muted">{`Kept with ${babyLabel(child, b.state.bootstrap)}, so anyone helping sees it on Help, and the fever alert calls it.`}</Copy>
      {/* Still while it saves, so nothing typed then is lost. */}
      <Field label="Doctor’s name" capitalize="words" value={shownField(child, liveDoctor(child), "name")} maxLength={120} autoFocus={forDoctor === child.id} disabled={busy} onChange={typeDoctor(child, "name")} />
      {doctorClash(child, "name")}
      <Field label="Office phone" purpose="phone" value={shownField(child, liveDoctor(child), "phone")} maxLength={40} disabled={busy} onChange={typeDoctor(child, "phone")} />
      {doctorClash(child, "phone")}
      {/* The fever alert calls this one first (#893). */}
      <Field label="After hours or emergency (optional)" purpose="phone" value={shownField(child, liveDoctor(child), "after_hours_phone")} maxLength={40} disabled={busy} onChange={typeDoctor(child, "after_hours_phone")} />
      {doctorClash(child, "after_hours_phone")}
      {restoredDoctors.has(child.id) && !!liveDoctor(child) && (
        <Button variant="ghost" title="Discard changes" accessibilityLabel={`Discard changes to ${babyLabel(child, b.state.bootstrap)}’s doctor`} disabled={busy} onPress={() => discardDoctor(child.id)} />
      )}
    </Card>)}
  </View>;
  const { fontScale } = useWindowDimensions(), action = (shownPeople || babies.length > 0) && <Button title="Save" size="lg" busy={busy} onPress={() => void save()} />;
  // Docked, in reach of a thumb. At large text it would take half the screen, so it goes at the end.
  return <Screen title="People to call" back footerBelow footer={fontScale < 1.5 ? action : undefined}>
    {babyDoctors}
    {/* The contraction call sheet and where she'll deliver only matter until the baby's here, and again in a next pregnancy. */}
    {shownPeople ? <PeopleToCall people={shownPeople} roles={roles} change={changePeople} whoSees={whoSees}
      callSheet={deliveryMatters(b.state.bootstrap, profileToday(new Date(), b.state.bootstrap!.profile.timezone))} />
      : <Notice>The people to call can’t be changed right now. Help still shows the numbers saved before.</Notice>}
    {fontScale >= 1.5 && action}
  </Screen>;
}

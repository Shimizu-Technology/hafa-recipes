import { useEffect, useRef, useState } from "react";
import { View, useWindowDimensions } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { useBaby } from "@/lib/context";
import { contactDestination, contactFrom, contactProblem, contactRoute, contactsShared, draftHere, mayHold, mergedPeople, peopleDestination, peopleProblem, peopleToSend, purgeEndedFamilies, samePeople, savedPeople, withCareContacts, withPeopleDraft, type PeopleDraft } from "../lib/contacts";
import { ApiError, ContactsChanged } from "../lib/api";
import { messageFor, type CareContactsState, type Child, type People, type PersonRole } from "@/lib/models";
import { sameSpace } from "../lib/child-setup";
import { babyLabel, canChangeBaby, rowFence } from "../lib/spaces";
import { Button, Card, Copy, Field, Notice, Screen, useToast } from "@/components/ui";
import { PeopleToCall } from "../components/people-to-call";

type TypedDoctor = { name: string; phone: string };
/** What a baby's doctor shows: what she typed, or what's saved on the baby. */
const shownDoctor = (child: Child, typed: Record<string, TypedDoctor>) =>
  typed[child.id] ?? { name: child.details?.doctor?.name ?? "", phone: child.details?.doctor?.phone ?? "" };

/**
 * Everyone she'd call, in one place, opened from Help's Edit and from Settings: the list Help and the contraction call
 * sheet read, and each baby's doctor, kept on the baby (`details.doctor`) so caregivers, the fever alert and the doctor
 * summary have it too. Opened for one baby's doctor (`doctor`), that comes first.
 */
export default function PeopleScreen() {
  const b = useBaby(), toast = useToast(), generation = b.state.bootstrap!.generation,
    { doctor: forDoctor } = useLocalSearchParams<{ doctor?: string }>(),
    // Only babies she can change; a caregiver doesn't get the boxes, as on the baby's profile.
    babies = b.state.bootstrap!.children.filter((child) => canChangeBaby(b.state.bootstrap, child)),
    [doctors, setDoctors] = useState<Record<string, TypedDoctor>>({}),
    // The people to call as she's changing them, with the record and list she started from (lib/contacts.ts). One started
    // for a record she no longer saves to holds someone else's list: it isn't shown, and the next write drops it.
    people = savedPeople(b.state.bootstrap),
    // One for a family she's still a parent of is held even while it isn't where she saves (a 069 revert), unshown.
    [peopleDraft, setPeopleDraft] = useState<PeopleDraft | null>(() => withPeopleDraft(b.state, b.state.peopleDraft ?? null, generation).peopleDraft ?? null),
    livePeople = draftHere(peopleDraft, b.state.bootstrap) ? peopleDraft : null,
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    working = useRef(false);
  const shared = contactsShared(b.state.bootstrap),
    problem = (livePeople && peopleProblem(livePeople.people, livePeople.base))
      || babies.map((child) => doctors[child.id] && contactProblem(doctors[child.id].name, doctors[child.id].phone)).find(Boolean) || "",
    shownPeople = livePeople?.people ?? people,
    roles = Object.fromEntries((people?.entries ?? []).flatMap((one) => one.role ? [[one.id, one.role]] : [])) as Record<string, PersonRole>,
    // Who else sees these, said the way this API keeps them.
    whoSees = shared ? "The other parents in your family see it too. Caregivers don’t, and it isn’t sent to AI." : "It stays yours, and isn’t shared with family or sent to AI.";
  // Anything this phone still holds of a family she's no longer an active parent of goes now, whatever she does next.
  useEffect(() => void b.commit(purgeEndedFamilies).catch(() => undefined), []);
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
  const latestDoctors = useRef(doctors);
  latestDoctors.current = doctors;
  const typeDoctor = (child: Child, field: keyof TypedDoctor) => (value: string) => {
    setError("");
    setDoctors((current) => ({ ...current, [child.id]: { ...shownDoctor(child, current), [field]: value } }));
  };
  /**
   * Each baby's doctor she changed, through the baby's own update (only `details.doctor`, against the revision this phone
   * holds). What she tells her is returned, or "" once they're saved. A profile changed elsewhere is read again first.
   */
  async function saveDoctors() {
    for (const [id, typed] of Object.entries(latestDoctors.current)) {
      const child = b.latest().bootstrap?.children.find((one) => one.id === id), doctor = contactFrom(typed.name, typed.phone);
      if (!child) return "That baby’s profile isn’t on this phone now, so their doctor wasn’t saved.";
      if (JSON.stringify(doctor) !== JSON.stringify(contactFrom(child.details?.doctor?.name ?? "", child.details?.doctor?.phone ?? ""))) {
        try {
          const result = await b.api.child({ id, details: { doctor }, revision: child.revision }, rowFence(child, generation));
          await b.commit((s) => sameSpace(s, generation) ? { ...s, bootstrap: { ...s.bootstrap!, children: s.bootstrap!.children.map((one) => one.id === id ? result : one) } } : s);
        } catch (e) {
          if (e instanceof ApiError && (e.status === 409 || e.status === 404)) {
            void Promise.resolve(b.refresh()).catch(() => undefined);
            return `${babyLabel(child, b.state.bootstrap)}’s profile just changed on another phone. Check their doctor, then save again.`;
          }
          return `${babyLabel(child, b.state.bootstrap)}’s doctor isn’t saved yet. ${messageFor(e)}`;
        }
      }
      latestDoctors.current = Object.fromEntries(Object.entries(latestDoctors.current).filter(([key]) => key !== id));
      setDoctors((current) => Object.fromEntries(Object.entries(current).filter(([key]) => key !== id)));
    }
    return "";
  }
  async function save() {
    if (working.current) return;
    if (problem) return setError(problem);
    working.current = true;
    setBusy(true);
    setError("");
    try {
      const changed = (!!livePeople && !samePeople(livePeople.base, livePeople.people)) || Object.keys(latestDoctors.current).length > 0,
        listed = await savePeople() || await saveDoctors();
      if (listed) return setError(listed);
      if (changed) toast("People to call are saved.");
      router.back();
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  const babyDoctors = babies.length > 0 && <View style={{ gap: 12 }}>
    <Copy kind="label">Baby’s doctor</Copy>
    <Copy kind="small" tone="muted">Kept with the baby, so anyone helping with them sees it on Help, and the fever alert calls it.</Copy>
    {babies.map((child) => <Card key={child.id} tone="soft">
      <Copy kind="label">{`${babyLabel(child, b.state.bootstrap)}’s doctor`}</Copy>
      <Field label="Doctor’s name" capitalize="words" value={shownDoctor(child, doctors).name} maxLength={120} autoFocus={forDoctor === child.id} onChange={typeDoctor(child, "name")} />
      <Field label="Office phone" purpose="phone" value={shownDoctor(child, doctors).phone} maxLength={40} onChange={typeDoctor(child, "phone")} />
    </Card>)}
  </View>;
  const { fontScale } = useWindowDimensions(), action = (shownPeople || babies.length > 0) && <View style={{ gap: 8 }}>
    {!!error && <Notice error>{error}</Notice>}
    <Button title="Save" size="lg" busy={busy} onPress={() => void save()} />
  </View>;
  // Docked, in reach of a thumb. At large text it would take half the screen, so it goes at the end.
  return <Screen title="People to call" back footer={fontScale < 1.5 ? action : undefined}>
    {!!forDoctor && babyDoctors}
    {shownPeople ? <PeopleToCall people={shownPeople} roles={roles} change={changePeople} whoSees={whoSees} />
      : <Notice>The people to call can’t be changed right now. Help still shows the numbers saved before.</Notice>}
    {!forDoctor && babyDoctors}
    {fontScale >= 1.5 && action}
  </Screen>;
}

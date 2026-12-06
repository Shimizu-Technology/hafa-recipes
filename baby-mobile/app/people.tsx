import { useEffect, useRef, useState } from "react";
import { View, useWindowDimensions } from "react-native";
import { router } from "expo-router";
import { useBaby } from "@/lib/context";
import { contactDestination, contactRoute, contactsShared, draftHere, mayHold, mergedPeople, peopleDestination, peopleProblem, peopleToSend, purgeEndedFamilies, samePeople, savedPeople, withCareContacts, withPeopleDraft, type PeopleDraft } from "../lib/contacts";
import { ContactsChanged } from "../lib/api";
import type { CareContactsState, People, PersonRole } from "@/lib/models";
import { Button, Copy, Notice, Screen, useToast } from "@/components/ui";
import { PeopleToCall } from "../components/people-to-call";

/** The one list of people to call, opened from Help's Edit and from Settings. Help and the contraction call sheet read it. */
export default function PeopleScreen() {
  const b = useBaby(), toast = useToast(), generation = b.state.bootstrap!.generation,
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
    problem = (livePeople && peopleProblem(livePeople.people, livePeople.base)) || "",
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
  async function save() {
    if (working.current) return;
    if (problem) return setError(problem);
    working.current = true;
    setBusy(true);
    setError("");
    try {
      const changed = !!livePeople && !samePeople(livePeople.base, livePeople.people), listed = await savePeople();
      if (listed) return setError(listed);
      if (changed) toast("People to call are saved.");
      router.back();
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  const { fontScale } = useWindowDimensions(), action = shownPeople && <View style={{ gap: 8 }}>
    {!!error && <Notice error>{error}</Notice>}
    <Button title="Save" size="lg" busy={busy} onPress={() => void save()} />
  </View>;
  // Docked, in reach of a thumb. At large text it would take half the screen, so it goes at the end.
  return <Screen title="People to call" back footer={fontScale < 1.5 ? action : undefined}>
    {shownPeople ? <PeopleToCall people={shownPeople} roles={roles} change={changePeople} whoSees={whoSees} />
      : <Notice>The people to call can’t be changed right now. Help still shows the numbers saved before.</Notice>}
    {fontScale >= 1.5 && action}
  </Screen>;
}

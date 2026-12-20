import { birthLengthUnit, birthWeightOptions, lengthOptions } from "../lib/birth";
import type { LengthUnit } from "../lib/units";
import { useEffect, useRef, useState } from "react";
import { useSaveBeforeReload } from "../lib/offline-account";
import { Alert, View, useWindowDimensions, type HostInstance, type ScrollView } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import * as Crypto from "expo-crypto";
import { useBaby } from "@/lib/context";
import { ApiError, rosterRefusal } from "@/lib/api";
import { canAddBaby, canChangeBaby, rowFence, spaceFence, spaceForChild } from "../lib/spaces";
import { messageFor, type Child, type ChildEdits, type ChildField, type ChildRosterReview } from "@/lib/models";
import { mergeChildToday, sharedToday } from "../lib/child-today";
import { dayKey, dayRange } from "@/lib/tracker";
import { olderChild } from "../lib/child-home";
import { birthEntries } from "../lib/growth-chart";
import { birthMeasureLines, bothUnits } from "../lib/care-format";
import { useTodayCare } from "@/lib/today-care";
import { profileToday } from "@/lib/timing";
import {
  changesAnything, changeUnit, childWrite, chooseDue, dueSaid, formFor, measureProblem, noEdits, progressProblem, sameSpace, saveProblem, shownForm,
  startingUnit, touch, typeProgress, withChildDraft, withoutRetired, babyDetailLine, type ChildForm,
} from "@/lib/child-setup";
import { familyTarget, heldReview, lookAlikes, readRoster, type FamilyRoster } from "../lib/child-roster";
import { UsualBottle } from "@/components/usual-bottle";
import { Button, Chips, Copy, Field, Notice, Row, Screen, useToast } from "@/components/ui";
import { DateField } from "@/components/date-field";
import { TimeField } from "@/components/time-field";
import { ExpectingProfile } from "@/components/expecting-ask";
import { Disclosure } from "@/components/disclosure";
import { StageOptions } from "@/components/stage-options";
import { BabyOverview } from "@/components/baby-overview";

// The account outlives the editor. A retry after navigating away must also
// wait for the conflict's older profile list to finish merging.
const conflictRefresh = new WeakMap<object, Promise<boolean>>();

function Pair({ children }: { children: React.ReactNode }) {
  const { fontScale } = useWindowDimensions();
  return <View style={{ flexDirection: fontScale >= 1.3 ? "column" : "row", gap: 12 }}>{children}</View>;
}
/** Typing one box of a weight starts from what the others show. */
const typedWeight = (form: ChildForm) => ({ lb: form.lb, oz: form.oz, kg: form.kg, g: form.g });
const Half = ({ children }: { children: React.ReactNode }) => <View style={{ flex: 1, flexBasis: "auto" }}>{children}</View>;
/**
 * Opened from a row on the baby's page (`field`), Edit details lands on that field once, as it's first drawn, before
 * she has touched anything: a new page arriving where she asked, never the page moving under her. A field already in
 * view stays where it is.
 */
function Landing({ on, done, stopped, scroller, ready = true, children }: { on: boolean; done: React.RefObject<boolean>; stopped: React.RefObject<boolean>; scroller: React.RefObject<ScrollView | null>; ready?: boolean; children: React.ReactNode }) {
  const box = useRef<View>(null), { height } = useWindowDimensions();
  // Fields still to appear above (the birth boxes wait for Growth) would move it after it lands, so it waits for them.
  useEffect(() => { if (on && ready) arrive(); }, [on, ready]); // eslint-disable-line react-hooks/exhaustive-deps
  function arrive() {
    if (done.current || stopped.current || !ready) return;
    // `getInnerViewRef` is ScrollView's own (its JS has it; its types don't yet): the content the field sits in.
    const target = box.current, page = scroller.current,
      content = (page as { getInnerViewRef?: () => HostInstance | null } | null)?.getInnerViewRef?.();
    if (!target || !page || !content) return;
    done.current = true;
    target.measureLayout(content, (_x, y, _width, tall) => {
      if (!stopped.current && box.current === target && scroller.current === page && y + tall > height - 200) {
        page.scrollTo({ y: Math.max(0, y - 120), animated: false });
      }
    });
  }
  return <View ref={box} onLayout={on ? arrive : undefined}>{children}</View>;
}
type AtBirthTaken = { weight: boolean; length: boolean; settled: boolean };
/**
 * The Growth entries from the birth day, in place of the boxes they fill. The birth screen saves its measurements both
 * here and as the first Growth entry (#978); once that entry has one, it's the one place to change it, so the two can't differ.
 */
function AtBirth({ child, children }: { child: Child; children: (taken: AtBirthTaken) => React.ReactNode }) {
  const b = useBaby(), timeZone = b.state.bootstrap!.profile.timezone, day = child.birth_date ? dayRange(child.birth_date, timeZone) : null,
    care = useTodayCare({ kinds: ["growth"], child: child.id, occurred_from: day?.from, occurred_to: day?.to, poll: false, skip: !day }),
    entries = day ? birthEntries(care.all, child, timeZone) : [],
    // Until the first read answers, the boxes wait rather than show and then go. With no signal, they show.
    settled = !day || care.read || !!care.error,
    has = (measure: "weight" | "length") => !settled || entries.some((entry) => typeof entry.data[measure] === "number");
  return <>
    {/* One line a measure in both systems, every line shown, so none is cut at large text. */}
    {entries.map((entry) => <Row key={entry.id} numericTitle wrap title={birthMeasureLines(entry.data, b.units).join("\n")} detail="At birth, in Growth" icon="trending-up-outline"
      onPress={() => router.push({ pathname: "/record/[id]", params: { id: entry.id } })} />)}
    {children({ weight: has("weight"), length: has("length"), settled })}
  </>;
}

/**
 * A saved baby opens on their overview (D7). The form is Edit details (`edit=1`), a new baby, a stage chosen on Today, and a
 * parent's baby with no date yet, which has nothing to show but its setup. A switch to a sibling draws their page afresh.
 */
export default function ChildScreen() {
  const { id, stage, edit } = useLocalSearchParams<{ id?: string; stage?: string; edit?: string }>(), b = useBaby(),
    child = b.state.bootstrap!.children.find((one) => one.id === id),
    setup = !!child && !child.birth_date && !child.due_date && canChangeBaby(b.state.bootstrap, child);
  return child && !edit && !stage && !setup ? <BabyOverview key={child.id} child={child} /> : <ChildEditor />;
}

function ChildEditor() {
  const { id, stage: param, field: landing } = useLocalSearchParams<{ id?: string; stage?: string; field?: string }>(),
    b = useBaby(),
    toast = useToast(),
    today = profileToday(new Date(), b.state.bootstrap!.profile.timezone),
    [generation] = useState(b.state.bootstrap!.generation),
    child = b.state.bootstrap!.children.find((c) => c.id === id),
    [spaceGeneration] = useState(() => child?.generation ?? b.state.bootstrap?.spaces?.find((space) => space.id === child?.space_id)?.generation),
    // The route says what this is. A profile that's gone stays that profile, and never becomes a new one.
    slot = id ?? "new",
    removed = !!id && !child,
    asked = param === "born" ? "here" : param === "expecting" || param === "here" ? param : null,
    [restored] = useState(() => {
      const saved = b.state.childDrafts?.[slot];
      // Without the baby's doctor boxes an older build had: never sent from here (withoutRetired).
      return saved?.generation === generation && Array.isArray(saved.touched) ? withoutRetired(saved) : undefined;
    }),
    [creationId, setCreationId] = useState(() => restored?.creation_id ?? Crypto.randomUUID()),
    // A create that already went out may be a retry of a previous build's suggested date.
    suggestBirthToday = !!id || param === "here" || (!!restored?.attempted && creationId === restored.creation_id),
    [edits, setEdits] = useState<ChildEdits>(() => {
      // Today's choice is hers: she tapped it there.
      const start = restored ?? noEdits(formFor(child, null, today, startingUnit(b.records, b.units)));
      return asked && !(start.touched.includes("stage") && start.form.stage === asked) ? touch(start, "stage", (form) => ({ ...form, stage: asked })) : start;
    }),
    form = shownForm(child, edits, today, suggestBirthToday),
    [kept, setKept] = useState(!!restored),
    [fromEarlier, setFromEarlier] = useState(!!restored),
    // A new family baby: the list she confirmed it against (kept with the draft), and the list she's looking at now.
    target = child ? undefined : familyTarget(b.state),
    [review, setReview] = useState<ChildRosterReview | undefined>(() => restored?.form.stage === form.stage ? restored?.roster : undefined),
    [roster, setRoster] = useState<FamilyRoster | null>(null),
    [conflict, setConflict] = useState<{ target: NonNullable<ReturnType<typeof familyTarget>>; merged: boolean }>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    working = useRef(false),
    finished = useRef(false),
    failed = useRef(!!restored),
    // A choice made on Today alone isn't worth keeping if she just backs out. One tapped here is, on a saved profile.
    stageFromToday = useRef(!!asked),
    scroller = useRef<ScrollView>(null),
    // The editor owns the request so it survives remounts within the form.
    landingDone = useRef(false),
    // Once she starts typing, a landing still waiting (on the birth-day read) never moves the page under her.
    landingStopped = useRef(false),
    expecting = form.stage === "expecting", here = form.stage === "here",
    older = olderChild({ birth_date: form.birth || child?.birth_date }, today),
    birthdayFirst = !child && param !== "here",
    feedingLabel = older ? "Feeding as a newborn" : "How are you feeding",
    startBottleOpen = landing === "bottle" && here && !!child && !landingDone.current,
    details = child?.details ?? {},
    birthDetailsTouched = edits.touched.some((field) => ["birthTime", "weight", "length", "weeksAtBirth", "feeding"].includes(field)),
    hasMore = !!(form.birthTime || details.weight_at_birth_g || details.length_at_birth_cm || details.weeks_at_birth || details.feeding) || birthDetailsTouched;
  /** Anything she does clears the last problem, which no longer applies. */
  const edit = (field: ChildField, change: (current: ChildForm) => ChildForm) => {
    setError("");
    landingStopped.current = true;
    // She confirmed a different baby by its name and dates: changing those asks her to check the family again.
    if (["stage", "name", "birth", "due"].includes(field)) keepReview(undefined);
    setEdits((current) => touch(current, field, change));
  };
  const latest = useRef({ b, edits, creationId, review });
  latest.current = { b, edits, creationId, review };
  function keepReview(next: ChildRosterReview | undefined) {
    setReview(next);
    latest.current = { ...latest.current, review: next };
  }
  /** `strict`: a failed write is the caller's (a reload of Clerk stops for it). Otherwise the next change tries again. */
  async function keepDraft(strict = false) {
    const now = latest.current,
      wanted = failed.current || now.edits.touched.some((field) => field !== "stage" || (!!id && !stageFromToday.current));
    if (finished.current || (!wanted && !now.b.state.childDrafts?.[slot])) return;
    const write = now.b.commit((s) => withChildDraft(s, slot, wanted ? { ...now.edits, creation_id: now.creationId, generation, space_generation: spaceGeneration,
      ...(now.review ? { roster: now.review } : {}) } : null, generation));
    await (strict ? write : write.catch(() => undefined));
  }
  useSaveBeforeReload(() => keepDraft(true));
  useEffect(() => {
    const timer = setTimeout(() => void keepDraft(), 400);
    return () => clearTimeout(timer);
  }, [edits]);
  useEffect(() => () => void keepDraft(), []);
  useEffect(() => {
    if (startBottleOpen) landingDone.current = true;
  }, [startBottleOpen]);
  // The problem shows next to Save, which is often at the fold, and the family's babies under it. Keep them on screen.
  useEffect(() => {
    if (!error && !roster && !conflict) return;
    const timer = setTimeout(() => scroller.current?.scrollToEnd(), 50);
    return () => clearTimeout(timer);
  }, [error, roster, conflict, b.state.bootstrap?.children.length]);
  function switchUnit(unit: ChildForm["unit"], lengthUnit: LengthUnit) {
    const problem = measureProblem(form, edits.touched);
    if (problem) {
      setError(problem);
      return;
    }
    setError("");
    setEdits((current) => ({ ...current, form: changeUnit(current.form, unit, lengthUnit) }));
  }
  /** Weight and length at birth, less what a Growth entry from the birth day already holds. */
  const measures = (taken: AtBirthTaken) => taken.weight && taken.length ? null : <>
    {!taken.weight && <Chips label="Birth weight unit" value={form.unit}
      onChange={(unit) => switchUnit(unit as ChildForm["unit"], form.lengthUnit ?? birthLengthUnit(form.unit))} options={birthWeightOptions} />}
    {!taken.weight && (form.unit === "imperial" ? <Pair>
      <Half><Field label="Weight, lb" numeric value={form.lb} maxLength={6} onChange={(lb) => edit("weight", (current) => ({ ...current, ...typedWeight(form), lb, grams: null }))} /></Half>
      <Half><Field label="and oz" numeric value={form.oz} maxLength={6} onChange={(oz) => edit("weight", (current) => ({ ...current, ...typedWeight(form), oz, grams: null }))} /></Half>
    </Pair> : <Field label={form.unit === "grams" ? "Weight, g" : "Weight, kg"} numeric value={(form.unit === "grams" ? form.g : form.kg) ?? ""} maxLength={6}
      onChange={(value) => edit("weight", (current) => ({ ...current, ...typedWeight(form), [form.unit === "grams" ? "g" : "kg"]: value, grams: null }))} />)}
    {!taken.length && <>
      <Chips label="Birth length unit" value={form.lengthUnit ?? birthLengthUnit(form.unit)}
        onChange={(unit) => switchUnit(form.unit, unit as LengthUnit)} options={lengthOptions} />
      <Field label={`Length, ${form.lengthUnit ?? birthLengthUnit(form.unit)}`} numeric value={form.length} maxLength={6}
        onChange={(length) => edit("length", (current) => ({ ...current, length, cm: null }))} />
    </>}
  </>;

  const dueField = <DateField label="Due date" value={form.due} onChange={(due) => edit("due", (current) => chooseDue(current, due, today))} dateOnly optional />;

  // Live profile summaries can appear, wrap or disappear during sync. Keep them below all inputs.
  const birthDetails = (taken: AtBirthTaken) => <>
    {(older || birthdayFirst || edits.touched.includes("birthTime") || !!form.birthTime) && !!form.birth && <>
      <TimeField label="Time of birth (optional)" value={form.birthTime ?? null}
        onChange={(birthTime) => edit("birthTime", (current) => ({ ...current, birthTime }))} />
      {!!form.birthTime && <Button variant="ghost" title="Remove the time" onPress={() => edit("birthTime", (current) => ({ ...current, birthTime: null }))} />}
    </>}
    {measures(taken)}
    <Landing on={landing === "weeks"} ready={taken.settled} done={landingDone} stopped={landingStopped} scroller={scroller}>
      <Field label="Weeks pregnant at birth" numeric value={form.weeksAtBirth} maxLength={4} onChange={(weeksAtBirth) => edit("weeksAtBirth", (current) => ({ ...current, weeksAtBirth }))} />
    </Landing>
    <Landing on={landing === "feeding"} ready={taken.settled} done={landingDone} stopped={landingStopped} scroller={scroller}><View style={{ gap: 8 }}>
      <Copy kind="small">{older ? feedingLabel : `${feedingLabel}?`}</Copy>
      <Chips label={feedingLabel} value={form.feeding || "unsure"} onChange={(value) => edit("feeding", (current) => ({ ...current, feeding: value === "unsure" ? "" : value as ChildForm["feeding"] }))}
        options={[{ label: "Nursing", value: "nursing" }, { label: "Bottle", value: "bottle" }, { label: "Both", value: "both" }, { label: "Not sure", value: "unsure" }]} />
    </View></Landing>
    {!!child && !!form.due && <Landing on={landing === "due"} ready={taken.settled} done={landingDone} stopped={landingStopped} scroller={scroller}>
      {dueField}
    </Landing>}
    {!taken.weight && !!details.weight_at_birth_g &&
      <Copy kind="small" numeric>Saved · {bothUnits("weight", details.weight_at_birth_g / 1000, "kg", b.units)}</Copy>}
    {!taken.length && !!details.length_at_birth_cm &&
      <Copy kind="small" numeric>Saved · {bothUnits("length", details.length_at_birth_cm, "cm", b.units)}</Copy>}
  </>;

  // The roster can be newer than the profile cache. Refresh the authorized
  // bootstrap before routing, without installing partial roster rows as profiles.
  async function openListed(list: FamilyRoster, id: string) {
    if (working.current) return;
    const available = () => {
      const state = b.latest();
      return heldReview(list, familyTarget(state)) && state.bootstrap?.children.some(
        (one) => one.id === id && one.space_id === list.space_id,
      );
    };
    working.current = true;
    setBusy(true);
    setError("");
    try {
      if (!available() && !(await b.refreshProfiles())) {
        setError("Couldn’t refresh the family. Try opening the profile again.");
        return;
      }
      if (available()) router.push({ pathname: "/child", params: { id } });
      else setError("This profile isn’t available. Check your family again.");
    } catch {
      setError("Couldn’t refresh the family. Try opening the profile again when connected.");
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  const profileRows = (items: Child[], open: (id: string) => void, local = false) => <>
      <Copy kind="label">{local ? "Family profiles on this phone" : older ? "Children already in your family" : "Babies already in your family"}</Copy>
      {items.length ? items.map((item) => <Row key={item.id} title={item.name} icon="person-outline"
        detail={item.id === creationId ? "Saved from this phone" : babyDetailLine(item)}
        onPress={() => open(item.id)} />)
        : <Copy kind="small" tone="muted">{local ? "Tap Save profile to check the latest family list." : older ? "No child profiles in your family yet." : "No babies in your family yet."}</Copy>}
  </>;
  // Conflict recovery shows current profiles without fetching a new proof.
  // Only Save profile opens the review that can authorize another attempt.
  const changedProfiles = target && conflict?.target.space_id === target.space_id && conflict.target.generation === target.generation
    ? b.state.bootstrap!.children.filter(item => item.space_id === target.space_id) : undefined;

  /** The family's babies, as she checks this one isn't already here. Any of them opens; adding is her own tap. */
  const familyRoster = (list: FamilyRoster) => {
    const name = form.name.trim(), landed = list.items.some((item) => item.id === creationId), alike = lookAlikes(list.items, form);
    const noun = older ? "child" : "baby";
    return <View style={{ gap: 10 }}>
      {profileRows(list.items, id => openListed(list, id))}
      {/* This phone's own earlier save that landed: the same baby, finished by the same id. */}
      {landed ? <Button title="Finish saving" busy={busy} onPress={() => confirm(list)} />
        : !list.open ? <Notice>{`Adding a ${noun} to your family isn’t open on this phone yet. What you typed is kept here.`}</Notice>
          : <>
            {alike.length > 0 && <Notice>{`${alike[0].name} is already in your family with these details. Open their profile above, or add a new ${noun} only if this is a different child.`}</Notice>}
            <Copy kind="small" tone="muted">{`Two ${older ? "children" : "babies"} can share a name and birthday. Add one only if this is a different child.`}</Copy>
            <Button title={`Add${name ? ` ${name}` : ""} as a new ${noun}`} busy={busy} onPress={() => confirm(list)} />
          </>}
    </View>;
  };
  /** A first try can land with its answer lost. If she changed something since, the same id now conflicts, so it becomes an edit of just that. */
  async function send(write: Partial<Child>, proof?: string) {
    // An existing baby's write goes where they live, and a new one's where this account adds babies.
    const fence = child ? rowFence(child, generation) : spaceFence(b.state.bootstrap!, spaceForChild(b.state));
    try {
      return await (proof ? b.api.child(write, fence, proof) : b.api.child(write, fence));
    } catch (failure) {
      // A family list that changed is hers to check again. It never turns this new baby into an edit of another.
      if (child || !(failure instanceof ApiError) || failure.status !== 409 || rosterRefusal(failure)) throw failure;
      const landed = (await b.api.request<{ items: Child[] }>("/children")).items.find((row) => row.id === creationId),
        retry = landed && childWrite(form, edits.since, landed, creationId, today);
      if (!retry || "error" in retry) throw failure;
      return changesAnything(retry.write) ? b.api.child(retry.write, rowFence(landed, generation)) : landed;
    }
  }
  /**
   * A new family baby saves only against a family list she reviewed: without one, Save shows her the list. Nothing here
   * reads it again on her behalf, so a list that changed is never turned into a save she didn't check.
   */
  async function check() {
    if (working.current || !target) return;
    working.current = true;
    setBusy(true);
    setError("");
    try {
      const pending = conflictRefresh.get(b.api);
      if (pending) await pending;
      const answer = readRoster(await b.api.childRoster(target.space_id), target);
      setConflict(undefined);
      setRoster(answer ?? null);
      if (!answer) setError("Your family changed. Sync, then try again. What you typed is kept.");
    } catch (e) {
      setRoster(null);
      setError(e instanceof ApiError && e.status === 0 ? saveProblem(e) : "Couldn’t check your family’s babies. What you typed is kept. Try again.");
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  /** Her tap on the list she's looking at: this is a baby to add, checked against exactly that list. */
  function confirm(list: FamilyRoster) {
    if (working.current) return;
    // Once confirmed, today's suggested birth date is a specific date, even after midnight.
    if (here && !edits.touched.includes("birth")) {
      // Remember the suggested value for create replay. Only a deliberate edit
      // belongs in "since" and can be applied to an already saved profile.
      const pinned = { ...touch(edits, "birth", (current) => ({ ...current, birth: form.birth })), since: edits.since };
      latest.current = { ...latest.current, edits: pinned };
      setEdits(pinned);
    }
    const held = { space_id: list.space_id, generation: list.generation, roster: list.roster };
    keepReview(held);
    void save(held);
  }
  async function save(confirmed?: ChildRosterReview) {
    if (working.current) return;
    const answer = childWrite(form, edits.touched, child, creationId, today);
    if ("error" in answer) {
      setError(answer.error);
      return;
    }
    if (!suggestBirthToday && here && !form.birth) return setError("Choose their birthday.");
    if (child && edits.touched.includes("birthTime") && b.latest().outbox.some((change) =>
      change.type === "child_birth" && change.child_id === child.id && change.details?.birth_time !== undefined)) {
      return setError("The birth time is still syncing. Try again after it’s synced. What you typed is kept.");
    }
    const proof = target ? heldReview(confirmed ?? latest.current.review, target)?.roster : undefined;
    if (target && !proof) return void check();
    working.current = true;
    setBusy(true);
    setError("");
    if (!child) setEdits((current) => (current.attempted ? current : { ...current, attempted: true }));
    try {
      const pending = proof && conflictRefresh.get(b.api);
      if (pending) await pending;
      const result = child && !changesAnything(answer.write) ? child : await send(answer.write, proof);
      finished.current = true;
      await b.commit((s) => sameSpace(s, generation) ? withChildDraft({
        ...s,
        bootstrap: { ...s.bootstrap!, children: [mergeChildToday(s.bootstrap!.children.find((c) => c.id === result.id), result, sharedToday(s.bootstrap)),
          ...s.bootstrap!.children.filter((c) => c.id !== result.id)] },
      }, slot, null, generation) : s);
      toast(suggestBirthToday && !child?.birth_date && result.birth_date === dayKey(today) ? "Birth date set to today. You can change it in Settings." : "Profile saved.");
      router.back();
    } catch (e) {
      finished.current = false;
      failed.current = true;
      setKept(true);
      setError(saveProblem(e));
      if (rosterRefusal(e)) {
        keepReview(undefined);
        setRoster(null);
      }
      if (!child) latest.current = { ...latest.current, edits: { ...latest.current.edits, attempted: true } };
      void keepDraft();
      // Keep retry locked until the older profile list finishes merging.
      // A new proof still requires a parent review.
      if (rosterRefusal(e)) {
        const refresh = conflictRefresh.get(b.api) ?? b.refreshProfiles().catch(() => false);
        conflictRefresh.set(b.api, refresh);
        // A newer sync may win before or after this request settles. Keep
        // displaying the live family rows, without claiming the list is complete.
        const merged = await refresh;
        // Discard clears the failed draft while the account refresh can still be running.
        if (target && failed.current) setConflict({ target, merged });
        if (conflictRefresh.get(b.api) === refresh) conflictRefresh.delete(b.api);
      }
      // Read the profile again: a new revision to save over, or that it's gone.
      if (child && e instanceof ApiError && (e.status === 409 || e.status === 404)) void Promise.resolve(b.refresh()).catch(() => {});
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  function discard() {
    Alert.alert("Discard what you typed?", child ? "This profile stays as it was saved." : undefined, [
      { text: "Keep it", style: "cancel" },
      { text: "Discard", style: "destructive", onPress: () => {
        failed.current = false;
        stageFromToday.current = !!asked;
        const start = noEdits(formFor(child, null, today, form.unit)),
          fresh = asked ? touch(start, "stage", (current) => ({ ...current, stage: asked })) : start;
        setEdits(fresh);
        setCreationId(Crypto.randomUUID());
        keepReview(undefined);
        setRoster(null);
        setConflict(undefined);
        setKept(false);
        setFromEarlier(false);
        setError("");
        latest.current = { ...latest.current, edits: fresh };
        void b.commit((s) => withChildDraft(s, slot, null, generation)).catch(() => undefined);
      } },
    ]);
  }
  // Each baby's photos and papers, for anyone who can see the baby: what a caregiver may open is decided on that screen.
  const photos = child && <Row title="Photos & papers" detail={`Every photo and paper saved for ${child.name.trim() || "this child"}`} icon="images-outline"
    onPress={() => router.push({ pathname: "/photos", params: { child: child.id } })} />;
  if (removed) return (
    <Screen key="removed" title="Baby profile" back>
      <Notice>This baby’s profile was removed, so there’s nothing to edit here.</Notice>
      {(kept || edits.touched.length > 0) && <Button variant="ghost" title="Discard what you typed" onPress={discard} />}
      <Button secondary title="Back" onPress={() => router.back()} />
    </Screen>
  );
  if (child ? !canChangeBaby(b.state.bootstrap, child) : !canAddBaby(b.state.bootstrap)) return (
    <Screen title="Child profile" back><Notice>Only a parent can add a child or change a profile. You can still log for them.</Notice>{photos}</Screen>
  );
  const sex = <Landing on={landing === "sex"} done={landingDone} stopped={landingStopped} scroller={scroller}><View style={{ gap: 8 }}>
    <Copy kind="small">Girl or boy?</Copy>
    {expecting ? <Chips label="Girl or boy" value={form.sex || "unsure"} onChange={(value) => edit("sex", (current) => ({ ...current, sex: value === "unsure" ? "" : value as ChildForm["sex"] }))}
      options={[{ label: "Girl", value: "girl" }, { label: "Boy", value: "boy" }, { label: "Not sure yet", value: "unsure" }]} />
      : <Chips label="Girl or boy" value={form.sex} onChange={(value) => edit("sex", (current) => ({ ...current, sex: value === form.sex ? "" : value as ChildForm["sex"] }))}
        options={[{ label: "Girl", value: "girl" }, { label: "Boy", value: "boy" }]} />}
  </View></Landing>;
  const neutralStage = !child || older;
  return (
    <Screen title={child ? "Edit details" : "Add a child"} subtitle={birthdayFirst && here ? "Start with their name and birthday." : "Only a name is needed. Everything else can wait."} back scrollRef={scroller}>
      {kept && <View style={{ gap: 8 }}>
        {fromEarlier && <Notice>Restored what you typed earlier.</Notice>}
        <Button variant="ghost" title="Discard what you typed" onPress={discard} />
      </View>}
      <View style={{ gap: 10 }}>
        <Copy kind="label">{neutralStage ? "Has your child been born?" : "Is your baby here yet?"}</Copy>
        <StageOptions labels={{ expecting: "Still expecting", here: neutralStage ? "Already born" : "Baby’s here" }} value={form.stage ?? null}
          onChoose={(stage) => {
            landingDone.current = true;
            stageFromToday.current = false;
            edit("stage", (current) => ({ ...current, stage }));
          }} />
      </View>
      {(form.stage || child) && <>
        <Field label="Name or nickname" capitalize="words" value={form.name} onChange={(name) => edit("name", (current) => ({ ...current, name }))} placeholder="Their name or a nickname" maxLength={120} />
        {expecting && <>
          <Landing on={landing === "due"} done={landingDone} stopped={landingStopped} scroller={scroller}>
            {dueField}
          </Landing>
          <View style={{ gap: 8 }}>
            <Copy kind="small" tone="muted">Or how far along are you?</Copy>
            <Pair>
              <Half><Field label="Weeks" numeric value={form.weeks} maxLength={4} placeholder="0"
                onChange={(weeks) => edit("due", (current) => typeProgress({ ...current, days: form.days }, { weeks }, today))} /></Half>
              <Half><Field label="Days" numeric value={form.days} maxLength={4} placeholder="0"
                onChange={(days) => edit("due", (current) => typeProgress({ ...current, weeks: form.weeks }, { days }, today))} /></Half>
            </Pair>
            {progressProblem(form) ? <Copy kind="small" tone="error">{progressProblem(form)}</Copy>
              : !!form.due && !!(form.weeks || form.days) && <Copy numeric kind="small" tone="muted">{dueSaid(form.due)}</Copy>}
          </View>
          {!!child?.birth_date && <Notice>Saving this removes the birth date.</Notice>}
          {/* Saved straight away, for the whole family: not part of this screen's Save. */}
          {!!child && <ExpectingProfile child={child} />}
        </>}
        {here && <Landing on={landing === "birth"} done={landingDone} stopped={landingStopped} scroller={scroller}><View style={{ gap: 8 }}>
          <DateField label={birthdayFirst || older ? "Birthday" : "Birth date"} value={form.birth} onChange={(birth) => edit("birth", (current) => ({ ...current, birth }))} dateOnly optional={!birthdayFirst} maximumDate={today} />
          {suggestBirthToday && !child?.birth_date && form.birth === dayKey(today) && <Copy kind="small" tone="muted">Set to today. Change it if it was another day.</Copy>}
        </View></Landing>}
        {here && !child && !!form.due && dueField}
        {sex}
        {here && <Disclosure title={birthdayFirst || older ? "Birth details (optional)" : hasMore ? "More details" : "Add more details"}
          startOpen={(hasMore && !older && !birthdayFirst) || birthDetailsTouched || ["weeks", "feeding", "due"].includes(landing ?? "")}>
          {/* Keep the controls mounted if another parent sets or clears the birth date. */}
          {child ? <AtBirth child={child}>{birthDetails}</AtBirth> : birthDetails({ weight: false, length: false, settled: true })}
        </Disclosure>}
        {/* Saved straight away, for the whole family: not part of this screen's Save. */}
        {here && !!child && (!older || !!details.bottle || landing === "bottle") && <UsualBottle child={child} startOpen={startBottleOpen} />}
        {/* Saved on its own screen, not by this one's Save. */}
        {here && !!child?.birth_date && <Row title="Birth record" detail="Hospital papers and photos, Apgar, blood type and going home"
          icon="document-text-outline" onPress={() => router.push({ pathname: "/birth-record", params: { id: child.id } })} />}
        {photos}
        {/* The baby's doctor goes in People to call now. One saved here stays, untouched by a save, for Help, the fever line and older builds. */}
        {!!error && <Notice error>{error}</Notice>}
        <Button title="Save profile" size="lg" busy={busy} onPress={() => void save()} />
        {/* Under Save, so Save stays where it was. */}
        {changedProfiles && !roster && profileRows(changedProfiles, id => router.push({ pathname: "/child", params: { id } }), !conflict?.merged)}
        {roster && heldReview(roster, target) && familyRoster(roster)}
        {child && <Row title="Buttons & cards" detail="Choose what’s on Today and Tracker" icon="options-outline" onPress={() => router.push({ pathname: "/what-shows", params: { child: child.id } })} />}
      </>}
      {child && (
        <Button
          variant="destructive"
          title="Remove this profile"
          busy={busy}
          onPress={() =>
            Alert.alert(
              "Remove this child profile?",
              "Saved entries remain in your personal history without this profile. Review or export anything you need first.",
              [
                { text: "Keep profile", style: "cancel" },
                {
                  text: "Remove profile",
                  style: "destructive",
                  onPress: () => {
                    if (working.current) return;
                    working.current = true;
                    setBusy(true);
                    setError("");
                    void b.api
                      .deleteChild(child, b.state.bootstrap!.generation)
                      .then(() => {
                        finished.current = true;
                        return b.commit((s) => withChildDraft(s, slot, null, generation));
                      })
                      .then(() => b.refresh())
                      .then(() => router.back())
                      .catch((e) => setError(messageFor(e)))
                      .finally(() => {
                        working.current = false;
                        setBusy(false);
                      });
                  },
                },
              ]
            )
          }
        />
      )}
    </Screen>
  );
}

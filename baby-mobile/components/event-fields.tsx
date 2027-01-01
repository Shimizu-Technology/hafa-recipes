import { estimatedAge, pregnancyVisit, medicalVisit, pregnancyForVisit, visitHasWeeks } from "../lib/prenatal";
import { useEffect, useMemo, useRef, useState } from "react";
import { Text, useWindowDimensions } from "react-native";
import { useBaby } from "@/lib/context";
import { allDayChanged, attendeesFrom, categoryChoices, categoryValue, chooseCategory, dayName, detailsLine, detailsSet, herCategories, quickEvent, quickEvents, reminderChoices, reminderValue, repeatName, selectedSuggestion, startingAt, usedEventNames } from "@/lib/events";
import type { BabyRecord, BabySpace, EditorDraft, EventRecurrence } from "@/lib/models";
import { pendingRecords, withoutFollowedVisit } from "@/lib/outbox";
import { recordDay, zonedInstant } from "@/lib/tracker";
import { DateField } from "./date-field";
import { Disclosure } from "./disclosure";
import { Button, Choice, Copy, Field, FilterChips, Icon, Notice, PressTarget, fonts, tap, typeScale, useColors } from "./ui";
import { babiesFor, babyLabel, choiceFor, familySpaces, fittingChild, generationOf, spaceForNew } from "../lib/spaces";
import { eventNoteWhere } from "../lib/writing-places";
import { parentsKey, readParents, visitMember, visitPeople } from "../lib/visits";
import { wordsLimit } from "../lib/text-limit";

const familyId = (bootstrap: NonNullable<ReturnType<typeof useBaby>["state"]["bootstrap"]>) => familySpaces(bootstrap)[0]?.id;
const frequencies: EventRecurrence["frequency"][] = ["daily", "weekly", "monthly", "yearly"];
/**
 * The other parents a visit can be for, as the phone held them when the form first asked for this family's, and fixed from
 * then on, so no chip comes in late above the fields (UI-07). The bootstrap reads them for every family she's a parent of;
 * this read is only for the next form.
 */
function useParents(b: ReturnType<typeof useBaby>, family: BabySpace | undefined) {
  const held = useRef(new Map<string, { id: string; name: string }[]>()).current, key = family && parentsKey(family);
  useEffect(() => { if (family) void readParents(b, family).catch(() => {}); }, [key]);
  if (!key) return [];
  if (!held.has(key)) held.set(key, b.state.familyParents?.[key] ?? []);
  return held.get(key)!;
}

/** On the date's own row, the same height as it. A switch to VoiceOver, and a pill to the eye. */
function AllDay({ on, onPress }: { on: boolean; onPress: () => void }) {
  const c = useColors(), { fontScale, width } = useWindowDimensions();
  return <PressTarget accessibilityRole="switch" accessibilityLabel="All day" accessibilityState={{ checked: on }} onPress={() => { tap(); onPress(); }}
    style={{ minHeight: 44, minWidth: 44, paddingHorizontal: 14, borderRadius: 999, flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: on ? c.action : c.soft }}>
    {on && <Icon name="checkmark" size={16} color={c.onAction} />}
    <Text key={fontScale} maxFontSizeMultiplier={wordsLimit(15, width)} style={{ ...typeScale.subhead, fontFamily: fonts.semibold, color: on ? c.onAction : c.text }}>All day</Text>
  </PressTarget>;
}

/**
 * The form for one event. A name and a date are enough, and they're all it opens with: suggestions fill the name and never
 * limit it, and the rest sits behind one More details, which says in a line what it holds while it's shut.
 * `test` is Add → Test: a checkup that's happened, for the one baby it was opened for, with what came of it in sight.
 */
export function EventFields({ draft, change, today, quick = true, test = false }: { draft: EditorDraft; change: (value: Partial<EditorDraft>) => void; today: string; quick?: boolean; test?: boolean }) {
  const b = useBaby(), c = useColors(), { data } = draft, zone = data.timezone, children = b.state.bootstrap!.children, scope = draft.event_edit?.scope, one = scope === "one",
    // A test keeps its baby, its kind and who sees it as Add opened it, like one date of a series does.
    key = recordDay(draft.occurred_at, zone), rule = data.recurrence, record = data.birth_record === true || test, set = (value: Partial<EditorDraft["data"]>) => change({ data: { ...data, ...value } }),
    // A repeat every two weeks stays as it is until she picks something else.
    repeats = frequencies.map((frequency) => ({ label: repeatName(rule?.frequency === frequency ? rule : { frequency }), value: frequency })),
    used = useMemo(() => (quick && !draft.existing ? usedEventNames(pendingRecords(b.state)) : []), [quick, draft.existing]),
    // Typing can't take a comma away: the names she means are worked out from what she sees.
    [people, setPeople] = useState((data.attendees ?? []).join(", ")),
    reminders = data.reminder_minutes ?? [], remindersOn = !!b.state.bootstrap!.reminders?.push,
    labels = useMemo(() => [...new Set(["Class", ...herCategories(pendingRecords(b.state)), ...(data.category_label ? [data.category_label] : [])])], [draft.existing]),
    [naming, setNaming] = useState(false), setAside = useRef<string | null | undefined>(null), setAsideVisit = useRef<string | null | undefined>(null),
    bootstrap = b.state.bootstrap!, choice = choiceFor(bootstrap, draft),
    space = choice?.space_id ?? draft.space_id ?? spaceForNew(b.state, draft),
    // An event and its baby stay in one space, so only the babies in this one are offered.
    babies = draft.existing ? babiesFor(bootstrap, draft, b.records.find((row) => row.id === draft.id)) : space ? children.filter((child) => child.space_id === space) : children,
    place = choice ? (choice.shared ? "Shared with family" : "Just me") : "",
    // Choosing where it goes can't leave it pointing at a baby who isn't there.
    share = (shared: boolean) => {
      const target = shared ? familyId(bootstrap) : bootstrap.personal_space_id, wanted = shared && !draft.child_id ? setAside.current : draft.child_id,
        keeps = children.some((child) => child.id === wanted && child.space_id === target),
        // A follow-up keeps its visit only in the visit's space; back there, the link it had comes back.
        followed = data.from_visit ?? setAsideVisit.current, visit = followed ? b.records.find((row) => row.id === followed) : undefined,
        follows = !visit || visit.space_id === target;
      // Set aside rather than lost, so switching back puts her back.
      setAside.current = !shared && !keeps ? draft.child_id : null;
      setAsideVisit.current = follows ? null : followed;
      // Off its visit it stays a medical item, as the API keeps one whose visit goes.
      // A visit kept to herself is hers: one booked for the other parent comes back to her (the API asks that of her own space).
      const mine = !shared && data.for_member && data.for_member !== b.owner ? { ...data, for_member: null } : data;
      change({ shared, child_id: keeps ? wanted : null, ...(followed && (follows !== !!data.from_visit) ? { data: follows ? { ...mine, from_visit: followed } : withoutFollowedVisit({ data: mine }).data } : mine !== data ? { data: mine } : {}) });
    },
    // A private event can't be on a baby the family shares. Only said when there's one it could have been on.
    offFamilyBaby = !!choice && !choice.shared && children.some((child) => child.space_id !== bootstrap.personal_space_id);
  const pregnancy = pregnancyForVisit(draft, children, space);
  // A visit for no baby is a parent's: hers, or, in a family she's a parent of, the other parent's by name (D0's
  // `for_member`, which only a parent there may send). In her own space it's hers, with nothing to say.
  const appointment = data.category === "appointment", row = b.records.find((one) => one.id === draft.id),
    family = familySpaces(bootstrap).find((one) => one.id === space && one.role === "parent"),
    // Whose it would be with no baby on it, whatever baby it's on now: the parent it names, else whoever made it.
    parentOf = appointment && family ? visitMember({ child_id: null, data, created_by: draft.existing ? (row ?? draft as Pick<BabyRecord, "created_by">).created_by : undefined }, b.owner) : undefined,
    whose = draft.child_id ? undefined : parentOf,
    parents = useParents(b, appointment ? family : undefined),
    others = family ? visitPeople(parents, b.owner, whose, bootstrap.people) : [],
    forWho = (value: string) => value.startsWith("member:") ? change({ child_id: null, data: { ...data, for_member: value.slice(7) } })
      // Me is said out loud only over someone else, such as the other parent who made a baby's visit she's now taking, or
      // nobody at all, when whoever made it has left. Only on a visit in a family she's a parent of.
      : !value ? change({ child_id: null, ...(appointment && family && parentOf !== b.owner ? { data: { ...data, for_member: b.owner } } : {}) })
      : change({ child_id: value, ...(data.for_member ? { data: { ...data, for_member: null } } : {}) });
  // What an appointment held before the form stopped asking (D3b): shown, and editable, only while it has words or had
  // them as she opened it, so emptying a box never takes it away under her. Builds 61 to 71 keep theirs and nothing is
  // cleared. The visit page shows them read-only.
  const kept = useRef({ results: !!data.results?.trim() || (!!data.result_status && data.result_status !== "unknown"), follow_up: !!data.follow_up?.trim(), note: !!draft.body.trim() }).current,
    results = test || kept.results || !!data.results?.trim(), followUp = test || kept.follow_up || !!data.follow_up?.trim(), noted = !appointment || kept.note || !!draft.body.trim();
  // The pregnancy's weeks go on the expecting parent's own visit, or the baby's, not the other parent's (P3).
  // A visit whose maker has left (null) has nobody to tell apart, as on its page.
  const weeks = visitHasWeeks(draft, whose === undefined ? b.owner : whose, pregnancy);
  const medical = !medicalVisit(data) || familySpaces(bootstrap).find((item) => item.id === (space ?? draft.space_id))?.role !== "caregiver";
  const [defaults, setDefaults] = useState<{ doctor: string | null; location: string | null } | null>(null);
  const defaultSpace = space ?? draft.space_id ?? bootstrap.personal_space_id;
  const defaultsKey = `${defaultSpace ?? "personal"}:${generationOf(bootstrap, defaultSpace) ?? bootstrap.generation}`;
  useEffect(() => {
    let active = true; setDefaults(b.state.visitDefaults?.[defaultsKey] ?? null);
    if (data.category !== "appointment" || !b.api.visitDefaults) return;
    const lease = b.api.lease();
    void b.api.visitDefaults({ generation: generationOf(bootstrap, defaultSpace) ?? bootstrap.generation, ...(defaultSpace ? { space_id: defaultSpace } : {}) }).then((value) => { b.api.assertLease(lease); if (active) { setDefaults(value); void b.commit((state) => { b.api.assertLease(lease); return active ? { ...state, visitDefaults: { ...state.visitDefaults, [defaultsKey]: value } } : state; }).catch(() => {}); } }).catch(() => {});
    return () => { active = false; };
  }, [defaultsKey, data.category]);
  return <>
    {scope && <Notice>{one ? `This changes ${dayName(key, today)} only. The other dates stay as they are.` : `This changes ${dayName(key, today)} and every date after it. Earlier dates stay as they are.`}</Notice>}
    <Field label={test ? "Test or checkup" : "Name"} value={draft.title} maxLength={240} onChange={(title) => change({ title })} placeholder={test ? "What was done" : "What’s happening?"} />
    {!draft.existing && quick && <FilterChips label="Suggestions" value={selectedSuggestion(draft)} options={[quickEvents[0], ...used, ...quickEvents.slice(1)].map(({ title }) => ({ label: title, value: title }))}
      onChange={(title) => change(quickEvent(draft, title, used))} />}
    {test && <Copy kind="small" tone="muted">{family ? "Shared on this baby’s family calendar." : "Kept on your personal calendar."} No reminder will be set.</Copy>}
    {data.category === "appointment" && !test && <Copy kind="small" tone="muted">Keeps your questions and what the doctor said with this visit, and lets you book the next one.</Copy>}
    {data.all_day
      ? <DateField label="When" dateOnly value={key} onChange={(day) => change({ occurred_at: zonedInstant(day, 0, 0, zone).toISOString() })} trailing={<AllDay on onPress={() => change(allDayChanged(draft, false))} />} />
      : <DateField label="When" timeZone={zone} value={draft.occurred_at} onChange={(start) => change(startingAt(draft, start))} trailing={<AllDay on={false} onPress={() => change(allDayChanged(draft, true))} />} />}
    {/* One date of a series and the birth record keep their baby; it's still said, where the choice would be. */}
    {(one || record) && !!draft.child_id && children.some((child) => child.id === draft.child_id) &&
      <Copy kind="small" tone="muted">{`For ${babyLabel(children.find((child) => child.id === draft.child_id)!, bootstrap)}`}</Copy>}
    {/* Who it's for leads, since a visit for her and a baby's checkup are different pages. There from the first draw. */}
    {!one && !record && (children.length > 0 || others.length > 0) && <Copy kind="small">Who is it for?</Copy>}
    {/* Then the other parent by name, held from the first draw, so no chip comes in late. */}
    {!one && !record && (children.length > 0 || others.length > 0) && <FilterChips label="Who is it for?" value={fittingChild(bootstrap, draft, row) ?? (whose && whose !== b.owner ? `member:${whose}` : "")}
      options={[{ label: appointment ? "Me" : choice && !choice.shared ? "Just me" : "Whole family", value: "" }, ...babies.map((child) => ({ label: babyLabel(child, b.state.bootstrap), value: child.id })),
        ...others.map((one) => ({ label: one.name, value: `member:${one.id}` }))]} onChange={forWho} />}
    {medical && !!data.paste_origin && (!draft.existing || !b.records.find((row) => row.id === draft.id)?.created_by || b.records.find((row) => row.id === draft.id)?.created_by === b.owner) && <Button secondary title="Remove original pasted words" onPress={() => set({ paste_origin: null })} />}
    {medical && data.category === "appointment" && !one && <>
      {defaults && <Button secondary title="Use saved clinic and doctor" onPress={() => set(defaults)} />}
      <Choice label="Offer this clinic and doctor on future visits for this family" selected={!!data.provider_default} onPress={() => set({ provider_default: !data.provider_default, provider_default_at: Date.now() })} />
      <FilterChips label="Previous clinic and doctor" value="" options={pendingRecords(b.state).filter((row) => row.kind === "event" && row.data.category === "appointment" && row.space_id === (space ?? draft.space_id) && (row.data.doctor || row.data.location)).slice(0, 5).map((row) => ({ label: [row.data.doctor, row.data.location].filter(Boolean).join(" · "), value: row.id }))} onChange={(id) => { const previous = b.records.find((row) => row.id === id); if (previous) set({ doctor: previous.data.doctor ?? null, location: previous.data.location ?? null }); }} />
      {weeks && !!estimatedAge(key, data.due_date_snapshot ?? pregnancy?.due_date, pregnancy?.birth_date) && <Copy kind="small" tone="muted">Estimated from due date: {estimatedAge(key, data.due_date_snapshot ?? pregnancy?.due_date, pregnancy?.birth_date)}</Copy>}
      {/* Asked only where a pregnancy applies; words kept from before stay. */}
      {weeks && (!!pregnancy || !!data.clinician_age) && pregnancyVisit(key, pregnancy?.birth_date) && <Field label="Clinic’s stated week (optional)" value={data.clinician_age ?? ""} maxLength={120} onChange={(clinician_age) => set({ clinician_age })} placeholder="Their words, for example 12w6d" />}
      <Field label="Doctor (optional)" value={data.doctor ?? ""} maxLength={240} onChange={(doctor) => set({ doctor })} />
      {results && <Field label="Results (optional)" multiline value={data.results ?? ""} maxLength={10000} onChange={(results) => set({ results })} placeholder="Keep the words you were given" />}
      {results && <FilterChips label="Result status" value={data.result_status ?? "unknown"} options={[{ label: "Unknown", value: "unknown" }, { label: "Pending", value: "pending" }, { label: "Received", value: "received" }]} onChange={(result_status) => set({ result_status: result_status as "unknown" | "pending" | "received" })} />}
      {followUp && <Field label="Follow up (optional)" multiline value={data.follow_up ?? ""} maxLength={2000} onChange={(follow_up) => set({ follow_up })} />}
      {followUp && <Copy kind="small" tone="muted">Saving these words does not create a reminder.</Copy>}
    </>}
    {/* Book next carries over what the last visit had, and is still one tap from saving. */}
    <Disclosure title="More details" detail={[detailsLine(draft, remindersOn), place].filter(Boolean).join(" · ")} startOpen={(draft.existing || quick) && detailsSet(draft, remindersOn)}>
      {/* The birth record is a record, not a series: it never repeats, keeps its kind and stays with its baby (#986). */}
      {!one && !record && <Copy kind="small">Repeat</Copy>}
      {!one && !record && <FilterChips label="Repeat" value={rule?.frequency ?? ""} options={[{ label: "Doesn’t repeat", value: "" }, ...repeats]}
        onChange={(frequency) => set({ recurrence: frequency ? { ...rule, interval: rule?.frequency === frequency ? rule.interval : 1, frequency: frequency as EventRecurrence["frequency"] } : null })} />}
      {!one && !record && rule && <DateField label="Repeat until (optional)" dateOnly optional value={rule.until} onChange={(until) => set({ recurrence: { ...rule, until: until || null } })} />}
      {!record && <Copy kind="small">Category</Copy>}
      {!record && <FilterChips wrap label="Category" value={naming ? "new" : categoryValue(data)} options={[...categoryChoices(labels, c.categories), { label: "New…", value: "new", dot: undefined, icon: "add" as const }]}
        onChange={(value) => { setNaming(value === "new"); if (value !== "new") set(chooseCategory(data, value)); else set({ category: "other", category_label: null }); }} />}
      {naming && <Field label="Your category" autoFocus value={data.category_label ?? ""} maxLength={60} onChange={(label) => set({ category: "other", category_label: label })} placeholder="Car, work, church…" />}
      <Field label="Location (optional)" value={data.location ?? ""} maxLength={240} onChange={(location) => set({ location })} placeholder="Clinic, church, grandma’s house…" />
      <Field label="Who’s coming (optional)" capitalize="words" value={people} onChange={(typed) => { setPeople(typed); set({ attendees: attendeesFrom(typed) }); }} placeholder="Grandma, Auntie Rose" />
      {/* Only once reminders are on: a choice that does nothing yet would be a promise. One she already has is kept. */}
      {!one && !test && remindersOn && <Copy kind="small">Reminder</Copy>}
      {!one && !test && remindersOn && <FilterChips label="Reminder" value={reminderValue(reminders)} options={reminderChoices(!!data.all_day, reminders)}
        onChange={(value) => { if (value !== "several") set({ reminder_minutes: value ? [Number(value)] : [] }); }} />}
      {!one && medical && noted && <Field label="Note (optional)" multiline value={draft.body} onChange={(body) => change({ body })} placeholder="Anything to remember about it" />}
      {!one && noted && <Copy kind="small" tone="muted">{eventNoteWhere(b.state, draft, row)}</Copy>}
      {!!choice && !test && <Copy kind="small">Who can see this</Copy>}
      {!!choice && !test && <FilterChips label="Who can see this" value={choice.shared ? "shared" : "just_me"} options={[{ label: "Shared with family", value: "shared" }, { label: "Just me", value: "just_me" }]}
        onChange={(value) => share(value === "shared")} />}
      {offFamilyBaby && <Copy kind="small" tone="muted">A Just me event can’t be on the family’s baby.</Copy>}
    </Disclosure>
  </>;
}

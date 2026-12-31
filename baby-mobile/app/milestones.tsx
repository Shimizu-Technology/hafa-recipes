import { HealthNote } from "../components/health-note";
import { useEffect, useState } from "react";
import { Modal, Platform, View, useColorScheme, useWindowDimensions } from "react-native";
import DateTimePicker from "@react-native-community/datetimepicker";
import { Stack, router, useLocalSearchParams } from "expo-router";
import { useBaby } from "@/lib/context";
import { acceptableDay, ageAtMilestone, checkedMilestones, customFirsts, dayOfRecord, keepsakes, milestoneInstant, milestones, openingAge, pastCdcLists, type Milestone } from "@/lib/milestones";
import { photoWords, waitingFiles } from "../lib/concerns";
import { addsDiaperPhotos, canChangeBaby } from "../lib/spaces";
import { messageFor, type BabyRecord, type Child } from "@/lib/models";
import { amendCare, careWrite, logCare } from "@/lib/quick-care";
import { asksWeeksAtBirth, developmentDate, profileToday, timingChild, todayStage } from "@/lib/timing";
import { useTodayCare } from "@/lib/today-care";
import { dayKey, keyDate } from "@/lib/tracker";
import { Button, Card, Copy, Empty, FilterChips, Grouped, Icon, Loading, Notice, PressTarget, Row, Screen, Section, radii, tap, useColors, useToast } from "@/components/ui";
import { ChildFilter } from "@/components/child-filter";
import { ActionSheet } from "@/components/detail-chrome";
import { deleteWithUndo } from "@/components/record-menu";
import { Disclosure } from "@/components/disclosure";
import { MedicalSource } from "@/components/medical-source";
import { useMinuteClock } from "@/components/care-glance";
import { CareActions, headerActions } from "@/components/tab-stack";

/** AAP on counting a preemie's age from the due date (page updated 2018-12-10, read 2026-12-26). */
const correctedAgeUrl = "https://www.healthychildren.org/English/ages-stages/baby/preemie/Pages/Corrected-Age-For-Preemies.aspx";
const longDay = (key: string) => keyDate(key).toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" });

/**
 * One of CDC's lines: a big target to check it, and once checked, its date. The date's line is kept while unchecked, so a
 * check never makes the row taller and pushes the next one from under her thumb.
 */
function MilestoneRow({ item, rows, day, onToggle, onOpen }: { item: Milestone; rows?: BabyRecord[]; day?: string; onToggle: () => void; onOpen: () => void }) {
  const b = useBaby(), c = useColors(), checked = !!rows?.length, photos = rows ? photoWords(rows[0], waitingFiles(b.state, rows[0])) : "";
  return <View style={{ backgroundColor: c.surface, paddingHorizontal: 16 }}>
    <PressTarget accessibilityRole="checkbox" accessibilityState={{ checked }} accessibilityLabel={item.text}
      accessibilityValue={day ? { text: longDay(day) } : undefined} accessibilityHint={checked ? "Change its date, add a photo or take it back" : "Saves this with today’s date"}
      onPress={checked ? onOpen : onToggle} style={{ minHeight: 56, flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10 }}>
      <Icon name={checked ? "checkmark-circle" : "ellipse-outline"} size={28} color={checked ? c.accentText : c.muted} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Copy>{item.text}</Copy>
        <Copy numeric kind="small" tone="muted">{day ? [longDay(day), photos].filter(Boolean).join(" · ") : " "}</Copy>
      </View>
    </PressTarget>
  </View>;
}

/** The calendar for a checked line's day, over the page. Android draws its own dialog. */
function DayPicker({ day, earliest, latest, onPick, onClose }: { day: string; earliest?: string | null; latest: string; onPick: (key: string) => void; onClose: () => void }) {
  const c = useColors(), scheme = useColorScheme(), [draft, setDraft] = useState(() => keyDate(day));
  const picker = <DateTimePicker value={draft} mode="date" minimumDate={earliest ? keyDate(earliest) : undefined} maximumDate={keyDate(latest)}
    display={Platform.OS === "android" ? "default" : "spinner"} themeVariant={scheme === "dark" ? "dark" : "light"}
    onChange={(event, date) => {
      if (Platform.OS !== "android") return date && setDraft(date);
      onClose();
      if (event.type === "set" && date) onPick(dayKey(date));
    }} />;
  if (Platform.OS === "android") return picker;
  return <Modal transparent animationType="fade" onRequestClose={onClose}>
    <View style={{ flex: 1, backgroundColor: c.scrim, justifyContent: "flex-end", padding: 18, paddingBottom: 36 }}>
      <Card>
        <Copy kind="heading">Date</Copy>
        {picker}
        <Button title="Use this date" onPress={() => { onClose(); onPick(dayKey(draft)); }} />
        <Button secondary title="Cancel" onPress={onClose} />
      </Card>
    </View>
  </Modal>;
}

/**
 * CDC's list for each child, and the moments a parent keeps from it. There's deliberately no count, progress, percentage
 * or "due" here: the app records what she saw, and never measures a child against the list.
 */
export default function Milestones() {
  const b = useBaby(), { child } = useLocalSearchParams<{ child?: string }>(), minute = useMinuteClock(),
    timeZone = b.state.bootstrap!.profile.timezone, today = profileToday(minute, timeZone),
    linked = b.state.bootstrap!.children.find((one) => one.id === child);
  // Opened for one baby, it stays theirs. One whose profile has gone, or who this account no longer sees, isn't swapped for a sibling (#1206).
  if (child && !linked) return <Screen title="Milestones" back>
    <Stack.Screen options={headerActions(<CareActions />)} />
    <Notice>That baby’s profile is no longer available.</Notice>
    <Button secondary title="Open Milestones" onPress={() => router.setParams({ child: undefined })} />
  </Screen>;
  const shown = linked ?? timingChild(b.state, today);
  return <AvailableMilestones key={shown?.id} child={shown} linked={!!linked} today={today} timeZone={timeZone} />;
}

function AvailableMilestones({ child, linked, today, timeZone }: { child: Child | null; linked: boolean; today: Date; timeZone?: string | null }) {
  const b = useBaby(), toast = useToast(), largeText = useWindowDimensions().fontScale >= 1.5,
    todayKey = dayKey(today), childId = child?.id ?? null, older = pastCdcLists(child?.birth_date, today),
    care = useTodayCare({ kinds: ["milestone"], limit: 500, pages: 2, poll: false, child: childId }),
    checked = checkedMilestones(care.all, childId), kept = keepsakes(checked, customFirsts(care.all, childId)),
    [chosenView, setView] = useState<string>(), [ageId, setAgeId] = useState<string | null>(null), [openId, setOpenId] = useState<string | null>(null), [menu, setMenu] = useState(false), [dating, setDating] = useState<string | null>(null),
    view = chosenView ?? (older ? "kept" : "age"), showCdcInfo = !older || view === "age",
    // Born early, the list opens at their age from the due date, as AAP suggests for the first 2 years.
    counted = developmentDate(child, today), name = child?.name.trim() || "Your baby",
    age = milestones.ages.find((one) => one.id === ageId) ?? openingAge(counted ?? child?.birth_date, today),
    // Only a parent can add the weeks, once the baby is born, and only where they'd change something: a saved due date already
    // says whether it was early.
    askWeeks = !!child && asksWeeksAtBirth(child, today) && canChangeBaby(b.state.bootstrap, child);
  async function check(item: Milestone) {
    if (!childId) return;
    tap("success");
    const record = { ...careWrite("milestone", childId, { milestone_id: item.id }, milestoneInstant(todayKey, timeZone)), title: item.text };
    try {
      // Quietly, in place: the row only fills its check and date line. Changing them is a second, deliberate tap.
      const undo = await logCare(b, record);
      toast("Saved with today’s date.", { label: "Undo", onPress: async () => {
        try { await undo(); } catch (e) { toast(messageFor(e)); }
      } });
    } catch (e) { toast(messageFor(e)); }
  }
  function changeDay(rows: BabyRecord[], day: string) {
    if (!acceptableDay(day, child?.birth_date, todayKey)) return toast(`Choose a date from ${longDay(child?.birth_date ?? todayKey)} to today.`);
    void amendCare(b, rows[0].id, () => ({ occurred_at: milestoneInstant(day, timeZone).toISOString() })).catch((e) => toast(messageFor(e)));
  }
  /** Taken back like any log deleted: at once, with Undo. */
  function remove(rows: BabyRecord[]) {
    void deleteWithUndo(b, toast, rows, "Milestone").catch((e) => toast(messageFor(e)));
  }
  const shownRow = (id: string | null) => {
    const rows = id ? checked.get(id) : undefined, item = rows && milestones.ages.flatMap((one) => one.domains.flatMap((domain) => domain.items)).find((one) => one.id === id);
    return rows && item ? { item, rows, day: dayOfRecord(rows[0], timeZone) } : null;
  };
  const opened = shownRow(openId), picking = shownRow(dating);
  // Taken back (here, by Undo, or on another phone) while its choices are open: they close for good, so checking it
  // again later doesn't open them by itself.
  useEffect(() => { if (menu && !opened) { setMenu(false); setOpenId(null); } }, [menu, !opened]);
  const notBorn = !child || todayStage(child, today) !== "baby";
  // CDC's terms want this prominent, so it leads the list, except where its lines at the largest sizes would fill the screen.
  const credit = <View style={{ gap: 4 }}>
    <Copy kind="small">{milestones.attribution}</Copy>
    <Copy kind="small">{milestones.non_endorsement}</Copy>
    <MedicalSource source={`CDC, milestones by ${age.label}`} url={age.url} />
  </View>;
  return <Screen title={older ? "Firsts & memories" : "Milestones"} subtitle={child?.name} back>
    <Stack.Screen options={headerActions(<CareActions />)} />
    <ChildFilter only={childId ?? undefined} onChoose={linked ? (id) => router.setParams({ child: id || undefined }) : undefined} />
    {notBorn ? <Empty icon="ribbon-outline" title="Milestones start after birth" body="Add the birth date in Settings when your baby arrives." /> : <>
      {/* Both views in sight and whole at every text size: "Photos and firsts" is wider than the screen at the largest. */}
      <FilterChips label="View" wrap maxFontSizeMultiplier={2} value={view} onChange={setView} options={older
        ? [{ label: "Saved milestones", value: "kept" }, { label: "CDC checklist history", value: "age" }]
        : [{ label: "By age", value: "age" }, { label: "Photos and firsts", value: "kept" }]} />
      <Button secondary={!older} icon="add" title={older ? "Add a milestone" : "Add a first"}
        onPress={() => router.push({ pathname: "/edit", params: { kind: "milestone", child: childId!, ...(older ? { milestoneForm: "1" } : {}) } })} />
      {!!care.error && <Notice>Showing what’s on this phone. {care.error}</Notice>}
      {view === "age" && <FilterChips label="Age" value={age.id} onChange={setAgeId} options={milestones.ages.map((one) => ({ label: one.label, value: one.id }))} />}
      {showCdcInfo && !largeText && credit}
      {view === "age" ? <>
        {!!counted && <View style={{ gap: 4 }}>
          <Copy kind="small">{`${name} was born early, so this list opens at the age counted from the due date.`}</Copy>
          <MedicalSource source="AAP, corrected age for preemies" url={correctedAgeUrl} />
        </View>}
        <Copy kind="heading">{age.heading}</Copy>
        {age.domains.map((domain) => <Section key={domain.id} title={domain.title}>
          <Grouped separatorInset={56}>
            {domain.items.map((item) => {
              const rows = checked.get(item.id);
              return <MilestoneRow key={item.id} item={item} rows={rows} day={rows && dayOfRecord(rows[0], timeZone)}
                onToggle={() => void check(item)} onOpen={() => { setOpenId(item.id); setMenu(true); }} />;
            })}
          </Grouped>
        </Section>)}
      </> : kept.length ? <Grouped>
        {kept.map((row) => {
          const day = dayOfRecord(row, timeZone);
          return <Row key={row.id} numericDetail title={row.title}
            detail={[longDay(day), older && ageAtMilestone(child?.birth_date, day), photoWords(row, waitingFiles(b.state, row))].filter(Boolean).join(" · ")}
            icon="ribbon-outline" onPress={() => router.push({ pathname: "/record/[id]", params: { id: row.id } })} />;
        })}
      </Grouped> : care.loading && !care.read ? <Loading label="Loading what you’ve kept…" /> : <Empty icon="ribbon-outline" tight drawing={older || care.error ? undefined : "firsts"} title={older ? "No milestones yet" : "Nothing kept yet"}
        body={older ? "Add a milestone from today or a memory from years ago." : "Milestones you check off and firsts you add show up here, with their dates."} />}
      {showCdcInfo && largeText && credit}
      {showCdcInfo && <Card tone="soft" style={{ gap: 8, borderRadius: radii.card }}>
        <Copy kind="small">{milestones.not_a_screening_tool}</Copy>
        <Disclosure title={milestones.concerned.title}>
          <View style={{ gap: 8 }}>
            <Copy kind="small">{milestones.concerned.text}</Copy>
            <Copy kind="small">{milestones.concerned.more}</Copy>
            <MedicalSource source="CDC, find your early intervention program" url={milestones.concerned.more_url} />
          </View>
        </Disclosure>
      </Card>}
    </>}
    {showCdcInfo && <>
      {!counted && <>
        <Copy kind="small">These lists count age from birth. For a baby born early, ask your doctor about adjusted age when following development.</Copy>
        <MedicalSource source="AAP, adjusted age" url="https://www.healthychildren.org/English/ages-stages/baby/preemie/Pages/Preemie-Milestones.aspx" />
        {askWeeks && <Button variant="ghost" title="Born early? Add weeks at birth"
          onPress={() => router.push({ pathname: "/child", params: { id: child.id, edit: "1", field: "weeks" } })} />}
      </>}
      <HealthNote />
    </>}
    {/* A checked line's choices open over the page, so nothing under it moves. */}
    <ActionSheet visible={menu && !!opened} title={opened?.item.text} message={opened ? longDay(opened.day) : undefined} onClose={() => setMenu(false)}
      actions={opened ? [
        { title: "Change the date", icon: "calendar-outline", onPress: () => setDating(opened.item.id) },
        // A parent's to add, as on a diaper.
        ...(addsDiaperPhotos(b.state.bootstrap, opened.rows[0].space_id) ? [{ title: photoWords(opened.rows[0], waitingFiles(b.state, opened.rows[0])) ? "Add or remove photos" : "Add a photo", icon: "camera-outline" as const,
          onPress: () => router.push({ pathname: "/edit", params: { id: opened.rows[0].id, kind: "milestone" } }) }] : []),
        { title: "Take this back", icon: "trash-outline", destructive: true, onPress: () => remove(opened.rows) },
      ] : []} />
    {!!picking && <DayPicker day={picking.day} earliest={child?.birth_date} latest={todayKey} onClose={() => setDating(null)} onPick={(day) => changeDay(picking.rows, day)} />}
  </Screen>;
}

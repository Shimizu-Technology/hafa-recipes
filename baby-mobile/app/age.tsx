import { useEffect, useState } from "react";
import { View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { useBaby } from "@/lib/context";
import type { Child } from "@/lib/models";
import { agePage, ageGuide, sourceName, type AgePage, type GuideLine, type GuideTopic } from "../lib/age-guide";
import { ageQuestion, ageWords, atAge, bornLine, checkupWhen, latestFacts, nextCheckup, shortDay, type Latest } from "../lib/age-card";
import { askV2Active } from "../lib/ask-sources";
import { babyDoctorListed } from "../lib/contacts";
import { olderCareChild, olderChild } from "../lib/child-home";
import { milestones as cdc } from "../lib/milestones";
import { pendingRecords } from "../lib/outbox";
import { canChangeBaby, isCaregiver } from "../lib/spaces";
import { typicalNote } from "../lib/this-week";
import { asksWeeksAtBirth, calendarAge, developmentDate, profileToday, timingChild } from "../lib/timing";
import { useTodayCare } from "../lib/today-care";
import { useGrowthCare } from "../lib/growth-care";
import { useTimingTips } from "../lib/use-timing-tips";
import { keepEvents } from "../lib/use-events";
import { useVisitInfo } from "../lib/visit-titles";
import { sourceTitle } from "../lib/source-title";
import { dayKey, keyDate } from "../lib/tracker";
import { useAddVisit } from "../components/add-visit";
import { CallContact } from "../components/call-contact";
import { useMinuteClock } from "../components/care-glance";
import { Disclosure } from "../components/disclosure";
import { HealthNote } from "../components/health-note";
import { MedicalSource } from "../components/medical-source";
import { kindIcon } from "../components/record-row";
import { Button, Copy, Grouped, Notice, Row, Screen, Section } from "../components/ui";

const topicNames: Partial<Record<GuideTopic, string>> = { feeding: "Feeding", sleep: "Sleep", diapers: "Diapers", body: "Body", doing: "May start doing" };
const anyTimeWorried = "Any time you’re worried, call the doctor.";
const placeholders = { feed: "Last feed", diaper: "Last diaper", sleep: "Sleep", weight: "Latest weight" } as const;
const factIcons = { feed: kindIcon.feeding, diaper: kindIcon.diaper, sleep: kindIcon.sleep, weight: kindIcon.growth } as const;

function Lines({ lines }: { lines: readonly GuideLine[] }) {
  return <View style={{ gap: 10 }}>{lines.map((line) => <View key={line.text}>
    <Copy>{line.text}</Copy>
    <MedicalSource source={line.source} url={line.url} />
  </View>)}</View>;
}

/**
 * "Juniper at 3 weeks", for the child in the route: the latest of her own logs, then what's common at this age (bundled,
 * sourced), the next checkup, safety, when to call and who, and where to go next. Two halves that never meet: nothing in
 * "Right now" is a total, and nothing in what's common reads her logs. A caregiver sees only what they can already read.
 */
export default function AgeScreen() {
  const b = useBaby(), now = useMinuteClock(), params = useLocalSearchParams<{ child?: string }>(), bootstrap = b.state.bootstrap!,
    today = profileToday(now, bootstrap.profile.timezone),
    child = params.child ? bootstrap.children.find((one) => one.id === params.child) : timingChild(b.state, today);
  if (!child) return <Screen title="At this age" back><Notice>That baby’s profile is no longer available.</Notice></Screen>;
  const page = agePage(child.birth_date, { developmentDate: developmentDate(child, today), now, timeZone: bootstrap.profile.timezone }), name = child.name.trim();
  if (!page) return <Screen title={name || "At this age"} back>
    {child.birth_date && keyDate(child.birth_date) <= today ? <Notice>Nothing for this age yet.</Notice>
      : canChangeBaby(bootstrap, child) ? <>
        <Copy>{`Add ${name ? `${name}’s` : "the"} birth date to see what’s common at this age.`}</Copy>
        <Button title="Add the birth date" onPress={() => router.push({ pathname: "/child", params: { id: child.id, edit: "1" } })} />
      </> : <Notice>A parent adds the baby’s details, and this page fills in.</Notice>}
  </Screen>;
  return <AgeDetails child={child} page={page} now={now} today={today} />;
}

function AgeDetails({ child, page, now, today }: { child: Child; page: AgePage; now: Date; today: Date }) {
  const b = useBaby(), bootstrap = b.state.bootstrap!, timeZone = bootstrap.profile.timezone, todayKey = dayKey(today),
    // Feeds, diapers and sleep stop at 4, and nothing here polls: a late read changes a row's words, never the layout.
    careShown = !olderCareChild(child, today), care = useTodayCare({ child: child.id, poll: false, skip: !careShown }),
    growth = useGrowthCare(child.id), tips = useTimingTips(child, "now", 5, today, true),
    addVisit = useAddVisit(),
    parent = canChangeBaby(bootstrap, child), name = child.name.trim(), words = ageWords(child, today),
    title = name ? `${name} ${atAge(words)}` : atAge(words)[0].toUpperCase() + atAge(words).slice(1),
    visitInfo = useVisitInfo(b, growth.all.map((row) => row.data.event_id as string | undefined), growth.answer?.seq),
    facts = latestFacts([...care.all, ...growth.all], child, now,
      { timeZone, units: b.units, todayKey, care: careShown, visitInfo }),
    // A read that failed with nothing on this phone says so, rather than looking like no logs.
    careFailed = careShown && !!care.error && !facts.some((fact) => fact.key !== "weight"),
    // The weight from the birth details is always there, so it doesn't stand in for the logs.
    growthFailed = !!growth.error && !facts.some((fact) => fact.key === "weight" && fact.record),
    checkup = nextCheckup(pendingRecords(b.state), child, todayKey, timeZone), when = checkupWhen(checkup, todayKey),
    slots = [...(careShown ? ["feed", "diaper", "sleep"] as const : []), "weight"] as const,
    reading = (key: Latest["key"]) => !offline && (key === "weight" ? !growth.read && !growth.error : !care.read && !care.error),
    early = !!developmentDate(child, today), weeks = child.details?.weeks_at_birth,
    doctor = child.details?.doctor, question = ageQuestion(child, today),
    offline = b.online === false || b.unreachable,
    call = [...page.topics.call, ...(page.topics.call.some((line) => /trust your instinct/.test(line.text)) ? [] : [{ text: anyTimeWorried }])],
    sources = [...new Map([page.emergency, ...Object.values(page.topics).flat()].map((line) => [line.url, line])).values()];
  // Every event is read once on opening, as Well visits does, so a visit the other parent booked counts. Online, nothing
  // says "not booked yet" or offers to add it until that read is answered or fails. Offline, this phone's copy decides.
  const [looked, setLooked] = useState(false), calendarKnown = looked || offline;
  useEffect(() => {
    let active = true;
    void keepEvents(b).catch(() => false).then(() => { if (active) setLooked(true); });
    return () => { active = false; };
  }, []);
  const openFact = (record?: { id: string }) => router.push(record ? { pathname: "/record/[id]", params: { id: record.id } } : { pathname: "/growth", params: { child: child.id } });
  return <Screen title={title} subtitle={bornLine(child, today)} numericSubtitle back>
    <Section title="Right now">
      <Copy kind="small" tone="muted">The latest from the logs, with when.</Copy>
      <Grouped>
        {slots.map((key) => {
          const fact = facts.find((one) => one.key === key), icon = factIcons[key];
          // Still being read: the row keeps its place, quietly, so nothing below it moves when the answer comes.
          if (!fact) return reading(key) ? <Row key={key} title={placeholders[key]} detail="Checking the logs…" icon={icon} /> : null;
          return <Row key={key} title={fact.title} detail={fact.detail || undefined} numericTitle numericDetail wrap icon={icon} onPress={() => openFact(fact.record)} />;
        })}
        <Row title={checkup.day ? `Next visit ${checkup.booked ? "" : "around "}${shortDay(checkup.day, todayKey)}` : "Next visit"}
          detail={[checkup.title, checkup.booked ? "booked" : checkup.onCalendar ? "on your calendar" : calendarKnown ? "not booked yet" : ""].filter(Boolean).join(" · ")} numericTitle wrap icon="calendar-outline"
          onPress={() => checkup.booked ? router.push({ pathname: "/event/[id]", params: { id: checkup.booked.event_id, at: checkup.booked.original_start } })
            : router.push({ pathname: "/well-visits", params: { child: child.id } })} />
      </Grouped>
      {(careFailed || growthFailed) && <View style={{ gap: 4 }}>
        <Copy kind="small" tone="muted">The latest logs couldn’t be read, so some may be missing here.</Copy>
        <Button secondary title="Try again" busy={care.loading || growth.loading}
          onPress={() => { if (careFailed) void care.refresh({ keepError: true }); if (growthFailed) void growth.refresh({ keepError: true }); }} />
      </View>}
    </Section>
    {page.variant !== "school" && <Section title={`Common ${words === "Born today" ? "in the first days" : `around ${words}`}`}>
      <Copy kind="small" tone="muted">{typicalNote}</Copy>
      {(Object.keys(topicNames) as GuideTopic[]).filter((topic) => page.topics[topic].length).map((topic) => <View key={topic} style={{ gap: 4 }}>
        <Copy kind="label">{topicNames[topic]!}</Copy>
        {topic === "doing" && early && <Copy kind="small" tone="muted">{`${typeof weeks === "number" ? `Born at ${weeks} weeks` : "Born early"}, so “May start doing” counts from the due date.`}</Copy>}
        <Lines lines={page.topics[topic]} />
        {topic === "doing" && page.topics.doing.some((line) => line.cdc_words) && <Copy kind="small" tone="muted">{cdc.attribution}</Copy>}
      </View>)}
      {parent && asksWeeksAtBirth(child, today) &&
        <Button variant="ghost" title="Born early? Add weeks at birth" onPress={() => router.push({ pathname: "/child", params: { id: child.id, edit: "1", field: "weeks" } })} />}
    </Section>}
    <Section title="Next checkup">
      <View style={{ gap: 2 }}>
        <Copy kind="label">{checkup.title}</Copy>
        {!!when && <Copy numeric kind="small" tone="muted">{when}</Copy>}
      </View>
      <Lines lines={page.topics.checkup} />
      {parent && <Button secondary title="Write a question for it" icon="help-circle-outline" onPress={() => router.push({ pathname: "/edit", params: { kind: "question", child: child.id } })} />}
      {parent && calendarKnown && checkup.visit && !checkup.onCalendar && <Button secondary title="Add to calendar" icon="calendar-outline"
        onPress={() => void addVisit(checkup.visit!, child.id, checkup.day!, child.birth_date)} />}
    </Section>
    {page.topics.safety.length > 0 && <Section title="Keeping safe"><Lines lines={page.topics.safety} /></Section>}
    <Section title="When to call the doctor">
      <View>
        <Copy kind="label">{page.emergency.text}</Copy>
        <MedicalSource source={page.emergency.source} url={page.emergency.url} />
      </View>
      {call.map((line) => "url" in line ? <Lines key={line.text} lines={[line]} /> : <Copy key={line.text}>{line.text}</Copy>)}
      {doctor && babyDoctorListed(child) ? <CallContact line={{ key: "doctor", heading: `${name ? `${name}’s` : "The baby’s"} doctor`, contact: doctor }} />
        : parent ? <Button secondary title="Add the doctor’s number" icon="call-outline" onPress={() => router.push({ pathname: "/people", params: { doctor: child.id } })} />
        : <Copy kind="small" tone="muted">No doctor’s number saved yet. Help has the numbers your family saved.</Copy>}
    </Section>
    <Grouped>
      {parent && !isCaregiver(bootstrap) && askV2Active(bootstrap) && <Row title={`Ask about ${words === "Born today" ? "the first days" : words}`} wrap wrapDetail icon="sparkles-outline"
        detail={offline ? `“${question}” Ask needs a connection to answer.` : `“${question}”`} hint="Opens Ask with this question, not sent"
        onPress={() => router.push({ pathname: "/ask-entry", params: { question, child: child.id } })} />}
      <Row title={olderChild(child, today) ? "Firsts & memories" : "Milestones"} icon={kindIcon.milestone}
        detail={(calendarAge(child.birth_date, today)?.months ?? 0) < 2 ? "CDC’s list starts at 2 months" : "CDC’s list, and your keepsakes"}
        onPress={() => router.push({ pathname: "/milestones", params: { child: child.id } })} />
    </Grouped>
    <Section title="Saved for this age">
      {tips.rows.length ? <Grouped>
        {tips.rows.slice(0, 3).map((row) => <Row key={row.id} title={sourceTitle(row)} wrap icon="bookmark-outline"
          onPress={() => router.push({ pathname: "/record/[id]", params: { id: row.id } })} />)}
        {/* Saved's For now is about the baby Today shows: it's offered only when that's this baby. */}
        {tips.rows.length > 3 && timingChild(b.state, today)?.id === child.id && <Row title="See all in Saved" icon="bookmark-outline"
          onPress={() => router.navigate({ pathname: "/library", params: { view: "now", at: String(Date.now()) } })} />}
      </Grouped> : <Copy kind="small" tone="muted">Tips you save for this age show up here.</Copy>}
    </Section>
    <HealthNote />
    <Disclosure title="Sources" detail={`Read ${keyDate(ageGuide.read_on).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}. Not reviewed by a doctor.`}>
      <View>{sources.map((line) => <MedicalSource key={line.url} source={sourceName(line)} url={line.url} />)}</View>
    </Disclosure>
  </Screen>;
}

import { Text, View, useWindowDimensions } from "react-native";
import { router } from "expo-router";
import { useBaby } from "@/lib/context";
import type { Child } from "../lib/models";
import { findBag, packedLine } from "../lib/hospital-bag";
import { birthMoments, welcome } from "../lib/birth";
import { waitingFiles } from "../lib/concerns";
import { pregnancyProgress } from "../lib/timing";
import { startsShared } from "../lib/spaces";
import { callIf, dayOfLife, dayPlan, hiddenOnToday, todoDone, typicalNote, weekPlan, withHidden, type Sourced, type TodayCard, type Todo } from "../lib/this-week";
import { MedicalSource } from "./medical-source";
import { useExpectingVoice } from "./expecting-voice";
import { Button, Copy, Grouped, PressTarget, Row, Section, fonts, typeScale, useColors, useToast } from "./ui";

/** "Hide", top right of the section, with Undo. Buttons & cards brings it back, unless `said` names where else it is. */
function useHide(card: TodayCard, words: string, said = `${words} hidden. Buttons & cards brings it back.`) {
  const b = useBaby(), toast = useToast();
  const set = (hide: boolean) => b.commit((s) => ({ ...s, hiddenToday: withHidden(s.hiddenToday, card, hide) }));
  return {
    hidden: hiddenOnToday(b.state.hiddenToday, card),
    hide: () => void set(true).then(() => toast(said, { label: "Undo", onPress: () => void set(false) })),
  };
}
function HideLink({ label, onPress }: { label: string; onPress: () => void }) {
  const c = useColors(), { fontScale } = useWindowDimensions();
  return <PressTarget accessibilityRole="button" accessibilityLabel={label} hitSlop={8} onPress={onPress}
    style={{ minHeight: 44, minWidth: 44, justifyContent: "center", alignItems: "flex-end" }}>
    <Text key={fontScale} maxFontSizeMultiplier={0} style={{ ...typeScale.subhead, fontFamily: fonts.semibold, color: c.accentText }}>Hide</Text>
  </PressTarget>;
}
function Lines({ lines }: { lines: Sourced[] }) {
  return <View style={{ gap: 10 }}>{lines.map((line) => <View key={line.text} style={{ gap: 0 }}>
    <Copy>{line.text}</Copy>
    <MedicalSource source={line.source.name} url={line.source.url} />
  </View>)}</View>;
}
const icons = { bag: "bag-handle-outline", question: "help-circle-outline", baby_doctor: "medkit-outline", delivery: "call-outline" } as const;

/** Before the birth, from week 28: what to expect this week and a few things to get ready, each one tap from where she'd do it. */
export function ThisWeek({ child, today }: { child: Child; today: Date }) {
  const b = useBaby(), { hidden, hide } = useHide("this_week", "This week"),
    progress = child.due_date ? pregnancyProgress(child.due_date, today) : null, shown = !hidden && !!progress && !!weekPlan(progress.week),
    voice = useExpectingVoice(child, shown), plan = progress ? weekPlan(progress.week, voice) : null;
  if (hidden || !plan) return null;
  const bag = findBag(b.records);
  function open(item: Todo) {
    if (item.link === "bag") router.push("/hospital-bag");
    else if (item.link === "question") router.push({ pathname: "/edit", params: { kind: "question" } });
    // Both live in People to call: the baby's doctor in its Baby's doctor section, where she delivers on the list.
    else if (item.link === "baby_doctor") router.push({ pathname: "/people", params: { doctor: child.id } });
    else router.push("/people");
  }
  const detail = (item: Todo) => item.link === "bag" ? (bag ? packedLine(bag) : "A starter list to pack from")
    : todoDone(item, b.state.bootstrap, child) ? "Saved" : undefined;
  return <Section title="This week" action={<HideLink label="Hide This week" onPress={hide} />}>
    <Lines lines={plan.expect} />
    <Copy kind="small" tone="muted">Getting ready</Copy>
    <Grouped>
      {plan.prepare.map((item) => <Row key={item.id} wrap title={item.label} detail={detail(item)} numericDetail
        icon={todoDone(item, b.state.bootstrap, child) ? "checkmark-circle" : icons[item.link]} onPress={() => open(item)} />)}
    </Grouped>
  </Section>;
}

/** The first two weeks after the birth: "Day 3", what most babies do around now, and when to talk to the doctor. */
export function DayOfLife({ child, today }: { child: Child; today: Date }) {
  const { hidden, hide } = useHide("day_of_life", "These lines are"),
    day = child.birth_date ? dayOfLife(child.birth_date, today) : null, lines = day ? dayPlan(day, child.details?.feeding) : null;
  if (hidden || !day || !lines) return null;
  return <Section title={`Day ${day}`} action={<HideLink label={`Hide Day ${day}`} onPress={hide} />}>
    <Copy kind="small" tone="muted">{typicalNote}</Copy>
    <Lines lines={lines} />
    <View style={{ gap: 0 }}>
      <Copy kind="label">Talk to your baby’s doctor</Copy>
      <Copy kind="small">{callIf.text}</Copy>
      <MedicalSource source={callIf.source.name} url={callIf.source.url} />
    </View>
  </Section>;
}

/**
 * For the first two weeks after the birth, to a parent: two optional ways to add photos, each where it already lives.
 * Photos of the baby are a moment on the birth day, shared with the family as any moment is, and caregivers see them only
 * if she turns that on. Hospital papers go on the birth record, which only parents see. The birth's own Save never waits for either.
 */
export function BirthWelcome({ child, today, family }: { child: Child; today: Date; /** The baby is in a family, so who sees what is said. */ family: boolean }) {
  const b = useBaby(), name = child.name.trim(),
    // What she's added so far, counting those still uploading, so the row says it worked.
    count = birthMoments(b.records, child, b.state.bootstrap?.profile.timezone)
      .reduce((sum, row) => sum + (row.data.attachment_ids?.length ?? 0) + waitingFiles(b.state, row).length, 0), { hidden, hide } = useHide(`welcome:${child.id}`, "Welcome", `Hidden. ${name ? `${name}’s` : "The"} birth record is on ${name ? "their" : "your baby’s"} profile, with the hospital papers and photos.`),
    day = child.birth_date ? dayOfLife(child.birth_date, today) : null,
    // At the largest sizes "Welcome," alone is wider than the room beside Hide, so Hide goes under the rows instead.
    large = useWindowDimensions().fontScale >= 1.5;
  if (hidden || !day || day > 14) return null;
  return <Section title={welcome(name).replace(/\.$/, "")} action={large ? undefined : <HideLink label="Hide Welcome" onPress={hide} />}>
    <Copy kind="small" tone="muted">Add photos whenever you’re ready. Both are optional.</Copy>
    <Grouped>
      <Row wrap wrapDetail numericDetail title={`Photos of ${name || "your baby"}`} icon="camera-outline"
        detail={count ? `${count} photo${count === 1 ? "" : "s"} · Add more` : !family ? "Of the baby and what’s going on. Kept as a moment."
          // As her "New entries start as" says (#1017).
          : startsShared(b.state.bootstrap) ? "Of the baby and what’s going on. Shared with your family; caregivers only if you choose."
          : "Of the baby and what’s going on. Starts as Just me; you can share it when you save."}
        onPress={() => router.push({ pathname: "/edit", params: { kind: "journal", mode: "photo", born: "1", child: child.id } })} />
      <Row wrap wrapDetail title="Hospital papers" icon="document-text-outline" detail={family ? "Photos and PDFs of the papers. Only parents see them." : "Photos and PDFs of the papers, on the birth record."}
        onPress={() => router.push({ pathname: "/birth-record", params: { id: child.id } })} />
    </Grouped>
    {large && <Button variant="ghost" title="Hide" accessibilityLabel="Hide Welcome" onPress={hide} />}
  </Section>;
}

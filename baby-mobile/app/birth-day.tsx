import { useState } from "react";
import { View } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { useBaby } from "@/lib/context";
import { friendlyTime } from "../lib/care-format";
import { canChangeBaby, familySpaces } from "../lib/spaces";
import { birthDayLines, birthSteps, bornAt, otherSuggestions } from "../lib/birth-day";
import { BirthDaySteps, StepEditor, useBirthDayLog } from "../components/birth-day";
import { useMinuteClock } from "../components/care-glance";
import { Button, Copy, Field, Grouped, Notice, Row, Screen, Section } from "@/components/ui";

/**
 * The birth day as it happens (Kami, Dec 9): one tap logs each step at this minute, and a logged one opens to fix its
 * time. Every change opens under what she tapped, never over it (UI-07). Parents only, as the birth record is.
 */
export default function BirthDay() {
  const b = useBaby(), now = useMinuteClock(), { child: id, edit } = useLocalSearchParams<{ child?: string; edit?: string }>(), bootstrap = b.state.bootstrap!,
    timeZone = bootstrap.profile.timezone, child = bootstrap.children.find((one) => one.id === id) ?? null,
    [editing, setEditing] = useState<string | null>(edit ?? null), [text, setText] = useState(""), log = useBirthDayLog(child);
  if (!child) return <Screen title="Birth day" back><Notice>This baby isn’t on this phone.</Notice></Screen>;
  if (!canChangeBaby(bootstrap, child)) return <Screen title="Birth day" back><Notice>Only a parent can see and change the birth day.</Notice></Screen>;
  const steps = birthSteps(b.records, child.id), others = steps.filter((row) => row.data.birth_step === "other"), open = steps.find((row) => row.id === editing),
    family = familySpaces(bootstrap).some((space) => space.id === child.space_id);
  const add = async () => { if (await log("other", text)) setText(""); };
  return <Screen title="Birth day" back lowToasts>
    <Copy tone="muted">{`Tap each one as it happens. It keeps the time now, and you can change it after.${family ? " Both parents see this; caregivers don’t." : ""}`}</Copy>
    <BirthDaySteps child={child} onEdit={(row) => setEditing(row.id)} />
    {!!open && open.data.birth_step !== "other" && <StepEditor row={open} onDone={() => setEditing(null)} />}
    {birthDayLines(steps, bornAt(child, timeZone), child.name).map((line) => <Copy key={line} kind="label">{line}</Copy>)}
    <Section title="Something else happened">
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {otherSuggestions.map((title) => <Button key={title} secondary title={title} onPress={() => void log("other", title)} />)}
      </View>
      <Field label="Something else" value={text} onChange={setText} placeholder="What happened" maxLength={80} returnKeyType="done" onSubmit={() => void add()} />
      <Button secondary icon="time-outline" title="Log it now" disabled={!text.trim()} onPress={() => void add()} />
      {/* What she's logged goes under the buttons, so a new one never pushes them down. */}
      {others.length > 0 && <Grouped>{others.map((row) => <Row key={row.id} title={row.title} icon="time-outline" numericDetail detailLines={1}
        detail={`${friendlyTime(row.occurred_at, now, timeZone)} · Tap to change`} onPress={() => setEditing(row.id)} />)}</Grouped>}
      {open?.data.birth_step === "other" && <StepEditor row={open} onDone={() => setEditing(null)} />}
    </Section>
  </Screen>;
}

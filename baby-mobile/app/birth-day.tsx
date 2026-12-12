import { useState } from "react";
import { View } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { useBaby } from "@/lib/context";
import { friendlyTime } from "../lib/care-format";
import { canChangeBaby, familySpaces } from "../lib/spaces";
import { birthDayLines, birthSteps, bornAt, isWaterStep, otherSuggestions, repeatedSteps, waterWords } from "../lib/birth-day";
import { laborView } from "../lib/labor";
import { pregnancyProgress, profileToday } from "../lib/timing";
import { BirthDaySteps, StepEditor, useBirthDayLog } from "../components/birth-day";
import { useMinuteClock } from "../components/care-glance";
import { Button, Copy, Field, Grouped, Notice, Row, Screen, Section } from "@/components/ui";

/**
 * The birth day as it happens (Kami, Dec 9): one tap logs each step at this minute, and a logged one opens a sheet to fix
 * its time. Nothing on the page moves when it opens (UI-07). Parents only, as the birth record is.
 */
export default function BirthDay() {
  const b = useBaby(), now = useMinuteClock(), { child: id, edit } = useLocalSearchParams<{ child?: string; edit?: string }>(), bootstrap = b.state.bootstrap!,
    timeZone = bootstrap.profile.timezone, child = bootstrap.children.find((one) => one.id === id) ?? null,
    [editing, setEditing] = useState<string | null>(edit ?? null), [text, setText] = useState(""), log = useBirthDayLog(child),
    [justLogged, setJustLogged] = useState<string | null>(null);
  if (!child) return <Screen title="Birth day" back><Notice>This baby isn’t on this phone.</Notice></Screen>;
  if (!canChangeBaby(bootstrap, child)) return <Screen title="Birth day" back><Notice>Only a parent can see and change the birth day.</Notice></Screen>;
  // Her own moments, and a fixed step logged twice (both parents tapped it), so the second can be changed here too.
  const steps = birthSteps(b.records, child.id), repeated = new Set(repeatedSteps(steps)),
    others = steps.filter((row) => row.data.birth_step === "other" || repeated.has(row)), open = steps.find((row) => row.id === editing),
    family = familySpaces(bootstrap).some((space) => space.id === child.space_id);
  // The water breaking opens its sheet straight away, for amount, color and odor, however she logged it.
  const logOther = async (title: string) => {
    const id = await log("other", title);
    if (id && isWaterStep({ kind: "journal", title, data: { birth_step: "other" } })) { setJustLogged(id); setEditing(id); }
    return id;
  };
  const add = async () => { if (await logOther(text)) setText(""); };
  // Who's reading, from what the family has said (`laborView`) and its active parents as last read, as the contraction
  // screen has them; known at the first draw, so the call line's words never change after the sheet opens (UI-07).
  const parents = familySpaces(bootstrap).find((space) => space.id === child.space_id)?.parents,
    members = parents ? parents.map((app_user_id) => ({ app_user_id, role: "parent" as const, status: "active" as const })) : null,
    voice = laborView(child, b.owner, bootstrap.people, { inFamily: family, members }).voice,
    week = child.due_date ? pregnancyProgress(child.due_date, profileToday(now, timeZone))?.week : undefined;
  return <Screen title="Birth day" back lowToasts>
    <Copy tone="muted">{`Tap each one as it happens. It keeps the time now, and you can change it after.${family ? " Both parents see this; caregivers don’t." : ""}`}</Copy>
    <BirthDaySteps child={child} onEdit={(row) => setEditing(row.id)} />
    {birthDayLines(steps, bornAt(child, timeZone), child.name).map((line) => <Copy key={line} kind="label">{line}</Copy>)}
    <Section title="Something else happened">
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {otherSuggestions.map((title) => <Button key={title} secondary title={title} onPress={() => void logOther(title)} />)}
      </View>
      <Field label="Something else" value={text} onChange={setText} placeholder="What happened" maxLength={80} returnKeyType="done" onSubmit={() => void add()} />
      <Button secondary icon="time-outline" title="Log it now" disabled={!text.trim()} onPress={() => void add()} />
      {/* What she's logged goes under the buttons, so a new one never pushes them down. */}
      {others.length > 0 && <Grouped>{others.map((row) => <Row key={row.id} title={row.title} icon="time-outline" numericDetail detailLines={1}
        detail={`${friendlyTime(row.occurred_at, now, timeZone)} · ${(isWaterStep(row) && waterWords(row.data.water)) || "Tap to change"}`} onPress={() => setEditing(row.id)} />)}</Grouped>}
    </Section>
    {!!open && <StepEditor key={open.id} row={open} week={week} voice={voice} call={!child.birth_date} logged={open.id === justLogged} onDone={() => { setEditing(null); setJustLogged(null); }} />}
  </Screen>;
}

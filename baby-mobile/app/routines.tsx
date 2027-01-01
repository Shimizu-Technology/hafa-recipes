import { toggleChecklistItem } from "../lib/checklist-toggle";
import { useState } from "react";
import { router, useLocalSearchParams } from "expo-router";
import { View } from "react-native";
import * as Crypto from "expo-crypto";
import { useBaby } from "@/lib/context";
import type { BabyRecord } from "@/lib/models";
import { messageFor } from "@/lib/models";
import { Button, Card, Choice, Copy, Empty, Notice, Row, Screen, Section } from "@/components/ui";
import { friendlyTime } from "@/lib/care-format";
import { ChildFilter, everyBaby } from "@/components/child-filter";
import { SyncStatus } from "@/components/sync-status";
import { FirstWeekSheet } from "@/components/first-week-sheet";
import { findBag, isBag, packedLine } from "../lib/hospital-bag";
import { doneLine, findFirstWeek, isFirstWeek, startableBabies } from "../lib/first-week";
import { writeFor } from "../lib/entry-shape";
import { assignmentLabel } from "../lib/spaces";
import { HeaderPill } from "../components/tab-stack";
export default function Routines() {
  const b = useBaby(), params = useLocalSearchParams<{ start?: string; child?: string }>();
  // A child's home opens it on that child (#1206). One whose profile has gone, or who this account no longer sees, isn't guessed at.
  if (params.child && params.child !== everyBaby && !b.state.bootstrap?.children.some((one) => one.id === params.child)) {
    return <Screen title="Lists & routines" back>
      <Notice>That baby’s profile is no longer available. Open Lists & routines to see the lists you can still use.</Notice>
      <Button secondary title="Open Lists & routines" onPress={() => router.replace("/routines")} />
    </Screen>;
  }
  // Everything, chosen on a page opened for one baby, stays everyone's here, whoever is selected elsewhere.
  return <AvailableRoutines scoped={params.child === everyBaby ? null : params.child || undefined} />;
}

function AvailableRoutines({ scoped }: { scoped?: string | null }) {
  const b = useBaby(), params = useLocalSearchParams<{ start?: string; child?: string }>(),
    [error, setError] = useState(""),
    // Search opens it straight on the preview, for the baby Today showed; nothing is saved until she says so.
    [startingWeek, setStartingWeek] = useState(params.start === "first-week"),
    // The hospital bag has its own screen, grouped the way it's packed; here it's one row.
    bag = findBag(b.records),
    // A baby's lists are those for that baby and those for no baby in particular, as Journal shows them.
    shown = scoped === undefined ? b.state.selectedChild : scoped,
    routines = b.records.filter(
      (r) => r.kind === "routine" && !isBag(r) && (!shown || !r.child_id || r.child_id === shown)
    ),
    babies = b.state.bootstrap?.children ?? [], shownBaby = babies.length > 1 ? babies.find((one) => one.id === shown) : undefined,
    // The list for the baby in view: the one Search or a child's home named, the one filtered to, or the only one.
    weekChild = shown ?? (babies.length === 1 ? babies[0].id : null),
    create = () => router.push({ pathname: "/edit", params: writeFor({ kind: "routine" }, scoped === undefined && babies.length > 1 && !shown ? null : scoped) }),
    week = weekChild ? findFirstWeek(b.records, weekChild) : undefined,
    canStartWeek = startableBabies(b.state.bootstrap).length > 0;
  async function toggle(record: BabyRecord, id: string) {
    try {
      setError("");
      const changeId = Crypto.randomUUID();
      await b.commit(state => toggleChecklistItem(state, record, id, changeId));
      void b.sync();
    } catch (e) {
      setError(messageFor(e));
    }
  }
  function routineSubject(r: BabyRecord) {
    if (!r.child_id) return "No child assigned";
    const child = babies.find(one => one.id === r.child_id);
    return child ? assignmentLabel(child, b.state.bootstrap!) : "Profile no longer available";
  }
  return (
    <Screen
      title="Lists & routines"
      back
      onRefresh={() => b.sync()}
      subtitle="Plans you choose. Reminders you control."
      action={
        routines.length > 0 && <HeaderPill
          title="Create"
          onPress={create}
        />
      }
    >
      {/* What needs her stays up top; the quiet line is at the end, so ticking an item never moves the list. */}
      <SyncStatus only="alerts" />
      {/* One row that scrolls, as on Journal and Care logs, so long or dated names never wrap the list down (UI-01). */}
      <ChildFilter scroll chosen={scoped} onChoose={scoped !== undefined ? (id) => router.setParams({ child: id || everyBaby }) : undefined} />
      {/* Several babies: whose lists these are, or that they're everyone's. The same line either way, so a chip moves nothing. */}
      {babies.length > 1 && <Copy kind="small" tone="muted">{shownBaby ? `Lists for ${assignmentLabel(shownBaby, b.state.bootstrap!)}, and those for no baby in particular.` : "Every baby’s lists, and those for no baby in particular."}</Copy>}
      {!!error && <Notice error>{error}</Notice>}
      {/* The bag is for no baby in particular, and says so with several. */}
      <Row title="Hospital bag" numericDetail detail={[babies.length > 1 && "No child assigned", bag ? packedLine(bag) : "A starter list to pack from"].filter(Boolean).join(" · ")} icon="bag-handle-outline"
        onPress={() => router.push("/hospital-bag")} />
      {week ? <Row title="First week" numericDetail detail={doneLine(week)} icon="home-outline"
        onPress={() => router.push({ pathname: "/record/[id]", params: { id: week.id } })} />
        : canStartWeek && <Row title="First week" detail="A starter list for coming home" icon="home-outline" onPress={() => setStartingWeek(true)} />}
      {startingWeek && canStartWeek && <FirstWeekSheet child={weekChild} onClose={() => { setStartingWeek(false); if (params.start) router.setParams({ start: undefined }); }} />}
      {routines.length ? (
        <Section title="Your routines">
          {routines.map((r) => (
            <Card key={r.id}>
              <Copy kind="heading">{r.title}</Copy>
              {babies.length > 1 && <Copy kind="small" tone="muted">{routineSubject(r)}</Copy>}
              {!!r.body && <Copy tone="muted">{r.body}</Copy>}
              {isFirstWeek(r) && <Copy kind="small" tone="muted">{doneLine(r)}</Copy>}
              {(r.data.items ?? []).map((i) => (
                <Choice key={i.id} label={i.label} selected={i.done} onPress={() => void toggle(r, i.id)} />
              ))}
              <Copy kind="small" tone="muted">
                {r.data.enabled && r.data.reminder_at
                  ? r.data.routine_type === "checklist" && r.data.items?.length && r.data.items.every((item) => item.done)
                    ? "Checklist complete. Reminders are paused."
                    : `Reminder ${friendlyTime(r.data.reminder_at)}${r.data.repeat === "daily" ? " · daily" : r.data.repeat === "weekly" ? " · weekly" : ""}`
                  : "No active reminders"}
              </Copy>
              <Button
                variant="ghost"
                title="Review or edit"
                onPress={() => router.push({ pathname: "/record/[id]", params: { id: r.id } })}
              />
            </Card>
          ))}
        </Section>
      ) : (
        <Empty
          icon="checkmark-circle-outline"
          title="Make room for what helps."
          body="Appointment prep, an evening routine, or any list you have chosen. Nothing is activated for you."
          action={
            <Button
              secondary
              title="Create your first routine"
              onPress={create}
            />
          }
        />
      )}

      <Row
        title="Have a schedule in a photo?"
        detail="Save it to your library to keep it with your records."
        icon="document-outline"
        onPress={() => router.push({ pathname: "/edit", params: { kind: "source" } })}
      />
      <SyncStatus only="line" />
    </Screen>
  );
}

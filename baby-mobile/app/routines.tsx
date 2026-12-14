import { useState } from "react";
import { router, useLocalSearchParams } from "expo-router";
import { View } from "react-native";
import * as Crypto from "expo-crypto";
import { useBaby } from "@/lib/context";
import type { BabyRecord } from "@/lib/models";
import { messageFor } from "@/lib/models";
import { Button, HeaderAction, Card, Choice, Copy, Empty, Notice, Row, Screen, Section } from "@/components/ui";
import { friendlyTime } from "@/lib/care-format";
import { ChildFilter } from "@/components/child-filter";
import { SyncStatus } from "@/components/sync-status";
import { FirstWeekSheet } from "@/components/first-week-sheet";
import { findBag, isBag, packedLine } from "../lib/hospital-bag";
import { doneLine, findFirstWeek, isFirstWeek, startableBabies } from "../lib/first-week";
export default function Routines() {
  const b = useBaby(), params = useLocalSearchParams<{ start?: string; child?: string }>(),
    [error, setError] = useState(""),
    // Search opens it straight on the preview, for the baby Today showed; nothing is saved until she says so.
    [startingWeek, setStartingWeek] = useState(params.start === "first-week"),
    // The hospital bag has its own screen, grouped the way it's packed; here it's one row.
    bag = findBag(b.records),
    routines = b.records.filter(
      (r) => r.kind === "routine" && !isBag(r) && (!b.state.selectedChild || !r.child_id || r.child_id === b.state.selectedChild)
    ),
    // The list for the baby in view: the one Search named, the one filtered to, or the only one.
    weekChild = (startingWeek && params.start === "first-week" ? params.child : undefined) ?? b.state.selectedChild ?? (b.state.bootstrap?.children.length === 1 ? b.state.bootstrap.children[0].id : null),
    week = weekChild ? findFirstWeek(b.records, weekChild) : undefined,
    canStartWeek = startableBabies(b.state.bootstrap).length > 0;
  async function toggle(record: BabyRecord, id: string) {
    try {
      await b.queue({
        id: Crypto.randomUUID(),
        generation: b.state.bootstrap!.generation,
        type: "save",
        record: {
          ...record,
          data: {
            ...record.data,
            items: record.data.items?.map((item) => (item.id === id ? { ...item, done: !item.done } : item)),
          },
        },
        files: [],
      });
    } catch (e) {
      setError(messageFor(e));
    }
  }
  return (
    <Screen
      title="Lists & routines"
      back
      onRefresh={() => b.sync()}
      subtitle="Plans you choose. Reminders you control."
      action={
        routines.length > 0 && <HeaderAction
          title="Create"
          onPress={() => router.push({ pathname: "/edit", params: { kind: "routine" } })}
        />
      }
    >
      {/* What needs her stays up top; the quiet line is at the end, so ticking an item never moves the list. */}
      <SyncStatus only="alerts" />
      <ChildFilter />
      {!!error && <Notice error>{error}</Notice>}
      <Row title="Hospital bag" numericDetail detail={bag ? packedLine(bag) : "A starter list to pack from"} icon="bag-handle-outline"
        onPress={() => router.push("/hospital-bag")} />
      {week ? <Row title="First week" numericDetail detail={doneLine(week)} icon="home-outline"
        onPress={() => router.push({ pathname: "/record/[id]", params: { id: week.id } })} />
        : canStartWeek && <Row title="First week" detail="A starter list for coming home" icon="home-outline" onPress={() => setStartingWeek(true)} />}
      {startingWeek && canStartWeek && <FirstWeekSheet child={weekChild} onClose={() => { setStartingWeek(false); if (params.start) router.setParams({ start: undefined, child: undefined }); }} />}
      {routines.length ? (
        <Section title="Your routines">
          {routines.map((r) => (
            <Card key={r.id}>
              <Copy kind="heading">{r.title}</Copy>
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
              onPress={() => router.push({ pathname: "/edit", params: { kind: "routine" } })}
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

import { useState } from "react";
import { router, useLocalSearchParams } from "expo-router";
import { Switch, Text, View, useWindowDimensions } from "react-native";
import { Chips, Copy, Grouped, Icon, Row, Screen, fonts, typeScale, useColors , Notice } from "@/components/ui";
import { SyncStatus } from "@/components/sync-status";
import { useBaby } from "@/lib/context";
import { setTracking } from "@/lib/quick-care";
import { profileToday, timingChild, trackerStage } from "@/lib/timing";
import { listedFor, listedWhileOn, trackerOnForChild, trackersFor, trackingKey, type Tracker } from "../lib/trackers";
import { babyLabel, canAddBaby, canChangeBaby, remindersOn } from "../lib/spaces";
import { hiddenOnToday, withHidden } from "../lib/this-week";
import { olderCareChild } from "../lib/child-home";

function Line({ tracker, on, onChange }: { tracker: Pick<Tracker, "icon" | "label">; on: boolean; onChange: (on: boolean) => void }) {
  const c = useColors(), { fontScale } = useWindowDimensions();
  // At the largest sizes a long name needs the whole row, so the switch goes under it.
  const stacked = fontScale >= 2;
  return <View style={{ flexDirection: stacked ? "column" : "row", alignItems: stacked ? "flex-start" : "center", gap: stacked ? 8 : 12, minHeight: 56, paddingVertical: 8, paddingHorizontal: 16 }}>
    {!stacked && <Icon name={tracker.icon} size={20} color={c.placeholderInk} />}
    <Text key={fontScale} maxFontSizeMultiplier={0} style={{ ...(stacked ? {} : { flex: 1, minWidth: 0 }), ...typeScale.headline, fontFamily: fonts.semibold, color: c.text }}>{tracker.label}</Text>
    <Switch accessibilityLabel={tracker.label} value={on} onValueChange={onChange} trackColor={{ true: c.action }} />
  </View>;
}

/** A plain list of switches, per baby. Off hides a button; nothing logged goes anywhere. */
export default function WhatShows() {
  const b = useBaby(), params = useLocalSearchParams<{ child?: string }>(), bootstrap = b.state.bootstrap!, children = bootstrap.children,
    today = profileToday(new Date(), bootstrap.profile.timezone),
    [picked, setPicked] = useState(params.child),
    child = children.find((one) => one.id === picked) ?? timingChild(b.state, today);
  // The API takes a switch only from a parent of that baby, so this doesn't offer it.
  if (child ? !canChangeBaby(bootstrap, child) : !canAddBaby(bootstrap)) return <Screen title="Buttons & cards" back><Notice>A parent chooses what shows for this baby.</Notice>{remindersOn(bootstrap) && <Row title="Reminders" detail="Choose what notifies you" icon="alarm-outline" onPress={() => router.push("/reminders")} />}</Screen>;
  if (!child) return <Screen title="Buttons & cards" back>
    <Row title="Set up your baby" detail="Then choose what shows" icon="person-add-outline" onPress={() => router.push("/child")} />
  </Screen>;
  // Note is Add's now; it stays here only while it's on, so its tile can go. Custom stays.
  const stage = trackerStage(child, today), older = olderCareChild(child, today),
    isOn = (tracker: Tracker) => trackerOnForChild(tracker, stage, child, today),
    listed = trackersFor(stage).filter((tracker) => listedWhileOn(tracker, isOn(tracker))),
    group = (title: string, rows: Tracker[]) => <View style={{ gap: 8 }}>
      <Copy kind="small" tone="muted">{title}</Copy>
      <Grouped separatorInset={48}>{rows.map((tracker) => <Line key={tracker.id} tracker={tracker} on={isOn(tracker)} onChange={(on) => void setTracking(b, child, { [trackingKey(tracker.id, stage)]: on })} />)}</Grouped>
    </View>;
  return <Screen title="Buttons & cards" back>
    <Copy tone="muted">What’s on gets a button on Today and Tracker. Off only hides the button: everything logged stays in Tracker, Stats, the doctor summary and history, and Add always has it all.</Copy>
    {/* What needs her (a change the API refused, sign-in) stays up top. The quiet line is at the end, so a switch's "Saved on this phone" never moves the list. */}
    <SyncStatus only="alerts" />
    {children.length > 1 && <Chips label="Baby" value={child.id} options={children.map((one) => ({ label: babyLabel(one, bootstrap), value: one.id }))} onChange={setPicked} />}
    {group(`For ${babyLabel(child, bootstrap)}`, listed.filter((tracker) => listedFor(tracker) === "baby"))}
    {group("For you", listed.filter((tracker) => listedFor(tracker) === "her"))}
    {/* Kept on this phone. This week and First two weeks hide from their own card and come back here; the Photos row has no Hide, so it's switched off only here. */}
    <View style={{ gap: 8 }}>
      <Copy kind="small" tone="muted">On Today</Copy>
      <Grouped separatorInset={48}>{[...(stage === "expecting" ? [["this_week", "This week: what to expect and get ready"]] as const
        : older ? [] : [["day_of_life", "First two weeks: what most babies do"]] as const), [`photos:${child.id}`, "Photos & papers, until you choose some photos for Today"] as const].map(([card, label]) =>
        <Line key={card} tracker={{ label, icon: "sunny-outline" }} on={!hiddenOnToday(b.state.hiddenToday, card)}
          onChange={(on) => void b.commit((s) => ({ ...s, hiddenToday: withHidden(s.hiddenToday, card, !on) }))} />)}</Grouped>
    </View>
    {remindersOn(bootstrap) && <Row title="Reminders" detail="Choose what notifies you, and quiet hours" icon="alarm-outline" onPress={() => router.push("/reminders")} />}
    <SyncStatus only="line" />
  </Screen>;
}

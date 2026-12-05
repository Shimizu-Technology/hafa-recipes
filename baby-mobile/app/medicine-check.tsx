import { useEffect, useRef, useState } from "react";
import { useLocalSearchParams } from "expo-router";
import { AppState, Linking, Platform, Switch, Text, View, useWindowDimensions } from "react-native";
import * as Notifications from "expo-notifications";
import { useBaby } from "@/lib/context";
import { checkFor, medicineRemindersFor, withCheck } from "@/lib/medicine-checks";
import { reconcileMedicineReminders } from "@/lib/reminders";
import { askToNotify, medicineReason } from "@/lib/reminder-permission";
import { Button, Copy, Grouped, Notice, Row, Screen, Section, fonts, typeScale, useColors } from "@/components/ui";
import { TimeField } from "@/components/time-field";

/** One medicine's daily check, on this phone, for this person. Off unless she turns it on; it never holds a dose or a schedule. */
export default function MedicineCheck() {
  const b = useBaby(), c = useColors(), { fontScale } = useWindowDimensions(),
    params = useLocalSearchParams<{ child?: string; name?: string }>(), childId = params.child ?? "", name = (params.name ?? "").trim(),
    child = b.state.bootstrap!.children.find((one) => one.id === childId),
    check = checkFor(b.state.medicineChecks, childId, name),
    [denied, setDenied] = useState(false), [opening, setOpening] = useState("");
  const reminding = !!check?.remind_at, latest = useRef(b);
  latest.current = b;
  useEffect(() => {
    if (Platform.OS === "web" || !reminding) return;
    /** What the phone allows now, read again on coming back from Settings. Allowed there, the reminder is held at once. */
    const look = () => void Notifications.getPermissionsAsync().then((now) => {
      setDenied(!now.granted);
      if (now.granted) void reconcileMedicineReminders(latest.current.owner, medicineRemindersFor(latest.current.state));
    }).catch(() => undefined);
    look();
    const app = AppState.addEventListener("change", (status) => { if (status === "active") look(); });
    return () => app.remove();
  }, [reminding]);
  if (!child || !name) return <Screen title="Daily check" back><Notice>This medicine isn’t on this phone anymore.</Notice></Screen>;
  const save = (next: { remind_at?: string | null } | null) => b.commit((state) => ({ ...state, medicineChecks: withCheck(state.medicineChecks, childId, name, next) }));
  const remindAt = async (clock: string) => {
    // "Not now" leaves the reminder where it was. Refused at the phone, it still saves: Today shows the check anyway.
    const answer = await askToNotify("medicine_check", medicineReason);
    if (answer === "later") return;
    await save({ remind_at: clock });
    setDenied(answer === "denied");
  };
  const stacked = fontScale >= 2;
  return <Screen title={name} back>
    <Copy tone="muted">{`Shows on Today whether ${name} was logged today. It keeps only what you log, and never suggests a dose or a time. Follow your doctor’s or the label’s instructions.`}</Copy>
    <Grouped separatorInset={16}>
      <View style={{ flexDirection: stacked ? "column" : "row", alignItems: stacked ? "flex-start" : "center", gap: stacked ? 8 : 12, minHeight: 56, paddingVertical: 8, paddingHorizontal: 16 }}>
        <Text key={fontScale} maxFontSizeMultiplier={0} style={{ ...(stacked ? {} : { flex: 1, minWidth: 0 }), ...typeScale.headline, fontFamily: fonts.semibold, color: c.text }}>Check daily</Text>
        <Switch accessibilityLabel="Check daily" value={!!check} onValueChange={(on) => void save(on ? { remind_at: null } : null)} trackColor={{ true: c.action }} />
      </View>
    </Grouped>
    {!!check && <Section title="Reminder">
      <Copy kind="small" tone="muted">Optional, and only on this phone. Today’s is skipped once this phone knows it was logged.</Copy>
      <TimeField label="Remind me at" value={check.remind_at ?? null} placeholder="No reminder" onChange={(clock) => void remindAt(clock)} />
      {!!check.remind_at && <Button variant="ghost" title="No reminder" onPress={() => void save({ remind_at: null })} />}
      {denied && !!check.remind_at && <View style={{ gap: 8 }}>
        <Notice>Notifications are off for Håfa Baby on this phone, so the check only shows on Today.</Notice>
        <Row title="Open notification settings" icon="notifications-outline" onPress={() => void Linking.openSettings().catch(() => setOpening("Open your phone’s Settings to change notification permissions."))} />
        {!!opening && <Copy kind="small" tone="muted">{opening}</Copy>}
      </View>}
    </Section>}
    <Copy kind="small" tone="muted">Kept on this phone for you. Turning it off hides nothing: every dose stays in Care history and the doctor summary.</Copy>
  </Screen>;
}

import { deviceWorkCount, recoverySummary, widgetTapSummary } from "@/lib/outbox";
import { useRef, useState } from "react";
import { Alert, View } from "react-native";
import { Redirect, Stack, router, useLocalSearchParams } from "expo-router";
import Constants from "expo-constants";
import { useBaby } from "@/lib/context";
import { messageFor } from "@/lib/models";
import { Button, Chips, Choice, Copy, Grouped, Row, Screen, sectionHeadingLimit, useColors, useToast } from "@/components/ui";
import { SettingsGroup } from "@/components/settings-group";
import { NotificationsRow } from "@/components/notifications-row";
import { CareActions, headerActions, initials } from "@/components/tab-stack";
import { removedWarning, waitingShareCount, useWaitingShareCount } from "@/lib/waiting-shares";
import { peopleEditable } from "../lib/contacts";
import { babyDetailLine } from "@/lib/child-setup";
import { careTapCount } from "@/lib/care-widget";
import { runningUpdateLabel } from "@/lib/app-update";
import { unassignedCount, unassignedEntries, unassignedLine } from "../lib/unassigned";
import { babyLabel, canAddBaby, canChangeBaby, familyOpen, familySpaces, remindersOn, startsShared } from "../lib/spaces";

/** Her initials, in the same blush tile as the icons on the rows under it. */
function InitialsTile({ text }: { text: string }) {
  const c = useColors();
  return <View style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
    <View style={{ minWidth: 40, minHeight: 40, paddingHorizontal: 4, borderRadius: 20, backgroundColor: c.placeholder, alignItems: "center", justifyContent: "center" }}>
      <Copy fit kind="label" tone="accent" limit={1.4}>{text}</Copy>
    </View>
  </View>;
}
export default function Settings() {
  const b = useBaby(), waiting = useWaitingShareCount(), widgetTaps = careTapCount(b.owner),
    // Widget taps alone shouldn't read "0 pending changes".
    recovery = [!b.state.outbox.length && !b.state.heldDrafts?.length && widgetTaps !== 0 ? "" : recoverySummary(b.state), widgetTapSummary(widgetTaps)]
      .filter(Boolean).join(" · "),
    profile = b.state.bootstrap!.profile,
    toast = useToast(),
    [busy, setBusy] = useState(false),
    working = useRef(false);
  const { section } = useLocalSearchParams<{ section?: string }>();
  async function run(action: () => Promise<void>) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    try {
      await action();
    } catch (e) {
      // A toast, where she is: the button that failed may be far down the page, and nothing above it moves (UI-07).
      toast(messageFor(e));
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  // Ask's "Review AI permission" and any older link. Replaced, so Back returns to where it came from.
  if (section === "ai") return <Redirect href="/privacy-data" />;
  const name = profile.display_name.trim(), letters = initials(name),
    // Each opens their overview, which a caregiver may read too; only a parent's has Edit details.
    babies = b.state.bootstrap!.children,
    addable = canAddBaby(b.state.bootstrap);
  return (
    <Screen title="Settings" back>
      <Stack.Screen options={headerActions(<CareActions />)} />
      <Grouped>
        {name ? <Row title={name} detail="Your details" {...(letters ? { leading: <InitialsTile text={letters} /> } : { icon: "person-outline" as const })} onPress={() => router.push("/profile")} />
          : <Row title="Add your name" detail={familyOpen(b.state.bootstrap) ? "So your family can see who logged what" : "It puts your initials at the top of the app"} icon="person-add-outline" onPress={() => router.push("/profile")} />}
        <Row title="Help" detail="Urgent warning signs and numbers to call" icon="medkit-outline" onPress={() => router.push("/help")} />
        {peopleEditable(b.state.bootstrap) && <Row title="People to call" detail="On Help and the contraction call sheet" icon="call-outline" onPress={() => router.push("/people")} />}
      </Grouped>
      {(addable || babies.length > 0) && <SettingsGroup title="Your children">
        {babies.map((child) => (
          <Row
            key={child.id}
            title={babyLabel(child, b.state.bootstrap)}
            numericDetail
            detail={babyDetailLine(child, canChangeBaby(b.state.bootstrap, child))}
            icon="person-outline"
            onPress={() => router.push({ pathname: "/child", params: { id: child.id } })}
          />
        ))}
        {addable && <Row title="Add a child" icon="add" onPress={() => router.push("/child")} />}
        {/* Older photos and care on no baby, for a parent to give each one a baby (#1207). Before and after a sibling. */}
        {addable && babies.length > 0 && <Row title="No child assigned" numericDetail detail={unassignedLine(unassignedCount(unassignedEntries(b.state.bootstrap, b.records)))}
          icon="help-circle-outline" onPress={() => router.push("/unassigned")} />}
      </SettingsGroup>}
      <View style={{ gap: 8 }}>
        <Copy kind="heading" limit={sectionHeadingLimit}>Units</Copy>
        <Chips label="Display units" value={b.units} disabled={busy} onChange={(choice) => {
          if ((choice === "metric" || choice === "us") && choice !== b.units) void run(() => b.setUnits(choice));
        }} options={[{ value: "metric", label: "Metric (g/kg, cm)" }, { value: "us", label: "US (lb oz, in)" }]} />
        <Copy kind="small" tone="muted">Bottles, pumping and temperature start here too, then in the unit you used last.</Copy>
      </View>
      {/* Hers alone: the other parent sets their own (#989). Only where the write screen starts, so nothing saved moves. */}
      {familySpaces(b.state.bootstrap)[0]?.role === "parent" && <View accessibilityRole="radiogroup" style={{ gap: 10 }}>
        <Copy kind="heading" limit={sectionHeadingLimit}>Sharing</Copy>
        <Copy kind="small">New entries start as</Copy>
        {[true, false].map((shared) => <Choice key={String(shared)} radio label={shared ? "Family" : "Just me"} detail={shared ? "The parents in your family can read them." : "Only you can read them."}
          selected={startsShared(b.state.bootstrap) === shared} disabled={busy} onPress={() => startsShared(b.state.bootstrap) !== shared && void run(async () => {
            const result = await b.api.profile({ new_entries_shared: shared }, b.state.bootstrap!.generation);
            await b.commit((s) => ({ ...s, bootstrap: { ...s.bootstrap!, profile: result } }));
          })} />)}
        <Copy kind="small" tone="muted">You can still choose on each entry. Entries you’ve already saved stay as they are, and caregivers only see what you show them.</Copy>
      </View>}
      <Grouped>
        {familyOpen(b.state.bootstrap) && <Row title="Family" detail={familySpaces(b.state.bootstrap)[0]?.role === "caregiver" ? "You’re helping as a caregiver" : familySpaces(b.state.bootstrap).length ? "Who’s here, and invites" : "Share with another parent or caregiver"} icon="people-outline" onPress={() => router.push("/family")} />}
        {remindersOn(b.state.bootstrap) && <Row title="Reminders" detail="Feed, calendar and timers, and quiet hours" icon="alarm-outline" onPress={() => router.push("/reminders")} />}
        <NotificationsRow onError={(message) => toast(message)} />
        {/* Waiting changes shouldn't need finding. Otherwise this lives on Privacy & data. */}
        {(b.needsSignIn || deviceWorkCount(b.state) > 0 || widgetTaps !== 0 || waiting > 0) && <Row
          title="Saved changes & recovery"
          numericDetail
          detail={`${recovery}${waiting ? ` · ${waiting} ${waiting === 1 ? "share" : "shares"} waiting` : ""} · ${b.signInUnreachable ? "Waiting for sign-in" : b.online ? "Online" : "Offline"}`}
          icon="cloud-upload-outline"
          onPress={() => router.push("/sync")}
        />}
        <Row title="About the health information" detail="Private family use · Sources & limits" icon="information-circle-outline" onPress={() => router.push("/health-information")} />
        <Row title="Privacy & data" detail={`AI is ${profile.ai_consent ? "on" : "off"} · Export · Recovery · Delete`} icon="shield-checkmark-outline" onPress={() => router.push("/privacy-data")} />
        {/* Here too, so it's there with no baby yet: Photos & papers opens from a baby. Drawn from bootstrap, so it never arrives late. */}
        {b.state.bootstrap?.recently_deleted && <Row title="Recently Deleted" detail={`Kept ${b.state.bootstrap.recently_deleted.days} days, then erased`}
          icon="trash-outline" onPress={() => router.push("/recently-deleted")} />}
      </Grouped>
      {/* Sessions last a year now, so this only appears when sync actually needs it. */}
      {b.needsSignIn && <Button secondary title="Sign in again" busy={busy} onPress={() => void run(b.signInAgain)} />}
      <Button
        secondary
        title="Sign out"
        busy={busy}
        onPress={async () => {
          // A widget queue that couldn't be read isn't an empty one: she's warned as if taps were waiting.
          const waiting = await waitingShareCount(), taps = careTapCount(b.owner), work = deviceWorkCount(b.state) + (taps ?? 0);
          if (work > 0 || waiting || taps === null)
            Alert.alert(
              waiting ? "Sign out and clear this phone?" : "You have changes on this device",
              `${waiting ? removedWarning(waiting) + " " : ""}${taps === null ? "Håfa Baby couldn't check widget taps. " : ""}Signing out removes unsynced entries and unfinished drafts from this phone. Review them first to save or keep what you need.`,
              [
                { text: "Keep working", style: "cancel" },
                { text: "Review changes", onPress: () => router.push("/sync") },
                { text: "Sign out and clear device", style: "destructive", onPress: () => void run(b.signOut) },
              ]
            );
          else void run(b.signOut);
        }}
      />
      <Copy align="center" kind="small" tone="muted">
        Håfa Baby · {Constants.expoConfig?.version ?? "1.0.0"}
        {Constants.nativeBuildVersion ? " (" + Constants.nativeBuildVersion + ")" : ""}
        {" · " + runningUpdateLabel()}
        {"\n"}A private space for your growing family.
      </Copy>
    </Screen>
  );
}

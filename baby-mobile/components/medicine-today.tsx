import { useRef, useState } from "react";
import { AccessibilityInfo, Alert, Platform, View, useWindowDimensions } from "react-native";
import { router } from "expo-router";
import { useBaby } from "@/lib/context";
import { messageFor, type BabyRecord, type Child, type RecordData } from "@/lib/models";
import { careWrite, logCare } from "@/lib/quick-care";
import { againData, checkWords, medicineDetail, medicineLines, type MedicineLine } from "@/lib/medicine-checks";
import { timeAgo } from "@/lib/care-format";
import { undoShown } from "../lib/running-feed";
import { Button, Card, Copy, PressTarget, tap, useToast } from "./ui";

/** At large text the two buttons stack and stop at twice their size, so "Log again" and "Daily check" never break mid-word (#909). */
export const medicineTextLimit = 2;

/** A second dose this soon after the last is far more likely a double tap or a second parent than a plan, so it asks first. */
export const doseRecheck = 30 * 60_000;

/** "Logged 4 min ago. Log another dose?", answered. The only "are you sure" on a log, because a double dose can hurt. */
function anotherDose(line: MedicineLine, last: BabyRecord, now: Date) {
  const title = `Logged ${timeAgo(last.occurred_at, now)}.`, question = `Log another dose of ${line.name}?`;
  // On the web Alert never answers, which would leave the card waiting for good. The browser's own dialog always does.
  if (Platform.OS === "web") return Promise.resolve(globalThis.confirm?.(`${title} ${question}`) ?? false);
  return new Promise<boolean>((resolve) => Alert.alert(title, question, [
    { text: "Don’t log", style: "cancel", onPress: () => resolve(false) },
    { text: "Log another dose", onPress: () => resolve(true) },
  ], { onDismiss: () => resolve(false) }));
}

/**
 * "Did you already give it?": each medicine from the last few days, when it was last given and by whom, and one tap to log it
 * again exactly as it was entered last time. Nothing here works out a dose or says when the next one is due.
 */
export function MedicineToday({ child, rows, now }: { child: Child; rows: BabyRecord[]; now: Date }) {
  const b = useBaby(), toast = useToast(), timeZone = b.state.bootstrap!.profile.timezone, stacked = useWindowDimensions().fontScale >= 1.5,
    lines = medicineLines(rows, child.id, b.state.medicineChecks, now, timeZone),
    [busy, setBusy] = useState(""),
    // A ref, not state, so two taps in the same frame cannot both log a dose.
    writing = useRef(false),
    /** The dose just logged, while its Undo shows. */
    logged = useRef<{ id: string; dismiss: () => void }>(undefined);
  if (!lines.length) return null;
  async function again(line: MedicineLine) {
    if (writing.current) return;
    writing.current = true;
    setBusy(line.name);
    try {
      const at = new Date();
      if (line.last && at.getTime() - new Date(line.last.occurred_at).getTime() < doseRecheck && !(await anotherDose(line, line.last, at))) return;
      // It goes at once, so the other phone sees the dose in seconds. Undo takes it back, or deletes it once it's gone.
      const shown = undoShown(await AccessibilityInfo.isScreenReaderEnabled().catch(() => false)),
        record = { ...careWrite("medicine", child.id, againData(line) as unknown as RecordData), title: line.name },
        undo = await logCare(b, record, undefined, undefined, true),
        // Undo's time starts when its toast shows.
        until = Date.now() + shown;
      tap("success");
      logged.current = { id: record.id, dismiss: toast(`${line.name} logged`, { label: "Undo", until, onPress: async () => {
        try { await undo(); toast("Undone."); } catch (failure) { toast(messageFor(failure)); }
      } }) };
    } catch (failure) {
      toast(messageFor(failure));
    } finally {
      writing.current = false;
      setBusy("");
    }
  }
  const settings = (line: MedicineLine) => router.push({ pathname: "/medicine-check", params: { child: child.id, name: line.name } });
  return <View style={{ gap: 8 }}>
    {lines.map((line) => {
      const detail = medicineDetail(line, b.state.bootstrap, b.owner, now, timeZone), check = checkWords(line), dose = againData(line).dose;
      return <Card key={line.name} style={{ gap: 12, padding: 18 }}>
        <PressTarget accessibilityRole="button" accessibilityLabel={[line.name, detail, check].filter(Boolean).join(". ")}
          accessibilityHint={line.last ? "Opens this entry" : "Opens the daily check"} style={{ gap: 2, minHeight: 44 }}
          onPress={() => {
            if (!line.last) return settings(line);
            // Opening the dose just logged ends its Undo, so coming back can't delete what she changes there.
            if (logged.current?.id === line.last.id) { logged.current.dismiss(); logged.current = undefined; }
            router.push({ pathname: "/record/[id]", params: { id: line.last.id } });
          }}>
          <Copy kind="label">{line.name}</Copy>
          <Copy numeric kind="small" tone="muted">{detail}</Copy>
          {!!check && <Copy kind="small">{check}</Copy>}
        </PressTarget>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {/* Side by side they share the row, so "Daily check" stays on one line beside "Log again" on an SE. */}
          <View style={{ flexGrow: 1, flexBasis: stacked ? "100%" : 140 }}>
            <Button size="lg" icon="add" title={line.last ? "Log again" : "Log now"} busy={busy === line.name} maxFontSizeMultiplier={medicineTextLimit}
              accessibilityLabel={`Log ${line.name}${dose ? `, ${dose}` : ""}, now`} onPress={() => void again(line)} />
          </View>
          <View style={{ flexGrow: 1, flexBasis: stacked ? "100%" : 140 }}>
            <Button secondary size="lg" title={line.check ? "Daily check ✓" : "Daily check"} maxFontSizeMultiplier={medicineTextLimit}
              accessibilityLabel={`${line.name} daily check${line.check ? ", on" : ", off"}`} onPress={() => settings(line)} />
          </View>
        </View>
      </Card>;
    })}
  </View>;
}

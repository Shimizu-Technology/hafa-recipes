import { useState } from "react";
import { View } from "react-native";
import { router } from "expo-router";
import { useBaby } from "@/lib/context";
import { messageFor, type BabyRecord, type Child, type RecordData } from "@/lib/models";
import { careWrite, logCare } from "@/lib/quick-care";
import { againData, checkWords, medicineDetail, medicineLines, type MedicineLine } from "@/lib/medicine-checks";
import { Button, Card, Copy, PressTarget, tap, useToast } from "./ui";

/**
 * "Did you already give it?": each medicine from the last few days, when it was last given and by whom, and one tap to log it
 * again exactly as it was entered last time. Nothing here works out a dose or says when the next one is due.
 */
export function MedicineToday({ child, rows, now }: { child: Child; rows: BabyRecord[]; now: Date }) {
  const b = useBaby(), toast = useToast(), timeZone = b.state.bootstrap!.profile.timezone,
    lines = medicineLines(rows, child.id, b.state.medicineChecks, now, timeZone),
    [busy, setBusy] = useState("");
  if (!lines.length) return null;
  async function again(line: MedicineLine) {
    setBusy(line.name);
    try {
      const record = { ...careWrite("medicine", child.id, againData(line) as unknown as RecordData), title: line.name },
        undo = await logCare(b, record);
      tap("success");
      toast(`${line.name} logged`, { label: "Undo", onPress: () => void undo() });
    } catch (failure) {
      toast(messageFor(failure));
    } finally {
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
          onPress={() => (line.last ? router.push({ pathname: "/record/[id]", params: { id: line.last.id } }) : settings(line))}>
          <Copy kind="label">{line.name}</Copy>
          <Copy numeric kind="small" tone="muted">{detail}</Copy>
          {!!check && <Copy kind="small">{check}</Copy>}
        </PressTarget>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <View style={{ flexGrow: 2, flexBasis: 160 }}>
            <Button size="lg" icon="add" title={line.last ? "Log again" : "Log now"} busy={busy === line.name}
              accessibilityLabel={`Log ${line.name}${dose ? `, ${dose}` : ""}, now`} onPress={() => void again(line)} />
          </View>
          <View style={{ flexGrow: 1, flexBasis: 120 }}>
            <Button secondary size="lg" title={line.check ? "Daily ✓" : "Daily"} accessibilityLabel={`${line.name} daily check${line.check ? ", on" : ", off"}`}
              onPress={() => settings(line)} />
          </View>
        </View>
      </Card>;
    })}
  </View>;
}

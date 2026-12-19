import { View } from "react-native";
import { router } from "expo-router";
import { useBaby } from "@/lib/context";
import { busiest } from "../lib/daily-patterns";
import { usePatternRecords } from "../lib/pattern-records";
import { dayRange } from "@/lib/tracker";
import { Card, Copy, QuietRow } from "./ui";

/** Stats' three busiest-time answers: Pee diapers stays in Daily patterns. */
const shown = new Set(["Feeds", "Poo diapers", "Sleep starts"]);

/**
 * When feeds, poo diapers and sleep starts cluster, over the full days on Stats. Its logs are read after Stats' numbers
 * have shown, and each line keeps its place while they load, so nothing below moves.
 */
export function StatsBusiest({ child, first, last }: { child: string; first: string; last: string }) {
  const b = useBaby(), zone = b.state.bootstrap!.profile.timezone,
    start = dayRange(first, zone).from, end = dayRange(last, zone).to,
    care = usePatternRecords(child, start, end),
    failed = !!care.error || care.incomplete || care.stale,
    lines = busiest(care.read ? care.all : [], child, b.owner, { from: Date.parse(start), to: Date.parse(end) }, zone).filter((line) => shown.has(line.label));
  return <Card>
    <Copy kind="heading">Busiest times</Copy>
    {failed ? <Copy kind="small" tone="muted">Busiest times couldn’t be worked out for these days. Daily patterns can show them for fewer days.</Copy>
      : lines.map((line) => <View key={line.label} accessible accessibilityLabel={care.read ? line.spoken : `${line.label}, loading`}
        style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", columnGap: 12, minHeight: 28, alignItems: "center" }}>
        <Copy kind="label">{line.label}</Copy>
        <Copy numeric tone={care.read && line.at ? undefined : "muted"}>{care.read ? line.answer : "…"}</Copy>
      </View>)}
    <QuietRow title="Daily patterns" detail="Each 4-hour block with its logs, and bottles by volume"
      onPress={() => router.push({ pathname: "/daily-patterns", params: { child } })} />
  </Card>;
}

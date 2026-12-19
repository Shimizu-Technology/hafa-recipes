import { useEffect, useRef, type MutableRefObject } from "react";
import { View } from "react-native";
import { router } from "expo-router";
import { useBaby } from "@/lib/context";
import { busiest } from "../lib/daily-patterns";
import { usePatternRecords } from "../lib/pattern-records";
import { dayRange } from "@/lib/tracker";
import { Button, Card, Copy, QuietRow } from "./ui";

/** Stats' three busiest-time answers: Pee diapers stays in Daily patterns. */
const shown = new Set(["Feeds", "Poo diapers", "Sleep starts"]);
/** The most full days Stats reads logs for. A month would be up to 30 reads; Daily patterns' longest choice is 14 days too. */
export const busiestMaxDays = 14;

/**
 * When feeds, poo diapers and sleep starts cluster, over the latest full days on Stats (14 at most). Its logs are read
 * after Stats' numbers have shown, and each line keeps its place while they load, so nothing below moves. `refresher`
 * hands Tracker's pull-to-refresh a way to read them again.
 */
export function StatsBusiest({ child, days, refresher }: {
  child: string;
  /** The full days on Stats, oldest first. Only the latest `busiestMaxDays` are read. */
  days: readonly string[];
  refresher?: MutableRefObject<(() => Promise<void>) | null>;
}) {
  const b = useBaby(), zone = b.state.bootstrap!.profile.timezone,
    read = days.slice(-busiestMaxDays), capped = read.length < days.length,
    start = dayRange(read[0], zone).from, end = dayRange(read[read.length - 1], zone).to,
    care = usePatternRecords(child, start, end),
    // A read that failed, or a later look that did, can be tried again. Too many logs to read won't change by trying.
    retry = !!care.error || care.stale,
    failed = retry || care.incomplete,
    lines = busiest(care.read ? care.all : [], child, b.owner, { from: Date.parse(start), to: Date.parse(end) }, zone).filter((line) => shown.has(line.label));
  const latest = useRef(care.refresh);
  latest.current = care.refresh;
  useEffect(() => {
    if (!refresher) return;
    const again = () => latest.current();
    refresher.current = again;
    return () => { if (refresher.current === again) refresher.current = null; };
  }, [refresher]);
  return <Card>
    <Copy kind="heading">{capped ? `Busiest times · last ${busiestMaxDays} days` : "Busiest times"}</Copy>
    {failed ? <>
      <Copy kind="small" tone="muted">{retry ? "Busiest times couldn’t be read just now." : "Busiest times couldn’t be worked out for these days. Daily patterns can show them for fewer days."}</Copy>
      {retry && <Button secondary title="Try again" onPress={() => void care.refresh()} />}
    </> : lines.map((line) => <View key={line.label} accessible accessibilityLabel={care.read ? line.spoken : `${line.label}, loading`}
        style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", columnGap: 12, minHeight: 28, alignItems: "center" }}>
        <Copy kind="label">{line.label}</Copy>
        <Copy numeric tone={care.read && line.at ? undefined : "muted"}>{care.read ? line.answer : "…"}</Copy>
      </View>)}
    <QuietRow title="Daily patterns" detail="Each 4-hour block with its logs, and bottles by volume"
      onPress={() => router.push({ pathname: "/daily-patterns", params: { child } })} />
  </Card>;
}

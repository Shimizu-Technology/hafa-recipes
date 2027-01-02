import { useMemo } from "react";
import { Text, View, useWindowDimensions } from "react-native";
import { router } from "expo-router";
import { useBaby } from "@/lib/context";
import type { Child } from "@/lib/models";
import { agePage } from "../lib/age-guide";
import { ageWords, bornLine, checkupWhen, nextCheckup, pageLink } from "../lib/age-card";
import { developmentDate } from "../lib/timing";
import { pendingRecords } from "../lib/outbox";
import { canChangeBaby } from "../lib/spaces";
import { dayKey } from "../lib/tracker";
import { HideLink, useHide } from "./this-week";
import { openEvent } from "./event-row";
import { MedicalSource } from "./medical-source";
import { Copy, Icon, PressTarget, fonts, radii, useColors } from "./ui";

const ageStyle = { fontFamily: fonts.display, fontSize: 40, lineHeight: 46, fontVariant: ["tabular-nums" as const] };

/**
 * Today's one card after the birth, under the tiles: her actual age, one sourced line for this age, the next checkup,
 * and the way to the age page. Drawn from bundled lines and this phone's records, so it's there with the page and a late
 * read never moves what's below it. From 2 the line is a safety one; from 6 the page is checkups and safety only.
 */
export function AgeCard({ child, today, now }: { child: Child; /** The profile's calendar day. */ today: Date; /** The moment, which `agePage` puts on the family's clock itself. */ now: Date }) {
  const b = useBaby(), c = useColors(), { fontScale } = useWindowDimensions(), timeZone = b.state.bootstrap!.profile.timezone,
    { hidden, hide } = useHide("age_card", "Age card"),
    page = agePage(child.birth_date, { developmentDate: developmentDate(child, today), now, timeZone }), todayKey = dayKey(today),
    // Today redraws each minute and on every log; the calendar only matters when records change.
    checkup = useMemo(() => page ? nextCheckup(pendingRecords(b.state), child, todayKey, timeZone) : null,
      [b.state.records, b.state.outbox, child.id, child.birth_date, todayKey, timeZone, !!page]);
  if (hidden || !page || !checkup) return null;
  const when = checkupWhen(checkup, todayKey),
    line = page.variant === "baby" ? page.card : page.cardSafety, words = ageWords(child, today),
    // A caregiver can't reach Buttons & cards, where a hidden card comes back, so only a parent hides it.
    parent = canChangeBaby(b.state.bootstrap, child), link = pageLink(page.variant, words);
  return <View style={{ backgroundColor: c.hero, borderRadius: radii.hero, paddingHorizontal: 20, paddingVertical: 16, gap: 12 }}>
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", columnGap: 12 }}>
      <Text key={fontScale} accessibilityRole="header" maxFontSizeMultiplier={1.5} style={{ ...ageStyle, color: c.text, flexShrink: 1 }}>{words}</Text>
      {parent && <HideLink label="Hide the age card" onPress={hide} />}
    </View>
    <View style={{ marginTop: -8 }}><Copy numeric kind="small" tone="muted">{bornLine(child, today)}</Copy></View>
    {!!line && <View>
      <Copy>{line.text}</Copy>
      <MedicalSource source={line.source} url={line.url} />
    </View>}
    <View style={{ height: 1, backgroundColor: c.border }} />
    {/* As on the age page: the visit if it's booked, or Well visits, where it can be. */}
    <PressTarget accessibilityRole="button" accessibilityLabel={[`Next: ${checkup.title}`, when].filter(Boolean).join(", ")}
      accessibilityHint={checkup.booked ? "Opens the visit" : "Opens Well visits & shots"}
      onPress={() => checkup.booked ? openEvent(checkup.booked) : router.push({ pathname: "/well-visits", params: { child: child.id } })}
      style={{ minHeight: 44, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
      <View style={{ flexShrink: 1, gap: 2 }}>
        <Copy kind="label">{`Next: ${checkup.title}`}</Copy>
        {!!when && <Copy numeric kind="small" tone="muted">{when}</Copy>}
      </View>
      <Icon name="chevron-forward" size={17} color={c.accentText} />
    </PressTarget>
    <PressTarget accessibilityRole="button" accessibilityLabel={link} accessibilityHint="Opens the age page" hitSlop={4}
      onPress={() => router.push({ pathname: "/age", params: { child: child.id } })}
      style={{ minHeight: 44, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
      <View style={{ flexShrink: 1 }}><Copy kind="label" tone="accent">{link}</Copy></View>
      <Icon name="chevron-forward" size={17} color={c.accentText} />
    </PressTarget>
  </View>;
}

import { useRef, useState } from "react";
import { View, useWindowDimensions } from "react-native";
import { Button, Card, Copy, PressTarget, undoSettle, useToast } from "./ui";
import { useBaby } from "@/lib/context";
import { messageFor, type DueReminder } from "@/lib/models";
import { reminderDestination } from "@/lib/notification-route";
import { dismissReminder, shownDue } from "@/lib/reminder-due";
import { openPlace, placeReminder } from "@/lib/reminder-open";
import { usePathname } from "expo-router";
import { wordFitLimit } from "../lib/text-fit";

const shownAtOnce = 3;

/** Push is never the only record of a reminder: what's due is here until it's dismissed or its reason goes. */
export function DueReminders() {
  const b = useBaby(), toast = useToast(), pathname = usePathname(), [all, setAll] = useState(false), { width } = useWindowDimensions();
  const items = shownDue(b.state), shown = all ? items : items.slice(0, shownAtOnce),
    // A dismissed card goes at once and the next one's Dismiss moves up into its place. A double tap's second tap lands
    // there; with no Undo, it waits until it can't be that.
    dismissed = useRef(0);
  if (!items.length) return null;
  async function open(item: DueReminder) {
    const place = reminderDestination(item);
    if (!place || !(await placeReminder(() => b, item, place))) return toast("That reminder isn’t here any more.");
    openPlace(place, pathname);
  }
  return <View accessibilityLabel="Reminders" style={{ gap: 8 }}>
    {shown.map((item) => <Card key={item.id} tone="soft" style={{ gap: 4 }}>
      <PressTarget accessibilityRole="button" accessibilityLabel={item.text} accessibilityHint="Opens it" onPress={() => void open(item).catch((e) => toast(messageFor(e)))} style={{ minHeight: 44, justifyContent: "center" }}>
        {/* The screen's 16pt gutters and the card's 22pt padding are all the line has to itself. */}
        <Copy kind="label" limit={wordFitLimit(item.text, width - 2 * 16 - 2 * 22)}>{item.text}</Copy>
      </PressTarget>
      <Button variant="ghost" title="Dismiss" accessibilityLabel={`Dismiss: ${item.text}`} onPress={() => {
        if (Date.now() - dismissed.current < undoSettle) return;
        dismissed.current = Date.now();
        void dismissReminder(b, item.id).catch((e) => toast(messageFor(e)));
      }} />
    </Card>)}
    {items.length > shownAtOnce && <PressTarget accessibilityRole="button" onPress={() => setAll(!all)} style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 4 }}>
      <Copy kind="small" tone="muted" numeric>{all ? "Show fewer reminders" : `${items.length - shownAtOnce} more reminder${items.length - shownAtOnce === 1 ? "" : "s"}`}</Copy>
    </PressTarget>}
  </View>;
}

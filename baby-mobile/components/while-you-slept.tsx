import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import { useBaby } from "@/lib/context";
import type { BabyRecord } from "@/lib/models";
import { awayLast, awaySince, awaySummary, awayWords } from "@/lib/while-you-slept";
import { Button, Card, Copy, PressTarget } from "./ui";

/** A look that began this long before Today came into view is still the one its arrival started. */
const lookGrace = 5_000;

interface AwayView { child: string; since: string | null; opened: number; dismissed: boolean; saved: boolean }

/**
 * When this person last saw this baby's Today fresh from the API, kept per child on this phone (the device state is already
 * this person's own). Each time Today comes into view, what came before that is the card's window; the first fresh answer
 * after that moves the mark on, so the next look starts where this one did. Dismissing only closes the card.
 */
export function useAwayWindow(childId: string | null, readAt: number, refresh?: () => unknown) {
  const b = useBaby(), latest = useRef(b), look = useRef(refresh), [view, setView] = useState<AwayView | null>(null), seen = useRef<{ child: string; at: number } | null>(null);
  latest.current = b;
  look.current = refresh;
  const save = () => {
    const mark = seen.current;
    if (!mark) return;
    seen.current = null;
    const at = new Date(mark.at).toISOString();
    void latest.current.commit((state) => ((state.todaySeen?.[mark.child] ?? "") >= at ? state : { ...state, todaySeen: { ...state.todaySeen, [mark.child]: at } })).catch(() => undefined);
  };
  useFocusEffect(useCallback(() => {
    if (!childId) return;
    const open = () => setView({ child: childId, since: latest.current.state.todaySeen?.[childId] ?? null, opened: Date.now(), dismissed: false, saved: false });
    open();
    // Back from the background is a new look, so it asks the API rather than waiting for the next timed one. Control Center
    // or a call only makes the app inactive for a moment: the card she's reading stays.
    let away = false;
    const app = AppState.addEventListener("change", (status) => {
      if (status === "background") { away = true; save(); }
      else if (status === "active" && away) { away = false; open(); void look.current?.(); }
    });
    return () => { app.remove(); save(); };
  }, [childId]));
  useEffect(() => {
    if (!view || view.child !== childId || !readAt || readAt < view.opened - lookGrace) return;
    seen.current = { child: view.child, at: Math.max(readAt, seen.current?.at ?? 0) };
    // The first fresh answer of a look is written at once, so a phone closed straight after still has it. Later ones wait for leaving.
    if (!view.saved) { setView({ ...view, saved: true }); save(); }
  }, [readAt, view, childId]);
  return { view, dismiss: () => setView((now) => (now ? { ...now, dismissed: true } : now)) };
}

/** "While you were away": what the other parent logged since this person last looked. It needs no push, and hides nothing. */
export function WhileYouSlept({ childId, rows, readAt, now, refresh }: { childId: string; rows: BabyRecord[]; readAt: number; now: Date; refresh?: () => unknown }) {
  const b = useBaby(), timeZone = b.state.bootstrap!.profile.timezone, { view, dismiss } = useAwayWindow(childId, readAt, refresh);
  if (!view || view.child !== childId || view.dismissed || !view.since || !readAt || readAt < view.opened - lookGrace) return null;
  const people = awaySummary(rows, childId, view.since, new Date(view.opened).toISOString(), b.state.bootstrap, b.owner);
  if (!people.length) return null;
  const since = awaySince(view.since, now, timeZone),
    spoken = `While you were away. ${since}. ${people.map((person) => `${person.name}: ${awayWords(person)}. ${awayLast(person, now, timeZone)}`).join(". ")}.`;
  return <Card style={{ gap: 12, padding: 18 }}>
    <PressTarget accessibilityRole="button" accessibilityLabel={spoken} accessibilityHint="Opens care history" style={{ gap: 8 }}
      onPress={() => router.push("/care-history")}>
      <View style={{ gap: 2 }}>
        <Copy kind="heading">While you were away</Copy>
        <Copy numeric kind="small" tone="muted">{since}</Copy>
      </View>
      {people.map((person) => <View key={person.name} style={{ gap: 2 }}>
        <Copy numeric kind="label">{`${person.name}: ${awayWords(person)}`}</Copy>
        <Copy numeric kind="small" tone="muted">{awayLast(person, now, timeZone)}</Copy>
      </View>)}
    </PressTarget>
    <Button secondary size="lg" title="Got it" accessibilityLabel="Got it, close this summary" onPress={dismiss} />
  </Card>;
}

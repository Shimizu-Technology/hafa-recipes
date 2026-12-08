import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import { useBaby } from "@/lib/context";
import type { BabyRecord } from "@/lib/models";
import { awayLast, awaySince, awaySummary, awayWindow, awayWords } from "@/lib/while-you-slept";
import { careLogs } from "../lib/use-open-journal";
import { Button, Card, Copy, PressTarget } from "./ui";

/** One read's latest answer, as `useTodayCare` gives it. */
export type AwayAnswer = { seq: number; serverAt: string | null } | null;
interface AwayLook {
  child: string;
  /** Each read's answer number when the look began. Only a later answer speaks for this look. */
  base: number[];
  window: { since: string | null; until: string } | null;
  dismissed: boolean;
}

/**
 * A look starts each time Today comes into view or the app comes back from the background. Once every read has answered
 * since then, its window runs from the mark the last look saved to when the server answered, and that exact time is saved
 * as the next look's start (per child, in this person's own device state on this phone). Looks never overlap or leave a gap,
 * and the phone's clock never decides anything. Dismissing only closes the card.
 */
export function useAwayLook(childId: string | null, answers: readonly AwayAnswer[], refresh?: () => unknown) {
  const b = useBaby(), latest = useRef(b), heard = useRef(answers), again = useRef(refresh), [look, setLook] = useState<AwayLook | null>(null);
  latest.current = b;
  heard.current = answers;
  again.current = refresh;
  useFocusEffect(useCallback(() => {
    if (!childId) return;
    const open = () => setLook({ child: childId, base: heard.current.map((answer) => answer?.seq ?? 0), window: null, dismissed: false });
    open();
    // Back from the background is a new look, so it asks the API rather than waiting for the next timed one. Control Center
    // or a call only makes the app inactive for a moment: the card she's reading stays.
    let away = false;
    const app = AppState.addEventListener("change", (status) => {
      if (status === "background") away = true;
      else if (status === "active" && away) { away = false; open(); void again.current?.(); }
    });
    return () => app.remove();
  }, [childId]));
  const seqs = answers.map((answer) => answer?.seq ?? 0).join(",");
  useEffect(() => {
    if (!look || look.child !== childId || look.window || !answers.every((answer, i) => answer && answer.seq > (look.base[i] ?? 0))) return;
    const window = awayWindow(latest.current.state.todaySeen?.[look.child], answers.map((answer) => answer!.serverAt));
    if (!window) return;
    setLook({ ...look, window });
    const child = look.child;
    void latest.current.commit((state) => ({ ...state, todaySeen: { ...state.todaySeen, [child]: window.until } })).catch(() => undefined);
  }, [seqs, look, childId]);
  return { look, dismiss: () => setLook((now) => (now ? { ...now, dismissed: true } : now)) };
}

/** "While you were away": what the other parent logged since this person last looked. It needs no push, and hides nothing. */
export function WhileYouSlept({ childId, rows, answers, now, refresh }: { childId: string; rows: BabyRecord[]; answers: readonly AwayAnswer[]; now: Date; refresh?: () => unknown }) {
  const b = useBaby(), timeZone = b.state.bootstrap!.profile.timezone, { look, dismiss } = useAwayLook(childId, answers, refresh);
  if (!look || look.child !== childId || look.dismissed || !look.window?.since) return null;
  const { since, until } = look.window, people = awaySummary(rows, childId, since, until, b.state.bootstrap, b.owner);
  if (!people.length) return null;
  const sinceWords = awaySince(since, now, timeZone),
    spoken = `While you were away. ${sinceWords}. ${people.map((person) => `${person.name}: ${awayWords(person)}. ${awayLast(person, now, timeZone)}`).join(". ")}.`;
  return <Card style={{ gap: 12, padding: 18 }}>
    <PressTarget accessibilityRole="button" accessibilityLabel={spoken} accessibilityHint="Opens care logs in your Journal" style={{ gap: 8 }}
      onPress={() => router.push(careLogs)}>
      <View style={{ gap: 2 }}>
        <Copy kind="heading">While you were away</Copy>
        <Copy numeric kind="small" tone="muted">{sinceWords}</Copy>
      </View>
      {people.map((person) => <View key={person.id} style={{ gap: 2 }}>
        <Copy numeric kind="label">{`${person.name}: ${awayWords(person)}`}</Copy>
        <Copy numeric kind="small" tone="muted">{awayLast(person, now, timeZone)}</Copy>
      </View>)}
    </PressTarget>
    <Button secondary size="lg" title="Got it" accessibilityLabel="Got it, close this summary" onPress={dismiss} />
  </Card>;
}

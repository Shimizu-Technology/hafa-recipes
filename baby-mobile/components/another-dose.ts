import { Alert, Platform } from "react-native";
import type { BabyRecord } from "../lib/models";
import { friendlyTime, timeAgo } from "../lib/care-format";
import { doseRecheck } from "../lib/medicine-checks";

/** A dose about to be saved, and the one it's close to: one already logged, or another saved with it when there's no `last`. */
export interface SecondDose { name: string; last?: Pick<BabyRecord, "occurred_at"> }

/** "Logged 4 min ago", or its clock time once that's long past or still to come, where "ago" would read as a safe gap. */
function loggedWhen(at: string, now: Date, timeZone?: string | null) {
  const since = now.getTime() - new Date(at).getTime();
  return since > doseRecheck || since < -60_000 ? `logged for ${friendlyTime(at, now, timeZone)}` : `logged ${timeAgo(at, now)}`;
}

/**
 * "Logged 4 min ago. Log another dose?", answered. The only "are you sure" on a log, because a double dose can hurt, and
 * it's asked wherever one is saved: Today, Add, Ask and the editor (`doseNear` finds the one it's about). Several saved
 * together are one question, so nothing is saved until all of them are answered.
 */
export function anotherDose(doses: readonly SecondDose[], timeZone?: string | null, now = new Date()) {
  const [one] = doses, single = doses.length === 1 && one.last ? loggedWhen(one.last.occurred_at, now, timeZone) : "",
    title = single ? `L${single.slice(1)}.` : "Is this another dose?",
    question = single ? `Log another dose of ${one.name}?` : doses.map((dose) => `${dose.name}: ${dose.last ? loggedWhen(dose.last.occurred_at, now, timeZone) : "more than once here"}`).join("\n");
  // On the web Alert never answers, which would leave the card waiting for good. The browser's own dialog always does.
  if (Platform.OS === "web") return Promise.resolve(globalThis.confirm?.(`${title} ${question}`) ?? false);
  return new Promise<boolean>((resolve) => Alert.alert(title, question, [
    { text: "Don’t log", style: "cancel", onPress: () => resolve(false) },
    { text: single ? "Log another dose" : "Log anyway", onPress: () => resolve(true) },
  ], { onDismiss: () => resolve(false) }));
}

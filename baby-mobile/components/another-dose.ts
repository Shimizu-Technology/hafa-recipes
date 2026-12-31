import { Alert, Platform } from "react-native";
import type { BabyRecord } from "../lib/models";
import { timeAgo } from "../lib/care-format";

/**
 * "Logged 4 min ago. Log another dose?", answered. The only "are you sure" on a log, because a double dose can hurt, and
 * it's asked wherever one is saved: Today, Add and Ask (`doseNear` finds the one it's about).
 */
export function anotherDose(name: string, last: Pick<BabyRecord, "occurred_at">, now = new Date()) {
  const title = `Logged ${timeAgo(last.occurred_at, now)}.`, question = `Log another dose of ${name}?`;
  // On the web Alert never answers, which would leave the card waiting for good. The browser's own dialog always does.
  if (Platform.OS === "web") return Promise.resolve(globalThis.confirm?.(`${title} ${question}`) ?? false);
  return new Promise<boolean>((resolve) => Alert.alert(title, question, [
    { text: "Don’t log", style: "cancel", onPress: () => resolve(false) },
    { text: "Log another dose", onPress: () => resolve(true) },
  ], { onDismiss: () => resolve(false) }));
}

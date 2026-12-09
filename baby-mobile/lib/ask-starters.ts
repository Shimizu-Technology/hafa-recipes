import type { Child } from "./models";
import { todayStage } from "./timing";

/** Before the birth, matched to what Kami saves: the hospital bag, labour prep, the weeks ahead. */
const expecting = [
  "Which of my saved videos mention the hospital bag?",
  "What did I save for the weeks ahead?",
  "Help me prepare questions from my recent notes.",
];

/**
 * Ask's first questions on a new chat, for the stage the baby is at. Once they're here the hospital bag is done with,
 * so they turn to the logs. The baby goes by name, never "she" or "he".
 */
export function askStarters(child: Pick<Child, "name" | "birth_date" | "due_date"> | null | undefined, now = new Date()) {
  if (!child || todayStage(child, now) !== "baby") return expecting;
  return [`When did ${child.name.trim() || "the baby"} last eat?`, "Summarize the last 24 hours.", "Help me write questions for the next visit."];
}

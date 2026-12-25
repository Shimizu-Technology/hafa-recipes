import type { Child } from "./models";
import { olderCareChild } from "./child-home";
import { todayStage } from "./timing";

/** Before the birth, matched to what Kami saves: the hospital bag, labour prep, the weeks ahead. */
const expecting = [
  "Which of my saved videos mention the hospital bag?",
  "What did I save for the weeks ahead?",
  "Help me prepare questions from my recent notes.",
];

/**
 * Ask's first questions on a new chat, for the stage the child is at. Once they're here the hospital bag is done with,
 * so they turn to the logs. From four, when feeds and diapers stop leading Today and Tracker, they turn to visits and the
 * journal instead. The child goes by name, never "she" or "he".
 */
export function askStarters(child: Pick<Child, "name" | "birth_date" | "due_date"> | null | undefined, now = new Date()) {
  if (!child || todayStage(child, now) !== "baby") return expecting;
  const name = child.name.trim();
  if (olderCareChild(child, now)) {
    return [name ? `What came up at ${name}’s last checkup?` : "What came up at the last checkup?", "Summarize my recent journal entries.",
      "Help me write questions for the next visit."];
  }
  return [`When did ${name || "the baby"} last eat?`, "Summarize the last 24 hours.", "Help me write questions for the next visit."];
}

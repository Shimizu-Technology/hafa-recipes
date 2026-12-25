import { expect, it } from "vitest";
import { askStarters } from "./ask-starters";

const today = new Date(2026, 11, 9);

it("offers hospital-bag and weeks-ahead questions while she's expecting, or with no baby yet", () => {
  for (const child of [{ name: "Mia", due_date: "2026-12-20" }, { name: "Mia", due_date: "2026-11-30" }, null]) {
    expect(askStarters(child, today)[0]).toBe("Which of my saved videos mention the hospital bag?");
  }
});

it("turns to the logs once the baby's here, by name and with no pronoun", () => {
  const starters = askStarters({ name: " Mia ", birth_date: "2026-12-09", due_date: "2026-12-10" }, today);
  expect(starters).toEqual(["When did Mia last eat?", "Summarize the last 24 hours.", "Help me write questions for the next visit."]);
  expect(starters.join(" ")).not.toMatch(/hospital bag|\b(she|he|her|his)\b/i);
  expect(askStarters({ name: "", birth_date: "2026-12-01" }, today)[0]).toBe("When did the baby last eat?");
});

it("asks about visits and the journal for a school-age child, not feeds", () => {
  const starters = askStarters({ name: "Juniper", birth_date: "2019-03-04" }, today);
  expect(starters).toEqual(["What came up at Juniper’s last checkup?", "Summarize my recent journal entries.", "Help me write questions for the next visit."]);
  expect(starters.join(" ")).not.toMatch(/\b(eat|baby|24 hours|she|he|her|his)\b/i);
  expect(askStarters({ name: "", birth_date: "2019-03-04" }, today)[0]).toBe("What came up at the last checkup?");
  // Through the toddler years the logs still lead, as they do on Today.
  expect(askStarters({ name: "Juniper", birth_date: "2023-12-10" }, today)[0]).toBe("When did Juniper last eat?");
});

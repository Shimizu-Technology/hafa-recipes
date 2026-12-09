import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

// Q3 of the 3am pass (#913): Help in the header of each pushed care page, once, and never on a form whose header is
// Cancel and Save. The header controls themselves are rendered in ui-primitives.test.tsx; this checks where they're used.
const source = (file: string) => readFileSync(join(__dirname, "..", file), "utf8");
const count = (text: string, tag: string) => text.split(`<${tag}`).length - 1;
const helps = (text: string) => count(text, "CareActions") + count(text, "HelpButton") + count(text, "TabActions");

it.each([
  ["an entry", "components/record-menu.tsx"],
  ["Care logs", "app/care-logs.tsx"],
  ["Day", "app/(tabs)/tracker/index.tsx"],
  ["Doctor summary", "app/doctor-summary.tsx"],
  ["Medicine check", "app/medicine-check.tsx"],
])("puts one Help in %s's header", (_, file) => {
  const text = source(file);
  expect(helps(text)).toBe(1);
  expect(count(text, "CareActions")).toBe(1);
});
it("shows it on Care logs and a pushed Day only, so Journal and the Tracker tab keep theirs (Write, and the tab header's Help)", () => {
  expect(source("app/journal.tsx")).toContain("<Stack.Screen options={headerActions(write)} />");
  expect(helps(source("app/journal.tsx"))).toBe(0);
  expect(source("app/(tabs)/tracker/index.tsx")).toMatch(/\.\.\.\(pushed \? headerActions\(<CareActions \/>\) : \{\}\)/);
});
it.each(["app/edit.tsx", "app/add.tsx", "app/child.tsx", "app/birth.tsx", "app/profile.tsx", "app/people.tsx"])("leaves Help off the form %s", (file) => {
  expect(helps(source(file))).toBe(0);
});
it("gives the pushed Ask its own Help and the Ask tab only the tab header's, both the circle at every size (no room on an SE)", () => {
  const ask = source("components/ask-screen.tsx");
  expect(ask).toContain("{back && <HelpButton icon />}");
  expect(ask).toContain("<TabActions helpIcon action={actions} />");
  expect(count(ask, "HelpButton") + count(ask, "TabActions")).toBe(2);
});

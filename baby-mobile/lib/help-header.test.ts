import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

// Q3 of the 3am pass (#913): Help in the header of each pushed care page, once, and never on a setup form or
// one whose header is Cancel and Save. The header controls themselves are rendered in ui-primitives.test.tsx; this checks where they're used.
const source = (file: string) => readFileSync(join(__dirname, "..", file), "utf8");
const count = (text: string, tag: string) => text.split(`<${tag}`).length - 1;
const helps = (text: string) => count(text, "CareActions") + count(text, "HelpButton") + count(text, "TabActions");

it.each([
  ["an entry", "components/record-menu.tsx"],
  ["Care logs", "app/care-logs.tsx"],
  ["Search", "app/search.tsx"],
  ["Doctor summary", "app/doctor-summary.tsx"],
  ["Medicine check", "app/medicine-check.tsx"],
  ["Journal", "app/journal.tsx", 2],
  ["Milestones", "app/milestones.tsx", 2],
  ["Well visits", "app/well-visits.tsx", 2],
  ["Birth day", "app/birth-day.tsx", 3],
  ["Growth", "app/growth.tsx", 2],
  ["Contractions", "app/contractions.tsx"],
  ["the kick counter", "app/kicks.tsx"],
  ["the Baby page", "components/baby-overview.tsx"],
  ["Settings", "app/settings.tsx"],
  // Its header is Back and its title. A feed is corrected here at 3am, like it's logged in the sheet, which has Help.
  ["an entry's editor and a visit's", "app/edit.tsx", 2],
] as [string, string, number?][])("puts Help in %s's header", (_, file, branches = 1) => {
  // A page that returns early draws one header per branch, never two at once.
  const text = source(file);
  expect(count(text, "CareActions")).toBe(branches);
  expect(helps(text)).toBe(branches);
});
it("gives Tracker its one Help on a pushed Day and the tab header's Help on the tab", () => {
  // Tracker's header carries Search everything (D6): a pushed Day's with its one Help, the tab's with the tab header's.
  const tracker = source("app/(tabs)/tracker/index.tsx");
  expect(tracker).toContain("...headerActions(pushed ? <CareActions action={searchButton} /> : <TabActions action={searchButton} />)");
  expect(count(tracker, "CareActions") + count(tracker, "TabActions") + count(tracker, "HelpButton")).toBe(2);
});
it("puts Help in Add's header, opening over Add rather than under it", () => {
  const add = source("app/add.tsx");
  expect(add).toContain('<Screen title="Add" close action={<OverPage.Provider value><HelpButton /></OverPage.Provider>}>');
  expect(helps(add)).toBe(1);
});
it.each(["app/child.tsx", "app/birth.tsx", "app/profile.tsx", "app/people.tsx"])("leaves Help off the form %s", (file) => {
  expect(helps(source(file))).toBe(0);
});
it("gives the pushed Ask its own Help and the Ask tab only the tab header's, as the word like everywhere else", () => {
  const ask = source("components/ask-screen.tsx");
  expect(ask).toContain("{back && <HelpButton />}");
  expect(ask).toContain("<TabActions action={actions} />");
  expect(count(ask, "HelpButton") + count(ask, "TabActions")).toBe(2);
});

// UI-07: a tap never moves what's around it, and the page never scrolls by itself. This fails on the ways that broke it
// before: a new scrollTo or scrollToEnd, a field that focuses itself inside a component (so the keyboard jumps the page),
// and LayoutAnimation (lib/fabric-layout-guard.test.ts refuses that too, by syntax). A deliberate exception goes in the
// list below, with how many there are in that file and why.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/** Files allowed some, with how many and why. A new one anywhere else, or one more here, fails. */
export const allowed = {
  scroll: {
    "components/ui.tsx": [7, "Re-tapping a tab goes to the top; Show on the new-at-the-top toast; a chat follows its newest message; a chip row keeps the chosen chip in view (2: filter chips, and choice chips that scroll, such as the baby row); a note box she types in stays above the keyboard; Save brings the choice it still needs into view."],
    "components/tracker-day.tsx": [1, "The week strip pages sideways to the week on screen."],
    "components/stat-bars.tsx": [1, "Stats bars start at the newest, sideways."],
    "components/journal-composer.tsx": [2, "The composer keeps the caret and a new photo in view while she writes."],
    "app/(tabs)/tracker/index.tsx": [1, "Opening a day, from Calendar or a bar on Stats, shows that day from its top."],
    "app/child.tsx": [2, "A failed save keeps its message beside Save; opened from a row on the baby's page, Edit details arrives at that field once, before she touches anything."],
    "components/select-drag.tsx": [1, "A slide to select held at the album's top or bottom edge scrolls it under her finger, as Photos does."],
  },
  autoFocus: {
    "components/tracker-panel.tsx": [6, "Only ever shown in the log sheet, and focused once the sheet has arrived."],
    "components/journal-composer.tsx": [2, "The journal composer is its own route."],
    "components/event-fields.tsx": [1, "Edit's route: the category name opens right under the New chip she tapped."],
  },
};

const matches = (pattern) => (text) => text.match(pattern)?.length ?? 0;
/**
 * Where a field is told to focus itself: a bare `autoFocus` attribute, or `autoFocus={…}` with a condition. Passing the
 * prop on (`autoFocus={autoFocus}`, `focus.autoFocus`), its type and destructuring don't decide anything, so they don't count.
 */
function focusing(text) {
  return [...text.matchAll(/(\.\s*)?\bautoFocus\b(\s*=\s*\{([^}]*)\})?/g)].filter((found) => {
    const [whole, member, set, value] = found;
    if (member) return false;
    if (set) return !/^[\w.]*autoFocus$/.test(value.trim());
    // A bare attribute is followed by the next attribute, a spread or the tag's end, never by ":", "?", ",", "}" or "=".
    return /^\s*[A-Za-z/>{]/.test(text.slice(found.index + whole.length));
  }).length;
}
const checks = [
  { kind: "scroll", count: matches(/\.\s*scrollTo(?:End)?\s*(?:\?\.\s*)?\(/g), where: () => true,
    fix: "Don't move the page for her: open it in a sheet, below what she tapped, or show a toast." },
  // A tab is a page she was already on, so it's held to the same rule as a component.
  { kind: "autoFocus", count: focusing, where: (path) => path.startsWith("components/") || path.startsWith("app/(tabs)/"),
    fix: "A field inside a component mustn't raise the keyboard by itself; focus it in a sheet or its own route." },
  { kind: "layoutAnimation", count: matches(/\bLayoutAnimation\b/g), where: () => true,
    fix: "LayoutAnimation moves everything around a change; reserve the room or use a sheet." },
];

/** Comments say what code does, so they don't count. A URL's "//" follows a colon and stays. */
const code = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

/** Every problem in `files` ({ path, text }, paths relative to baby-mobile/), as readable lines. */
export function problems(files, allow = allowed) {
  const found = [];
  for (const { path, text } of files) {
    for (const { kind, count: counted, where, fix } of checks) {
      if (!where(path)) continue;
      const count = counted(code(text)), limit = allow[kind]?.[path]?.[0] ?? 0;
      if (count > limit) found.push(`${path}: ${count} ${kind} where ${limit} ${limit === 1 ? "is" : "are"} allowed. ${fix}`);
      // Fewer than allowed: the list shrinks with the code, so the room left over can't hide a new one later.
      else if (count < limit) found.push(`${path}: ${count} ${kind} now, ${limit} allowed. Lower its number in the allowed list.`);
    }
  }
  return found;
}

/** Allowances for files that have gone: one could otherwise come back under the old name with its room still there. */
export function stale(files, allow = allowed) {
  const paths = new Set(files.map(({ path }) => path));
  return Object.entries(allow).flatMap(([kind, list]) => Object.keys(list).filter((path) => !paths.has(path))
    .map((path) => `${path}: allowed ${kind} for a file that isn't there. Take it off the allowed list.`));
}

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(join(dir, entry.name)) : /\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [join(dir, entry.name)] : []);
}
/** The app's own code (not its tests), as `problems` reads it. */
export function scan(root = fileURLToPath(new URL("..", import.meta.url))) {
  return ["app", "components", "lib"].flatMap((dir) => walk(join(root, dir)))
    .map((path) => ({ path: relative(root, path).split("\\").join("/"), text: readFileSync(path, "utf8") }));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const files = scan(), found = [...problems(files), ...stale(files)];
  if (found.length) {
    console.error(`UI-07 check failed (frontend-design SKILL, UI-07):\n${found.map((line) => `  ${line}`).join("\n")}\nA deliberate exception goes in scripts/check-ui07.mjs's allowed list, with why.`);
    process.exit(1);
  }
  console.log(`UI-07 check passed: ${files.length} files, no new self-scrolls, inline autoFocus or LayoutAnimation.`);
}

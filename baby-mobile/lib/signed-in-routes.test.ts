import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const app = join(__dirname, "../app");
// A group such as (tabs) is one screen to the layout, which guards everything in it.
const routes = (dir = ""): string[] => readdirSync(join(app, dir), { withFileTypes: true }).flatMap((entry) =>
  entry.isDirectory() ? entry.name.startsWith("(") ? [join(dir, entry.name)] : routes(join(dir, entry.name))
    : /^[^_+].*\.tsx$/.test(entry.name) ? [join(dir, entry.name.replace(/\.tsx$/, ""))] : []);

// Expo Router opens any file in app/ by its link. One left out of both groups opens signed out, with no family to show.
it("keeps every screen that needs an account behind sign-in", () => {
  const layout = readFileSync(join(app, "_layout.tsx"), "utf8"), start = layout.indexOf("guard={!!isSignedIn}"),
    guarded = [...layout.slice(start, layout.indexOf("</Stack.Protected>", start)).matchAll(/<Stack\.Screen name="([^"]+)"/g)].map((match) => match[1]),
    open = ["index", "privacy", "join", "health-information", "sign-in"];
  expect(start).toBeGreaterThan(0);
  expect(routes().filter((route) => !open.includes(route) && !guarded.includes(route))).toEqual([]);
  expect(guarded.filter((name) => open.includes(name))).toEqual([]);
});

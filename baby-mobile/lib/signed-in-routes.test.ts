import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const app = join(__dirname, "../app");
const routes = (dir = "", groups = false): string[] => readdirSync(join(app, dir), { withFileTypes: true }).flatMap((entry) =>
  entry.isDirectory() ? entry.name.startsWith("(") && !groups ? [] : routes(join(dir, entry.name)) : /^[^_+].*\.tsx$/.test(entry.name) ? [join(dir, entry.name.replace(/\.tsx$/, ""))] : []);

// Expo Router opens any file in app/ by its link. One left out of both groups opens signed out, with no family to show.
it("keeps every screen that needs an account behind sign-in", () => {
  const layout = readFileSync(join(app, "_layout.tsx"), "utf8"),
    guarded = layout.slice(layout.indexOf("guard={!!isSignedIn}")), names = (text: string) => [...text.matchAll(/<Stack\.Screen name="([^"]+)"/g)].map((match) => match[1]),
    open = ["index", "privacy", "join", "health-information", "sign-in"];
  expect(routes().filter((route) => !open.includes(route) && !names(guarded).includes(route))).toEqual([]);
  expect(names(guarded).filter((name) => open.includes(name))).toEqual([]);
});

import { expect, it } from "vitest";
import { trackers } from "./trackers";

it("gives every tracker an icon of its own, so spit-up and pumping can't be mistaken for each other", () => {
  const icons = trackers.map((tracker) => tracker.icon);
  expect(icons.filter((icon, index) => icons.indexOf(icon) !== index)).toEqual([]);
});

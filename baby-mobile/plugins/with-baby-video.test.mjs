import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { addVideoBackgroundSession } = require("./with-baby-video.cjs");

it("adds an internal module import and preserves the other AppDelegate background handlers", () => {
  const template = execFileSync("tar", [
    "-xOzf", require.resolve("expo/template.tgz"), "package/ios/HelloWorld/AppDelegate.swift",
  ], { encoding: "utf8" });
  const delegate = addVideoBackgroundSession(template);
  expect(delegate).toMatch(/^internal import HafaBabyVideo$/m);
  expect(delegate).not.toMatch(/^import HafaBabyVideo$/m);
  expect(delegate).toMatch(/public override func application\([\s\S]*handleEventsForBackgroundURLSession identifier: String/);
  expect(delegate).toContain("super.application(application, handleEventsForBackgroundURLSession: identifier, completionHandler: completionHandler)");
  expect(addVideoBackgroundSession(delegate)).toBe(delegate);
});

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const ios = (name) => fileURLToPath(new URL(`../modules/hafa-baby-dictation/ios/${name}`, import.meta.url));

it.skipIf(process.platform !== "darwin")("records in complete parts with no gap and no lost last word, stops and keeps on every system event, and uploads safely with nothing left behind", () => {
  const directory = mkdtempSync(join(tmpdir(), "baby-dictation-tests-"));
  const executable = join(directory, "dictation-tests");
  const cases = fileURLToPath(new URL("./__tests__/BabyDictationTests.swift", import.meta.url));
  try {
    execFileSync("xcrun", ["swiftc", "-swift-version", "5", "-parse-as-library", ios("DictationCore.swift"), cases, "-o", executable], { timeout: 120_000 });
    expect(execFileSync(executable, { encoding: "utf8", timeout: 60_000 })).toContain("Baby dictation cases passed");
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
}, 200_000);

// The module wrapper too, against a stub with ExpoModulesCore's public signatures, so a missing import or a changed
// DSL signature fails here rather than in a native build.
it.skipIf(process.platform !== "darwin")("the phone's side, module wrapper included, compiles against the iOS 17 SDK", () => {
  const directory = mkdtempSync(join(tmpdir(), "baby-dictation-sdk-"));
  const target = ["-sdk", "iphonesimulator", "swiftc", "-swift-version", "5", "-target", "arm64-apple-ios17.0-simulator"];
  try {
    execFileSync("xcrun", [...target, "-parse-as-library", "-emit-module", "-module-name", "ExpoModulesCore",
      "-emit-module-path", join(directory, "ExpoModulesCore.swiftmodule"), fileURLToPath(new URL("./__tests__/ExpoModulesCoreStub.swift", import.meta.url))], { timeout: 120_000 });
    execFileSync("xcrun", [...target, "-typecheck", "-I", directory,
      ios("DictationCore.swift"), ios("DictationAudio.swift"), ios("HafaBabyDictationModule.swift")], { timeout: 120_000 });
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
}, 260_000);

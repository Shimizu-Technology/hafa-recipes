import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

it.skipIf(process.platform !== "darwin")("reserves overlapping video parts and cancels a part during staging", () => {
  const directory = mkdtempSync(join(tmpdir(), "baby-video-tests-"));
  const executable = join(directory, "video-tests");
  const source = fileURLToPath(new URL("../modules/hafa-baby-video/ios/BabyVideoSession.swift", import.meta.url));
  const cases = fileURLToPath(new URL("./__tests__/BabyVideoSessionTests.swift", import.meta.url));
  try {
    execFileSync("xcrun", ["swiftc", "-swift-version", "5", "-parse-as-library", source, cases, "-o", executable], { timeout: 60_000 });
    expect(execFileSync(executable, { encoding: "utf8", timeout: 30_000 })).toContain("Baby video session race cases passed");
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
}, 100_000);

it.skipIf(process.platform !== "darwin")("takes a video's location, camera and dates out in place, and refuses what it can't follow", () => {
  const directory = mkdtempSync(join(tmpdir(), "baby-video-metadata-"));
  const executable = join(directory, "metadata-tests");
  const source = fileURLToPath(new URL("../modules/hafa-baby-video/ios/BabyVideoMetadata.swift", import.meta.url));
  const cases = fileURLToPath(new URL("./__tests__/BabyVideoMetadataTests.swift", import.meta.url));
  try {
    execFileSync("xcrun", ["swiftc", "-swift-version", "5", "-parse-as-library", source, cases, "-o", executable], { timeout: 120_000 });
    expect(execFileSync(executable, { encoding: "utf8", timeout: 60_000 })).toContain("Baby video metadata cases passed");
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
}, 200_000);

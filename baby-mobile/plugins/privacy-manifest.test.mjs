import { createRequire } from "node:module";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";

const { sharePrivacy } = createRequire(import.meta.url)("./with-baby-share.cjs");
const modules = fileURLToPath(new URL("../modules/", import.meta.url));
// Apple's required-reason APIs as our own Swift would spell them.
const APIS = {
  UserDefaults: /\bUserDefaults\b/,
  FileTimestamp: /creationDate|contentModificationDate|\b[fl]?stat\(|getattrlist/i,
  DiskSpace: /volumeAvailableCapacity|volumeTotalCapacity|systemFreeSize|\bf?statv?fs\(/,
  SystemBootTime: /systemUptime|mach_absolute_time/,
  ActiveKeyboards: /activeInputModes/,
};
const used = (names) => {
  const swift = names.flatMap((name) => readdirSync(`${modules}${name}/ios`).filter((file) => file.endsWith(".swift"))
    .map((file) => readFileSync(`${modules}${name}/ios/${file}`, "utf8"))).join("\n");
  return Object.keys(APIS).filter((api) => APIS[api].test(swift)).sort();
};
const declared = (manifest) => Object.fromEntries(manifest.NSPrivacyAccessedAPITypes.map((row) =>
  [row.NSPrivacyAccessedAPIType.replace("NSPrivacyAccessedAPICategory", ""), row.NSPrivacyAccessedAPITypeReasons]));

afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

it("declares Apple's reason for every required-reason API our own native modules call", async () => {
  vi.stubEnv("EXPO_PUBLIC_BABY_RELEASE_AUDIENCE", "private-family");
  const app = declared((await import("../app.config")).default.ios.privacyManifests);
  expect(app).toEqual({ UserDefaults: ["CA92.1", "1C8F.1"], FileTimestamp: ["C617.1"], DiskSpace: ["E174.1"], SystemBootTime: ["35F9.1"] });
  expect(used(readdirSync(modules))).toEqual(Object.keys(app).sort());
});

it("does the same for the share extension, and keeps the rest of its manifest", () => {
  const share = sharePrivacy({ NSPrivacyTracking: false, NSPrivacyCollectedDataTypes: [], NSPrivacyAccessedAPITypes: [] });
  expect(share).toMatchObject({ NSPrivacyTracking: false, NSPrivacyCollectedDataTypes: [] });
  expect(declared(share)).toEqual({ UserDefaults: ["CA92.1", "1C8F.1"], FileTimestamp: ["C617.1"] });
  expect(used(["hafa-baby-share"])).toEqual(Object.keys(declared(share)).sort());
});

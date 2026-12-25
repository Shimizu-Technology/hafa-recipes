import { createRequire } from "node:module";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import plist from "@expo/plist";
import { afterEach, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { patchShareController, sharePrivacy } = require("./with-baby-share.cjs");
const { SHARED_SOURCES } = require("./with-baby-care-widget.cjs")._testing;
const shareIntent = join(dirname(require.resolve("expo-share-intent/package.json")), "plugin/build/ios");
const at = (path) => fileURLToPath(new URL(path, import.meta.url));
const native = (folder) => readdirSync(at(folder), { recursive: true }).filter((file) => /\.(?:swift|mm?|h)$/.test(file))
  .map((file) => join(at(folder), file));
const text = (files) => files.map((file) => readFileSync(file, "utf8")).join("\n");

const PREFIX = "NSPrivacyAccessedAPICategory";
// Apple's required-reason APIs, as Swift and Objective-C spell them.
const APIS = {
  UserDefaults: /\b(?:NS)?UserDefaults\b|@AppStorage\b/,
  // Objective-C's names carry a prefix: NSFileCreationDate, NSURLContentModificationDateKey, NSURLVolumeTotalCapacityKey,
  // NSFileSystemFreeSize.
  FileTimestamp: /\b(?:NS(?:File|URL))?(?:file)?(?:creation|modification|contentModification)Date(?:Key)?\b|\b[fl]?stat(?:at)?\(|\bf?getattrlist(?:at|bulk)?\(/i,
  DiskSpace: /\b(?:NSURL)?[vV]olume(?:Available|Total)Capacity|\b(?:NSFileS|s)ystem(?:Free)?Size\b|\bf?statv?fs\(/,
  SystemBootTime: /\bsystemUptime\b|\bmach_absolute_time\b/,
  ActiveKeyboards: /\bactiveInputModes\b/,
};
const used = (source) => Object.keys(APIS).filter((api) => APIS[api].test(source)).map((api) => PREFIX + api).sort();
const kinds = (manifest) => manifest.NSPrivacyAccessedAPITypes.map((row) => row.NSPrivacyAccessedAPIType);
const row = (api, ...reasons) => ({ NSPrivacyAccessedAPIType: PREFIX + api, NSPrivacyAccessedAPITypeReasons: reasons });

afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

it("finds each kind of API by the names it goes by", () => {
  for (const [source, api] of [["UserDefaults.standard", "UserDefaults"], ["@AppStorage(\"a\")", "UserDefaults"], ["[.modificationDate]", "FileTimestamp"],
    [".creationDateKey", "FileTimestamp"], ["fstatat(a, b)", "FileTimestamp"], ["[.systemSize]", "DiskSpace"], ["statfs(a)", "DiskSpace"],
    [".volumeAvailableCapacityForImportantUsageKey", "DiskSpace"], ["ProcessInfo.processInfo.systemUptime", "SystemBootTime"],
    // The same APIs from an Objective-C file or a pod's wrapper.
    ["[NSUserDefaults standardUserDefaults]", "UserDefaults"], ["attributes[NSFileCreationDate]", "FileTimestamp"],
    ["attributes[NSFileModificationDate]", "FileTimestamp"], ["@[NSURLCreationDateKey]", "FileTimestamp"],
    ["@[NSURLContentModificationDateKey]", "FileTimestamp"], ["[attributes fileModificationDate]", "FileTimestamp"],
    ["@[NSURLVolumeAvailableCapacityForImportantUsageKey]", "DiskSpace"], ["@[NSURLVolumeTotalCapacityKey]", "DiskSpace"],
    ["attributes[NSFileSystemFreeSize]", "DiskSpace"], ["attributes[NSFileSystemSize]", "DiskSpace"],
    ["[[NSProcessInfo processInfo] systemUptime]", "SystemBootTime"], ["mach_absolute_time()", "SystemBootTime"],
    ["[UITextInputMode activeInputModes]", "ActiveKeyboards"]])
    expect(used(source), source).toEqual([PREFIX + api]);
  expect(used("let status = state(at: 1)")).toEqual([]);
  expect(used("struct SystemSize {}")).toEqual([]);
});

it("declares Apple's reason for every such API the app's own native code calls", async () => {
  vi.stubEnv("EXPO_PUBLIC_BABY_RELEASE_AUDIENCE", "private-family");
  const app = (await import("../app.config")).default.ios.privacyManifests;
  expect(app.NSPrivacyAccessedAPITypes).toEqual([row("UserDefaults", "CA92.1", "1C8F.1"), row("FileTimestamp", "C617.1"),
    row("DiskSpace", "E174.1"), row("SystemBootTime", "35F9.1")]);
  const injected = readdirSync(at(".")).filter((file) => file.endsWith(".cjs") && file !== "with-baby-share.cjs").map((file) => at(file));
  expect(used(text([...native("../modules"), ...injected]))).toEqual(kinds(app).sort());
});

it("does the same for the share extension, from the source it's built with", () => {
  const upstream = require(join(shareIntent, "writeIosShareExtensionFiles.js")).getPrivacyInfoContent();
  const share = sharePrivacy(plist.parse(upstream));
  expect(share).toEqual({ NSPrivacyTracking: false, NSPrivacyCollectedDataTypes: [],
    NSPrivacyAccessedAPITypes: [row("UserDefaults", "1C8F.1"), row("FileTimestamp", "C617.1")] });
  const controller = readFileSync(join(shareIntent, "ShareExtensionViewController.swift"), "utf8")
    .replace(/let sharedKey: String = "[^"]+"/, 'let sharedKey: String = "hafababyShareKey"');
  const source = patchShareController(controller);
  expect(used(source)).toEqual(kinds(share).sort());
  expect(source).not.toMatch(/UserDefaults\.standard|@AppStorage/);  // 1C8F.1 covers the App Group only.
});

it("and for the widget, which calls none", () => {
  const widget = plist.parse(readFileSync(at("../widget/ios/PrivacyInfo.xcprivacy"), "utf8"));
  const shared = SHARED_SOURCES.map((file) => at(`../modules/hafa-baby-care/ios/${file}`));
  expect(used(text([...native("../widget/ios"), ...shared]))).toEqual(kinds(widget));
});

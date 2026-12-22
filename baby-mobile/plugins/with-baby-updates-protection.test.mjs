import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("../", import.meta.url));
const pluginPath = "./plugins/with-baby-updates-protection.cjs";
const { getConfig } = require("@expo/config");
const plugin = require(join(root, pluginPath));
const { protectUpdatesInAppDelegate } = plugin;
const updatesRoot = dirname(require.resolve("expo-updates/package.json"));
const readTemplate = () => execFileSync("tar", [
  "-xOzf", require.resolve("expo/template.tgz"), "package/ios/HelloWorld/AppDelegate.swift",
], { encoding: "utf8" });

afterEach(() => vi.unstubAllEnvs());

it("installs the iOS update-store hook without changing the default protection", () => {
  vi.stubEnv("EXPO_PUBLIC_BABY_RELEASE_AUDIENCE", "private-family");
  const { exp } = getConfig(root, { skipSDKVersionRequirement: true });
  expect(exp.plugins).toContain(pluginPath);
  expect(exp.ios.entitlements["com.apple.developer.default-data-protection"]).toBe("NSFileProtectionComplete");
});

it("uses the same internal Expo Updates import as the generated module provider", () => {
  const generated = protectUpdatesInAppDelegate(readTemplate());
  expect(generated.match(/^.*\bimport EXUpdates$/gm)).toEqual(["internal import EXUpdates"]);
});

it("protects Expo's cache before the installed template starts React Native", () => {
  const updatesSource = readFileSync(join(updatesRoot, "ios/EXUpdates/UpdatesUtils.swift"), "utf8");
  expect(updatesSource).toContain(".applicationSupportDirectory");
  expect(updatesSource).toContain('appendingPathComponent(".expo-internal")');

  const generated = protectUpdatesInAppDelegate(readTemplate());
  expect(generated).toContain('appendingPathComponent(".expo-internal"');
  expect(generated).toContain(".completeUntilFirstUserAuthentication");
  expect(generated).toMatch(/if !prepareExpoUpdatesProtection\(\) \{\s*\/\/[^\n]*\n\s*AppController\.overrideConfiguration\(configuration: \[UpdatesConfig\.EXUpdatesConfigEnabledKey: false\]\)\s*\}/);
  const call = generated.indexOf("if !prepareExpoUpdatesProtection()");
  expect(call).toBeGreaterThan(generated.indexOf("didFinishLaunchingWithOptions"));
  expect(call).toBeLessThan(generated.indexOf("let delegate = ReactNativeDelegate()"));
  expect(protectUpdatesInAppDelegate(generated)).toBe(generated);
});

it("rejects non-Swift AppDelegates via the config plugin", async () => {
  const { mods } = plugin({});
  await expect(mods.ios.appDelegate({ modResults: { language: "objc", contents: "" } }))
    .rejects.toThrow("requires a Swift AppDelegate");
});

it("rejects an installed Expo Updates controller without the fallback patch before rewriting AppDelegate", async () => {
  const projectRoot = mkdtempSync(join(tmpdir(), "baby-unpatched-expo-"));
  try {
    const dependency = join(projectRoot, "node_modules", "expo-updates");
    const controller = join(dependency, "ios", "EXUpdates", "AppController.swift");
    mkdirSync(dirname(controller), { recursive: true });
    writeFileSync(join(dependency, "package.json"), "{}");
    writeFileSync(controller, "public static func overrideConfiguration(configuration: [String: Any]?) {}");

    const { mods } = plugin({});
    const modResults = { language: "swift", contents: readTemplate() };
    const original = modResults.contents;
    await expect(mods.ios.appDelegate({ modRequest: { projectRoot }, modResults }))
      .rejects.toThrow("Baby's Expo Updates fallback patch is missing");
    expect(modResults.contents).toBe(original);
  } finally {
    rmSync(projectRoot, { force: true, recursive: true });
  }
});

it("replaces a stale generated block without adding a second launch hook", () => {
  const generated = protectUpdatesInAppDelegate(readTemplate());
  const stale = generated.replace(
    /(@generated begin baby-updates-file-protection[^\n]*sync-)[0-9a-f]+[\s\S]+?(\n\/\/ @generated end baby-updates-file-protection)/,
    "$1stale\n    oldMigration()$2",
  );
  expect(stale).toContain("oldMigration()");
  expect(protectUpdatesInAppDelegate(stale)).toBe(generated);
});

it("installs a memory-only HTTP cache before Expo's launch subscribers and defers cleanup while locked", () => {
  const generated = protectUpdatesInAppDelegate(readTemplate());
  expect(generated).toMatch(/willFinishLaunchingWithOptions launchOptions[\s\S]*URLCache\.shared = URLCache\([^\n]*diskCapacity: 0[^\n]*\)[\s\S]*return super\.application\(application, willFinishLaunchingWithOptions:/);
  expect(generated).toMatch(/func applicationProtectedDataDidBecomeAvailable[^{]*\{\s*removeLegacyHTTPCache\(application\)/);
  expect(generated).toMatch(/guard application\.isProtectedDataAvailable[\s\S]*\["Cache\.db", "Cache\.db-wal", "Cache\.db-shm", "Cache\.db-journal", "fsCachedData"\][\s\S]*try files\.removeItem\(at: entry\)[\s\S]*defaults\.set\(true, forKey: migrationKey\)/);
});

it("builds the Expo Updates source that honors a disabled override before opening the database", () => {
  const { expo } = require("../package.json");
  expect(expo.autolinking.ios.buildFromSource).toContain("expo-updates");
  const controller = readFileSync(join(updatesRoot, "ios/EXUpdates/AppController.swift"), "utf8");
  expect(controller).toMatch(/func overrideConfiguration[\s\S]*EXUpdatesConfigEnabledKey\] as\? Bool == false \{\s*let controller = DisabledAppController\(error: nil\)\s*_sharedInstance = controller\s*UpdatesControllerRegistry.sharedInstance.controller = controller\s*return\s*\}/);
  expect(controller).toMatch(/func initializeWithoutStarting\(\) \{\s*if _sharedInstance != nil \{\s*return/);
});

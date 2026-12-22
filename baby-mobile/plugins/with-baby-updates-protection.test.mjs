import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("../", import.meta.url));
const pluginPath = "./plugins/with-baby-updates-protection.cjs";
const { getConfig } = require("@expo/config");

afterEach(() => vi.unstubAllEnvs());

it("installs the iOS update-store hook without changing the default protection", () => {
  vi.stubEnv("EXPO_PUBLIC_BABY_RELEASE_AUDIENCE", "private-family");
  const { exp } = getConfig(root, { skipSDKVersionRequirement: true });
  expect(exp.plugins).toContain(pluginPath);
  expect(exp.ios.entitlements["com.apple.developer.default-data-protection"]).toBe("NSFileProtectionComplete");
});

it("protects Expo's cache before the installed template starts React Native", () => {
  const template = execFileSync("tar", [
    "-xOzf", require.resolve("expo/template.tgz"), "package/ios/HelloWorld/AppDelegate.swift",
  ], { encoding: "utf8" });
  const updatesRoot = dirname(require.resolve("expo-updates/package.json"));
  const updatesSource = readFileSync(join(updatesRoot, "ios/EXUpdates/UpdatesUtils.swift"), "utf8");
  expect(updatesSource).toContain(".applicationSupportDirectory");
  expect(updatesSource).toContain('appendingPathComponent(".expo-internal")');

  const { protectUpdatesInAppDelegate } = require(join(root, pluginPath));
  const generated = protectUpdatesInAppDelegate(template);
  const hook = generated.indexOf(".completeUntilFirstUserAuthentication");
  expect(generated).toContain('appendingPathComponent(".expo-internal"');
  expect(hook).toBeGreaterThan(generated.indexOf("didFinishLaunchingWithOptions"));
  expect(hook).toBeLessThan(generated.indexOf("ExpoReactNativeFactory(delegate:"));
  expect(protectUpdatesInAppDelegate(generated)).toBe(generated);
});

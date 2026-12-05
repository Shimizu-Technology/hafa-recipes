import { createRequire } from "node:module";
import { readFileSync, readdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const plist = require("@expo/plist").default;
const plugin = require("./with-baby-care-widget.cjs");
const { APP_GROUP, BUNDLE_SUFFIX, CONFIG_FILES, KEYCHAIN_GROUP, RESOURCE_FILES, SOURCE_FILES, TARGET_NAME, configureEasExtension, mainAppKeychainGroups } =
  plugin._testing;
const widgetRoot = fileURLToPath(new URL("../widget/ios/", import.meta.url));
const moduleRoot = fileURLToPath(new URL("../modules/hafa-baby-care/", import.meta.url));
const sourcePath = (file) => (file === "BabyCareShared.swift" ? join(moduleRoot, "ios", file) : join(widgetRoot, file));
const shareGroup = "$(AppIdentifierPrefix)com.shimizutechnology.hafababy.share";
afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

describe("Håfa Baby care widget target", () => {
  it("uses Baby's own bundle ID, App Group and Keychain group", () => {
    expect(TARGET_NAME).toBe("HafaBabyCareWidget");
    expect(`com.shimizutechnology.hafababy${BUNDLE_SUFFIX}`).toBe("com.shimizutechnology.hafababy.care");
    expect(APP_GROUP).toBe("group.com.shimizutechnology.hafababy");
    expect(KEYCHAIN_GROUP).toBe("$(AppIdentifierPrefix)com.shimizutechnology.hafababy.care");
    const everything = [readFileSync(new URL("./with-baby-care-widget.cjs", import.meta.url), "utf8"),
      ...readdirSync(widgetRoot).map((file) => readFileSync(join(widgetRoot, file), "utf8")),
      readFileSync(join(moduleRoot, "ios", "BabyCareShared.swift"), "utf8")].join("\n");
    expect(everything).not.toMatch(/recipeextractor|workouts|grocery-widget/i);
  });
  it("names the extension apart from the native module pod", () => {
    // The extension's Swift module shadowed the pod when both were HafaBabyCare, and ExpoModulesProvider failed.
    const podName = readFileSync(join(moduleRoot, "ios", "HafaBabyCare.podspec"), "utf8").match(/s\.name = '([^']+)'/)[1];
    const moduleConfig = JSON.parse(readFileSync(join(moduleRoot, "expo-module.config.json"), "utf8"));
    expect(podName).toBe("HafaBabyCare");
    expect(TARGET_NAME).not.toBe(podName);
    expect(moduleConfig.apple.modules).not.toContain(TARGET_NAME);
  });
  it("declares the EAS extension next to the share extension with only its two entitlements", () => {
    const config = configureEasExtension({
      ios: { bundleIdentifier: "com.shimizutechnology.hafababy" },
      extra: { eas: { build: { experimental: { ios: { appExtensions: [{ targetName: "ShareExtension", bundleIdentifier: "com.shimizutechnology.hafababy.ShareExtension" }] } } } } },
    });
    const extensions = config.extra.eas.build.experimental.ios.appExtensions;
    expect(extensions.map((entry) => entry.targetName)).toEqual(["ShareExtension", TARGET_NAME]);
    expect(extensions[1]).toEqual({
      targetName: TARGET_NAME,
      bundleIdentifier: "com.shimizutechnology.hafababy.care",
      entitlements: { "com.apple.security.application-groups": [APP_GROUP], "keychain-access-groups": [KEYCHAIN_GROUP] },
    });
  });
  it("corrects an existing declaration without duplicating it", () => {
    const config = { ios: { bundleIdentifier: "com.shimizutechnology.hafababy" },
      extra: { eas: { build: { experimental: { ios: { appExtensions: [{ targetName: TARGET_NAME, bundleIdentifier: "wrong", entitlements: { kept: true } }] } } } } } };
    configureEasExtension(configureEasExtension(config));
    const extensions = config.extra.eas.build.experimental.ios.appExtensions;
    expect(extensions).toHaveLength(1);
    expect(extensions[0].bundleIdentifier).toBe("com.shimizutechnology.hafababy.care");
    expect(extensions[0].entitlements.kept).toBe(true);
  });
  it("adds the care group after the app's groups and never moves the first one", () => {
    // Clerk and SecureStore keep unqualified items in the first group, today the share group.
    expect(mainAppKeychainGroups([shareGroup])).toEqual([shareGroup, KEYCHAIN_GROUP]);
    expect(mainAppKeychainGroups(mainAppKeychainGroups([shareGroup]))).toEqual([shareGroup, KEYCHAIN_GROUP]);
    expect(mainAppKeychainGroups([KEYCHAIN_GROUP, shareGroup])).toEqual([shareGroup, KEYCHAIN_GROUP]);
    expect(() => mainAppKeychainGroups(undefined)).toThrow(/own Keychain group must come first/);
    expect(() => mainAppKeychainGroups([KEYCHAIN_GROUP])).toThrow(/own Keychain group must come first/);
  });
  it("ships every file the plugin copies, with the entitlements and Info.plist the target needs", () => {
    for (const file of [...SOURCE_FILES, ...RESOURCE_FILES, ...CONFIG_FILES]) expect(readFileSync(sourcePath(file)).length).toBeGreaterThan(0);
    const entitlements = plist.parse(readFileSync(join(widgetRoot, `${TARGET_NAME}.entitlements`), "utf8"));
    expect(entitlements).toEqual({ "com.apple.security.application-groups": [APP_GROUP], "keychain-access-groups": [KEYCHAIN_GROUP] });
    const info = plist.parse(readFileSync(join(widgetRoot, "Info.plist"), "utf8"));
    expect(info.NSExtension).toEqual({ NSExtensionPointIdentifier: "com.apple.widgetkit-extension" });
    expect(info.BabyCareKeychainGroup).toBe(KEYCHAIN_GROUP);
    expect(info.CFBundleDisplayName).toBe("Håfa Baby");
    const privacy = plist.parse(readFileSync(join(widgetRoot, "PrivacyInfo.xcprivacy"), "utf8"));
    expect(privacy).toEqual({ NSPrivacyTracking: false, NSPrivacyCollectedDataTypes: [], NSPrivacyAccessedAPITypes: [] });
    expect(readFileSync(join(moduleRoot, "ios", "BabyCareShared.swift"), "utf8")).toContain(`"${APP_GROUP}"`);
  });
  it("is in the family app config after the share plugin, with Live Activities on", async () => {
    vi.stubEnv("EXPO_PUBLIC_BABY_RELEASE_AUDIENCE", "private-family");
    const { default: config } = await import("../app.config");
    const plugins = config.plugins.map((entry) => (Array.isArray(entry) ? entry[0] : entry));
    expect(plugins.indexOf("./plugins/with-baby-care-widget.cjs")).toBe(plugins.indexOf("./plugins/with-baby-share.cjs") + 1);
    expect(plugins.at(-1)).toBe("./plugins/with-baby-care-widget.cjs");
    expect(config.ios.infoPlist.NSSupportsLiveActivities).toBe(true);
    expect(config.ios.bundleIdentifier).toBe("com.shimizutechnology.hafababy");
  });
  it("keeps the placeholder free of health claims", () => {
    const placeholder = readFileSync(join(widgetRoot, "HafaBabyCarePlaceholder.swift"), "utf8");
    expect(placeholder).toContain('.configurationDisplayName("Håfa Baby")');
    expect(placeholder).not.toMatch(/health|medical|safe|track/i);
  });
  it.skipIf(process.platform !== "darwin")(
    "typechecks the extension's Swift against the iOS SDK",
    () => {
      const directory = mkdtempSync(join(tmpdir(), "Håfa care typecheck "));
      try {
        const sdk = execFileSync("xcrun", ["--sdk", "iphonesimulator", "--show-sdk-path"], { encoding: "utf8" }).trim();
        execFileSync("xcrun", ["swiftc", "-typecheck", "-parse-as-library", "-swift-version", "5", "-sdk", sdk, "-target", "arm64-apple-ios17.0-simulator",
          "-module-cache-path", directory, ...SOURCE_FILES.map(sourcePath)], { timeout: 110_000, stdio: "pipe" });
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    },
    120_000
  );
});

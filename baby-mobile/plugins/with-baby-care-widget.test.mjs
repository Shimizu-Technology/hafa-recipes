import { createRequire } from "node:module";
import { readFileSync, readdirSync, realpathSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const plist = require("@expo/plist").default;
const { IOSConfig } = require("@expo/config-plugins");
const plugin = require("./with-baby-care-widget.cjs");
const { APP_GROUP, BUNDLE_SUFFIX, CONFIG_FILES, EXTENSION_CONDITION, KEYCHAIN_GROUP, RESOURCE_FILES, SHARED_SOURCES, SOURCE_FILES, TARGET_NAME, configureEasExtension, mainAppKeychainGroups,
  updateWidgetTarget } =
  plugin._testing;
const widgetRoot = fileURLToPath(new URL("../widget/ios/", import.meta.url));
const moduleRoot = fileURLToPath(new URL("../modules/hafa-baby-care/", import.meta.url));
const sourcePath = (file) => (SHARED_SOURCES.includes(file) || ["BabyTimerActivities.swift", "BabyTimerBackgroundDelivery.swift"].includes(file) ? join(moduleRoot, "ios", file) : join(widgetRoot, file));
const section = (source, start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
const shareGroup = "$(AppIdentifierPrefix)com.shimizutechnology.hafababy.share";
afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });
// App only, like BabyTimerActivities.swift: the extension never builds it.
const pushSource = join(moduleRoot, "ios", "BabyLiveActivityPush.swift");

// The smallest project node-xcode can add an extension to: the app target, its project and the empty sections it writes into.
const sections = ["PBXBuildFile", "PBXCopyFilesBuildPhase", "PBXFileReference", "PBXFrameworksBuildPhase", "PBXResourcesBuildPhase", "PBXSourcesBuildPhase"];
const emptyProject = `// !$*UTF8*$!
{ archiveVersion = 1; classes = { }; objectVersion = 54;
  objects = {
${sections.map((name) => `/* Begin ${name} section */\n/* End ${name} section */`).join("\n")}
/* Begin PBXGroup section */
    A00000000000000000000001 = { isa = PBXGroup; children = ( ); sourceTree = "<group>"; };
/* End PBXGroup section */
/* Begin PBXNativeTarget section */
    A00000000000000000000004 = { isa = PBXNativeTarget; buildConfigurationList = A00000000000000000000005; buildPhases = ( ); dependencies = ( ); name = App;
      productName = App; productType = "com.apple.product-type.application"; };
/* End PBXNativeTarget section */
/* Begin PBXProject section */
    A00000000000000000000000 = { isa = PBXProject; attributes = { TargetAttributes = { }; }; buildConfigurationList = A00000000000000000000002;
      compatibilityVersion = "Xcode 12.0"; mainGroup = A00000000000000000000001; projectDirPath = ""; projectRoot = ""; targets = ( A00000000000000000000004 /* App */, ); };
/* End PBXProject section */
/* Begin XCBuildConfiguration section */
    A00000000000000000000003 = { isa = XCBuildConfiguration; buildSettings = { }; name = Debug; };
    A00000000000000000000006 = { isa = XCBuildConfiguration; buildSettings = { DEVELOPMENT_TEAM = TEAM123; PRODUCT_NAME = App; }; name = Debug; };
/* End XCBuildConfiguration section */
/* Begin XCConfigurationList section */
    A00000000000000000000002 = { isa = XCConfigurationList; buildConfigurations = ( A00000000000000000000003 /* Debug */, ); defaultConfigurationName = Debug; };
    A00000000000000000000005 = { isa = XCConfigurationList; buildConfigurations = ( A00000000000000000000006 /* Debug */, ); defaultConfigurationName = Debug; };
/* End XCConfigurationList section */
  };
  rootObject = A00000000000000000000000;
}
`;

describe("Håfa Baby care widget target", () => {
  it("keeps App Group file locks in the suspension-protected transaction helper", () => {
    const helper = realpathSync(sourcePath("BabyAppGroupLock.swift"));
    for (const area of ["modules", "widget", "plugins", "scripts"]) {
      const root = fileURLToPath(new URL(`../${area}/`, import.meta.url));
      for (const file of readdirSync(root, { recursive: true })) {
        if (!/\.(?:swift|m|mm|c|cc|cpp|h|hpp|js|cjs|mjs|ts)$/.test(file) || /(?:^|\/)__tests__\//.test(file) || /\.test\./.test(file)) continue;
        const path = join(root, file);
        if (realpathSync(path) === helper) continue;
        const source = readFileSync(path, "utf8");
        expect(source, file).not.toMatch(/\b(?:flock|lockf|sqlite3_open(?:_v2|16)?)\s*\(|\b(?:O_(?:EX|SH)LOCK|F_(?:OFD_)?SETLK[A-Z_]*|NSFileCoordinator|NSDistributedLock|NSPersistent(?:Store\w*|CloudKitContainer|Container)|ModelContainer)\b/);
        if (file.endsWith(".swift")) {
          for (const [, , body] of source.matchAll(/^([ \t]*).*?\b(?:withFileLock|locked)(?:\([^{}\n]*\))? \{([^\n]*\}|[^\S\n]*\n[\s\S]*?^\1\})/gm)) {
            expect(body, file).not.toMatch(/\b(?:SecItem\w+|UserDefaults)\b/);
          }
        }
      }
    }
    expect(readFileSync(sourcePath("BabyAppGroupLock.swift"), "utf8")).toContain("LOCK_EX | (wait ? 0 : LOCK_NB)");
  });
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
  it("refreshes the version and build number when the target already exists", () => {
    // A prebuild without --clean keeps the target, and used to keep its old MARKETING_VERSION and CURRENT_PROJECT_VERSION.
    const directory = mkdtempSync(join(tmpdir(), "Håfa care target "));
    try {
      const platformProjectRoot = join(directory, "ios");
      const projectFile = join(platformProjectRoot, "App.xcodeproj", "project.pbxproj");
      mkdirSync(join(platformProjectRoot, "App.xcodeproj"), { recursive: true });
      writeFileSync(projectFile, emptyProject);
      const options = { platformProjectRoot, bundleIdentifier: "com.shimizutechnology.hafababy.care", buildNumber: "7", version: "1.2.0" };
      // Each prebuild reads the project from disk, runs the plugin and writes it back.
      const prebuild = (overrides) => {
        const project = IOSConfig.XcodeUtils.getPbxproj(directory);
        updateWidgetTarget(project, { ...options, ...overrides });
        writeFileSync(projectFile, project.writeSync());
        return project;
      };
      const versions = (project) => Object.values(project.pbxXCBuildConfigurationSection())
        .map((entry) => entry?.buildSettings).filter((settings) => settings?.PRODUCT_NAME?.replaceAll('"', "") === TARGET_NAME)
        .map(({ MARKETING_VERSION, CURRENT_PROJECT_VERSION }) => [MARKETING_VERSION, CURRENT_PROJECT_VERSION]);
      const targetNames = (project) => Object.values(project.pbxNativeTargetSection()).filter((target) => target?.isa)
        .map((target) => target.name.replaceAll('"', ""));

      expect(versions(prebuild())).toEqual([['"1.2.0"', '"7"'], ['"1.2.0"', '"7"']]);
      const refreshed = prebuild({ buildNumber: "8", version: "1.3.0" });
      expect(targetNames(refreshed)).toEqual(["App", TARGET_NAME]);
      expect(versions(refreshed)).toEqual([['"1.3.0"', '"8"'], ['"1.3.0"', '"8"']]);

      // pod install rewrites the project the way Xcode does, with no quotes around plain names and values.
      writeFileSync(projectFile, readFileSync(projectFile, "utf8").replace(/"(HafaBabyCareWidget|1\.3\.0|8)"/g, "$1"));
      expect(readFileSync(projectFile, "utf8")).toMatch(/PRODUCT_NAME = HafaBabyCareWidget;/);
      const afterPods = prebuild({ buildNumber: "9", version: "1.4.0" });
      expect(targetNames(afterPods)).toEqual(["App", TARGET_NAME]);
      expect(versions(afterPods)).toEqual([['"1.4.0"', '"9"'], ['"1.4.0"', '"9"']]);
      expect(readFileSync(join(platformProjectRoot, TARGET_NAME, "HafaBabyCareBundle.swift")).length).toBeGreaterThan(0);

      // A target made before the feed timer (M4) lists none of its Swift. An in-place prebuild adds each one, once.
      const sources = (project) => {
        const target = project.pbxTargetByName(TARGET_NAME) ?? project.pbxTargetByName(`"${TARGET_NAME}"`);
        const phases = project.hash.project.objects.PBXSourcesBuildPhase;
        const phase = phases[target.buildPhases.find((one) => phases[one.value]).value];
        return phase.files.map((file) => file.comment.replaceAll('"', "").replace(/ in Sources$/, ""));
      };
      const added = ["BabyTimerWidgetBundle.swift", "BabyTimerActivity.swift", "BabyTimerWords.swift", "BabyTimerAttributes.swift", "TimerIntents.swift"];
      const older = IOSConfig.XcodeUtils.getPbxproj(directory), phases = older.hash.project.objects.PBXSourcesBuildPhase;
      for (const key of Object.keys(phases)) {
        if (typeof phases[key] === "object") phases[key].files = phases[key].files.filter((file) => !added.some((name) => file.comment.replaceAll('"', "").startsWith(name)));
      }
      writeFileSync(projectFile, older.writeSync());
      expect(sources(IOSConfig.XcodeUtils.getPbxproj(directory)).filter((name) => added.includes(name))).toEqual([]);
      expect(sources(prebuild()).sort()).toEqual([...SOURCE_FILES].sort());
      expect(sources(prebuild()).sort()).toEqual([...SOURCE_FILES].sort());
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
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
  it("names the widget plainly, with no health claims, and puts it in its own bundle file", () => {
    const widget = readFileSync(join(widgetRoot, "BabyCareWidget.swift"), "utf8");
    expect(widget).toContain('.configurationDisplayName("Feeding")');
    expect(widget.slice(widget.indexOf("struct BabyCareWidget: Widget"), widget.indexOf("struct BabyCareEntry:"))).not.toMatch(/diaper/i);
    for (const file of ["BabyCareWidget.swift", "BabyCareGlance.swift", "LogDiaperIntent.swift", "BabyTimerActivity.swift", "BabyTimerWords.swift", "TimerIntents.swift"])
      expect(readFileSync(sourcePath(file), "utf8")).not.toMatch(/health|medical|safe|track/i);
    expect(readFileSync(join(widgetRoot, "HafaBabyCareBundle.swift"), "utf8")).toMatch(/@main[\s\S]*BabyCareWidgets\(\)\.body\s+BabyTimerWidgets\(\)\.body/);
    expect(readFileSync(join(widgetRoot, "BabyTimerWidgetBundle.swift"), "utf8")).toContain("struct BabyTimerWidgets: WidgetBundle");
    expect(readFileSync(join(widgetRoot, "BabyCareWidgetBundle.swift"), "utf8")).toContain("struct BabyCareWidgets: WidgetBundle");
    expect(SOURCE_FILES).not.toContain("HafaBabyCarePlaceholder.swift");
  });
  it("uses only the Baby palette from components/ui.tsx", () => {
    const ui = readFileSync(new URL("../components/ui.tsx", import.meta.url), "utf8").toUpperCase();
    const colours = [...readFileSync(join(widgetRoot, "BabyCarePalette.swift"), "utf8").matchAll(/0x([0-9A-F]{6})/gi)].map((match) => match[1].toUpperCase());
    expect(colours.length).toBeGreaterThan(10);
    for (const colour of colours) expect(ui).toContain(`#${colour}`);
    for (const file of ["BabyCareWidget.swift", "BabyCareGlance.swift", "BabyTimerActivity.swift"])
      expect(readFileSync(join(widgetRoot, file), "utf8")).not.toMatch(/0x[0-9A-F]{6}|Color\(red|\.(red|blue|green|orange|pink)\b/i);
  });
  it.skipIf(process.platform !== "darwin")(
    "typechecks the extension's Swift against the iOS SDK",
    () => {
      const directory = mkdtempSync(join(tmpdir(), "Håfa care typecheck "));
      try {
        const sdk = execFileSync("xcrun", ["--sdk", "iphonesimulator", "--show-sdk-path"], { encoding: "utf8" }).trim();
        const ios = ["-typecheck", "-parse-as-library", "-swift-version", "5", "-sdk", sdk, "-target", "arm64-apple-ios17.0-simulator", "-module-cache-path", directory];
        // As the extension target builds them, with its compilation condition.
        execFileSync("xcrun", ["swiftc", ...ios, "-D", EXTENSION_CONDITION, ...SOURCE_FILES.map(sourcePath)], { timeout: 110_000, stdio: "pipe" });
        ios.push(pushSource); // The app build below has the module's push code too.
        // As the module builds them in the app (ExpoModulesCore aside): the intents' perform() and ActivityKit's app-only calls.
        execFileSync("xcrun", ["swiftc", ...ios, ...[...SHARED_SOURCES, "BabyTimerActivities.swift", "BabyTimerBackgroundDelivery.swift"].map(sourcePath)], { timeout: 110_000, stdio: "pipe" });
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    },
    240_000
  );
  it("keeps the home widget to feeding: Bottle, Left and Right, no diaper buttons, and room for the bottle's line", () => {
    const widget = readFileSync(join(widgetRoot, "BabyCareWidget.swift"), "utf8");
    const section = (start, end) => widget.slice(widget.indexOf(start), widget.indexOf(end, widget.indexOf(start)));
    const medium = section("private struct MediumView", "\n}\n");
    // Diapers are logged in the app, where their details are. The intent stays, so a tap from an older widget still goes.
    expect(medium).not.toMatch(/LogDiaperIntent|DiaperButton|"Wet"|"Dirty"|"Both"/);
    expect(widget).not.toContain("struct DiaperButton");
    expect(readdirSync(widgetRoot)).toContain("LogDiaperIntent.swift");
    expect(medium).toContain("UndoPanel(log: undo)");
    // Before a feed: Bottle on top (it opens the app, no Undo), Left and Right below it, each naming its side.
    const idle = medium.slice(medium.lastIndexOf("} else {"));
    expect(idle.indexOf("Link(destination: bottleURL)")).toBeGreaterThan(-1);
    expect(idle.indexOf("Link(destination: bottleURL)")).toBeLessThan(idle.indexOf('SideButton(side: "left"'));
    expect(idle.indexOf('SideButton(side: "left"')).toBeLessThan(idle.indexOf('SideButton(side: "right"'));
    expect(widget).toContain('private let bottleURL = URL(string: "hafababy://bottle")!');
    // During one: Pause on top (no Undo), Switch and Stop below.
    const running = section("} else if let record = glance.feedingRecordId", "} else {");
    expect(running.indexOf("SetFeedPausedIntent")).toBeLessThan(running.indexOf("SwitchFeedSideIntent"));
    expect(running.indexOf("SwitchFeedSideIntent")).toBeLessThan(running.indexOf("StopFeedIntent"));
    // The bottle picture is for the eye only, and gives way at the accessibility sizes.
    const face = section("private struct ButtonFace", "\n}\n");
    expect(face).toMatch(/if let symbol, !typeSize\.isAccessibilitySize \{\s+Image\(systemName: symbol\)[\s\S]*\.accessibilityHidden\(true\)/);
    // No diaper counts: the line under the side is kept for the bottle's countdown.
    expect(section("private struct GlanceText", "\n}\n")).not.toMatch(/counts/i);
  });
  it("marks the action panels pending across the widget, Lock Screen and expanded Island", () => {
    const activity = readFileSync(join(widgetRoot, "BabyTimerActivity.swift"), "utf8");
    const widget = readFileSync(join(widgetRoot, "BabyCareWidget.swift"), "utf8");
    expect(widget).toContain("modifier(CareActionFeedback(ink: ink)).invalidatableContent()");
    expect(widget).toContain(".careActionFeedback(BabyCarePalette.text)");
    expect(widget).not.toContain(".unredacted()");
    expect(activity.match(/TimerControls\(context: context, ink: ink\).careActionFeedback/g)).toHaveLength(2);
    expect(activity).toContain("from: context.state.side");
    expect(activity).toContain("if let note = context.state.note");
    expect(activity.match(/TimerMark\(state: context.state\)/g)).toHaveLength(2);
  });
  it("never puts Undo under the finger that just tapped, and lets VoiceOver read the running timer", () => {
    const activity = readFileSync(join(widgetRoot, "BabyTimerActivity.swift"), "utf8"), widget = readFileSync(join(widgetRoot, "BabyCareWidget.swift"), "utf8");
    // Lock Screen and Island: Undo goes on the half the tap wasn't on. A Switch (left half) puts it on the right, after
    // the words; a Stop (right half) or a Start puts it on the left, before them. The rule itself is in the Swift harness.
    const undoRow = section(activity, "if let undo = context.state.undo, undoOpen(context)", "} else if");
    const onRight = section(undoRow, "if BabyTimerWords.undoOnRight(undo) {", "} else {"), onLeft = section(undoRow, "} else {", "\n      }\n");
    expect(onRight.indexOf("undoWords(undo)")).toBeGreaterThan(-1);
    expect(onRight.indexOf("undoWords(undo)")).toBeLessThan(onRight.indexOf("undoButton(undo)"));
    expect(onLeft.indexOf("undoButton(undo)")).toBeGreaterThan(-1);
    expect(onLeft.indexOf("undoButton(undo)")).toBeLessThan(onLeft.indexOf("undoWords(undo)"));
    expect(activity).toMatch(/func undoButton[\s\S]*UndoFeedTapIntent/);
    expect(readFileSync(join(widgetRoot, "BabyTimerWords.swift"), "utf8")).toContain('static func undoOnRight(_ undo: BabyTimerAttributes.ContentState.Undo) -> Bool { undo.action == "switch" }');
    // Medium widget: Left, Right, Switch and Stop are the bottom row, so Undo is the top half and the words below it.
    const panel = section(widget, "private struct FeedUndoPanel", "\n}\n");
    expect(panel.indexOf("UndoFeedTapIntent")).toBeGreaterThan(-1);
    expect(panel.indexOf("UndoFeedTapIntent")).toBeLessThan(panel.indexOf("BabyCareWords.fed(undo)"));
    // Diaper Undo goes in the half the tap wasn't on (#953): over the words after Both (bottom left), under them after
    // Wet or Dirty (top row). The rule itself is in the Swift harness.
    const diaper = section(widget, "private struct UndoPanel", "\n}\n");
    const top = section(diaper, "if BabyCareWords.undoOnTop(log) {", "} else {"), bottom = section(diaper, "} else {", "\n    }\n");
    expect(top.indexOf("undo\n")).toBeGreaterThan(-1);
    expect(top.indexOf("undo\n")).toBeLessThan(top.indexOf("words\n"));
    expect(bottom.indexOf("words\n")).toBeGreaterThan(-1);
    expect(bottom.indexOf("words\n")).toBeLessThan(bottom.indexOf("undo\n"));
    expect(diaper).toMatch(/private var undo: some View \{\s+Button\(intent: UndoDiaperIntent/);
    expect(readFileSync(join(widgetRoot, "BabyCareGlance.swift"), "utf8")).toContain('static func undoOnTop(_ log: BabyCareRecentLog) -> Bool { log.type == "both" }');
    // The running timer speaks for itself; only the ended length gets words.
    const timer = section(activity, "private struct TimerText", "\n}\n");
    expect(timer).not.toContain('"Elapsed time"');
    expect(timer).toMatch(/BabyTimerWords\.length[\s\S]*accessibilityLabel\(BabyTimerWords\.spokenLength/);
    expect(timer.match(/accessibilityLabel/g)).toHaveLength(1);
    // The card and its ink come from one fixed set per scheme: a dynamic colour can resolve to the other scheme than the
    // background tint on the Lock Screen (light ink on a light card, found on iOS 26.5).
    expect(activity).not.toMatch(/BabyCarePalette\.(background|text|muted|action|onAction|tile|accentText)\b/);
    expect(activity).toContain("BabyCarePalette.ink(scheme)");
    expect(activity).toContain("BabyCarePalette.ink(.dark)");
  });
  it("reads the Lock Screen taps on the timer actor, in the same step as the activities it reconciles", () => {
    // ActivityKit isn't in the harness, so this is checked in the source: read before the actor hop, an intent landing in
    // between would have its Undo card overwritten or its new card ended.
    const activities = readFileSync(sourcePath("BabyTimerActivities.swift"), "utf8"), module = readFileSync(join(moduleRoot, "ios", "HafaBabyCareModule.swift"), "utf8");
    const reconcile = activities.slice(activities.indexOf("static func reconcile("), activities.indexOf("return done", activities.indexOf("static func reconcile(")));
    expect(reconcile.length).toBeGreaterThan(200);
    expect(activities).toMatch(/@BabyTimerActor\s+enum BabyTimerActivities/);
    expect(reconcile.indexOf("store.feedTaps()")).toBeGreaterThan(-1);
    expect(reconcile.indexOf("store.feedTaps()")).toBeLessThan(reconcile.indexOf("live()"));
    const call = module.slice(module.indexOf('AsyncFunction("reconcileFeedActivities")'), module.indexOf('Function("feedTaps")'));
    expect(call).not.toContain("feedTaps()");
    // A queue that can't be read changes nothing; a revoked token ends every card; each start rechecks the session; a
    // change a waiting tap held back leaves the reconcile unfinished. (The rules are tested in the Swift harness.)
    expect(reconcile).toContain("guard let taps = try? store.feedTaps() else { return false }");
    expect(reconcile).toMatch(/BabyTimerPlan\.revoked\(try\? store\.state\(\)\)\s*\{\s*await endAll\(\)/);
    expect(reconcile.indexOf("BabyTimerPlan.startable(attributes")).toBeGreaterThanOrEqual(0);
    expect(reconcile.indexOf("await start(attributes")).toBeGreaterThanOrEqual(0);
    expect(reconcile.indexOf("BabyTimerPlan.startable(attributes")).toBeLessThan(reconcile.indexOf("await start(attributes"));
    // settle's running-card branch treats an unreadable queue as queued, so it doesn't end a card whose Start waits.
    expect(readFileSync(sourcePath("TimerIntents.swift"), "utf8")).toContain("let queued = read.map { $0.contains { $0.recordId == recordId && $0.queued } } ?? true");
    expect(reconcile).toContain("!BabyTimerPlan.blocked(current: current, feeds: desired.feeds, keep: keep)");
    // A revoked token ends the cards, and only counts as done when the app asked for none.
    expect(reconcile).toMatch(/await endAll\(\)[\s\S]*return desired\.feeds\.isEmpty/);
    // Sign-out clears the store before ending the cards, so a reconcile resuming in between finds no session.
    const clear = module.slice(module.indexOf('Function("clearSession")'));
    expect(clear).toMatch(/defer \{[^}]*Task \{ await BabyTimerBackgroundDelivery\.shared\.reconcile\(\) \}\s*Task \{ await BabyTimerActivities\.endAll\(\) \}\s*\}\s*let token = try BabyCareStore\.shared\.clearSession\(\)/);
    // settle decides a stopped card with afterStop; the expanded Island shows where to finish an overdue feed.
    expect(readFileSync(sourcePath("TimerIntents.swift"), "utf8")).toContain("switch BabyTimerPlan.afterStop(read, recordId: recordId, fetched: fetched, snapshot: state?.snapshot)");
    const island = readFileSync(join(widgetRoot, "BabyTimerActivity.swift"), "utf8");
    expect(island.slice(island.indexOf("DynamicIslandExpandedRegion(.bottom)"), island.indexOf("compactLeading"))).toMatch(/if stillFeeding\(context\) \{\s*Text\(BabyTimerWords\.staleHint\(context\.state\)\)/);
    // Every end shows the final card without a stale note or Undo.
    const end = activities.slice(activities.indexOf("static func end("), activities.indexOf("static func endAll("));
    expect(end).toMatch(/\)\.finished\(\)/);
    // The app's flush ends the cards on a revoked token too, not only an intent's settle; and settle keeps a queued Stop.
    expect(module.slice(module.indexOf('AsyncFunction("flushPending")'), module.indexOf('Function("purgeSpace")'))).toContain("BabyTimerActivities.endAll()");
    const intents = readFileSync(sourcePath("TimerIntents.swift"), "utf8");
    expect(intents).toMatch(/case \.end\?: return await BabyTimerActivities\.end\(recordId, final: current\)/);
    expect(intents).toContain("await BabyTimerTaps.start(expected: binding, side: side)");
    expect(intents).toContain("await BabyTimerTaps.setPaused(recordId, pause: pause,");
    expect(readFileSync(join(widgetRoot, "BabyCareWidget.swift"), "utf8")).toContain("StartFeedIntent(binding: glance.binding, side: side)");
    // The medium widget's Switch and Stop name its baby; the Lock Screen's (and older archived taps) don't, and decode nil.
    const widget = readFileSync(join(widgetRoot, "BabyCareWidget.swift"), "utf8");
    expect(widget).toContain("SwitchFeedSideIntent(recordId: record, from: side, binding: binding, widget: true)");
    expect(widget).toContain("StopFeedIntent(recordId: record, binding: binding)");
    for (const intent of ["SwitchFeedSideIntent", "StopFeedIntent"]) {
      const body = intents.slice(intents.indexOf(`struct ${intent}`), intents.indexOf("func perform", intents.indexOf(`struct ${intent}`)));
      expect(body).toMatch(/@Parameter\(title: "Space"\) var spaceId: String\?/);
      expect(body).toMatch(/@Parameter\(title: "Generation"\) var generation: Int\?/);
    }
    // With no card on this phone, or from the widget, Switch goes from the feed as the widget drew it, never the snapshot alone.
    expect(intents).toContain("let drawn = current == nil || widget ? (try? store.runningFeed(now: now)) ?? nil : nil");
    expect(intents).toContain("BabyTimerRequests.switchPlan(recordId: recordId, displayed: displayed, card: current, drawn: drawn,");
    // The Lock Screen's Switch (and one archived before the widget said so) decodes nil and keeps going by its card.
    expect(intents).toMatch(/@Parameter\(title: "From widget"\) var fromWidget: Bool\?/);
    expect(intents).toContain("widget: fromWidget == true");
    expect(intents).not.toContain("runningSide(");
  });
  it("returns from Juniper's Lock Screen taps after local redraw, with delivery scheduled independently", () => {
    const intents = readFileSync(sourcePath("TimerIntents.swift"), "utf8");
    const taps = intents.slice(intents.indexOf("enum BabyTimerTaps"), intents.indexOf("static func settle("));
    expect(taps).not.toMatch(/await deliver\(|await BabyTimerIntentDelivery\.send\(/);
    expect(taps).toContain("BabyTimerBackgroundDelivery.shared.schedule()");
    expect(taps).toContain("await BabyTimerBackgroundDelivery.shared.cancel(");
    const delivery = readFileSync(sourcePath("BabyTimerBackgroundDelivery.swift"), "utf8");
    expect(delivery).toMatch(/URLSessionConfiguration\.background[\s\S]*sharedContainerIdentifier = BabyCareShared\.appGroup/);
    expect(delivery).toContain("configuration.urlCache = nil");
    expect(delivery).toContain("configuration.requestCachePolicy = .reloadIgnoringLocalCacheData");
    expect(delivery).toContain("task.earliestBeginDate = tap.backgroundStart(at: .now())");
    expect(delivery).toContain("task.cancel()");
    expect(delivery).toContain("store.complete(id)");
    expect(JSON.parse(readFileSync(join(moduleRoot, "expo-module.config.json"), "utf8")).apple.appDelegateSubscribers)
      .toContain("BabyTimerBackgroundSubscriber");
  });
  it("checks live task state and bytes before canceling a scheduled Undo", () => {
    const delivery = readFileSync(sourcePath("BabyTimerBackgroundDelivery.swift"), "utf8");
    const cancel = section(delivery, "func cancel(", "\n  }");
    expect(cancel).toMatch(/canCancelUpload\(state: task\.state, bytesSent: task\.countOfBytesSent,\s*earliestBeginDate: task\.earliestBeginDate\)/);
  });
  it("passes a late success to the store even when the tap is no longer pending", () => {
    const delivery = readFileSync(sourcePath("BabyTimerBackgroundDelivery.swift"), "utf8");
    const completed = section(delivery, "private func completed(", "\n  }");
    expect(completed).toMatch(/resolveUndoneUpload\(id, claim: claim, succeeded: accepted\)[\s\S]*guard let tap = pending\.first/);
  });
  it("uses the protected store for upload files and cancels tasks when state can't be read", () => {
    const delivery = readFileSync(sourcePath("BabyTimerBackgroundDelivery.swift"), "utf8");
    expect(section(delivery, "func schedule(", "\n  }")).toContain("store.writeUploadBody(body, tap: tap.id, claim: claim)");
    const reconcile = section(delivery, "func reconcile(", "\n  }");
    expect(reconcile).toContain("store.sweepUploadBodies()");
    expect(reconcile).toContain("store.activeUploads()");
    expect(reconcile).toContain("task.cancel()");
  });
  it("keeps each pending background-session completion handler", () => {
    const delivery = readFileSync(sourcePath("BabyTimerBackgroundDelivery.swift"), "utf8");
    expect(section(delivery, "func reconnect(", "\n  }")).toContain("completionHandlers.append(handler)");
    expect(section(delivery, "func urlSessionDidFinishEvents(", "\n  }")).toMatch(/completionHandlers.removeAll\(\)[\s\S]*handlers.forEach/);
  });
  it("exports the background-session subscriber to Objective-C", () => {
    const module = readFileSync(join(moduleRoot, "ios", "HafaBabyCareModule.swift"), "utf8");
    expect(section(module, "public final class BabyTimerBackgroundSubscriber", "\n}")).toMatch(/@objc\s+(?:@MainActor\s+)?public func application/);
  });
  it("sets the extension-only condition on the widget target and copies every shared source", () => {
    expect(SHARED_SOURCES).toEqual(["BabyCareShared.swift", "BabyAppGroupLock.swift", "BabyTimerAttributes.swift", "TimerIntents.swift"]);
    for (const file of SHARED_SOURCES) expect(SOURCE_FILES).toContain(file);
    const intents = readFileSync(sourcePath("TimerIntents.swift"), "utf8");
    // perform() does nothing in the extension; ActivityKit's app-only calls live in the module only.
    expect(intents).toMatch(/#if !HAFA_BABY_CARE_EXTENSION\s+await BabyTimerTaps\.start\(expected: binding, side: side\)/);
    expect(SOURCE_FILES).not.toContain("BabyTimerActivities.swift");
    expect(readFileSync(new URL("./with-baby-care-widget.cjs", import.meta.url), "utf8")).toContain("SWIFT_ACTIVE_COMPILATION_CONDITIONS = `\"$(inherited) ${EXTENSION_CONDITION}\"`");
  });
  it.skipIf(process.platform !== "darwin")(
    "runs the feed timer: attributes, Start/Switch/Stop requests, the double-tap rule and activity reconcile",
    () => {
      const directory = mkdtempSync(join(tmpdir(), "Håfa timer ")), executable = join(directory, "timer-tests");
      try {
        execFileSync("xcrun", ["swiftc", "-D", "HAFA_BABY_CARE_TESTS", "-parse-as-library", "-module-cache-path", directory,
          sourcePath("BabyCareShared.swift"), sourcePath("BabyAppGroupLock.swift"), sourcePath("BabyTimerAttributes.swift"), sourcePath("TimerIntents.swift"), sourcePath("BabyTimerWords.swift"), sourcePath("BabyCareGlance.swift"),
          fileURLToPath(new URL("./__tests__/BabyTimerTests.swift", import.meta.url)), "-o", executable],
        { timeout: 110_000, stdio: "pipe" });
        expect(execFileSync(executable, ["--juniper-intent"], { encoding: "utf8", timeout: 60_000 })).toContain("Juniper intent cases passed");
        expect(execFileSync(executable, { encoding: "utf8", timeout: 60_000 })).toContain("feed timer cases passed");
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    },
    180_000
  );
  it("asks for a push token for every card, registers it after the feed's Start has gone, and puts the name back", () => {
    // ActivityKit isn't in the harness, so its wiring is checked in the source. The rules are tested in the Swift harness below.
    const activities = readFileSync(sourcePath("BabyTimerActivities.swift"), "utf8"), intents = readFileSync(sourcePath("TimerIntents.swift"), "utf8");
    expect(activities).toMatch(/do \{ _ = try Activity\.request\([^\n]*pushType: \.token\) \}\s*catch \{ _ = try Activity\.request\([^\n]*pushType: nil\) \}/);
    const reconcile = activities.slice(activities.indexOf("static func reconcile("));
    expect(reconcile).toContain("defer { BabyTimerPushTokens.watch() }");
    expect(reconcile.indexOf("mayStart(attributes.recordId)")).toBeGreaterThan(-1);
    expect(reconcile.indexOf("mayStart(attributes.recordId)")).toBeLessThan(reconcile.indexOf("BabyTimerPlan.startable(attributes"));
    // A tap that landed while mayStart waited holds the card.
    expect(reconcile).toMatch(/mayStart\(attributes\.recordId\),[^\n]*\n[^\n]*\n\s*let latest = try\? store\.feedTaps\(\),\s*!BabyTimerPlan\.held\(taps: latest,[^\n]*\.contains\(attributes\.recordId\),\s*BabyTimerPlan\.startable/);
    // Whether the cards are drawn doesn't wait on their tokens: a card the API hasn't taken is sent again from each
    // confirmed sync (registerFeedCards), at the pace each card's wait allows, not from every change to her rows.
    expect(reconcile).not.toContain("pending()");
    expect(section(activities, "static func reconcile(", "\n  }\n")).toMatch(/\n    return done$/);
    // Ending here stops following the cards' tokens, then goes through the registrar, before the cards end: a token or a
    // registration still out can't list them again. A purge or a removed baby does the same for each of its records.
    expect(activities).toMatch(/static func end\([^\n]*\n(?:\s*\/\/[^\n]*\n)+\s*let ending = all\(for: recordId\)\s*let card = ending\.first\.map[^\n]*\n\s*let taking = await BabyLiveActivityRegistrar\.shared\.endingHere\(recordId, activities: BabyTimerPushTokens\.stop\(ending\), binding: card\)\s*for activity in ending \{/);
    // One an earlier launch registered is taken back before a Lock Screen tap's time ends.
    expect(section(activities, "static func end(", "static func endAll(")).toMatch(/await activity\.end\([^\n]*\n\s*\}\n(?:\s*\/\/[^\n]*\n)+\s*if let taking \{ await waitBriefly\(for: taking, seconds: 3\) \}\n\s*\}/);
    expect(activities).toMatch(/static func endAll\(\) async \{\s*await BabyLiveActivityRegistrar\.shared\.endingAll\(BabyTimerPushTokens\.stop\(Activity<BabyTimerAttributes>\.activities\)\)\s*for activity/);
    expect(section(activities, "static func endWhere(", "static func reconcile(")).toMatch(/let ending = [^\n]*\n[\s\S]*endingHere\(recordId, activities: BabyTimerPushTokens\.stop\(ending\.filter[^\n]*\n\s*\}\s*for activity in ending \{ await activity\.end/);
    expect(activities).not.toContain("updatePushedCards { $0.remove");
    const module = readFileSync(join(moduleRoot, "ios", "HafaBabyCareModule.swift"), "utf8");
    expect(module).toContain("OnCreate { Task { await BabyTimerPushTokens.watch() } }");
    expect(module).toContain('Function("registerFeedCards") { _ = Task { await BabyTimerPushTokens.watch() } }');
    expect(readFileSync(join(moduleRoot, "src", "index.ts"), "utf8")).toContain("bridge?.registerFeedCards?.()");
    const settle = intents.slice(intents.indexOf("static func settle("));
    expect(settle).toContain("await BabyTimerPushTokens.tapSent(recordId)");
    // A card that ended there isn't registered again: its watcher takes the registration back.
    expect(settle).toMatch(/return await BabyTimerActivities\.end\(recordId, at: BabyTimerRequests\.endedAt/);
    // A tap that woke the app sends the card's token itself; the watcher the tap started may not have yet.
    const push = readFileSync(pushSource, "utf8"), tapSent = push.slice(push.indexOf("static func tapSent(_ recordId: String) async"));
    expect(tapSent).toMatch(/let activity = BabyTimerActivities\.activity\(for: recordId\)\s*await BabyLiveActivityRegistrar\.shared\.tapSent\(recordId, token: activity\?\.pushToken, binding: activity\.map\(binding\), activity: activity\?\.id\)/);
    // Swiping a card away mid-feed lets the app put it back without asking the API.
    expect(push).toMatch(/let running = dismissed && activity\.content\.state\.endedAt == nil[\s\S]*ended\(recordId, activity: id, running: running\)/);
    // Each card's token task is kept by activity, so ending it here can call it off at once, before ActivityKit says it
    // ended; its token and its end carry the activity, so an older card for the record can't touch a newer one.
    const follow = section(push, "private static func follow(", "private static func take(");
    expect(follow).toMatch(/let tokens = Task \{[\s\S]*take\(token, recordId, binding, id\)[\s\S]*\}\s*following\[id\] = tokens\s*Task \{/);
    expect(follow).toMatch(/tokens\.cancel\(\)\s*following\[id\] = nil/);
    expect(section(push, "static func stop(", "static func tapSent(")).toContain("for activity in activities { following[activity.id]?.cancel() }");
    expect(push).toContain("took(token, recordId: recordId, binding: binding, activity: activity)");
    const card = readFileSync(join(widgetRoot, "BabyTimerActivity.swift"), "utf8");
    expect(card).toContain("let state = shown(context), stale");
    expect(card).not.toContain("spoken(context.state");
    expect(SOURCE_FILES).not.toContain("BabyLiveActivityPush.swift");
  });
  it.skipIf(process.platform !== "darwin")(
    "runs Live Activity pushes: the API's payloads, the name after one, and registering this phone's token",
    () => {
      const directory = mkdtempSync(join(tmpdir(), "Håfa push ")), executable = join(directory, "push-tests");
      try {
        execFileSync("xcrun", ["swiftc", "-D", "HAFA_BABY_CARE_TESTS", "-parse-as-library", "-module-cache-path", directory,
          sourcePath("BabyCareShared.swift"), sourcePath("BabyAppGroupLock.swift"), sourcePath("BabyTimerAttributes.swift"), pushSource, sourcePath("BabyTimerWords.swift"),
          fileURLToPath(new URL("./__tests__/BabyLiveActivityPushTests.swift", import.meta.url)), "-o", executable],
        { timeout: 110_000, stdio: "pipe" });
        expect(execFileSync(executable, [fileURLToPath(new URL("./__tests__/fixtures/live_activity", import.meta.url))], { encoding: "utf8", timeout: 60_000 })).toContain("live activity push cases passed");
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    },
    180_000
  );
  it.skipIf(process.platform !== "darwin")(
    "runs the widget timeline: the midnight reset, staleness, lapsed access and signed out",
    () => {
      const directory = mkdtempSync(join(tmpdir(), "Håfa care glance ")), executable = join(directory, "care-glance-tests");
      try {
        execFileSync("xcrun", ["swiftc", "-D", "HAFA_BABY_CARE_TESTS", "-parse-as-library", "-module-cache-path", directory,
          sourcePath("BabyCareShared.swift"), sourcePath("BabyAppGroupLock.swift"), sourcePath("BabyTimerAttributes.swift"), sourcePath("BabyCareGlance.swift"), sourcePath("LogDiaperIntent.swift"),
          fileURLToPath(new URL("./__tests__/BabyCareGlanceTests.swift", import.meta.url)), "-o", executable],
        { timeout: 110_000, stdio: "pipe" });
        expect(execFileSync(executable, { encoding: "utf8", timeout: 60_000 })).toContain("care widget timeline cases passed");
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    },
    180_000
  );
  it.skipIf(process.platform !== "darwin")(
    "runs the shared store and tap queue against crashes between persisting and removing",
    () => {
      const directory = mkdtempSync(join(tmpdir(), "Håfa care store ")), executable = join(directory, "care-store-tests");
      try {
        execFileSync("xcrun", ["swiftc", "-D", "HAFA_BABY_CARE_TESTS", "-parse-as-library", "-module-cache-path", directory,
          sourcePath("BabyCareShared.swift"), sourcePath("BabyAppGroupLock.swift"), sourcePath("BabyTimerAttributes.swift"), fileURLToPath(new URL("./__tests__/BabyCareSharedTests.swift", import.meta.url)), "-o", executable],
        { timeout: 110_000, stdio: "pipe" });
        expect(execFileSync(executable, { encoding: "utf8", timeout: 60_000 })).toContain("native care store cases passed");
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    },
    180_000
  );
});

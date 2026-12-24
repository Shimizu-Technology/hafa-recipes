const fs = require("node:fs");
const path = require("node:path");
const { createRunOncePlugin, withBaseMod, withInfoPlist } = require("@expo/config-plugins");

// Modeled on mobile/plugins/withHafaGroceryWidget.js. The target hosts the care widgets, the timer Live Activity
// UI and their App Intents. Its IDs are Baby's own and never another app's.
// The target's Swift module takes this name, so it must differ from the HafaBabyCare module pod: a shared name
// makes the app's `import HafaBabyCare` find the extension and lose HafaBabyCareModule.
const TARGET_NAME = "HafaBabyCareWidget";
const BUNDLE_SUFFIX = ".care";
// expo-share-intent already declares this group for the app and the share extension.
const APP_GROUP = "group.com.shimizutechnology.hafababy";
const KEYCHAIN_GROUP = "$(AppIdentifierPrefix)com.shimizutechnology.hafababy.care";
const ENTITLEMENTS_FILE = `${TARGET_NAME}.entitlements`;
const SHARED_SOURCE = "BabyCareShared.swift";
// Compiled into the module (app process) and copied into the extension, so both name the same types.
const SHARED_SOURCES = [SHARED_SOURCE, "BabyAppGroupLock.swift", "BabyTimerAttributes.swift", "TimerIntents.swift"];
const SOURCE_FILES = ["HafaBabyCareBundle.swift", "BabyCareWidgetBundle.swift", "BabyCareWidget.swift", "BabyCareGlance.swift",
  "BabyCarePalette.swift", "LogDiaperIntent.swift", "BabyTimerWidgetBundle.swift", "BabyTimerActivity.swift", "BabyTimerWords.swift",
  ...SHARED_SOURCES];
// Set on the extension only: the timer intents' perform() and ActivityKit's app-only calls are left out there.
const EXTENSION_CONDITION = "HAFA_BABY_CARE_EXTENSION";
const RESOURCE_FILES = ["PrivacyInfo.xcprivacy"];
const CONFIG_FILES = ["Info.plist", ENTITLEMENTS_FILE];
const widgetRoot = path.join(__dirname, "../widget/ios");
const sharedRoot = path.join(__dirname, "../modules/hafa-baby-care/ios");

/**
 * Adds the care group after every group the app already has, and never reorders them. The first group is where
 * Clerk and SecureStore keep items that name no group, so moving it would hide them on phones that already have them.
 */
function mainAppKeychainGroups(existingGroups = []) {
  const kept = existingGroups.filter((group) => group !== KEYCHAIN_GROUP);
  // With no group of its own first, the care group would become the default and take Clerk's and SecureStore's items.
  if (!kept.length) throw new Error("Baby care widget: the app's own Keychain group must come first; run with-baby-share before this plugin.");
  return [...kept, KEYCHAIN_GROUP];
}

function configureEasExtension(config) {
  const bundleIdentifier = `${config.ios.bundleIdentifier}${BUNDLE_SUFFIX}`;
  config.extra ??= {};
  config.extra.eas ??= {};
  config.extra.eas.build ??= {};
  config.extra.eas.build.experimental ??= {};
  config.extra.eas.build.experimental.ios ??= {};
  const extensions = (config.extra.eas.build.experimental.ios.appExtensions ??= []);
  const extension = extensions.find((entry) => entry.targetName === TARGET_NAME);
  const declaration = extension ?? { targetName: TARGET_NAME, bundleIdentifier };
  declaration.bundleIdentifier = bundleIdentifier;
  declaration.entitlements = {
    ...(declaration.entitlements ?? {}),
    "com.apple.security.application-groups": [APP_GROUP],
    "keychain-access-groups": [KEYCHAIN_GROUP],
  };
  if (!extension) extensions.push(declaration);
  return config;
}

function withMainAppCapabilities(config) {
  config = withInfoPlist(config, (mod) => {
    mod.modResults.BabyCareKeychainGroup = KEYCHAIN_GROUP;
    return mod;
  });
  // Runs after the other entitlement plugins, including with-baby-share, so the care group always lands last.
  return withBaseMod(config, {
    platform: "ios",
    mod: "entitlements",
    isProvider: false,
    isIntrospective: true,
    action: async (mod) => {
      mod = await mod.modRequest.nextMod(mod);
      mod.modResults["keychain-access-groups"] = mainAppKeychainGroups(mod.modResults["keychain-access-groups"]);
      return mod;
    },
  });
}

function findDevelopmentTeam(project) {
  for (const entry of Object.values(project.pbxXCBuildConfigurationSection())) {
    const settings = entry?.buildSettings;
    const productName = settings?.PRODUCT_NAME?.replaceAll('"', "");
    if (settings?.DEVELOPMENT_TEAM && productName && !productName.includes("Extension") && productName !== TARGET_NAME)
      return settings.DEVELOPMENT_TEAM.replaceAll('"', "");
  }
  return undefined;
}

function addTargetResource(project, group, resourcesPhase, fileName) {
  const objects = project.hash.project.objects;
  const fileReferenceID = project.generateUuid();
  const buildFileID = project.generateUuid();
  objects.PBXFileReference[fileReferenceID] = {
    isa: "PBXFileReference",
    includeInIndex: 0,
    lastKnownFileType: "unknown",
    name: fileName,
    path: fileName,
    sourceTree: '"<group>"',
  };
  objects.PBXFileReference[`${fileReferenceID}_comment`] = fileName;
  objects.PBXBuildFile[buildFileID] = { isa: "PBXBuildFile", fileRef: fileReferenceID, fileRef_comment: fileName };
  objects.PBXBuildFile[`${buildFileID}_comment`] = `${fileName} in Resources`;
  group.pbxGroup.children.push({ value: fileReferenceID, comment: fileName });
  resourcesPhase.buildPhase.files.push({ value: buildFileID, comment: `${fileName} in Resources` });
}

function copyWidgetFiles(platformProjectRoot) {
  const destination = path.join(platformProjectRoot, TARGET_NAME);
  fs.mkdirSync(destination, { recursive: true });
  for (const file of [...SOURCE_FILES.filter((name) => !SHARED_SOURCES.includes(name)), ...RESOURCE_FILES, ...CONFIG_FILES])
    fs.copyFileSync(path.join(widgetRoot, file), path.join(destination, file));
  for (const file of SHARED_SOURCES) fs.copyFileSync(path.join(sharedRoot, file), path.join(destination, file));
}

function applyTargetBuildSettings(project, { bundleIdentifier, buildNumber, version }) {
  const developmentTeam = findDevelopmentTeam(project);
  for (const entry of Object.values(project.pbxXCBuildConfigurationSection())) {
    const settings = entry?.buildSettings;
    // node-xcode writes the name in quotes and CocoaPods rewrites it without them.
    if (settings?.PRODUCT_NAME?.replaceAll('"', "") !== TARGET_NAME) continue;
    settings.APPLICATION_EXTENSION_API_ONLY = "YES";
    settings.CLANG_ENABLE_MODULES = "YES";
    settings.CODE_SIGN_ENTITLEMENTS = `"${TARGET_NAME}/${ENTITLEMENTS_FILE}"`;
    settings.CODE_SIGN_STYLE = "Automatic";
    settings.CURRENT_PROJECT_VERSION = `"${buildNumber}"`;
    settings.GENERATE_INFOPLIST_FILE = "NO";
    settings.INFOPLIST_FILE = `"${TARGET_NAME}/Info.plist"`;
    settings.IPHONEOS_DEPLOYMENT_TARGET = "17.0";
    settings.MARKETING_VERSION = `"${version}"`;
    settings.PRODUCT_BUNDLE_IDENTIFIER = `"${bundleIdentifier}"`;
    settings.SKIP_INSTALL = "YES";
    settings.SWIFT_ACTIVE_COMPILATION_CONDITIONS = `"$(inherited) ${EXTENSION_CONDITION}"`;
    settings.SWIFT_EMIT_LOC_STRINGS = "YES";
    settings.SWIFT_VERSION = "5.0";
    settings.TARGETED_DEVICE_FAMILY = '"1"';
    if (developmentTeam) settings.DEVELOPMENT_TEAM = developmentTeam;
  }
  return developmentTeam;
}

function addWidgetTarget(project, { platformProjectRoot, ...buildInfo }) {
  copyWidgetFiles(platformProjectRoot);
  const group = project.addPbxGroup([...SOURCE_FILES, ...CONFIG_FILES], TARGET_NAME, TARGET_NAME);
  const groups = project.hash.project.objects.PBXGroup;
  for (const key of Object.keys(groups)) {
    const candidate = groups[key];
    if (typeof candidate === "object" && candidate && candidate.name === undefined && candidate.path === undefined)
      project.addToPbxGroup(group.uuid, key);
  }
  const objects = project.hash.project.objects;
  objects.PBXTargetDependency ??= {};
  objects.PBXContainerItemProxy ??= {};
  const target = project.addTarget(TARGET_NAME, "app_extension", TARGET_NAME);
  project.addBuildPhase(SOURCE_FILES, "PBXSourcesBuildPhase", "Sources", target.uuid);
  const resourcesPhase = project.addBuildPhase([], "PBXResourcesBuildPhase", "Resources", target.uuid);
  // The share extension has a PrivacyInfo.xcprivacy too. A target-scoped reference keeps node-xcode from reusing
  // that one by basename.
  for (const file of RESOURCE_FILES) addTargetResource(project, group, resourcesPhase, file);
  project.addBuildPhase([], "PBXFrameworksBuildPhase", "Frameworks", target.uuid);

  const developmentTeam = applyTargetBuildSettings(project, buildInfo);
  if (developmentTeam) {
    project.addTargetAttribute("DevelopmentTeam", developmentTeam);
    project.addTargetAttribute("DevelopmentTeam", developmentTeam, target);
  }
}

/**
 * A target made by an older build lists only the Swift it had then. Each source this build adds (the feed timer's,
 * M4) goes into the target's group and Sources phase, once; a file already listed is left as it is.
 */
function addMissingSources(project, target) {
  const objects = project.hash.project.objects;
  const phaseID = target.buildPhases.find((phase) => objects.PBXSourcesBuildPhase?.[phase.value])?.value;
  const groupID = Object.keys(objects.PBXGroup).find((key) => {
    const group = objects.PBXGroup[key];
    return typeof group === "object" && [group.name, group.path].some((name) => name?.replaceAll('"', "") === TARGET_NAME);
  });
  if (!phaseID || !groupID) throw Error(`The ${TARGET_NAME} target has no Sources phase or group. Run prebuild with --clean.`);
  const phase = objects.PBXSourcesBuildPhase[phaseID], group = objects.PBXGroup[groupID];
  // node-xcode quotes some names in its comments; CocoaPods writes them bare.
  const listed = new Set(phase.files.map((file) => file.comment?.replaceAll('"', "").replace(/ in Sources$/, "")));
  for (const fileName of SOURCE_FILES.filter((name) => !listed.has(name))) {
    const fileReferenceID = project.generateUuid(), buildFileID = project.generateUuid();
    objects.PBXFileReference[fileReferenceID] = { isa: "PBXFileReference", includeInIndex: 0, lastKnownFileType: "sourcecode.swift",
      name: fileName, path: fileName, sourceTree: '"<group>"' };
    objects.PBXFileReference[`${fileReferenceID}_comment`] = fileName;
    objects.PBXBuildFile[buildFileID] = { isa: "PBXBuildFile", fileRef: fileReferenceID, fileRef_comment: fileName };
    objects.PBXBuildFile[`${buildFileID}_comment`] = `${fileName} in Sources`;
    group.children.push({ value: fileReferenceID, comment: fileName });
    phase.files.push({ value: buildFileID, comment: `${fileName} in Sources` });
  }
}

function updateWidgetTarget(project, options) {
  // node-xcode names a new target in quotes, and only CocoaPods rewrites it without them.
  const target = project.pbxTargetByName(TARGET_NAME) ?? project.pbxTargetByName(`"${TARGET_NAME}"`);
  if (!target) return addWidgetTarget(project, options);
  // An in-place run without --clean keeps the target, so refresh its Swift, add any source it didn't have, and refresh
  // its version and build number.
  copyWidgetFiles(options.platformProjectRoot);
  addMissingSources(project, target);
  applyTargetBuildSettings(project, options);
}

function withWidgetTarget(config) {
  // Runs after expo-share-intent and with-baby-share have built the share target, as the Recipes widget does.
  return withBaseMod(config, {
    platform: "ios",
    mod: "xcodeproj",
    isProvider: false,
    action: async (mod) => {
      mod = await mod.modRequest.nextMod(mod);
      updateWidgetTarget(mod.modResults, {
        platformProjectRoot: mod.modRequest.platformProjectRoot,
        bundleIdentifier: `${mod.ios.bundleIdentifier}${BUNDLE_SUFFIX}`,
        buildNumber: mod.ios.buildNumber ?? "1",
        version: mod.version,
      });
      return mod;
    },
  });
}

function withBabyCareWidget(config) {
  config = configureEasExtension(config);
  config = withMainAppCapabilities(config);
  return withWidgetTarget(config);
}

const plugin = createRunOncePlugin(withBabyCareWidget, "with-baby-care-widget", "1.0.0");
plugin._testing = {
  APP_GROUP,
  BUNDLE_SUFFIX,
  CONFIG_FILES,
  KEYCHAIN_GROUP,
  EXTENSION_CONDITION,
  RESOURCE_FILES,
  SHARED_SOURCES,
  SOURCE_FILES,
  TARGET_NAME,
  configureEasExtension,
  mainAppKeychainGroups,
  updateWidgetTarget,
};
module.exports = plugin;

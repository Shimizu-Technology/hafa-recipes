const { readFileSync, writeFileSync } = require("node:fs");
const { dirname, join } = require("node:path");

// SDK 57 rejects EXUpdatesEnabled=false before saving an override. Honor it
// before validation so a failed cache preparation can skip the database entirely.
const anchor = `  public static func overrideConfiguration(configuration: [String: Any]?) {
    if _sharedInstance != nil {
      fatalError("The method should be called before AppController.initializeWithoutStarting()")
    }
`;
const patched = anchor + `    if configuration?[UpdatesConfig.EXUpdatesConfigEnabledKey] as? Bool == false {
      let controller = DisabledAppController(error: nil)
      _sharedInstance = controller
      UpdatesControllerRegistry.sharedInstance.controller = controller
      return
    }
`;

function appControllerPath(projectRoot) {
  const manifest = require.resolve("expo-updates/package.json", { paths: [projectRoot] });
  return join(dirname(manifest), "ios", "EXUpdates", "AppController.swift");
}

function hasDisabledOverride(source) {
  return source.includes(patched);
}

function patchExpoUpdates(source) {
  if (hasDisabledOverride(source)) return source;
  if (source.split(anchor).length !== 2) {
    throw new Error("Expo Updates changed its iOS override. Review Baby's embedded-bundle fallback before upgrading.");
  }
  return source.replace(anchor, patched);
}

function assertExpoUpdatesPatched(projectRoot) {
  const source = readFileSync(appControllerPath(projectRoot), "utf8");
  if (!hasDisabledOverride(source)) {
    throw new Error("Baby's Expo Updates fallback patch is missing. Run npm run postinstall from baby-mobile before prebuild.");
  }
}

if (require.main === module) {
  const file = appControllerPath(join(__dirname, ".."));
  const source = readFileSync(file, "utf8");
  const updated = patchExpoUpdates(source);
  if (updated !== source) writeFileSync(file, updated);
}

module.exports = { patchExpoUpdates, assertExpoUpdatesPatched };

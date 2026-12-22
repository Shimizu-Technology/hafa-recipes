const { readFileSync, writeFileSync } = require("node:fs");
const { dirname, join } = require("node:path");

const root = dirname(require.resolve("expo-updates/package.json"));
const file = join(root, "ios", "EXUpdates", "AppController.swift");
const source = readFileSync(file, "utf8");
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

if (!source.includes(patched)) {
  if (source.split(anchor).length !== 2) {
    throw new Error("Expo Updates changed its iOS override. Review Baby's embedded-bundle fallback before upgrading.");
  }
  writeFileSync(file, source.replace(anchor, patched));
}

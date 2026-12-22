const { withAppDelegate } = require("@expo/config-plugins");
const { mergeContents } = require("@expo/config-plugins/build/utils/generateCode");

const prepareUpdates = `
    func prepareExpoUpdatesProtection() {
      let files = FileManager.default
      let protection = FileProtectionType.completeUntilFirstUserAuthentication

      func log(_ operation: String, _ error: Error) {
        let cause = error as NSError
        NSLog("[Baby Expo Updates] %@ failed (%@ %ld)", operation, cause.domain, cause.code)
      }

      func protect(_ url: URL, _ attributes: [FileAttributeKey: Any]) throws {
        if attributes[.protectionKey] as? FileProtectionType != protection {
          try files.setAttributes([.protectionKey: protection], ofItemAtPath: url.path)
        }
      }

      do {
        // The path in expo-updates' UpdatesUtils.initializeUpdatesDirectory().
        let support = try files.url(for: .applicationSupportDirectory, in: .userDomainMask,
          appropriateFor: nil, create: true)
        let directory = support.appendingPathComponent(".expo-internal", isDirectory: true)
        try files.createDirectory(at: directory, withIntermediateDirectories: true)
        let attributes = try files.attributesOfItem(atPath: directory.path)
        guard attributes[.type] as? FileAttributeType == .typeDirectory else {
          NSLog("[Baby Expo Updates] Expected a real updates directory")
          return
        }
        // New files inherit the directory's class. Migrate existing entries before Expo opens them.
        try protect(directory, attributes)
        let entries = files.enumerator(at: directory, includingPropertiesForKeys: [], errorHandler: { _, error in
          log("Enumerating the cache", error)
          return true
        })
        while let entry = entries?.nextObject() as? URL {
          do {
            let attributes = try files.attributesOfItem(atPath: entry.path)
            let type = attributes[.type] as? FileAttributeType
            // Leave symlinks alone so the protection change cannot reach outside the cache.
            if type == .typeDirectory || type == .typeRegular {
              try protect(entry, attributes)
            }
          } catch {
            log("Protecting a cache entry", error)
          }
        }
      } catch {
        log("Preparing the cache", error)
      }
    }
    prepareExpoUpdatesProtection()
`.trimEnd();

function protectUpdatesInAppDelegate(contents) {
  return mergeContents({
    src: contents,
    newSrc: prepareUpdates,
    tag: "baby-updates-file-protection",
    // ExpoUpdatesReactDelegateHandler initializes the update store from React Native's root view factory.
    anchor: /^    let delegate = ReactNativeDelegate\(\)$/,
    offset: 0,
    comment: "//",
  }).contents;
}

module.exports = function withBabyUpdatesProtection(config) {
  return withAppDelegate(config, (config) => {
    if (config.modResults.language !== "swift") {
      throw new Error("Baby's Expo Updates protection requires a Swift AppDelegate");
    }
    config.modResults.contents = protectUpdatesInAppDelegate(config.modResults.contents);
    return config;
  });
};
module.exports.protectUpdatesInAppDelegate = protectUpdatesInAppDelegate;

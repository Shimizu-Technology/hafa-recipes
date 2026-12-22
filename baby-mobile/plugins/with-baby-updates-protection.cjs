const { withAppDelegate } = require("@expo/config-plugins");
const { mergeContents } = require("@expo/config-plugins/build/utils/generateCode");
const { assertExpoUpdatesPatched } = require("../scripts/patch-expo-updates.cjs");

const configureHttpCache = `
  public override func application(
    _ application: UIApplication,
    willFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    // Replace the default before Expo or React Native creates a URLSession.
    URLCache.shared = URLCache(memoryCapacity: 4 * 1024 * 1024, diskCapacity: 0, directory: nil)
    removeLegacyHTTPCache(application)
    return super.application(application, willFinishLaunchingWithOptions: launchOptions)
  }

  public func applicationProtectedDataDidBecomeAvailable(_ application: UIApplication) {
    removeLegacyHTTPCache(application)
  }

  private func removeLegacyHTTPCache(_ application: UIApplication) {
    let defaults = UserDefaults.standard
    let migrationKey = "baby.removedLegacyHTTPCacheV2"
    guard application.isProtectedDataAvailable, !defaults.bool(forKey: migrationKey),
      let bundleID = Bundle.main.bundleIdentifier else { return }

    let files = FileManager.default
    do {
      let caches = try files.url(for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: false)
      let directory = caches.appendingPathComponent(bundleID, isDirectory: true)
      // These are Foundation's HTTP cache entries, including its response data directory.
      for name in ["Cache.db", "Cache.db-wal", "Cache.db-shm", "Cache.db-journal", "fsCachedData"] {
        let entry = directory.appendingPathComponent(name)
        do {
          _ = try files.attributesOfItem(atPath: entry.path)
        } catch let error as CocoaError where error.code == .fileNoSuchFile || error.code == .fileReadNoSuchFile {
          continue
        }
        try files.removeItem(at: entry)
      }
      defaults.set(true, forKey: migrationKey)
    } catch {
      let cause = error as NSError
      NSLog("[Baby HTTP cache] Cleanup deferred (%@ %ld)", cause.domain, cause.code)
    }
  }
`.trimEnd();

const prepareUpdates = `
    func prepareExpoUpdatesProtection() -> Bool {
      let files = FileManager.default
      let protection = FileProtectionType.completeUntilFirstUserAuthentication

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
        if !files.fileExists(atPath: directory.path) {
          try files.createDirectory(at: directory, withIntermediateDirectories: false,
            attributes: [.protectionKey: protection])
        }
        let attributes = try files.attributesOfItem(atPath: directory.path)
        guard attributes[.type] as? FileAttributeType == .typeDirectory else {
          throw CocoaError(.fileWriteInvalidFileName)
        }
        // New files inherit the directory's class. Migrate existing entries before Expo opens them.
        try protect(directory, attributes)
        var enumerationError: Error?
        guard let entries = files.enumerator(at: directory, includingPropertiesForKeys: [], errorHandler: { _, error in
          enumerationError = error
          return false
        }) else {
          throw enumerationError ?? CocoaError(.fileReadUnknown)
        }
        while try autoreleasepool(invoking: {
          guard let entry = entries.nextObject() as? URL else { return false }
          let attributes = try files.attributesOfItem(atPath: entry.path)
          let type = attributes[.type] as? FileAttributeType
          // Refuse symlinks so Expo can't open an entry outside the prepared tree.
          guard type == .typeDirectory || type == .typeRegular else {
            throw CocoaError(.fileReadInvalidFileName)
          }
          try protect(entry, attributes)
          return true
        }) {}
        if let enumerationError { throw enumerationError }
        return true
      } catch {
        // Stop on the first failure, including permissions errors when protected data is closed.
        let cause = error as NSError
        NSLog("[Baby Expo Updates] Using bundled JS this launch (%@ %ld)", cause.domain, cause.code)
        return false
      }
    }
    if !prepareExpoUpdatesProtection() {
      // Baby patches SDK 57's override to honor this before Expo opens the cache.
      AppController.overrideConfiguration(configuration: [UpdatesConfig.EXUpdatesConfigEnabledKey: false])
    }
`.trimEnd();

function protectUpdatesInAppDelegate(contents) {
  const imports = mergeContents({
    src: contents,
    newSrc: "internal import EXUpdates",
    tag: "baby-updates-import",
    anchor: /^import ReactAppDependencyProvider$/,
    offset: 1,
    comment: "//",
  }).contents;
  const withCache = mergeContents({
    src: imports,
    newSrc: configureHttpCache,
    tag: "baby-http-cache",
    anchor: /^class AppDelegate: ExpoAppDelegate \{$/,
    offset: 1,
    comment: "//",
  }).contents;
  return mergeContents({
    src: withCache,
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
    assertExpoUpdatesPatched(config.modRequest.projectRoot);
    config.modResults.contents = protectUpdatesInAppDelegate(config.modResults.contents);
    return config;
  });
};
module.exports.protectUpdatesInAppDelegate = protectUpdatesInAppDelegate;

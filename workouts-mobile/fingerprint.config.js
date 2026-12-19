// The runtime fingerprint decides which binaries an OTA update can reach.
// Autolinking covers modules/*/ios and android, but @bacons/apple-targets only
// exposes targets/watch/expo-target.config.js, so add every app-extension target:
// any watch change must need a new build, never ship over the air.
// Symlinks inside extraSources directories are not hashed. targets/watch/Core/WatchInbox.swift
// links to modules/hafa-watch/ios/WatchInbox.swift, which autolinking already covers;
// a new symlink here needs its real file inside a hashed directory too.
/** @type {import('@expo/fingerprint').Config} */
module.exports = {
  extraSources: [{ type: "dir", filePath: "targets", reasons: ["appleTargets"] }],
};

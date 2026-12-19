// The runtime fingerprint decides which binaries an OTA update can reach.
// Autolinking covers modules/*/ios and android, but @bacons/apple-targets only
// exposes targets/watch/expo-target.config.js, so add the whole watch app:
// any watch change must need a new build, never ship over the air.
/** @type {import('@expo/fingerprint').Config} */
module.exports = {
  extraSources: [{ type: "dir", filePath: "targets/watch", reasons: ["workoutsWatchTarget"] }],
};

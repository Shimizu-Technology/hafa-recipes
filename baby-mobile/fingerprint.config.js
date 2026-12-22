// The runtime fingerprint decides which binaries an over-the-air update can reach. The widget and share extension are
// built from files their config plugins copy in at prebuild, which the fingerprint can't see on its own, so changing
// any of them must change the fingerprint (and need a new build). That includes the share card's fonts, which the share
// plugin copies out of their font packages. Swift tests are left out: they don't ship.
const fs = require("node:fs");
const path = require("node:path");

const pluginFiles = fs
  .readdirSync(path.join(__dirname, "plugins"))
  .filter((file) => /\.(swift|png)$/.test(file))
  .sort()
  .map((file) => ({ type: "file", filePath: `plugins/${file}`, reasons: ["babyShareExtension"] }));

// A fixed node_modules path (not require.resolve), so the fingerprint is the same in every checkout.
const shareFonts = require("./plugins/with-baby-share.cjs").shareFonts.map((font) => ({
  type: "file",
  filePath: `node_modules/${font}`,
  reasons: ["babyShareExtension"],
}));

/** @type {import('expo/fingerprint').Config} */
module.exports = {
  extraSources: [
    { type: "dir", filePath: "widget/ios", reasons: ["babyCareWidget"] },
    { type: "file", filePath: "scripts/patch-expo-updates.cjs", reasons: ["babyExpoUpdatesFallback"] },
    ...pluginFiles,
    ...shareFonts,
  ],
};

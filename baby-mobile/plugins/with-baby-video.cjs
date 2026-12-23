const { withAppDelegate } = require("@expo/config-plugins");
const { mergeContents } = require("@expo/config-plugins/build/utils/generateCode");

module.exports = (config) => withAppDelegate(config, (mod) => {
  if (mod.modResults.language !== "swift") throw Error("Baby video uploads require a Swift AppDelegate");
  let src = mod.modResults.contents;
  if (!src.includes("import HafaBabyVideo\n")) src = "import HafaBabyVideo\n" + src;
  // The legacy Expo filesystem subscriber only completes sessions it owns. Route this session first so its
  // completion can reach UIKit, and leave all other background sessions on Expo's existing path.
  mod.modResults.contents = mergeContents({
    src,
    tag: "baby-video-background-session",
    anchor: /^class AppDelegate: ExpoAppDelegate \{$/,
    offset: 1,
    comment: "//",
    newSrc: `  override func application(
    _ application: UIApplication,
    handleEventsForBackgroundURLSession identifier: String,
    completionHandler: @escaping () -> Void
  ) {
    if BabyVideoBackgroundEvents.handle(identifier, completionHandler: completionHandler) { return }
    super.application(application, handleEventsForBackgroundURLSession: identifier, completionHandler: completionHandler)
  }`,
  }).contents;
  return mod;
});

const { withAppDelegate } = require("@expo/config-plugins");
const { mergeContents } = require("@expo/config-plugins/build/utils/generateCode");

function addVideoBackgroundSession(contents) {
  const src = mergeContents({ src: contents, tag: "baby-video-import", anchor: /^import ReactAppDependencyProvider$/,
    offset: 1, comment: "//", newSrc: "internal import HafaBabyVideo" }).contents;
  // The legacy Expo filesystem subscriber only completes sessions it owns. Route this session first so its
  // completion can reach UIKit, and leave all other background sessions on Expo's existing path.
  return mergeContents({
    src,
    tag: "baby-video-background-session",
    anchor: /^class AppDelegate: ExpoAppDelegate \{$/,
    offset: 1,
    comment: "//",
    newSrc: `  public override func application(
    _ application: UIApplication,
    handleEventsForBackgroundURLSession identifier: String,
    completionHandler: @escaping () -> Void
  ) {
    if BabyVideoBackgroundEvents.handle(identifier, completionHandler: completionHandler) { return }
    super.application(application, handleEventsForBackgroundURLSession: identifier, completionHandler: completionHandler)
  }`,
  }).contents;
}

module.exports = (config) => withAppDelegate(config, (mod) => {
  if (mod.modResults.language !== "swift") throw Error("Baby video uploads require a Swift AppDelegate");
  mod.modResults.contents = addVideoBackgroundSession(mod.modResults.contents);
  return mod;
});
module.exports.addVideoBackgroundSession = addVideoBackgroundSession;

import type { ExpoConfig } from "expo/config";
const babyShareActivation = require("./plugins/share-activation.cjs") as string;
const { assertHealthRelease } = require("./lib/health-release.cjs");
// Fail closed for direct builds, exports and OTA updates, which may have no EAS_BUILD_PROFILE.
// Updates go only through scripts/publish-update.mjs, which sets the audience for the channel and keeps this gate.
// healthAudience stays in `extra`: it is part of the runtime fingerprint, so family and public binaries never share updates.
// Local npm commands and the family EAS profile explicitly select private-family.
const healthAudience = process.env.EXPO_PUBLIC_BABY_RELEASE_AUDIENCE ?? "public";
assertHealthRelease(healthAudience);
const projectId = "12a0a2fa-0a4e-404e-b0d5-62e737eb859d";
// Splash grounds match Baby's Sand & Cocoa app backgrounds (light sand, warm near-black) so launch has no colour jump.
// Icons and splash come from assets/brand/*.svg.
const sand = "#F8F3EE";
const darkGround = "#14110F";
const microphoneUse = "Håfa Baby uses the microphone only while you’re talking to it in Ask, to turn what you say into text.";
const config: ExpoConfig = {
  name: "Håfa Baby",
  icon: "./assets/icon.png",
  slug: "hafa-baby",
  owner: "shimizutechnology",
  version: "1.2.0",
  // An update reaches only binaries whose native fingerprint matches (widget, share extension, App Intents included).
  runtimeVersion: { policy: "fingerprint" },
  // Check on launch without waiting (fallbackToCacheTimeout 0); a downloaded update applies on the next cold start.
  updates: { url: `https://u.expo.dev/${projectId}`, checkAutomatically: "ON_LOAD", fallbackToCacheTimeout: 0 },
  scheme: "hafababy",
  orientation: "portrait",
  userInterfaceStyle: "automatic",
  ios: {
    bundleIdentifier: "com.shimizutechnology.hafababy",
    appleTeamId: "4T358A5S74",
    supportsTablet: false,
    usesAppleSignIn: true,
    associatedDomains: ["webcredentials:clerk.hafa-recipes.com", "applinks:shimizu-technology.com"],
    entitlements: {
      "com.apple.developer.default-data-protection": "NSFileProtectionComplete",
      // Lets a reminder someone chose come through quiet hours. Apple's App ID needs this capability too.
      "com.apple.developer.usernotifications.time-sensitive": true,
    },
    // Apple's required reasons for what our own native modules call. Third-party libraries ship their own manifests.
    privacyManifests: {
      NSPrivacyAccessedAPITypes: [
        // The app's own settings, and the App Group it shares with the share extension.
        { NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategoryUserDefaults", NSPrivacyAccessedAPITypeReasons: ["CA92.1", "1C8F.1"] },
        // When a waiting share's folder in the App Group was made, to clear old ones (hafa-baby-share).
        { NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategoryFileTimestamp", NSPrivacyAccessedAPITypeReasons: ["C617.1"] },
        // Room for a voice recording before and while it's made (hafa-baby-dictation).
        { NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategoryDiskSpace", NSPrivacyAccessedAPITypeReasons: ["E174.1"] },
        // The timers inside a voice recording, whatever the wall clock does (hafa-baby-dictation).
        { NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategorySystemBootTime", NSPrivacyAccessedAPITypeReasons: ["35F9.1"] },
      ],
    },
    // The care timers show as Live Activities. Their UI lives in the HafaBabyCareWidget extension.
    infoPlist: { ITSAppUsesNonExemptEncryption: false, NSSupportsLiveActivities: true },
    icon: { light: "./assets/icon.png", dark: "./assets/icon-dark.png", tinted: "./assets/icon-tinted.png" },
  },
  // The calendar module's plugin applies by itself and would ask for these. The add-event sheet needs neither.
  // RECORD_AUDIO: voice typing is iOS only (modules/hafa-baby-dictation).
  android: { package: "com.shimizutechnology.hafababy", allowBackup: false, predictiveBackGestureEnabled: true, blockedPermissions: ["android.permission.READ_CALENDAR", "android.permission.WRITE_CALENDAR", "android.permission.RECORD_AUDIO"] },
  web: { bundler: "metro", output: "single" },
  plugins: [
    "expo-router",
    "expo-secure-store",
    "expo-apple-authentication",
    "@clerk/expo",
    "expo-web-browser",
    "expo-font",
    "expo-system-ui",
    [
      "expo-splash-screen",
      {
        image: "./assets/splash.png",
        imageWidth: 128,
        resizeMode: "contain",
        backgroundColor: sand,
        dark: { image: "./assets/splash-dark.png", backgroundColor: darkGround },
      },
    ],
    [
      "expo-share-intent",
      {
        iosAppGroupIdentifier: "group.com.shimizutechnology.hafababy",
        iosActivationRules: babyShareActivation,
        androidIntentFilters: ["text/*", "image/*", "application/pdf", "video/*", "audio/*"],
      },
    ],
    [
      "expo-image-picker",
      {
        photosPermission: "Choose a photo or video for your private library or journal.",
        cameraPermission: "Capture a photo for your private journal or saved source.",
        // The picker never records sound. This is the iOS microphone string for voice typing in Ask
        // (modules/hafa-baby-dictation); `false` here would delete it. Android blocks RECORD_AUDIO below: no mic there.
        microphonePermission: microphoneUse,
      },
    ],
    "expo-document-picker",
    "expo-sharing",
    "expo-notifications",
    // Its plugin applies by itself if it isn't listed, with usage strings for access this app never asks for.
    // The app only opens the system's add-event sheet and never asks for access. Apple still requires these words because the module can.
    ["expo-calendar", {
      calendarPermission: "Håfa Baby adds an event to your calendar only when you ask it to.",
      writeOnlyCalendarPermission: "Håfa Baby adds an event to your calendar only when you ask it to.",
      writeOnlyAccess: true,
      remindersPermission: "Håfa Baby doesn't use your reminders.",
    }],
    "@react-native-community/datetimepicker",
    ["expo-build-properties", { ios: { deploymentTarget: "17.0" }, android: { minSdkVersion: 26 } }],
    "./plugins/with-baby-updates-protection.cjs",
    "./plugins/with-baby-video.cjs",
    "./plugins/with-baby-share.cjs",
    // After the share plugin, so the care Keychain group is added after the app's existing groups.
    "./plugins/with-baby-care-widget.cjs",
  ],
  experiments: { typedRoutes: true },
  extra: { eas: { projectId }, healthAudience },
};
export default config;

const fs = require("node:fs/promises");
const path = require("node:path");
const { AndroidConfig, withAndroidManifest, withDangerousMod } = require("@expo/config-plugins");

const receiver = ".ReminderTimezoneReceiver";

module.exports = function withReminderTimezone(config) {
  config = withAndroidManifest(config, (mod) => {
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    app.receiver ??= [];
    if (!app.receiver.some((entry) => entry.$["android:name"] === receiver)) {
      app.receiver.push({
        $: { "android:name": receiver, "android:exported": "false" },
        "intent-filter": [{ action: [{ $: { "android:name": "android.intent.action.TIMEZONE_CHANGED" } }] }],
      });
    }
    return mod;
  });
  return withDangerousMod(config, ["android", async (mod) => {
    const packageName = mod.android.package;
    const folder = path.join(mod.modRequest.platformProjectRoot, "app/src/main/java", ...packageName.split("."));
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, "ReminderTimezoneReceiver.kt"), `package ${packageName}

import android.content.Context
import android.content.Intent
import expo.modules.notifications.service.NotificationsService

// Expo's daily alarms use the local clock, but Android stores their next fire time
// as an instant. Ask Expo to recompute its alarms even when the app is closed.
class ReminderTimezoneReceiver : NotificationsService() {
  override fun handleIntent(context: Context, intent: Intent) {
    if (intent.action == Intent.ACTION_TIMEZONE_CHANGED) {
      onSetupScheduledNotifications(context, intent)
    }
  }
}
`);
    return mod;
  }]);
};

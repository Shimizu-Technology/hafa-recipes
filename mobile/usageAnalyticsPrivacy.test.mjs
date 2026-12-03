import { readFileSync } from 'node:fs';
import plist from '@expo/plist';
import { describe, expect, it } from 'vitest';
import { getPrivacyInfoContent } from 'expo-share-intent/plugin/build/ios/writeIosShareExtensionFiles.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const app = JSON.parse(read('./app.json')).expo.ios.privacyManifests;
const widget = plist.parse(read('./widget/ios/PrivacyInfo.xcprivacy'));
const share = plist.parse(getPrivacyInfoContent());
const reason = (category, ...reasons) => ({
  NSPrivacyAccessedAPIType: `NSPrivacyAccessedAPICategory${category}`,
  NSPrivacyAccessedAPITypeReasons: reasons,
});

describe('Recipes iOS privacy manifests', () => {
  it('declares app interaction and the anonymous installation ID solely for analytics', () => {
    expect(app.NSPrivacyTracking).toBe(false);
    expect(app.NSPrivacyCollectedDataTypes).toEqual(['ProductInteraction', 'DeviceID'].map(type => ({
      NSPrivacyCollectedDataType: `NSPrivacyCollectedDataType${type}`,
      NSPrivacyCollectedDataTypeLinked: false,
      NSPrivacyCollectedDataTypeTracking: false,
      NSPrivacyCollectedDataTypePurposes: ['NSPrivacyCollectedDataTypePurposeAnalytics'],
    })));
    expect(app.NSPrivacyAccessedAPITypes).toEqual([
      reason('FileTimestamp', 'C617.1'),
      reason('SystemBootTime', '35F9.1'),
      reason('UserDefaults', 'CA92.1', '1C8F.1'),
    ]);
  });

  it('declares the share bridge APIs and keeps both extensions free of analytics collection', () => {
    for (const extension of [widget, share]) {
      expect(extension.NSPrivacyTracking).toBe(false);
      expect(extension.NSPrivacyCollectedDataTypes).toEqual([]);
    }
    expect(widget.NSPrivacyAccessedAPITypes).toEqual([]);
    expect(share.NSPrivacyAccessedAPITypes).toEqual([
      reason('UserDefaults', '1C8F.1'),
      reason('FileTimestamp', 'C617.1'),
      reason('SystemBootTime', '35F9.1'),
    ]);
  });
});

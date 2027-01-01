import { Alert, Linking } from 'react-native';

/** Once it's been turned down the phone never asks again, so the way back is Settings, one tap from here. */
export function askForAccess(to: 'camera' | 'photos') {
  Alert.alert(to === 'camera' ? 'Camera access is off' : 'Photo access is off', `Turn on ${to === 'camera' ? 'Camera' : 'Photos'} for Håfa Recipes in Settings, then try again.`, [
    { text: 'Not now', style: 'cancel' },
    { text: 'Open Settings', onPress: () => { void Linking.openSettings().catch(() => Alert.alert('Couldn’t open Settings', 'Open Settings on your phone and choose Håfa Recipes.')); } },
  ]);
}

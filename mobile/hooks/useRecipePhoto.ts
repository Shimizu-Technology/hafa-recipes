import { useEffect, useRef } from 'react';
import { Alert } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { askForAccess } from '@/lib/photoAccess';
import { preserveDraftImage, privateRecipeDrafts } from '@/lib/privateRecipeDrafts';

const OPTIONS: ImagePicker.ImagePickerOptions = { mediaTypes: ImagePicker.MediaTypeOptions?.Images, allowsEditing: true, aspect: [4, 3], quality: 0.8 };

/** Takes or picks a recipe's photo and keeps a copy of it with the draft, for the account that was signed in when it was asked for. */
export function useRecipePhoto({ ownerId, onPick, onPutBack, onRemove }: {
  ownerId: string | null;
  onPick: (uri: string) => void;
  /** Only when the recipe's saved photo isn't the one showing. */
  onPutBack?: () => void;
  /** Only when there's one to take away. */
  onRemove?: () => void;
}) {
  const current = useRef({ ownerId, mounted: true });
  current.current.ownerId = ownerId;
  useEffect(() => { current.current.mounted = true; return () => { current.current.mounted = false; }; }, []);
  const get = async (from: 'camera' | 'photos') => {
    const isHere = () => current.current.mounted && !!ownerId && current.current.ownerId === ownerId;
    if (!ownerId) { Alert.alert('One moment', 'Your drafts are still loading. Try again.'); return; }
    try {
      const lease = privateRecipeDrafts.lease(ownerId);
      const guard = () => { if (!isHere()) throw new Error('Account changed'); privateRecipeDrafts.assert(lease); };
      const { status } = await (from === 'camera' ? ImagePicker.requestCameraPermissionsAsync() : ImagePicker.requestMediaLibraryPermissionsAsync());
      if (status !== 'granted') { askForAccess(from); return; }
      guard();
      const result = await (from === 'camera' ? ImagePicker.launchCameraAsync(OPTIONS) : ImagePicker.launchImageLibraryAsync(OPTIONS));
      if (result.canceled || !result.assets[0]) return;
      guard();
      const uri = await preserveDraftImage(lease, result.assets[0].uri, guard, 'photo');
      guard(); onPick(uri);
    } catch { if (isHere()) Alert.alert('Photo unavailable', from === 'camera' ? 'Please take the photo again.' : 'Please choose the photo again.'); }
  };
  return () => Alert.alert('Recipe photo', undefined, [
    { text: 'Take photo', onPress: () => { void get('camera'); } },
    { text: 'Choose from library', onPress: () => { void get('photos'); } },
    ...(onPutBack ? [{ text: 'Put back the saved photo', onPress: onPutBack }] : []),
    ...(onRemove ? [{ text: 'Remove photo', onPress: onRemove, style: 'destructive' as const }] : []),
    { text: 'Cancel', style: 'cancel' as const },
  ]);
}

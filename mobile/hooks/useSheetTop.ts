import { Platform } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

/**
 * The room to leave above a page sheet's own header. On iOS the sheet already starts under the status bar, so adding
 * the window's inset again left an empty band; on Android it fills the window.
 */
export function useSheetTop() {
  const { top } = useSafeAreaInsets();
  return Platform.OS === 'ios' ? 0 : top;
}

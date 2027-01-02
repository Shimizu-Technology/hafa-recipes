import { Keyboard, Pressable, StyleSheet } from 'react-native';

/**
 * The dimmed area that closes a sheet, or only puts the keyboard away when someone is typing. Put it before the sheet, never around it: while a touchable
 * that wraps a scroll view has the touch, iOS turns that scroll view's scrolling off, so a drag that
 * starts on a blank spot (between two cards, beside a heading) does nothing.
 */
export function TapOutside({ onPress }: { onPress: () => void }) {
  return <Pressable nativeID="tap-outside" accessible={false} focusable={false} importantForAccessibility="no" style={StyleSheet.absoluteFill} onPress={() => (Keyboard.isVisible() ? Keyboard.dismiss() : onPress())} />;
}

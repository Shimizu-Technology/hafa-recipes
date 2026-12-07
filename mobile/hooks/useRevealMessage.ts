import { useCallback, useEffect, useRef } from 'react';
import { Keyboard, useWindowDimensions, type NativeScrollEvent, type NativeSyntheticEvent, type ScrollView, type View } from 'react-native';

/** Room kept under a revealed message for the home indicator and a little air. */
const BOTTOM_MARGIN = 48;

/**
 * How far to scroll so a message whose bottom edge sits at `bottom` (window coordinates) is visible,
 * or null when it already is. Scrolls only by the overflow, so the button above it moves as little as possible.
 */
export function revealOffset(bottom: number, windowHeight: number, offset: number, margin = BOTTOM_MARGIN): number | null {
  const overflow = bottom + margin - windowHeight;
  return overflow > 0 ? offset + overflow : null;
}

/**
 * A failed submit shows its message under the button (UI-07), which can land under the keyboard or below
 * the fold. When `message` appears, this lowers the keyboard and then scrolls just far enough to show it.
 * Spread `scrollProps` on the ScrollView and attach `messageRef` to the message.
 */
export function useRevealMessage(message: string | null | undefined) {
  const scrollRef = useRef<ScrollView | null>(null);
  const messageRef = useRef<View | null>(null);
  const offset = useRef(0);
  const { height } = useWindowDimensions();
  const heightRef = useRef(height);
  heightRef.current = height;
  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    offset.current = event.nativeEvent.contentOffset.y;
  }, []);

  useEffect(() => {
    if (!message) return;
    let cancelled = false;
    // Measure after the message has laid out (and the keyboard has gone).
    const reveal = () => setTimeout(() => {
      messageRef.current?.measureInWindow?.((_x, y, _width, messageHeight) => {
        const next = cancelled ? null : revealOffset(y + messageHeight, heightRef.current, offset.current);
        if (next != null) scrollRef.current?.scrollTo({ y: next, animated: true });
      });
    }, 0);
    if (Keyboard.isVisible()) {
      const hidden = Keyboard.addListener('keyboardDidHide', () => { hidden.remove(); reveal(); });
      Keyboard.dismiss();
      return () => { cancelled = true; hidden.remove(); };
    }
    reveal();
    return () => { cancelled = true; };
  }, [message]);

  return { messageRef, scrollProps: { ref: scrollRef, onScroll, scrollEventThrottle: 16 } };
}

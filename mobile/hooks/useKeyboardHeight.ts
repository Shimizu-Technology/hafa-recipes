import { useEffect, useState } from 'react';
import { Dimensions, Keyboard, Platform, type KeyboardMetrics } from 'react-native';

/** What it covers, not how tall it is: one sliding away keeps its height, and one floating on an iPad covers no edge. */
function covered(keyboard?: KeyboardMetrics) {
  const { width, height } = Dimensions.get('window');
  if (!keyboard?.height || keyboard.width < width - 1 || keyboard.screenY + keyboard.height < height - 1) return 0;
  return Math.min(keyboard.height, Math.max(0, height - keyboard.screenY));
}
const now = () => Platform.OS === 'ios' && Keyboard.isVisible() ? covered(Keyboard.metrics()) : 0;

/**
 * How much of a sheet's bottom the keyboard covers on iOS, while the sheet is open. KeyboardAvoidingView measures from its
 * own parent, so inside a page sheet it leaves the field short by the height above the sheet. Android resizes the window itself.
 */
export function useKeyboardHeight(isOpen: boolean) {
  const [height, setHeight] = useState(() => isOpen ? now() : 0);
  useEffect(() => {
    if (Platform.OS !== 'ios' || !isOpen) return;
    setHeight(now());
    const shown = Keyboard.addListener('keyboardWillChangeFrame', ({ endCoordinates, duration }) => {
      if (duration) Keyboard.scheduleLayoutAnimation({ endCoordinates, duration, easing: 'keyboard' });
      setHeight(covered(endCoordinates));
    });
    const hidden = Keyboard.addListener('keyboardWillHide', () => setHeight(0));
    return () => { shown.remove(); hidden.remove(); setHeight(0); };
  }, [isOpen]);
  return height;
}

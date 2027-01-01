import { useEffect, useState } from 'react';
import { Keyboard, Platform } from 'react-native';

/**
 * How much of a sheet's bottom the keyboard covers on iOS. KeyboardAvoidingView measures from its own parent, so inside a
 * page sheet it leaves the field short by the height above the sheet. Android resizes the window itself.
 */
export function useKeyboardHeight() {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    const shown = Keyboard.addListener('keyboardWillChangeFrame', ({ endCoordinates, duration }) => {
      if (duration) Keyboard.scheduleLayoutAnimation({ endCoordinates, duration, easing: 'keyboard' });
      setHeight(Math.max(0, endCoordinates.height));
    });
    const hidden = Keyboard.addListener('keyboardWillHide', () => setHeight(0));
    return () => { shown.remove(); hidden.remove(); };
  }, []);
  return height;
}

import { useEffect, useState } from "react";
import { Image, Keyboard, Platform, useColorScheme, useWindowDimensions } from "react-native";
import photosLight from "../assets/empty/photos-light.png";
import photosDark from "../assets/empty/photos-dark.png";
import journalLight from "../assets/empty/journal-light.png";
import journalDark from "../assets/empty/journal-dark.png";
import firstsLight from "../assets/empty/firsts-light.png";
import firstsDark from "../assets/empty/firsts-dark.png";
import savedLight from "../assets/empty/saved-light.png";
import savedDark from "../assets/empty/saved-dark.png";

const drawings = {
  photos: { light: photosLight, dark: photosDark },
  journal: { light: journalLight, dark: journalDark },
  firsts: { light: firstsLight, dark: firstsDark },
  saved: { light: savedLight, dark: savedDark },
};
export type Drawing = keyof typeof drawings;

/**
 * How tall the drawing can be. The words come first: it shrinks as the phone gets shorter or the text larger, then goes
 * away. `tight` is for a page with more above it.
 */
export function drawingHeight(windowHeight: number, fontScale: number, tight = false) {
  const room = windowHeight / fontScale - (tight ? 180 : 0);
  return room >= 760 ? 160 : room >= 620 ? 112 : room >= 560 ? 88 : room >= 440 ? 72 : 0;
}
/** How much of the window the keyboard has now. It can be up already: a search that finds nothing shows while she types. */
function useKeyboardHeight() {
  const [height, setHeight] = useState(() => Keyboard.metrics?.()?.height ?? 0);
  useEffect(() => {
    const ios = Platform.OS === "ios",
      show = Keyboard.addListener(ios ? "keyboardWillShow" : "keyboardDidShow", (event) => setHeight(event.endCoordinates.height)),
      hide = Keyboard.addListener(ios ? "keyboardWillHide" : "keyboardDidHide", () => setHeight(0));
    return () => { show.remove(); hide.remove(); };
  }, []);
  return height;
}
/** A small drawing over an empty page's words. It's decoration, so VoiceOver skips it. It never pushes them under the keyboard. */
export function EmptyDrawing({ name, tight }: { name: Drawing; tight?: boolean }) {
  const scheme = useColorScheme() === "dark" ? "dark" : "light", { height, fontScale } = useWindowDimensions(), keyboard = useKeyboardHeight(),
    size = drawingHeight(height - keyboard, fontScale, tight);
  return size ? <Image source={drawings[name][scheme]} accessible={false} accessibilityElementsHidden importantForAccessibility="no" style={{ width: size * 1.2, height: size, marginBottom: 4 }} /> : null;
}

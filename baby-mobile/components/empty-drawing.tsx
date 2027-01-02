import { Image, useColorScheme, useWindowDimensions } from "react-native";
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
/** A small drawing over an empty page's words. It's decoration, so VoiceOver skips it. */
export function EmptyDrawing({ name, tight }: { name: Drawing; tight?: boolean }) {
  const scheme = useColorScheme() === "dark" ? "dark" : "light", { height, fontScale } = useWindowDimensions(), size = drawingHeight(height, fontScale, tight);
  return size ? <Image source={drawings[name][scheme]} accessible={false} accessibilityElementsHidden importantForAccessibility="no" style={{ width: size * 1.2, height: size, marginBottom: 4 }} /> : null;
}

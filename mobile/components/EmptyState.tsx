import { useContext, type ReactNode } from 'react';
import { Image, StyleSheet, useWindowDimensions, View } from 'react-native';
import collectionsLight from '@/assets/images/empty/collections-light.png';
import collectionsDark from '@/assets/images/empty/collections-dark.png';
import pantryLight from '@/assets/images/empty/pantry-light.png';
import pantryDark from '@/assets/images/empty/pantry-dark.png';
import makeLight from '@/assets/images/empty/make-light.png';
import makeDark from '@/assets/images/empty/make-dark.png';
import { Text, TextScaleContext, useColors } from '@/components/Themed';
import { useColorScheme } from '@/components/useColorScheme';
import { spacing, typography } from '@/constants/Colors';

const drawings = {
  collections: { light: collectionsLight, dark: collectionsDark },
  pantry: { light: pantryLight, dark: pantryDark },
  make: { light: makeLight, dark: makeDark },
};

/**
 * How tall the drawing can be. The words and the button come first: it shrinks as the phone gets
 * shorter or the text larger, then goes away. `tight` is for a screen with more above it.
 */
export function drawingHeight(windowHeight: number, textScale: number, tight = false): number {
  const room = windowHeight / textScale - (tight ? 180 : 0);
  return room >= 760 ? 160 : room >= 620 ? 112 : room >= 560 ? 88 : tight && room >= 480 ? 64 : 0;
}

/** What a screen is for before it has anything in it. The drawing is decoration, so VoiceOver skips it. */
export function EmptyState({ drawing, tight, title, body, children }: {
  drawing?: keyof typeof drawings;
  tight?: boolean;
  /** Left out where the screen's own name already says it. */
  title?: string;
  body: string;
  /** Its buttons. */
  children?: ReactNode;
}) {
  const colors = useColors();
  const scheme = useColorScheme() ?? 'light';
  const { height, fontScale } = useWindowDimensions();
  const textScale = fontScale * useContext(TextScaleContext);
  const size = drawing ? drawingHeight(height, textScale, tight) : 0;
  return <View style={styles.root}>
    {drawing && size > 0 && <Image source={drawings[drawing][scheme]} style={{ width: size * 1.2, height: size, marginBottom: spacing.md }}
      accessible={false} accessibilityElementsHidden importantForAccessibility="no" />}
    {title ? <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>{title}</Text> : null}
    <Text style={[styles.body, !title && { marginTop: 0 }, { color: colors.textSecondary }]}>{body}</Text>
    {children ? <View style={styles.actions}>{children}</View> : null}
  </View>;
}

const styles = StyleSheet.create({
  // The same start with or without a drawing, so switching Recipes and Collections doesn't make it jump.
  root: { alignItems: 'center', paddingTop: spacing.lg, paddingHorizontal: spacing.md },
  title: { ...typography.title2, textAlign: 'center' },
  body: { ...typography.callout, textAlign: 'center', marginTop: spacing.sm, maxWidth: 420 },
  actions: { marginTop: spacing.lg, gap: spacing.sm, alignItems: 'center' },
});

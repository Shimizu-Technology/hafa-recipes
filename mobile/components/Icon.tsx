import type { ComponentProps } from 'react';
import Base from '@expo/vector-icons/Ionicons';

/**
 * Every icon in the app. Icons are glyphs in a font, so VoiceOver would stop on each one and read nothing useful.
 * They stay out of its way unless they are given a label; the control around them carries the words.
 */
function Ionicons(props: ComponentProps<typeof Base>) {
  const named = Boolean(props.accessibilityLabel);
  return <Base accessible={named} accessibilityElementsHidden={!named} importantForAccessibility={named ? 'auto' : 'no-hide-descendants'} {...props} />;
}
Ionicons.glyphMap = Base.glyphMap;

export default Ionicons;

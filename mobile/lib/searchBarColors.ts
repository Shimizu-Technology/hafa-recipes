import { Platform } from 'react-native';
import type { useColors } from '@/components/Themed';

/** The native search field in the app's own colors. iOS lays its cool gray over the field, so there it starts from a color that ends up as surface2. */
export const searchBarColors = (colors: ReturnType<typeof useColors>) => ({
  barTintColor: Platform.OS === 'ios' ? colors.searchFieldUnderGray : colors.surface2,
  textColor: colors.text, hintTextColor: colors.textSecondary, headerIconColor: colors.textSecondary, tintColor: colors.actionText,
});

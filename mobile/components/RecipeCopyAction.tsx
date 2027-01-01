import { StyleSheet, TouchableOpacity } from 'react-native';
import Ionicons from '@/components/Icon';
import { Text, useColors } from '@/components/Themed';
import { copyRecipeText } from '@/lib/recipeCopy';

type RecipeCopyActionProps = {
  label: string;
  text: string;
  copiedMessage: string;
};

/** Quiet inline copy control paired with a recipe detail section heading; hidden when the list is empty. */
export function RecipeCopyAction({ label, text, copiedMessage }: RecipeCopyActionProps) {
  const colors = useColors();
  if (!text.trim()) return null;

  return (
    <TouchableOpacity
      style={styles.button}
      onPress={() => {
        void copyRecipeText(text, copiedMessage);
      }}
      activeOpacity={0.7}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <Ionicons name="copy-outline" size={15} color={colors.actionText} />
      <Text style={[styles.label, { color: colors.actionText }]}>{label}</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  button: {
    minHeight: 44,
    minWidth: 44,
    maxWidth: '100%',
    paddingHorizontal: 4,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
  },
  label: {
    flexShrink: 1,
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '600',
  },
});

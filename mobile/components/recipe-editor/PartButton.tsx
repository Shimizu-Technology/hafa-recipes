import { useContext } from 'react';
import { ActionSheetIOS, Alert, Keyboard, Platform, StyleSheet, TouchableOpacity, useWindowDimensions } from 'react-native';
import Ionicons from '@/components/Icon';
import { Text, TextScaleContext, useColors } from '@/components/Themed';
import { iconSize } from '@/lib/largeText';
import { partName, type EditorPart } from '@/lib/recipeEditor';

/** Which part of the recipe this belongs to, and a list to choose another from. */
export function PartButton({ parts, partId, noun, onChoose }: { parts: EditorPart[]; partId: string; noun: string; onChoose: (partId: string) => void }) {
  const colors = useColors(), name = partName(parts, partId);
  const scale = useWindowDimensions().fontScale * useContext(TextScaleContext);
  const choose = () => {
    Keyboard.dismiss();
    const others = parts.filter(part => part.id !== partId), title = `Move ${noun} to`;
    if (Platform.OS === 'ios') ActionSheetIOS.showActionSheetWithOptions({ title, options: [...others.map(part => partName(parts, part.id)), 'Cancel'], cancelButtonIndex: others.length },
      index => { if (others[index]) onChoose(others[index].id); });
    else Alert.alert(title, undefined, [...others.map(part => ({ text: partName(parts, part.id), onPress: () => onChoose(part.id) })), { text: 'Cancel', style: 'cancel' as const }]);
  };
  return <TouchableOpacity onPress={choose} style={styles.button} accessibilityRole="button" accessibilityLabel={`Part: ${name}. Move ${noun} to another part`}>
    <Text style={[styles.text, { color: colors.actionText }]}>{`Part: ${name}`}</Text>
    <Ionicons name="chevron-down" size={iconSize(16, scale)} color={colors.actionText} />
  </TouchableOpacity>;
}

const styles = StyleSheet.create({
  button: { maxWidth: '100%', minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6 },
  text: { flexShrink: 1, fontSize: 16, lineHeight: 21, fontWeight: '600' },
});

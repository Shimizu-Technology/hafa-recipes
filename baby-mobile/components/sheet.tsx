import type { PropsWithChildren } from "react";
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Copy, radii, sectionHeadingLimit, useColors } from "./ui";

/**
 * A short form over the page, for one a tap on the page opens: the page under it never grows or moves for it (UI-07).
 * A tap above it, or the system back, closes it, except while `busy`. A problem it has to say goes under its buttons.
 */
export function Sheet({ visible, title, onClose, busy = false, children }: PropsWithChildren<{ visible: boolean; title: string; onClose: () => void; busy?: boolean }>) {
  const c = useColors(), { bottom } = useSafeAreaInsets(), close = () => { if (!busy) onClose(); };
  return <Modal visible={visible} transparent animationType="fade" statusBarTranslucent onRequestClose={close}>
    <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1, justifyContent: "flex-end", backgroundColor: c.scrim }}>
      <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={close} style={{ flexGrow: 1, minHeight: 44 }} />
      <View accessibilityViewIsModal style={{ maxHeight: "88%", width: "100%", maxWidth: 720, alignSelf: "center", borderTopLeftRadius: radii.hero, borderTopRightRadius: radii.hero, backgroundColor: c.background }}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 22, paddingBottom: Math.max(22, bottom), gap: 12 }}>
          <Copy kind="heading" limit={sectionHeadingLimit}>{title}</Copy>
          {children}
        </ScrollView>
      </View>
    </KeyboardAvoidingView>
  </Modal>;
}

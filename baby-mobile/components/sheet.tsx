import type { PropsWithChildren } from "react";
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Copy, Notice, radii, sectionHeadingLimit, useColors } from "./ui";

/**
 * A short form over the page, for one a tap on the page opens: the page under it never grows or moves for it (UI-07).
 * A tap above it, the system back or VoiceOver's escape closes it, except while `busy`. It keeps clear of the notch and
 * the Dynamic Island when the keyboard lifts it, and of the sides in landscape.
 */
export function Sheet({ visible, title, onClose, busy = false, children }: PropsWithChildren<{ visible: boolean; title: string; onClose: () => void; busy?: boolean }>) {
  const c = useColors(), { top, bottom, left, right } = useSafeAreaInsets(), close = () => { if (!busy) onClose(); };
  return <Modal visible={visible} transparent animationType="fade" statusBarTranslucent onRequestClose={close}>
    <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined}
      style={{ flex: 1, justifyContent: "flex-end", backgroundColor: c.scrim, paddingTop: top, paddingLeft: left, paddingRight: right }}>
      {/* VoiceOver stays in the sheet, so the tap-above-to-close area is for fingers only; escape closes it for VoiceOver. */}
      <Pressable accessible={false} importantForAccessibility="no" accessibilityElementsHidden onPress={close} style={{ flexGrow: 1, minHeight: 44 }} />
      <View accessibilityViewIsModal onAccessibilityEscape={close}
        style={{ maxHeight: "88%", width: "100%", maxWidth: 720, alignSelf: "center", borderTopLeftRadius: radii.hero, borderTopRightRadius: radii.hero, backgroundColor: c.background }}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 22, paddingBottom: Math.max(22, bottom), gap: 12 }}>
          <Copy kind="heading" limit={sectionHeadingLimit}>{title}</Copy>
          {children}
        </ScrollView>
      </View>
    </KeyboardAvoidingView>
  </Modal>;
}

/** What went wrong in a sheet, straight under its Save, so it's in view on an SE, and read out when it appears. */
export function SheetProblem({ children }: { children: string }) {
  return children ? <View accessibilityLiveRegion="polite"><Notice error>{children}</Notice></View> : null;
}

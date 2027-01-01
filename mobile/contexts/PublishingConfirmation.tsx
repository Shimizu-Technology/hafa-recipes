import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Keyboard, Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '@/contexts/ThemeContext';
import Colors, { fontFamily } from '@/constants/Colors';

type Prompt = { message: string; label: string; cancelLabel?: string };
type Confirm = ((prompt: Prompt) => Promise<boolean>) & { cancel?: () => void };
type Controller = { confirm: (prompt: Prompt, consumer: symbol) => Promise<boolean>; cancel: (consumer: symbol) => void };
const Context = createContext<Controller>({ confirm: async () => false, cancel: () => {} });
export function usePublishingConfirmation(): Confirm {
  const controller = useContext(Context);
  const consumer = useRef(Symbol('publishing consumer'));
  return useMemo(() => Object.assign((prompt: Prompt) => controller.confirm(prompt, consumer.current), {
    cancel: () => controller.cancel(consumer.current),
  }), [controller]);
}
export const CONFIRMATION_TIMEOUT_MS = 120_000;

/** Mount inside the route: a Modal at the root can be covered by a native modal screen. */
export function PublishingConfirmationProvider({ children }: { children: React.ReactNode }) {
  const { colorScheme } = useTheme();
  const colors = Colors[colorScheme === 'dark' ? 'dark' : 'light'];
  const insets = useSafeAreaInsets();
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const pending = useRef<{ consumer: symbol; resolve: (answer: boolean) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> } | null>(null);
  const finish = useCallback((answer: boolean) => {
    if (pending.current) {
      clearTimeout(pending.current.timer);
      pending.current.resolve(answer);
      pending.current = null;
    }
    setPrompt(null);
  }, []);
  const cancel = useCallback((consumer: symbol) => {
    if (pending.current?.consumer !== consumer) return;
    if (pending.current) {
      clearTimeout(pending.current.timer);
      pending.current.reject(new Error('Publishing screen closed.'));
      pending.current = null;
    }
    setPrompt(null);
  }, []);
  const confirm = useCallback((next: Prompt, consumer: symbol) => new Promise<boolean>((resolve, reject) => {
    if (pending.current) {
      clearTimeout(pending.current.timer);
      pending.current.reject(new Error('Publishing confirmation replaced.'));
    }
    Keyboard.dismiss();
    const timer = setTimeout(() => {
      pending.current = null;
      setPrompt(null);
      reject(Object.assign(new Error('Publishing confirmation timed out. Please try again.'), { name: 'TimeoutError' }));
    }, CONFIRMATION_TIMEOUT_MS);
    pending.current = { consumer, resolve, reject, timer };
    setPrompt(next);
  }), []);
  useEffect(() => () => {
    if (pending.current) {
      clearTimeout(pending.current.timer);
      pending.current.reject(new Error('Publishing screen closed.'));
      pending.current = null;
    }
  }, []);
  const controller = useMemo(() => ({ confirm, cancel }), [confirm, cancel]);
  return <Context.Provider value={controller}>
    {children}
    {/* A Modal, so the screen's header is dimmed with the rest of it. */}
    <Modal visible={!!prompt} transparent animationType="fade" onRequestClose={() => finish(false)}>
      {prompt && <View testID="publishing-confirmation" accessibilityViewIsModal style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: '#0008' }}>
        <View style={{ maxHeight: '88%', backgroundColor: colors.background, borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingTop: 24 }}>
          {/* The rules scroll; the two choices under them are always in view. */}
          <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ paddingHorizontal: 24, paddingBottom: 16, gap: 12 }}>
            <Text accessibilityRole="header" maxFontSizeMultiplier={2} style={{ fontSize: 24, lineHeight: 30, fontFamily: fontFamily.bold, color: colors.text }}>Make this recipe public?</Text>
            <Text style={{ fontSize: 17, lineHeight: 25, fontFamily: fontFamily.regular, color: colors.text }}>Anyone can find it in Discover and open its link.</Text>
            <Text style={{ fontSize: 16, lineHeight: 24, fontFamily: fontFamily.regular, color: colors.textSecondary }}>{prompt.message}</Text>
          </ScrollView>
          <View style={{ gap: 8, paddingHorizontal: 24, paddingTop: 12, paddingBottom: Math.max(insets.bottom, 16), borderTopWidth: 1, borderTopColor: colors.hairline }}>
            <Pressable accessibilityRole="button" onPress={() => finish(true)} style={{ minHeight: 50, paddingHorizontal: 16, paddingVertical: 12, borderRadius: 14, justifyContent: 'center', backgroundColor: colors.tint }}><Text maxFontSizeMultiplier={1.9} style={{ color: colors.onTint, textAlign: 'center', fontSize: 17, fontFamily: fontFamily.semibold }}>{prompt.label}</Text></Pressable>
            <Pressable accessibilityRole="button" onPress={() => finish(false)} style={{ minHeight: 48, paddingHorizontal: 16, paddingVertical: 12, justifyContent: 'center' }}><Text maxFontSizeMultiplier={1.9} style={{ color: colors.actionText, textAlign: 'center', fontSize: 17, fontFamily: fontFamily.semibold }}>{prompt.cancelLabel ?? 'Cancel · Keep private'}</Text></Pressable>
          </View>
        </View>
      </View>}
    </Modal>
  </Context.Provider>;
}

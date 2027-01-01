import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSegments } from 'expo-router';
import { useAuth } from '@clerk/expo';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AskHafaPill } from '@/components/AssistantFloatingButton';
import { layout } from '@/constants/Colors';
import RecipeChatModal from '@/components/RecipeChatModal';
import { TAB_BAR_HEIGHT, useKeyboardVisible } from '@/components/chrome/HafaTabBar';
import { useCookTimerRunning } from '@/contexts/CookTimerRunning';
import { DOCKED_TIMER_HEIGHT, OVERLAY_GAP, useScreenDockHeight } from '@/lib/bottomOverlay';
import { onOpenAskHafa, setAskPillCollapsed, showsAskPill, useAskPillCollapsed } from '@/lib/askPill';

/**
 * General Ask Håfa, floating 12pt above the tab bar on Library and Discover. Plan opens the same chat from its bar.
 * It is a sibling of the tabs (not a child of the bar) so Android delivers its touches.
 */
export function AskHafaFloating() {
  const { isSignedIn } = useAuth();
  const segments = useSegments();
  const { bottom } = useSafeAreaInsets();
  const keyboardVisible = useKeyboardVisible();
  const collapsed = useAskPillCollapsed();
  const timerRunning = useCookTimerRunning();
  const dock = useScreenDockHeight();
  const [showChat, setShowChat] = useState(false);
  const [hasOpenedChat, setHasOpenedChat] = useState(false);
  // Typed routes narrow segments per route; the tab is the second segment when present.
  const tab = (segments as readonly string[])[1];
  // Each tab starts with the full label.
  useEffect(() => { setAskPillCollapsed(false); }, [tab]);
  // A signed-out device keeps no chat open from the previous account.
  useEffect(() => { if (!isSignedIn) { setShowChat(false); setHasOpenedChat(false); } }, [isSignedIn]);
  useEffect(() => isSignedIn ? onOpenAskHafa(() => { setHasOpenedChat(true); setShowChat(true); }) : undefined, [isSignedIn]);
  const visible = showsAskPill(segments, Boolean(isSignedIn)) && !keyboardVisible;
  // A screen's own bar, then the docked cook timer, take the rows just above the tab bar; the pill sits over them.
  const lift = TAB_BAR_HEIGHT + bottom + dock + OVERLAY_GAP + (timerRunning ? DOCKED_TIMER_HEIGHT + OVERLAY_GAP : 0);
  return <>
    {visible && <View pointerEvents="box-none" style={[styles.anchor, { bottom: lift }]}>
      <AskHafaPill collapsed={collapsed} onPress={() => { setHasOpenedChat(true); setShowChat(true); }} />
    </View>}
    {isSignedIn && hasOpenedChat && <RecipeChatModal isVisible={showChat} onClose={() => setShowChat(false)} />}
  </>;
}

const styles = StyleSheet.create({
  anchor: { position: 'absolute', right: layout.margin },
});

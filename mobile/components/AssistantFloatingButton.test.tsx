import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const auth = vi.hoisted(() => ({ isSignedIn: true, userId: 'juniper' as string | null }));
vi.mock('react-native', () => ({ Pressable: 'Pressable', View: 'View', Platform: { OS: 'ios' }, ActionSheetIOS: {}, Modal: 'Modal', StyleSheet: { create: (styles: unknown) => styles } }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock('expo-router', () => ({ Stack: { Screen: ({ options }: any) => options.headerRight() } }));
vi.mock('@clerk/expo', () => ({ useAuth: () => auth }));
vi.mock('@/components/TabChrome', () => ({ AccountHeaderButton: () => React.createElement('Account') }));
vi.mock('@/components/RecipeChatModal', () => ({ default: 'RecipeChatModal' }));
vi.mock('@/components/Icon', () => ({ default: 'Icon' }));
vi.mock('@/components/Themed', () => ({ Text: 'Text', useColors: () => ({ backgroundElevated: '#FFFFFF', border: '#DFCFC2', text: '#281D18', actionText: '#873B16' }) }));
vi.mock('@/utils/haptics', () => ({ haptics: { medium: vi.fn() } }));

import { AskHafaPill } from './AssistantFloatingButton';
import { RecipeBrowseHeader } from './RecipeBrowseHeader';
import { AskHafaChat } from './chrome/AskHafaChat';
import { openAskHafa } from '@/lib/askHafa';

describe('Ask Håfa', () => {
  let root: ReturnType<typeof createRoot>;
  const render = async (node: React.ReactElement) => { root = createRoot(); await act(async () => root.render(node)); };
  const find = (label: string) => root.container.queryAll(n => n.type === 'Pressable' && n.props.accessibilityLabel === label);
  const chat = () => root.container.queryAll(n => n.type === 'RecipeChatModal').map(n => n.props.isVisible);
  afterEach(async () => { Object.assign(auth, { isSignedIn: true, userId: 'juniper' }); await act(async () => root.unmount()); });

  it('names itself and opens chat at the end of Import', async () => {
    const onPress = vi.fn();
    await render(<AskHafaPill onPress={onPress} />);
    expect(find('Ask Håfa')[0].props.accessibilityRole).toBe('button');
    await act(async () => find('Ask Håfa')[0].props.onPress());
    expect(onPress).toHaveBeenCalledOnce();
  });

  it("opens the tabs' one chat from the header on Library and Discover, before the menu and the account", async () => {
    await render(<><RecipeBrowseHeader library actions={[{ title: 'Select recipes', onPress: vi.fn() }]} /><AskHafaChat /></>);
    expect(root.container.queryAll(n => n.type === 'Pressable' || n.type === 'Account').map(n => n.props.accessibilityLabel ?? 'Account')).toEqual(['Ask Håfa', 'Library options', 'Account']);
    expect(chat()).toEqual([]);
    await act(async () => find('Ask Håfa')[0].props.onPress());
    expect(chat()).toEqual([true]);
    await act(async () => root.container.queryAll(n => n.type === 'RecipeChatModal')[0].props.onClose());
    expect(chat()).toEqual([false]);
  });

  it('is not offered signed out', async () => {
    Object.assign(auth, { isSignedIn: false, userId: null });
    await render(<><RecipeBrowseHeader actions={[]} /><AskHafaChat /></>);
    expect(find('Ask Håfa')).toHaveLength(0);
    await act(async () => openAskHafa());
    expect(chat()).toEqual([]);
  });

  it.each([['signing out and back in', [{ isSignedIn: false, userId: null }, { isSignedIn: true, userId: 'juniper' }]], ['switching accounts', [{ isSignedIn: true, userId: 'wren' }]]])("closes the chat on %s", async (_, steps) => {
    await render(<AskHafaChat />);
    await act(async () => openAskHafa());
    expect(chat()).toEqual([true]);
    for (const step of steps) { Object.assign(auth, step); await act(async () => root.render(<AskHafaChat />)); }
    expect(chat()).toEqual([]);
  });
});

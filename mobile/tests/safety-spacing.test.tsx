import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import { expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const { host, query } = vi.hoisted(() => ({
  host: (name: string) => (props: any) => require('react').createElement(name, props, props.children),
  query: { data: [], isLoading: false, isError: false, isRefetching: false, refetch: () => Promise.resolve() },
}));
vi.mock('react-native', () => ({
  ActivityIndicator: host('ActivityIndicator'), Alert: { alert: vi.fn() }, RefreshControl: host('RefreshControl'),
  ScrollView: host('ScrollView'), StyleSheet: { create: <T,>(styles: T) => styles }, TouchableOpacity: host('TouchableOpacity'),
  useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }), View: host('View'),
}));
vi.mock('expo-router', () => ({ Stack: { Screen: () => null } }));
vi.mock('@expo/vector-icons/Ionicons', () => ({ default: 'Ionicons' }));
vi.mock('@clerk/expo', () => ({ useAuth: () => ({ isSignedIn: true }) }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock('@/components/SafetyActionModal', () => ({ SafetyActionModal: () => null }));
vi.mock('@/components/SignInRequiredView', () => ({ SignInRequiredView: () => null }));
vi.mock('@/components/Themed', () => ({ Card: host('Card'), Text: host('Text'), View: host('View'), useColors: () => ({}) }));
vi.mock('@/constants/Colors', () => ({
  fontFamily: {}, fontSize: { xs: 11, sm: 13, md: 15, lg: 17, xl: 20 }, fontWeight: { semibold: '600', bold: '700' },
  layout: { margin: 20, underHeader: 16 }, radius: { sm: 8, md: 12, lg: 16, full: 999 }, spacing: { xs: 4, sm: 8, md: 16, lg: 24, xl: 32, xxl: 40 },
}));
vi.mock('@/hooks/useCommunitySafety', () => ({
  useMySafetyReports: () => query, useBlockedContributors: () => query, useSafetyStatus: () => ({ ...query, data: { account: null } }),
  useCreateSafetyAppeal: () => ({ isPending: false, mutateAsync: vi.fn() }), useUnblockContributor: () => ({ isPending: false, mutateAsync: vi.fn() }),
}));

import SafetyCenterScreen from '../app/safety';

const flat = (style: unknown): Record<string, number> => Object.assign({}, ...[style].flat(Infinity).filter(Boolean));

it('starts Safety Center one under-header gap below the large title, with no extra gap on the intro (UI-08)', async () => {
  const renderer = createRoot();
  try {
    await act(async () => renderer.render(React.createElement(SafetyCenterScreen)));
    const scroll = renderer.container.queryAll(node => node.type === 'ScrollView')[0];
    const content = scroll.children[0] as any;
    expect(flat(scroll.props.contentContainerStyle).paddingTop).toBe(16);
    expect(flat(content.props.style).paddingTop ?? 0).toBe(0);
    expect(flat(content.props.style).marginTop ?? 0).toBe(0);
  } finally { await act(async () => renderer.unmount()); }
});

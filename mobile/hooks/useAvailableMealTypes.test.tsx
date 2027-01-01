import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const api = vi.hoisted(() => ({ searchRecipes: vi.fn(), searchPublicRecipes: vi.fn() }));
vi.mock('@/lib/api', () => ({ api: { ...api, getAuthScope: () => ({ userId: null, epoch: 0 }) } }));
vi.mock('@react-native-community/netinfo', () => ({ default: {} }));
vi.mock('@react-native-async-storage/async-storage', () => ({ default: {} }));
vi.mock('../lib/toast', () => ({ showToast: vi.fn() }));
vi.mock('../utils/haptics', () => ({ haptics: {} }));
vi.mock('@clerk/expo', () => ({ useAuth: () => ({ userId: null, isLoaded: true }) }));
vi.mock('react-native', () => ({ AppState: {} }));

import { useAvailableMealTypes } from './useRecipes';

it('asks about every kind, and tries again next time instead of keeping a failed answer', async () => {
  const client = new QueryClient(), root = createRoot();
  let state!: ReturnType<typeof useAvailableMealTypes>;
  const Probe = ({ open, scope = 'public' }: { open: boolean; scope?: 'public' | 'library' }) => { state = useAvailableMealTypes(scope, undefined, open); return null; };
  const show = async (open: boolean, scope?: 'public' | 'library') => {
    await act(async () => root.render(<QueryClientProvider client={client}><Probe open={open} scope={scope} /></QueryClientProvider>));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  };
  const answer = (kinds: string[]) => async (...args: unknown[]) => ({ items: [], total: args.some(one => kinds.includes(one as string)) ? 1 : 0 });
  try {
    api.searchPublicRecipes.mockImplementation(answer(['dinner'])).mockRejectedValueOnce(new Error('offline'));
    await show(true);
    expect(state).toMatchObject({ data: undefined, isLoading: false, isError: true });
    await show(false); await show(true);
    expect(state.data).toEqual(['dinner']);
    expect(api.searchPublicRecipes).toHaveBeenCalledTimes(10);
    api.searchRecipes.mockImplementation(answer(['lunch', 'dessert']));
    await show(true, 'library');
    expect(state.data).toEqual(['lunch', 'dessert']);
  } finally { await act(async () => root.unmount()); client.clear(); }
});

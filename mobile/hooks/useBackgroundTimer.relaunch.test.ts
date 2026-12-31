import { beforeEach, expect, it, vi } from 'vitest';
import type { CookTimer } from '@/lib/cookModeTimers';

// The phone's own list of scheduled alerts, which outlives the app.
const phone = vi.hoisted(() => ({ alerts: [] as { identifier: string; content: any; trigger: any }[], next: 1, granted: true, asked: 0 }));
vi.mock('expo-notifications', () => ({
  setNotificationHandler: () => undefined,
  getPermissionsAsync: async () => ({ granted: phone.granted }),
  requestPermissionsAsync: async () => { phone.asked += 1; return { granted: phone.granted }; },
  getAllScheduledNotificationsAsync: async () => [...phone.alerts],
  scheduleNotificationAsync: async (request: any) => { const identifier = `alert-${phone.next++}`; phone.alerts.push({ identifier, ...request }); return identifier; },
  cancelScheduledNotificationAsync: async (id: string) => { phone.alerts = phone.alerts.filter(alert => alert.identifier !== id); },
  AndroidNotificationPriority: { HIGH: 'high' }, SchedulableTriggerInputTypes: { TIME_INTERVAL: 'timeInterval' },
}));
vi.mock('react-native', () => ({ AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) } }));
vi.mock('./useTimerSound', () => ({}));
vi.mock('@react-native-async-storage/async-storage', () => ({ default: { getItem: async () => null, setItem: async () => undefined, getAllKeys: async () => [], multiRemove: async () => undefined } }));
vi.stubGlobal('__DEV__', false);

/** A fresh process: nothing the app remembered in memory survives. */
async function launch() {
  vi.resetModules();
  const [timer, scope, offline] = await Promise.all([import('./useBackgroundTimer'), import('@/lib/recipeQueryScope'), import('@/lib/offlineRecipes')]);
  const generation = scope.recipeScope();
  return { ...timer, ...offline, generation, scope: (id: string) => timer.cookTimerScope(generation, id) };
}
const simmer = (over: Partial<CookTimer> = {}): CookTimer => ({
  recipeId: 'r1', recipeTitle: 'Kådun Pika', stepIndex: 2, stepText: 'Simmer', sound: 'chime', remaining: 600, total: 600, isPaused: false, endTime: Date.now() + 600_000, ...over,
});
beforeEach(() => { phone.alerts = []; phone.next = 1; phone.granted = true; phone.asked = 0; });

it('adopts the alert the phone kept, so nothing is scheduled twice', async () => {
  const timer = simmer();
  let app = await launch();
  await app.restoreTimerAlerts([timer], app.generation);
  expect(phone.alerts).toHaveLength(1);
  app = await launch();
  await app.restoreTimerAlerts([timer], app.generation);
  expect(phone.alerts.map(alert => alert.identifier)).toEqual(['alert-1']);
  expect(app.hasScheduledAlert(app.scope('r1'), 2)).toBe(true);
});

it('cancels an alert whose timer is gone or was started again with a new end time', async () => {
  let app = await launch();
  await app.restoreTimerAlerts([simmer(), simmer({ stepIndex: 4 })], app.generation);
  app = await launch();
  const again = simmer({ endTime: Date.now() + 900_000 });
  await app.restoreTimerAlerts([again], app.generation);
  expect(phone.alerts).toHaveLength(1);
  expect(phone.alerts[0].content.data).toMatchObject({ stepIndex: 2, endTime: again.endTime });
});

it('sets a missing alert without asking for permission, and leaves other alerts alone', async () => {
  phone.alerts = [{ identifier: 'other', content: { data: null }, trigger: null }];
  const app = await launch();
  await app.restoreTimerAlerts([simmer(), simmer({ stepIndex: 3, isPaused: true }), simmer({ stepIndex: 5, endTime: Date.now() - 1 })], app.generation);
  expect(phone.alerts.map(alert => alert.identifier)).toEqual(['other', 'alert-1']);
  expect(phone.alerts[1].content.sound).toBe('timer_chime.mp3');
  phone.granted = false; phone.alerts = [];
  const denied = await launch();
  await denied.restoreTimerAlerts([simmer()], denied.generation);
  expect(phone.alerts).toHaveLength(0);
  expect(phone.asked).toBe(0);
});

it('cancels adopted alerts when the account leaves the phone', async () => {
  let app = await launch();
  await app.restoreTimerAlerts([simmer()], app.generation);
  app = await launch();
  await app.restoreTimerAlerts([simmer({ endTime: phone.alerts[0].content.data.endTime })], app.generation);
  await app.offlineRecipes.bindSubject(null);
  await Promise.resolve();
  expect(phone.alerts).toHaveLength(0);
});

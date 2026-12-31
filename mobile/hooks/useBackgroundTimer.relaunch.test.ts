import { beforeEach, expect, it, vi } from 'vitest';
import type { CookTimer } from '@/lib/cookModeTimers';

// The phone's own list of scheduled alerts, which outlives the app.
const phone = vi.hoisted(() => ({ storage: new Map<string, string>(), alerts: [] as { identifier: string; content: any; trigger: any }[], next: 1, granted: true, asked: 0 }));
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
vi.mock('@react-native-async-storage/async-storage', () => ({ default: {
  getItem: async (key: string) => phone.storage.get(key) ?? null, setItem: async (key: string, value: string) => { phone.storage.set(key, value); },
  getAllKeys: async () => [...phone.storage.keys()], multiRemove: async (keys: string[]) => keys.forEach(key => phone.storage.delete(key)),
} }));
vi.stubGlobal('__DEV__', false);

/** A fresh process: nothing the app remembered in memory survives. */
async function launch() {
  vi.resetModules();
  const [timer, scope, offline] = await Promise.all([import('./useBackgroundTimer'), import('@/lib/recipeQueryScope'), import('@/lib/offlineRecipes')]);
  await import('@/lib/cookTimerStorage');
  const generation = scope.recipeScope();
  return { ...timer, ...offline, generation, scope: (id: string) => timer.cookTimerScope(generation, id) };
}
const simmer = (over: Partial<CookTimer> = {}): CookTimer => ({
  recipeId: 'r1', recipeTitle: 'Kådun Pika', stepIndex: 2, stepText: 'Simmer', sound: 'chime', remaining: 600, total: 600, isPaused: false, endTime: Date.now() + 600_000, ...over,
});
const settle = async () => { for (let i = 0; i < 30; i += 1) await Promise.resolve(); };
beforeEach(() => { phone.storage.clear(); phone.alerts = []; phone.next = 1; phone.granted = true; phone.asked = 0; });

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
  await settle();
  expect(phone.alerts).toHaveLength(0);
});

it('keeps one of two identical alerts, and can still cancel it', async () => {
  const timer = simmer();
  const data = { kind: 'cook-timer', recipeId: 'r1', stepIndex: 2, endTime: timer.endTime };
  phone.alerts = ['one', 'two'].map(identifier => ({ identifier, content: { data }, trigger: null }));
  const app = await launch();
  await app.restoreTimerAlerts([timer], app.generation);
  expect(phone.alerts.map(alert => alert.identifier)).toEqual(['one']);
  await app.cancelTimerAlert(app.scope('r1'), 2);
  expect(phone.alerts).toHaveLength(0);
});

it('lets what the cook did while alerts were being restored win', async () => {
  let app = await launch();
  await app.restoreTimerAlerts([simmer()], app.generation);
  const saved = simmer({ endTime: phone.alerts[0].content.data.endTime });
  app = await launch();
  // Started and stopped again before the phone answered, so no alert should be left.
  await app.restoreTimerAlerts([saved, simmer({ stepIndex: 5 })], app.generation, () => true);
  expect(phone.alerts).toHaveLength(0);
});

it.each([
  ['a different person is signed in and still unverified', (app: any) => app.offlineRecipes.bindSubject('someone-else')],
  ['the account turns out to be revoked', async (app: any) => { await app.offlineRecipes.bindSubject('cook'); await app.offlineRecipes.clear(); }],
])('erases private timers and alerts after a force-close when %s', async (_name, next) => {
  let app = await launch();
  await app.offlineRecipes.bindSubject('cook'); await app.offlineRecipes.verify('cook', 'owner');
  phone.storage.set('cook_timers_saved', '[]');
  await app.restoreTimerAlerts([simmer()], app.offlineRecipes.scope());
  expect(phone.alerts).toHaveLength(1);
  app = await launch();
  await next(app);
  await settle();
  expect(phone.alerts).toHaveLength(0);
  expect([...phone.storage.keys()].filter(key => key.startsWith('cook_timers_'))).toEqual([]);
});

it('erases them even when another sign-in overtakes the first', async () => {
  let app = await launch();
  await app.offlineRecipes.bindSubject('cook'); await app.offlineRecipes.verify('cook', 'owner');
  phone.storage.set('cook_timers_saved', '[]');
  await app.restoreTimerAlerts([simmer()], app.offlineRecipes.scope());
  app = await launch();
  await Promise.all([app.offlineRecipes.bindSubject('second'), app.offlineRecipes.bindSubject('third')]);
  await settle();
  expect(phone.alerts).toHaveLength(0);
  expect(phone.storage.has('cook_timers_saved')).toBe(false);
});

it.each([0, 1, 2, 3, 5, 8, 13])('never schedules a private alert after the account changes mid-restore (%i steps in)', async (steps) => {
  const app = await launch();
  await app.offlineRecipes.bindSubject('cook'); await app.offlineRecipes.verify('cook', 'owner');
  phone.alerts = [{ identifier: 'stale', content: { data: { kind: 'cook-timer', recipeId: 'r9', stepIndex: 0, endTime: 1 } }, trigger: null }];
  const restoring = app.restoreTimerAlerts([simmer()], app.offlineRecipes.scope());
  for (let i = 0; i < steps; i += 1) await Promise.resolve();
  const leaving = app.offlineRecipes.bindSubject('someone-else');
  await Promise.all([restoring, leaving]);
  await settle();
  expect(phone.alerts).toHaveLength(0);
});

it('leaves timers and alerts alone when the same person comes back', async () => {
  let app = await launch();
  await app.offlineRecipes.bindSubject('cook'); await app.offlineRecipes.verify('cook', 'owner');
  phone.storage.set('cook_timers_saved', '[]');
  await app.restoreTimerAlerts([simmer()], app.offlineRecipes.scope());
  app = await launch();
  await app.offlineRecipes.bindSubject('cook'); await app.offlineRecipes.verify('cook', 'owner');
  await settle();
  expect(phone.alerts).toHaveLength(1);
  expect(phone.storage.has('cook_timers_saved')).toBe(true);
});

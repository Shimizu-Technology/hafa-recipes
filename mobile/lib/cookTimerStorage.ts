import AsyncStorage from '@react-native-async-storage/async-storage';
import { restoreCookTimers, serializeCookTimers, type CookTimers } from './cookModeTimers';
import { offlineRecipes } from './offlineRecipes';
import { assertRecipeScope } from './recipeQueryScope';

const PREFIX = 'cook_timers_';
let tail: Promise<unknown> = Promise.resolve();
const run = <T,>(job: () => Promise<T>) => { const next = tail.then(job); tail = next.catch(() => undefined); return next; };

/** Where this account's timers live, or null while it isn't known yet whose phone this is. */
function storageKey(): string | null {
  const generation = offlineRecipes.ownerGeneration();
  if (generation) return PREFIX + encodeURIComponent(generation);
  const [subject, , , epoch] = JSON.parse(offlineRecipes.scope());
  // Epoch 0: sign-in hasn't loaded. A subject without an owner: sign-in is still being confirmed.
  return subject === null && epoch > 0 ? `${PREFIX}guest` : null;
}
export const canStoreCookTimers = () => storageKey() !== null;

const removeOthers = async (keep?: string) => {
  const keys = (await AsyncStorage.getAllKeys()).filter(key => key.startsWith(PREFIX) && key !== keep);
  if (keys.length) await AsyncStorage.multiRemove(keys);
};

/** Read this account's timers, worked out against the clock, and forget anyone else's. */
export function readCookTimers(scope: string): Promise<CookTimers> {
  const key = storageKey();
  return run(async () => {
    assertRecipeScope(scope);
    if (!key) return new Map();
    await removeOthers(key);
    const saved = await AsyncStorage.getItem(key);
    assertRecipeScope(scope);
    return restoreCookTimers(saved, Date.now());
  });
}

export function writeCookTimers(timers: CookTimers, scope: string): Promise<void> {
  // Freeze the key and content as well as authority before joining the queue.
  const key = storageKey();
  const value = serializeCookTimers(timers);
  return run(async () => {
    assertRecipeScope(scope);
    if (key) await AsyncStorage.setItem(key, value);
  });
}

// Timers carry recipe text, so they leave the phone with the account.
offlineRecipes.onRetire(previous => { if (previous) void run(() => removeOthers()).catch(() => undefined); });

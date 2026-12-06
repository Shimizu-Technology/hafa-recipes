import type { ImportPreferenceState } from './importPreferences';

export type DefaultVisibility = 'public' | 'private';
/** The account's "New recipes start as" setting. `chosen` is false until the person picks; unset means public. */
export type RecipeDefaults = { default_visibility: DefaultVisibility; chosen: boolean };
type DeviceChoice = Pick<ImportPreferenceState, 'isPublic' | 'hasExplicitVisibility'>;

/**
 * What a new recipe starts as: the account's choice, else this phone's explicit choice (the copy of the account's
 * choice it keeps for offline, or an old choice from before the setting existed that hasn't moved yet), else public.
 */
export function newRecipesStartPublic(account: RecipeDefaults | undefined, device: DeviceChoice): boolean {
  if (account?.chosen) return account.default_visibility === 'public';
  return device.hasExplicitVisibility ? device.isPublic : true;
}

/** The phone's old explicit choice moves to the account once, and only while the account has none. */
export function deviceChoiceToMove(
  account: RecipeDefaults | undefined,
  device: DeviceChoice & Pick<ImportPreferenceState, 'ready'>,
): DefaultVisibility | null {
  if (!account || account.chosen || !device.ready || !device.hasExplicitVisibility) return null;
  return device.isPublic ? 'public' : 'private';
}

import type { DeviceState } from "./models";
import { readAccessKey, seededAccess } from "./changes";

/**
 * The SHA-256 of each photo this phone uploaded, by the id it was saved as, so the editor can tell when a photo picked
 * again is one already saved on the entry (#1054). With it, the library's own name for the photo (the picker's `assetId`),
 * which still matches when the picker hands the same photo back as different bytes. Memory only and per account; every
 * one goes when what she may see moves, and with the photo caches on sign-out, a switch or erase (`clearPhotoCaches`).
 * Never sent anywhere, and never written to the vault.
 */
interface Account { api: object; /** False while she signs out or erases (context.tsx). */ keeps?: () => boolean }
type Access = Pick<DeviceState, "bootstrap" | "changes">;
interface Known { sha256?: string; asset?: string }

let held = new WeakMap<object, { access: string; byId: Map<string, Known> }>();
/**
 * What she may see, as the album reads it (use-gallery.ts), with each space a sync hasn't reached yet at the version it
 * starts from. So a photo saved before the first sync since she signed in, or since a family began, is still known
 * after it; only a real move of what she may see lets them go.
 */
const accessOf = (state: Access) => JSON.stringify([readAccessKey(state.bootstrap), Object.entries(seededAccess(state.changes, state.bootstrap ?? undefined)?.access ?? {}).sort()]);
function digestsOf(b: Pick<Account, "api">, state: Access) {
  const access = accessOf(state);
  let mine = held.get(b.api);
  if (mine?.access !== access) held.set(b.api, mine = { access, byId: new Map() });
  return mine.byId;
}

/** A photo this phone uploaded: its hash and library name, by the id it was saved as. Nothing while she signs out or erases. */
export function rememberUploadDigest(b: Account, state: Access, id: string, sha256: string | undefined, asset?: string) {
  if (b.keeps?.() !== false && (sha256 || asset)) digestsOf(b, state).set(id, { sha256, asset });
}
/** The hash of a saved photo this phone uploaded, while what she may see hasn't moved since; otherwise none. */
export const uploadDigest = (b: Pick<Account, "api">, state: Access, id: string) => digestsOf(b, state).get(id)?.sha256;
/** The library name of a saved photo this phone uploaded, or of a file this phone picked (by its local id), on the same terms. */
export const uploadAsset = (b: Pick<Account, "api">, state: Access, id: string) => digestsOf(b, state).get(id)?.asset;
/** A library photo just picked onto a draft: its library name, by the file's local id, until it uploads. */
export function rememberPickedAsset(b: Account, state: Access, fileId: string, asset: string) {
  if (b.keeps?.() !== false) digestsOf(b, state).set(fileId, { asset });
}
/** Every hash and library name, for every account. */
export function forgetUploadDigests() { held = new WeakMap(); }

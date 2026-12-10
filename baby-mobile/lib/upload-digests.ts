import type { DeviceState } from "./models";
import { readAccessKey } from "./changes";

/**
 * The SHA-256 of each photo this phone uploaded, by the id it was saved as, so the editor can tell when a photo picked
 * again is one already saved on the entry (#1054). Memory only and per account; every hash goes when what she may see
 * moves, and with the photo caches on sign-out, a switch or erase (`clearPhotoCaches`). Never sent anywhere.
 */
interface Account { api: object; /** False while she signs out or erases (context.tsx). */ keeps?: () => boolean }
type Access = Pick<DeviceState, "bootstrap" | "changes">;

let held = new WeakMap<object, { access: string; byId: Map<string, string> }>();
/** What she may see, as the album reads it (use-gallery.ts). */
const accessOf = (state: Access) => JSON.stringify([readAccessKey(state.bootstrap), Object.entries(state.changes?.access ?? {}).sort()]);
function digestsOf(b: Pick<Account, "api">, state: Access) {
  const access = accessOf(state);
  let mine = held.get(b.api);
  if (mine?.access !== access) held.set(b.api, mine = { access, byId: new Map() });
  return mine.byId;
}

/** A photo this phone uploaded: its hash, by the id it was saved as. Nothing while she signs out or erases. */
export function rememberUploadDigest(b: Account, state: Access, id: string, sha256: string) {
  if (b.keeps?.() !== false) digestsOf(b, state).set(id, sha256);
}
/** The hash of a saved photo this phone uploaded, while what she may see hasn't moved since; otherwise none. */
export const uploadDigest = (b: Pick<Account, "api">, state: Access, id: string) => digestsOf(b, state).get(id);
/** Every hash, for every account. */
export function forgetUploadDigests() { held = new WeakMap(); }

import { Image } from "expo-image";
import { clearVideoPosters } from "./video-posters";
import type { Attachment } from "./models";
import { forgetAttachmentTypes, rememberAttachmentType } from "./concerns";
import { forgetUploadDigests } from "./upload-digests";

/**
 * What makes a saved photo quick to show again, kept in memory only and per account: each file's metadata, read once,
 * the signed-in token for files while it's still good, and (through expo-image's memory cache) the pictures already
 * drawn. None of it decides what may show: `useGallery` does, so a photo taken back leaves the album, the viewer and
 * Today at once even while its picture is still here. Nothing is written to disk, and a token is never part of a key.
 * Signing out or switching account clears it all (`clearPhotoCaches`).
 */
interface Api { attachment: (id: string) => Promise<Attachment>; attachmentUrl: (id: string) => string; fileHeaders: () => Record<string, string> }
interface Account { api: Api; getToken: (options?: { skipCache: boolean }) => Promise<string | null>; /** False while she signs out or erases (context.tsx). */ keeps?: () => boolean }
interface TokenRead {
  result: Promise<string | null>;
  forced: boolean;
  follow: (fresh: Promise<string | null>) => void;
}
interface Scope { key: string; info: Map<string, Promise<Attachment>>; token?: { value: string; until: number }; asking?: TokenRead; previews: Map<string, PreviewGrant> }

/** Pictures this account has drawn, at most this much decoded in memory, so a long album can't take the phone's memory. */
const memoryBudget = 160 * 1024 * 1024;
let scopes = new WeakMap<object, Scope>(), made = 0, configured = false;
function scopeOf(api: Api) {
  let scope = scopes.get(api);
  if (!scope) scopes.set(api, scope = { key: `p${++made}`, info: new Map(), previews: new Map() });
  if (!configured) { configured = true; Image.configureCache?.({ maxMemoryCost: memoryBudget }); }
  return scope;
}

/** Still the account's caches it was asked in, not cleared by sign-out or a switch since, and not signing out or erasing now. */
const current = (b: Pick<Account, "api" | "keeps">, scope: Scope) => scopes.get(b.api) === scope && b.keeps?.() !== false;

/**
 * A file's metadata, asked for once per id and account; one still on its way is shared, and a failure is asked again.
 * One that lands after a sign-out or a switch tells the next person's caches nothing.
 */
export function attachmentInfo(b: Pick<Account, "api" | "keeps">, id: string) {
  const scope = scopeOf(b.api), { info } = scope;
  let found = info.get(id);
  if (!found) {
    found = b.api.attachment(id).then((one) => { if (current(b, scope)) rememberAttachmentType(id, one.mime_type); return one; });
    found.catch(() => { if (info.get(id) === found) info.delete(id); });
    info.set(id, found);
  }
  return found;
}

interface PreviewGrant { audience: string; independentReads: number; approved: number; recheck?: Promise<Attachment>; revoked: Set<(recheck: boolean) => void> }

/** A terminal sign-in failure can come from any request, including background sync. */
export function revokePhotoAccess(api: Api) {
  clearVideoPosters();
  const scope = scopes.get(api);
  if (!scope) return;
  scopes.delete(api);
  for (const preview of scope.previews.values()) {
    preview.revoked.forEach(listener => listener(false));
    preview.revoked.clear();
  }
}

/** Readers of the same image share revocation. A denial retires the grant
 * even for reads started earlier that have not yet received their answer. */
export function previewGrant(b: Account, id: string, audience: string) {
  const scope = scopeOf(b.api);
  const prior = scope.previews.get(id);
  const grant: PreviewGrant = prior?.audience === audience ? prior : { audience, independentReads: 0, approved: 0, revoked: new Set() };
  const approvalsAtStart = grant.approved;
  let read = grant.independentReads;
  scope.previews.set(id, grant);
  const valid = () => current(b, scope) && scope.previews.get(id) === grant;
  return {
    valid,
    metadata: (rechecking: boolean) => {
      if (rechecking && grant.recheck) return grant.recheck;
      if (!rechecking) {
        read = ++grant.independentReads;
        return b.api.attachment(id);
      }
      // Readers invalidated together get one answer, avoiding a new round of
      // crossed replies if several copies of the tile are mounted.
      grant.recheck = b.api.attachment(id).finally(() => { grant.recheck = undefined; });
      return grant.recheck;
    },
    remember: () => { if (valid()) grant.approved++; },
    allows: () => valid() && grant.approved > 0,
    subscribe: (listener: (recheck: boolean) => void) => {
      grant.revoked.add(listener);
      return () => { grant.revoked.delete(listener); };
    },
    signInRequired: () => { if (current(b, scope)) revokePhotoAccess(b.api); },
    revoke: () => {
      // An earlier denial may already have replaced this grant. A second
      // denial still applies to the same account, photo and audience.
      const visible = scope.previews.get(id);
      if (!current(b, scope) || !visible || visible.audience !== audience) return;
      // Only a competing approval or independent read warrants another check.
      // A pending retry alone cannot turn staggered denials into a retry loop.
      const recheck = visible === grant
        ? grant.approved !== approvalsAtStart || grant.independentReads > read
        : visible.approved > 0 || visible.independentReads > 0;
      scope.previews.delete(id);
      visible.revoked.forEach(listener => listener(recheck));
      visible.revoked.clear();
    },
  };
}

/** When a token stops being good, from its own `exp`; one that can't be read counts for a short while. */
function tokenUntil(token: string, now: number) {
  try {
    const part = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"), exp = JSON.parse(atob(part.padEnd(Math.ceil(part.length / 4) * 4, "="))).exp;
    if (typeof exp === "number") return exp * 1000;
  } catch { /* An opaque token. */ }
  return now + 20_000;
}
/** Left on a token before it's not used for a new picture, so a slow download never starts on one about to lapse. */
const tokenMargin = 15_000;

/** This account's token for files, if one is still good: drawn at once, so a picture already in memory shows on the first frame. */
export function peekFileToken(b: Pick<Account, "api">) {
  const token = scopeOf(b.api).token;
  return token && token.until - tokenMargin > Date.now() ? token.value : null;
}
/** A good token for files, asked for at most once at a time per account; none if the caches were cleared meanwhile. */
export function fileToken(b: Account, force = false): Promise<string | null> {
  const scope = scopeOf(b.api), ready = peekFileToken(b);
  if (!force && ready) return Promise.resolve(ready);
  const prior = scope.asking;
  if (prior && (!force || prior.forced)) return prior.result;
  if (force) scope.token = undefined;
  // Hand existing callers to the forced refresh immediately. The superseded
  // read may finish much later, fail, or never settle.
  let follow!: TokenRead["follow"];
  const result = new Promise<string | null>((resolve, reject) => {
    follow = resolve;
    (force ? b.getToken({ skipCache: true }) : b.getToken()).then(value => {
      if (!current(b, scope) || scope.asking?.result !== result) return resolve(null);
      if (value) scope.token = { value, until: tokenUntil(value, Date.now()) };
      resolve(value);
    }, reject);
  }).finally(() => { if (scope.asking?.result === result) scope.asking = undefined; });
  scope.asking = { result, forced: force, follow };
  prior?.follow(result);
  return result;
}

/** A small picture for tiles and cards, or the whole photo for the viewer. */
export type PhotoSize = "thumb" | "full" | "journal-thumb";
/**
 * Where a saved photo's picture comes from. The key names this account and the photo, never the token. An API without
 * small pictures ignores `size` and sends the whole photo, so older APIs keep working.
 */
export function savedPhotoSource(b: Pick<Account, "api">, id: string, size: PhotoSize, token: string) {
  const url = b.api.attachmentUrl(id);
  return { uri: size === "full" ? url : `${url}?size=${size}`, cacheKey: `${scopeOf(b.api).key}:${id}:${size}`,
    headers: { Authorization: `Bearer ${token}`, ...b.api.fileHeaders() } };
}

/**
 * A photo in Recently Deleted, always the small picture: drawn and kept the same way as the album's, keyed by this
 * account, the item and the photo, never the token, so a sign-out or a switch drops it with the rest.
 */
export function trashPhotoSource(b: { api: Api & { trashFileUrl: (item: string, file: string) => string } }, item: string, id: string, token: string) {
  return { uri: `${b.api.trashFileUrl(item, id)}?size=thumb`, cacheKey: `${scopeOf(b.api).key}:trash:${item}:${id}`,
    headers: { Authorization: `Bearer ${token}`, ...b.api.fileHeaders() } };
}

/** Signing out or switching account: every picture, type, token and uploaded photo's hash this phone holds in memory goes. */
export function clearPhotoCaches() {
  clearVideoPosters();
  scopes = new WeakMap();
  forgetAttachmentTypes();
  forgetUploadDigests();
  void Image.clearMemoryCache?.().catch(() => undefined);
}

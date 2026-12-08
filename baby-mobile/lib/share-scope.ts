import type { Bootstrap } from "./models";
import { familySpaces, spacesLive, startsShared } from "./spaces";

const destinations = /^(personal|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
/** A capture's tag, `owner:generation[:destination]`. One from a build before spaces has no destination, and all it had was personal. */
function tagged(scope: string) {
  const parts = scope.split(":"), destination = parts.length > 2 && destinations.test(parts[parts.length - 1]) ? parts.pop()! : "personal",
    generation = Number(parts.pop());
  return { owner: parts.join(":"), generation, destination };
}
export const shareOwner = (scope?: string | null) => (scope ? tagged(scope).owner : undefined);
export const captureGeneration = (scope?: string | null) => {
  if (!scope) return undefined;
  const generation = tagged(scope).generation;
  return Number.isFinite(generation) ? generation : undefined;
};
/**
 * Whether this account can take this capture. It has to be its own, and not from before its space was cleared. A family
 * it's since left can't say, and the capture is still its own words, so that one's fine.
 */
export function captureBelongs(scope: string | undefined, owner: string, bootstrap?: Bootstrap) {
  if (!scope) return false;
  const tag = tagged(scope);
  if (tag.owner !== owner) return false;
  const family = familySpaces(bootstrap).find((space) => space.id === tag.destination);
  return tag.destination === "personal" ? tag.generation === bootstrap?.generation : !family || tag.generation === family.generation;
}
/**
 * Whether the credential on this phone can still write where it was made for: this account's own space before it was
 * cleared, or a family it's still a parent in. When it can't, it has to go before a new one is asked for, so that a failed
 * request can't leave it, or the family's category names, on the phone.
 */
export function sessionReachable(scope: string, owner: string, bootstrap?: Bootstrap) {
  const tag = tagged(scope);
  if (tag.owner !== owner || !bootstrap) return false;
  if (tag.destination === "personal") return tag.generation === bootstrap.generation;
  const family = spacesLive(bootstrap) ? familySpaces(bootstrap).find((space) => space.id === tag.destination) : undefined;
  return family?.role === "parent" && tag.generation === family.generation;
}
/**
 * A credential for a family she no longer wants shares going to: she's set new entries to start Just me (#989). Like an
 * unreachable one, it goes before a new one is asked for, so a request that fails or is slow can't leave it on the phone.
 */
export const sessionOverruled = (scope: string, bootstrap?: Bootstrap) => tagged(scope).destination !== "personal" && !startsShared(bootstrap);
/** Where new captures go: the family for its parents, unless she's set new entries to start Just me, and otherwise this account's own space. */
export function shareDestination(bootstrap?: Bootstrap) {
  if (!spacesLive(bootstrap)) return undefined;
  const family = familySpaces(bootstrap)[0];
  return family?.role === "parent" && startsShared(bootstrap) ? family.id : bootstrap!.personal_space_id;
}
/** How the credential's destination is written in the native tag. */
export const sessionScope = (bootstrap: Bootstrap | undefined, session: { space_id?: string; generation: number }) =>
  !spacesLive(bootstrap) || !session.space_id ? null : session.space_id === bootstrap!.personal_space_id ? "personal" : session.space_id;
/**
 * Where a capture on this phone goes. Its own tag decides, so one made before a family existed stays personal: pending
 * private work is never published. One made for a family she can't write to now, because she left or is only a caregiver
 * there, may already be there under its id. So it stays that family's, held as Not sent, and only her own Save to my space
 * moves it. It's never quietly saved somewhere else.
 */
export function captureDestination(scope: string | undefined, bootstrap?: Bootstrap): { space_id?: string; left_space?: string } {
  if (!spacesLive(bootstrap)) return {};
  const destination = scope ? tagged(scope).destination : "personal", family = familySpaces(bootstrap).find((space) => space.id === destination);
  if (destination === "personal") return { space_id: bootstrap!.personal_space_id };
  if (family?.role === "parent") return { space_id: family.id };
  return { space_id: destination, left_space: destination };
}
/** A personal capture from before this account's space was cleared. Nothing can use it, and it mustn't hold the queue up. */
export function captureStale(scope: string | undefined, owner: string, bootstrap?: Bootstrap) {
  if (!scope) return false;
  const tag = tagged(scope);
  return tag.owner === owner && tag.destination === "personal" && !!bootstrap && tag.generation < bootstrap.generation;
}

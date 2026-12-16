import type { Bootstrap } from "./models";

/**
 * What she typed in Journal's search, kept so coming back or reopening the page finds it (#1206). Only in memory, held by
 * the signed-in session (its API client, which a new sign-in replaces), never in the route, a log or on the phone.
 *
 * Each search is kept for one scope: the account, its generation, the baby the page shows (or Everything, or no baby
 * chosen) and the access that baby is seen with. A switch to another baby, or a change in access, finds another scope's
 * text, or none, on its first render. Losing a baby or a family drops what was typed for it, so rejoining finds nothing.
 */
let sessions = new WeakMap<object, Map<string, string>>();

type Boot = Pick<Bootstrap, "generation" | "children" | "spaces">;
// Child pages also search unassigned entries from every visible space. The changes feed
// can advance access before the next bootstrap arrives.
type Access = Record<string, number>;
const everyStamp = (boot: Boot, access?: Access) => (boot.spaces ?? []).map((space) =>
  [space.id, space.role, space.generation, Math.max(space.access_version, access?.[space.id] ?? 0)]
).sort();

/**
 * The scope a Journal page searches in. `child` is the baby it shows; `everything` says Everything was chosen on the page,
 * apart from no baby chosen anywhere. Undefined: a baby this account doesn't see, whose search is never kept or found.
 */
export function searchScope(owner: string, boot: Boot | null | undefined, child: string | null | undefined, everything: boolean, access?: Access) {
  if (!owner || !boot) return undefined;
  if (child) {
    const baby = boot.children.find((one) => one.id === child);
    return baby ? JSON.stringify([owner, boot.generation, "child", baby.id, baby.space_id, everyStamp(boot, access)]) : undefined;
  }
  return JSON.stringify([owner, boot.generation, everything ? "everything" : "none", everyStamp(boot, access)]);
}

export function typedSearch(session: object, scope: string | undefined) {
  return scope ? sessions.get(session)?.get(scope) ?? "" : "";
}

export function keepSearch(session: object, scope: string | undefined, text: string) {
  if (!scope) return;
  let kept = sessions.get(session);
  if (!kept) sessions.set(session, kept = new Map());
  if (text) kept.set(scope, text);
  else kept.delete(scope);
}

/** Drops every search not in a scope this account still has, whether or not Journal is open. */
export function pruneSearches(session: object, owner: string, boot: Boot | null | undefined, access?: Access) {
  const kept = sessions.get(session);
  if (!kept) return;
  const live = new Set(boot ? [...boot.children.map((child) => searchScope(owner, boot, child.id, false, access)),
    searchScope(owner, boot, null, true, access), searchScope(owner, boot, null, false, access)] : []);
  for (const scope of [...kept.keys()]) if (!live.has(scope)) kept.delete(scope);
}

/** Signing out, another account, or this one closing: nothing typed outlives it. */
export function clearSearches() {
  sessions = new WeakMap();
}

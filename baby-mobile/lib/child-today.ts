/** A baby as this phone keeps it when an answer brings it: with Today shared, its list changes apart from the baby. */
import type { Bootstrap, Child } from "./models";

/** Whether Today's photos are each baby's, shared by its parents (Dec 11), rather than her own in her profile. */
export const sharedToday = (bootstrap?: Partial<Pick<Bootstrap, "shared_today">> | null) => bootstrap?.shared_today === true;
/** `child` with the Today list `from` has, or none if it has none. */
export function withToday(child: Child, from: Pick<Child, "today_photos" | "today_more" | "today_revision">): Child {
  const { today_photos: _, today_more: ___, today_revision: __, ...rest } = child;
  return from.today_photos === undefined ? rest : { ...rest, today_photos: from.today_photos,
    ...from.today_more === undefined ? {} : { today_more: from.today_more }, today_revision: from.today_revision };
}
/** A baby's whole Today list, in its order: the first 12 and the rest an API that keeps more sends apart. */
export const todayIds = (child: Pick<Child, "today_photos" | "today_more">) => [...child.today_photos ?? [], ...child.today_more ?? []];
/**
 * A baby from an answer, as this phone keeps it: with the Today list this phone already has (`prior`) when that's
 * newer, since the list changes apart from the baby (`today_revision`) and answers can land out of order. Only with
 * Today shared, for the same baby in the same space and generation, and only while the answer has a list at all: one
 * without means she isn't its parent now, and the list goes.
 */
export function mergeChildToday(prior: Child | undefined, incoming: Child, shared: boolean): Child {
  return shared && !!prior && prior.today_photos !== undefined && incoming.today_photos !== undefined
    && prior.space_id === incoming.space_id && prior.generation === incoming.generation
    && (prior.today_revision ?? 0) > (incoming.today_revision ?? 0) ? withToday(incoming, prior) : incoming;
}
/** A bootstrap's babies over what this phone holds: a Today list it has that's newer, from a change that landed after this was sent, stays. */
export const bootstrapChildren = (held: Pick<Bootstrap, "children"> | null | undefined, incoming: Bootstrap) =>
  incoming.children.map((child) => mergeChildToday(held?.children.find((known) => known.id === child.id), child, sharedToday(incoming)));
/** `children` with `saved` in its place, keeping a newer Today list this phone has. */
export const withSavedChild = (bootstrap: Bootstrap, saved: Child): Bootstrap => ({ ...bootstrap,
  children: bootstrap.children.map((one) => one.id === saved.id ? mergeChildToday(one, saved, sharedToday(bootstrap)) : one) });

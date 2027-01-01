import type { GroceryItem, GroceryMutationRequest } from '@/types/recipe';
import {
  groceryRecipeKey,
  groupGroceryItems,
  OTHER_GROCERY_SECTION_KEY,
  OTHER_GROCERY_SECTION_TITLE,
  type GrocerySection,
} from '@/lib/grocerySections';
import { showsSectionHeaders } from '@/lib/groceryCollapse';

/**
 * While someone shops, every row keeps its seat, so the next tap hits the item
 * they're looking at. Ticking, and changes from other people on the list, only
 * change what a row says. The list is put back in order when they leave it.
 */
export const JUST_ADDED_SECTION_KEY = 'just-added';
export const JUST_ADDED_SECTION_TITLE = 'Just added';
/** Putting a meal plan's ingredients on the list, which the grocery screen waits for before it holds its rows. */
export const PLAN_TO_GROCERY_KEY = ['grocery', 'from-plan'];

/** A row on screen. `removed` means someone else took it off the list; its seat stays until this person leaves. */
export type SteadyGroceryItem = GroceryItem & { removed?: true };

/** What this phone did itself. Its own adds go on top and its own deletes close up; other people's don't. */
export interface OwnGroceryChanges {
  added: Set<string>;
  deleted: Set<string>;
  /** Undo makes a new item: new ID to the ID of the one it brings back. */
  returned: Map<string, string>;
}

export const ownGroceryChanges: OwnGroceryChanges = { added: new Set(), deleted: new Set(), returned: new Map() };

/** Call before the change shows on screen. */
export function noteOwnGroceryChange({ operation, item_id }: Pick<GroceryMutationRequest, 'operation' | 'item_id'>, own = ownGroceryChanges): void {
  if (operation === 'add') own.added.add(item_id);
  if (operation === 'delete') own.deleted.add(item_id);
}

/** The server refused it, so what happens to that item next isn't this phone's doing. Call before the list comes back. */
export function takeBackOwnGroceryChange({ operation, item_id }: Pick<GroceryMutationRequest, 'operation' | 'item_id'>, own = ownGroceryChanges): void {
  // A refused add leaves the list as this phone's own change, not as someone else's.
  if (operation === 'add') own.deleted.add(item_id);
  if (operation === 'delete') own.deleted.delete(item_id);
}

interface Seat { item: GroceryItem; state: 'here' | 'removed' | 'gone' }
interface SeatedSection { key: string; title: string; recipeId: string | null; seats: Seat[]; checkedCount: number; totalCount: number; room: number }
export interface GrocerySeating {
  /** The account, list and view this order belongs to. Any other starts again. */
  scope: string;
  /** Decided once, so a header never appears above rows that had none. */
  headers: boolean;
  sections: SeatedSection[];
}

type Uncounted = Omit<SeatedSection, 'checkedCount' | 'totalCount' | 'room'> & { room?: number };
/** Each heading counts its whole recipe, ticked items a view hides too, and leaves what "Just added" counts to that. */
function counted(sections: Uncounted[], items: readonly GroceryItem[]): SeatedSection[] {
  const here = (section: Uncounted) => new Set(section.seats.flatMap((seat) => seat.state === 'here' ? [seat.item.id] : []));
  const added = sections.find((section) => section.key === JUST_ADDED_SECTION_KEY), justAdded = added ? here(added) : new Set<string>();
  return sections.map((section) => {
    const counts = items.filter((item) => section === added ? justAdded.has(item.id)
      : !justAdded.has(item.id) && (groceryRecipeKey(item) ?? OTHER_GROCERY_SECTION_KEY) === section.key);
    return { ...section, checkedCount: counts.filter((item) => item.checked).length, totalCount: counts.length, room: Math.max(section.room ?? 0, counts.length) };
  });
}

interface SeatingOptions { scope: string; showChecked: boolean; own?: OwnGroceryChanges }

function freshSeating(items: readonly GroceryItem[], { scope, showChecked }: SeatingOptions): GrocerySeating {
  const sections = groupGroceryItems(showChecked ? items : items.filter((item) => !item.checked));
  return {
    scope,
    headers: showsSectionHeaders(sections),
    sections: counted(sections.map(({ key, title, recipeId, data }) => ({ key, title, recipeId, seats: data.map((item) => ({ item, state: 'here' as const })) })), items),
  };
}

/**
 * The list's order now, given the order it had. `items` is the whole list,
 * newest first, ticked ones included. Pass null to put everything in order.
 * Seating the same items again changes nothing.
 */
export function seatGroceries(previous: GrocerySeating | null, items: readonly GroceryItem[], options: SeatingOptions): GrocerySeating {
  const own = options.own ?? ownGroceryChanges;
  if (!previous || previous.scope !== options.scope) return freshSeating(items, options);

  const live = new Map(items.map((item) => [item.id, item]));
  const broughtBack = new Map<string, GroceryItem>();
  for (const [id, replaced] of own.returned) {
    const item = live.get(id);
    if (item) broughtBack.set(replaced, item);
  }
  const seated = new Set<string>();
  const sections: Uncounted[] = previous.sections.map((section) => ({
    ...section,
    seats: section.seats.map((seat): Seat => {
      const item = live.get(seat.item.id) ?? broughtBack.get(seat.item.id);
      if (!item) return { item: seat.item, state: seat.state === 'gone' || own.deleted.has(seat.item.id) ? 'gone' : 'removed' };
      seated.add(item.id);
      // The server fills in who added an item a moment later. That's a second line, so it waits too.
      return { item: { ...item, added_by_name: seat.item.added_by_name }, state: 'here' };
    }),
  }));

  // Oldest first, so that the newest of this phone's own ends up on top.
  const arrivals = items.filter((item) => !seated.has(item.id) && (options.showChecked || !item.checked)).reverse();
  // With no row left on screen there is nothing to hold, so new ones come in the usual order. Until then the seats of
  // what this phone deleted wait for Undo.
  if (arrivals.length > 0 && !sections.some((section) => section.seats.some((seat) => seat.state !== 'gone'))) return freshSeating(items, options);
  for (const item of arrivals) {
    const seat: Seat = { item, state: 'here' };
    const isOwn = own.added.has(item.id);
    const key = isOwn ? groceryRecipeKey(item) ?? OTHER_GROCERY_SECTION_KEY : JUST_ADDED_SECTION_KEY;
    const section = sections.find((candidate) => candidate.key === key);
    if (section) {
      if (isOwn) section.seats.unshift(seat);
      else section.seats.push(seat);
    } else if (key === OTHER_GROCERY_SECTION_KEY) {
      sections.unshift({ key, title: OTHER_GROCERY_SECTION_TITLE, recipeId: null, seats: [seat] });
    } else {
      sections.push({ key, title: isOwn ? item.recipe_title?.trim() || 'Recipe items' : JUST_ADDED_SECTION_TITLE, recipeId: isOwn ? item.recipe_id : null, seats: [seat] });
    }
  }
  return { ...previous, sections: counted(sections, items) };
}

/** What the list draws: every section that still has a row in it. */
export function seatedSections(seating: GrocerySeating | null): (Omit<GrocerySection, 'data'> & { data: SteadyGroceryItem[] })[] {
  return (seating?.sections ?? []).flatMap(({ seats, ...section }) => {
    const data = seats.filter((seat) => seat.state !== 'gone').map((seat): SteadyGroceryItem => seat.state === 'removed' ? { ...seat.item, removed: true } : seat.item);
    return data.length ? [{ ...section, data }] : [];
  });
}

import { describe, expect, it } from 'vitest';

import type { GroceryItem } from '@/types/recipe';
import { noteOwnGroceryChange, takeBackOwnGroceryChange, seatedSections, seatGroceries, type GrocerySeating, type OwnGroceryChanges } from './steadyGroceries';

const item = (id: string, more: Partial<GroceryItem> = {}): GroceryItem => ({
  id, name: id, quantity: null, unit: null, notes: null, checked: false, recipe_id: null, recipe_title: null,
  added_by_name: null, created_at: '2026-08-26T00:00:00Z', updated_at: '2026-08-26T00:00:00Z', ...more,
});
const adobo = { recipe_id: 'r1', recipe_title: 'Adobo' };
const nothing = (): OwnGroceryChanges => ({ added: new Set(), deleted: new Set(), returned: new Map() });
const shown = (seating: GrocerySeating) => seatedSections(seating).map((section) =>
  `${section.title}: ${section.data.map((row) => `${row.id}${row.checked ? '✓' : ''}${row.removed ? ' (removed)' : ''}`).join(', ')}`);

describe('seatGroceries', () => {
  const options = (own = nothing(), more = {}) => ({ scope: 'a', showChecked: false, own, ...more });

  it('starts in the usual order and leaves ticked items out of To buy', () => {
    const items = [item('pork', adobo), item('rice'), item('salt', { checked: true })];
    expect(shown(seatGroceries(null, items, options()))).toEqual(['Added by hand: rice', 'Adobo: pork']);
    expect(shown(seatGroceries(null, items, options(nothing(), { showChecked: true })))).toEqual(['Added by hand: rice, salt✓', 'Adobo: pork']);
  });

  it('keeps every seat through ticks, whoever made them, and the same twice over', () => {
    const before = seatGroceries(null, [item('rice'), item('eggs')], options());
    const ticked = [item('eggs'), item('rice', { checked: true })];
    const after = seatGroceries(before, ticked, options());
    expect(shown(after)).toEqual(['Added by hand: rice✓, eggs']);
    expect(seatGroceries(after, ticked, options())).toEqual(after);
  });

  it('marks what someone else took off and closes up after this phone’s own delete', () => {
    const own = nothing();
    const before = seatGroceries(null, [item('rice'), item('eggs'), item('milk')], options(own));
    noteOwnGroceryChange({ operation: 'delete', item_id: 'eggs' }, own);
    const after = seatGroceries(before, [item('milk')], options(own));
    expect(shown(after)).toEqual(['Added by hand: rice (removed), milk']);
    expect(seatedSections(after)[0]).toMatchObject({ totalCount: 1, checkedCount: 0 });
  });

  it('gives a refused delete and an Undo their old seat back', () => {
    const own = nothing();
    const items = [item('rice'), item('eggs'), item('milk')];
    const before = seatGroceries(null, items, options(own));
    noteOwnGroceryChange({ operation: 'delete', item_id: 'eggs' }, own);
    const deleted = seatGroceries(before, [item('rice'), item('milk')], options(own));
    expect(shown(deleted)).toEqual(['Added by hand: rice, milk']);
    expect(shown(seatGroceries(deleted, items, options(own)))).toEqual(['Added by hand: rice, eggs, milk']);

    noteOwnGroceryChange({ operation: 'add', item_id: 'eggs-again' }, own);
    own.returned.set('eggs-again', 'eggs');
    const undone = seatGroceries(deleted, [item('eggs-again'), item('rice'), item('milk')], options(own));
    expect(shown(undone)).toEqual(['Added by hand: rice, eggs-again, milk']);
    // Deleted and brought back a second time.
    noteOwnGroceryChange({ operation: 'delete', item_id: 'eggs-again' }, own);
    own.returned.set('eggs-third', 'eggs-again');
    expect(shown(seatGroceries(undone, [item('eggs-third'), item('rice'), item('milk')], options(own)))).toEqual(['Added by hand: rice, eggs-third, milk']);
  });

  it('puts this phone’s own adds on top, newest first, and other people’s at the end', () => {
    const own = nothing();
    const before = seatGroceries(null, [item('pork', adobo), item('rice')], options(own));
    for (const id of ['soap', 'foil']) noteOwnGroceryChange({ operation: 'add', item_id: id }, own);
    const items = [item('limes', adobo), item('foil'), item('soap'), item('corn'), item('pork', adobo), item('rice'), item('old', { checked: true })];
    const after = seatGroceries(before, items, options(own));
    expect(shown(after)).toEqual(['Added by hand: foil, soap, rice', 'Adobo: pork', 'Just added: corn, limes']);
    expect(shown(seatGroceries(after, [item('late'), ...items], options(own)))).toEqual(['Added by hand: foil, soap, rice', 'Adobo: pork', 'Just added: corn, limes, late']);
  });

  it('never brings in a heading above rows that had none', () => {
    const before = seatGroceries(null, [item('rice')], options());
    expect(before.headers).toBe(false);
    const after = seatGroceries(before, [item('pork', adobo), item('rice')], options());
    expect(after.headers).toBe(false);
    expect(seatGroceries(null, [item('pork', adobo), item('rice')], options()).headers).toBe(true);
  });

  it('waits with the second line a row would grow, and takes other edits at once', () => {
    const own = nothing();
    const before = seatGroceries(null, [item('rice')], options(own));
    const [row] = seatedSections(seatGroceries(before, [item('rice', { name: 'Brown rice', added_by_name: 'Ana' })], options(own)))[0].data;
    expect(row).toMatchObject({ name: 'Brown rice', added_by_name: null });
  });

  it('takes a refused delete back, so a later one by someone else holds the seat', () => {
    const own = nothing(), items = [item('rice'), item('eggs')];
    const before = seatGroceries(null, items, options(own));
    noteOwnGroceryChange({ operation: 'delete', item_id: 'rice' }, own);
    const deleted = seatGroceries(before, [item('eggs')], options(own));
    takeBackOwnGroceryChange({ operation: 'delete', item_id: 'rice' }, own);
    const refused = seatGroceries(deleted, items, options(own));
    expect(shown(seatGroceries(refused, [item('eggs')], options(own)))).toEqual(['Added by hand: rice (removed), eggs']);
  });

  it('brings a ticked last item back with Undo', () => {
    const own = nothing(), ticked = item('rice', { checked: true });
    const before = seatGroceries(seatGroceries(null, [item('rice')], options(own)), [ticked], options(own));
    noteOwnGroceryChange({ operation: 'delete', item_id: 'rice' }, own);
    // Shown deleted, then confirmed by the server.
    const deleted = seatGroceries(seatGroceries(before, [], options(own)), [], options(own));
    expect(shown(deleted)).toEqual([]);
    noteOwnGroceryChange({ operation: 'add', item_id: 'rice-again' }, own);
    own.returned.set('rice-again', 'rice');
    expect(shown(seatGroceries(deleted, [item('rice-again', { checked: true })], options(own)))).toEqual(['Added by hand: rice-again✓']);
  });

  it('counts a whole recipe in its heading, leaves what was just added to its own, and keeps the widest count’s room', () => {
    const own = nothing();
    const counts = (seating: GrocerySeating) => seatedSections(seating).map(({ title, checkedCount, totalCount, room }) => [title, checkedCount, totalCount, room]);
    const before = seatGroceries(null, [item('pork', adobo), item('soy', { ...adobo, checked: true }), item('rice')], options(own));
    expect(counts(before)).toEqual([['Added by hand', 0, 1, 1], ['Adobo', 1, 2, 2]]);
    const added = seatGroceries(before, [item('bay', adobo), item('pork', adobo), item('soy', { ...adobo, checked: true }), item('rice')], options(own));
    expect(counts(added)).toEqual([['Added by hand', 0, 1, 1], ['Adobo', 1, 2, 2], ['Just added', 0, 1, 1]]);
    const removed = seatGroceries(added, [item('bay', adobo), item('rice')], options(own));
    expect(counts(removed)).toEqual([['Added by hand', 0, 1, 1], ['Adobo', 0, 0, 2], ['Just added', 0, 1, 1]]);
  });

  it('starts again for another account, list or view, and when no row is left to hold', () => {
    const own = nothing();
    const before = seatGroceries(null, [item('rice'), item('eggs')], options(own));
    expect(shown(seatGroceries(before, [item('eggs')], { ...options(own), scope: 'b' }))).toEqual(['Added by hand: eggs']);
    for (const id of ['rice', 'eggs']) noteOwnGroceryChange({ operation: 'delete', item_id: id }, own);
    const cleared = seatGroceries(before, [], options(own));
    expect(shown(cleared)).toEqual([]);
    expect(shown(seatGroceries(cleared, [item('pork', adobo)], options(own)))).toEqual(['Adobo: pork']);
  });
});

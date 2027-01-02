/** Entries an Undo on this phone is taking back, so an entry's own page, open under it, goes too (`RecordDetail`). */
const undone = new Set<string>();
export const isUndoneHere = (id: string) => undone.has(id);
/** Marked before the entry goes, and not if it stays. */
export async function undoneHere(id: string, undo: () => Promise<unknown>) {
  undone.add(id);
  try { await undo(); } catch (e) { undone.delete(id); throw e; }
}

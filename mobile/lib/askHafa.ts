/** The tabs share one general chat (`AskHafaChat`), so it keeps its place from one tab to the next. Each tab's own Ask button opens it. */
const openers = new Set<() => void>();
export function openAskHafa() { openers.forEach(open => open()); }
export function onOpenAskHafa(open: () => void) { openers.add(open); return () => { openers.delete(open); }; }

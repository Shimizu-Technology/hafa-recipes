/**
 * Leaving the app sends every change that was waiting only for its Undo (`withHeldReleased`). What offered Undo for one of
 * them listens here, so it stops offering an Undo that could no longer work.
 */
const listeners = new Set<() => void>();
export function onHeldReleased(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function heldReleased() {
  listeners.forEach((listener) => listener());
}

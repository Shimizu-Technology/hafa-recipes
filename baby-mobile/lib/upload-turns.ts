/** How many of a save's files go up at once. The API takes two from each person; a third only shares the link. */
export const uploadsAtOnce = 2;

/**
 * Runs `send` on each item, `width` at a time, starting them in order. Once one fails nothing new starts: those already
 * going finish, and then the first failure is thrown, so each that went up is kept by its own `send`. `busy` says a
 * failure only means the API is taking fewer at once, as one from before two at a time refuses a second upload (429).
 * Refused while it was ever up beside another, even one that has landed since, that item goes again next, and from then
 * on one at a time. Refused on its own, it's a failure.
 */
export function inTurns<T>(items: readonly T[], send: (item: T) => Promise<void>, { width = uploadsAtOnce, busy }: { width?: number; busy?: (failure: unknown) => boolean } = {}) {
  const waiting = [...items], going = new Set<{ beside: boolean }>();
  let failed = false, failure: unknown;
  return new Promise<void>((resolve, reject) => {
    const next = () => {
      while (!failed && waiting.length && going.size < width) {
        const item = waiting.shift()!, flight = { beside: going.size > 0 };
        for (const other of going) other.beside = true;
        going.add(flight);
        send(item).then(() => { going.delete(flight); }, (error) => {
          going.delete(flight);
          if (!failed && flight.beside && busy?.(error)) {
            width = 1;
            waiting.unshift(item);
          } else if (!failed) {
            failed = true;
            failure = error;
          }
        }).then(next);
      }
      if (!going.size && (failed || !waiting.length)) {
        if (failed) reject(failure);
        else resolve();
      }
    };
    next();
  });
}

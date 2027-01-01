import { useRef } from 'react';

/**
 * Whether a screen's load has failed, until it has an answer. React Query drops a first load's error as soon as it's
 * tried again, so the message and its Try again button would vanish under the finger and come back.
 */
export function useFailedLoad(isError: boolean, isPending: boolean): boolean {
  const failed = useRef(false);
  failed.current = isError || (failed.current && isPending);
  return failed.current;
}

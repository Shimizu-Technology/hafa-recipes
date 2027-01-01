interface Load {
  isError: boolean;
  /** The first load, or another try at it, is running. */
  isLoading: boolean;
  /** How many times this query has failed. Every week, recipe and account counts its own. */
  errorUpdateCount: number;
}

/**
 * Whether a screen's load has failed, until it has an answer. React Query drops a first load's error as soon as it's
 * tried again, so the message and its Try again button would vanish under the finger and come back.
 */
export function loadFailed({ isError, isLoading, errorUpdateCount }: Load): boolean {
  return isError || (isLoading && errorUpdateCount > 0);
}

/** "Nov 16", with the year once it isn't this year. Empty when a saved date can't be read, so nobody sees "Invalid Date". */
export function shortDate(value: Date | string | number, now = new Date()): string {
  // A bare day is that day here, not midnight in London.
  const date = new Date(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00` : value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
}

/** "Updated Nov 16", or nothing when the day isn't known. */
export function updatedOn(value: Date | string | number | null | undefined, now = new Date()): string {
  const day = value ? shortDate(value, now) : '';
  return day && `Updated ${day}`;
}

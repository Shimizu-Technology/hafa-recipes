/** "Nov 16", with the year once it isn't this year. */
export function shortDate(value: Date | string | number, now = new Date()): string {
  const date = new Date(value);
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
}

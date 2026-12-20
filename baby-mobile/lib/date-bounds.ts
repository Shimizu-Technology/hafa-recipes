/** A date-only field holds noon, so its last day runs to midnight; a lower bound past the upper one is dropped, not a crash. */
export function pickerBounds(dateOnly: boolean, minimumDate?: Date, maximumDate?: Date) {
  const upper = dateOnly && maximumDate ? new Date(maximumDate.getFullYear(), maximumDate.getMonth(), maximumDate.getDate(), 23, 59, 59, 999) : maximumDate,
    lower = minimumDate && upper && minimumDate > upper ? undefined : minimumDate;
  return { lower, upper };
}

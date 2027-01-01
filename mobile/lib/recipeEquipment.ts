/** Only the pieces with words in them: an import can leave a blank one. */
export function usableEquipment(equipment: readonly string[] | null | undefined): string[] {
  return (equipment ?? []).filter((item) => typeof item === 'string' && item.trim()).map((item) => item.trim());
}

/** The form's one box, one piece a line, and back. A pasted bullet or number isn't part of the name. */
export const equipmentText = (equipment: readonly string[] | null | undefined) => usableEquipment(equipment).join('\n');
export const equipmentFromText = (text: string) => usableEquipment(text.split('\n').map((line) => line.replace(/^\s*(?:[-•*·]|\d+[.)])\s+/, '')));

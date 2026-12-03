import * as Clipboard from 'expo-clipboard';
import { showToast } from '@/lib/toast';
import { formatShareIngredient } from '@/lib/recipeShare';
import { haptics } from '@/utils/haptics';
import type { RecipeComponent } from '@/types/recipe';

type CopyIngredientComponent = Pick<RecipeComponent, 'name' | 'ingredients'>;
type CopyStepComponent = Pick<RecipeComponent, 'name' | 'steps'>;

/** Plain text for copying recipe ingredients: one per line with quantities, grouped only when multi-part. */
export function formatIngredientsCopyText(
  components: readonly CopyIngredientComponent[],
  scaleFactor = 1,
): string {
  const groups = components
    .map((component) => ({
      name: component.name?.trim() || '',
      lines: component.ingredients
        .filter((ingredient) => ingredient.name?.trim())
        .map((ingredient) => formatShareIngredient({ ...ingredient, name: ingredient.name.trim() }, scaleFactor)),
    }))
    .filter((group) => group.lines.length > 0);

  if (groups.length === 0) return '';

  const named = groups.length > 1;
  const lines: string[] = [];
  groups.forEach((group, index) => {
    if (named && group.name) {
      if (index > 0) lines.push('');
      lines.push(group.name);
    }
    lines.push(...group.lines);
  });
  return lines.join('\n');
}

/** Plain text for copying recipe steps: numbered sequentially across components. */
export function formatStepsCopyText(components: readonly CopyStepComponent[]): string {
  const groups = components
    .map((component) => ({
      name: component.name?.trim() || '',
      steps: component.steps.map((step) => step.trim()).filter(Boolean),
    }))
    .filter((group) => group.steps.length > 0);

  if (groups.length === 0) return '';

  const named = groups.length > 1;
  const lines: string[] = [];
  let stepNumber = 1;
  groups.forEach((group, index) => {
    if (named && group.name) {
      if (index > 0) lines.push('');
      lines.push(group.name);
    }
    for (const step of group.steps) {
      lines.push(`${stepNumber}. ${step}`);
      stepNumber += 1;
    }
  });
  return lines.join('\n');
}

/** Copy plain recipe text to the clipboard with the app's standard haptic and toast confirmation. */
export async function copyRecipeText(text: string, copiedMessage: string): Promise<boolean> {
  if (!text.trim()) return false;
  try {
    await Clipboard.setStringAsync(text);
    haptics.success();
    showToast({ message: copiedMessage, tone: 'success' });
    return true;
  } catch {
    showToast({ message: 'Couldn’t copy to clipboard', tone: 'error' });
    return false;
  }
}

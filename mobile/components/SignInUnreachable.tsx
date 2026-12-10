import { useState } from 'react';
import { ScrollView, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button, Text, useColors } from '@/components/Themed';
import { fontFamily, layout, spacing } from '@/constants/Colors';
import { getCookingNotes } from '@/lib/recipeTrust';
import type { OfflineShelf } from '@/lib/signInFallback';
import type { Ingredient, Recipe } from '@/types/recipe';

const line = (item: { quantity: string | null; unit: string | null; name: string }) =>
  [item.quantity, item.unit, item.name].filter(Boolean).join(' ');

/**
 * Shown when sign-in (Clerk) hasn't loaded in time: says so plainly, with Try again, and below it what this phone kept
 * for the account last signed in here, to read until sign-in is back. Nothing here changes anything.
 */
export function SignInUnreachable({ shelf, onRetry }: { shelf: OfflineShelf | null; onRetry: () => void }) {
  // Each card opens and closes by itself: closing another above would move the one just tapped (UI-07).
  const colors = useColors(), insets = useSafeAreaInsets(), [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string) => setOpen((now) => {
    const next = new Set(now);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  const groceries = shelf?.groceries?.items ?? [];
  const heading = { color: colors.text, fontFamily: fontFamily.semibold, fontSize: 17, marginTop: layout.section } as const;
  const muted = { color: colors.textSecondary, fontSize: 15, lineHeight: 20 } as const;
  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.background }}
      contentContainerStyle={{ paddingTop: insets.top + layout.section, paddingBottom: insets.bottom + layout.section,
        paddingLeft: insets.left + layout.margin, paddingRight: insets.right + layout.margin, gap: spacing.md }}>
      <Text accessibilityRole="header" style={{ color: colors.text, fontFamily: fontFamily.display, fontSize: 28 }}>
        Can’t reach sign-in right now
      </Text>
      <Text style={muted}>Håfa Recipes couldn’t reach its sign-in service. Nothing on this phone was changed.</Text>
      <Button title="Try again" onPress={onRetry} />
      {shelf && (
        <>
          <Text accessibilityRole="header" style={heading}>Saved on this phone</Text>
          <Text style={muted}>To read until sign-in is back. Changes wait until then.</Text>
          {groceries.length > 0 && (
            <View style={{ gap: spacing.sm }}>
              <Text style={{ color: colors.text, fontFamily: fontFamily.semibold, fontSize: 15 }}>{shelf.groceries!.list.name || 'Grocery list'}</Text>
              {groceries.map((item) => (
                <Text key={item.id} accessibilityLabel={`${line(item)}${item.checked ? ', checked' : ''}`}
                  style={{ color: item.checked ? colors.textSecondary : colors.text, fontSize: 15,
                    textDecorationLine: item.checked ? 'line-through' : 'none' }}>
                  {item.checked ? '✓ ' : '◦ '}{line(item)}
                </Text>
              ))}
            </View>
          )}
          {shelf.recipes.map(({ recipe }) => (
            <View key={recipe.id} style={{ backgroundColor: colors.backgroundElevated, borderRadius: 12, padding: spacing.md }}>
              <TouchableOpacity accessibilityRole="button" accessibilityState={{ expanded: open.has(recipe.id) }}
                onPress={() => toggle(recipe.id)} style={{ minHeight: 44, justifyContent: 'center' }}>
                <Text style={{ color: colors.text, fontFamily: fontFamily.recipeTitle, fontSize: 17 }}>{recipe.extracted.title}</Text>
              </TouchableOpacity>
              {open.has(recipe.id) && <RecipeText recipe={recipe} />}
            </View>
          ))}
        </>
      )}
    </ScrollView>
  );
}

function RecipeText({ recipe }: { recipe: Recipe }) {
  const colors = useColors(), { components, ingredients, steps } = recipe.extracted, notes = getCookingNotes(recipe.extracted.notes);
  const parts = components?.length ? components : [{ name: '', ingredients: ingredients ?? [], steps: steps ?? [], notes: null }];
  const body = { color: colors.text, fontSize: 15, lineHeight: 21 } as const;
  return (
    <View style={{ gap: spacing.sm, marginTop: spacing.sm }}>
      {parts.map((part, index) => (
        <View key={index} style={{ gap: spacing.xs }}>
          {!!part.name && <Text style={{ ...body, fontFamily: fontFamily.semibold }}>{part.name}</Text>}
          {part.ingredients.map((ingredient: Ingredient, row) => <Text key={`i${row}`} style={body}>◦ {line(ingredient)}</Text>)}
          {part.steps.map((step, row) => <Text key={`s${row}`} style={body}>{row + 1}. {step}</Text>)}
          {!!getCookingNotes(part.notes) && <Text style={{ ...body, color: colors.textSecondary }}>{getCookingNotes(part.notes)}</Text>}
        </View>
      ))}
      {!!notes && <Text style={{ ...body, color: colors.textSecondary }}>{notes}</Text>}
    </View>
  );
}

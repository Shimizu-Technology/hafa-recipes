import { Redirect, useLocalSearchParams } from 'expo-router';
import { useIsFocused } from 'expo-router/react-navigation';
import { useRecipeOwnerGeneration } from '@/hooks/useOfflineLease';
import { HistoryScreen } from '@/app/history';
import { appRoutes } from '@/lib/routes';

export default function RecipesScreen() {
  const generation = useRecipeOwnerGeneration();
  const focused = useIsFocused();
  const { scope, tag } = useLocalSearchParams<{ scope?: string; tag?: string | string[] }>();
  const initialTag = (Array.isArray(tag) ? tag[0] : tag)?.trim() || undefined;
  if (scope === 'discover') {
    return <Redirect href={initialTag ? appRoutes.discoverTag(initialTag) : '/(tabs)/discover'} />;
  }
  return <HistoryScreen key={generation} active={focused} initialTag={initialTag} />;
}

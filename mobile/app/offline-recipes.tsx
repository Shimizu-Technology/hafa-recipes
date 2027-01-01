import { fontFamily, layout } from '@/constants/Colors';
import { useTimerPillRoom } from '@/lib/bottomOverlay';
import { useEffect, useState } from 'react';
import { Alert, Platform, ScrollView, TouchableOpacity, View } from 'react-native';
import { updatedOn } from '@/lib/shortDate';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Stack, useRouter } from 'expo-router';
import { useAuth } from '@clerk/expo';
import { Button, Text, useColors } from '@/components/Themed';
import { useOfflineLease } from '@/hooks/useOfflineLease';
import { offlineRecipes, type OfflineRecipe } from '@/lib/offlineRecipes';

export default function OfflineRecipesScreen() {
  const { userId } = useAuth();
  const router = useRouter();
  const colors = useColors();
  // iOS adds the home indicator's room itself; Android doesn't.
  const insets = useSafeAreaInsets();
  const pillRoom = useTimerPillRoom() + (Platform.OS === 'android' ? insets.bottom : 0);
  const [error, setError] = useState(false);
  const lease = useOfflineLease(userId);
  const scope = lease ? `${lease.owner}:${lease.generation}` : null;
  const [cached, setCached] = useState<{ scope: string | null; rows: OfflineRecipe[] }>({ scope: null, rows: [] });
  const rows = cached.scope === scope ? cached.rows : [];
  const [attempt, setAttempt] = useState(0);
  const [reading, setReading] = useState(false);
  const setRows = (value: OfflineRecipe[]) => setCached({ scope, rows: value });
  useEffect(() => {
    let active = true;
    // The error stays until the answer is in, so a retry never shows “nothing here” in between.
    if (!lease) { setError(false); return; }
    setReading(true);
    void offlineRecipes.list(lease).then(value => { if (active) { setRows(value); setError(false); } }).catch(() => { if (active) setError(true); })
      .finally(() => { if (active) setReading(false); });
    return () => { active = false; };
  }, [userId, scope, attempt]);

  const keptRows = rows.filter(row => row.pinned);
  const recentRows = rows.filter(row => !row.pinned);

  const renderCard = (row: OfflineRecipe) => (
    <View key={row.recipe.id} style={{ backgroundColor: colors.backgroundElevated, padding: 16, borderRadius: 12, gap: 4 }}>
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel={`Open ${row.recipe.extracted.title} offline`}
        onPress={() => router.push(`/recipe/${row.recipe.id}`)}
        style={{ minHeight: 44, justifyContent: 'center' }}
      >
        <Text style={{ fontSize: 17, lineHeight: 22, fontWeight: '600' }}>{row.recipe.extracted.title}</Text>
        <Text style={{ color: colors.textSecondary, fontSize: 15, lineHeight: 20, marginTop: 4 }}>{updatedOn(row.savedAt)}</Text>
      </TouchableOpacity>
      <Button
        variant="ghost"
        size="sm"
        title="Remove offline copy"
        accessibilityLabel={`Remove offline copy of ${row.recipe.extracted.title}`}
        style={{ alignSelf: 'flex-start', paddingHorizontal: 0 }}
        onPress={() => {
          if (!lease) return;
          void offlineRecipes.remove(lease, row.recipe.id).then(() => offlineRecipes.list(lease)).then(setRows)
            .catch((failure: Error) => Alert.alert('Couldn’t remove the offline copy', failure.message));
        }}
      />
    </View>
  );

  return <View style={{ flex: 1, backgroundColor: colors.groupedBackground }}>
    <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ paddingHorizontal: layout.margin, paddingTop: layout.underHeader, paddingBottom: 16 + pillRoom, gap: 16 }}>
      <Stack.Screen options={{ headerLargeTitleEnabled: true, headerLargeTitleStyle: { fontFamily: fontFamily.display, color: colors.text, fontSize: 34 }, title: 'Available offline', headerTitle: 'Available offline', headerStyle: { backgroundColor: colors.groupedBackground } }} />
      <Text style={{ color: colors.textSecondary, fontSize: 15, lineHeight: 20 }}>Recently opened saved and own recipes stay on this device. Turn on Keep offline on a recipe to keep it; up to 100 kept recipes and 20 MB total. Remove copies below to free space; the latest 30 others are kept automatically. Offline copies may be out of date. Sign-out clears them.</Text>
      {error && <View style={{ gap: 12 }}><Text>Couldn’t read the offline recipes on this device.</Text><Button title={reading ? 'Trying again…' : 'Try again'} disabled={reading} onPress={() => setAttempt(value => value + 1)} /></View>}
      {!error && !rows.length && <Text>Open a saved or own recipe while connected to keep an offline copy.</Text>}
      {keptRows.length > 0 && (
        <View style={{ gap: 12 }}>
          <Text accessibilityRole="header" style={{ fontSize: 15, lineHeight: 20, fontWeight: '600', color: colors.text }}>Kept offline</Text>
          {keptRows.map(renderCard)}
        </View>
      )}
      {recentRows.length > 0 && (
        <View style={{ gap: 12 }}>
          <Text accessibilityRole="header" style={{ fontSize: 15, lineHeight: 20, fontWeight: '600', color: colors.text }}>Recently opened</Text>
          {recentRows.map(renderCard)}
        </View>
      )}
    </ScrollView>
  </View>;
}

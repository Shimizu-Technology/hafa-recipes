import { loadFailed } from '@/lib/loadFailed';
import { fontFamily, layout } from '@/constants/Colors';
import { useTimerPillRoom } from '@/lib/bottomOverlay';
import { useRecipeOwnerGeneration } from '@/hooks/useOfflineLease';
import { useState } from 'react';
import { ActivityIndicator, Platform, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CollectionGrid } from '@/components/CollectionGrid';
import { Stack, useRouter } from 'expo-router';
import { useAuth } from '@clerk/expo';
import { Button, Text, useColors } from '@/components/Themed';
import CreateCollectionModal from '@/components/CreateCollectionModal';
import { SignInBanner } from '@/components/SignInBanner';
import { useCollections } from '@/hooks/useCollections';

export default function CollectionsScreen() {
  const generation = useRecipeOwnerGeneration();
  return <CollectionsScreenContent key={generation} />;
}

function CollectionsScreenContent() {
  const router = useRouter();
  const colors = useColors();
  const { isSignedIn } = useAuth();
  const insets = useSafeAreaInsets();
  const pillRoom = useTimerPillRoom() + (Platform.OS === 'android' ? insets.bottom : 0);
  const [showCreateCollectionModal, setShowCreateCollectionModal] = useState(false);
  const { data: collections, isLoading: isLoadingCollections, isError, errorUpdateCount,
    isFetching: isFetchingCollections, refetch: refetchCollections } = useCollections(Boolean(isSignedIn));
  const isCollectionsError = loadFailed({ isError, isLoading: isLoadingCollections, errorUpdateCount });
  return <View collapsable={false} style={{ flex: 1, backgroundColor: colors.background }}>
    <Stack.Screen options={{ headerLargeTitleEnabled: true, headerLargeTitleStyle: { fontFamily: fontFamily.display, color: colors.text, fontSize: 34 }, title: 'Collections' }} />
    {!isSignedIn ? <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ paddingHorizontal: layout.margin, paddingTop: layout.underHeader, paddingBottom: 16 + pillRoom }}><SignInBanner message="Sign in to open your collections" /></ScrollView> : <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ paddingHorizontal: layout.margin, paddingTop: layout.underHeader, gap: 12, paddingBottom: 40 + pillRoom }}>
      {isLoadingCollections && !isCollectionsError && <ActivityIndicator accessibilityLabel="Loading collections" />}
      {isCollectionsError && <View>
        <Text accessibilityRole="alert">{collections === undefined
          ? 'Couldn’t load your collections. Check your connection and try again.'
          : 'Couldn’t refresh your collections. Your last loaded collections are still shown.'}</Text>
        <Button title={isFetchingCollections ? 'Trying again…' : 'Try again'} disabled={isFetchingCollections} onPress={() => { void refetchCollections(); }} />
      </View>}
      {collections && <CollectionGrid collections={collections} onOpen={collection => router.push(`/collection/${collection.id}`)} onCreate={() => setShowCreateCollectionModal(true)} />}
    </ScrollView>}
    {isSignedIn && <CreateCollectionModal visible={showCreateCollectionModal} onClose={() => setShowCreateCollectionModal(false)} />}
  </View>;
}

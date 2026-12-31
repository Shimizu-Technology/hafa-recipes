import { useRouter } from 'expo-router';
import { HeaderIconButton } from '@/components/chrome/HeaderButton';

/** Back to where Import was opened, or to Library when a share or a restored Import left no way back. */
export function ImportCloseButton() {
  const router = useRouter();
  return <HeaderIconButton icon="close" accessibilityLabel="Close Import"
    onPress={() => { if (router.canGoBack()) router.back(); else router.dismissTo('/(tabs)/recipes'); }} />;
}

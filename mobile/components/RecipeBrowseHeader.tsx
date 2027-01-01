import { Stack } from 'expo-router';
import { useAuth } from '@clerk/expo';
import { AccountHeaderButton } from '@/components/TabChrome';
import { HeaderAskButton, HeaderMenuButton, headerRightOptions, type HeaderMenuAction } from '@/components/chrome/HeaderButton';
import { openAskHafa } from '@/lib/askHafa';

/** Library and Discover headers: Ask, where it covers no recipe, then a ··· menu with the screen's extra actions, then the account. */
export function RecipeBrowseHeader({ library = false, actions }: { library?: boolean; actions: HeaderMenuAction[] }) {
  const { isSignedIn } = useAuth();
  return <Stack.Screen options={headerRightOptions(() => <>
    {isSignedIn && <HeaderAskButton onPress={openAskHafa} />}
    {actions.length > 0 && <HeaderMenuButton accessibilityLabel={library ? 'Library options' : 'Discover options'} actions={actions} />}
    <AccountHeaderButton />
  </>)} />;
}

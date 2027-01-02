import { Stack } from 'expo-router';
import { liquidGlassHeader } from '@/components/RecipeTabStack';
import { useColors } from '@/components/Themed';
import { fontFamily } from '@/constants/Colors';

export default function AuthLayout() {
  const colors = useColors();
  return (
    <Stack screenOptions={{
      headerShown: true,
      headerLargeStyle: { backgroundColor: liquidGlassHeader ? 'transparent' : colors.background },
      headerTitleStyle: { fontFamily: fontFamily.semibold, color: colors.text },
    }}>
      <Stack.Screen name="sign-in" />
      <Stack.Screen name="sign-up" />
      <Stack.Screen name="recover-account" />
      <Stack.Screen name="forgot-password" />
    </Stack>
  );
}

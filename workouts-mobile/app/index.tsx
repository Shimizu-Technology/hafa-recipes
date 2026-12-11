import { Redirect } from "expo-router";
import { useAccount } from "@/lib/use-account";
export default function RootDestination() {
  const { isLoaded, isSignedIn } = useAccount();
  if (!isLoaded) return null;
  return <Redirect href={isSignedIn ? "/(tabs)/train" : "/sign-in"} />;
}

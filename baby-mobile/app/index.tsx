import { Redirect } from "expo-router";
import { useAccount } from "../lib/use-account";
import { hasJoinLink } from "../lib/join-link";
export default function Index() {
  const { isSignedIn } = useAccount();
  return <Redirect href={!isSignedIn ? "/sign-in" : hasJoinLink() ? "/family" : "/(tabs)/(today)"} />;
}

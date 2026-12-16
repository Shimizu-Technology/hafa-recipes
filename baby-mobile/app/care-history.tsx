import { Redirect, useLocalSearchParams } from "expo-router";

/** Care history became Journal's Care logs (#989), and then its own page (D5). An older link or notification still lands there. */
export default function CareHistory() {
  const { filter, child } = useLocalSearchParams<{ filter?: string; child?: string }>();
  // Whose logs a link was for stays with it (#1206); Care logs says so if that baby has gone.
  return <Redirect href={{ pathname: "/care-logs", params: { filter: filter ?? "care", ...(child ? { child } : {}) } }} />;
}

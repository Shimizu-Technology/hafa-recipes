import { Redirect, useLocalSearchParams } from "expo-router";

/** Care history became Journal's Care logs (#989), and then its own page (D5). An older link or notification still lands there. */
export default function CareHistory() {
  const { filter } = useLocalSearchParams<{ filter?: string }>();
  return <Redirect href={{ pathname: "/care-logs", params: { filter: filter ?? "care" } }} />;
}

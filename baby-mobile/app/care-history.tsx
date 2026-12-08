import { Redirect, useLocalSearchParams } from "expo-router";

/** Care history is Journal's Care logs now (#989). An older link or notification still lands there. */
export default function CareHistory() {
  const { filter } = useLocalSearchParams<{ filter?: string }>();
  return <Redirect href={{ pathname: "/journal", params: { filter: filter ?? "care" } }} />;
}

import type { ReactNode } from "react";
import { router } from "expo-router";
import { View } from "react-native";
import { Row } from "./ui";

export function OlderChildPlaces({ child, photos }: { child: string; photos?: ReactNode }) {
  return <View style={{ gap: 8 }}>
    <Row title="Visits & results" icon="clipboard-outline" onPress={() => router.push({ pathname: "/well-visits", params: { child } })} />
    {photos ?? <Row title="Photos & papers" icon="images-outline" onPress={() => router.push({ pathname: "/photos", params: { child } })} />}
    <Row title="Measurements & growth" icon="trending-up-outline" onPress={() => router.push({ pathname: "/growth", params: { child } })} />
  </View>;
}

import { useContext } from "react";
import { router } from "expo-router";
import { OverPage } from "./over-page";
import { Copy, PressTarget } from "./ui";

/** Keep AFTER urgent actions. No account or network needed. Over a sheet it only says so: the page it opens can't open from one. */
export function HealthNote() {
  const over = useContext(OverPage), words = <Copy kind="small" tone="muted">General information, not medical advice. Check with your doctor.</Copy>;
  if (over) return words;
  return <PressTarget accessibilityRole="link" accessibilityLabel="About the health information" onPress={() => router.push("/health-information")} style={{ minHeight: 44, justifyContent: "center" }}>
    {words}
  </PressTarget>;
}

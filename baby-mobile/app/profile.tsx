import { useEffect, useRef, useState } from "react";
import { View, useWindowDimensions } from "react-native";
import { router } from "expo-router";
import { useBaby } from "@/lib/context";
import { purgeEndedFamilies } from "../lib/contacts";
import { messageFor } from "@/lib/models";
import { Button, Copy, Field, Notice, Screen, useToast } from "@/components/ui";
import { familyOpen } from "../lib/spaces";

/**
 * Who she is to the app, opened from the row at the top of Settings. The numbers to call have their own screen (People
 * to call). The doctor and delivery boxes older builds show aren't here: their numbers are in that list, and what's saved
 * for them stays as it is, so an older build still reads it.
 */
export default function ProfileDetails() {
  const b = useBaby(), toast = useToast(), profile = b.state.bootstrap!.profile, generation = b.state.bootstrap!.generation,
    // Nothing until she edits it, so what shows is the latest, and a save can't send an older value back.
    [edited, setEdited] = useState<string | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    working = useRef(false);
  // Anything this phone still holds of a family she's no longer an active parent of goes now, whatever she does next.
  useEffect(() => void b.commit(purgeEndedFamilies).catch(() => undefined), []);
  async function save() {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await b.api.profile(
        { ...(edited !== null ? { display_name: edited.trim() } : {}), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone },
        generation
      );
      await b.commit((s) => ({ ...s, bootstrap: { ...s.bootstrap!, profile: result } }));
      toast("Your details are saved.");
      router.back();
    } catch (e) {
      setError(messageFor(e));
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  const { fontScale } = useWindowDimensions(), action = <View style={{ gap: 8 }}>
    {!!error && <Notice error>{error}</Notice>}
    <Button title="Save" size="lg" busy={busy} onPress={() => void save()} />
  </View>;
  // Docked, in reach of a thumb. At large text it would take half the screen, so it goes at the end.
  return <Screen title="Your details" back footerBelow footer={fontScale < 1.5 ? action : undefined}>
    <Field label="Your name" capitalize="words" value={edited ?? profile.display_name} onChange={setEdited} maxLength={120} autoFocus={!profile.display_name}
      returnKeyType="done" onSubmit={() => void save()} />
    {familyOpen(b.state.bootstrap) && <Copy kind="small" tone="muted">Your family sees this on what you log.</Copy>}
    <Copy kind="small" tone="muted">
      Time zone: {profile.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone}
    </Copy>
    {fontScale >= 1.5 && action}
  </Screen>;
}

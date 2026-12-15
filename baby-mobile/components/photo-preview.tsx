import { useState, type ReactNode } from "react";
import { PhotoViewer, type ViewerPhoto } from "./photo-viewer";
import { useBaby } from "@/lib/context";
import { readAccessKey } from "../lib/changes";
import { View } from "react-native";
import { Icon, PressTarget } from "./ui";

export function photoAudience(b: ReturnType<typeof useBaby>) {
  return JSON.stringify([b.owner, b.state?.bootstrap?.generation, readAccessKey(b.state?.bootstrap), b.state?.changes?.access]);
}

/** Keep the editor mounted under the viewer. Removal and sharing are separate actions. */
export function PhotoPreview({ photo, tile, children }: { photo: ViewerPhoto; tile?: boolean; children: ReactNode }) {
  const audience = photoAudience(useBaby());
  const [open, setOpen] = useState<string>();
  return <>
    <PressTarget accessibilityRole="button" accessibilityLabel={`View photo full screen, ${photo.caption}`}
      style={tile ? { flex: 1 } : { width: "100%" }} onPress={() => setOpen(audience)}>
      {children}
      {!tile && <View pointerEvents="none" style={{ position: "absolute", right: 10, bottom: 10, width: 32, height: 32,
        borderRadius: 16, backgroundColor: "rgba(0,0,0,0.6)", alignItems: "center", justifyContent: "center" }}>
        <Icon name="expand-outline" size={18} color="#fff" />
      </View>}
    </PressTarget>
    {open === audience && <PhotoViewer photos={[photo]} start={photo.key} onClose={() => setOpen(undefined)} />}
  </>;
}

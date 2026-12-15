import { useState, type ReactNode } from "react";
import { PhotoViewer, type ViewerPhoto } from "./photo-viewer";
import { View } from "react-native";
import { Icon, PressTarget } from "./ui";

/** Keep the editor mounted under the viewer. Removal and sharing are separate actions. */
export function PhotoPreview({ photo, tile, children }: { photo: ViewerPhoto; tile?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return <>
    <PressTarget accessibilityRole="button" accessibilityLabel={`View photo full screen, ${photo.caption}`}
      style={tile ? { flex: 1 } : { width: "100%" }} onPress={() => setOpen(true)}>
      {children}
      {!tile && <View pointerEvents="none" style={{ position: "absolute", right: 10, bottom: 10, width: 32, height: 32,
        borderRadius: 16, backgroundColor: "rgba(0,0,0,0.6)", alignItems: "center", justifyContent: "center" }}>
        <Icon name="expand-outline" size={18} color="#fff" />
      </View>}
    </PressTarget>
    {open && <PhotoViewer photos={[photo]} start={photo.key} onClose={() => setOpen(false)} />}
  </>;
}

import { lazy, Suspense, useEffect, useState } from "react";
import { Platform, View } from "react-native";
import { Image } from "expo-image";
import type { VideoThumbnail } from "expo-video";
import { useBaby } from "@/lib/context";
import { photoAudience } from "./photo-preview";
import { Icon, PressTarget, useColors } from "./ui";

export const videoPlaybackSupported = () => Platform.OS === "ios" || Platform.OS === "android";
const FullscreenVideo = lazy(() => import("./video-player"));
let posterTurn = Promise.resolve();

type Props = { id: string; name: string; compact?: boolean; previewOnly?: boolean };
export function VideoTile(props: Props) {
  const b = useBaby();
  if (b.needsSignIn) return null;
  return <Tile key={JSON.stringify([props.id, photoAudience(b)])} {...props} />;
}

function Tile({ id, name, compact, previewOnly }: Props) {
  const b = useBaby(), c = useColors();
  const [frame, setFrame] = useState<VideoThumbnail>();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!b.online) return;
    let active = true;
    const lease = b.api.lease();
    // An album can mount a screenful at once. Release each decoder before starting the next.
    posterTurn = posterTurn.then(async () => {
      if (!active || !b.keeps()) return;
      const { createVideoPlayer } = await import("expo-video");
      const { expiresAt: _, ...source } = await b.api.videoPlayback(id);
      if (!active || !b.keeps()) return;
      const player = createVideoPlayer(null);
      try {
        await player.replaceAsync({ ...source, useCaching: false });
        if (!active) return;
        const [image] = await player.generateThumbnailsAsync(0, { maxWidth: 512, maxHeight: 512 });
        b.api.assertLease(lease);
        if (active && b.keeps() && image) setFrame(image);
      } finally { player.release(); }
    }).catch(() => { if (active) setFrame(undefined); });
    return () => { active = false; };
  }, [b.api, b.online, id]);

  const frameView = <View style={{ flex: 1, backgroundColor: c.placeholder, justifyContent: "center", alignItems: "center" }}>
    {frame && <Image source={frame} cachePolicy="none" contentFit="cover"
      style={{ position: "absolute", top: 0, bottom: 0, left: 0, right: 0 }} />}
    <View style={{ width: compact ? 30 : 44, height: compact ? 30 : 44, borderRadius: 22,
      alignItems: "center", justifyContent: "center", backgroundColor: "rgba(0,0,0,0.6)" }}>
      <Icon name="play" size={compact ? 17 : 23} color="#fff" />
    </View>
  </View>;
  if (previewOnly) return frameView;
  return <>
    <PressTarget accessibilityRole="button" accessibilityLabel={name === "Video" ? "Play video" : `Play video, ${name}`}
      onPress={() => setOpen(true)} style={compact ? { flex: 1 } : { width: "100%", aspectRatio: 4 / 3, borderRadius: 14, overflow: "hidden" }}>
      {frameView}
    </PressTarget>
    {open && <Suspense fallback={null}><FullscreenVideo id={id} onClose={() => setOpen(false)} /></Suspense>}
  </>;
}

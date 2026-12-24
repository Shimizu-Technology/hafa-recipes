import { useEffect, useRef, useState } from "react";
import { AppState, Modal, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useEventListener } from "expo";
import { useVideoPlayer, VideoView } from "expo-video";
import { useBaby } from "@/lib/context";
import { Button, Loading, Notice } from "./ui";

export default function FullscreenVideo({ id, onClose }: { id: string; onClose: () => void }) {
  const { top, bottom, left, right } = useSafeAreaInsets();
  const b = useBaby(), [loading, setLoading] = useState(true), [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const expires = useRef(0), position = useRef(0), recovering = useRef(false);
  const player = useVideoPlayer(null, instance => {
    instance.allowsExternalPlayback = false;
    instance.staysActiveInBackground = false;
    instance.timeUpdateEventInterval = 1;
  });
  function fail(message: string) {
    recovering.current = false;
    expires.current = 0;
    setLoading(false);
    setError(message);
  }
  useEventListener(player, "timeUpdate", event => { if (!recovering.current) position.current = event.currentTime; });
  useEventListener(player, "statusChange", ({ status }) => {
    if (status === "readyToPlay") {
      if (recovering.current) player.currentTime = position.current;
      recovering.current = false;
      setLoading(false);
      if (AppState.currentState === "active") player.play();
    }
    if (status === "error") {
      if (!recovering.current && expires.current && Date.now() >= expires.current - 10_000) {
        recovering.current = true;
        setAttempt(n => n + 1);
      } else {
        fail("This video couldn’t play. Try again.");
      }
    }
  });
  useEffect(() => {
    let active = true;
    setError("");
    setLoading(true);
    const lease = b.api.lease();
    void (async () => {
      const { expiresAt, ...source } = await b.api.videoPlayback(id);
      b.api.assertLease(lease);
      if (!active || !b.keeps()) return;
      expires.current = expiresAt;
      await player.replaceAsync({ ...source, useCaching: false });
    })().catch(() => {
      if (active) fail("This video couldn’t open. Check your connection and access, then try again.");
    });
    return () => { active = false; };
  }, [attempt, b.api, id, player]);

  return <Modal visible presentationStyle="fullScreen" onRequestClose={onClose}>
    <View style={{ flex: 1, backgroundColor: "#000", paddingTop: top, paddingBottom: bottom, paddingLeft: left, paddingRight: right }}>
      <View style={{ paddingHorizontal: 16, paddingVertical: 6, alignItems: "flex-end" }}>
        <Button title="Done" onPress={onClose} />
      </View>
      <View style={{ flex: 1 }}>
        <VideoView player={player} style={{ flex: 1 }} contentFit="contain" nativeControls fullscreenOptions={{ enable: false }} />
        {loading && <View pointerEvents="none" style={[StyleSheet.absoluteFill, { justifyContent: "center" }]}><Loading /></View>}
      </View>
      {!!error && <View style={{ padding: 16, gap: 10 }}>
        <Notice error>{error}</Notice>
        <Button title="Retry playback" onPress={() => { recovering.current = true; setAttempt(n => n + 1); }} />
      </View>}
    </View>
  </Modal>;
}

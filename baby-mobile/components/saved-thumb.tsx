import { useEffect, useState } from "react";
import { View } from "react-native";
import { Image } from "expo-image";
import { useBaby } from "@/lib/context";
import { rememberAttachmentType } from "../lib/concerns";
import { Icon, useColors } from "./ui";

/**
 * A photo saved earlier, which only a signed-in request can read. Its tile stays empty while it loads, and shows a file's
 * mark only once it's known not to be a photo, so a photo never flashes up as a document first. Kept in memory only.
 */
export function SavedThumb({ id, onKnown, onError }: { id: string; /** Its type is known now, so a row can say "photo" or "file". */ onKnown?: () => void;
  /** It couldn't be read or drawn. */ onError?: () => void }) {
  const b = useBaby(), c = useColors(), [source, setSource] = useState<{ uri: string; headers: Record<string, string> } | "file" | null>(null);
  useEffect(() => {
    let active = true;
    // Another item now: the last one's picture mustn't stand in for it while this one loads.
    setSource(null);
    void b.api.attachment(id).then(async (item) => {
      rememberAttachmentType(id, item.mime_type);
      if (active) onKnown?.();
      const token = item.mime_type.startsWith("image/") ? await b.getToken() : null;
      if (active) setSource(token ? { uri: b.api.attachmentUrl(id), headers: { Authorization: `Bearer ${token}`, ...b.api.fileHeaders() } } : "file");
    }).catch(() => { if (active) { setSource("file"); onError?.(); } });
    return () => { active = false; };
  }, [id]);
  return source && source !== "file" ? <Image source={source} cachePolicy="none" contentFit="cover" style={{ flex: 1 }} onError={() => { setSource("file"); onError?.(); }} />
    : <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>{source === "file" && <Icon name="document-outline" color={c.muted} />}</View>;
}

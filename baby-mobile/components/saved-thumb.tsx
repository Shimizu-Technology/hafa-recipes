import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { Image } from "expo-image";
import { useBaby } from "@/lib/context";
import { knownNotPhoto, knownPhoto, knownPlayableVideo, playableVideo, rememberAttachmentType } from "../lib/concerns";
import { attachmentInfo, fileToken, peekFileToken, previewGrant, savedPhotoSource, type PhotoSize } from "../lib/photo-cache";
import { PhotoPreview, photoAudience } from "./photo-preview";
import { Icon, useColors } from "./ui";
import { VideoTile, videoPlaybackSupported } from "./video-tile";

type Source = ReturnType<typeof savedPhotoSource> | "file" | "video" | null;
/** What can show at once, from memory: a known photo with a good token, a known file's mark, or nothing yet. */
function ready(b: ReturnType<typeof useBaby>, id: string, size: PhotoSize): Source {
  if (knownNotPhoto(id)) return "file";
  const token = knownPhoto(id) ? peekFileToken(b) : null;
  return token ? savedPhotoSource(b, id, size, token) : null;
}

/**
 * A photo saved earlier, which only a signed-in request can read. Its tile stays empty while it loads, and shows a file's
 * mark only once it's known not to be a photo, so a photo never flashes up as a document first. A small picture by
 * default; `sharp` lays the whole photo over it once it comes. Kept in memory only (lib/photo-cache.ts), so one this phone
 * has already drawn shows on the first frame, and its type is asked for once.
 */
type ThumbProps = { id: string; journalOnly?: boolean; verify?: boolean; previewLabel?: string; videoPoster?: boolean; /** The whole photo over the small one, for a large look. */ sharp?: boolean;
  /** Its type is known now, so a row can say "photo" or "file". */ onKnown?: () => void;
  /** It couldn't be read or drawn. */ onError?: () => void };
export function SavedThumb(props: ThumbProps) {
  const b = useBaby();
  if (b.needsSignIn) return null;
  return <Picture key={JSON.stringify([props.id, photoAudience(b), props.journalOnly])} {...props} />;
}

function Picture({ id, journalOnly, verify, previewLabel, videoPoster, sharp = false, onKnown, onError }: ThumbProps) {
  const showVideo = !!(previewLabel || videoPoster) && !journalOnly;
  const b = useBaby(), c = useColors(), [source, setSource] = useState<Source>(() => verify || journalOnly ? null
    : showVideo && knownPlayableVideo(id) && videoPlaybackSupported() ? "video" : ready(b, id, "thumb")),
    [full, setFull] = useState<Source>(null), [verification, setVerification] = useState(0), consumed = useRef(0);
  useEffect(() => {
    let active = true;
    // Share only the immediate retry triggered by a denial. Later reconnects
    // need a fresh read even while that retry is still in flight.
    const rechecking = verification !== consumed.current;
    consumed.current = verification;
    const now = source;
    const grant = verify && !journalOnly ? previewGrant(b, id, photoAudience(b)) : undefined;
    const unsubscribe = grant?.subscribe(recheck => {
      setSource("file");
      setFull(null);
      if (recheck && b.online !== false) setVerification(n => n + 1);
    });
    const stop = () => { active = false; unsubscribe?.(); };
    if (grant?.allows() && b.online === false && now && now !== "file") return stop;
    setFull(null);
    if ((now === "file" || now === "video") && !verify && !journalOnly) return;
    // Already showing from memory: only the whole photo, for a large look, is still to come.
    const known = !!now && !verify && !journalOnly, coming = known ? fileToken(b) : (grant ? grant.metadata(rechecking) : journalOnly ? b.api.attachment(id) : attachmentInfo(b, id)).then((item) => {
      if (!active || (grant && !grant.valid())) return null;
      if ((verify || journalOnly) && b.keeps?.() !== false) rememberAttachmentType(id, item.mime_type);
      onKnown?.();
      if (showVideo && !item.private_recovery && playableVideo(item.mime_type) && videoPlaybackSupported()) return "video";
      return item.mime_type.startsWith("image/") ? fileToken(b) : null;
    });
    void coming.then((token) => {
      if (!active || (grant && !grant.valid())) return;
      if (token === "video") { setSource("video"); return; }
      if (token) grant?.remember();
      if (!known) setSource(token ? savedPhotoSource(b, id, journalOnly ? "journal-thumb" : "thumb", token) : "file");
      if (sharp && token && !journalOnly) setFull(savedPhotoSource(b, id, "full", token));
    }).catch((error) => {
      if (error?.status === 401) grant?.signInRequired();
      else if ([403, 404, 410].includes(error?.status)) grant?.revoke();
      if (!active || known) return;
      // A denied read must withdraw the preview. Only use a verified memory
      // thumbnail for the same audience during a network interruption.
      const interrupted = error?.status === 0 || (b.online === false && !error?.status);
      const cached = interrupted && grant?.allows()
        ? (now && now !== "file" ? now : ready(b, id, "thumb")) : null;
      setSource(cached ?? "file");
      if (!cached) onError?.();
    });
    return stop;
  }, [id, verification, verify || journalOnly ? b.online : undefined]);
  if (source === "video") return <VideoTile id={id} name="Video" compact previewOnly={videoPoster} />;
  if (!source || source === "file")
    return <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>{source === "file" && <Icon name="document-outline" color={c.muted} />}</View>;
  const picture = <View style={{ flex: 1 }}>
    <Image source={source} cachePolicy={journalOnly ? "none" : "memory"} contentFit="cover" style={{ flex: 1 }} onError={() => { setSource("file"); onError?.(); }} />
    {full && full !== "file" && full !== "video" && <Image source={full} cachePolicy="memory" contentFit="cover" style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0 }} />}
  </View>;
  return previewLabel ? <PhotoPreview tile photo={{ key: id, caption: previewLabel, journalOnly }}>{picture}</PhotoPreview> : picture;
}

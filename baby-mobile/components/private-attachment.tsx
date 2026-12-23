import { PhotoPreview, photoAudience } from "./photo-preview";
import { useEffect, useState } from "react";
import { Image } from "expo-image";
import { useBaby } from "@/lib/context";
import { messageFor, type Attachment } from "@/lib/models";
import { openAttachment } from "@/lib/files";
import { savedPhotoSource } from "../lib/photo-cache";
import { playableVideo, rememberAttachmentType } from "../lib/concerns";
import { VideoTile, videoPlaybackSupported } from "./video-tile";
import { Button, Card, Copy, Loading, Notice } from "./ui";

/** Authorized images never enter a public URL or the shared image disk cache. */
export function PrivateAttachment({ id, viewOnly = false }: { id: string; viewOnly?: boolean }) {
  const b = useBaby();
  if (b.needsSignIn) return <Notice error>Sign in again to open this file.</Notice>;
  // Drop the open viewer and the previous image before another audience can render.
  const scope = JSON.stringify([photoAudience(b), id]);
  return <AttachmentCard key={scope} id={id} viewOnly={viewOnly} />;
}

function AttachmentCard({ id, viewOnly }: { id: string; viewOnly: boolean }) {
  const b = useBaby();
  const [metadata, setMetadata] = useState<Attachment>();
  const [token, setToken] = useState<string>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    const lease = b.api.lease();
    setError("");
    setMetadata(undefined);
    setToken(undefined);
    void (async () => {
      try {
        const item = await b.api.attachment(id);
        const auth = await b.getToken();
        b.api.assertLease(lease);
        if (!active || !b.current()) return;
        if (!auth) throw Error("Sign in again to open this file.");
        setMetadata(item);
        if (b.keeps()) rememberAttachmentType(id, item.mime_type);
        setToken(auth);
      } catch (e) {
        if (active && b.current()) setError(messageFor(e));
      }
    })();
    return () => { active = false; };
  }, [id, b.api, b.owner, b.state.bootstrap?.generation, attempt]);
  async function open() {
    setBusy(true);
    setError("");
    try { await openAttachment(b.api, id, b.getToken, b.owner, b.current); }
    catch (e) { setError(messageFor(e)); }
    finally { setBusy(false); }
  }
  const journalOnly = viewOnly || metadata?.private_recovery;
  const video = !journalOnly && playableVideo(metadata?.mime_type) && videoPlaybackSupported();
  return <Card>
    {!metadata && !error && <Loading />}
    {metadata && <>
      {metadata.mime_type.startsWith("image/") && token && <PhotoPreview photo={{ key: id, caption: metadata.name, journalOnly }}>
        <Image
          accessibilityLabel={metadata.name}
          source={journalOnly
            ? { uri: b.api.attachmentUrl(id) + "?size=journal", headers: { Authorization: `Bearer ${token}`, ...b.api.fileHeaders() } }
            : savedPhotoSource(b, id, "full", token)}
          cachePolicy={journalOnly ? "none" : "memory"} contentFit="contain"
          style={{ width: "100%", aspectRatio: 4 / 3, borderRadius: 14 }}
          onError={() => setError("This photo could not load. Try opening it again.")}
        />
      </PhotoPreview>}
      {video && <VideoTile id={id} name={metadata.name} />}
      <Copy kind="small">{metadata.name}</Copy>
      {!video && (metadata.mime_type === "application/pdf" || !journalOnly) && <Button secondary title={metadata.mime_type.startsWith("image/") ? "Open or share photo" : "Open " + metadata.name}
        icon="open-outline" busy={busy} onPress={() => void open()} />}
    </>}
    {!!error && <><Notice error>{error}</Notice><Button secondary title="Try again" onPress={() => setAttempt(a => a + 1)} /></>}
  </Card>;
}

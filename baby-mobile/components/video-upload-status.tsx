import { ActionSheetIOS, Appearance } from "react-native";
import { useBaby } from "@/lib/context";
import type { LocalFile } from "../lib/models";
import { retryMutation } from "../lib/outbox";
import { useVideoProgress } from "../lib/video-upload";
import { Button, Copy, Notice, useToast } from "./ui";

export function videoQuality(choose: (original: boolean) => void) {
  ActionSheetIOS.showActionSheetWithOptions({
    title: "Video quality", options: ["Cancel", "Up to 1080p", "Original quality"], cancelButtonIndex: 0,
    userInterfaceStyle: Appearance.getColorScheme() === "dark" ? "dark" : "light",
  }, index => { if (index > 0) choose(index === 2); });
}

export function VideoUploadStatus({ file }: { file: LocalFile }) {
  const b = useBaby(), toast = useToast(), percent = useVideoProgress(file.video_upload_id);
  const holding = b.state.outbox.find(m => m.type === "save" && m.files.some(f => f.id === file.id));
  if (!holding) return <Copy kind="small" tone="muted">Uploads after you save.</Copy>;
  const retry = holding.type === "save" && holding.error && !holding.conflict && !holding.localOnly && !holding.left_space && !holding.gone;
  return holding.error ? <>
    <Notice error>{holding.error}</Notice>
    {!!retry && <Button secondary title="Retry video upload" onPress={() => void b.commit(s => ({
      ...s, outbox: s.outbox.map(m => m.id === holding.id ? retryMutation(m) : m),
    })).then(() => b.sync()).catch(() => toast("Couldn’t retry this upload. Try again."))} />}
  </> : <Copy kind="small" tone="muted">
    {!b.online ? "Waiting for a connection" : percent === undefined ? "Still uploading" : `Still uploading · ${percent}%`}
  </Copy>;
}

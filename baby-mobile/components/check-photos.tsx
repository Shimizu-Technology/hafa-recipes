import { PhotoPreview } from "./photo-preview";
import { useRef, useState } from "react";
import { Alert, View } from "react-native";
import { Image } from "expo-image";
import * as Crypto from "expo-crypto";
import * as ImagePicker from "expo-image-picker";
import { useBaby } from "@/lib/context";
import { dropTemporary, preserveFile, removeLocal, sendablePhoto } from "@/lib/files";
import { messageFor, type BabyRecord, type LocalFile } from "@/lib/models";
import { addMutation, pendingRecords } from "@/lib/outbox";
import { paperChange, paperProblems, paperTooBig, stuckPaper, takeOffWaiting, visitPapers } from "../lib/visit-papers";
import { ActionSheet } from "./detail-chrome";
import { PrivateAttachment } from "./private-attachment";
import { Button, Card, Copy, Notice, tap, useToast } from "./ui";

const cameraOff = "Camera access is off. You can turn it on in Settings, or choose a photo you already took.";

async function pickCheckPhotos(owner: string, kind: "camera" | "photo"): Promise<LocalFile[]> {
  if (kind === "camera" && !(await ImagePicker.requestCameraPermissionsAsync()).granted) throw Error(cameraOff);
  const result = kind === "camera"
    ? await ImagePicker.launchCameraAsync({ quality: 0.8 })
    : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], allowsMultipleSelection: true, quality: 0.8, selectionLimit: 4 });
  const files: LocalFile[] = [];
  if (!result.canceled) {
    for (const picked of result.assets) {
      const asset = await sendablePhoto(picked);
      try {
        files.push(await preserveFile(owner, {
          uri: asset.uri,
          name: asset.fileName ?? "check-photo.jpg",
          mimeType: asset.mimeType ?? "image/jpeg",
          size: asset.fileSize,
          temporary: "temporary" in asset,
        }));
      } finally {
        await dropTemporary(asset);
      }
    }
  }
  const problem = files.map(paperTooBig).find(Boolean);
  if (problem) {
    await Promise.all(files.map((file) => removeLocal(owner, file.uri)));
    throw Error(problem);
  }
  return files;
}

/** Optional photos on a Check birth-day step. Kept offline first, shared between parents, never shown to caregivers. */
export function CheckPhotos({ row, onError }: { row: BabyRecord; onError?: (message: string) => void }) {
  const b = useBaby(), toast = useToast(), [sheet, setSheet] = useState(false), [busy, setBusy] = useState(false),
    online = useRef(b.online), { saved, waiting } = visitPapers(b.state, row), problems = paperProblems(b.state, row.id),
    family = b.state.bootstrap?.spaces?.find((one) => one.id === row.space_id)?.kind === "family";
  online.current = b.online;
  const dropCopies = (files?: LocalFile[]) => Promise.all((files ?? []).map((file) => removeLocal(b.owner, file.uri))).catch(() => undefined);

  async function apply(work: () => Promise<{ add?: LocalFile[]; remove?: string } | undefined>, message: string | (() => string)) {
    onError?.("");
    setBusy(true);
    try {
      if (stuckPaper(b.latest ? b.latest() : b.state, row.id)) throw Error("A photo on this check couldn’t be saved. Remove it first.");
      const what = await work();
      if (!what) return;
      if (b.current && !b.current()) return void dropCopies(what.add);
      let queued = false;
      try {
        await b.commit((state) => {
          if (stuckPaper(state, row.id)) throw Error("A photo on this check couldn’t be saved. Remove it first.");
          const current = pendingRecords(state).find((one) => one.id === row.id);
          if (!current) return state;
          const next = addMutation(state, paperChange(state, current, Crypto.randomUUID(), what, "A check"));
          queued = next !== state;
          return next;
        });
      } finally {
        if (!queued) await dropCopies(what.add);
      }
      if (!queued) throw Error("This check can’t be changed right now.");
      void b.sync();
      tap("success");
      toast(typeof message === "function" ? message() : message);
    } catch (e) {
      onError?.(messageFor(e));
    } finally {
      setBusy(false);
    }
  }

  const add = (kind: "camera" | "photo") => void apply(
    async () => {
      const files = await pickCheckPhotos(b.owner, kind);
      return files.length ? { add: files } : undefined;
    },
    () => online.current ? "Photo saved." : "Photo added. It will sync when a connection is available.",
  );

  const dropWaiting = (id: string) => void b.commit((state) => takeOffWaiting(state, row.id, id, Crypto.randomUUID()))
    .then(() => { toast("Photo removed."); void b.sync(); }, (e) => onError?.(messageFor(e)));

  const confirm = (go: () => void) => Alert.alert("Remove this photo?", family ? "Both parents will stop seeing it here." : undefined, [
    { text: "Keep it", style: "cancel" },
    { text: "Remove", style: "destructive", onPress: go },
  ]);

  return <View style={{ gap: 8 }}>
    <Button secondary icon="camera-outline" title={saved.length + waiting.length > 0 ? "Add another photo" : "Add a photo"} busy={busy} onPress={() => setSheet(true)} />
    {saved.map((id) => <View key={id} style={{ gap: 4 }}>
      <PrivateAttachment id={id} />
      <Button variant="ghost" title="Remove photo" onPress={() => confirm(() => void apply(async () => ({ remove: id }), "Photo removed."))} />
    </View>)}
    {waiting.map((file) => <Card key={file.id} style={{ gap: 8 }}>
      {file.mime_type.startsWith("image/") && <PhotoPreview photo={{ key: file.id, file, caption: file.name }}>
          <Image source={{ uri: file.uri }} accessibilityLabel={file.name} cachePolicy="none" contentFit="contain" style={{ width: "100%", aspectRatio: 4 / 3, borderRadius: 14 }} />
        </PhotoPreview>}
      <Copy kind="small">{file.name}</Copy>
      {problems[file.id] ? <Notice error>{`Couldn’t save this photo. ${problems[file.id]}`}</Notice>
        : <Copy kind="small" tone="muted">Saved on this phone. Waiting to sync.</Copy>}
      <Button variant="ghost" title="Remove photo" onPress={() => problems[file.id] ? dropWaiting(file.id) : confirm(() => dropWaiting(file.id))} />
    </Card>)}
    <ActionSheet visible={sheet} title="Add a photo" onClose={() => setSheet(false)} actions={[
      { title: "Take a photo", icon: "camera-outline", onPress: () => add("camera") },
      { title: "Choose from photos", icon: "images-outline", onPress: () => add("photo") },
    ]} />
  </View>;
}

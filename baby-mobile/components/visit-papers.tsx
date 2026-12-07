import { useState } from "react";
import { Alert, View } from "react-native";
import { Image } from "expo-image";
import * as Crypto from "expo-crypto";
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { useBaby } from "@/lib/context";
import { preserveFile } from "@/lib/files";
import { messageFor, type BabyRecord, type LocalFile } from "@/lib/models";
import { paperChange, visitPapers } from "../lib/visit-papers";
import { ActionSheet } from "./detail-chrome";
import { PrivateAttachment } from "./private-attachment";
import { Button, Card, Copy, Notice, tap, useToast } from "./ui";

type PaperKind = "camera" | "photo" | "document";

/** A camera shot, photos or files, kept on this phone until they upload. Papers are pictures or PDFs. */
async function pickPapers(owner: string, kind: PaperKind, name?: string): Promise<LocalFile[]> {
  if (kind === "document") {
    const result = await DocumentPicker.getDocumentAsync({ type: ["image/*", "application/pdf"], multiple: true, copyToCacheDirectory: true });
    return result.canceled ? [] : Promise.all(result.assets.map((asset) => preserveFile(owner, asset)));
  }
  if (kind === "camera" && !(await ImagePicker.requestCameraPermissionsAsync()).granted)
    throw Error("Camera access is off. You can turn it on in Settings, or choose a photo you already took.");
  const result = kind === "camera" ? await ImagePicker.launchCameraAsync({ quality: 0.8 })
    : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], allowsMultipleSelection: true, quality: 0.8, selectionLimit: 4 });
  return result.canceled ? [] : Promise.all(result.assets.map((asset) =>
    preserveFile(owner, { uri: asset.uri, name: name ?? asset.fileName ?? "photo.jpg", mimeType: asset.mimeType ?? "image/jpeg", size: asset.fileSize })));
}

/** Adding and taking off a visit's papers, from its Papers & photos or from Shots for the vaccine card. */
export function useVisitPapers(event: BabyRecord) {
  const b = useBaby(), toast = useToast(), [busy, setBusy] = useState(false), [error, setError] = useState(""),
    family = !!b.state.bootstrap?.spaces?.some((space) => space.id === event.space_id && space.kind === "family");
  async function change(work: () => Promise<{ add?: LocalFile[]; remove?: string } | undefined>, message: string) {
    setError("");
    setBusy(true);
    try {
      const what = await work();
      if (!what || !b.current()) return;
      await b.queue(paperChange(b.latest ? b.latest() : b.state, b.records.find((row) => row.id === event.id) ?? event, Crypto.randomUUID(), what));
      tap("success");
      toast(message);
    } catch (e) { setError(messageFor(e)); } finally { setBusy(false); }
  }
  const add = (kind: PaperKind, name?: string) => void change(async () => {
    const files = await pickPapers(b.owner, kind, name);
    return files.length ? { add: files } : undefined;
  }, "Added to this visit. It will sync when a connection is available.");
  const remove = (id: string) => Alert.alert("Remove from this visit?", family ? "Both parents will stop seeing it here." : undefined, [
    { text: "Keep it", style: "cancel" },
    { text: "Remove", style: "destructive", onPress: () => void change(async () => ({ remove: id }), "Removed from this visit.") },
  ]);
  return { add, remove, busy, error, family };
}

/** Checkup papers and photos on the visit itself. A family visit's reach both parents; a caregiver never sees this. */
export function VisitPapers({ event }: { event: BabyRecord }) {
  const b = useBaby(), [sheet, setSheet] = useState(false), { add, remove, busy, error, family } = useVisitPapers(event),
    { saved, waiting } = visitPapers(b.state, event);
  return <View style={{ gap: 10 }}>
    <Copy kind="heading">Papers & photos</Copy>
    <Copy kind="small" tone="muted">{`After-visit summaries, handouts and the vaccine card.${family ? " Both parents see them." : ""}`}</Copy>
    {!!error && <Notice error>{error}</Notice>}
    <Button secondary size="lg" icon="camera-outline" title="Add a paper or photo" busy={busy} onPress={() => setSheet(true)} />
    {saved.map((id) => <View key={id} style={{ gap: 4 }}>
      <PrivateAttachment id={id} />
      <Button variant="ghost" title="Remove from this visit" onPress={() => remove(id)} />
    </View>)}
    {waiting.map((file) => <Card key={file.id} style={{ gap: 8 }}>
      {file.mime_type.startsWith("image/") && <Image source={{ uri: file.uri }} accessibilityLabel={file.name} cachePolicy="none" contentFit="contain" style={{ width: "100%", aspectRatio: 4 / 3, borderRadius: 14 }} />}
      <Copy kind="small">{file.name}</Copy>
      <Copy kind="small" tone="muted">Saved on this phone. Waiting to sync.</Copy>
      <Button variant="ghost" title="Remove from this visit" onPress={() => remove(file.id)} />
    </Card>)}
    <ActionSheet visible={sheet} title="Add a paper or photo" onClose={() => setSheet(false)} actions={[
      { title: "Take a photo", icon: "camera-outline", detail: "A summary, handout or the vaccine card", onPress: () => add("camera") },
      { title: "Choose from photos", icon: "images-outline", onPress: () => add("photo") },
      { title: "Choose a file", icon: "document-outline", detail: "A PDF from the clinic", onPress: () => add("document") },
    ]} />
  </View>;
}

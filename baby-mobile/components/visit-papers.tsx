import { useState } from "react";
import { Alert, View } from "react-native";
import { Image } from "expo-image";
import * as Crypto from "expo-crypto";
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { useBaby } from "@/lib/context";
import { preserveFile, removeLocal } from "@/lib/files";
import { messageFor, type BabyRecord, type LocalFile } from "@/lib/models";
import { addMutation, pendingRecords } from "@/lib/outbox";
import { paperChange, paperProblems, paperTooBig, stuckPaper, takeOffWaiting, visitPapers } from "../lib/visit-papers";
import { ActionSheet } from "./detail-chrome";
import { PrivateAttachment } from "./private-attachment";
import { Button, Card, Copy, Notice, tap, useToast } from "./ui";

type PaperKind = "camera" | "photo" | "document";

/** A camera shot, photos or files, kept on this phone until they upload. Papers are pictures or PDFs the API will take. */
async function pickPapers(owner: string, kind: PaperKind, name?: string): Promise<LocalFile[]> {
  let files: LocalFile[] = [];
  if (kind === "document") {
    const result = await DocumentPicker.getDocumentAsync({ type: ["image/*", "application/pdf"], multiple: true, copyToCacheDirectory: true });
    if (!result.canceled) files = await Promise.all(result.assets.map((asset) => preserveFile(owner, asset)));
  } else {
    if (kind === "camera" && !(await ImagePicker.requestCameraPermissionsAsync()).granted)
      throw Error("Camera access is off. You can turn it on in Settings, or choose a photo you already took.");
    const result = kind === "camera" ? await ImagePicker.launchCameraAsync({ quality: 0.8 })
      : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], allowsMultipleSelection: true, quality: 0.8, selectionLimit: 4 });
    if (!result.canceled) files = await Promise.all(result.assets.map((asset) =>
      preserveFile(owner, { uri: asset.uri, name: name ?? asset.fileName ?? "photo.jpg", mimeType: asset.mimeType ?? "image/jpeg", size: asset.fileSize })));
  }
  const problem = files.map(paperTooBig).find(Boolean);
  if (problem) {
    await Promise.all(files.map((file) => removeLocal(owner, file.uri)));
    throw Error(problem);
  }
  return files;
}

/** Adding and taking off a visit's papers, from its Papers & photos or from Shots for the vaccine card. */
export function useVisitPapers(event: BabyRecord) {
  const b = useBaby(), toast = useToast(), [busy, setBusy] = useState(false), [error, setError] = useState(""),
    space = b.state.bootstrap?.spaces?.find((one) => one.id === event.space_id), family = space?.kind === "family",
    // A caregiver never handles a visit's papers, whatever the visit's category says (#987).
    caregiver = space?.role === "caregiver";
  const dropCopies = (files?: LocalFile[]) => Promise.all((files ?? []).map((file) => removeLocal(b.owner, file.uri))).catch(() => undefined);
  async function change(work: () => Promise<{ add?: LocalFile[]; remove?: string } | undefined>, message: string, adding: boolean) {
    setError("");
    setBusy(true);
    const stuck = adding ? "A paper on this visit couldn’t be saved. Remove it first, then add this one." : "A paper on this visit couldn’t be saved. Remove that one first.";
    try {
      if (stuckPaper(b.latest ? b.latest() : b.state, event.id)) throw Error(stuck);
      const what = await work();
      if (!what) return;
      if (!b.current()) return void dropCopies(what.add);
      let queued = false;
      // Built from the state this write lands on: a save that finished while the picker was open is the visit's revision
      // now, and a visit deleted, or a family role changed, while it was open isn't changed at all.
      try {
        await b.commit((state) => {
          if (stuckPaper(state, event.id)) throw Error(stuck);
          const visit = pendingRecords(state).find((row) => row.id === event.id && row.kind === "event"),
            role = state.bootstrap?.spaces?.find((one) => one.id === visit?.space_id)?.role;
          if (!visit || role === "caregiver") return state;
          const next = addMutation(state, paperChange(state, visit, Crypto.randomUUID(), what));
          queued = next !== state;
          return next;
        });
      } finally {
        // A paper that didn't go on the visit doesn't stay on this phone.
        if (!queued) await dropCopies(what.add);
      }
      if (!queued) throw Error("This visit can’t be changed from this account right now.");
      void b.sync();
      tap("success");
      toast(message);
    } catch (e) { setError(messageFor(e)); } finally { setBusy(false); }
  }
  const add = (kind: PaperKind, name?: string) => void change(async () => {
    const files = await pickPapers(b.owner, kind, name);
    return files.length ? { add: files } : undefined;
  }, "Added to this visit. It will sync when a connection is available.", true);
  /** A waiting paper comes out of every queued save of the visit, so the visit's other changes go on without it. Saved while she was deciding, it's taken off the visit. */
  const dropWaiting = (id: string) => void b.commit((state) => takeOffWaiting(state, event.id, id, Crypto.randomUUID()))
    .then(() => { toast("Removed from this visit."); void b.sync(); }, (e) => setError(messageFor(e)));
  const confirm = (go: () => void) => Alert.alert("Remove from this visit?", family ? "Both parents will stop seeing it here." : undefined, [
    { text: "Keep it", style: "cancel" },
    { text: "Remove", style: "destructive", onPress: go },
  ]);
  const remove = (id: string) => confirm(() => void change(async () => ({ remove: id }), "Removed from this visit.", false));
  return { add, remove, dropWaiting, confirm, busy, error, family, caregiver };
}

/**
 * Checkup papers and photos on the visit itself. A family visit's reach both parents; a caregiver never sees this. On an
 * event that's no longer an appointment, the ones it has still show, to keep or take off.
 */
export function VisitPapers({ event, adding = true }: { event: BabyRecord; adding?: boolean }) {
  const b = useBaby(), [sheet, setSheet] = useState(false), { add, remove, dropWaiting, confirm, busy, error, family, caregiver } = useVisitPapers(event),
    { saved, waiting } = visitPapers(b.state, event), problems = paperProblems(b.state, event.id);
  if (caregiver || !adding && !saved.length && !waiting.length) return null;
  return <View style={{ gap: 10 }}>
    <Copy kind="heading">Papers & photos</Copy>
    <Copy kind="small" tone="muted">{`After-visit summaries, handouts and the vaccine card.${family ? " Both parents see them." : ""}`}</Copy>
    {adding && <Button secondary size="lg" icon="camera-outline" title="Add a paper or photo" busy={busy} onPress={() => setSheet(true)} />}
    {/* Under the button, so it never moves when a message shows or goes. */}
    {!!error && <Notice error>{error}</Notice>}
    {saved.map((id) => <View key={id} style={{ gap: 4 }}>
      <PrivateAttachment id={id} />
      <Button variant="ghost" title="Remove from this visit" onPress={() => remove(id)} />
    </View>)}
    {waiting.map((file) => <Card key={file.id} style={{ gap: 8 }}>
      {file.mime_type.startsWith("image/") && <Image source={{ uri: file.uri }} accessibilityLabel={file.name} cachePolicy="none" contentFit="contain" style={{ width: "100%", aspectRatio: 4 / 3, borderRadius: 14 }} />}
      <Copy kind="small">{file.name}</Copy>
      {problems[file.id] ? <Notice error>{`Couldn’t save this paper. ${problems[file.id]}`}</Notice>
        : <Copy kind="small" tone="muted">Saved on this phone. Waiting to sync.</Copy>}
      <Button variant="ghost" title="Remove from this visit" onPress={() => problems[file.id] ? dropWaiting(file.id) : confirm(() => dropWaiting(file.id))} />
    </Card>)}
    <ActionSheet visible={sheet} title="Add a paper or photo" onClose={() => setSheet(false)} actions={[
      { title: "Take a photo", icon: "camera-outline", detail: "A summary, handout or the vaccine card", onPress: () => add("camera") },
      { title: "Choose from photos", icon: "images-outline", onPress: () => add("photo") },
      { title: "Choose a file", icon: "document-outline", detail: "A PDF from the clinic", onPress: () => add("document") },
    ]} />
  </View>;
}

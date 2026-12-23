import { PhotoPreview } from "./photo-preview";
import { useEffect, useRef, useState } from "react";
import { Alert, View } from "react-native";
import { Image } from "expo-image";
import * as Crypto from "expo-crypto";
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { useBaby } from "@/lib/context";
import { dropTemporary, preserveFile, removeLocal, sendablePhoto } from "@/lib/files";
import { messageFor, type BabyRecord, type DeviceState, type LocalFile } from "@/lib/models";
import { addMutation, pendingRecords } from "@/lib/outbox";
import { paperChange, paperProblems, paperTooBig, stuckPaper, takeOffWaiting, visitPapers } from "../lib/visit-papers";
import { birthRecords, newBirthRecord } from "../lib/birth";
import { canChangeBaby } from "../lib/spaces";
import { ActionSheet } from "./detail-chrome";
import { PrivateAttachment } from "./private-attachment";
import { Button, Card, Copy, Notice, tap, useToast } from "./ui";
import { chooseVideo, offersVideo } from "../lib/video-upload";
import { VideoUploadStatus, videoQuality } from "./video-upload-status";

type PaperKind = "camera" | "photo" | "document";
const cameraOff = "Camera access is off. You can turn it on in Settings, or choose a photo you already took.";

/**
 * A camera shot, photos or files, kept on this phone until they upload. Papers are pictures or PDFs the API will take.
 * `quiet`: a camera that can't open (a simulator's) is taken as none, so the caller can offer photos and files instead.
 */
async function pickPapers(owner: string, kind: PaperKind, name?: string, quiet = false): Promise<LocalFile[]> {
  let files: LocalFile[] = [];
  if (kind === "document") {
    const result = await DocumentPicker.getDocumentAsync({ type: ["image/*", "application/pdf"], multiple: true, copyToCacheDirectory: true });
    if (!result.canceled) files = await Promise.all(result.assets.map((asset) => preserveFile(owner, asset)));
  } else {
    if (kind === "camera" && !(await ImagePicker.requestCameraPermissionsAsync()).granted) throw Error(cameraOff);
    const result = kind === "camera" ? await ImagePicker.launchCameraAsync({ quality: 0.8 }).catch((e) => { if (quiet) return { canceled: true as const, assets: null }; throw e; })
      : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], allowsMultipleSelection: true, quality: 0.8, selectionLimit: 4 });
    // Each made the size it's sent, one at a time, then kept.
    if (!result.canceled) for (const picked of result.assets) {
      const asset = await sendablePhoto(picked);
      try {
        files.push(await preserveFile(owner, { uri: asset.uri, name: name ?? asset.fileName ?? "photo.jpg", mimeType: asset.mimeType ?? "image/jpeg", size: asset.fileSize,
          temporary: "temporary" in asset }));
      } finally {
        // One that wasn't kept isn't left behind; one kept was moved, so this finds none.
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

/** Where the papers are, in the words each place uses: a visit, or the baby's birth record (#986). */
const holders = {
  visit: { the: "this visit", holder: "A visit", subject: "This visit", about: "After-visit summaries, handouts and the vaccine card.", camera: "A summary, handout or the vaccine card", file: "A PDF from the clinic" },
  birth: { the: "the birth record", holder: "The birth record", subject: "The birth record", about: "Discharge papers, the birth certificate worksheet and test results.", camera: "A discharge paper or test result", file: "A PDF from the hospital" },
};
export type PaperHolder = keyof typeof holders;

/**
 * The record a new paper goes on, read from the state it lands on. A visit must still be there and not a caregiver's.
 * The birth record's first paper makes it: the baby must still be born and a parent's to change, and a birth record that
 * arrived while the picker was open (the other phone's) is used instead of making a second.
 */
function paperHolder(state: DeviceState, event: BabyRecord, on: PaperHolder) {
  const rows = pendingRecords(state), saved = rows.find((row) => row.id === event.id && row.kind === "event");
  if (saved || on !== "birth" || event.revision) return saved && state.bootstrap?.spaces?.find((one) => one.id === saved.space_id)?.role !== "caregiver" ? saved : undefined;
  const child = state.bootstrap?.children.find((one) => one.id === event.child_id);
  if (!child?.birth_date || !canChangeBaby(state.bootstrap, child)) return undefined;
  // Made from the baby as it is now, with the same id: a birth date corrected while the picker was open is the record's day.
  const existing = birthRecords(rows, child.id)[0];
  if (existing) return existing;
  if (state.birthLookupPending?.includes(child.id)) throw Error("Check the birth record again before adding a paper.");
  return newBirthRecord(child, event.id, state.bootstrap?.profile?.timezone || event.data.timezone || "UTC");
}

/** Adding and taking off a visit's papers, from its Photo of a paper button or the birth record's Papers & photos. */
export function useVisitPapers(event: BabyRecord, on: PaperHolder = "visit") {
  const b = useBaby(), toast = useToast(), [busy, setBusy] = useState(false), [error, setError] = useState(""), online = useRef(b.online),
    [preparingVideo, setPreparingVideo] = useState(false), mounted = useRef(true),
    space = b.state.bootstrap?.spaces?.find((one) => one.id === event.space_id), family = space?.kind === "family",
    // A caregiver never handles a visit's papers, whatever the visit's category says (#987).
    caregiver = space?.role === "caregiver", words = holders[on];
  const dropCopies = (files?: LocalFile[]) => Promise.all((files ?? []).map((file) => removeLocal(b.owner, file.uri))).catch(() => undefined);
  // The connection as the toast shows, after the picker, not as it was when she opened it.
  online.current = b.online;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  async function change(work: () => Promise<{ add?: LocalFile[]; remove?: string } | undefined>, message: string | (() => string), adding: boolean) {
    setError("");
    setBusy(true);
    const stuck = adding ? `A paper on ${words.the} couldn’t be saved. Remove it first, then add this one.` : `A paper on ${words.the} couldn’t be saved. Remove that one first.`;
    try {
      if (stuckPaper(b.latest ? b.latest() : b.state, event.id)) throw Error(stuck);
      const what = await work();
      if (!what) return;
      if (!mounted.current || !b.current()) return void dropCopies(what.add);
      let queued = false;
      // Built from the state this write lands on: a save that finished while the picker was open is the visit's revision
      // now, and a visit deleted, or a family role changed, while it was open isn't changed at all.
      try {
        await b.commit((state) => {
          if (stuckPaper(state, event.id)) throw Error(stuck);
          const visit = paperHolder(state, event, on);
          if (!visit) return state;
          const next = addMutation(state, paperChange(state, visit, Crypto.randomUUID(), what, words.holder));
          queued = next !== state;
          return next;
        });
      } finally {
        // A paper that didn't go on the visit doesn't stay on this phone.
        if (!queued) await dropCopies(what.add);
      }
      if (!queued) throw Error(`${words.subject} can’t be changed from this account right now.`);
      void b.sync();
      tap("success");
      toast(typeof message === "function" ? message() : message);
    } catch (e) { setError(messageFor(e)); } finally { setBusy(false); }
  }
  /**
   * `none` hears that the camera brought nothing back (cancelled or unavailable) or wasn't allowed, so the visit can offer
   * its photos and files. A photo too big, or one this phone couldn't keep, says so and offers nothing more.
   */
  const add = (kind: PaperKind, name?: string, none?: () => void) => void change(async () => {
    const files = await pickPapers(b.owner, kind, name, !!none).catch((e) => { if (e instanceof Error && e.message === cameraOff) none?.(); throw e; });
    if (!files.length) none?.();
    return files.length ? { add: files } : undefined;
  }, () => online.current ? "Saved." : `Added to ${words.the}. It will sync when a connection is available.`, true);
  const addVideo = () => videoQuality(original => void change(async () => {
    if (!offersVideo(b.api, online.current)) return;
    const video = await chooseVideo(b.owner, original, () => mounted.current && b.current(), setPreparingVideo);
    return video ? { add: [video] } : undefined;
  }, () => online.current ? "Video added. Still uploading." : "Video added. Waiting for a connection.", true));
  /** A waiting paper comes out of every queued save of the visit, so the visit's other changes go on without it. Saved while she was deciding, it's taken off the visit. */
  const dropWaiting = (id: string) => void b.commit((state) => takeOffWaiting(state, event.id, id, Crypto.randomUUID()))
    .then(() => { toast(`Removed from ${words.the}.`); void b.sync(); }, (e) => setError(messageFor(e)));
  const confirm = (go: () => void) => Alert.alert(`Remove from ${words.the}?`, family ? "Both parents will stop seeing it here." : undefined, [
    { text: "Keep it", style: "cancel" },
    { text: "Remove", style: "destructive", onPress: go },
  ]);
  const remove = (id: string) => confirm(() => void change(async () => ({ remove: id }), `Removed from ${words.the}.`, false));
  return { add, addVideo, remove, dropWaiting, confirm, busy, error, family, caregiver, preparingVideo };
}

/**
 * Checkup papers and photos on the visit itself. A family visit's reach both parents; a caregiver never sees this. On an
 * event that's no longer an appointment, the ones it has still show, to keep or take off.
 */
export function VisitPapers({ event, adding = true, on = "visit" }: { event: BabyRecord; adding?: boolean; on?: PaperHolder }) {
  const b = useBaby(), [sheet, setSheet] = useState(false), { add, addVideo, remove, dropWaiting, confirm, busy, error, family, caregiver, preparingVideo } = useVisitPapers(event, on), words = holders[on],
    { saved, waiting } = visitPapers(b.state, event), problems = paperProblems(b.state, event.id);
  const videos = on === "visit" && offersVideo(b.api, b.online);
  if (caregiver || !adding && !saved.length && !waiting.length) return null;
  return <View style={{ gap: 10 }}>
    <Copy kind="heading">Papers & photos</Copy>
    <Copy kind="small" tone="muted">{`${words.about}${family ? " Both parents see them." : ""}`}</Copy>
    {adding && <Button secondary size="lg" icon="camera-outline" title="Add a paper or photo" busy={busy} onPress={() => setSheet(true)} />}
    {adding && videos && <Button secondary size="lg" icon="videocam-outline" title="Choose video" disabled={busy} onPress={addVideo} />}
    {preparingVideo && <Copy kind="small" tone="muted">Preparing video…</Copy>}
    {/* Under the button, so it never moves when a message shows or goes. */}
    {!!error && <Notice error>{error}</Notice>}
    {saved.map((id) => <View key={id} style={{ gap: 4 }}>
      <PrivateAttachment id={id} />
      <Button variant="ghost" title={`Remove from ${words.the}`} onPress={() => remove(id)} />
    </View>)}
    {waiting.map((file) => <Card key={file.id} style={{ gap: 8 }}>
      {file.mime_type.startsWith("image/") && <PhotoPreview photo={{ key: file.id, file, caption: file.name }}>
          <Image source={{ uri: file.uri }} accessibilityLabel={file.name} cachePolicy="none" contentFit="contain" style={{ width: "100%", aspectRatio: 4 / 3, borderRadius: 14 }} />
        </PhotoPreview>}
      <Copy kind="small">{file.name}</Copy>
      {file.video_upload_id ? <VideoUploadStatus file={file} /> : problems[file.id] ? <Notice error>{`Couldn’t save this paper. ${problems[file.id]}`}</Notice>
        : <Copy kind="small" tone="muted">Saved on this phone. Waiting to sync.</Copy>}
      <Button variant="ghost" title={`Remove from ${words.the}`} onPress={() => problems[file.id] ? dropWaiting(file.id) : confirm(() => dropWaiting(file.id))} />
    </Card>)}
    <ActionSheet visible={sheet} title="Add a paper or photo" onClose={() => setSheet(false)} actions={[
      { title: "Take a photo", icon: "camera-outline", detail: words.camera, onPress: () => add("camera") },
      { title: "Choose from photos", icon: "images-outline", onPress: () => add("photo") },
      { title: "Choose a file", icon: "document-outline", detail: words.file, onPress: () => add("document") },
    ]} />
  </View>;
}

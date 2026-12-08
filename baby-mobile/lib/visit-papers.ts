import type { BabyRecord, DeviceState, LocalFile, Mutation } from "./models";
import { inheritedFiles, queueRemovedUploads, retryMutation } from "./outbox";
import { generationOf } from "./spaces";

/** A visit holds up to 20 papers and photos, as the API allows. */
export const paperLimit = 20;
/** The API takes a PDF up to 2 MiB and a photo up to 8 MiB. Anything bigger is refused before it waits to sync. */
const pdfBytes = 2 * 1024 * 1024, photoBytes = 8 * 1024 * 1024;
export function paperTooBig({ mime_type, size }: Pick<LocalFile, "mime_type" | "size">) {
  if (size == null) return undefined;
  if (mime_type === "application/pdf" && size > pdfBytes) return "This PDF is over 2 MB, too big to save. Take a photo of the paper instead.";
  if (mime_type.startsWith("image/") && size > photoBytes) return "This photo is over 8 MB, too big to save. Choose a smaller photo, or take a new one.";
}

const unsentSaves = (state: Pick<DeviceState, "outbox">, eventId: string) =>
  state.outbox.filter((m): m is Extract<Mutation, { type: "save" }> => m.type === "save" && m.record.id === eventId && !m.sent);
/** Why each waiting paper didn't save, by its file: the error on the queued save that holds it. */
export function paperProblems(state: Pick<DeviceState, "outbox">, eventId: string) {
  return Object.fromEntries(unsentSaves(state, eventId).filter((m) => m.error).flatMap((m) => m.files.map((file) => [file.id, m.error!])));
}
/** A refused save holding a paper waits at the head of the visit's queue, so a new paper would wait behind it until it's removed. */
export const stuckPaper = (state: Pick<DeviceState, "outbox">, eventId: string) => unsentSaves(state, eventId).some((m) => !!m.error && m.files.length > 0);
/**
 * A waiting paper taken off before it's on the visit: out of every queued save of the visit, so no earlier save still
 * delivers it. A save it stopped goes again without it, unless that save is a conflict, which Sync resolves. An upload
 * nothing holds now is released.
 */
export function withoutWaitingPaper(state: DeviceState, eventId: string, fileId: string): DeviceState {
  const saves = new Set(unsentSaves(state, eventId).filter((m) => m.files.some((file) => file.id === fileId)).map((m) => m.id));
  return queueRemovedUploads(state, { ...state, outbox: state.outbox.map((m) => !saves.has(m.id) || m.type !== "save" ? m
    : { ...(m.error && !m.conflict ? retryMutation(m) : m), files: m.files.filter((file) => file.id !== fileId) }) });
}

/**
 * A visit's papers: the ones saved on it, then the ones still on this phone in any of its queued saves, so a paper a
 * refused save still holds always shows, with its Remove. A file that's uploaded but not yet on the visit shows once, as
 * waiting, so a new paper never jumps between the two lists.
 */
export function visitPapers(state: Pick<DeviceState, "outbox" | "fileUploads">, event: BabyRecord) {
  const saved = event.data.attachment_ids ?? [],
    held = new Map(unsentSaves(state, event.id).flatMap((m) => m.files).map((file) => [file.id, { ...file, uploaded_id: file.uploaded_id ?? state.fileUploads?.[file.id] }]));
  return { saved, waiting: [...held.values()].filter((file) => !file.uploaded_id || !saved.includes(file.uploaded_id)) };
}

/**
 * The visit saved again with a paper added or taken off. The papers live on the visit itself, in its space, so a family
 * visit's papers reach both parents. The latest save carries the files earlier ones haven't delivered yet.
 */
export function paperChange(state: DeviceState, event: BabyRecord, id: string, change: { add?: LocalFile[]; remove?: string }): Mutation {
  const kept = (value?: string) => !change.remove || value !== change.remove,
    files = [...inheritedFiles(state, event.id).filter((file) => kept(file.id) && kept(file.uploaded_id)), ...(change.add ?? [])],
    attachment_ids = (event.data.attachment_ids ?? []).filter((value) => kept(value));
  if (attachment_ids.length + files.filter((file) => !file.uploaded_id || !attachment_ids.includes(file.uploaded_id)).length > paperLimit)
    throw Error(`A visit holds up to ${paperLimit} papers and photos. Remove one to add another.`);
  return {
    id, generation: generationOf(state.bootstrap, event.space_id) ?? state.bootstrap!.generation, ...(event.space_id ? { space_id: event.space_id } : {}),
    type: "save", record: { ...event, data: { ...event.data, attachment_ids } }, files,
  };
}

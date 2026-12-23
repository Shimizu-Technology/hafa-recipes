import type { BabyRecord, DeviceState, LocalFile, Mutation, RecordWrite } from "./models";
import { addMutation, inheritedFiles, pendingRecords, queueRemovedUploads, retryMutation, reviewStop, withoutChain } from "./outbox";
import { writtenTitle } from "./journal-title";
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
 * delivers it. A save it stopped only because of the paper goes again without it; a conflict, a family she left or a
 * visit that's gone is Sync's to resolve. An upload nothing holds now is released.
 */
export function withoutWaitingPaper(state: DeviceState, eventId: string, fileId: string): DeviceState {
  const queued = unsentSaves(state, eventId);
  if (!state.records.some(row => row.id === eventId) && queued[0]?.files.some(file => file.id === fileId && file.video_upload_id) &&
    queued.every(({ record, files }) => record.kind === "journal" && !record.revision && !record.body.trim() && !writtenTitle(record) &&
      !record.data.attachment_ids?.length && files.every(file => file.id === fileId))) return withoutChain(state, queued[0]);
  const saves = new Set(queued.filter((m) => m.files.some((file) => file.id === fileId)).map((m) => m.id));
  return queueRemovedUploads(state, { ...state, outbox: state.outbox.map((m) => !saves.has(m.id) || m.type !== "save" ? m
    : { ...(m.error && !m.conflict && !m.left_space && !m.gone && !m.localOnly ? retryMutation(m) : m), files: m.files.filter((file) => file.id !== fileId) }) });
}
/**
 * What an edit that keeps no photo list took off, out of the earlier saves it was built on, so none of them still delivers
 * it (#996). Run in the same write as the edit's save, so a draft she discards or leaves takes nothing off. A save stopped
 * for her review in Sync stays stopped; another stopped save goes again without the file. Uploads nothing holds are released.
 */
export function withoutTakenOff(state: DeviceState, saved: Extract<Mutation, { type: "save" }>): DeviceState {
  const built = new Set(saved.base?.after ?? []), kept = new Set(saved.files.map((file) => file.id));
  const strips = (m: Mutation): m is Extract<Mutation, { type: "save" }> =>
    m.type === "save" && built.has(m.id) && m.record.id === saved.record.id && !m.sent && m.files.some((file) => !kept.has(file.id));
  if (saved.record.data.attachment_ids || !state.outbox.some(strips)) return state;
  return queueRemovedUploads(state, { ...state, outbox: state.outbox.map((m) => !strips(m) ? m
    : { ...(m.error && !m.conflict && !m.left_space && !m.gone && !m.localOnly && !reviewStop(m.error) ? retryMutation(m) : m), files: m.files.filter((file) => kept.has(file.id)) }) });
}
/**
 * A waiting paper taken off, as things are when she confirms: still waiting, it comes out of the queued saves; saved on
 * the visit while she was deciding, the visit is saved again without it.
 */
export function takeOffWaiting(state: DeviceState, eventId: string, fileId: string, id: string): DeviceState {
  if (unsentSaves(state, eventId).some((m) => m.files.some((file) => file.id === fileId))) return withoutWaitingPaper(state, eventId, fileId);
  const uploaded = state.fileUploads?.[fileId], visit = pendingRecords(state).find((row) => row.id === eventId);
  return uploaded && visit?.data.attachment_ids?.includes(uploaded) ? addMutation(state, paperChange(state, visit, id, { remove: uploaded })) : state;
}
/**
 * Papers taken off while the save carrying them was on its way: the API has put them on the visit, so they come off
 * again. A later queued save of the visit leaves them out; with none, a new one is queued.
 */
export function keepTakenOff(state: DeviceState, sent: Extract<Mutation, { type: "save" }>, files: readonly LocalFile[], result: BabyRecord, id: string): DeviceState {
  const held = state.outbox.find((m) => m.id === sent.id);
  if (result.kind !== "event" || held?.type !== "save") return state;
  const off = new Set(files.filter((file) => file.uploaded_id && !held.files.some((one) => one.id === file.id)).map((file) => file.uploaded_id!));
  if (!off.size) return state;
  const without = (record: RecordWrite) => ({ ...record, data: { ...record.data, attachment_ids: (record.data.attachment_ids ?? result.data.attachment_ids ?? []).filter((value) => !off.has(value)) } });
  const later = new Set(unsentSaves(state, result.id).filter((m) => m.id !== sent.id).map((m) => m.id));
  if (later.size) return { ...state, outbox: state.outbox.map((m) => later.has(m.id) && m.type === "save" ? { ...m, record: without(m.record) } : m) };
  return addMutation(state, { id, generation: sent.generation, ...(sent.space_id ? { space_id: sent.space_id } : {}), type: "save", record: without(result), files: [] });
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
export function paperChange(state: DeviceState, event: BabyRecord, id: string, change: { add?: LocalFile[]; remove?: string }, holder = "A visit"): Mutation {
  const kept = (value?: string) => !change.remove || value !== change.remove,
    files = [...inheritedFiles(state, event.id).filter((file) => kept(file.id) && kept(file.uploaded_id)), ...(change.add ?? [])],
    attachment_ids = (event.data.attachment_ids ?? []).filter((value) => kept(value));
  if (attachment_ids.length + files.filter((file) => !file.uploaded_id || !attachment_ids.includes(file.uploaded_id)).length > paperLimit)
    throw Error(`${holder} holds up to ${paperLimit} papers and photos. Remove one to add another.`);
  return {
    id, generation: generationOf(state.bootstrap, event.space_id) ?? state.bootstrap!.generation, ...(event.space_id ? { space_id: event.space_id } : {}),
    type: "save", record: { ...event, data: { ...event.data, attachment_ids } }, files,
  };
}

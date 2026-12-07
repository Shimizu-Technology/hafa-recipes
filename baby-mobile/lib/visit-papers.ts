import type { BabyRecord, DeviceState, LocalFile, Mutation } from "./models";
import { inheritedFiles } from "./outbox";
import { generationOf } from "./spaces";

/** A visit holds up to 20 papers and photos, as the API allows. */
export const paperLimit = 20;

/**
 * A visit's papers: the ones saved on it, then the ones still on this phone. A file that's uploaded but not yet on the
 * visit shows once, as waiting, so a new paper never jumps between the two lists.
 */
export function visitPapers(state: Pick<DeviceState, "outbox" | "fileUploads">, event: BabyRecord) {
  const saved = event.data.attachment_ids ?? [];
  return { saved, waiting: inheritedFiles(state, event.id).filter((file) => !file.uploaded_id || !saved.includes(file.uploaded_id)) };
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

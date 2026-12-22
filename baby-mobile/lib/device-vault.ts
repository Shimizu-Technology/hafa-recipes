import { Platform } from "react-native";
import { File } from "expo-file-system";
import * as FileSystem from "expo-file-system/legacy";
import { AESEncryptionKey, AESSealedData, aesEncryptAsync, aesDecryptAsync } from "expo-crypto";
import { createVault, storageKey, type SecretStorage } from "./vault";
import { createPartitionVault, type EncryptedFiles } from "./partition-vault";
import { recoveredState } from "./outbox";
import type { BabyRecord, DeviceState } from "./models";
import { holdsFamilyWork } from "./spaces";
import { isBirthStep } from "./hospital-visit";
import { cachedContractionHours, cachedContractionLimit } from "./labor-rule";
const encoder = new TextEncoder(),
  decoder = new TextDecoder();
export function persistedCache(section: string, value: unknown, state: Record<string, unknown> = {}) {
  if (section !== "records") return value;
  // A backdated pick can be outside the recent cache before its Today
  // request lands. After restart these rows supply the uploaded file IDs.
  const pending = new Set((state.todayPending as DeviceState["todayPending"])?.map(one => one.record));
  let fullSources = 0,
    recent = 0,
    contractions = 0;
  // Every contraction of the last 2 days (up to 500) is kept, out of the 200: a relaunch in the middle of a long labor mustn't
  // lose the one an alert was made at, or the hour it matched (#979).
  const horizon = Date.now() - cachedContractionHours * 60 * 60_000;
  // Reminder restoration must survive an offline restart, even behind a busy journal. So must the calendar and what's on
  // its visits: an old repeat sits far behind a few days of newborn logs.
  return (value as BabyRecord[])
    .filter((record) => record.kind === "routine" || record.kind === "event" || !!record.data.event_id ||
      // Keep both the personal originals and their child-linked visit
      // steps available offline, including older entries just restored.
      isBirthStep(record) ||
      (record.kind === "contraction" && new Date(record.occurred_at).getTime() >= horizon && contractions++ < cachedContractionLimit) || recent++ < 200 || pending.has(record.id))
    .map((record) => {
      if (record.kind !== "source") return record;
      if (
        fullSources++ < 20 &&
        (record.data.source_text?.length ?? 0) < 30000 &&
        JSON.stringify(record.data.evidence ?? []).length < 30000
      )
        return record;
      const { source_text: _, evidence: __, ...data } = record.data;
      return { ...record, data, cache_partial: true };
    });
}
export function createDeviceVault(secret: SecretStorage, namespace: string, uuid: () => string) {
  if (Platform.OS === "web") return createVault(secret, namespace, uuid);
  const encrypted = (base: string, keyName: string): EncryptedFiles => {
    let cached: AESEncryptionKey | null = null;
    async function key(create = false) {
      if (cached) return cached;
      const saved = await secret.getItemAsync(keyName);
      if (saved) {
        cached = await AESEncryptionKey.import(saved, "base64");
        return cached;
      }
      if (!create) throw Error("Your private device key is unavailable. Saved files have not been replaced.");
      cached = await AESEncryptionKey.generate();
      await secret.setItemAsync(keyName, await cached.encoded("base64"));
      return cached;
    }
    return {
      // Expo's legacy reader uses FileHandle.readDataToEndOfFile, which can raise
      // a native exception if protected data closes after the file is opened.
      read: async (name) => decoder.decode(await new File(base + name).bytes()),
      write: async (name, value) => {
        await FileSystem.makeDirectoryAsync(base, { intermediates: true });
        await FileSystem.writeAsStringAsync(base + name, value);
      },
      remove: (name) => FileSystem.deleteAsync(base + name, { idempotent: true }),
      // Asked only after a read failed. Only an answer that it isn't there counts: its own failure, or no answer, isn't missing.
      missing: async (name) => (await FileSystem.getInfoAsync(base + name)).exists === false,
      clear: async () => {
        cached = null;
        await secret.deleteItemAsync(keyName);
        await FileSystem.deleteAsync(base, { idempotent: true });
      },
      seal: async (value, section) => {
        const sealed = await aesEncryptAsync(encoder.encode(value), await key(true), {
          additionalData: encoder.encode(namespace + ":" + section),
        });
        return sealed.combined("base64");
      },
      open: async (value, section) => {
        const bytes = await aesDecryptAsync(AESSealedData.fromCombined(value), await key(), {
          additionalData: encoder.encode(namespace + ":" + section),
        });
        return decoder.decode(bytes);
      },
    };
  };
  const name = storageKey(namespace);
  return createPartitionVault(
    secret,
    namespace,
    uuid,
    encrypted(`${FileSystem.documentDirectory}baby-vault/${name}/`, name + ".key"),
    persistedCache,
    (state) => (holdsFamilyWork({ records: [], outbox: [], ...(state as Partial<DeviceState>) }) ? 2 : 1),
    // Builds 34 and 35 delete the directory and key above when they sign out. These names are outside what they know.
    encrypted(`${FileSystem.documentDirectory}baby-vault-family/${name}/`, name + ".family-key"),
    (saved, older) => recoveredState(saved as unknown as DeviceState, older as unknown as DeviceState | null) as unknown as Record<string, unknown>,
    (section, state) => section === "records" ? state.todayPending : undefined
  );
}

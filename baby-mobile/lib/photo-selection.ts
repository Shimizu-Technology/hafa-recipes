import type { ImagePickerAsset } from "expo-image-picker";

type Picker = {
  pickPhotos(token: string): Promise<string[]>;
  preparePhoto(token: string, index: number): Promise<string | null>;
  closePhotos(token: string): Promise<void>;
};

// Load the bridge only for a library pick. Keep it in the app bundle even with lazy Metro.
function nativePicker() {
  const { requireOptionalNativeModule } = require("expo-modules-core") as typeof import("expo-modules-core");
  return requireOptionalNativeModule<Picker>("HafaBabyShare");
}

export async function openSelection(
  token: string,
  register: (close: () => Promise<void>) => void,
  current: () => boolean,
  picker = nativePicker(),
) {
  if (!picker?.pickPhotos) return null;
  let closed: Promise<void> | undefined;
  const close = () => closed ??= picker.closePhotos(token);
  register(close);
  // The editor can finish its transition while Add is still dismissing.
  // iOS rejects this particular attempt before presenting or claiming the token.
  async function present(native: Picker) {
    for (const wait of [0, 150, 300, 500, 750]) {
      if (wait) await new Promise(resolve => setTimeout(resolve, wait));
      if (closed || !current()) return [];
      try {
        return await native.pickPhotos(token);
      } catch (error) {
        if ((error as { code?: string } | null)?.code !== "ERR_PHOTOS_BUSY") throw error;
      }
    }
    throw Error("Photos couldn’t open. Tap Add photos to try again.");
  }
  const ids = await present(picker).catch(async error => {
    await close().catch(() => undefined);
    throw error;
  });
  return {
    assets: ids.map((id): ImagePickerAsset => ({ assetId: id || null, uri: "", type: "image", width: 0, height: 0 })),
    canceled: !ids.length,
    prepare: async (index: number) => {
      const uri = await picker.preparePhoto(token, index);
      return uri ? { uri, temporary: true as const, fileName: "photo.jpg", mimeType: "image/jpeg" } : null;
    },
    close,
  };
}

import { requireOptionalNativeModule } from "expo-modules-core";
import type { ImagePickerAsset } from "expo-image-picker";

type Picker = {
  pickPhotos(token: string): Promise<string[]>;
  preparePhoto(token: string, index: number): Promise<string | null>;
  closePhotos(token: string): Promise<void>;
};

export async function openSelection(token: string, register: (close: () => Promise<void>) => void) {
  const picker = requireOptionalNativeModule<Picker>("HafaBabyShare");
  if (!picker?.pickPhotos) return null;
  let closed: Promise<void> | undefined;
  const close = () => closed ??= picker.closePhotos(token);
  register(close);
  const ids = await picker.pickPhotos(token).catch(async error => {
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

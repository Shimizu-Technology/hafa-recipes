import { ActionSheet } from "./detail-chrome";

export type PaperKind = "camera" | "photo" | "document";

export function PaperPickerSheet({ visible, title, message, cameraDetail, fileDetail, onClose, add }: {
  visible: boolean;
  title: string;
  message?: string;
  cameraDetail?: string;
  fileDetail?: string;
  onClose: () => void;
  add: (kind: PaperKind) => void;
}) {
  return <ActionSheet visible={visible} title={title} message={message} maxFontSizeMultiplier={0} onClose={onClose} actions={[
    { title: "Take a photo", icon: "camera-outline", detail: cameraDetail, onPress: () => add("camera") },
    { title: "Choose from photos", icon: "images-outline", onPress: () => add("photo") },
    { title: "Choose a file", icon: "document-outline", detail: fileDetail, onPress: () => add("document") },
  ]} />;
}

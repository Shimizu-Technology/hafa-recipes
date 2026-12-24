import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import FullscreenVideo from "../components/video-player";

vi.mock("react-native", () => ({
  AppState: { currentState: "active" }, Modal: "Modal", StyleSheet: { absoluteFill: {} }, View: "View",
}));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: "SafeAreaView",
  useSafeAreaInsets: () => ({ top: 62, bottom: 34, left: 12, right: 18 }),
}));
vi.mock("expo", () => ({ useEventListener: () => undefined }));
vi.mock("expo-video", () => ({ useVideoPlayer: () => null, VideoView: "VideoView" }));
vi.mock("@/lib/context", () => ({
  useBaby: () => ({ api: { lease: () => null, videoPlayback: () => new Promise(() => {}) } }),
}));
vi.mock("../components/ui", () => ({ Button: "Button", Loading: "Loading", Notice: "Notice" }));

it("keeps Done and the player within the root safe area even while the video is loading", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const onClose = vi.fn();
  let renderer: ReactTestRenderer | undefined;
  try {
    await act(async () => { renderer = create(<FullscreenVideo id="juniper-clip" onClose={onClose} />); });
    const modal = renderer!.root.find(node => String(node.type) === "Modal");
    const frame = modal.children[0];
    if (typeof frame === "string") throw Error("Expected a video frame inside the modal");
    expect(frame.props.style).toMatchObject({ paddingTop: 62, paddingBottom: 34, paddingLeft: 12, paddingRight: 18 });
    expect(frame.find(node => String(node.type) === "Loading")).toBeDefined();
    const done = frame.find(node => String(node.type) === "Button" && node.props.title === "Done");
    await act(async () => done.props.onPress());
    expect(onClose).toHaveBeenCalledOnce();
  } finally {
    await act(async () => renderer?.unmount());
    vi.unstubAllGlobals();
  }
});

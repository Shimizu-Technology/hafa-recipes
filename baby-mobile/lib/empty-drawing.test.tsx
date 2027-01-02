import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ height: 874, fontScale: 1, scheme: "light", keyboard: 0, heard: {} as Record<string, (event?: object) => void> }));
vi.mock("react-native", () => ({ Image: "Image", Platform: { OS: "ios" },
  Keyboard: { metrics: () => (m.keyboard ? { height: m.keyboard } : undefined), addListener: (event: string, fn: () => void) => { m.heard[event] = fn; return { remove() {} }; } },
  useColorScheme: () => m.scheme, useWindowDimensions: () => ({ height: m.height, fontScale: m.fontScale }) }));
import { drawingHeight, EmptyDrawing } from "../components/empty-drawing";

let renderer: ReactTestRenderer | undefined;
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); Object.assign(m, { height: 874, fontScale: 1, scheme: "light", keyboard: 0 }); });
afterEach(async () => { await act(async () => renderer?.unmount()); vi.unstubAllGlobals(); });
const draw = (name: "photos" | "saved" = "photos") => act(async () => { renderer = create(<EmptyDrawing name={name} />); });

it("gives the words the room: the drawing shrinks, then goes", async () => {
  expect([drawingHeight(874, 1), drawingHeight(667, 1), drawingHeight(667, 1.3), drawingHeight(874, 3.1)]).toEqual([160, 112, 72, 0]);
  expect([drawingHeight(874, 1, true), drawingHeight(667, 1, true)]).toEqual([112, 72]);
  m.fontScale = 3.1;
  await draw();
  expect(renderer!.toJSON()).toBeNull();
});
it.each([["photos", "light"], ["photos", "dark"], ["saved", "light"], ["saved", "dark"]] as const)("%s has its own picture in %s, which VoiceOver skips", async (name, scheme) => {
  m.scheme = scheme;
  await draw(name);
  const image = renderer!.root.findByType("Image" as never);
  expect(String(image.props.source)).toContain(`${name}-${scheme}`);
  expect(image.props).toMatchObject({ accessible: false, accessibilityElementsHidden: true, importantForAccessibility: "no" });
});
it("leaves the words in sight while she types, and comes back with the keyboard away", async () => {
  const size = () => renderer!.root.findAllByType("Image" as never)[0]?.props.style.height ?? 0;
  m.keyboard = 336;
  await draw("saved");
  expect(size()).toBe(72);
  await act(async () => m.heard.keyboardWillHide!());
  expect(size()).toBe(160);
  await act(async () => renderer!.unmount());
  Object.assign(m, { height: 667, keyboard: 260 });
  await draw("saved");
  expect(size()).toBe(0);
  await act(async () => m.heard.keyboardWillHide!());
  expect(size()).toBe(112);
  await act(async () => m.heard.keyboardWillShow!({ endCoordinates: { height: 260 } }));
  expect(size()).toBe(0);
});
it("comes back after a quick Search, when it arrives with the keyboard already closing (and steps aside for one still opening)", async () => {
  const size = () => renderer!.root.findAllByType("Image" as never)[0]?.props.style.height ?? 0;
  Object.assign(m, { height: 667, keyboard: 260 });
  // "Will hide" has been and gone by now, and the height still reads as open until it has closed.
  await draw("saved");
  expect(size()).toBe(0);
  m.keyboard = 0;
  await act(async () => m.heard.keyboardDidHide!());
  expect(size()).toBe(112);
  await act(async () => renderer!.unmount());
  await draw("saved");
  await act(async () => m.heard.keyboardDidShow!({ endCoordinates: { height: 260 } }));
  expect(size()).toBe(0);
});

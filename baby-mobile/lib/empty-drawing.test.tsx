import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ height: 874, fontScale: 1, scheme: "light" }));
vi.mock("react-native", () => ({ Image: "Image", useColorScheme: () => m.scheme, useWindowDimensions: () => ({ height: m.height, fontScale: m.fontScale }) }));
import { drawingHeight, EmptyDrawing } from "../components/empty-drawing";

let renderer: ReactTestRenderer | undefined;
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); Object.assign(m, { height: 874, fontScale: 1, scheme: "light" }); });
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

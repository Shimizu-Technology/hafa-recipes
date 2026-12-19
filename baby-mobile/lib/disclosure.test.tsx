import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({ View: "View", Pressable: "Pressable" }));
vi.mock("../components/ui", () => ({ Copy: "Copy", Icon: "Icon", useColors: () => ({}) }));
import { Disclosure } from "../components/disclosure";

let renderer: ReactTestRenderer | undefined;
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); });

it("keeps the header she tapped the same when it opens: its line stays, and what opens goes below (UI-07)", async () => {
  await act(async () => { renderer = create(<Disclosure title="Earlier ages" detail="3 visits"><React.Fragment>{"Inside"}</React.Fragment></Disclosure>); });
  const header = () => renderer!.root.findAll((n) => String(n.type) === "Pressable")[0];
  const lines = () => header().findAll((n) => String(n.type) === "Copy").map((n) => n.props.children);
  expect(lines()).toEqual(["Earlier ages", "3 visits"]);
  expect(header().props.accessibilityLabel).toBe("Earlier ages. 3 visits");
  await act(async () => header().props.onPress());
  expect(header().props.accessibilityState).toEqual({ expanded: true });
  expect(lines()).toEqual(["Earlier ages", "3 visits"]);
  expect(header().props.accessibilityLabel).toBe("Earlier ages. 3 visits");
  // The content follows the header, never before it.
  const root = renderer!.toJSON() as { children: unknown[] };
  expect(root.children.at(-1)).toBe("Inside");
});

it("opens and closes from VoiceOver's double-tap directly, never by a touch at its centre", async () => {
  await act(async () => { renderer = create(<Disclosure title="Unfinished drafts"><React.Fragment>{"Inside"}</React.Fragment></Disclosure>); });
  const header = () => renderer!.root.findAll((n) => String(n.type) === "Pressable")[0];
  await act(async () => header().props.onAccessibilityTap());
  expect(header().props.accessibilityState).toEqual({ expanded: true });
  await act(async () => header().props.onAccessibilityTap());
  expect(header().props.accessibilityState).toEqual({ expanded: false });
});

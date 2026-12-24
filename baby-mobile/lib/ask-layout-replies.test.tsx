import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({ Text: "Text", View: "View", Linking: { openURL: async () => undefined } }));
vi.mock("@/lib/ask-sources", async () => await import("./ask-sources"));
vi.mock("./ui", () => ({}));
vi.mock("../components/ui", () => ({
  Copy: "Copy", Grouped: "Grouped", Row: "Row", fonts: { semibold: "semibold" },
  useColors: () => ({ accentText: "clay" }), useToast: () => () => undefined,
}));
import { AnswerText } from "../components/ask-answer";
// Every rich reply the API's layout tests publish (api/tests/test_baby_ask_layout.py writes this file).
import published from "./ask-layout-replies.json";

let renderer: ReactTestRenderer | undefined;
beforeEach(() => { vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); });
afterEach(() => { act(() => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); });

it.each(published.replies)("lays out $name as the API published it", async ({ rich, refs }) => {
  const sources = refs.map((ref) => ({ ref, url: `https://www.cdc.gov/${ref}`, title: ref, domain: "www.cdc.gov" }));
  await act(async () => { renderer = create(<AnswerText text="Plain fallback" richText={rich} sources={sources} />); });
  const tree = renderer!.toJSON() as { type: string; children: unknown[] };
  // Not the plain fallback: a stack of separate blocks, the lead first.
  expect(JSON.stringify(tree)).not.toContain("Plain fallback");
  expect(tree.type).toBe("View");
  expect(tree.children.length).toBeGreaterThanOrEqual(2);
});

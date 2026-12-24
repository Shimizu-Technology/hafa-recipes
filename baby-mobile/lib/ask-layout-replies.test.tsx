import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({
  Text: "Text", View: "View", Linking: { openURL: async () => undefined },
  useWindowDimensions: () => ({ fontScale: 1, width: 402 }),
}));
vi.mock("@/lib/ask-sources", async () => await import("./ask-sources"));
vi.mock("./ui", () => ({}));
vi.mock("../components/ui", () => ({
  Copy: "Copy", Grouped: "Grouped", Icon: "Icon", Row: "Row", fonts: { semibold: "semibold" },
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
  // A listed day is one card of its lines, and each note under them is a bullet of its own words.
  const shown = JSON.stringify(tree), rows = rich.split("\n");
  if (rows.filter((row) => /^- \*\*[^*]+\*\*: /.test(row)).length >= 2) expect(shown).toContain('"Grouped"');
  for (const row of rows.filter((row) => row.startsWith("- ") && !row.startsWith("- **"))) {
    expect(shown).toContain(JSON.stringify(row.slice(2).replace(/\[S[0-9]+\]/g, "")).slice(1, 20));
  }
  // Every paragraph too, the server's notice before the caveat included.
  for (const row of rows.filter((row) => row && !row.startsWith("- "))) expect(shown).toContain(JSON.stringify(row).slice(1, 20));
  if (rich.includes("open Help or call 911.")) expect(shown).toContain('"If this might be urgent, open Help or call 911."');
});

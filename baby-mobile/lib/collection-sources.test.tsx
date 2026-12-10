import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";

const scope = vi.hoisted(() => ({ choices: { rows: [] as unknown[], error: "", loading: false, more: false, complete: true, ids: [] as string[], loadMore: vi.fn(), refresh: vi.fn() } }));
vi.mock("@/lib/context", () => ({ useBaby: () => ({ state: { records: [] }, records: [] }) }));
// Only the search for posts to choose from fails; this new category has no members to read.
vi.mock("@/lib/use-library-history", () => ({ useLibraryHistory: (view: { collectionId?: string }) => view.collectionId ? { ...scope.choices, error: "" } : scope.choices }));
vi.mock("@/lib/library-history", () => ({ collectionMemberRows: () => [], toggleCollectionMember: (ids: string[]) => ids }));
vi.mock("../components/ui", () => ({ Button: "Button", Choice: "Choice", Copy: "Copy", Field: "Field", Loading: "Loading", Notice: "Notice", Section: "Section" }));
const { CollectionSources } = await import("../components/collection-sources");

let renderer: ReactTestRenderer | undefined;
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); });

it("calls what's already on this phone posts, the word the rest of Saved uses (#1029)", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  scope.choices.error = "Couldn’t load more posts.";
  await act(async () => { renderer = create(<CollectionSources collectionId="tips" selected={[]} onChange={() => undefined} />); });
  const notice = renderer!.root.findAll((n) => String(n.type) === "Notice" && n.props.error)[0]!;
  expect([notice.props.children].flat().join("")).toBe("Couldn’t load more posts. Posts already on this device are shown below.");
});

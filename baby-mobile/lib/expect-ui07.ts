// Test helper for UI-07: a tap never moves what's above the thing she's reaching for, and the page never scrolls by itself.
import { act, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { expect, type Mock } from "vitest";

/** How the target is found, before and after: it may be drawn again, so it's looked up each time. */
export type Find = (root: ReactTestInstance) => ReactTestInstance | undefined;

/**
 * Everything drawn before `target`, in reading order, by type. A node that appears or goes above the target is one that
 * could push it down; words changing inside a node that stays (an amount, a label) don't.
 */
export function drawnAbove(root: ReactTestInstance, target: ReactTestInstance, ignore: readonly string[] = [], fixed?: (node: ReactTestInstance) => boolean) {
  const above: string[] = [];
  const walk = (node: ReactTestInstance): boolean => {
    if (node === target) return true;
    if (typeof node.type === "string" && !ignore.includes(node.type))
      above.push(node.type);
    // A box that keeps its size whatever it holds (a fixed-height strip) moves nothing when what's inside it changes.
    if (fixed?.(node) && !node.findAll((inner) => inner === target).length) return false;
    return node.children.some((child) => typeof child !== "string" && walk(child));
  };
  if (!walk(root)) throw new Error("The target isn't in the tree.");
  return above;
}

/**
 * Runs `action` (a tap, a save, a text size change) and expects the same things above `find`'s target as before, and,
 * given a `scrollTo` spy, that nothing scrolled the page. `ignore` names overlays (a Modal) that cover the page without
 * moving it. `fixed` says which box is drawn at a fixed size, whose contents may change without moving anything.
 */
export async function expectNothingAboveMoves(renderer: ReactTestRenderer, find: Find, action: () => unknown,
  { scrollTo, ignore = [], fixed }: { scrollTo?: Mock; ignore?: readonly string[]; fixed?: (node: ReactTestInstance) => boolean } = {}) {
  const before = find(renderer.root);
  if (!before) throw new Error("The target isn't there before the action.");
  const was = drawnAbove(renderer.root, before, ignore, fixed), scrolled = scrollTo?.mock.calls.length ?? 0;
  await act(async () => { await action(); });
  const after = find(renderer.root);
  expect(after, "The target is still there after the action").toBeDefined();
  expect(drawnAbove(renderer.root, after!, ignore, fixed)).toEqual(was);
  if (scrollTo) expect(scrollTo.mock.calls.length, "Nothing scrolled the page").toBe(scrolled);
}

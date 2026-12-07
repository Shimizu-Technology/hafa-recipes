import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const keyboard = vi.hoisted(() => ({
  visible: false,
  listeners: new Map<string, () => void>(),
  dismiss: vi.fn(),
}));
vi.mock("react-native", () => ({
  Keyboard: {
    isVisible: () => keyboard.visible,
    dismiss: keyboard.dismiss,
    addListener: (event: string, listener: () => void) => {
      keyboard.listeners.set(event, listener);
      return { remove: () => keyboard.listeners.delete(event) };
    },
  },
  useWindowDimensions: () => ({ width: 375, height: 667 }),
}));
import { revealOffset, useFailureMessage, useRevealMessage } from "./reveal-message";

describe("revealOffset", () => {
  it("leaves a message alone when it already shows above the home indicator", () => {
    expect(revealOffset(500, 667, 120)).toBeNull();
  });
  it("scrolls only by the overflow, so the button above moves as little as possible", () => {
    expect(revealOffset(700, 667, 120)).toBe(120 + 700 + 48 - 667);
  });
});

/** Mounts the hook with a message whose bottom edge sits at `bottom`, and reports what the page was told to do. */
const scrollTo = vi.fn();
let renderer: ReactTestRenderer | undefined;
function Probe({ message, attempt, bottom }: { message: string | null; attempt?: number; bottom: number }) {
  const reveal = useRevealMessage(message, attempt);
  reveal.messageRef.current = { measureInWindow: (done: (x: number, y: number, width: number, height: number) => void) => done(0, bottom - 40, 300, 40) } as never;
  reveal.scrollRef.current = { scrollTo } as never;
  return null;
}
const mount = (props: { message: string | null; attempt?: number; bottom: number }) =>
  act(() => { renderer = create(createElement(Probe, props)); });
const update = (props: { message: string | null; attempt?: number; bottom: number }) =>
  act(() => { renderer!.update(createElement(Probe, props)); });
const settle = () => act(() => { vi.advanceTimersByTime(1); });

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  keyboard.visible = false;
  keyboard.listeners.clear();
  keyboard.dismiss.mockClear();
  scrollTo.mockClear();
});
afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
  vi.useRealTimers();
});

describe("useRevealMessage", () => {
  it("measures the message and scrolls just far enough to show it", () => {
    mount({ message: "Wrong password", bottom: 700 });
    expect(scrollTo).not.toHaveBeenCalled();
    settle();
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ y: 700 + 48 - 667, animated: true });
    expect(keyboard.dismiss).not.toHaveBeenCalled();
  });

  it("does not scroll a message that already shows, or when there is no message", () => {
    mount({ message: "Wrong password", bottom: 500 });
    settle();
    update({ message: null, bottom: 900 });
    settle();
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("lowers the keyboard first and scrolls only after keyboardDidHide", () => {
    keyboard.visible = true;
    mount({ message: "Wrong password", bottom: 700 });
    expect(keyboard.dismiss).toHaveBeenCalledOnce();
    settle();
    expect(scrollTo).not.toHaveBeenCalled();
    act(() => keyboard.listeners.get("keyboardDidHide")!());
    expect(keyboard.listeners.has("keyboardDidHide")).toBe(false);
    settle();
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ y: 81, animated: true });
  });

  it("drops a pending scroll when the message goes away before the keyboard is down", () => {
    keyboard.visible = true;
    mount({ message: "Wrong password", bottom: 700 });
    update({ message: null, bottom: 700 });
    expect(keyboard.listeners.has("keyboardDidHide")).toBe(false);
    settle();
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("reveals the same message again only when the attempt changes", () => {
    mount({ message: "Passwords do not match.", attempt: 1, bottom: 700 });
    settle();
    update({ message: "Passwords do not match.", attempt: 1, bottom: 700 });
    settle();
    expect(scrollTo).toHaveBeenCalledTimes(1);
    update({ message: "Passwords do not match.", attempt: 2, bottom: 700 });
    settle();
    expect(scrollTo).toHaveBeenCalledTimes(2);
  });
});

describe("useFailureMessage", () => {
  it("counts every failure, even the same text twice, and not a clear", () => {
    let latest: ReturnType<typeof useFailureMessage> | undefined;
    function Holder() { latest = useFailureMessage(); return null; }
    act(() => { renderer = create(createElement(Holder)); });
    expect(latest).toMatchObject({ 0: "", 2: 0 });
    act(() => latest![1]("Passwords do not match."));
    act(() => latest![1]("Passwords do not match."));
    expect(latest).toMatchObject({ 0: "Passwords do not match.", 2: 2 });
    act(() => latest![1](""));
    expect(latest).toMatchObject({ 0: "", 2: 2 });
  });
});

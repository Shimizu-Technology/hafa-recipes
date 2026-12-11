import { describe, expect, it } from "vitest";
import { inTurns } from "./upload-turns";

/** Each item's send waits until it's let go, so a test decides the order they land in. */
function held() {
  const going: string[] = [], started: string[] = [], waits = new Map<string, { land: () => void; fail: (error: unknown) => void }>();
  const send = (item: string) => new Promise<void>((land, fail) => {
    going.push(item);
    started.push(item);
    const done = () => { going.splice(going.indexOf(item), 1); };
    waits.set(item, { land: () => { done(); land(); }, fail: (error) => { done(); fail(error); } });
  });
  return { going, started, send, land: (item: string) => waits.get(item)!.land(), fail: (item: string, error: unknown) => waits.get(item)!.fail(error) };
}
const tick = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
const busy = (error: unknown) => (error as { status?: number }).status === 429;

describe("sending a save's files a few at a time", () => {
  it("starts two at once, in order, and the next as each lands, whichever lands first", async () => {
    const q = held(), all = inTurns(["a", "b", "c", "d"], q.send);
    await tick();
    expect(q.going).toEqual(["a", "b"]);
    q.land("b");
    await tick();
    expect(q.going).toEqual(["a", "c"]);
    q.land("a"); q.land("c");
    await tick();
    expect(q.going).toEqual(["d"]);
    q.land("d");
    await expect(all).resolves.toBeUndefined();
    expect(q.started).toEqual(["a", "b", "c", "d"]);
  });
  it("starts nothing new after a failure, lets the one going finish, then throws the first failure", async () => {
    const q = held(), all = inTurns(["a", "b", "c"], q.send);
    let settled = false;
    void all.catch(() => undefined).finally(() => { settled = true; });
    await tick();
    q.fail("a", Error("offline"));
    await tick();
    expect(q.going).toEqual(["b"]);
    expect(settled).toBe(false);
    q.land("b");
    await expect(all).rejects.toThrow("offline");
    expect(q.started).toEqual(["a", "b"]);
  });
  it("goes one at a time once the API says it takes fewer at once, and sends the refused one again next", async () => {
    const q = held(), all = inTurns(["a", "b", "c"], q.send, { busy });
    await tick();
    q.fail("b", Object.assign(Error("Please wait a moment before trying again."), { status: 429 }));
    await tick();
    expect(q.going).toEqual(["a"]);
    q.land("a");
    await tick();
    expect(q.going).toEqual(["b"]);
    q.land("b");
    await tick();
    expect(q.going).toEqual(["c"]);
    q.land("c");
    await expect(all).resolves.toBeUndefined();
    expect(q.started).toEqual(["a", "b", "b", "c"]);
  });
  it("sends a refused one again when the one beside it landed before the refusal came", async () => {
    const q = held(), all = inTurns(["a", "b"], q.send, { busy });
    await tick();
    q.land("a");
    await tick();
    q.fail("b", Object.assign(Error("Please wait a moment before trying again."), { status: 429 }));
    await tick();
    expect(q.going).toEqual(["b"]);
    q.land("b");
    await expect(all).resolves.toBeUndefined();
    expect(q.started).toEqual(["a", "b", "b"]);
  });
  it("takes a refusal on its own as a failure once it's one at a time", async () => {
    const q = held(), all = inTurns(["a", "b", "c"], q.send, { busy });
    await tick();
    q.fail("b", Object.assign(Error("Please wait a moment before trying again."), { status: 429 }));
    q.land("a");
    await tick();
    expect(q.going).toEqual(["b"]);
    q.fail("b", Object.assign(Error("Please wait a moment before trying again."), { status: 429 }));
    await expect(all).rejects.toThrow("Please wait");
    expect(q.started).toEqual(["a", "b", "b"]);
  });
  it("takes a refusal with nothing else going as a failure, as before", async () => {
    const q = held(), all = inTurns(["a"], q.send, { busy });
    await tick();
    q.fail("a", Object.assign(Error("Please wait a moment before trying again."), { status: 429 }));
    await expect(all).rejects.toThrow("Please wait");
  });
  it("finishes at once with nothing to send", async () => {
    await expect(inTurns([], async () => { throw Error("never"); })).resolves.toBeUndefined();
  });
});

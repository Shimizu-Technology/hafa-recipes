import { describe, expect, it, vi } from "vitest";
import { ApiError, askTooLargeMessage, createBabyApi, retryAfterSeconds, type DictationSender } from "./api";

const take = { name: "part-3F2B0D6E-1C1A-4C47-9D5B-0A6F2A3C9E10.m4a", requestId: "3f2b0d6e-1c1a-4c47-9d5b-0a6f2a3c9e10" };
const options = () => ({ progress: vi.fn(), signal: new AbortController().signal, timeoutMs: 120000 });
function setup(replies: ({ status: number; body: unknown; headers?: Record<string, string> } | Error)[], token: () => Promise<string | null> = async () => "token") {
  const send = vi.fn<DictationSender>(async () => {
    const next = replies.shift()!;
    if (next instanceof Error) throw next;
    return { status: next.status, body: typeof next.body === "string" ? next.body : JSON.stringify(next.body), headers: next.headers };
  });
  const getToken = vi.fn(token), api = createBabyApi("https://service.example/", getToken, () => true, vi.fn());
  return { api, send, getToken };
}

describe("POST /dictation", () => {
  it("sends the file and request ID with her sign-in, and answers with the full words", async () => {
    const { api, send } = setup([{ status: 200, body: { request_id: take.requestId, text: "All of it, never cut." } }]);
    const progress = vi.fn();
    await expect(api.dictate(take, send, { ...options(), progress })).resolves.toEqual({ text: "All of it, never cut." });
    const [url, name, form, sentProgress, , timeout] = send.mock.calls[0];
    expect(url).toBe("https://service.example/api/v1/baby/dictation");
    expect(name).toBe(take.name);
    expect(form.parameters).toEqual({ request_id: take.requestId });
    expect(form.headers.Authorization).toBe("Bearer token");
    expect(form.headers["X-Baby-Client"]).toBeDefined();
    expect(sentProgress).toBe(progress);
    expect(timeout).toBe(120000);
  });
  it("refuses an answer for another request", async () => {
    const { api, send } = setup([{ status: 200, body: { request_id: "other", text: "not hers" } }]);
    await expect(api.dictate(take, send, options())).rejects.toMatchObject({ status: 502 });
  });
  it("tries once more with a fresh token after a 401", async () => {
    const { api, send, getToken } = setup([{ status: 401, body: {} }, { status: 200, body: { request_id: take.requestId, text: "ok" } }]);
    await expect(api.dictate(take, send, options())).resolves.toEqual({ text: "ok" });
    expect(getToken).toHaveBeenLastCalledWith({ skipCache: true });
  });
  it("j: a fresh token that works after a 401 says she's signed in, even when another request was refused meanwhile", async () => {
    const signIn = vi.fn(), api = createBabyApi("https://service.example/", async () => "token", () => true, vi.fn(), undefined, signIn);
    const other = vi.fn<DictationSender>(async () => ({ status: 401, body: "{}" }));
    let first = true;
    const send = vi.fn<DictationSender>(async () => {
      if (!first) return { status: 200, body: JSON.stringify({ request_id: take.requestId, text: "ok" }) };
      first = false;
      // Another part, refused twice while this one waited: sign-in is asked for.
      await api.dictate({ ...take, requestId: "other" }, other, options()).catch(() => undefined);
      return { status: 401, body: "{}" };
    });
    await expect(api.dictate(take, send, options())).resolves.toEqual({ text: "ok" });
    expect(signIn).toHaveBeenNthCalledWith(1, true);
    expect(signIn).toHaveBeenLastCalledWith(false);
  });
  it.each([
    [403, { detail: { code: "ai_consent_required" } }, "ai_consent_required"],
    [503, { detail: { code: "dictation_unavailable" } }, "dictation_unavailable"],
    [413, { code: "dictation_too_long" }, "dictation_too_long"],
    [422, { detail: "dictation_no_speech" }, "dictation_no_speech"],
    [422, { detail: { code: "dictation_unreadable" } }, "dictation_unreadable"],
    [429, { detail: { code: "baby_ai_daily_limit" } }, "baby_ai_daily_limit"],
    [500, { detail: { code: "something_internal", message: "provider said private things" } }, undefined],
    [502, "<html>gateway</html>", undefined],
  ])("reads %i %o by its code only", async (status, body, code) => {
    const { api, send } = setup([{ status, body }]);
    const failure = await api.dictate(take, send, options()).catch((error) => error);
    expect(failure).toBeInstanceOf(ApiError);
    expect(failure).toMatchObject({ status, code });
    expect(failure.message).not.toMatch(/private|gateway/);
  });
  it("no connection and running out of time are told apart", async () => {
    const timeout = Object.assign(new Error("timed out"), { name: "TimeoutError" });
    const a = setup([new TypeError("Network request failed")]), b = setup([timeout]);
    await expect(a.api.dictate(take, a.send, options())).rejects.toMatchObject({ status: 0, code: undefined });
    await expect(b.api.dictate(take, b.send, options())).rejects.toMatchObject({ status: 0, code: "dictation_timeout" });
  });
  it("signed out: nothing is sent", async () => {
    const { api, send } = setup([], async () => null);
    await expect(api.dictate(take, send, options())).rejects.toMatchObject({ status: 401 });
    expect(send).not.toHaveBeenCalled();
  });
});

describe("a busy server and Ask's own size guard", () => {
  it("hands RATE_LIMITED back with how long to wait", async () => {
    const { api, send } = setup([{ status: 429, body: { detail: { code: "RATE_LIMITED", message: "Dictation is busy." } }, headers: { "retry-after": "5" } }]);
    await expect(api.dictate(take, send, options())).rejects.toMatchObject({ status: 429, code: "RATE_LIMITED", detail: { retryAfter: 5 } });
  });
  it("reads Retry-After in any case, within 1 to 30 seconds", () => {
    expect(retryAfterSeconds({ "Retry-After": "2" })).toBe(2);
    expect(retryAfterSeconds({ "retry-after": "600" })).toBe(30);
    expect(retryAfterSeconds({})).toBe(5);
    expect(retryAfterSeconds({ "Retry-After": "soon" })).toBe(5);
  });
  it("a question over Ask's request guard is said plainly and keeps her words", async () => {
    const transport = vi.fn<typeof fetch>(async () => Response.json({ detail: "Request body too large" }, { status: 413 }));
    const api = createBabyApi("https://service.example", async () => "token", () => true, transport);
    await expect(api.chat({ scope: "all", record_id: undefined, child_id: null, request_id: "r", message: "👶".repeat(10) } as never, 1))
      .rejects.toMatchObject({ status: 413, message: askTooLargeMessage });
    expect(askTooLargeMessage).toMatch(/kept here/);
  });
});

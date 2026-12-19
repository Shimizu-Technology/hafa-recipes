import { describe, it, expect, vi } from "vitest";
import { sourceRefusalMessages } from "./import-status";
import { ApiError, ContactsChanged, createBabyApi } from "./api";
import { ASK_ACTIONS_WORDING, optimisticRecord } from "./models";
const row = optimisticRecord({
  id: "record",
  kind: "journal",
  title: "Note",
  body: "Private",
  child_id: null,
  occurred_at: "2026-10-20T00:00:00Z",
  data: {},
});
describe("Baby wire boundaries", () => {
  it("preserves a live timer on finished-feed creates and surfaces a conflict without an unguarded retry", async () => {
    const transport = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ detail: { code: "feed_running" } }, { status: 409 })),
      api = createBabyApi("https://service.example", async () => "token", () => true, transport);
    await expect(api.save({ ...row, revision: undefined, kind: "feeding", data: { method: "breast", side: "both" },
      preserve_running_feed: true }, 1)).rejects.toMatchObject({ status: 409, code: "feed_running", message: expect.stringContaining("A feed is running") });
    expect(transport).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(transport.mock.calls[0][1]?.body)).preserve_running_feed).toBe(true);
  });
  it("sends all of an event's data on an edit, because PATCH replaces it", async () => {
    const transport = vi.fn<typeof fetch>().mockImplementation(async () => Response.json(row)),
      api = createBabyApi("https://service.example", async () => "token", () => true, transport),
      data = { timezone: "Pacific/Guam", recurrence: { frequency: "weekly" as const }, reminder_minutes: [60], exceptions: [{ original_start: "2026-11-16T00:00:00Z", cancelled: true }] };
    await api.save({ id: "e", kind: "event", title: "Class", body: "", child_id: null, occurred_at: "2026-11-02T00:00:00Z", data, revision: 3 }, 1);
    expect(transport.mock.calls[0][1]?.method).toBe("PATCH");
    expect(JSON.parse(String(transport.mock.calls[0][1]?.body)).data).toEqual(data);
  });
  it("tells her plainly when she has too many repeating events", async () => {
    const transport = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ detail: "You can keep up to 200 repeating events" }, { status: 422 })),
      api = createBabyApi("https://service.example", async () => "token", () => true, transport);
    await expect(api.save({ id: "e", kind: "event", title: "Class", body: "", child_id: null, occurred_at: "2026-11-02T00:00:00Z", data: {} }, 1))
      .rejects.toThrow("You can keep up to 200 repeating events. Delete one you no longer need, or save this one without repeating.");
  });
  it("takes the server's time only from a records answer's body, never from its Date header", async () => {
    const transport = vi.fn<typeof fetch>()
        .mockImplementationOnce(async () => Response.json({ items: [], total: 0, has_more: false, server_now: "2026-12-20T14:00:07.123456+00:00" }))
        // An older API: a Date header (which a web build can't even read) and nothing in the body.
        .mockImplementationOnce(async () => Response.json({ items: [], total: 0, has_more: false }, { headers: { Date: "Sun, 20 Dec 2026 14:00:07 GMT" } })),
      api = createBabyApi("https://service.example", async () => "token", () => true, transport);
    expect((await api.records({ kinds: ["feeding"] })).server_now).toBe("2026-12-20T14:00:07.123456+00:00");
    expect((await api.records({ kinds: ["feeding"] })).server_now).toBeUndefined();
  });
  it("reads occurrences by calendar day, for one baby or everyone", async () => {
    const transport = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ items: [], complete: true })),
      api = createBabyApi("https://service.example", async () => "token", () => true, transport);
    await api.events("2026-12-01", "2026-12-31", "baby");
    await api.events("2026-12-01", "2026-12-31", null);
    expect(transport.mock.calls.map(([url]) => String(url).split("/baby")[1])).toEqual(["/events?from=2026-12-01&to=2026-12-31&child_id=baby", "/events?from=2026-12-01&to=2026-12-31"]);
  });
  it("asks for this build's join notice and accepts the version the preview showed", async () => {
    const transport = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({})),
      api = createBabyApi("https://service.example", async () => "token", () => true, transport);
    await api.previewInvite("hfbi_v1.code");
    await api.acceptInvite("hfbi_v1.code", 2, 1);
    expect(transport.mock.calls.map(([url]) => String(url).split("/baby")[1])).toEqual(["/family/invites/preview?disclosure_version=3", "/family/invites/accept"]);
    expect(JSON.parse(String(transport.mock.calls[0][1]?.body))).toEqual({ code: "hfbi_v1.code" });
    expect(JSON.parse(String(transport.mock.calls[1][1]?.body))).toEqual({ code: "hfbi_v1.code", disclosure_version: 2 });
  });
  it("says the version it shows in the query when creating, so an API from before 3 still takes the body", async () => {
    const transport = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({})),
      api = createBabyApi("https://service.example", async () => "token", () => true, transport);
    await api.createInvite("parent", true, 1);
    expect(String(transport.mock.calls[0][0]).split("/baby")[1]).toBe("/family/invites?disclosure_version=3");
    expect(JSON.parse(String(transport.mock.calls[0][1]?.body))).toEqual({ role: "parent", publish_shared: true });
  });
  it("sends a split as one request, with only what the new event is", async () => {
    const transport = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ series: null, event: {} })),
      api = createBabyApi("https://service.example", async () => "token", () => true, transport);
    const event = { id: "n", kind: "event" as const, title: "New", body: "", child_id: null, occurred_at: "2026-11-16T00:00:00Z", data: { timezone: "Pacific/Guam" }, revision: undefined };
    await api.splitEvent("class", { revision: 4, from_start: "2026-11-16T00:00:00Z", event }, 1);
    const [url, init] = transport.mock.calls[0];
    expect(String(url)).toMatch(/\/events\/class\/split$/);
    expect(init!.method).toBe("POST");
    expect(JSON.parse(String(init!.body))).toEqual({ revision: 4, from_start: "2026-11-16T00:00:00Z", event: { id: "n", kind: "event", title: "New", body: "", child_id: null, occurred_at: "2026-11-16T00:00:00Z", data: { timezone: "Pacific/Guam" } } });
    expect((init!.headers as Record<string, string>)["X-Baby-Generation"]).toBe("1");
  });
  it("uses the shared account routes registered by the existing Håfa API", async () => {
    const transport = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ id: "owner" }));
    const api = createBabyApi(
      "https://service.example",
      async () => "token",
      () => true,
      transport
    );
    await api.identity();
    await api.deleteAccount();
    expect(transport.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
      ["https://service.example/api/users/me/identity", "GET"],
      ["https://service.example/api/users/me", "DELETE"],
    ]);
  });
  it("sends generation and revision while retaining the caller durable record ID", async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json(row));
    const api = createBabyApi(
      "https://service.example",
      async () => "token",
      () => true,
      transport
    );
    await api.save({ ...row, revision: 3 }, 7);
    expect(transport).toHaveBeenCalledWith(
      "https://service.example/api/v1/baby/records/record",
      expect.objectContaining({
        method: "PATCH",
        headers: expect.objectContaining({ "X-Baby-Generation": "7", Authorization: "Bearer token" }),
        body: expect.stringContaining('"revision":3'),
      })
    );
  });
  it("creates a new child with its durable ID rather than patching it", async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ id: "child" }));
    await createBabyApi(
      "https://service.example",
      async () => "token",
      () => true,
      transport
    ).child({ id: "child", name: "Baby" }, 1);
    expect(transport.mock.calls[0][0]).toBe("https://service.example/api/v1/baby/children");
    expect(transport.mock.calls[0][1]?.method).toBe("POST");
  });
  it("reads a family's babies for that family alone, and sends the reviewed list only with a new baby (#1204)", async () => {
    const transport = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ id: "child" })),
      api = createBabyApi("https://service.example", async () => "token", () => true, transport),
      proof = "a".repeat(64);
    await api.childRoster("family");
    await api.child({ id: "child", name: "Baby" }, { generation: 5, space_id: "family" }, proof);
    await api.child({ id: "child", name: "Baby", revision: 2 }, 1, proof);
    expect(transport.mock.calls[0][0]).toBe("https://service.example/api/v1/baby/children/roster");
    expect(transport.mock.calls[0][1]).toMatchObject({ method: "GET", headers: expect.objectContaining({ "X-Baby-Space": "family" }) });
    expect(transport.mock.calls[0][1]?.body).toBeUndefined();
    expect(JSON.parse(String(transport.mock.calls[1][1]?.body))).toEqual({ id: "child", name: "Baby", roster: proof });
    expect(JSON.parse(String(transport.mock.calls[2][1]?.body))).toEqual({ name: "Baby", revision: 2 });
  });
  it("names a family list that changed, and only on a new baby's save", async () => {
    const refuse = (code: string) => vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ detail: { code, message: "server words" } }, { status: 409 })),
      api = (transport: typeof fetch) => createBabyApi("https://service.example", async () => "token", () => true, transport);
    for (const code of ["roster_changed", "roster_review_required"])
      await expect(api(refuse(code)).child({ id: "child", name: "Baby" }, 1)).rejects.toMatchObject({ status: 409, code });
    await expect(api(refuse("roster_changed")).child({ id: "child", name: "Baby", revision: 2 }, 1)).rejects.toMatchObject({ status: 409, code: undefined });
    await expect(api(refuse("roster_changed")).save(row, 1)).rejects.toMatchObject({ status: 409, code: undefined });
  });
  it("only clears a sign-in refusal for a request begun after it", async () => {
    let finish!: (value: typeof row) => void;
    const body = new Promise<typeof row>(resolve => { finish = resolve; });
    const older = Response.json(row);
    const decoding = vi.spyOn(older, "json").mockReturnValue(body);
    const transport = vi.fn<typeof fetch>().mockResolvedValueOnce(older)
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(Response.json(row));
    const required = vi.fn();
    const api = createBabyApi("https://service.example", async () => "token", () => true, transport, undefined, required);
    const pending = api.record("record");
    await vi.waitFor(() => expect(decoding).toHaveBeenCalledOnce());
    await expect(api.record("record")).rejects.toMatchObject({ status: 401 });
    finish(row);
    await pending;
    expect(required.mock.calls).toEqual([[true]]);
    await api.record("record");
    expect(required.mock.calls).toEqual([[true], [false]]);
  });
  it("fences account changes while obtaining a token", async () => {
    let current = true;
    const transport = vi.fn<typeof fetch>();
    const api = createBabyApi(
      "https://service.example",
      async () => {
        current = false;
        return "token";
      },
      () => current,
      transport
    );
    await expect(api.save(row, 1)).rejects.toMatchObject({ status: 409 });
    expect(transport).not.toHaveBeenCalled();
  });
  it("treats a thrown token-fetch error as retryable and keeps SDK details private", async () => {
    const transport = vi.fn<typeof fetch>();
    const signInRequired = vi.fn();
    const api = createBabyApi("https://service.example", async () => { throw Error("private SDK detail"); },
      () => true, transport, undefined, signInRequired);
    await expect(api.save(row, 1)).rejects.toMatchObject({ status: 0, message: expect.stringContaining("offline") });
    expect(signInRequired).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
  });
  it("retains the account fence when token refresh rejects after an account change", async () => {
    let current = true;
    const transport = vi.fn<typeof fetch>();
    const api = createBabyApi("https://service.example", async () => { current = false; throw Error("SDK detail"); },
      () => current, transport);
    await expect(api.save(row, 1)).rejects.toMatchObject({ status: 409 });
    expect(transport).not.toHaveBeenCalled();
  });
  it("retries a 401 with a fresh bearer and the same fenced write", async () => {
    const getToken = vi.fn().mockResolvedValueOnce("cached").mockResolvedValueOnce("fresh");
    const transport = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const signInRequired = vi.fn();
    const api = createBabyApi("https://service.example", getToken, () => true, transport, undefined, signInRequired);
    await api.request("/records", "POST", { id: row.id }, 1, "queued-change");
    expect(getToken.mock.calls).toEqual([[undefined], [{ skipCache: true }]]);
    const [[firstUrl, first], [secondUrl, second]] = transport.mock.calls;
    expect(secondUrl).toBe(firstUrl);
    expect(second).toMatchObject({
      method: first?.method,
      body: first?.body,
      headers: { ...first?.headers, Authorization: "Bearer fresh" },
    });
    expect(signInRequired.mock.calls).toEqual([[false]]);
  });
  it("keeps a failed fresh-token lookup after a 401 in the normal retry state", async () => {
    const getToken = vi.fn().mockResolvedValueOnce("cached").mockRejectedValueOnce(new TypeError("Network request failed"));
    const transport = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null, { status: 401 }));
    const signInRequired = vi.fn();
    const api = createBabyApi("https://service.example", getToken, () => true, transport, undefined, signInRequired);
    await expect(api.save(row, 1)).rejects.toMatchObject({ status: 0 });
    expect(transport).toHaveBeenCalledOnce();
    expect(signInRequired).not.toHaveBeenCalled();
  });
  it("asks her to sign in again when Clerk refuses the session, rather than calling it offline", async () => {
    const refused = Object.assign(new Error("Session refused"), { clerkError: true, status: 401 });
    const getToken = vi.fn().mockRejectedValue(refused);
    const transport = vi.fn<typeof fetch>();
    const signInRequired = vi.fn();
    const api = createBabyApi("https://service.example", getToken, () => true, transport, undefined, signInRequired);
    await expect(api.save(row, 1)).rejects.toMatchObject({ status: 401 });
    expect(transport).not.toHaveBeenCalled();
    expect(signInRequired.mock.calls).toEqual([[true]]);
  });
  it("keeps a Clerk error that isn't a refusal in the offline retry state", async () => {
    const getToken = vi.fn().mockRejectedValue(Object.assign(new Error("Too many requests"), { clerkError: true, status: 429 }));
    const signInRequired = vi.fn();
    const api = createBabyApi("https://service.example", getToken, () => true, vi.fn<typeof fetch>(), undefined, signInRequired);
    await expect(api.save(row, 1)).rejects.toMatchObject({ status: 0 });
    expect(signInRequired).not.toHaveBeenCalled();
  });
  it("fences account changes while a response is in flight", async () => {
    let current = true;
    const transport = vi.fn<typeof fetch>().mockImplementation(async () => {
      current = false;
      return Response.json(row);
    });
    const api = createBabyApi(
      "https://service.example",
      async () => "token",
      () => current,
      transport
    );
    await expect(api.record("record")).rejects.toMatchObject({ status: 409 });
  });
  it("uses safe error text rather than disclosing server response content", async () => {
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ detail: "database private content" }, { status: 409 }));
    const api = createBabyApi(
      "https://service.example",
      async () => "token",
      () => true,
      transport
    );
    await expect(api.save(row, 1)).rejects.toThrow("local version is safe");
  });
  it("keeps automatic picks pending on servers without replay protection", async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      detail: [{ type: "extra_forbidden", loc: ["body", "automatic"] }],
    }, { status: 422 }));
    const api = createBabyApi("https://service.example", async () => "token", () => true, transport);
    await expect(api.todayPhotos({ id: "baby" }, { add: ["a"], automatic: ["a"], remove: [] }, 1))
      .rejects.toMatchObject({ status: 409, local: true });
  });
  it("requires the expanded handler even for a one-photo removal after rollback", async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      detail: [{ type: "extra_forbidden", loc: ["body", "after"] }],
    }, { status: 422 }));
    const api = createBabyApi("https://service.example", async () => "token", () => true, transport);
    await expect(api.todayPhotos({ id: "baby" }, { add: [], remove: ["first"] }, 1))
      .rejects.toMatchObject({ status: 409, local: true });
    expect(transport).toHaveBeenCalledOnce();
    expect(JSON.parse(String(transport.mock.calls[0][1]?.body))).toEqual({ add: [], remove: ["first"], after: null });
  });
  it("refreshes Today through GET without initializing any other baby’s list", async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ active: true, generation: 2, children: [] }));
    const api = createBabyApi("https://service.example", async () => "token", () => true, transport);
    await api.readBootstrap();
    expect(transport.mock.calls[0][0]).toBe("https://service.example/api/v1/baby/bootstrap");
    expect(transport.mock.calls[0][1]?.method).toBe("GET");
  });
  it("does not silently reactivate a tombstoned account", async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ active: false, generation: 2 }));
    const api = createBabyApi(
      "https://service.example",
      async () => "token",
      () => true,
      transport
    );
    await api.bootstrap();
    expect(transport).toHaveBeenCalledTimes(1);
    expect(transport.mock.calls[0][0]).toBe("https://service.example/api/v1/baby/bootstrap");
  });
});

describe("generation response leases", () => {
  it("rejects a held record read after product deletion begins", async () => {
    let release!: (value: Response) => void;
    const held = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const api = createBabyApi(
      "https://service.example",
      async () => "token",
      () => true,
      async (path) => (path.includes("/records/") ? held : Response.json({ generation: 1, active: true }))
    );
    await api.bootstrap();
    const reading = api.record("old-record");
    await Promise.resolve();
    await api.erase(1);
    release(Response.json(row));
    await expect(reading).rejects.toMatchObject({ status: 410, local: true });
  });
  it("fences pending list responses when bootstrap discovers a newer generation", async () => {
    let generation = 1,
      release!: (value: Response) => void;
    const held = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const api = createBabyApi(
      "https://service.example",
      async () => "token",
      () => true,
      async (path) => (path.includes("/records?") ? held : Response.json({ generation, active: true }))
    );
    await api.bootstrap();
    const reading = api.records();
    await Promise.resolve();
    generation = 2;
    await api.bootstrap();
    release(Response.json({ items: [row], total: 1, has_more: false }));
    await expect(reading).rejects.toMatchObject({ status: 410, local: true });
  });
  it("retires an already-returned response lease before its queued device commit", async () => {
    const api = createBabyApi(
      "https://service.example",
      async () => "token",
      () => true,
      async () => Response.json({ generation: 1, active: true })
    );
    await api.bootstrap();
    const lease = api.lease();
    await api.erase(1);
    expect(() => api.assertLease(lease)).toThrow("earlier Baby space");
  });
});

it("retries a private file with its original durable upload identity", async () => {
  const transport = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ id: "file" }));
  const api = createBabyApi(
    "https://service.example",
    async () => "token",
    () => true,
    transport
  );
  const body = new FormData();
  await api.upload(body, 4, "same-file-id");
  await api.upload(body, 4, "same-file-id");
  for (const [, init] of transport.mock.calls)
    expect(init?.headers).toEqual(
      expect.objectContaining({ "Idempotency-Key": "same-file-id", "X-Baby-Generation": "4" })
    );
});


it("serializes kind groups as repeated query values and preserves false and zero", async () => {
  const transport = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({items: [], total: 0, has_more: false}));
  const api = createBabyApi("https://service.example", async () => "token", () => true, transport);
  await api.records({kinds: ["journal", "question", "feeding"], include_general: false, offset: 0,
    child_id: "child & one", q: "hospital & bag", limit: 30});
  const query = new URL(String(transport.mock.calls[0][0])).searchParams;
  expect(query.getAll("kinds")).toEqual(["journal", "question", "feeding"]);
  expect(query.get("include_general")).toBe("false");
  expect(query.get("offset")).toBe("0");
  expect(query.get("child_id")).toBe("child & one");
  expect(query.get("q")).toBe("hospital & bag");
  expect(query.has("kind")).toBe(false);
  await api.search("old question", "source", "child", {include_general: true});
  expect(new URL(String(transport.mock.calls[1][0])).searchParams.get("include_general")).toBe("true");
});


describe("daily AI limit privacy boundary", () => {
  it("maps only the allowlisted Baby code to clear daily-limit copy", async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      detail: { code: "baby_ai_daily_limit", message: "private provider response must not appear" },
    }, { status: 429 }));
    const api = createBabyApi("https://service.example", async () => "token", () => true, transport);
    await expect(api.chat({ request_id: "question", message: "Saved?", scope: "all" }, 1))
      .rejects.toMatchObject({ status: 429, message: "Daily AI limit reached. Your originals and available text are saved. Try again later." });
  });
  it.each([
    { detail: "private response" },
    { detail: { code: "other_limit", message: "private response" } },
    { detail: { code: "workouts_ai_budget_exceeded" } },
  ])("keeps unrelated 429 details private", async (body) => {
    const api = createBabyApi("https://service.example", async () => "token", () => true,
      async () => Response.json(body, { status: 429 }));
    await expect(api.records()).rejects.toMatchObject({ status: 429, message: "Please wait a moment before trying again." });
  });
  it("surfaces an older server’s ambiguous upload allowance for manual recovery", async () => {
    const api = createBabyApi("https://service.example", async () => "token", () => true,
      async () => Response.json({ detail: "Private file allowance reached; remove unused attachments" }, { status: 429 }));
    await expect(api.upload(new FormData(), 1, "photo")).rejects.toMatchObject({
      code: "baby_storage_full", message: "Upload limit reached. Check available storage or retry tomorrow." });
  });
  it("recognizes the daily attachment limit separately from concurrent uploads", async () => {
    const api = createBabyApi("https://service.example", async () => "token", () => true,
      async () => Response.json({ detail: "Daily file allowance reached" }, { status: 429 }));
    await expect(api.upload(new FormData(), 1, "photo")).rejects.toMatchObject({ code: "baby_daily_files" });
  });
  it("distinguishes storage from temporary upload limits without echoing server text", async () => {
    const api = createBabyApi("https://service.example", async () => "token", () => true,
      async () => Response.json({ detail: { code: "baby_storage_full", message: "private" } }, { status: 429 }));
    await expect(api.upload(new FormData(), 1, "photo")).rejects.toMatchObject({
      code: "baby_storage_full", message: "Baby file storage is full. Free up space, then retry this upload." });
  });
  it("keeps malformed 429 bodies private", async () => {
    const api = createBabyApi("https://service.example", async () => "token", () => true,
      async () => new Response("not JSON", { status: 429 }));
    await expect(api.records()).rejects.toMatchObject({ status: 429, message: "Please wait a moment before trying again." });
  });

  it.each([
    ["Birth day photos can’t go on Today. Choose another photo", "Birth day photos can’t go on Today. Choose another photo."],
    ["Add the birth date to see what is relevant now", "Add the birth date to see what is relevant now."],
    ["Choose which child to show timing for", "Choose which child to show timing for."],
    ["private provider detail", "Some details need review. Check your entries and try again."],
    [{ msg: "Add the birth date to see what is relevant now" }, "Some details need review. Check your entries and try again."],
  ])("shows only the server's fixed 422 messages (%s)", async (detail, message) => {
    const api = createBabyApi("https://service.example", async () => "token", () => true,
      async () => Response.json({ detail }, { status: 422 }));
    await expect(api.records({ timing: "now" })).rejects.toMatchObject({ status: 422, message });
  });
  it("keeps malformed 422 bodies private", async () => {
    const api = createBabyApi("https://service.example", async () => "token", () => true,
      async () => new Response("not JSON", { status: 422 }));
    await expect(api.records()).rejects.toMatchObject({ status: 422, message: "Some details need review. Check your entries and try again." });
  });
});


describe("optional saved source links", () => {
  it("repairs an existing durable photo-share create with a blank URL without mutating the queued record", async () => {
    const transport = vi.fn<typeof fetch>().mockImplementation(async () => Response.json(row));
    const api = createBabyApi("https://service.example", async () => "token", () => true, transport);
    const queued = { ...row, kind: "source" as const, revision: undefined,
      data: { url: "", attachment_ids: ["first-photo", "second-photo"], status: "saved" } };
    await api.save(queued, 7);
    const [url, init] = transport.mock.calls[0];
    expect(url).toBe("https://service.example/api/v1/baby/records");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toMatchObject({ id: row.id, kind: "source",
      data: { url: null, attachment_ids: ["first-photo", "second-photo"], status: "saved" } });
    expect(init?.headers).toMatchObject({ "X-Baby-Generation": "7" });
    expect(queued.data.url).toBe("");
  });
  it("sends an explicit null on PATCH to clear a whitespace-only source URL", async () => {
    const transport = vi.fn<typeof fetch>().mockImplementation(async () => Response.json(row));
    const api = createBabyApi("https://service.example", async () => "token", () => true, transport);
    await api.save({ ...row, kind: "source", revision: 3, data: { url: " \n\t ", topics: ["Hospital bag"] } }, 7);
    const [url, init] = transport.mock.calls[0];
    expect(url).toBe("https://service.example/api/v1/baby/records/record");
    expect(init?.method).toBe("PATCH");
    expect(JSON.parse(String(init?.body))).toEqual({ title: row.title, body: row.body, child_id: null,
      occurred_at: row.occurred_at, revision: 3, data: { url: null, topics: ["Hospital bag"] } });
  });
  it("preserves nonblank source URLs exactly, other record kinds and omitted optional URLs", async () => {
    const transport = vi.fn<typeof fetch>().mockImplementation(async () => Response.json(row));
    const api = createBabyApi("https://service.example", async () => "token", () => true, transport);
    const url = "https://example.test/baby?name=Hospital%20bag#packing";
    await api.save({ ...row, kind: "source", data: { url: `  ${url} \n`, topics: ["Prep"] } }, 7);
    await api.save({ ...row, kind: "source", revision: 3, data: { url: `  ${url} \n`, topics: ["Prep"] } }, 7);
    const journalData = { url: "  keep unchanged  ", provenance: "caregiver_observation" as const };
    await api.save({ ...row, data: journalData }, 7);
    await api.save({ ...row, kind: "source", data: { attachment_ids: ["photo"] } }, 7);
    const bodies = transport.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
    expect(bodies[0].data).toEqual({ url: `  ${url} \n`, topics: ["Prep"] });
    expect(bodies[1].data).toEqual(bodies[0].data);
    expect(bodies[2].data).toEqual(journalData);
    expect(bodies[3].data).toEqual({ attachment_ids: ["photo"] });
  });
  it("replays the original accepted create payload after a lost acknowledgement without a URL-induced conflict", async () => {
    // This is the body accepted by the old client before the response was lost.
    // The durable outbox survives the update; the server rejects changed replays.
    const queued = { id: "0f6ca0c9-25b5-4c75-a908-e9471409da31", kind: "source" as const,
      title: "Feeding tips", body: "", child_id: null, occurred_at: row.occurred_at,
      data: { url: "  https://example.test/baby?topic=feeding  ", topics: ["Feeding"] } };
    const originalBody = JSON.stringify(queued);
    const transport = vi.fn<typeof fetch>().mockImplementation(async (_url, init) =>
      String(init?.body) === originalBody
        ? Response.json({ ...queued, revision: 1 })
        : Response.json({ detail: "changed replay" }, { status: 409 }));
    const api = createBabyApi("https://service.example", async () => "token", () => true, transport);
    await expect(api.save(queued, 7)).resolves.toMatchObject({ id: queued.id, revision: 1 });
    await expect(api.save(queued, 7)).resolves.toMatchObject({ id: queued.id, revision: 1 });
    expect(transport.mock.calls.map(([, init]) => init?.body)).toEqual([originalBody, originalBody]);
  });

});

it("sends collection/topic membership filters with paginated records and search", async () => {
  const transport = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ items: [], total: 0, has_more: false }));
  const api = createBabyApi("https://service.example", async () => "token", () => true, transport);
  const filters = { collection_id: "collection", topic: "Hospital & bag", offset: 30, limit: 30, include_general: true };
  await api.records({ kind: "source", child_id: "child", q: "packing", ...filters });
  await api.search("packing", "source", "child", filters);
  for (const [url] of transport.mock.calls) {
    const query = new URL(String(url)).searchParams;
    expect(Object.fromEntries(query)).toMatchObject({ kind: "source", collection_id: "collection", topic: "Hospital & bag",
      child_id: "child", q: "packing", offset: "30", limit: "30", include_general: "true" });
  }
});

it("uses the explicit shared signup provisioner without a Baby generation header", async () => {
  const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ status: "created", app_user_id: "app_owner" }));
  const api = createBabyApi("https://service.example", async () => "verified-token", () => true, transport);
  await api.onboard("cmi_" + "a".repeat(64));
  const [url, init] = transport.mock.calls[0];
  expect(url).toBe("https://service.example/api/auth/clerk-transition/onboard");
  expect(init?.method).toBe("POST");
  expect(JSON.parse(init?.body as string)).toEqual({ installation_id: "cmi_" + "a".repeat(64), intent: "create_account" });
  expect(init?.headers).toEqual({ Authorization: "Bearer verified-token", "Content-Type": "application/json", "X-Baby-Client": "2" });
});

it("distinguishes server upload failure from offline without reflecting private details", async () => {
  const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ detail: "private database error" }, { status: 500 }));
  const api = createBabyApi("https://service.example", async () => "token", () => true, transport);
  await expect(api.upload(new FormData(), 1, "photo")).rejects.toMatchObject({ status: 500, message: expect.stringContaining("could not upload this attachment") });
  transport.mockRejectedValueOnce(new TypeError("Network request failed"));
  await expect(api.save(row, 1)).rejects.toMatchObject({ status: 0, message: expect.stringContaining("offline") });
});

it("sends client 2 until bootstrap says the family stack is on", async () => {
  const { babyClient, createBabyApi: create } = await import("./api");
  const seen: Record<string, string>[] = [];
  const api = create("https://api.test", async () => "token", () => true, async (_url, init) => {
    seen.push(init!.headers as Record<string, string>);
    return new Response(JSON.stringify({ items: [], total: 0, has_more: false }), { status: 200 });
  });
  await api.records({});
  expect(babyClient).toBe(2);
  expect(seen[0]["X-Baby-Client"]).toBe("2");
  // Client 2 stays in the personal space, so it never names one.
  expect(seen[0]["X-Baby-Space"]).toBeUndefined();
});

describe("feed actions on the wire", () => {
  function capture() {
    const calls: { url: string; method?: string; body?: any }[] = [];
    const api = createBabyApi("https://api.test", async () => "token", () => true, async (url, init) => {
      calls.push({ url, method: init?.method, body: JSON.parse(String(init?.body ?? "null")) });
      return new Response(JSON.stringify({}), { status: 200 });
    });
    return { api, calls };
  }
  it("posts the contract's body, with the action's id as its idempotency", async () => {
    const { api, calls } = capture();
    await api.feedAction("feed", { id: "act", action: "switch", at: "2026-11-04T12:00:00Z", side: "right" }, 2);
    expect(calls[0]).toMatchObject({ url: "https://api.test/api/v1/baby/records/feed/feed-action", method: "POST", body: { action_id: "act", action: "switch", at: "2026-11-04T12:00:00Z", side: "right" } });
    await api.feedAction("feed", { id: "end", action: "finish", at: "2026-11-04T12:09:00Z" }, 2);
    expect(calls[1].body).toEqual({ action_id: "end", action: "finish", at: "2026-11-04T12:09:00Z" });
  });
  it.each(["pause", "resume"] as const)("posts %s like finish without a side", async (action) => {
    const { api, calls } = capture(), at = "2026-11-04T12:03:00Z";
    await api.feedAction("feed", { id: "tap", action, at }, 2);
    expect(calls[0].body).toEqual({ action_id: "tap", action, at });
  });
  it("sends a contraction's new end with the end it replaces, and a stop with neither", async () => {
    const { api, calls } = capture();
    await api.sessionAction("c", { id: "e2", action: "set_end", at: "2026-11-04T12:01:30Z", base: "e1" }, 2);
    expect(calls[0]).toMatchObject({ url: "https://api.test/api/v1/baby/records/c/session-action", method: "POST" });
    expect(calls[0].body).toEqual({ action_id: "e2", action: "set_end", at: "2026-11-04T12:01:30Z", base: "e1" });
    // Replacing the timer's stops: nothing to name.
    await api.sessionAction("c", { id: "e1", action: "set_end", at: "2026-11-04T12:01:30Z", base: null }, 2);
    expect(calls[1].body).toEqual({ action_id: "e1", action: "set_end", at: "2026-11-04T12:01:30Z" });
    await api.sessionAction("c", { id: "s", action: "finish", at: "2026-11-04T12:01:00Z" }, 2);
    expect(calls[2].body).toEqual({ action_id: "s", action: "finish", at: "2026-11-04T12:01:00Z" });
  });
  it("creates a feed with its start, and never sends actions back on an ordinary edit", async () => {
    const { api, calls } = capture(), data = { method: "breast" as const, side: "left" as const, state: "running" as const, actions: [{ id: "s", action: "start" as const, at: "2026-11-04T12:00:00Z", side: "left" as const }] },
      write = { id: "feed", kind: "feeding" as const, title: "Feeding", body: "", child_id: "baby", occurred_at: "2026-11-04T12:00:00Z", data };
    await api.save(write, 2);
    expect(calls[0].body.data.actions).toHaveLength(1);
    await api.save({ ...write, revision: 3, body: "A note" }, 2);
    expect(calls[1]).toMatchObject({ method: "PATCH", body: { body: "A note", revision: 3, data: { method: "breast", side: "left" } } });
    expect(calls[1].body.data).not.toHaveProperty("actions");
    expect(calls[1].body.data).not.toHaveProperty("state");
    // A sleep's end is not a feed's.
    await api.save({ ...write, kind: "sleep", data: { end_at: "2026-11-04T13:00:00Z" }, revision: 3 }, 2);
    expect(calls[2].body.data.end_at).toBe("2026-11-04T13:00:00Z");
  });
});

describe("the client level", () => {
  const personal = "11111111-1111-4111-8111-111111111111", family = "22222222-2222-4222-8222-222222222222";
  const spaces = [{ id: personal, kind: "personal", role: "parent", generation: 1, access_version: 1 }];
  const live = { generation: 1, children: [], ai_available: false, profile: {}, personal_space_id: personal, spaces };
  function wire(known: () => any = () => undefined) {
    const calls: { url: string; method?: string; headers: Record<string, string> }[] = [];
    let answer: unknown = { items: [], total: 0, has_more: false };
    const api = createBabyApi("https://api.test", async () => "token", () => true, async (url, init) => {
      calls.push({ url, method: init?.method, headers: init!.headers as Record<string, string> });
      return new Response(JSON.stringify(answer), { status: 200 });
    }, known);
    return { api, calls, last: () => calls[calls.length - 1], answers: (value: unknown) => { answer = value; } };
  }
  const row = { id: "a", kind: "diaper", title: "", body: "", child_id: null, occurred_at: "2026-11-05T00:00:00Z", data: {} } as never;
  it("always asks bootstrap as client 3, which is how it hears the family stack is on, and it answers the same as 2 while it's off", async () => {
    const { api, last, answers } = wire();
    answers({ generation: 1, children: [], ai_available: false, profile: {} });
    await api.bootstrap();
    expect(last().headers["X-Baby-Feed-Pause"]).toBe("1");
    expect(last().headers["X-Baby-Client"]).toBe("3");
    expect(last().headers["X-Baby-Space"]).toBeUndefined();
  });
  it("stays client 2 everywhere else while bootstrap doesn't list spaces: with the flag off the API treats client 3 as legacy, without events", async () => {
    const { api, last } = wire(() => ({ generation: 1, children: [], ai_available: false, profile: {} }));
    await api.records({});
    expect(last().headers["X-Baby-Client"]).toBe("2");
    await api.save(row, 1);
    expect(last().headers["X-Baby-Client"]).toBe("2");
    expect(last().headers["X-Baby-Space"]).toBeUndefined();
  });
  it("becomes client 3 as soon as this account's bootstrap lists spaces, including what was saved on this phone before it reconnects", async () => {
    const { api, last } = wire(() => live);
    await api.records({});
    expect(last().headers["X-Baby-Client"]).toBe("3");
    expect(last().headers["X-Baby-Space"]).toBeUndefined();
  });
  it("asks for a share credential as client 3 whatever it holds: an older client asking would read as an old phone", async () => {
    const { api, last } = wire(() => ({ generation: 1, children: [], ai_available: false, profile: {} }));
    await api.request("/share/session", "POST", { installation_id: "i" }, 1);
    expect(last().headers["X-Baby-Client"]).toBe("3");
    expect(last().headers["X-Baby-Space"]).toBeUndefined();
  });
  it("names the personal space on a write unless it's told the row's own", async () => {
    const { api, last } = wire(() => live);
    await api.save(row, 1);
    expect(last().headers["X-Baby-Space"]).toBe(personal);
    expect(last().headers["X-Baby-Generation"]).toBe("1");
    await api.save(row, { generation: 4, space_id: family });
    expect(last().headers["X-Baby-Space"]).toBe(family);
    expect(last().headers["X-Baby-Generation"]).toBe("4");
  });
  it("drops back to client 2 if the flag is turned off, and ignores a space it was told about", async () => {
    const { api, last } = wire(() => ({ generation: 1, children: [], ai_available: false, profile: {} }));
    await api.save(row, { generation: 1, space_id: family });
    expect(last().headers["X-Baby-Client"]).toBe("2");
    expect(last().headers["X-Baby-Space"]).toBeUndefined();
  });
  it("sends its cursor and access versions as JSON maps to /changes", async () => {
    const { api, last, answers } = wire(() => live);
    answers({ spaces: [], cursor: {}, has_more: false, removed_space_ids: [] });
    await api.changes({ [personal]: 5 }, { [personal]: 2 });
    const url = new URL(last().url);
    expect(url.pathname).toBe("/api/v1/baby/changes");
    expect(JSON.parse(url.searchParams.get("cursor")!)).toEqual({ [personal]: 5 });
    expect(JSON.parse(url.searchParams.get("access_version")!)).toEqual({ [personal]: 2 });
  });
  describe("the generation map", () => {
    const answer = (familySpaces: object[], generation = 1) => ({ ...live, generation, spaces: [...spaces, ...familySpaces] });
    const familySpace = (generation = 1) => ({ id: family, kind: "family", role: "parent", generation, access_version: 1 });
    it("joining a space doesn't end the lease on work under way", async () => {
      const { api, answers } = wire(() => live);
      answers(answer([]));
      await api.bootstrap();
      const lease = api.lease();
      answers(answer([familySpace()]));
      await api.bootstrap();
      expect(api.lease()).toBe(lease);
    });
    it("a space's generation changing, or a space going, ends the lease", async () => {
      const { api, answers } = wire(() => live);
      answers(answer([familySpace()]));
      await api.bootstrap();
      let lease = api.lease();
      answers(answer([familySpace(2)]));
      await api.bootstrap();
      expect(api.lease()).toBe(lease + 1);
      lease = api.lease();
      answers(answer([]));
      await api.bootstrap();
      expect(api.lease()).toBe(lease + 1);
    });
    const queued = () => {
      const pending: ((response: Response) => void)[] = [];
      const api = createBabyApi("https://api.test", async () => "token", () => true, () => new Promise<Response>((resolve) => pending.push(resolve)), () => live as never);
      const answer = async (index: number, value: object, status = 200) => { await vi.waitFor(() => expect(pending.length).toBeGreaterThan(index)); pending[index](Response.json(value, { status })); };
      return { api, answer };
    };
    it("of two bootstraps, drops the earlier-sent one's answer if it lands after the later one's, so a taken-back grant can't return", async () => {
      const { api, answer: reply } = queued();
      // One already merged, so the pair share a lease and only the send order can tell them apart.
      const initial = api.bootstrap();
      await reply(0, answer([familySpace()]));
      await initial;
      const first = api.bootstrap(), second = api.bootstrap();
      // Same family, same generation and access version: the later answer has her as a caregiver now.
      await reply(2, answer([{ ...familySpace(), role: "caregiver" }]));
      const newer = await second;
      expect(newer.spaces?.find((one) => one.id === family)?.role).toBe("caregiver");
      await reply(1, answer([familySpace()]));
      await expect(first).rejects.toMatchObject({ status: 410, local: true });
      expect(api.bootstrapOrder(newer)).toBe(3);
      // In order, each answer is newer than the last.
      const third = api.bootstrap();
      await reply(3, answer([familySpace()]));
      expect(api.bootstrapOrder(await third)).toBe(4);
    });
    it("honors a family removal read while the sibling save response was delayed", async () => {
      const { api, answer: reply } = queued();
      const initial = api.bootstrap();
      await reply(0, answer([familySpace()]));
      await initial;
      const baby = { id: "new-sibling", name: "Bean", revision: 1, space_id: family };
      const retry = api.child({ id: baby.id, name: baby.name }, { space_id: family, generation: 1 }, "a".repeat(64));
      const removal = api.bootstrap();
      await reply(1, baby);
      await retry;
      await reply(2, answer([]));
      expect((await removal).spaces?.some(space => space.id === family)).toBe(false);
    });
    it("drops a bootstrap sent before /changes removed a family, so it can't bring the family or its contacts back", async () => {
      const { api, answer: reply } = queued();
      const initial = api.bootstrap();
      await reply(0, answer([familySpace()]));
      await initial;
      const sentBefore = api.bootstrap();
      // /changes says she's out of the family; the phone applies it before that bootstrap answers.
      api.fenceBootstraps();
      expect(api.bootstrapFence()).toBe(2);
      await reply(1, { ...answer([familySpace()]), care_contacts: { space_id: family, revision: 2, shared: true, contacts: {} } });
      await expect(sentBefore).rejects.toMatchObject({ status: 410, local: true });
      // One sent after it says what's true now.
      const after = api.bootstrap();
      await reply(2, answer([]));
      expect(api.bootstrapOrder(await after)).toBe(3);
    });
    describe("Ask's reviewed changes (#1214)", () => {
      const granted = { consent_version: 1, granted: true, offered: true, state: "1.1.1" };
      it.each(["1.1.2", "1.1.3"])("an older read at %s cannot replace a paused withdrawal before a queued grant saves", async state => {
        const { api, answer: send } = queued();
        const initial = api.bootstrap();
        await send(0, { ...answer([]), ask_actions: { ...granted, granted: false } });
        await initial;
        const grant = api.grantAskActions("1.1.1", 1);
        await send(1, { ...granted, state: "1.1.2" });
        await grant;
        const earlier = api.readBootstrap(), paused = api.bootstrap();
        await send(3, answer([]));
        await paused;
        const count = api.bootstrapsAnswered();
        await send(2, { ...answer([]), ask_actions: { ...granted, state } });
        await expect(earlier).rejects.toMatchObject({ status: 410, local: true });
        expect(api.observedConsent()).toBeUndefined();
        if (state === "1.1.2") expect(api.bootstrapsAnswered()).toBe(count);
      });
      it.each([true, false])("keeps the higher server revision across overlapping reads (revocation arrives first %s)", async first => {
        const { api, answer: send } = queued();
        const initial = api.bootstrap();
        await send(0, { ...answer([]), ask_actions: granted });
        await initial;
        const a = api.bootstrap(), b = api.bootstrap();
        const revoked = { ...answer([]), ask_actions: { ...granted, state: "1.1.2", granted: false } };
        if (first) {
          await send(1, revoked);
          await a;
          await send(2, { ...answer([]), ask_actions: granted });
          await expect(b).rejects.toMatchObject({ code: "consent_reread" });
        } else {
          await send(2, { ...answer([]), ask_actions: granted });
          const pending = await b;
          await send(1, revoked);
          // Reread the whole account instead of trusting older membership data.
          await send(3, revoked);
          await expect(a).resolves.toMatchObject({ ask_actions: revoked.ask_actions });
          expect(api.consentOrdered(pending)).toBe(false);
        }
      });
      it.each([
        ["a grant", (api: ReturnType<typeof createBabyApi>) => api.grantAskActions("1.1.0", 1), granted],
        ["a revoke", (api: ReturnType<typeof createBabyApi>) => api.revokeAskActions(1), { granted: false }],
        ["AI turned off", (api: ReturnType<typeof createBabyApi>) => api.profile({ ai_consent: false, auto_process_shares: false }, 1), { ai_consent: false }],
      ])("drops a bootstrap sent before %s that answers after it, so a delayed sync can't undo it on this phone", async (_, write, reply) => {
        const { api, answer: send } = queued();
        const initial = api.bootstrap();
        await send(0, answer([]));
        await initial;
        const sentBefore = api.bootstrap(), saving = write(api);
        await send(2, reply);
        await saving;
        await send(1, { ...answer([]), ask_actions: { ...granted, granted: reply !== granted, state: "1.1.0" } });
        await expect(sentBefore).rejects.toMatchObject({ status: 410, local: true, code: "consent_reread" });
        // Consent's own fence: a family's removal fence (and with it labor and access) is untouched.
        expect(api.bootstrapFence()).toBe(0);
        const after = api.bootstrap();
        await send(3, answer([]));
        expect(api.bootstrapOrder(await after)).toBe(3);
      });
      it.each([
        ["revoked on another phone after it", "1.1.2", true],
        ["read before it landed", "1.1.0", false],
      ])("keeps a bootstrap sent while a grant was out only if its state isn't older: %s", async (_, state, kept) => {
        const { api, answer: send } = queued();
        const initial = api.bootstrap();
        await send(0, answer([]));
        await initial;
        const grant = api.grantAskActions("1.1.0", 1), during = api.bootstrap();
        await send(1, granted);
        await grant;
        await send(2, { ...answer([]), ask_actions: { ...granted, granted: false, state } });
        if (kept) await expect(during).resolves.toMatchObject({ ask_actions: { granted: false, state } });
        else await expect(during).rejects.toMatchObject({ status: 410, local: true, code: "consent_reread" });
        expect(api.bootstrapsAnswered()).toBe(kept ? 2 : 1);
      });
      it.each([["the grant answers first", true], ["the bootstrap answers first", false]])(
        "keeps a bootstrap sent before a grant but read after a revoke on another phone: %s", async (_, grantFirst) => {
          const { api, answer: send } = queued();
          const initial = api.bootstrap();
          await send(0, answer([]));
          await initial;
          // Sent before the grant, its read held up until after the grant and another phone's revoke.
          const delayed = api.bootstrap(), grant = api.grantAskActions("1.1.0", 1);
          const revoked = { ...answer([]), ask_actions: { ...granted, granted: false, state: "1.1.2" } };
          if (grantFirst) {
            await send(2, granted);
            await grant;
            await send(1, revoked);
          } else {
            await send(1, revoked);
            await send(2, granted);
            await grant;
          }
          await expect(delayed).resolves.toMatchObject({ ask_actions: { granted: false, state: "1.1.2" } });
          expect(api.consentOrdered(await delayed)).toBe(true);
        });
      it.each([
        ["leaves out Ask's changes (paused, then revoked)", { ...answer([]) }],
        ["holds no state to compare", { ...answer([]), ask_actions: { consent_version: 1, granted: false } }],
      ])("rereads, never guesses, a bootstrap sent before a grant answered that %s", async (_, reply) => {
        const { api, answer: send } = queued();
        const delayed = api.bootstrap(), grant = api.grantAskActions("1.1.0", 1);
        await send(1, granted);
        await grant;
        await send(0, reply);
        await expect(delayed).rejects.toMatchObject({ status: 410, local: true, code: "consent_reread" });
        const fresh = api.bootstrap();
        await send(2, reply);
        await expect(fresh).resolves.toMatchObject({ generation: 1 });
      });
      it("tells a merge already under way that a consent change answered since its bootstrap was taken", async () => {
        const { api, answer: send } = queued();
        const taken = api.bootstrap();
        await send(0, { ...answer([]), ask_actions: { ...granted, granted: false, state: "1.1.0" } });
        const merging = await taken;
        expect(api.consentOrdered(merging)).toBe(true);
        const off = api.profile({ ai_consent: false, auto_process_shares: false }, 1);
        await send(1, { ai_consent: false });
        await off;
        expect(api.consentOrdered(merging)).toBe(false);
      });
      it("fences on a consent change that failed too, since it may have landed", async () => {
        const { api, answer: send } = queued();
        const sentBefore = api.bootstrap(), off = api.profile({ ai_consent: false }, 1);
        await send(1, { detail: "boom" }, 500);
        await expect(off).rejects.toMatchObject({ status: 500 });
        await send(0, answer([]));
        await expect(sentBefore).rejects.toMatchObject({ code: "consent_reread" });
      });
      it.each([
        [422, "Review the current permission for changes before accepting it", "ask_actions_review", /Review Ask’s answers permission first/],
        [403, { code: "ask_actions_unavailable" }, "ask_actions_unavailable", /can’t prepare changes for this account right now/],
      ])("says what to do when a grant is refused with %s", async (status, detail, code, words) => {
        const api = createBabyApi("https://api.test", async () => "token", () => true, async () =>
          Response.json({ detail }, { status }), () => live as never);
        const refused = api.grantAskActions("1.1.0", 1);
        await expect(refused).rejects.toMatchObject({ status, local: false, code });
        await expect(api.grantAskActions("1.1.0", 1)).rejects.toThrow(words);
      });
      it("leaves bootstraps alone for any other profile save", async () => {
        const { api, answer: send } = queued();
        const sentBefore = api.bootstrap(), saving = api.profile({ display_name: "Kai" }, 1);
        await send(1, { display_name: "Kai" });
        await saving;
        await send(0, answer([]));
        await expect(sentBefore).resolves.toMatchObject({ generation: 1 });
      });
      it.each([[{ ai_consent: true }], [{ auto_process_shares: true }]])("orders AI turned on, or shares processed automatically, like AI off: %o", async (change) => {
        const { api, answer: send } = queued();
        const sentBefore = api.bootstrap(), saving = api.profile(change, 1);
        await send(1, change);
        await saving;
        await send(0, answer([]));
        await expect(sentBefore).rejects.toMatchObject({ code: "consent_reread" });
      });
      it("does not trust a grant after the overlapping AI-off reply arrived first", async () => {
        const { api, answer: send } = queued();
        const delayed = api.bootstrap(), off = api.profile({ ai_consent: false }, 1);
        const grant = api.grantAskActions("1.1.0", 1);
        await send(1, { ai_consent: false });
        await expect(off).rejects.toMatchObject({ code: "ask_actions_superseded" });
        await send(2, granted);
        await expect(grant).rejects.toMatchObject({ code: "ask_actions_superseded" });
        await send(0, { ...answer([]), ask_actions: granted });
        await expect(delayed).rejects.toMatchObject({ code: "consent_reread" });
      });
      it.each([200, 503])("a late AI-off response (%s) retires a concurrent grant's bootstrap proof", async status => {
        const { api, answer: send } = queued();
        const delayed = api.bootstrap();
        const off = api.profile({ ai_consent: false, auto_process_shares: false }, 1);
        const grant = api.grantAskActions("1.1.0", 1);
        await send(2, granted);
        await grant;
        await send(1, { ai_consent: false }, status);
        await expect(off).rejects.toMatchObject({ code: "ask_actions_superseded" });
        await send(0, { ...answer([]), ask_actions: granted });
        await expect(delayed).rejects.toMatchObject({ code: "consent_reread" });
      });
      it("rejects an AI-off reply arriving after a later AI-on reply", async () => {
        const { api, answer: send } = queued();
        const off = api.profile({ ai_consent: false }, 1), on = api.profile({ ai_consent: true }, 1);
        await send(1, { ai_consent: true });
        await expect(on).resolves.toMatchObject({ ai_consent: true });
        await send(0, { ai_consent: false });
        await expect(off).rejects.toMatchObject({ code: "ask_actions_superseded" });
      });
      it("sets aside a grant's answer that lands after a later revoke's, rather than turning it back on here", async () => {
        const { api, answer: send } = queued();
        const grant = api.grantAskActions("1.1.0", 1), revoke = api.revokeAskActions(1);
        await send(1, { granted: false });
        await expect(revoke).resolves.toEqual({ granted: false });
        await send(0, granted);
        await expect(grant).rejects.toMatchObject({ local: true, code: "ask_actions_superseded" });
      });
      it("accepts only its own bundled wording, against the state the disclosure opened on, and names it as its capability", async () => {
        const sent: { url: string; method?: string; headers: Record<string, string>; body?: string }[] = [];
        const api = createBabyApi("https://api.test", async () => "token", () => true, async (url, init) => {
          sent.push({ url, method: init?.method, headers: init!.headers as Record<string, string>, body: init?.body as string });
          return Response.json(granted);
        }, () => live as never);
        await api.grantAskActions("7.3.2", 1);
        expect(sent[0].method).toBe("PUT");
        expect(sent[0].headers["X-Baby-Ask-Actions"]).toBe(String(ASK_ACTIONS_WORDING));
        expect(JSON.parse(sent[0].body!)).toEqual({ acknowledge_version: ASK_ACTIONS_WORDING, state: "7.3.2" });
        await api.bootstrap();
        expect(sent[1].headers["X-Baby-Ask-Actions"]).toBe(String(ASK_ACTIONS_WORDING));
        await api.records({});
        expect(sent[2].headers["X-Baby-Ask-Actions"]).toBeUndefined();
      });
      it("says when the permission changed since the disclosure opened", async () => {
        const api = createBabyApi("https://api.test", async () => "token", () => true, async () =>
          Response.json({ detail: { code: "ask_actions_changed", message: "server words" } }, { status: 409 }), () => live as never);
        await expect(api.grantAskActions("1.1.0", 1)).rejects.toMatchObject({ status: 409, local: false, code: "ask_actions_changed",
          message: "This permission changed. Review it again before allowing changes." });
      });
    });
    it("refuses an answer naming a space at an older access_version than one already seen at that generation", async () => {
      const { api, answers } = wire(() => live);
      answers(answer([{ ...familySpace(), role: "caregiver", access_version: 3 }]));
      await api.bootstrap();
      answers(answer([{ ...familySpace(), access_version: 2 }]));
      await expect(api.bootstrap()).rejects.toMatchObject({ status: 410, local: true });
      // A new generation of the family counts its own.
      answers(answer([{ ...familySpace(2), access_version: 1 }]));
      await expect(api.bootstrap()).resolves.toMatchObject({ generation: 1 });
    });
    it("refuses an older answer for any one space", async () => {
      const { api, answers } = wire(() => live);
      answers(answer([familySpace(3)]));
      await api.bootstrap();
      answers(answer([familySpace(2)]));
      await expect(api.bootstrap()).rejects.toMatchObject({ status: 410, local: true });
    });
  });
});

describe("a 409 that says where a row went", () => {
  const moved = { code: "moved", space_id: "f", generation: 1, revision: 4, record: { id: "a", kind: "diaper", revision: 4 } };
  const on = (status: number, body: unknown) => createBabyApi("https://api.test", async () => "token", () => true, async () => new Response(JSON.stringify(body), { status }));
  const row = { id: "a", kind: "diaper", title: "", body: "", child_id: null, occurred_at: "2026-11-05T00:00:00Z", data: {} } as never;
  it("says so, with the row, as the API really sends it: the body itself, not under detail", async () => {
    await expect(on(409, moved).save(row, 1)).rejects.toMatchObject({ status: 409, moved: { space_id: "f", generation: 1, revision: 4 } });
  });
  it("reads other coded refusals from detail", async () => {
    await expect(on(409, { detail: { code: "phones_not_ready", ready: false, phones: [{ id: "p", state: "outdated", last_seen: null, this_phone: false }] } }).createInvite("parent", true, 1))
      .rejects.toMatchObject({ readiness: { phones: [{ id: "p" }] } });
    await expect(on(409, { detail: { code: "family_exit_required" } }).erase(1)).rejects.toMatchObject({ message: expect.stringContaining("Leave your family") });
  });
  it("hands back the newest contacts when another phone saved them first", async () => {
    const current = { code: "contacts_changed", space_id: "f", epoch: "e1", revision: 5, shared: true, contacts: { doctor: { phone: "671-555-0111" } } };
    const failure = await on(409, { detail: current }).careContacts({ space_id: "f", expected_epoch: "e1", expected_revision: 4, doctor: { phone: "671-555-0100" } }, 1).catch((e) => e);
    expect(failure).toBeInstanceOf(ContactsChanged);
    expect(failure.current).toMatchObject({ epoch: "e1", revision: 5, contacts: { doctor: { phone: "671-555-0111" } } });
  });
  it("leaves an ordinary conflict as it was", async () => {
    const failure = await on(409, { detail: "This entry changed" }).save(row, 1).catch((e) => e);
    expect(failure.status).toBe(409);
    expect(failure.moved).toBeUndefined();
    expect(failure.message).toMatch(/changed elsewhere/);
  });
});

describe("the doctor and delivery contacts", () => {
  it("name the record an older save's draft was typed for, so an API rolled forward since saves it only there", async () => {
    const transport = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ doctor: { phone: "671-555-0100" } })),
      api = createBabyApi("https://service.example", async () => "token", () => true, transport);
    await api.contacts({ doctor: { phone: "671-555-0100" } }, 1, "personal");
    await api.contacts({ doctor: { phone: "671-555-0100" } }, 1, "f");
    const sent = transport.mock.calls.map(([url, init]) => [String(url), (init!.headers as Record<string, string>)["X-Baby-Contacts-Destination"], JSON.parse(String(init!.body))]);
    expect(sent).toEqual([
      ["https://service.example/api/v1/baby/profile/contacts", "personal", { doctor: { phone: "671-555-0100" } }],
      ["https://service.example/api/v1/baby/profile/contacts", "f", { doctor: { phone: "671-555-0100" } }],
    ]);
  });
  it("send an after-hours number only to /care-contacts, which an API rolled back doesn't have, so it turns the save down", async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ detail: "Not Found" }, { status: 404 })),
      api = createBabyApi("https://service.example", async () => "token", () => true, transport);
    await expect(api.careContacts({ space_id: null, expected_epoch: null, expected_revision: 0, doctor: { after_hours_phone: "671-555-0199" } }, 1)).rejects.toMatchObject({ status: 404 });
    const [url, init] = transport.mock.calls[0];
    expect(String(url)).toMatch(/\/baby\/care-contacts$/);
    expect(init!.method).toBe("PATCH");
    expect(JSON.parse(String(init!.body))).toEqual({ space_id: null, expected_epoch: null, expected_revision: 0, doctor: { after_hours_phone: "671-555-0199" } });
  });
});

describe("opening a private file", () => {
  const api = (known: () => any) => createBabyApi("https://api.test", async () => "token", () => true, async () => new Response("{}"), known);
  it("asks at the client level everything else does, or the API answers a family file with 404", () => {
    expect(api(() => ({ spaces: [{ id: "p" }], personal_space_id: "p" })).fileHeaders()).toEqual({ "X-Baby-Client": "3" });
    expect(api(() => ({})).fileHeaders()).toEqual({ "X-Baby-Client": "2" });
  });
});

it.each(Object.entries(sourceRefusalMessages))("maps %s for record and Library retries", async (code, message) => {
  const status = code === "source_attachment_limit" ? 422 : code === "source_already_processing" ? 409 : 429;
  const transport = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({detail:{code, message:"private provider text"}}, {status}));
  const api = createBabyApi("https://service.example", async () => "token", () => true, transport);
  await expect(api.import({id:"request", record_id:"source"}, 1)).rejects.toThrow(message);
  await expect(api.retryJob("job", 1)).rejects.toThrow(message);
});

it.each(["Related items must be in the same Baby space", "Unrelated validation", "Related items must be in the same Baby space: provider text"])("classifies only the exact relation reason: %s", async (detail) => {
  const transport = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ detail }, { status: 422 })), api = createBabyApi("https://service.example", async () => "token", () => true, transport);
  const error = await api.save(row, 1).catch((error) => error);
  expect(error.reason).toBe(detail === "Related items must be in the same Baby space" ? "related_space" : undefined);
  expect(error.message).not.toContain("provider text");
});

it("says plainly only a parent's own visit refused to a caregiver (Dec 10), and any other refusal as before", async () => {
  for (const detail of ["Only parents can change their own visits", "Only a parent can change this"]) {
    const transport = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ detail }, { status: 403 })), api = createBabyApi("https://service.example", async () => "token", () => true, transport);
    const error = await api.save(row, 1).catch((error) => error), theirs = detail === "Only parents can change their own visits";
    expect(error).toMatchObject({ status: 403, reason: theirs ? "parents_visit" : undefined,
      message: theirs ? "Only parents can change their own visits." : "This action is unavailable. Check your account and AI permission." });
  }
});

it("defers attributed import writes across an API rollback and retries identical words when support returns", async () => {
  let available = true;
  const imported = { ...row, revision: undefined, data: { paste_origin: { text: "Private", start: 0, end: 7, original: true } } };
  const transport = vi.fn<typeof fetch>().mockImplementation(async () => Response.json(imported));
  const api = createBabyApi("https://service.example", async () => "token", () => true, transport, () => ({ visit_import_available: available }));
  available = false;
  await expect(api.save(imported, 1)).rejects.toMatchObject({ status: 503 });
  expect(transport).not.toHaveBeenCalled();
  available = true;
  await api.save(imported, 1);
  expect(JSON.parse(String(transport.mock.calls[0][1]?.body)).data).toEqual(imported.data);
});


it.each(["journal", "event"] as const)("rechecks support after a racing rollback 422 for an attributed %s and resends unchanged", async (kind) => {
  let rolledBack = false;
  const imported = { ...row, kind, revision: undefined, data: { paste_origin: { text: "Private", start: 0, end: 7, original: kind === "journal" } } };
  const transport = vi.fn<typeof fetch>().mockImplementation(async (url) => String(url).endsWith("/bootstrap")
    ? Response.json({ generation: 1, profile: {}, children: [], ...(rolledBack ? {} : { visit_import_available: true }) })
    : rolledBack ? Response.json({ detail: "Enter valid details for this entry" }, { status: 422 }) : Response.json(imported));
  const api = createBabyApi("https://service.example", async () => "token", () => true, transport, () => ({ visit_import_available: true }));
  await api.bootstrap();rolledBack = true;
  await expect(api.save(imported, 1)).rejects.toMatchObject({ status: 503 });
  rolledBack = false;await api.save(imported, 1);
  const writes = transport.mock.calls.filter(([url]) => !String(url).endsWith("/bootstrap"));
  expect(writes).toHaveLength(2);
  expect(writes[0][1]?.body).toBe(writes[1][1]?.body);
});
it("keeps genuine attributed validation errors for review when the service still supports them", async () => {
  const imported = { ...row, data: { paste_origin: { text: "Private", start: 0, end: 7, original: true } } };
  const transport = vi.fn<typeof fetch>().mockImplementation(async (url) => String(url).endsWith("/bootstrap")
    ? Response.json({ generation: 1, profile: {}, children: [], visit_import_available: true })
    : Response.json({ detail: "Enter valid details for this entry" }, { status: 422 }));
  const api = createBabyApi("https://service.example", async () => "token", () => true, transport, () => ({ visit_import_available: true }));
  await api.bootstrap();await expect(api.save(imported, 1)).rejects.toMatchObject({ status: 422 });
  expect(transport.mock.calls.filter(([url]) => String(url).endsWith("/bootstrap"))).toHaveLength(2);
});

it("fences an account generation change during rollback verification", async () => {
  let generation = 1;
  const imported = { ...row, data: { paste_origin: { text: "Private", start: 0, end: 7, original: true } } };
  const transport = vi.fn<typeof fetch>().mockImplementation(async (url) => String(url).endsWith("/bootstrap")
    ? Response.json({ generation, profile: {}, children: [], visit_import_available: generation === 1 })
    : Response.json({ detail: "Enter valid details for this entry" }, { status: 422 }));
  const api = createBabyApi("https://service.example", async () => "token", () => true, transport, () => ({ visit_import_available: true }));
  await api.bootstrap();generation = 2;
  await expect(api.save(imported, 1)).rejects.toMatchObject({ status: 410, local: true });
});

describe("Recently Deleted's answers (review, Dec 11)", () => {
  const answer = (status: number, detail: unknown) => {
    const transport = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ detail }, { status }));
    return createBabyApi("https://service.example", async () => "token", () => true, transport);
  };
  const fence = { generation: 1, space_id: "fam" }, item = { id: "t1", space_id: "fam" };
  it("never falls back to an ordinary restore when an older server rejects an explicit choice", async () => {
    const transport = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({}, { status: 404 }));
    const api = createBabyApi("https://service.example", async () => "token", () => true, transport);
    for (const choice of [{ confirm: "fresh" }, { to: "restricted" as const }, { to: "preview" as const }, {}])
      await expect(api.restoreTrash(item, fence, choice)).rejects.toMatchObject({ status: 404 });
    expect(transport.mock.calls.map(([url]) => String(url).split("/").pop())).toEqual(["restore-choice", "restore-choice", "restore-choice", "restore"]);
  });
  it.each([
    [429, "no_room", "Not enough room to restore this. Delete something first."],
    [410, "erased", "This was already erased."],
    [409, "already_back", "This is already back."],
    [409, "entry_gone", "Its milestone was deleted, so this photo can’t go back."],
    [409, "entry_full", "That entry is full. Remove a file from it first."],
  ])("a restore's %i %s says so plainly, with its code", async (status, code, words) => {
    const failure = await answer(status, { code }).restoreTrash(item, fence).catch((error) => error);
    expect(failure).toBeInstanceOf(ApiError);
    expect([failure.status, failure.code, failure.message]).toEqual([status, code, words]);
  });
  it("says a caregiver's refused Delete now is a parent's to do", async () => {
    const failure = await answer(403, { code: "not_yours" }).deleteTrash(item, fence).catch((error) => error);
    expect([failure.code, failure.message]).toEqual(["not_yours", "Only a parent can erase this."]);
  });
  it("never reads a code it doesn't know, or one from another route", async () => {
    const unknown = await answer(410, { code: "something_else" }).restoreTrash(item, fence).catch((error) => error);
    expect(unknown.code).toBeUndefined();
    // Nor a name every object has, which isn't one of its answers.
    for (const inherited of ["constructor", "toString", "__proto__"]) {
      const odd = await answer(409, { code: inherited }).restoreTrash(item, fence).catch((error) => error);
      expect([odd.code, typeof odd.message]).toEqual([undefined, "string"]);
    }
    expect(unknown.message).toBe("Your Baby data was cleared. Older device drafts will not be uploaded.");
    const elsewhere = await answer(429, { code: "no_room" }).records({}).catch((error) => error);
    expect(elsewhere.code).toBeUndefined();
    expect(elsewhere.message).not.toContain("restore");
  });
});

describe("Baby labor read capability negotiation and POST /labor/links/refresh (#1114)", () => {
  const laborRow = { ...row, revision: 1, generation: 3, space_id: "space-personal-synth", created_by: "owner", data: { birth_step: "check" } };
  const familyBootstrap = (extra: Record<string, unknown> = {}) => ({
    generation: 3,
    active: true,
    personal_space_id: "space-personal-synth",
    spaces: [
      { id: "space-personal-synth", kind: "personal" as const, role: "parent" as const, generation: 3, access_version: 1 },
      { id: "space-family-synth", kind: "family" as const, role: "parent" as const, generation: 2, access_version: 4 },
    ],
    children: [],
    ai_available: false,
    profile: { display_name: "Parent Synth", timezone: "UTC", ai_consent: false },
    ...extra,
  });
  const headerOf = (call: Parameters<typeof fetch>, name: string) =>
    (call[1]?.headers as Record<string, string> | undefined)?.[name];

  it("negotiates X-Baby-Labor: 1 on GET/POST /bootstrap and gates supported reads on fresh capability only", async () => {
    let held: ReturnType<typeof familyBootstrap> | undefined = familyBootstrap({ labor_links_available: true });
    const transport = vi.fn<typeof fetch>().mockImplementation(async (url) => {
      const target = String(url);
      if (target.endsWith("/bootstrap")) return Response.json(held);
      if (target.includes("/changes")) return Response.json({ spaces: [], cursor: {}, has_more: false, removed_space_ids: [] });
      if (target.includes("/labor/links/refresh")) return Response.json({ records: [laborRow], gone_ids: [] });
      if (target.includes("/records?") || target.includes("/search?")) return Response.json({ items: [], total: 0, has_more: false });
      return Response.json(row);
    });
    const api = createBabyApi("https://service.example", async () => "token", () => true, transport, () => held);

    // Before a fresh bootstrap answers, cached labor_links_available: true must NOT enable X-Baby-Labor reads.
    expect(api.laborLinksAvailable()).toBe(false);
    await api.record("rec-1");
    await api.changes({}, {});
    await expect(api.refreshLaborLinks(["rec-1"], 3)).rejects.toMatchObject({ status: 503 });
    expect(transport).toHaveBeenCalledTimes(2);
    expect(headerOf(transport.mock.calls[0], "X-Baby-Labor")).toBeUndefined();
    expect(headerOf(transport.mock.calls[1], "X-Baby-Labor")).toBeUndefined();

    // GET and POST /bootstrap both send X-Baby-Client: 3 and X-Baby-Labor: 1.
    transport.mockClear();
    await api.request("/bootstrap", "GET");
    expect(headerOf(transport.mock.calls[0], "X-Baby-Client")).toBe("3");
    expect(headerOf(transport.mock.calls[0], "X-Baby-Labor")).toBe("1");
    expect(api.laborLinksAvailable()).toBe(true);

    transport.mockClear();
    await api.bootstrap();
    expect(headerOf(transport.mock.calls[0], "X-Baby-Client")).toBe("3");
    expect(headerOf(transport.mock.calls[0], "X-Baby-Labor")).toBe("1");
    expect(api.laborLinksAvailable()).toBe(true);

    // Supported reads send X-Baby-Labor: 1; generic writes and other reads NEVER do.
    transport.mockClear();
    await api.record("rec-1");
    await api.changes({ "space-personal-synth": 1 }, { "space-family-synth": 4 });
    const refreshed = await api.refreshLaborLinks(["record"], 3);
    expect(refreshed).toEqual({ records: [laborRow], goneIds: [] });

    await api.records({ limit: 10 });
    await api.search("check");
    await api.save({ ...row, revision: 1 }, { generation: 3, space_id: "space-personal-synth" });
    await api.save({ ...row, id: "new-rec", revision: undefined }, 3);
    await api.remove({ ...row, revision: 1 }, 3);
    await api.moveRecord({ ...row, revision: 1 }, "space-family-synth", 3);
    await api.child({ id: "child-1", name: "Baby" }, 3);

    const calls = transport.mock.calls;
    // 0: record, 1: changes, 2: refreshLaborLinks
    expect(headerOf(calls[0], "X-Baby-Labor")).toBe("1");
    expect(headerOf(calls[1], "X-Baby-Labor")).toBe("1");
    expect(headerOf(calls[2], "X-Baby-Labor")).toBe("1");
    expect(headerOf(calls[2], "X-Baby-Client")).toBe("3");
    expect(headerOf(calls[2], "X-Baby-Generation")).toBe("3");
    expect(headerOf(calls[2], "X-Baby-Space")).toBeUndefined();
    expect(JSON.parse(String(calls[2][1]?.body))).toEqual({ record_ids: ["record"] });

    // 3..9: records, search, PATCH save, POST save, DELETE remove, moveRecord, child -> NEVER send X-Baby-Labor.
    for (let i = 3; i < calls.length; i++) {
      expect(headerOf(calls[i], "X-Baby-Labor")).toBeUndefined();
    }

    // Missing or false labor_links_available on a subsequent bootstrap disables labor reads immediately.
    held = familyBootstrap({ labor_links_available: false });
    await api.bootstrap();
    expect(api.laborLinksAvailable()).toBe(false);
    transport.mockClear();
    await api.record("rec-1");
    await api.changes({}, {});
    expect(headerOf(transport.mock.calls[0], "X-Baby-Labor")).toBeUndefined();
    expect(headerOf(transport.mock.calls[1], "X-Baby-Labor")).toBeUndefined();
    await expect(api.refreshLaborLinks(["record"], 3)).rejects.toMatchObject({ status: 503 });
  });

  it("maps records and gone_ids -> goneIds and fails closed on malformed, missing, unsolicited, or duplicate IDs without leaking identifiers", async () => {
    const held = familyBootstrap({ labor_links_available: true });
    const recA = { ...laborRow, id: "rec-synth-a", revision: 2 };
    const recB = { ...laborRow, id: "rec-synth-b", revision: 4 };
    let nextBody: unknown = { records: [recA], gone_ids: ["rec-synth-b"] };
    let nextStatus = 200;
    const transport = vi.fn<typeof fetch>().mockImplementation(async (url) => {
      if (String(url).endsWith("/bootstrap")) return Response.json(held);
      return Response.json(nextBody, { status: nextStatus });
    });
    const api = createBabyApi("https://service.example", async () => "token", () => true, transport, () => held);
    await api.bootstrap();

    const ok = await api.refreshLaborLinks(["rec-synth-a", "rec-synth-b"], 3);
    expect(ok).toEqual({ records: [recA], goneIds: ["rec-synth-b"] });

    const invalidReplies: [string, unknown][] = [
      ["null body", null],
      ["array body", []],
      ["missing gone_ids", { records: [recA, recB] }],
      ["missing records", { gone_ids: ["rec-synth-a", "rec-synth-b"] }],
      ["missing content and timestamps", { records: [{
        id: recA.id, kind: "journal", revision: 2, child_id: null, data: recA.data,
        space_id: recA.space_id, generation: 3, created_by: recA.created_by,
      }], gone_ids: [recB.id] }],
      ["incomplete journal", { records: [{ id: recA.id, kind: "journal", revision: 2 }], gone_ids: [recB.id] }],
      ["malformed record entry", { records: [{ id: "rec-synth-a" }], gone_ids: ["rec-synth-b"] }],
      ["missing requested ID", { records: [recA], gone_ids: [] }],
      ["unsolicited record ID", { records: [recA, { ...recB, id: "rec-unsolicited" }], gone_ids: ["rec-synth-b"] }],
      ["unsolicited gone ID", { records: [recA], gone_ids: ["rec-synth-b", "rec-unsolicited"] }],
      ["duplicate record ID", { records: [recA, recA], gone_ids: ["rec-synth-b"] }],
      ["duplicate gone ID", { records: [recA], gone_ids: ["rec-synth-b", "rec-synth-b"] }],
      ["overlapping record and gone ID", { records: [recA, recB], gone_ids: ["rec-synth-b"] }],
    ];
    for (const [, bad] of invalidReplies) {
      nextBody = bad;
      nextStatus = 200;
      const err = await api.refreshLaborLinks(["rec-synth-a", "rec-synth-b"], 3).catch((e) => e);
      expect(err).toBeInstanceOf(ApiError);
      expect(err.status).toBe(502);
      expect(err.message).not.toContain("rec-synth");
      expect(err.message).not.toContain("rec-unsolicited");
    }

    // Invalid client inputs fail closed before network.
    transport.mockClear();
    await expect(api.refreshLaborLinks([], 3)).rejects.toMatchObject({ status: 400 });
    await expect(api.refreshLaborLinks(["rec-synth-a", "rec-synth-a"], 3)).rejects.toMatchObject({ status: 400 });
    await expect(api.refreshLaborLinks(["rec-synth-a"], 0)).rejects.toMatchObject({ status: 400 });
    expect(transport).not.toHaveBeenCalled();

    // 409 and 503 surface as ApiError with safe messages.
    for (const status of [409, 503]) {
      nextBody = { detail: "Sensitive rec-synth-a detail" };
      nextStatus = status;
      const err = await api.refreshLaborLinks(["rec-synth-a"], 3).catch((e) => e);
      expect(err).toBeInstanceOf(ApiError);
      expect(err.status).toBe(status);
      expect(err.message).not.toContain("rec-synth-a");
    }
  });
});

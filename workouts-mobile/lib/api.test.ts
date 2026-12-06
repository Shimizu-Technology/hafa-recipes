import { describe, it, expect, vi } from "vitest";
import { createWorkoutsApi } from "./api";
describe("authenticated API boundary", () => {
  it("pages workout snapshots and restores by immutable version ID with a frozen revision and generation", async () => {
    const content = { id: "workout", title: "Original", kind: "session", provenance: "suggestion", blocks: [], notes: ["Private note"] };
    const row = { id: "version/id", generation: 7, revision: 2, content, created_at: "2026-10-15" };
    const transport = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify([row])))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ...row, id: "workout", revision: 4 })));
    const api = createWorkoutsApi("https://example.test", async () => "token", transport);
    const versions = await api.workoutVersions("workout", 20);
    expect(versions[0]).toMatchObject({ id: "version/id", revision: 2, workout: { ...content, id: "workout", generation: 7 } });
    await api.restoreWorkoutVersion({ ...versions[0].workout, revision: 3 }, versions[0].id);
    expect(transport.mock.calls[0][0]).toBe("https://example.test/api/v1/workouts/library/workout/versions?limit=20&offset=20");
    expect(transport.mock.calls[1][0]).toBe("https://example.test/api/v1/workouts/library/workout/versions/version%2Fid/restore?expected_revision=3");
    expect(transport.mock.calls[1][1]).toMatchObject({ method: "POST", headers: { "X-Workouts-Generation": "7" } });
    expect(transport.mock.calls[1][1].body).toBeUndefined();
  });
  it("freezes a private re-extraction target and explicitly chooses an existing-workout update", async () => {
    const transport = vi.fn().mockResolvedValueOnce(new Response("{}"))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "workout", generation: 4, revision: 3, content: { title: "Updated", blocks: [] } })));
    const api = createWorkoutsApi("https://example.test", async () => "token", transport);
    const replace_target = { workout_id: "workout", expected_revision: 2 };
    await api.startImport("request", { kind: "text", text: "Squat 10 reps", ai_consent: true }, 4,
      { auto_save: false, is_public: false, replace_target });
    await api.acceptImport("job", { title: "Updated", kind: "session", provenance: "source", blocks: [] }, 4, false, true, true);
    expect(JSON.parse(transport.mock.calls[0][1].body)).toMatchObject({ replace_target, auto_save: false, is_public: false });
    expect(JSON.parse(transport.mock.calls[1][1].body)).toMatchObject({ update_existing: true, acknowledge_warnings: true });
    expect(transport.mock.calls[1][1].headers["X-Workouts-Generation"]).toBe("4");
  });
  it("lists and unblocks through shared account routes, encoding contributor IDs and accepting no-content replies", async () => {
    const blocked = [{ contributor_id: "member/id", display_name: "Coach", created_at: "2026-10-15" }];
    const transport = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(blocked)))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const api = createWorkoutsApi("https://example.test", async () => "token", transport, {
      owner: "stable-owner", binding: "issuer:subject", currentBinding: () => "issuer:subject",
    });
    expect(await api.blockedContributors()).toEqual(blocked);
    await expect(api.unblockContributor("member/id")).resolves.toBeUndefined();
    expect(transport.mock.calls.map((call) => call[0])).toEqual([
      "https://example.test/api/blocks", "https://example.test/api/blocks/member%2Fid",
    ]);
    expect(transport.mock.calls[1][1]).toMatchObject({ method: "DELETE", headers: { "X-Hafa-Account-ID": "stable-owner" } });
  });
  it("stops an unblock when the account changes while obtaining its token", async () => {
    let binding = "original";
    const transport = vi.fn();
    const api = createWorkoutsApi("https://example.test", async () => { binding = "another"; return "token"; }, transport, {
      owner: "stable-owner", binding, currentBinding: () => binding,
    });
    await expect(api.unblockContributor("member")).rejects.toMatchObject({ local: true });
    expect(transport).not.toHaveBeenCalled();
  });
  it("rejects blocked-account data arriving after an account switch", async () => {
    let binding = "original";
    const transport = vi.fn(async () => { binding = "another"; return new Response("[]"); });
    const api = createWorkoutsApi("https://example.test", async () => "token", transport, {
      owner: "stable-owner", binding, currentBinding: () => binding,
    });
    await expect(api.blockedContributors()).rejects.toMatchObject({ local: true });
  });
  it("archives using the frozen owner/generation/revision and retains paused history in the response", async () => {
    const row = { id: "plan", revision: 4, generation: 7, content: { title: "Saved plan", proposal: { sessions: [] },
      schedule_state: { status: "paused", archived_at: "2026-10-10", archive_previous_status: "paused", paused_sessions: [{ id: "queued" }] } } };
    const transport = vi.fn().mockResolvedValue(new Response(JSON.stringify(row)));
    const api = createWorkoutsApi("https://example.test", async () => "synthetic", transport, {
      owner: "owner", binding: "binding", currentBinding: () => "binding",
    });
    const saved = await api.archiveProgram({ id: "plan", revision: 3, generation: 7 } as never, true);
    expect(transport.mock.calls[0][0]).toBe("https://example.test/api/v1/workouts/programs/plan/archive?expected_revision=3");
    expect(JSON.parse(transport.mock.calls[0][1].body)).toEqual({ archived: true });
    expect(transport.mock.calls[0][1].headers).toMatchObject({ "X-Hafa-Account-ID": "owner", "X-Workouts-Generation": "7" });
    expect(saved.schedule_state).toEqual(row.content.schedule_state);
  });
  it("sends a frozen server-save policy only when the caller selected the supported contract", async () => {
    const transport = vi.fn().mockResolvedValue(new Response("{}", { status: 202 }));
    const api = createWorkoutsApi("https://example.test", async () => "synthetic", transport);
    const source = { kind: "url" as const, source_url: "https://instagram.com/reel/example", ai_consent: true };
    await api.startImport("frozen", source, 7, { auto_save: true, is_public: false });
    expect(JSON.parse(transport.mock.calls[0][1].body)).toEqual({ request_id: "frozen", source, auto_save: true, is_public: false });
    transport.mockResolvedValueOnce(new Response("{}", { status: 202 }));
    await api.startImport("legacy", source, 7);
    expect(JSON.parse(transport.mock.calls[1][1].body)).toEqual({ request_id: "legacy", source });
  });
  it("recovers the bounded imports inbox through the authenticated stable account", async () => {
    const transport = vi.fn().mockResolvedValue(new Response("[]"));
    const api = createWorkoutsApi("https://example.test", async () => "synthetic", transport, {
      owner: "owner", binding: "binding", currentBinding: () => "binding",
    });
    expect(await api.importJobs()).toEqual([]);
    expect(transport.mock.calls[0][0]).toBe("https://example.test/api/v1/workouts/imports?limit=30");
    expect(transport.mock.calls[0][1].headers["X-Hafa-Account-ID"]).toBe("owner");
  });
  it("provisions only the Workouts share capability under the original account and membership generation", async () => {
    const transport = vi.fn(async () => new Response(JSON.stringify({ token: "hfws_v1.synthetic", generation: 7 }), { status: 201 }));
    const api = createWorkoutsApi("https://example.test", async () => "synthetic", transport, {
      owner: "owner", binding: "issuer:owner", currentBinding: () => "issuer:owner",
    });
    await api.createShareSession("installation", false, 7);
    const [url, init] = transport.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://example.test/api/v1/workouts/share/session");
    expect(JSON.parse(init.body as string)).toEqual({ installation_id: "installation", is_public: false });
    expect(init.headers).toMatchObject({ "X-Hafa-Account-ID": "owner", "X-Workouts-Generation": "7" });
  });
  it("uses durable export routes and original owner/generation across admission, lookup, cancel and pages", async () => {
    const transport = vi.fn().mockImplementation(async () => new Response("{}", { status: 202 }));
    const api = createWorkoutsApi("https://example.test", async () => "synthetic", transport, {
      owner: "original-owner", binding: "issuer:original", currentBinding: () => "issuer:original",
    });
    await api.createExportJob("original-request", 7);
    await api.exportJobByRequest("original-request", 7);
    await api.exportJob("original-job", 7);
    await api.cancelExportJob("original-job", 7);
    await api.exportSnapshotPage("original-snapshot", 0, 7);
    await api.exportSnapshotManifest("original-snapshot", 7);
    expect(transport.mock.calls.map((call) => call[0])).toEqual([
      "https://example.test/api/v1/workouts/export/jobs",
      "https://example.test/api/v1/workouts/export/jobs/by-request/original-request",
      "https://example.test/api/v1/workouts/export/jobs/original-job",
      "https://example.test/api/v1/workouts/export/jobs/original-job/cancel",
      "https://example.test/api/v1/workouts/export/snapshots/original-snapshot/pages/0",
      "https://example.test/api/v1/workouts/export/snapshots/original-snapshot",
    ]);
    expect(JSON.parse(transport.mock.calls[0][1].body)).toEqual({ request_id: "original-request" });
    for (const [, init] of transport.mock.calls) {
      expect(init.headers["X-Hafa-Account-ID"]).toBe("original-owner");
      expect(init.headers["X-Workouts-Generation"]).toBe("7");
    }
  });
  it("never makes an unauthenticated training request", async () => {
    const transport = vi.fn();
    const api = createWorkoutsApi("https://example.test", async () => null, transport);
    await expect(api.library()).rejects.toThrow("Sign in again");
    expect(transport).not.toHaveBeenCalled();
  });
  it("uses workouts namespace and bearer authentication", async () => {
    const transport = vi.fn().mockResolvedValue(new Response("[]"));
    const api = createWorkoutsApi("https://example.test/", async () => "owned-test-token", transport);
    await expect(api.library()).resolves.toEqual([]);
    expect(transport.mock.calls[0][0]).toBe("https://example.test/api/v1/workouts/library?limit=50&offset=0");
    expect(transport.mock.calls[0][1].headers.Authorization).toBe("Bearer owned-test-token");
  });
  it("does not expose provider bodies or mistake unavailable backend for an empty library", async () => {
    const transport = vi.fn().mockResolvedValue(new Response("private diagnostic", { status: 503 }));
    const api = createWorkoutsApi("https://example.test", async () => "token", transport);
    await expect(api.library()).rejects.toThrow("unavailable");
  });
});
it("retains the captured generation on delayed writes and never auto-enrolls", async () => {
  const calls: Array<{ url: string; options: RequestInit }> = [];
  const transport = vi.fn(async (url: string | URL | Request, options?: RequestInit) => {
    calls.push({ url: String(url), options: options ?? {} });
    if (String(url).endsWith("/enrollment"))
      return new Response(
        JSON.stringify({
          enrolled: false,
          generation: 2,
          disclosure_version: 1,
          adult_confirmed: false,
          shared_account_deletion_acknowledged: false,
          enrolled_at: null,
        })
      );
    return new Response("{}", { status: 409 });
  }) as typeof fetch;
  const api = createWorkoutsApi("https://example.test", async () => "token", transport);
  await api.enrollment();
  await expect(
    api.saveSession(
      {
        client_session_id: "owned-client",
        workout_id: "workout",
        workout_revision: 1,
        started_at: "2026-10-10T00:00:00Z",
        finished_at: "2026-10-10T00:10:00Z",
        status: "partial",
        actuals: [],
      },
      1
    )
  ).rejects.toThrow("changed elsewhere");
  expect((calls[1].options.headers as Record<string, string>)["X-Workouts-Generation"]).toBe("1");
  expect(calls.map((c) => c.options.method)).toEqual(["GET", "POST"]);
  expect(calls[1].url).toContain("/sessions");
});
it("uses original profile revision, then exposes the new server revision", async () => {
  const transport = vi
    .fn()
    .mockResolvedValueOnce(new Response("null", { headers: { "X-Workouts-Revision": "0" } }))
    .mockResolvedValueOnce(new Response("{}", { headers: { "X-Workouts-Revision": "4" } }));
  const api = createWorkoutsApi("https://example.test", async () => "token", transport);
  await api.profile();
  expect(api.profileRevision()).toBe(0);
  await api.saveProfile({ adult_confirmed: true } as import("./models").TrainingProfile, 3, 1);
  expect(transport.mock.calls[1][1].headers["If-Match"]).toBe('"3"');
  expect(api.profileRevision()).toBe(4);
});

it("stops a delayed token when the Clerk identity changes, including bootstrap requests", async () => {
  let binding = "issuer:account-a";
  let release!: (value: string) => void;
  const token = new Promise<string>((resolve) => {
    release = resolve;
  });
  const transport = vi.fn();
  const api = createWorkoutsApi("https://example.test", () => token, transport, {
    binding,
    currentBinding: () => binding,
  });
  const pending = api.identity();
  binding = "issuer:account-b";
  release("new-account-token");
  await expect(pending).rejects.toThrow("account changed");
  expect(transport).not.toHaveBeenCalled();
});
it("captures the stable owner header and rejects old callbacks before requesting another token", async () => {
  let binding = "a";
  const getToken = vi.fn(async () => "token");
  const transport = vi.fn().mockResolvedValue(new Response("[]"));
  const api = createWorkoutsApi("https://example.test", getToken, transport, {
    owner: "stable-owner-a",
    binding,
    currentBinding: () => binding,
  });
  await api.library();
  expect(transport.mock.calls[0][1].headers["X-Hafa-Account-ID"]).toBe("stable-owner-a");
  binding = "b";
  await expect(api.library()).rejects.toThrow("account changed");
  expect(getToken).toHaveBeenCalledTimes(1);
});
it("changes only recipe choices with their original scoped revision and account/generation", async () => {
  const transport = vi.fn(
    async () =>
      new Response(
        JSON.stringify({ generation: 7, revision: 2, library_context: false, meal_plan_context: true, scopes: [] })
      )
  );
  const api = createWorkoutsApi("https://example.test", async () => "token", transport, {
    owner: "stable-A",
    binding: "subject-A",
    currentBinding: () => "subject-A",
  });
  await api.saveRecipeGrants(1, false, true, 7);
  const [url, options] = transport.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toContain("/connections/recipes/grants");
  expect(JSON.parse(options.body as string)).toEqual({
    expected_revision: 1,
    library_context: false,
    meal_plan_context: true,
  });
  expect((options.headers as Record<string, string>)["X-Workouts-Generation"]).toBe("7");
  expect((options.headers as Record<string, string>)["X-Hafa-Account-ID"]).toBe("stable-A");
});
it("keeps export and removal owner/generation fences and never silently re-enrolls", async () => {
  const transport = vi.fn(async () => new Response(JSON.stringify({ generation: 3, enrolled: false })));
  const api = createWorkoutsApi("https://example.test", async () => "token", transport, {
    owner: "stable-A",
    binding: "subject-A",
    currentBinding: () => "subject-A",
  });
  await api.exportPage(2, 10);
  await api.removeWorkoutsData(2);
  expect(transport.mock.calls).toHaveLength(2);
  const calls = transport.mock.calls as unknown as [string, RequestInit][];
  expect(calls[0][0]).toContain("/export?limit=10&offset=10");
  expect(calls[1][1].method).toBe("DELETE");
  for (const [, options] of calls)
    expect((options.headers as Record<string, string>)["X-Workouts-Generation"]).toBe("2");
});
it("keeps manual activity UUID/revision/account/generation on retries and refetches profile epochs", async () => {
  let active = "subject-A";
  const body = {
    request_id: "immutable-operation",
    kind: "run" as const,
    date: "2026-10-10",
    duration_minutes: 20,
    strenuous: null,
    expected_revision: 4,
  };
  const transport = vi.fn(
    async (_url: RequestInfo | URL, _options?: RequestInit) =>
      new Response(JSON.stringify({ id: "activity", generation: 2, revision: 5, profile_revision: 9 }))
  );
  const api = createWorkoutsApi("https://example.test", async () => "token", transport, {
    owner: "stable-A",
    binding: "subject-A",
    currentBinding: () => active,
  });
  await api.saveActivity("activity", body, 2);
  await api.saveActivity("activity", body, 2);
  const calls = transport.mock.calls;
  expect(calls[0][1]?.body).toBe(calls[1][1]?.body);
  expect(JSON.parse(calls[0][1]?.body as string)).toEqual(body);
  expect((calls[0][1]?.headers as Record<string, string>)["X-Workouts-Generation"]).toBe("2");
  expect((calls[0][1]?.headers as Record<string, string>)["X-Hafa-Account-ID"]).toBe("stable-A");
  expect(api.profileRevision()).toBeNull();
  active = "subject-B";
  await expect(api.saveActivity("activity", body, 2)).rejects.toThrow("account changed");
  expect(transport).toHaveBeenCalledTimes(2);
});
it("rejects activity data from a changed generation even when read authentication remains valid", async () => {
  const api = createWorkoutsApi(
    "https://example.test",
    async () => "token",
    async () => new Response(JSON.stringify({ items: [{ generation: 3 }], generation: 3 }))
  );
  await expect(api.activityLog(2)).rejects.toThrow("enrollment changed");
  await expect(api.activity("owned", 2)).rejects.toThrow("enrollment changed");
});

it("does not revert API membership when a same-generation tombstone GET resolves after setup publication", async () => {
  let resolve!: (value: Response) => void;
  const pending = new Promise<Response>((done) => { resolve = done; });
  const api = createWorkoutsApi("https://example.test", async () => "synthetic", vi.fn(async () => pending));
  const old = api.enrollment();
  const checked = expect(old).rejects.toMatchObject({ status: 409 });
  api.commitEnrollment({ enrolled: true, generation: 2, disclosure_version: 1, adult_confirmed: true, shared_account_deletion_acknowledged: true, enrolled_at: "2026-10-10T00:00:00Z" });
  resolve(new Response(JSON.stringify({ enrolled: false, generation: 2 })));
  await checked; expect(api.generation()).toBe(2);
});

it("retires GETs that began while explicit enrollment was still awaiting acknowledgement", async () => {
  let resolve!: (value: Response) => void;
  const pending = new Promise<Response>((done) => { resolve = done; });
  const api = createWorkoutsApi("https://example.test", async () => "synthetic", vi.fn(async (_url, options) =>
    options?.method === "POST" ? new Response(JSON.stringify({ enrolled: true, generation: 3 })) : pending));
  const posted = api.enroll(true, 2);
  const old = api.enrollment(); const checked = expect(old).rejects.toMatchObject({ status: 409 });
  await posted; resolve(new Response(JSON.stringify({ enrolled: false, generation: 2 })));
  await checked; expect(api.generation()).toBe(3);
});

it("returns a profile PUT's own body/revision pair even when later reads advance global metadata", async () => {
  const saved = { adult_confirmed: true, limitations: ["Saved preferences"] } as import("./models").TrainingProfile;
  const later = { ...saved, limitations: ["Later writer"] };
  const transport = vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify(saved), { headers: { "X-Workouts-Revision": "4" } }))
    .mockResolvedValueOnce(new Response(JSON.stringify(later), { headers: { "X-Workouts-Revision": "9" } }));
  const api = createWorkoutsApi("https://example.test", async () => "synthetic", transport);
  const receipt = await api.saveProfileSnapshot(saved, 3, 2);
  const fresh = await api.profileSnapshot();
  expect(receipt).toEqual({ profile: saved, revision: 4 });
  expect(Object.isFrozen(receipt)).toBe(true);
  expect(Object.isFrozen(fresh)).toBe(true);
  expect(fresh).toEqual({ profile: later, revision: 9 });
  expect(api.profileRevision()).toBe(9);
  const request = transport.mock.calls[0][1];
  expect(request.headers["If-Match"]).toBe('"3"');
  expect(request.headers["X-Workouts-Generation"]).toBe("2");
  expect(JSON.parse(request.body)).toEqual(saved);
});

it.each([null, "", " ", "-1", "1.5", "1e3", "9007199254740992"])(
  "refuses a paired profile acknowledgement with invalid header revision %s",
  async (header) => {
    const transport = vi.fn()
      .mockResolvedValueOnce(new Response("null", { headers: { "X-Workouts-Revision": "0" } }))
      .mockResolvedValueOnce(new Response("{}", { headers: header == null ? {} : { "X-Workouts-Revision": header } }));
    const api = createWorkoutsApi("https://example.test", async () => "synthetic", transport);
    await api.profileSnapshot();
    await expect(api.saveProfileSnapshot({ adult_confirmed: true } as import("./models").TrainingProfile, 0, 1))
      .rejects.toMatchObject({ status: 428 });
    expect(api.profileRevision()).toBe(0);
  }
);

it("does not start a profile write when its paired revision is absent", async () => {
  const transport = vi.fn();
  const api = createWorkoutsApi("https://example.test", async () => "synthetic", transport);
  await expect(api.saveProfileSnapshot({} as import("./models").TrainingProfile, null, 1)).rejects.toMatchObject({ status: 428 });
  expect(transport).not.toHaveBeenCalled();
});


it("uploads cover multipart with exact frozen identity and account headers, while leaving the boundary to the transport", async () => {
  const transport = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: "workout", generation: 7, revision: 5,
    content: { title: "Original", cover_origin: "user", source_thumbnail_url: "https://example.test/cover" } })));
  const api = createWorkoutsApi("https://example.test", async () => "synthetic", transport,
    { owner: "owner", binding: "binding", currentBinding: () => "binding" });
  const body = new FormData(); body.append("image", new Blob(["exact image bytes"], { type: "image/jpeg" }), "workout-cover.jpg");
  const result = await api.uploadWorkoutCover({ id: "workout", revision: 4, generation: 7 }, body, "frozen-uuid");
  expect(transport.mock.calls[0][0]).toBe("https://example.test/api/v1/workouts/library/workout/cover?expected_revision=4");
  expect(transport.mock.calls[0][1].body).toBe(body);
  expect(transport.mock.calls[0][1].headers).toEqual({ Authorization: "Bearer synthetic", "X-Hafa-Account-ID": "owner",
    "X-Workouts-Generation": "7", "Idempotency-Key": "frozen-uuid" });
  expect(result.cover_origin).toBe("user"); expect(result.revision).toBe(5);
});

it("explicit account onboarding uses the shared authenticated endpoint without enrollment headers", async () => {
  const transport = vi.fn(async () => Response.json({ status: "created", app_user_id: "app_owner" }));
  const api = createWorkoutsApi("https://service.example", async () => "token", transport);
  await expect(api.onboard("cmi_" + "a".repeat(64))).resolves.toEqual({ status: "created", app_user_id: "app_owner" });
  expect(transport).toHaveBeenCalledWith("https://service.example/api/auth/clerk-transition/onboard", expect.objectContaining({
    method: "POST", body: JSON.stringify({ installation_id: "cmi_" + "a".repeat(64), intent: "create_account" }),
    headers: { Authorization: "Bearer token", "Content-Type": "application/json" },
  }));
});

it("surfaces the expired source cover instruction when scheduling and keeps other validation details private", async () => {
  const transport = vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify({ detail: "Source cover expired; save the workout without its cover" }), { status: 422 }))
    .mockResolvedValueOnce(new Response(JSON.stringify({ detail: "internal validation detail" }), { status: 422 }));
  const api = createWorkoutsApi("https://example.test", async () => "token", transport);
  await expect(api.scheduleOnce({} as never, 1)).rejects.toMatchObject({ message: "Source cover expired; save the workout without its cover", status: 422 });
  await expect(api.scheduleOnce({} as never, 1)).rejects.toMatchObject({ message: "Some details could not be saved. Review your entries and try again.", status: 422 });
});
it("allows two minutes for authenticated class image/PDF uploads while ordinary imports keep their deadline", async () => {
  const timer = vi.spyOn(globalThis, "setTimeout");
  const transport = vi.fn().mockImplementation(async () => new Response("{}", { status: 202 }));
  const api = createWorkoutsApi("https://example.test", async () => "synthetic", transport, {
    owner: "owner", binding: "bound", currentBinding: () => "bound",
  });
  try {
    for (const kind of ["document", "images"] as const) {
      timer.mockClear();
      await api.startImport("class", { kind, class_parts: true, ai_consent: true }, 1, { auto_save: false, is_public: false });
      expect(timer).toHaveBeenCalledWith(expect.any(Function), 120000);
    }
    timer.mockClear();
    await api.startImport("ordinary", { kind: "text", text: "Squats", ai_consent: true }, 1);
    expect(timer).toHaveBeenCalledWith(expect.any(Function), 20000);
  } finally { timer.mockRestore(); }
});

it("releases a queued sync after token acquisition stalls so Retry sends the same session", async () => {
  const { createTrainingStore } = await import("./training");
  const { nov17Class } = await import("./fixtures/nov17-class");
  const { startPart } = await import("./class-session");
  const { endClass } = await import("./class-training");
  vi.useFakeTimers();
  try {
    const data = new Map<string, string>();
    const store = createTrainingStore({ getItem: async (k) => data.get(k) ?? null, setItem: async (k, v) => { data.set(k, v); }, removeItem: async () => {} }, "owner", 1);
    await store.load(); await store.start(nov17Class, { workout_id: nov17Class.id, workout_revision: 1 }, "stalled");
    await store.classAct(startPart); await store.classAct(endClass); await store.finish("partial", undefined, "keep", "general_fitness");
    const getToken = vi.fn<() => Promise<string>>().mockImplementationOnce(() => new Promise(() => {})).mockResolvedValue("token");
    const transport = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify({ id: "saved", generation: 1, client_session_id: "stalled", content: { prescription_snapshot: nov17Class } })));
    const api = createWorkoutsApi("https://example.test", getToken, transport);
    const first = store.sync(api.saveSession);
    await vi.advanceTimersByTimeAsync(20_001); await first;
    expect(transport).not.toHaveBeenCalled();
    expect(store.snapshot().history[0].state).toBe("queued");
    await store.retry("stalled"); await store.sync(api.saveSession);
    expect(transport).toHaveBeenCalledOnce();
    expect(JSON.parse(String(transport.mock.calls[0][1]!.body))).toMatchObject({ client_session_id: "stalled" });
    expect(store.snapshot().history[0]).toMatchObject({ state: "synced", synced_id: "saved" });
  } finally { vi.useRealTimers(); }
});

it("never uploads watch heart rate at the API boundary while preserving its Health identity", async () => {
  const transport = vi.fn(async (_url: RequestInfo | URL, options?: RequestInit) => {
    const sent = JSON.parse(String(options?.body));
    return new Response(JSON.stringify({ id: "saved", generation: 1, client_session_id: sent.client_session_id,
      content: { ...sent, prescription_snapshot: { title: "Watch fixture" } } }));
  });
  const api = createWorkoutsApi("https://example.test", async () => "synthetic", transport);
  const request = { client_session_id: "watch", workout_id: "workout", workout_revision: 1,
    started_at: "2026-11-17T00:00:00Z", finished_at: "2026-11-17T00:15:00Z", status: "completed" as const,
    actuals: [], recorded_on: "watch" as const, apple_workout_uuid: "health-id",
    heart_rate: { avg: 145, max: 172, source: "apple_watch" as const } };
  await api.saveSession(request, 1);
  const sent = JSON.parse(String(transport.mock.calls[0][1]?.body));
  expect(sent).not.toHaveProperty("heart_rate"); expect(sent.recorded_on).toBe("watch");
  expect(sent.apple_workout_uuid).toBe("health-id"); expect(request.heart_rate.avg).toBe(145);
});

it.each([200, 401, 503])("refreshes only an HTTP 401 (final status %i)", async (status) => {
  const first = status === 503 ? 503 : 401;
  const getToken = vi.fn().mockResolvedValueOnce("cached").mockResolvedValueOnce("fresh");
  const transport = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: first }))
    .mockResolvedValueOnce(new Response(status === 200 ? "[]" : null, { status }));
  const request = createWorkoutsApi("https://example.test", getToken, transport).library();
  if (status === 200) await expect(request).resolves.toEqual([]);
  else await expect(request).rejects.toMatchObject({
    status,
    message: expect.stringContaining(status === 401 ? "Your session expired" : "unavailable"),
  });
  expect(transport).toHaveBeenCalledTimes(first === 401 ? 2 : 1);
  if (first === 401) {
    expect(getToken).toHaveBeenLastCalledWith({ skipCache: true });
    expect(transport.mock.calls[1][1].headers.Authorization).toBe("Bearer fresh");
  } else expect(getToken).toHaveBeenCalledTimes(1);
});

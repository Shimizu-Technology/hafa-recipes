import { describe, it, expect, vi } from "vitest";
import { createBabyApi, type Fence } from "./api";
import { optimisticRecord, type Bootstrap, type RecordWrite } from "./models";

// Synthetic fixtures only (#1114): no real people, children or records.
const personal = "space-personal-synth", family = "space-family-synth", otherFamily = "space-family-other-synth";
const bootstrap = (extra: Partial<Bootstrap> = {}): Bootstrap => ({
  generation: 3,
  active: true,
  personal_space_id: personal,
  spaces: [
    { id: personal, kind: "personal", role: "parent", generation: 3, access_version: 1 },
    { id: family, kind: "family", role: "parent", generation: 2, access_version: 4 },
  ],
  children: [],
  ai_available: false,
  profile: { display_name: "Parent Synth", timezone: "UTC", ai_consent: false },
  labor_links_available: true,
  labor_writes_available: true,
  ...extra,
});
const familyFence: Fence = { generation: 2, space_id: family };
// A Build 85 family check, as its outbox kept it: the family child and the family fence, never retargeted.
const step: RecordWrite = {
  id: "rec-step-synth",
  kind: "journal",
  title: "Check",
  body: "Synthetic check note",
  child_id: "child-family-synth",
  occurred_at: "2026-12-01T10:00:00Z",
  data: { birth_step: "check", check: { dilation_cm: 4 } } as RecordWrite["data"],
};
const header = (call: Parameters<typeof fetch>, name: string) =>
  (call[1]?.headers as Record<string, string> | undefined)?.[name];

function setup(initial: Bootstrap | undefined = bootstrap()) {
  let held: Bootstrap | undefined = initial, answer: Bootstrap | undefined = initial, live = true;
  const transport = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
    if (String(url).endsWith("/bootstrap") || String(url).endsWith("/enroll")) return Response.json(answer);
    if (init?.method === "DELETE") return new Response(null, { status: 204 });
    return Response.json(optimisticRecord(step));
  });
  const api = createBabyApi("https://service.example", async () => "token", () => live, transport, () => held);
  return {
    api, transport,
    hold: (value: Bootstrap | undefined) => { held = value; },
    answer: (value: Bootstrap | undefined) => { answer = value; held = value; },
    signOut: () => { live = false; },
    labor: () => transport.mock.calls.filter(([url]) => !String(url).endsWith("/bootstrap")).map((call) => header(call, "X-Baby-Labor")),
  };
}
const chain = async (api: ReturnType<typeof createBabyApi>, fence: Fence = familyFence) => {
  await api.save(step, fence);
  await api.save({ ...step, body: "Synthetic check note, later", revision: 1 }, fence);
  await api.remove({ ...optimisticRecord(step), revision: 2 }, fence);
};

describe("private labor writes (#1114)", () => {
  it("sends X-Baby-Labor: 1 on a family birth step create, edit and delete with the Build 85 request unchanged", async () => {
    const { api, transport, labor } = setup();
    await api.bootstrap();
    transport.mockClear();
    await chain(api);
    const [create, edit, remove] = transport.mock.calls;
    expect(labor()).toEqual(["1", "1", "1"]);
    // Same mutation chain shape as without the capability: ids, child, body, fence.
    expect([create[1]?.method, edit[1]?.method, remove[1]?.method]).toEqual(["POST", "PATCH", "DELETE"]);
    expect(String(create[0])).toBe("https://service.example/api/v1/baby/records");
    expect(String(edit[0])).toBe("https://service.example/api/v1/baby/records/rec-step-synth");
    expect(String(remove[0])).toBe("https://service.example/api/v1/baby/records/rec-step-synth?revision=2");
    expect(JSON.parse(String(create[1]?.body))).toEqual({
      id: "rec-step-synth", kind: "journal", title: "Check", body: "Synthetic check note", child_id: "child-family-synth",
      occurred_at: "2026-12-01T10:00:00Z", data: { birth_step: "check", check: { dilation_cm: 4 } },
    });
    expect(JSON.parse(String(edit[1]?.body))).toEqual({
      title: "Check", body: "Synthetic check note, later", child_id: "child-family-synth",
      occurred_at: "2026-12-01T10:00:00Z", data: { birth_step: "check", check: { dilation_cm: 4 } }, revision: 1,
    });
    expect(remove[1]?.body).toBeUndefined();
    for (const call of [create, edit, remove]) {
      expect(header(call, "X-Baby-Space")).toBe(family);
      expect(header(call, "X-Baby-Generation")).toBe("2");
      expect(header(call, "X-Baby-Client")).toBe("3");
      expect(header(call, "Idempotency-Key")).toBeUndefined();
    }
  });

  it("serializes the same request without the header when writes aren't granted", async () => {
    const granted = setup(), withheld = setup(bootstrap({ labor_writes_available: undefined }));
    await granted.api.bootstrap();
    await withheld.api.bootstrap();
    granted.transport.mockClear();
    withheld.transport.mockClear();
    await chain(granted.api);
    await chain(withheld.api);
    expect(withheld.labor()).toEqual([undefined, undefined, undefined]);
    const strip = (call: Parameters<typeof fetch>) => {
      const { [ "X-Baby-Labor" ]: _, ...headers } = call[1]?.headers as Record<string, string>;
      return [String(call[0]), call[1]?.method, call[1]?.body, headers];
    };
    expect(withheld.transport.mock.calls.map(strip)).toEqual(granted.transport.mock.calls.map(strip));
  });

  it("keeps writes off for every birth step kind of mixed save, any step, when the bootstrap is older or says no", async () => {
    for (const extra of [
      { labor_writes_available: undefined },
      { labor_writes_available: false },
      { labor_links_available: false },
      { labor_links_available: undefined },
      { active: false },
      { spaces: undefined, personal_space_id: undefined },
    ] as Partial<Bootstrap>[]) {
      const { api, transport, labor } = setup(bootstrap(extra));
      await api.bootstrap();
      transport.mockClear();
      for (const birth_step of ["check", "labor", "sent_home", "other", "checked_in"])
        await api.save({ ...step, data: { birth_step } as RecordWrite["data"] }, familyFence);
      expect(labor().every((value) => value === undefined)).toBe(true);
    }
  });

  it("reads alone never enable writes", async () => {
    const { api, transport, labor } = setup(bootstrap({ labor_writes_available: undefined }));
    await api.bootstrap();
    expect(api.laborLinksAvailable()).toBe(true);
    transport.mockClear();
    await api.record("rec-step-synth");
    await chain(api);
    expect(labor()).toEqual(["1", undefined, undefined, undefined]);
  });

  it("never trusts a held bootstrap that this client didn't just fetch", async () => {
    const { api, transport, labor } = setup();
    await chain(api);
    expect(labor()).toEqual([undefined, undefined, undefined]);
    expect(transport).toHaveBeenCalledTimes(3);
  });

  it("needs the held bootstrap to agree, and an exact live parent family fence", async () => {
    const { api, transport, labor, hold } = setup();
    await api.bootstrap();
    transport.mockClear();
    // Personal, a bare generation, another family, a stale generation: none qualify.
    await api.save(step, 3);
    await api.save(step, { generation: 3, space_id: personal });
    await api.save(step, { generation: 2, space_id: otherFamily });
    await api.save(step, { generation: 1, space_id: family });
    await api.save({ ...step, space_id: family, generation: 1 }, 3);
    // The held copy losing the flag, the links or the parent role takes writes back at once.
    hold(bootstrap({ labor_writes_available: undefined }));
    await api.save(step, familyFence);
    hold(bootstrap({ labor_links_available: false }));
    await api.save(step, familyFence);
    hold(bootstrap({ spaces: [
      { id: personal, kind: "personal", role: "parent", generation: 3, access_version: 1 },
      { id: family, kind: "family", role: "caregiver", generation: 2, access_version: 5 },
    ] }));
    await api.save(step, familyFence);
    hold(undefined);
    await api.save(step, familyFence);
    expect(labor().every((value) => value === undefined)).toBe(true);
    // The row's own fence still qualifies once everything agrees.
    hold(bootstrap());
    await api.save({ ...step, space_id: family, generation: 2 }, 3);
    expect(labor().at(-1)).toBe("1");
  });

  it("only birth step journal saves ask, never other kinds, plain journal or generic writes", async () => {
    const { api, transport, labor } = setup();
    await api.bootstrap();
    transport.mockClear();
    await api.save({ ...step, data: {} }, familyFence);
    await api.save({ ...step, data: { birth_step: "" } as unknown as RecordWrite["data"] }, familyFence);
    await api.save({ ...step, kind: "contraction", data: { birth_step: "labor" } as RecordWrite["data"] }, familyFence);
    await api.remove({ ...optimisticRecord({ ...step, data: {} }), revision: 1 }, familyFence);
    await api.moveRecord({ ...optimisticRecord(step), revision: 1 }, personal, familyFence);
    await api.request("/records", "POST", step, familyFence);
    expect(labor().every((value) => value === undefined)).toBe(true);
  });

  it("a later bootstrap saying no, or one under way or failed, takes writes back", async () => {
    const { api, transport, labor, answer } = setup();
    await api.bootstrap();
    answer(bootstrap({ labor_writes_available: undefined }));
    await api.bootstrap();
    transport.mockClear();
    await api.save(step, familyFence);
    expect(labor()).toEqual([undefined]);

    answer(bootstrap());
    await api.bootstrap();
    transport.mockImplementationOnce(async () => new Response("down", { status: 503 }));
    await expect(api.bootstrap()).rejects.toMatchObject({ status: 503 });
    transport.mockClear();
    await api.save(step, familyFence);
    transport.mockImplementationOnce(async () => { throw new TypeError("offline"); });
    await expect(api.bootstrap()).rejects.toMatchObject({ status: 0 });
    await api.save(step, familyFence);
    expect(labor()).toEqual([undefined, undefined]);
  });

  it("a racing bootstrap can't grant writes while a newer one is out, or after it", async () => {
    const { api, transport, labor } = setup();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const later = bootstrap({ labor_writes_available: undefined });
    await api.bootstrap();
    transport
      .mockImplementationOnce(async () => Response.json(bootstrap()))
      .mockImplementationOnce(async () => { await gate; return Response.json(later); });
    const first = api.bootstrap(), second = api.bootstrap();
    await first;
    transport.mockClear();
    await api.save(step, familyFence);
    release();
    await second;
    await api.save(step, familyFence);
    expect(labor()).toEqual([undefined, undefined]);

    // The older answer arriving last is stopped and grants nothing.
    const { api: other, transport: wire, labor: otherLabor } = setup();
    let hold!: () => void;
    const slow = new Promise<void>((resolve) => { hold = resolve; });
    await other.bootstrap();
    wire
      .mockImplementationOnce(async () => { await slow; return Response.json(bootstrap()); })
      .mockImplementationOnce(async () => Response.json(bootstrap({ labor_writes_available: false })));
    const older = other.bootstrap(), newer = other.bootstrap();
    await newer;
    hold();
    await expect(older).rejects.toMatchObject({ status: 410 });
    wire.mockClear();
    await other.save(step, familyFence);
    expect(otherLabor()).toEqual([undefined]);
  });

  it("reset, enroll, a /changes fence and sign out end the grant", async () => {
    for (const end of ["erase", "enroll", "fence"] as const) {
      const { api, transport, labor } = setup();
      await api.bootstrap();
      if (end === "erase") await api.erase(3);
      if (end === "enroll") await api.enroll(3);
      if (end === "fence") api.fenceBootstraps();
      transport.mockClear();
      await api.save(step, familyFence).catch(() => undefined);
      expect(labor()).toEqual([undefined]);
    }
    const { api, transport, signOut } = setup();
    await api.bootstrap();
    transport.mockClear();
    signOut();
    await expect(api.save(step, familyFence)).rejects.toMatchObject({ status: 409 });
    expect(transport).not.toHaveBeenCalled();
  });

  it("a generation change ends the grant until a fresh bootstrap names the new one", async () => {
    const { api, transport, labor, answer } = setup();
    await api.bootstrap();
    const moved = bootstrap({ spaces: [
      { id: personal, kind: "personal", role: "parent", generation: 3, access_version: 1 },
      { id: family, kind: "family", role: "parent", generation: 3, access_version: 1 },
    ] });
    answer(moved);
    await api.bootstrap();
    transport.mockClear();
    await api.save(step, familyFence);
    await api.save(step, { generation: 3, space_id: family });
    expect(labor()).toEqual([undefined, "1"]);
  });
});

it.each([false, true])("stops a private save if bootstrap withdraws writes during token fetch (401 retry %s)", async retry => {
  let held = bootstrap();
  const token = vi.fn(async () => "token");
  const transport = vi.fn<typeof fetch>(async url =>
    Response.json(String(url).endsWith("/bootstrap") ? held : optimisticRecord(step)));
  const api = createBabyApi("https://service.example", token, () => true, transport, () => held);
  await api.bootstrap();
  let release!: (value: string) => void, started!: () => void;
  const waiting = new Promise<void>(resolve => { started = resolve; });
  if (retry) {
    token.mockResolvedValueOnce("token");
    transport.mockResolvedValueOnce(new Response(null, { status: 401 }));
  }
  token.mockImplementationOnce(() => new Promise<string>(resolve => { release = resolve; started(); }));
  const saving = api.save(step, familyFence);
  await waiting;
  held = bootstrap({ labor_writes_available: false });
  await api.bootstrap();
  release("refreshed");
  await expect(saving).rejects.toMatchObject({ status: 503 });
  const writes = transport.mock.calls.filter(([url]) => String(url).endsWith("/records"));
  expect(writes).toHaveLength(retry ? 1 : 0);
  if (retry) expect(header(writes[0], "X-Baby-Labor")).toBe("1");
});

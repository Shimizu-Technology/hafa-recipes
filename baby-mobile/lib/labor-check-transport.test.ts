import { applyChanges } from "./changes";
import { describe, expect, it, vi } from "vitest";
import { createBabyApi } from "./api";
import { buildLaborCheckRequest, type LaborCheckDraft, type QueuedLaborCheck } from "./labor-check-request";
import { laborCheckHeldMessages, laborCheckRetryMessages } from "./labor-check-transport";
import { emptyState, optimisticRecord, type BabyRecord, type Bootstrap, type DeviceState } from "./models";

// Synthetic identities and text only (#1114).
const personalId = "00000000-0000-4000-8000-000000000011";
const familyId = "00000000-0000-4000-8000-000000000012";
const familyChildId = "00000000-0000-4000-8000-000000000013";
const ownChildId = "00000000-0000-4000-8000-000000000014";
const arrivalId = "00000000-0000-4000-8000-000000000015";
const recordId = "00000000-0000-4000-8000-000000000016";
const operationId = "00000000-0000-4000-8000-000000000017";
const author = "user-synth-author";
const key = `mk1_${"a".repeat(64)}`;
const rejoinedKey = `mk1_${"b".repeat(64)}`;
const note = "Synthetic private note";
const url = "https://service.example/api/v1/baby/labor/checks";

const personal = { id: personalId, kind: "personal", role: "parent", generation: 1, access_version: 1 } as const;
const family = { id: familyId, kind: "family", role: "parent", generation: 2, access_version: 3, membership_key: key } as const;
const boot = (patch: Partial<Bootstrap> = {}): Bootstrap => ({
  generation: 1, personal_space_id: personalId, active: true, ai_available: false,
  labor_links_available: true, labor_writes_available: true,
  profile: { display_name: "", timezone: "UTC", ai_consent: false },
  spaces: [personal, family],
  children: [
    { id: familyChildId, name: "Synthetic baby", revision: 1, space_id: familyId, generation: 2 },
    { id: ownChildId, name: "Synthetic own baby", revision: 1, space_id: personalId, generation: 1 },
  ],
  ...patch,
});
const arrival: BabyRecord = {
  ...optimisticRecord({
    id: arrivalId, kind: "journal", title: "Checked in", body: "", child_id: familyChildId,
    occurred_at: "2026-12-13T13:00:00.000Z", data: { birth_step: "checked_in" },
  }),
  space_id: familyId, generation: 2,
};
const draft = (patch: Partial<LaborCheckDraft> = {}): LaborCheckDraft => ({
  operationId, recordId, childId: familyChildId, eventTimezone: "Pacific/Guam",
  occurredAt: "2026-12-14T00:30:00+10:00", title: "Check", body: note,
  check: { dilation_cm: 4 }, phase: "pre_delivery", timePrecision: "exact", visitId: arrivalId, ...patch,
});
function queue(state: DeviceState, input = draft()): QueuedLaborCheck {
  const result = buildLaborCheckRequest(state, input, [arrival]);
  if (!result.ok) throw new Error(result.reason);
  return result.queued;
}
/** What #1189 answers: the stored personal original in the queued zone, with its author-only association. */
const reply = (queued: QueuedLaborCheck, patch: Record<string, unknown> = {}) => {
  const { record, association, event_timezone, personal_space_id, personal_generation } = queued.body;
  return {
    ...record, data: { provenance: "caregiver_observation" as const, attachment_ids: [], ...record.data },
    occurred_at: "2026-12-14T00:30:00+10:00", event_timezone, revision: 1,
    created_at: "2026-12-13T14:31:00Z", updated_at: "2026-12-13T14:31:00Z",
    space_id: personal_space_id, generation: personal_generation, created_by: author,
    labor_association: { access_version: queued.access_version, revision: 1, ...association },
    ...patch,
  };
};

function setup(patch: Partial<Bootstrap> = {}) {
  let state: DeviceState = { ...emptyState(), bootstrap: boot(patch) };
  let answers: (() => Promise<Response>)[] = [], live = true;
  const token = vi.fn(async (_options?: { skipCache: boolean }): Promise<string | null> => "token-synth");
  const signIn = vi.fn();
  const transport = vi.fn<typeof fetch>().mockImplementation(async (input) => {
    if (String(input).endsWith("/bootstrap")) return Response.json(state.bootstrap);
    const next = answers.shift();
    if (!next) throw new Error("unexpected request");
    return next();
  });
  const api = createBabyApi("https://service.example", (options) => token(options), () => live, transport,
    () => state.bootstrap, signIn);
  const sends = () => transport.mock.calls.filter(([input]) => String(input) === url);
  return {
    api, transport, token, signIn, sends,
    get state() { return state; },
    set: (next: DeviceState) => { state = next; },
    answer: (...next: (() => Promise<Response>)[]) => { answers = next; },
    signOut: () => { live = false; },
    send: (queued: QueuedLaborCheck, who = author) => api.laborCheck(queued, () => state, who),
  };
}
const json = (value: unknown, status = 200) => async () => Response.json(value, { status });
const ready = async (patch: Partial<Bootstrap> = {}) => {
  const phone = setup(patch);
  await phone.api.bootstrap();
  phone.transport.mockClear();
  phone.token.mockClear();
  return phone;
};

describe("sendLaborCheck (#1114)", () => {
  it("sends the queued family check once, unchanged, with only the labor headers, and returns the verified original", async () => {
    const phone = await ready();
    const queued = queue(phone.state);
    phone.answer(json(reply(queued)));
    const result = await phone.send(queued);
    expect(result).toMatchObject({ status: "saved", record: { id: recordId, child_id: null, space_id: personalId } });
    const [[target, init]] = phone.sends();
    expect(phone.transport).toHaveBeenCalledTimes(1);
    expect(target).toBe(url);
    expect(init?.method).toBe("POST");
    expect(init?.body).toBe(JSON.stringify(queued.body));
    expect(JSON.parse(String(init?.body))).toEqual(queued.body);
    expect(JSON.parse(String(init?.body)).membership_key).toBe(key);
    expect(init?.headers).toEqual({
      Authorization: "Bearer token-synth", "Content-Type": "application/json", "X-Baby-Client": "3", "X-Baby-Labor": "1",
    });
    expect(phone.signIn).toHaveBeenLastCalledWith(false);
  });

  it("sends a personal child's check with no membership key", async () => {
    const phone = await ready();
    const queued = queue(phone.state, draft({ childId: ownChildId, visitId: null }));
    phone.answer(json(reply(queued)));
    expect((await phone.send(queued)).status).toBe("saved");
    expect("membership_key" in JSON.parse(String(phone.sends()[0][1]?.body))).toBe(false);
  });

  it("keeps a lost reply retryable and resends byte-identical text, which replays to one original", async () => {
    const phone = await ready();
    const queued = queue(phone.state);
    phone.answer(async () => { throw new TypeError("network lost"); });
    expect(await phone.send(queued)).toEqual({ status: "retry", reason: "offline", message: laborCheckRetryMessages.offline });
    phone.answer(json(reply(queued)));
    expect((await phone.send(queued)).status).toBe("saved");
    const [first, second] = phone.sends();
    expect(second[1]?.body).toBe(first[1]?.body);
  });

  it.each(["record", "check"])("clears an intervening refusal when %s starts a fresh retry", async kind => {
    const phone = await ready(), queued = queue(phone.state);
    let release!: (response: Response) => void;
    const first = new Promise<Response>(resolve => { release = resolve; });
    const started = vi.fn(() => first);
    phone.answer(started, json({}, 401), json({}, 401), json(kind === "check" ? reply(queued) : { id: recordId }));
    const pending = kind === "check" ? phone.send(queued) : phone.api.record(recordId);
    await vi.waitFor(() => expect(started).toHaveBeenCalledOnce());
    await expect(phone.api.record(recordId)).rejects.toMatchObject({ status: 401 });
    expect(phone.signIn).toHaveBeenLastCalledWith(true);
    release(new Response(null, { status: 401 }));
    await pending;
    expect(phone.signIn).toHaveBeenLastCalledWith(false);
  });

  it("retries a 401 with a fresh token and the same text", async () => {
    const phone = await ready();
    const queued = queue(phone.state);
    phone.answer(async () => new Response(null, { status: 401 }), json(reply(queued)));
    expect((await phone.send(queued)).status).toBe("saved");
    expect(phone.token.mock.calls).toEqual([[undefined], [{ skipCache: true }]]);
    const [first, second] = phone.sends();
    expect(second[1]?.body).toBe(first[1]?.body);
  });

  it("holds a rejoin that lands during the 401 retry's token wait, without a second send", async () => {
    const phone = await ready();
    const queued = queue(phone.state);
    phone.answer(async () => new Response(null, { status: 401 }));
    phone.token.mockImplementationOnce(async () => "token-synth").mockImplementationOnce(async () => {
      phone.set({ ...phone.state, changes: { cursor: {}, access: { [familyId]: 4 }, memberships: { [familyId]: rejoinedKey } } });
      return "token-synth-fresh";
    });
    expect(await phone.send(queued)).toEqual({ status: "held", reason: "stale", message: laborCheckHeldMessages.stale });
    expect(phone.sends()).toHaveLength(1);
  });

  it.each([
    ["erase and re-enrol", (s: DeviceState) => ({ ...s, bootstrap: { ...s.bootstrap!, generation: 2, spaces: [{ ...personal, generation: 2 }, family] } }), "held"],
    ["demotion to caregiver", (s: DeviceState) => ({ ...s, bootstrap: { ...s.bootstrap!, spaces: [personal, { ...family, role: "caregiver" as const }] } }), "held"],
    ["membership key pending", (s: DeviceState) => ({ ...s, changes: { cursor: {}, access: { [familyId]: 4 } } }), "retry"],
    ["writes withdrawn", (s: DeviceState) => ({ ...s, bootstrap: { ...s.bootstrap!, labor_writes_available: false } }), "retry"],
  ])("rechecks after the first token wait: %s sends nothing", async (_name, change, status) => {
    const phone = await ready();
    const queued = queue(phone.state);
    phone.token.mockImplementationOnce(async () => {
      phone.set(change(phone.state));
      return "token-synth";
    });
    expect((await phone.send(queued)).status).toBe(status);
    expect(phone.sends()).toHaveLength(0);
  });

  it("needs this client's live write grant, not just a held bootstrap", async () => {
    const unfetched = setup();
    const queued = queue(unfetched.state);
    expect(await unfetched.send(queued)).toMatchObject({ status: "retry", reason: "writes_unavailable" });
    expect(unfetched.transport).not.toHaveBeenCalled();

    const fenced = await ready();
    fenced.api.fenceBootstraps();
    expect(await fenced.send(queue(fenced.state))).toMatchObject({ status: "retry", reason: "writes_unavailable" });

    const granted = await ready();
    const queued2 = queue(granted.state);
    // Something newer than the granting bootstrap lands while the token is pending; the held copy still says yes.
    granted.token.mockImplementationOnce(async () => { granted.api.fenceBootstraps(); return "token-synth"; });
    expect(await granted.send(queued2)).toMatchObject({ status: "retry", reason: "writes_unavailable" });
    expect(granted.sends()).toHaveLength(0);
  });

  it("stops on an account switch or a new Baby space during the token wait", async () => {
    const switched = await ready();
    const queued = queue(switched.state);
    switched.token.mockImplementationOnce(async () => { switched.signOut(); return "token-synth"; });
    expect(await switched.send(queued)).toMatchObject({ status: "retry", reason: "access_changed" });
    expect(switched.sends()).toHaveLength(0);

    const enrolled = await ready();
    enrolled.token.mockImplementationOnce(async () => {
      void enrolled.api.enroll(1).catch(() => undefined);
      return "token-synth";
    });
    expect(await enrolled.send(queue(enrolled.state))).toMatchObject({ status: "retry", reason: "access_changed" });
    expect(enrolled.sends()).toHaveLength(0);
  });

  it("sends what was queued even if the caller's copy changes while the token is pending", async () => {
    const phone = await ready();
    const queued = queue(phone.state);
    const original = JSON.stringify(queued.body);
    phone.token.mockImplementationOnce(async () => {
      queued.body.record.body = "Changed while waiting";
      queued.body.membership_key = rejoinedKey;
      return "token-synth";
    });
    phone.answer(json(reply(JSON.parse(JSON.stringify({ ...queued, body: JSON.parse(original) })))));
    expect((await phone.send(queued)).status).toBe("saved");
    expect(phone.sends()[0][1]?.body).toBe(original);
  });

  it("stops when a bootstrap during a token wait sees a rejoin before the held state catches up", async () => {
    const phone = await ready();
    const queued = queue(phone.state);
    phone.token.mockImplementationOnce(async () => {
      const held = phone.state;
      phone.set({ ...held, bootstrap: boot({ spaces: [personal, { ...family, membership_key: rejoinedKey, access_version: 4 }] }) });
      await phone.api.bootstrap();
      phone.set(held);
      return "token-synth";
    });
    expect(await phone.send(queued)).toMatchObject({ status: "retry", reason: "writes_unavailable" });
    expect(phone.sends()).toHaveLength(0);
  });

  it("rejects an unreadable restored body without throwing or sending", async () => {
    const phone = await ready();
    const broken = { ...queue(phone.state), body: null } as unknown as QueuedLaborCheck;
    expect(await phone.send(broken)).toMatchObject({ status: "held", reason: "invalid" });
    expect(phone.sends()).toHaveLength(0);
  });

  it("does not return an old family association after rejoining during the request", async () => {
    const phone = await ready();
    const queued = queue(phone.state);
    phone.answer(async () => {
      phone.set({ ...phone.state, changes: { cursor: {}, access: { [familyId]: 4 }, memberships: { [familyId]: rejoinedKey } } });
      return Response.json(reply(queued));
    });
    expect(await phone.send(queued)).toMatchObject({ status: "held", reason: "stale" });
  });

  it("checks explicit provenance without changing the request", async () => {
    const phone = await ready();
    const queued = queue(phone.state, draft({ provenance: "clinician_instruction" }));
    phone.answer(json(reply(queued)));
    expect((await phone.send(queued)).status).toBe("saved");
  });

  it("holds a tampered restore, or a missing author, without sending", async () => {
    const phone = await ready();
    const queued = queue(phone.state);
    const tampered = { ...queued, body: { ...queued.body, record: { ...queued.body.record, child_id: familyChildId } } };
    expect(await phone.send(tampered as unknown as QueuedLaborCheck)).toMatchObject({ status: "held", reason: "invalid" });
    expect(await phone.send(queued, "")).toMatchObject({ status: "held", reason: "invalid" });
    expect(phone.transport).not.toHaveBeenCalled();
  });

  it.each([
    [503, "Private checks aren't available yet. Retry later.", "retry", "writes_unavailable"],
    [500, "Internal synthetic failure", "retry", "server"],
    [429, "Slow down", "retry", "rate_limited"],
    [409, "Baby access changed. Refresh and try again.", "retry", "access_changed"],
    [409, "Family membership changed after this check was queued", "held", "conflict"],
    [409, "Baby data was reset after this check was queued", "held", "conflict"],
    [404, "Item unavailable", "held", "unavailable"],
    [403, "Baby labor capability is required", "held", "refused"],
    [422, `Enter valid check details: ${note}`, "held", "invalid"],
  ])("maps %i to a content-free outcome", async (code, detail, status, reason) => {
    const phone = await ready();
    phone.answer(json({ detail }, code));
    const result = await phone.send(queue(phone.state));
    const messages = status === "retry" ? laborCheckRetryMessages : laborCheckHeldMessages;
    expect(result).toEqual({ status, reason, message: messages[reason as keyof typeof messages] });
    if ("message" in result) expect(result.message).not.toContain(detail);
  });

  it.each(["null", "refusal"])("ignores a late %s token result after switching accounts", async (failure) => {
    const phone = await ready();
    phone.signIn.mockClear();
    phone.token.mockImplementationOnce(async () => {
      phone.signOut();
      if (failure === "refusal") throw { clerkError: true, status: 401 };
      return null;
    });
    expect(await phone.send(queue(phone.state))).toMatchObject({ status: "retry", reason: "access_changed" });
    expect(phone.signIn).not.toHaveBeenCalled();
    expect(phone.sends()).toHaveLength(0);
  });

  it.each([familyId + ":" + arrivalId, arrivalId, familyId + ":" + familyChildId, personalId + ":" + recordId])(
    "holds an in-flight reply after removal of %s", async (removed) => {
      const phone = await ready();
      const queued = queue(phone.state);
      phone.answer(async () => {
        phone.set({ ...phone.state, removed: [removed] });
        return Response.json(reply(queued));
      });
      expect(await phone.send(queued)).toMatchObject({ status: "held", reason: "stale" });
      expect(await phone.send(queued)).toMatchObject({ status: "held", reason: "stale" });
      expect(phone.sends()).toHaveLength(1);
    });

  it("retries an older association after a same-membership reset and accepts the current replay", async () => {
    const phone = await ready();
    const queued = queue(phone.state);
    phone.answer(async () => {
      phone.set({ ...phone.state, changes: { cursor: {}, access: { [familyId]: 4 }, memberships: { [familyId]: key } } });
      return Response.json(reply(queued));
    }, json(reply(queued, { labor_association: { ...queued.body.association, revision: 1, access_version: 4 } })));
    expect(await phone.send(queued)).toMatchObject({ status: "retry", reason: "access_changed" });
    expect((await phone.send(queued)).status).toBe("saved");
    expect(phone.sends()[0][1]?.body).toBe(phone.sends()[1][1]?.body);
  });

  it("keeps an unlinked Check from the feed when the original create reply arrives late", async () => {
    const phone = await ready();
    const queued = queue(phone.state);
    const first = reply(queued);
    phone.answer(async () => {
      const newer = { ...first, revision: 2, labor_association: { ...first.labor_association, revision: 2, visit_id: null } };
      phone.set(applyChanges(phone.state, {
        spaces: [{ ...personal, cursor: 2, has_more: false, reset: false, items: [
          { ...newer, entity: "record", seq: 2 },
        ] }],
        cursor: { [personalId]: 2 }, has_more: false, removed_space_ids: [],
      }, () => operationId).state);
      return Response.json(first);
    });
    const result = await phone.send(queued);
    expect(phone.state.records[0]).toMatchObject({ revision: 2 });
    expect(result).toMatchObject({ status: "held", reason: "stale" });
  });

  it("rejects a delayed old reply once a concurrent response reveals newer access", async () => {
    const phone = await ready();
    const queued = queue(phone.state);
    const first = reply(queued);
    let release!: (value: Response) => void;
    const delayed = new Promise<Response>(resolve => { release = resolve; });
    phone.answer(() => delayed, json({ ...first, labor_association: { ...first.labor_association, access_version: 4 } }));
    const older = phone.send(queued);
    const newer = await phone.send(queued);
    release(Response.json(first));
    expect(newer).toMatchObject({ status: "retry", reason: "access_changed" });
    expect(await older).toMatchObject({ status: "retry", reason: "access_changed" });
    expect(phone.sends()).toHaveLength(2);
  });

  it("keeps the newer grant version even while bootstrap has suspended writes", async () => {
    const phone = await ready();
    const queued = queue(phone.state);
    const first = reply(queued);
    const at = (access_version: number) => Response.json({
      ...first, labor_association: { ...first.labor_association, access_version },
    });
    let release!: (value: Response) => void;
    const delayed = new Promise<Response>(resolve => { release = resolve; });
    let finish!: (token: string) => void;
    let refreshing!: Promise<unknown>;
    phone.answer(() => delayed, async () => {
      phone.token.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
      refreshing = phone.api.bootstrap();
      return at(5);
    });
    const older = phone.send(queued);
    const newer = await phone.send(queued);
    expect(newer.status).toBe("retry");
    phone.set({ ...phone.state, bootstrap: boot({ spaces: [personal, { ...family, access_version: 4 }] }) });
    finish("token-synth");
    await refreshing;
    release(at(4));
    expect(await older).toMatchObject({ status: "retry", reason: "access_changed" });
  });

  it.each([
    "Family membership changed after this check was queued",
    "Baby data was reset after this check was queued",
    "Open Baby and deliberately start a new library before saving",
    "Open Baby to initialize your personal space",
  ])(
    "blocks delayed replies and further sends after the server confirms %s", async (detail) => {
      const phone = await ready();
      const queued = queue(phone.state);
      let release!: (value: Response) => void;
      const delayed = new Promise<Response>(resolve => { release = resolve; });
      phone.answer(() => delayed, json({ detail }, 409));
      const older = phone.send(queued);
      const other = queue(phone.state, draft({ recordId: operationId, operationId: recordId }));
      expect((await phone.send(other)).status).toBe("held");
      release(Response.json(reply(queued)));
      expect(await older).toMatchObject({ status: "held", reason: "stale" });
      expect((await phone.send(queued)).status).toBe("held");
      expect(phone.sends()).toHaveLength(2);
      if (detail.startsWith("Family")) {
        phone.set({ ...phone.state, bootstrap: boot({ spaces: [personal, { ...family, membership_key: rejoinedKey, access_version: 4 }] }) });
        await phone.api.bootstrap();
        const fresh = queue(phone.state);
        phone.answer(json(reply(fresh)));
        expect((await phone.send(fresh)).status).toBe("saved");
      }
    });

  it.each([[404, "Item unavailable"], [409, "Baby data changed; refresh before saving"]] as const)(
    "a family %i leaves an in-flight personal Check alone", async (status, detail) => {
      const phone = await ready();
      const own = queue(phone.state, draft({ childId: ownChildId, visitId: null }));
      const other = queue(phone.state, draft({ recordId: operationId, operationId: recordId }));
      let release!: (value: Response) => void;
      const delayed = new Promise<Response>(resolve => { release = resolve; });
      phone.answer(() => delayed, json({ detail }, status));
      const pending = phone.send(own);
      expect((await phone.send(other)).status).toBe("held");
      release(Response.json(reply(own)));
      expect((await pending).status).toBe("saved");
      expect((await phone.send(other)).status).toBe("held");
      expect(phone.sends()).toHaveLength(2);
    });

  it("keeps an erase refusal across a bootstrap removing an unrelated family", async () => {
    const phone = await ready();
    const own = { childId: ownChildId, visitId: null };
    const first = queue(phone.state, draft(own));
    const second = queue(phone.state, draft({ ...own, recordId: operationId, operationId: recordId }));
    let refuse!: (value: Response) => void, accept!: (value: Response) => void;
    phone.answer(() => new Promise(resolve => { refuse = resolve; }), () => new Promise(resolve => { accept = resolve; }));
    const before = phone.send(first);
    await vi.waitFor(() => expect(phone.sends()).toHaveLength(1));
    phone.set({ ...phone.state, bootstrap: boot({ spaces: [personal] }) });
    await phone.api.bootstrap();
    const after = phone.send(second);
    await vi.waitFor(() => expect(phone.sends()).toHaveLength(2));
    refuse(Response.json({ detail: "Open Baby and deliberately start a new library before saving" }, { status: 409 }));
    expect(await before).toMatchObject({ status: "retry", reason: "access_changed" });
    accept(Response.json(reply(second)));
    expect(await after).toMatchObject({ status: "held", reason: "stale" });
  });

  it("rechecks other in-flight saves for the same family after an unavailable arrival", async () => {
    const phone = await ready();
    const queued = queue(phone.state);
    const second = queue(phone.state, draft({ recordId: operationId, operationId: recordId }));
    let release!: (value: Response) => void;
    const delayed = new Promise<Response>(resolve => { release = resolve; });
    phone.answer(() => delayed, json({ detail: "Item unavailable" }, 404));
    const older = phone.send(queued);
    expect(await phone.send(second)).toMatchObject({ status: "held", reason: "unavailable" });
    release(Response.json(reply(queued)));
    expect(await older).toMatchObject({ status: "retry", reason: "access_changed" });
    // The 404 does not identify which grant, child or visit changed. Let the server decide on replay.
    phone.answer(json({ detail: "Item unavailable" }, 404));
    expect(await phone.send(queued)).toMatchObject({ status: "held", reason: "unavailable" });
    expect(phone.sends()[0][1]?.body).toBe(phone.sends()[2][1]?.body);
  });

  it.each([[404, "Item unavailable"], [409, "This check changed since it was saved"]] as const)(
    "holds a delayed success after a definitive %i on the same operation", async (status, detail) => {
      const phone = await ready();
      const queued = queue(phone.state);
      let release!: (value: Response) => void;
      const delayed = new Promise<Response>(resolve => { release = resolve; });
      phone.answer(() => delayed, json({ detail }, status));
      const older = phone.send(queued);
      expect((await phone.send(structuredClone(queued))).status).toBe("held");
      release(Response.json(reply(queued)));
      expect(await older).toMatchObject({ status: "held", reason: "stale" });
      const other = queue(phone.state, draft({ recordId: operationId, operationId: recordId, visitId: null }));
      phone.answer(json(reply(other)));
      expect((await phone.send(other)).status).toBe("saved");
    });

  it("matches a lowercase removal without changing the uppercase record ID on the wire", async () => {
    const phone = await ready();
    const id = "ABCDEF00-0000-4000-8000-000000000016";
    const queued = queue(phone.state, draft({ recordId: id }));
    phone.answer(async () => {
      phone.set({ ...phone.state, removed: [personalId + ":" + id.toLowerCase()] });
      return Response.json(reply(queued, { id: id.toLowerCase() }));
    });
    expect(await phone.send(queued)).toMatchObject({ status: "held", reason: "stale" });
    expect(phone.sends()[0][1]?.body).toBe(JSON.stringify(queued.body));
  });

  it("remembers the highest concurrent version until the feed catches up", async () => {
    const phone = await ready();
    const queued = queue(phone.state);
    const first = reply(queued);
    const at = (access_version: number) => json({ ...first, labor_association: { ...first.labor_association, access_version } });
    phone.answer(at(4), at(5), at(5));
    const results = await Promise.all([phone.send(queued), phone.send(queued)]);
    expect(results.map(result => result.status)).toEqual(["retry", "retry"]);
    const sync = (version: number) => phone.set({ ...phone.state, changes: {
      cursor: {}, access: { [familyId]: version }, memberships: { [familyId]: key },
    } });
    sync(4);
    expect((await phone.send(queued)).status).toBe("retry");
    expect(phone.sends()).toHaveLength(2);
    sync(5);
    expect((await phone.send(queued)).status).toBe("saved");
  });

  it("does not prompt on a second 401 after the visit was removed", async () => {
    const phone = await ready();
    phone.signIn.mockClear();
    phone.answer(json({}, 401), async () => {
      phone.set({ ...phone.state, removed: [familyId + ":" + arrivalId] });
      return Response.json({}, { status: 401 });
    });
    expect(await phone.send(queue(phone.state))).toMatchObject({ status: "held", reason: "stale" });
    expect(phone.signIn).not.toHaveBeenCalled();
    expect(phone.sends()).toHaveLength(2);
  });

  it("asks to sign in again after a second 401", async () => {
    const phone = await ready();
    phone.answer(async () => new Response(null, { status: 401 }), async () => new Response(null, { status: 401 }));
    expect(await phone.send(queue(phone.state))).toMatchObject({ status: "retry", reason: "sign_in" });
    expect(phone.signIn).toHaveBeenLastCalledWith(true);
  });

  it("asks to sign in when the session is refused, without sending", async () => {
    const phone = await ready();
    phone.token.mockRejectedValueOnce({ clerkError: true, status: 401 });
    expect(await phone.send(queue(phone.state))).toMatchObject({ status: "retry", reason: "sign_in" });
    expect(phone.signIn).toHaveBeenLastCalledWith(true);
    expect(phone.sends()).toHaveLength(0);
  });

  it("keeps a garbled success retryable", async () => {
    const phone = await ready();
    phone.answer(async () => new Response("not json", { status: 200 }));
    expect(await phone.send(queue(phone.state))).toMatchObject({ status: "retry", reason: "server" });
  });

  it.each<[string, (queued: QueuedLaborCheck) => Record<string, unknown>]>([
    ["an unexpected event", (q) => ({ data: { provenance: "caregiver_observation", attachment_ids: [], ...q.body.record.data, event_id: arrivalId } })],
    ["an unexpected file", (q) => ({ data: { provenance: "caregiver_observation", ...q.body.record.data, attachment_ids: [arrivalId] } })],
    ["changed provenance", (q) => ({ data: { attachment_ids: [], ...q.body.record.data, provenance: "clinician_instruction" } })],
    ["a missing creation time", () => ({ created_at: undefined })],
    ["another record", (q) => ({ id: operationId })],
    ["a family child on the original", () => ({ child_id: familyChildId })],
    ["the family space", () => ({ space_id: familyId, generation: 2 })],
    ["another author", () => ({ created_by: "user-synth-partner" })],
    ["shared, not just me", (q) => ({ data: { provenance: "caregiver_observation", attachment_ids: [], ...q.body.record.data, just_me: false } })],
    ["changed details", (q) => ({ data: { provenance: "caregiver_observation", attachment_ids: [], ...q.body.record.data, check: { dilation_cm: 5 } } })],
    ["a visit link on the original", (q) => ({ data: { provenance: "caregiver_observation", attachment_ids: [], ...q.body.record.data, own_event_id: arrivalId } })],
    ["another time", () => ({ occurred_at: "2026-12-14T00:31:00+10:00" })],
    ["another zone", () => ({ event_timezone: "UTC" })],
    ["no association", () => ({ labor_association: undefined })],
    ["another child", (q) => ({ labor_association: { access_version: 3, revision: 1, ...q.body.association, child_id: ownChildId } })],
    ["another visit", (q) => ({ labor_association: { access_version: 3, revision: 1, ...q.body.association, visit_id: null } })],
    ["another phase", (q) => ({ labor_association: { access_version: 3, revision: 1, ...q.body.association, phase: "delivery" } })],
  ])("holds a success naming %s", async (_name, patch) => {
    const phone = await ready();
    const queued = queue(phone.state);
    phone.answer(json(reply(queued, patch(queued))));
    expect(await phone.send(queued)).toEqual({ status: "held", reason: "mismatch", message: laborCheckHeldMessages.mismatch });
  });

  it("never names the check's text, child or visit in any outcome message", () => {
    for (const message of [...Object.values(laborCheckRetryMessages), ...Object.values(laborCheckHeldMessages)]) {
      expect(message).not.toMatch(new RegExp(`${note}|${familyChildId}|${arrivalId}|${recordId}`));
    }
  });
});

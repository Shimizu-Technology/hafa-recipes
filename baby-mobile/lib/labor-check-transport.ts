import { removedFrom } from "./changes";
import { effectiveLaborBootstrap } from "./labor-link-refresh";
import { isValidLaborAssociationShape, isVisibleLaborArrival, resolveAuthorizedLaborChildScope } from "./labor-association";
import { isQueuedLaborCheck, recheckLaborCheckRequest, type LaborCheckWire, type QueuedLaborCheck } from "./labor-check-request";
import type { BabyRecord, DeviceState } from "./models";
import { same } from "./same";

/**
 * The one sender for a queued private Check, `POST /labor/checks` (#1114). Nothing else sends this body, and this never
 * falls back to a generic or shared write.
 *
 * The body is serialized once, before anything waits, and that exact text goes out on the first try and the 401 retry.
 * Before each attempt, including after every token wait, the captured request is rechecked against the phone's current
 * state and this client's live write grant. Any doubt keeps it on the phone. The reply must be this author's personal
 * original with the queued association, or the check is held. Every outcome carries a fixed message with no content.
 */
export type LaborCheckRetryReason =
  | "offline"
  | "pending"
  | "writes_unavailable"
  | "access_changed"
  | "sign_in"
  | "rate_limited"
  | "server";
export type LaborCheckHeldReason = "stale" | "invalid" | "conflict" | "refused" | "unavailable" | "mismatch";

/**
 * `saved`: the server holds this check, and `record` is its personal original with the queued association.
 * `retry`: nothing is known to be wrong with the check. Keep it and send the same request later.
 * `held`: never resend it automatically. Keep it on this phone for the parent.
 */
export type LaborCheckSendResult =
  | { status: "saved"; record: BabyRecord }
  | { status: "retry"; reason: LaborCheckRetryReason; message: string }
  | { status: "held"; reason: LaborCheckHeldReason; message: string };

export const laborCheckRetryMessages: Record<LaborCheckRetryReason, string> = {
  offline: "Couldn’t reach Håfa Baby. This check is saved on this phone and will retry.",
  pending: "This check is waiting for Birth day access to sync. It’s saved on this phone.",
  writes_unavailable: "Private checks aren’t available yet. This check is saved on this phone and will retry.",
  access_changed: "Birth day access changed. This check is saved on this phone and will retry after syncing.",
  sign_in: "Sign in again to send this check. It’s saved on this phone.",
  rate_limited: "Please wait a moment. This check is saved on this phone and will retry.",
  server: "Håfa Baby couldn’t save this check. It’s saved on this phone and will retry.",
};
export const laborCheckHeldMessages: Record<LaborCheckHeldReason, string> = {
  stale: "Family or Baby access changed after this check was saved. It’s kept on this phone only.",
  invalid: "This check can’t be sent as saved. It’s kept on this phone only.",
  conflict: "This check conflicts with one already saved. It’s kept on this phone only.",
  refused: "Update Håfa Baby to send this check. It’s kept on this phone only.",
  unavailable: "This child or visit isn’t available to you now. The check is kept on this phone only.",
  mismatch: "Håfa Baby answered with something unexpected. This check is kept on this phone only.",
};
const retry = (reason: LaborCheckRetryReason): LaborCheckSendResult =>
  ({ status: "retry", reason, message: laborCheckRetryMessages[reason] });
const held = (reason: LaborCheckHeldReason): LaborCheckSendResult =>
  ({ status: "held", reason, message: laborCheckHeldMessages[reason] });

/** The server's fixed 409 for a membership race it retried once. Matched exactly; no other detail is read. */
const accessRaceDetail = "Baby access changed. Refresh and try again.";

type LaborCheckState = Pick<DeviceState, "bootstrap" | "changes" | "laborGrantFloor" | "removed" | "records">;

export interface LaborCheckTransportDeps {
  /** The full route URL. */
  url: string;
  getToken: (options?: { skipCache: boolean }) => Promise<string | null>;
  /** False once the signed-in account changed. */
  current: () => boolean;
  transport: (input: string, init?: RequestInit) => Promise<Response>;
  lease: () => number;
  /** This client's live grant, from the newest bootstrap it sent, to write this association now. */
  rejectedGrants: Set<string>;
  refusals: Map<string, number>;
  versionFloor: (space: string, generation: number, observed?: number) => number;
  writable: (body: LaborCheckWire) => boolean;
  clerkRefused: (error: unknown) => boolean;
  signInReporter: () => (required: boolean) => void;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const sameInstant = (a: unknown, b: string) => typeof a === "string" && Date.parse(a) === Date.parse(b);

/** The reply must be this author's personal original exactly as queued, with the queued association. */
function expectedReply(raw: unknown, body: LaborCheckWire, author: string): raw is BabyRecord {
  if (!isObject(raw) || !isObject(raw.data)) return false;
  const { record, association } = body;
  // RecordCreate fills both defaults even when the queued journal omitted them.
  const expectedData = { attachment_ids: [], provenance: "caregiver_observation", ...record.data };
  const link = raw.labor_association;
  return typeof raw.id === "string" && raw.id.toLowerCase() === record.id.toLowerCase() && raw.kind === "journal" && raw.child_id === null &&
    raw.title === record.title && raw.body === record.body && sameInstant(raw.occurred_at, record.occurred_at) &&
    raw.event_timezone === body.event_timezone &&
    raw.space_id === body.personal_space_id && raw.generation === body.personal_generation && raw.created_by === author &&
    typeof raw.revision === "number" && Number.isSafeInteger(raw.revision) && raw.revision >= 1 &&
    same(raw.data, expectedData) &&
    typeof raw.created_at === "string" && Number.isFinite(Date.parse(raw.created_at)) &&
    typeof raw.updated_at === "string" && Number.isFinite(Date.parse(raw.updated_at)) &&
    (raw.attachments === undefined || (Array.isArray(raw.attachments) && raw.attachments.length === 0)) &&
    isValidLaborAssociationShape(link) && link.child_id === association.child_id &&
    link.child_space_id === association.child_space_id && link.child_generation === association.child_generation &&
    link.visit_id === association.visit_id && link.phase === association.phase &&
    link.time_precision === association.time_precision;
}

function refusalOutcome(status: number, detail: unknown): LaborCheckSendResult {
  if (status === 401) return retry("sign_in");
  if (status === 429) return retry("rate_limited");
  if (status === 503) return retry("writes_unavailable");
  if (status >= 500) return retry("server");
  if (status === 409) return detail === accessRaceDetail ? retry("access_changed") : held("conflict");
  if (status === 404) return held("unavailable");
  if (status === 403) return held("refused");
  return held("invalid");
}

/**
 * Send one queued private Check. `state` reads the phone's current state at each recheck. `author` is the signed-in
 * parent's stable application user ID, which the saved original must name.
 */
export async function sendLaborCheck(
  deps: LaborCheckTransportDeps,
  queued: QueuedLaborCheck,
  state: () => LaborCheckState,
  author: string,
): Promise<LaborCheckSendResult> {
  if (!author || !isQueuedLaborCheck(queued)) return held("invalid");
  if (!deps.url) return retry("server");
  let text: string, body: LaborCheckWire, captured: QueuedLaborCheck;
  try {
    // The exact request that goes out. A later change to `queued` can't reach it.
    text = JSON.stringify(queued.body);
    body = JSON.parse(text) as LaborCheckWire;
    captured = { version: queued.version, access_version: queued.access_version, body };
  } catch {
    return held("invalid");
  }
  const leased = deps.lease();
  const personalGrant = `personal:${body.personal_space_id}:${body.personal_generation}`;
  const familyGrant = body.membership_key;
  const targetGrant = familyGrant ?? personalGrant;
  const refusals = () => deps.refusals.get(targetGrant) ?? 0;
  const startedAt = refusals();
  const operation = [personalGrant, familyGrant, body.operation_id, body.record.id].join(":").toLowerCase();
  const currentLease = () => deps.current() && deps.lease() === leased;
  /** Recheck before every send: still this account and space, still ready, still granted live writes. */
  const gate = (reply?: BabyRecord): LaborCheckSendResult | undefined => {
    if (!deps.current()) return retry("access_changed");
    const { child_space_id: space, child_generation: generation, child_id, visit_id } = body.association;
    // A verified reply advances the floor even if a bootstrap is still replacing the live grant.
    const version = reply?.labor_association?.access_version;
    const floor = deps.versionFloor(space, generation, version);
    if (!currentLease()) return retry("access_changed");
    if (deps.rejectedGrants.has(personalGrant) || deps.rejectedGrants.has(operation) ||
        (familyGrant && deps.rejectedGrants.has(familyGrant))) return held("stale");
    if (refusals() !== startedAt) return retry("access_changed");
    const snapshot = state();
    // PostgreSQL returns canonical UUIDs. Keep the original spelling in the signed request.
    const gone = (scope: string, id: string) => removedFrom(snapshot, scope, id.toLowerCase()) ||
      snapshot.removed?.includes(id.toLowerCase()) || removedFrom(snapshot, scope, id) || snapshot.removed?.includes(id);
    if (gone(space, child_id) || (visit_id && gone(space, visit_id)) || gone(body.personal_space_id, body.record.id)) {
      return held("stale");
    }
    const recheck = recheckLaborCheckRequest(snapshot, captured);
    if (recheck.status === "invalid") return held("invalid");
    if (recheck.status === "stale") return held("stale");
    if (recheck.status === "unresolved") return retry(recheck.reason === "writes_unavailable" ? "writes_unavailable" : "pending");
    if (!deps.writable(body)) return retry("writes_unavailable");
    const effective = effectiveLaborBootstrap(snapshot.bootstrap, snapshot.changes, snapshot.laborGrantFloor);
    const scope = resolveAuthorizedLaborChildScope(effective, child_id);
    if (!scope || scope.childAccessVersion < Math.max(captured.access_version, floor) ||
        (version !== undefined && version !== scope.childAccessVersion)) return retry("access_changed");
    const arrival = visit_id && snapshot.records.find(row => row.id === visit_id);
    if (arrival && !arrival.cache_partial && !isVisibleLaborArrival(arrival, scope)) return held("stale");
    if (reply) {
      const saved = snapshot.records.find(row => row.id.toLowerCase() === reply.id.toLowerCase());
      if (saved && (saved.revision > reply.revision ||
          (saved.labor_association?.revision ?? 0) > reply.labor_association!.revision)) return held("stale");
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reportSignIn = deps.signInReporter();
  async function attempt(options?: { skipCache: boolean }): Promise<Response | LaborCheckSendResult> {
    const before = gate();
    if (before) return before;
    let token: string | null;
    try {
      token = await deps.getToken(options);
    } catch (error) {
      const changed = gate();
      if (changed) return changed;
      if (deps.clerkRefused(error)) {
        reportSignIn(true);
        return retry("sign_in");
      }
      return retry("offline");
    }
    // A bootstrap, changes page or account switch can land while the token was pending.
    const after = gate();
    if (after) return after;
    if (token === null) {
      reportSignIn(true);
      return retry("sign_in");
    }
    const abort = new AbortController();
    clearTimeout(timer);
    timer = setTimeout(() => abort.abort(), 45000);
    return deps.transport(deps.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "X-Baby-Client": "3",
        "X-Baby-Labor": "1",
      },
      body: text,
      signal: abort.signal,
    });
  }
  try {
    let response = await attempt();
    // A stale token or a signing-key outage. The same text goes again only after a fresh recheck.
    if (response instanceof Response && response.status === 401) {
      reportSignIn = deps.signInReporter();
      response = await attempt({ skipCache: true });
    }
    if (!(response instanceof Response)) return response;
    let reply: unknown;
    try {
      reply = await response.json();
    } catch {
      reply = undefined;
    }
    // A bootstrap can drop an unrelated space. Keep evidence for the captured grant
    // within this account, but never settle an earlier lease with that response.
    if (!deps.current()) return retry("access_changed");
    const refused = (result: LaborCheckSendResult) => currentLease() ? result : retry("access_changed");
    // A confirmed change of membership or library invalidates the captured grant.
    // A payload conflict or a transient access race says nothing about their grants.
    if (response.status === 409 && isObject(reply)) {
      if (reply.detail === "Baby data changed; refresh before saving" ||
          (familyGrant && reply.detail === "Family membership changed after this check was queued")) {
        deps.rejectedGrants.add(targetGrant);
        return refused(held("conflict"));
      }
      if (reply.detail === "Baby data was reset after this check was queued" ||
          reply.detail === "Open Baby and deliberately start a new library before saving" ||
          reply.detail === "Open Baby to initialize your personal space") {
        deps.rejectedGrants.add(personalGrant);
        return refused(held("conflict"));
      }
    }
    // The route hides which space, child or arrival became unavailable. Settle this operation
    // and require other in-flight replies under this grant to be revalidated by the server.
    if (isObject(reply) && ((response.status === 404 && reply.detail === "Item unavailable") ||
        (response.status === 409 && reply.detail === "This check changed since it was saved"))) {
      deps.rejectedGrants.add(operation);
      deps.refusals.set(targetGrant, refusals() + 1);
      return refused(refusalOutcome(response.status, reply.detail));
    }
    const saved = response.ok && expectedReply(reply, body, author) ? reply : undefined;
    const changed = gate(saved);
    if (changed) return changed;
    if (!response.ok) {
      if (response.status === 401) reportSignIn(true);
      return refusalOutcome(response.status, isObject(reply) ? reply.detail : undefined);
    }
    // A garbled body may follow a commit. Resending the same operation replays it.
    if (reply === undefined) return retry("server");
    if (!saved) return held("mismatch");
    reportSignIn(false);
    return { status: "saved", record: saved };
  } catch {
    return !deps.current() || deps.lease() !== leased ? retry("access_changed") : retry("offline");
  } finally {
    clearTimeout(timer);
  }
}

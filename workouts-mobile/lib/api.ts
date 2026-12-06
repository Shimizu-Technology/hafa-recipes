import { withoutResults } from "./class-scores";
import type { BenchmarkGroup, ResultsPage } from "./results-history";
import type { DayProposal } from "@/components/adjust-training";
import type { ScheduleOnceCommand } from "./schedule-once";
import { streamCoachRequest } from "./coach-stream";
import {
  activityQuery,
  type ActivityPage,
  type ActivityRecord,
  type ActivityMutation,
  type ActivityWrite,
} from "./activity-log";
import type { RecipeGrants, RecipeContext } from "./connections";
import type { ExportPage, ExportManifest, SnapshotPage } from "./account";
import type { ExportJob } from "./export-jobs";
import type { CoachFocus, CoachHistory, CoachMessage, CoachAction, CoachResult } from "./coach";
import type { ProgramReceipt, SourceChoices, SourceProgramDay } from "./plans";
import type {
  MeasurementKind,
  MeasurementPage,
  MeasurementWrite,
  MeasurementResult,
  Measurement,
} from "./measurements";
import {
  libraryQuery,
  type Organization,
  type OrganizationWrite,
  type Collection,
  type LibraryFilters,
  type LibraryPage,
} from "./organization";
import type { ProviderName, HealthConnection, HealthChoices, SyncBody, ExportIntent } from "./health-client";
import type { HealthObservation, ExportReceipt } from "./health/types";
import type { ShareKind, SharePreview, OwnerShare } from "./sharing";
import type { BlockedContributor } from "./safety";
import type { Capabilities, ImportJob, ExtractionRequest } from "./capture";
import {
  discoverFilterQuery,
  discoverQuery,
  type DiscoverCard,
  type DiscoverContributorSummary,
  type DiscoverDetail,
  type DiscoverFilters,
  type DiscoverPage,
  type Publication,
  type PublishingDisclosureStatus,
  type ReportCategory,
} from "./discover";
import type {
  TrainingProfile,
  Workout,
  AuthoredWorkout,
  Program,
  TrainingSession,
  Enrollment,
  SessionRequest,
} from "./models";
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Stopped on this device (account switch or retired request); the server did not reject it. */
    readonly local = false,
    /** Server `detail` text, for classifying a response. Never shown to people. */
    readonly detail?: string
  ) {
    super(message);
  }
}
/** Reads FastAPI's `{"detail": "..."}` without trusting or exposing anything else. */
async function errorDetail(response: Response) {
  try {
    const body = (await response.json()) as { detail?: unknown };
    return typeof body?.detail === "string" ? body.detail.slice(0, 300) : undefined;
  } catch {
    return undefined;
  }
}
export interface ProfileSnapshot<T extends TrainingProfile | null = TrainingProfile | null> {
  readonly profile: T;
  readonly revision: number;
}
function snapshotRevision(headers: Headers) {
  const raw = headers.get("X-Workouts-Revision");
  const value = raw != null && /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isSafeInteger(value) || value < 0)
    throw new ApiError("Reload the profile revision before editing.", 428);
  return value;
}
type Token = (options?: { skipCache: boolean }) => Promise<string | null>;
interface RecordEnvelope<T> {
  id: string;
  generation: number;
  revision: number;
  content: T;
  created_at: string;
  updated_at: string;
  organization?: Organization;
  publication?: Publication | null;
}
export interface WorkoutVersion {
  id: string;
  revision: number;
  created_at: string;
  workout: Workout;
}
interface SessionEnvelope {
  id: string;
  generation: number;
  client_session_id: string;
  content: SessionRequest & { prescription_snapshot: Workout };
  created_at: string;
}
interface RequestOptions {
  generation?: number;
  revision?: number;
  creationKey?: string;
  timeout_ms?: number;
  signal?: AbortSignal;
  serializedBody?: boolean;
  foreground?(): boolean;
  beforeDispatch?(): Promise<void>;
}
function workoutRecord(row: RecordEnvelope<Workout>): Workout {
  return {
    ...row.content,
    id: row.id,
    generation: row.generation,
    revision: row.revision,
    ...(row.organization ? { organization: row.organization } : {}),
    ...(row.publication !== undefined ? { publication: row.publication } : {}),
  };
}
export function importAcceptanceBody(workout: AuthoredWorkout, isPublic = false, acknowledgeWarnings = true, updateExisting = false) {
  // Omit the optional flags unless set, preserving the server defaults.
  return JSON.stringify({ workout: authoredWorkout(workout), acknowledge_warnings: acknowledgeWarnings,
    ...(isPublic ? { is_public: true } : {}), ...(updateExisting ? { update_existing: true } : {}) });
}
export function authoredWorkout(workout: AuthoredWorkout | Workout): AuthoredWorkout {
  const {
    id: _id,
    revision: _revision,
    generation: _generation,
    version: _version,
    parent_version_id: _parent,
    organization: _organization,
    publication: _publication,
    ...body
  } = workout as Workout;
  return {
    ...body,
    ...(body.instructions ? { instructions: body.instructions.map(line => line.trim()).filter(Boolean) } : {}),
    ...(body.notes ? { notes: body.notes.map(note => note.trim()).filter(Boolean) } : {}),
  };
}
function programRecord(
  row: RecordEnvelope<{
    title: string;
    proposal: Omit<Program, "id" | "title" | "revision" | "generation" | "schedule_state">;
    schedule_state?: Program["schedule_state"];
  }>
): Program {
  return {
    ...row.content.proposal,
    schedule_state: row.content.schedule_state,
    title: row.content.title,
    id: row.id,
    generation: row.generation,
    revision: row.revision,
  };
}
function sessionRecord(row: SessionEnvelope): TrainingSession {
  const content = row.content;
  return {
    id: row.id,
    generation: row.generation,
    client_session_id: row.client_session_id,
    title: content.prescription_snapshot.title,
    started_at: content.started_at,
    status: content.status,
    duration_minutes: Math.round(
      (new Date(content.finished_at).getTime() - new Date(content.started_at).getTime()) / 60000
    ),
    content,
  };
}
// All wire representations and write preconditions live here. Never update a queued generation.
export interface AccountFence {
  owner?: string;
  binding: string;
  currentBinding(): string | null;
}
export function createWorkoutsApi(
  base: string,
  getToken: Token,
  transport: typeof fetch = fetch,
  account?: AccountFence
) {
  function guardAccount() {
    if (account && account.currentBinding() !== account.binding)
      throw new ApiError("The signed-in account changed. This request was stopped.", 409, true);
  }
  let membership: Enrollment | null = null;
  let membershipEpoch = 0;
  let revision: number | null = null;
  function currentGeneration(generation?: number) {
    if (generation != null) return generation;
    if (!membership?.enrolled || membership.generation == null)
      throw new ApiError("Set up your Workouts account before saving training.", 403);
    return membership.generation;
  }
  async function request<T>(
    path: string,
    method = "GET",
    body?: unknown,
    options: RequestOptions = {}
  ): Promise<{ data: T; headers: Headers }> {
    if (!base) throw new ApiError("The training service is not configured for this build.", 0);
    guardAccount();
    const controller = new AbortController();
    const cancel = () => controller.abort();
    options.signal?.addEventListener("abort", cancel, { once: true });
    if (options.signal?.aborted) controller.abort();
    const timer = setTimeout(() => controller.abort(), options.timeout_ms ?? 20000);
    // Token acquisition can stall before fetch starts. Bound every asynchronous stage so sync's
    // in-flight promise settles and Retry can start a fresh idempotent send.
    const bounded = <V,>(work: () => Promise<V>): Promise<V> => new Promise((resolve, reject) => {
      const abort = () => reject(new ApiError("Could not reach the training service. Check your connection and try again.", 0));
      if (controller.signal.aborted) { abort(); return; }
      controller.signal.addEventListener("abort", abort, { once: true });
      Promise.resolve().then(work).then(resolve, reject).finally(() => controller.signal.removeEventListener("abort", abort));
    });
    try {
      const send = async (tokenOptions?: { skipCache: boolean }) => {
        const token = await bounded(() => {
          if (options.foreground && !options.foreground())
            throw new ApiError("Open Håfa Workouts to continue saving your class.", 0);
          return getToken(tokenOptions);
        });
        guardAccount();
        if (!token) throw new ApiError("Sign in again to access your training.", 401);
        const multipart = body instanceof FormData;
        const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
        if (!multipart) headers["Content-Type"] = "application/json";
        if (account?.owner) headers["X-Hafa-Account-ID"] = account.owner;
        if (options.generation != null) headers["X-Workouts-Generation"] = String(options.generation);
        if (options.revision != null) headers["If-Match"] = `"${options.revision}"`;
        if (options.creationKey) headers["Idempotency-Key"] = options.creationKey;
        if (!tokenOptions && options.beforeDispatch) {
          await bounded(options.beforeDispatch);
          guardAccount();
        }
        const response = await bounded(() => transport(
          `${base.replace(/\/$/, "")}${path.startsWith("/api/") ? path : `/api/v1/workouts${path}`}`,
          {
            method,
            headers,
            ...(body !== undefined ? { body: multipart ? body as FormData : options.serializedBody ? body as string : JSON.stringify(body) } : {}),
            signal: controller.signal,
          }
        ));
        guardAccount();
        if (controller.signal.aborted) throw new ApiError("This request was retired. Refresh before continuing.", 409, true);
        return response;
      };
      let response = await send();
      if (response.status === 401) {
        await bounded(async () => { await response.body?.cancel().catch(() => undefined); });
        guardAccount();
        response = await send({ skipCache: true });
      }
      if (!response.ok) {
        const detail = await bounded(() => errorDetail(response));
        const message =
          response.status === 401
            ? "Your session expired. Sign in again."
            : response.status === 403
              ? "Your Workouts enrollment needs review. Your local draft has not been sent."
              : response.status === 409
                ? "This account or record changed elsewhere. Your local copy is safe; refresh and review before trying again."
                : response.status === 404 || response.status === 503
                  ? "The training service or record is unavailable. Your local draft is safe; try again later."
                  : response.status === 410
                    ? "This saved request or source was cleared or expired. Start a new request deliberately."
                    : response.status === 422
                      ? detail === "Source cover expired; save the workout without its cover"
                        ? detail
                        : "Some details could not be saved. Review your entries and try again."
                      : response.status === 429
                        ? "The service is busy or a request limit was reached. Your draft is safe; try again later."
                        : response.status === 428
                          ? "Reload the saved record before editing; a revision is required."
                          : "The training service could not finish this request. Please try again.";
        throw new ApiError(message, response.status, false, detail);
      }
      const data = response.status === 204 ? (undefined as T) : ((await bounded(() => response.json())) as T);
      guardAccount();
      if (controller.signal.aborted) throw new ApiError("This request was retired. Refresh before continuing.", 409, true);
      return { data, headers: response.headers };
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError("Could not reach the training service. Check your connection and try again.", 0);
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", cancel);
    }
  }
  async function list<T>(path: string): Promise<T[]> {
    const rows: T[] = [];
    for (let offset = 0; offset <= 1000000; offset += 50) {
      const { data } = await request<T[]>(`${path}?limit=50&offset=${offset}`);
      if (!Array.isArray(data)) throw new ApiError("The training service returned an unexpected list.", 0);
      rows.push(...data);
      if (data.length < 50) return rows;
    }
    throw new ApiError("This library is too large to load at once. Contact support.", 0);
  }
  async function acceptImportBody(
    id: string, body: string, generation: number, signal?: AbortSignal, foreground?: () => boolean, beforeDispatch?: () => Promise<void>,
  ) {
    return workoutRecord((await request<RecordEnvelope<Workout>>(
      `/imports/${encodeURIComponent(id)}/accept`, "POST", body, { generation, signal, foreground, beforeDispatch, serializedBody: true },
    )).data);
  }

  return {
    async onboard(installationId: string) {
      return (await request<{ status: "created" | "existing"; app_user_id: string }>(
        "/api/auth/clerk-transition/onboard", "POST",
        { installation_id: installationId, intent: "create_account" })).data;
    },
    async activityLog(generation: number, offset = 0, from?: string, to?: string) {
      const result = (
        await request<ActivityPage>(`/activity-log?${activityQuery(offset, from, to)}`, "GET", undefined, {
          generation,
        })
      ).data;
      if (result.items.some((item) => item.generation !== generation))
        throw new ApiError("Your Workouts enrollment changed. Refresh before reading activity.", 409);
      return result;
    },
    async activity(id: string, generation: number) {
      const result = (
        await request<ActivityRecord>(`/activity-log/${encodeURIComponent(id)}`, "GET", undefined, { generation })
      ).data;
      if (result.generation !== generation)
        throw new ApiError("Your Workouts enrollment changed. Refresh before reading activity.", 409);
      return result;
    },
    async saveActivity(id: string | null, body: ActivityWrite, generation: number) {
      const result = await request<ActivityMutation>(
        id ? `/activity-log/${id}` : "/activity-log",
        id ? "PUT" : "POST",
        body,
        { generation }
      );
      revision = null;
      return result.data;
    },
    async removeActivity(id: string, body: { request_id: string; expected_revision: number }, generation: number) {
      const result = await request<ActivityMutation>(`/activity-log/${id}`, "DELETE", body, { generation });
      revision = null;
      return result.data;
    },
    async recipeGrants(generation: number) {
      return (await request<RecipeGrants>("/connections/recipes/grants", "GET", undefined, { generation })).data;
    },
    async saveRecipeGrants(
      expected_revision: number,
      library_context: boolean,
      meal_plan_context: boolean,
      generation: number
    ) {
      return (
        await request<RecipeGrants>(
          "/connections/recipes/grants",
          "PUT",
          { expected_revision, library_context, meal_plan_context },
          { generation }
        )
      ).data;
    },
    async recipeContext(generation: number, start_date?: string, end_date?: string) {
      const query = new URLSearchParams({
        purpose: "view",
        ...(start_date ? { start_date } : {}),
        ...(end_date ? { end_date } : {}),
      });
      return (await request<RecipeContext>(`/connections/recipes?${query}`, "GET", undefined, { generation })).data;
    },
    async createExportSnapshot(generation: number) {
      return (await request<ExportManifest>("/export/snapshots", "POST", undefined, { generation, timeout_ms: 120000 }))
        .data;
    },
    async createExportJob(requestId: string, generation: number, signal?: AbortSignal) {
      return (await request<ExportJob>("/export/jobs", "POST", { request_id: requestId }, { generation, signal })).data;
    },
    async exportJob(id: string, generation: number, signal?: AbortSignal) {
      return (await request<ExportJob>(`/export/jobs/${encodeURIComponent(id)}`, "GET", undefined, { generation, signal })).data;
    },
    async exportJobByRequest(requestId: string, generation: number, signal?: AbortSignal) {
      return (await request<ExportJob>(`/export/jobs/by-request/${encodeURIComponent(requestId)}`, "GET", undefined, { generation, signal })).data;
    },
    async cancelExportJob(id: string, generation: number, signal?: AbortSignal) {
      return (await request<ExportJob>(`/export/jobs/${encodeURIComponent(id)}/cancel`, "POST", undefined, { generation, signal })).data;
    },
    async exportSnapshotPage(id: string, page: number, generation: number, signal?: AbortSignal) {
      return (await request<SnapshotPage>(`/export/snapshots/${id}/pages/${page}`, "GET", undefined, { generation, signal }))
        .data;
    },
    async deleteExportSnapshot(id: string, generation: number) {
      await request<void>(`/export/snapshots/${id}`, "DELETE", undefined, { generation });
    },
    async exportSnapshotManifest(id: string, generation: number, signal?: AbortSignal) {
      return (await request<ExportManifest>(`/export/snapshots/${encodeURIComponent(id)}`, "GET", undefined, { generation, signal })).data;
    },
    async exportPage(generation: number, offset = 0) {
      return (await request<ExportPage>(`/export?limit=10&offset=${offset}`, "GET", undefined, { generation })).data;
    },
    async removeWorkoutsData(generation: number) {
      const { data } = await request<Enrollment>("/data", "DELETE", undefined, { generation });
      membership = data;
      return data;
    },
    async deleteHafaAccount() {
      return (await request<{ message: string; cleanup: { id: string; status: string } }>("/api/users/me", "DELETE"))
        .data;
    },
    async uploadCoachImage(uploadId: string, body: { base64_data: string; content_type: string }, generation: number, signal?: AbortSignal) {
      return (await request<{ id: string; expires_at: string }>(`/coach/image-uploads/${encodeURIComponent(uploadId)}`, "POST", body, { generation, timeout_ms: 65000, signal })).data;
    },
    async discardCoachImage(uploadId: string, generation: number) {
      await request<void>(`/coach/image-uploads/${encodeURIComponent(uploadId)}`, "DELETE", undefined, { generation });
    },
    async removeCoachImage(id: string, generation: number) {
      await request<void>(`/coach/images/${encodeURIComponent(id)}`, "DELETE", undefined, { generation });
    },
    async coachImage(id: string, generation: number) {
      return (await request<{ url: string; expires_in: number }>(`/coach/images/${encodeURIComponent(id)}`, "GET", undefined, { generation })).data;
    },
    async coachHistory(offset = 0) {
      return (await request<CoachHistory>(`/coach/messages?limit=50&offset=${offset}`)).data;
    },
    async coachMessage(request_id: string, message: string, focus: CoachFocus, generation: number, signal?: AbortSignal, attachment_id?: string) {
      return (
        await request<CoachMessage>(
          "/coach/messages",
          "POST",
          { request_id, message, ...focus, ...(attachment_id ? { attachment_id } : {}) },
          { generation, timeout_ms: 120000, signal }
        )
      ).data;
    },
    async coachStream(request_id: string, message: string, focus: CoachFocus, generation: number, signal: AbortSignal, onText: (text: string) => Promise<void> | void, attachment_id?: string) {
      const body = { request_id, message, ...focus, ...(attachment_id ? { attachment_id } : {}) };
      guardAccount();
      if (!base) throw new ApiError("The training service is not configured for this build.", 0);
      const token = await getToken(); guardAccount();
      if (!token) throw new ApiError("Sign in again to access your training.", 401);
      return streamCoachRequest({ url: `${base.replace(/\/$/, "")}/api/v1/workouts/coach/messages/stream`,
        headers: { Authorization: `Bearer ${token}`, "X-Workouts-Generation": String(generation),
          ...(account?.owner ? { "X-Hafa-Account-ID": account.owner } : {}) },
        body, generation, signal, current: guardAccount, onText,
        refreshToken: () => getToken({ skipCache: true }) });
    },
    async cancelCoachMessage(request_id: string, generation: number) {
      return (await request<CoachMessage>(`/coach/messages/${encodeURIComponent(request_id)}/cancel`, "POST", undefined, { generation })).data;
    },
    async clearCoach(generation: number) {
      return (await request<void>("/coach/messages", "DELETE", undefined, { generation })).data;
    },
    async coachAction(id: string) {
      return (await request<CoachAction>(`/coach/actions/${encodeURIComponent(id)}`)).data;
    },
    async acceptCoachAction(id: string, title: string, confirm_return_baseline: boolean, generation: number) {
      return (
        await request<CoachResult>(
          `/coach/actions/${encodeURIComponent(id)}/accept`,
          "POST",
          { title, ...(confirm_return_baseline ? { confirm_return_baseline: true } : {}) },
          { generation }
        )
      ).data;
    },
    async undoCoachAction(id: string, generation: number) {
      return (
        await request<CoachResult>(`/coach/actions/${encodeURIComponent(id)}/undo`, "POST", undefined, { generation })
      ).data;
    },
    async searchLibrary(filters: LibraryFilters, cursor?: string | null, generation?: number): Promise<LibraryPage> {
      const { data } = await request<Omit<LibraryPage, "items"> & { items: RecordEnvelope<Workout>[] }>(
        `/library/search?${libraryQuery(filters, cursor)}`,
        "GET",
        undefined,
        { generation: currentGeneration(generation) }
      );
      return { ...data, items: data.items.map(workoutRecord) };
    },
    async organization(id: string, generation?: number) {
      return (
        await request<Organization>(`/library/${encodeURIComponent(id)}/organization`, "GET", undefined, {
          generation: currentGeneration(generation),
        })
      ).data;
    },
    async saveOrganization(id: string, body: OrganizationWrite, generation: number) {
      return (
        await request<Organization>(`/library/${encodeURIComponent(id)}/organization`, "PUT", body, { generation })
      ).data;
    },
    async collections(generation?: number) {
      return (
        await request<Collection[]>("/collections", "GET", undefined, { generation: currentGeneration(generation) })
      ).data;
    },
    async createCollection(title: string, generation: number) {
      return (await request<Collection>("/collections", "POST", { title }, { generation })).data;
    },
    async renameCollection(id: string, title: string, expected_revision: number, generation: number) {
      return (
        await request<Collection>(
          `/collections/${encodeURIComponent(id)}`,
          "PUT",
          { title, expected_revision },
          { generation }
        )
      ).data;
    },
    async removeCollection(id: string, expected_revision: number, generation: number) {
      return (
        await request<void>(
          `/collections/${encodeURIComponent(id)}?expected_revision=${expected_revision}`,
          "DELETE",
          undefined,
          { generation }
        )
      ).data;
    },
    async duplicateWorkout(
      id: string,
      request_id: string,
      expected_revision: number,
      title: string | undefined,
      generation: number
    ) {
      return workoutRecord(
        (
          await request<RecordEnvelope<Workout>>(
            `/library/${encodeURIComponent(id)}/duplicate`,
            "POST",
            { request_id, expected_revision, title, copy_organization: true },
            { generation }
          )
        ).data
      );
    },
    async duplicateSources(source_url: string, exclude_id?: string, generation?: number) {
      const query = new URLSearchParams({ source_url, ...(exclude_id ? { exclude_id } : {}) });
      return (
        await request<{
          matches: Array<{ id: string; title: string; revision: number; archived: boolean }>;
          has_more: boolean;
          advisory: true;
        }>(`/library/duplicate-sources?${query}`, "GET", undefined, { generation: currentGeneration(generation) })
      ).data;
    },
    async profileSnapshot() {
      const { data, headers } = await request<TrainingProfile | null>("/profile");
      const value = snapshotRevision(headers);
      revision = value;
      return Object.freeze({ profile: data, revision: value });
    },
    async measurements(kind: MeasurementKind, generation: number, offset = 0) {
      return (
        await request<MeasurementPage>(
          `/measurements?kind=${kind}&include_deleted=false&limit=25&offset=${offset}`,
          "GET",
          undefined,
          { generation }
        )
      ).data;
    },
    async measurementTrends(kind: MeasurementKind, start_at: string, end_at: string, generation: number) {
      const all: Measurement[] = [];
      for (let offset = 0; offset < 1000; ) {
        const query = new URLSearchParams({ kind, start_at, end_at, limit: "50", offset: String(offset) });
        const { data } = await request<MeasurementPage>(`/measurements/trends?${query}`, "GET", undefined, {
          generation,
        });
        all.push(...data.items);
        if (!data.has_more) return all;
        if (!data.items.length)
          throw new ApiError("The history page could not be continued. Reload your measurements.", 0);
        offset += data.items.length;
      }
      throw new ApiError("This period contains too many measurements. Contact support to review a shorter period.", 0);
    },
    async measurement(id: string, generation: number) {
      return (await request<Measurement>(`/measurements/${encodeURIComponent(id)}`, "GET", undefined, { generation }))
        .data;
    },
    async saveMeasurement(id: string | null, body: MeasurementWrite, profileRevision: number, generation: number) {
      const { data } = await request<MeasurementResult>(
        id ? `/measurements/${encodeURIComponent(id)}` : "/measurements",
        id ? "PUT" : "POST",
        body,
        { generation, revision: profileRevision }
      );
      revision = data.profile_revision;
      return data;
    },
    async removeMeasurement(
      id: string,
      request_id: string,
      expected_revision: number,
      profileRevision: number,
      generation: number
    ) {
      const { data } = await request<MeasurementResult>(
        `/measurements/${encodeURIComponent(id)}/remove`,
        "POST",
        { request_id, expected_revision },
        { generation, revision: profileRevision }
      );
      revision = data.profile_revision;
      return data;
    },
    async identity() {
      return (await request<{ id: string }>("/api/users/me/identity")).data;
    },
    async healthConnection(provider: ProviderName) {
      return (await request<HealthConnection>(`/health/${provider}/connection`)).data;
    },
    async saveHealthConnection(
      provider: ProviderName,
      choices: HealthChoices,
      expected_revision: number,
      generation: number
    ) {
      return (
        await request<HealthConnection>(
          `/health/${provider}/connection`,
          "PUT",
          { ...choices, expected_revision, disclosure_version: 1 },
          { generation }
        )
      ).data;
    },
    async uploadHealth(provider: ProviderName, body: SyncBody, generation: number) {
      return (await request<{ receipt_id: string }>(`/health/${provider}/sync`, "POST", body, { generation })).data;
    },
    async reconcileHealth(
      provider: ProviderName,
      body: { expected_revision: number; window_start: string; window_end: string; receipt_ids: string[] },
      generation: number
    ) {
      return (await request<unknown>(`/health/${provider}/reconcile`, "POST", body, { generation })).data;
    },
    async healthObservations(provider: ProviderName) {
      return await list<HealthObservation>(`/health/${provider}/observations`);
    },
    async prepareHealthExport(
      provider: ProviderName,
      session_id: string,
      expected_revision: number,
      generation: number
    ) {
      return (
        await request<ExportIntent>(
          `/health/${provider}/exports`,
          "POST",
          { session_id, expected_revision, supports_class_activity_types: true },
          { generation }
        )
      ).data;
    },
    async acknowledgeHealthExport(
      provider: ProviderName,
      intent_id: string,
      expected_revision: number,
      receipt: Pick<ExportReceipt, "status" | "source_id">,
      generation: number
    ) {
      return (
        await request<unknown>(
          `/health/${provider}/exports/${encodeURIComponent(intent_id)}/acknowledgment`,
          "POST",
          { expected_revision, ...receipt },
          { generation }
        )
      ).data;
    },
    async previewShare(
      kind: ShareKind,
      id: string,
      expected_revision: number,
      options: {
        title?: string;
        display_name?: string;
        include_source_url?: boolean;
        allow_incomplete?: boolean;
        expires_in_days?: number;
      },
      generation: number
    ) {
      return (
        await request<SharePreview>(
          "/sharing/previews",
          "POST",
          { kind, [kind === "workout" ? "workout_id" : "program_id"]: id, expected_revision, ...options },
          { generation }
        )
      ).data;
    },
    async confirmShare(preview: SharePreview) {
      return (
        await request<OwnerShare>(
          `/sharing/previews/${encodeURIComponent(preview.id)}/confirm`,
          "POST",
          { preview_digest: preview.preview_digest, confirm_public_snapshot: true, disclosure_version: 1 },
          { generation: preview.generation }
        )
      ).data;
    },
    async shares() {
      return (await request<OwnerShare[]>("/sharing")).data;
    },
    async revokeShare(share: OwnerShare) {
      return (
        await request<OwnerShare>(`/sharing/${encodeURIComponent(share.id)}`, "DELETE", undefined, {
          generation: share.generation,
        })
      ).data;
    },
    async copyShare(
      token: string,
      snapshot_digest: string,
      copy_request_id: string,
      generation: number,
      start_date?: string
    ) {
      const r = (
        await request<{
          kind: ShareKind;
          record:
            | RecordEnvelope<Workout>
            | RecordEnvelope<{
                title: string;
                proposal: Omit<Program, "id" | "title" | "revision" | "generation" | "schedule_state">;
                schedule_state?: Program["schedule_state"];
              }>;
          receipt: { id: string };
        }>(
          `/shared/${encodeURIComponent(token)}/copy`,
          "POST",
          {
            copy_request_id,
            snapshot_digest,
            acknowledge_not_personalized: true,
            ...(start_date ? { start_date } : {}),
          },
          { generation }
        )
      ).data;
      return r.kind === "workout"
        ? { kind: r.kind, record: workoutRecord(r.record as RecordEnvelope<Workout>) }
        : {
            kind: r.kind,
            record: programRecord(
              r.record as RecordEnvelope<{
                title: string;
                proposal: Omit<Program, "id" | "title" | "revision" | "generation">;
              }>
            ),
          };
    },
    async capabilities() {
      return (await request<Capabilities>("/capabilities")).data;
    },
    async discover(filters: DiscoverFilters, offset = 0, signal?: AbortSignal) {
      return (await request<DiscoverPage>(`/discover?${discoverQuery(filters, offset)}`, "GET", undefined, { signal })).data;
    },
    /** One random shared workout matching the feed filters ("Surprise me"); 404 when none match. */
    async discoverRandom(filters: DiscoverFilters) {
      return (await request<DiscoverCard>(`/discover/random?${discoverFilterQuery(filters)}`)).data;
    },
    async discoverContributors(signal?: AbortSignal) {
      return (await request<DiscoverContributorSummary[]>("/discover/contributors?limit=10", "GET", undefined, { signal })).data;
    },
    async discoverWorkout(id: string, signal?: AbortSignal) {
      return (await request<DiscoverDetail>(`/discover/${encodeURIComponent(id)}`, "GET", undefined, { signal })).data;
    },
    /** Saves a private copy. Saving again returns the same copy. */
    async saveDiscovered(id: string, generation: number) {
      const { data } = await request<RecordEnvelope<Workout>>(
        `/discover/${encodeURIComponent(id)}/save`,
        "POST",
        undefined,
        { generation }
      );
      return workoutRecord(data);
    },
    async reportDiscovered(id: string, category: ReportCategory, details?: string) {
      return (
        await request<{ id: string; status: string; created_at: string }>(
          `/discover/${encodeURIComponent(id)}/report`,
          "POST",
          { category, ...(details?.trim() ? { details: details.trim().slice(0, 900) } : {}) }
        )
      ).data;
    },
    async blockDiscoverContributor(id: string) {
      return (
        await request<{ contributor_id: string; display_name: string }>(
          `/discover/${encodeURIComponent(id)}/block`,
          "POST"
        )
      ).data;
    },
    /** Blocks belong to the shared Håfa account, including contributors with no recipes. */
    async blockedContributors(signal?: AbortSignal) {
      return (await request<BlockedContributor[]>("/api/blocks", "GET", undefined, { signal })).data;
    },
    async unblockContributor(id: string) {
      await request<void>(`/api/blocks/${encodeURIComponent(id)}`, "DELETE");
    },
    async publishWorkout(id: string, generation: number) {
      return (
        await request<Publication>(`/library/${encodeURIComponent(id)}/publish`, "POST", undefined, { generation })
      ).data;
    },
    async unpublishWorkout(id: string, generation: number) {
      return (
        await request<Publication>(`/library/${encodeURIComponent(id)}/unpublish`, "POST", undefined, { generation })
      ).data;
    },
    /** Shared Håfa account disclosure (same endpoint Recipes uses). */
    async publishingDisclosure() {
      return (
        await request<PublishingDisclosureStatus>("/api/users/me/publishing-disclosure", "GET", undefined, {
          timeout_ms: 10000,
        })
      ).data;
    },
    async acceptPublishingDisclosure(version: number) {
      return (
        await request<PublishingDisclosureStatus>(
          "/api/users/me/publishing-disclosure",
          "POST",
          { version },
          { timeout_ms: 10000 }
        )
      ).data;
    },
    async aiConsent() {
      return (
        await request<{ accepted: boolean; disclosure_version: number; accepted_at: string | null }>("/ai-consent")
      ).data;
    },
    async setAiConsent(accepted: boolean, generation?: number) {
      return (
        await request<{ accepted: boolean }>(
          "/ai-consent",
          "PUT",
          { accepted, disclosure_version: 1 },
          { generation: currentGeneration(generation) }
        )
      ).data;
    },
    async startImport(request_id: string, source: ExtractionRequest, generation: number,
      policy?: { auto_save: boolean; is_public: boolean; replace_target?: ImportJob["replace_target"] }) {
      return (await request<ImportJob>("/imports", "POST", { request_id, source, ...policy }, { generation, ...(source.class_parts && ["images", "document"].includes(source.kind) ? { timeout_ms: 120000 } : {}) })).data;
    },
    async createShareSession(installation_id: string, is_public: boolean, generation: number) {
      return (await request<import("@/modules/hafa-workouts-share/src").ShareSession>("/share/session", "POST",
        { installation_id, is_public }, { generation })).data;
    },
    async importSource(id: string) {
      return (
        await request<{ source: ExtractionRequest; expires_at: string }>(`/imports/${encodeURIComponent(id)}/source`)
      ).data.source;
    },
    async importJob(id: string) {
      return (await request<ImportJob>(`/imports/${encodeURIComponent(id)}`)).data;
    },
    async importJobs() {
      return (await request<ImportJob[]>("/imports?limit=30")).data;
    },
    acceptImportBody,
    acceptImport(id: string, workout: AuthoredWorkout, generation: number, isPublic = false, acknowledgeWarnings = true, updateExisting = false) {
      return acceptImportBody(id, importAcceptanceBody(workout, isPublic, acknowledgeWarnings, updateExisting), generation);
    },
    async cancelImport(id: string, generation: number) {
      return (await request<void>(`/imports/${encodeURIComponent(id)}`, "DELETE", undefined, { generation })).data;
    },
    async readiness() {
      return (
        await request<{
          state: "ready" | "limited" | "unknown";
          confirmed_at: string | null;
          expires_at: string | null;
        }>("/readiness")
      ).data;
    },
    async setReadiness(state: "ready" | "limited" | "unknown", generation?: number) {
      return (
        await request<{ state: string; confirmed_at: string; expires_at: string }>(
          "/readiness",
          "PUT",
          { state },
          { generation: currentGeneration(generation) }
        )
      ).data;
    },
    async proposeProgram(
      start_date: string,
      weeks: number,
      profile_revision: number,
      generation?: number,
      sources?: SourceChoices
    ) {
      return (
        await request<{
          id: string;
          generation: number;
          profile_revision: number;
          proposal: Omit<Program, "id" | "title" | "revision" | "generation">;
          expires_at: string;
          accepted_record_id: string | null;
        }>(
          "/program-proposals",
          "POST",
          { start_date, weeks, profile_revision, ...sources },
          { generation: currentGeneration(generation) }
        )
      ).data;
    },
    async proposeSourceProgram(
      workout_id: string,
      workout_revision: number,
      profile_revision: number,
      start_date: string,
      days: SourceProgramDay[],
      reviewed_custom_routines: boolean,
      generation: number
    ) {
      return (
        await request<ProgramReceipt>(
          "/program-proposals/from-source",
          "POST",
          { workout_id, workout_revision, profile_revision, start_date, days, reviewed_custom_routines },
          { generation }
        )
      ).data;
    },
    async reviewCopiedProgram(
      id: string,
      program_revision: number,
      profile_revision: number,
      session_minutes: Record<string, number>,
      reviewed_custom_routines: boolean,
      generation: number,
      session_dates?: Record<string, string>
    ) {
      return (
        await request<ProgramReceipt>(
          `/programs/${encodeURIComponent(id)}/review-proposal`,
          "POST",
          {
            program_revision,
            profile_revision,
            session_minutes,
            reviewed_custom_routines,
            ...(session_dates && Object.keys(session_dates).length ? { session_dates } : {}),
          },
          { generation }
        )
      ).data;
    },
    async acceptProgram(id: string, title: string, generation: number) {
      return programRecord(
        (
          await request<
            RecordEnvelope<{
              title: string;
              proposal: Omit<Program, "id" | "title" | "revision" | "generation" | "schedule_state">;
              schedule_state?: Program["schedule_state"];
            }>
          >(`/program-proposals/${encodeURIComponent(id)}/accept`, "POST", { title }, { generation })
        ).data
      );
    },
    commitEnrollment(member: Enrollment) {
      guardAccount();
      membershipEpoch++;
      membership = member;
    },
    async enrollment(options?: { signal?: AbortSignal }) {
      const captured = membershipEpoch;
      const result = await request<Enrollment>("/enrollment", "GET", undefined, { signal: options?.signal });
      if (captured !== membershipEpoch || (membership?.generation != null && result.data.generation != null && result.data.generation < membership.generation))
        throw new ApiError("Enrollment changed while this request was pending. Refresh before continuing.", 409);
      membership = result.data;
      return result.data;
    },
    async enroll(adult_confirmed: boolean, expectedGeneration?: number | null) {
      membershipEpoch++;
      const result = await request<Enrollment>("/enrollment", "POST", {
        adult_confirmed,
        shared_account_deletion_acknowledged: true,
        disclosure_version: 1,
        ...(expectedGeneration == null ? {} : { expected_generation: expectedGeneration }),
      });
      membershipEpoch++;
      membership = result.data;
      return result.data;
    },
    generation: () => membership?.generation ?? null,
    profileRevision: () => revision,
    async profile() {
      const r = await request<TrainingProfile | null>("/profile");
      const raw = r.headers.get("X-Workouts-Revision");
      const parsed = raw == null ? NaN : Number(raw);
      revision = Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
      return r.data;
    },
    async saveProfile(profile: TrainingProfile, expectedRevision = revision, generation?: number) {
      if (expectedRevision == null) throw new ApiError("Reload the saved profile before editing.", 428);
      const r = await request<TrainingProfile>("/profile", "PUT", profile, {
        generation: currentGeneration(generation),
        revision: expectedRevision,
      });
      revision = Number(r.headers.get("X-Workouts-Revision"));
      return r.data;
    },
    async saveProfileSnapshot(profile: TrainingProfile, expectedRevision: number | null, generation: number) {
      if (expectedRevision == null) throw new ApiError("Reload the saved profile before editing.", 428);
      const { data, headers } = await request<TrainingProfile>("/profile", "PUT", profile, {
        generation: currentGeneration(generation),
        revision: expectedRevision,
      });
      const savedRevision = snapshotRevision(headers);
      revision = savedRevision;
      return Object.freeze({ profile: data, revision: savedRevision });
    },
    async library() {
      return (await list<RecordEnvelope<Workout>>("/library")).map(workoutRecord);
    },
    async workout(id: string) {
      return workoutRecord((await request<RecordEnvelope<Workout>>(`/library/${encodeURIComponent(id)}`)).data);
    },
    async workoutVersions(id: string, offset = 0): Promise<WorkoutVersion[]> {
      const { data } = await request<RecordEnvelope<Workout>[]>(`/library/${encodeURIComponent(id)}/versions?limit=20&offset=${offset}`);
      return data.map((row) => ({ id: row.id, revision: row.revision, created_at: row.created_at,
        workout: { ...row.content, id, generation: row.generation, revision: row.revision } }));
    },
    async restoreWorkoutVersion(workout: Workout, versionId: string) {
      return workoutRecord((await request<RecordEnvelope<Workout>>(
        `/library/${encodeURIComponent(workout.id)}/versions/${encodeURIComponent(versionId)}/restore?expected_revision=${workout.revision}`,
        "POST", undefined, { generation: workout.generation }
      )).data);
    },
    async saveWorkout(workout: AuthoredWorkout, creationKey?: string, generation?: number) {
      return workoutRecord(
        (
          await request<RecordEnvelope<Workout>>("/library", "POST", authoredWorkout(workout), {
            generation: currentGeneration(generation),
            creationKey,
          })
        ).data
      );
    },
    async uploadWorkoutCover(target: Pick<Workout, "id" | "revision" | "generation">, image: FormData, key: string) {
      const row = workoutRecord((await request<RecordEnvelope<Workout>>(
        `/library/${encodeURIComponent(target.id)}/cover?expected_revision=${target.revision}`,
        "POST", image, { generation: target.generation, creationKey: key, timeout_ms: 60000 }
      )).data);
      if (row.generation !== target.generation || row.id !== target.id)
        throw new ApiError("Your saved workout changed. Reload before continuing.", 409);
      return row;
    },
    async deleteWorkout(id: string, generation: number) {
      await request(`/library/${encodeURIComponent(id)}`, "DELETE", undefined, { generation });
    },
    async updateWorkout(workout: Workout) {
      return workoutRecord(
        (
          await request<RecordEnvelope<Workout>>(
            `/library/${encodeURIComponent(workout.id)}?expected_revision=${workout.revision}`,
            "PUT",
            authoredWorkout(workout),
            { generation: workout.generation }
          )
        ).data
      );
    },
    async previewDay(body: { program_id: string; program_revision: number; profile_revision: number; session_id?: string; minutes?: number }, generation: number) {
      return (await request<DayProposal>(body.session_id ? "/adaptation-proposals" : "/missed-session-proposals", "POST", body, { generation })).data;
    },
    async applyDay(id: string, action: "accept" | "undo", generation: number) {
      return (await request<{ state: string }>(`/quick-training-proposals/${encodeURIComponent(id)}/${action}`, "POST", undefined, { generation })).data;
    },
    async scheduleOnce(command: ScheduleOnceCommand, generation: number) {
      const { request_id, ...body } = command;
      return (await request<{ id: string }>("/programs", "POST", body, { generation, creationKey: request_id })).data;
    },
    async programs() {
      return (
        await list<
          RecordEnvelope<{
            title: string;
            proposal: Omit<Program, "id" | "title" | "revision" | "generation" | "schedule_state">;
            schedule_state?: Program["schedule_state"];
          }>
        >("/programs")
      ).map(programRecord);
    },
    async program(id: string) {
      return programRecord(
        (
          await request<
            RecordEnvelope<{
              title: string;
              proposal: Omit<Program, "id" | "title" | "revision" | "generation" | "schedule_state">;
              schedule_state?: Program["schedule_state"];
            }>
          >(`/programs/${encodeURIComponent(id)}`)
        ).data
      );
    },
    async archiveProgram(program: Program, archived: boolean) {
      return programRecord((await request<RecordEnvelope<{
        title: string;
        proposal: Omit<Program, "id" | "title" | "revision" | "generation" | "schedule_state">;
        schedule_state?: Program["schedule_state"];
      }>>(`/programs/${encodeURIComponent(program.id)}/archive?expected_revision=${program.revision}`,
        "PUT", { archived }, { generation: program.generation })).data);
    },
    async updateProgram(program: Program) {
      const { id, title, revision: rev, generation, schedule_state: _schedule, ...proposal } = program;
      return programRecord(
        (
          await request<
            RecordEnvelope<{
              title: string;
              proposal: Omit<Program, "id" | "title" | "revision" | "generation" | "schedule_state">;
              schedule_state?: Program["schedule_state"];
            }>
          >(`/programs/${encodeURIComponent(id)}?expected_revision=${rev}`, "PUT", { title, proposal }, { generation })
        ).data
      );
    },
    async sessions() {
      return (await list<SessionEnvelope>("/sessions")).map(sessionRecord);
    },
    async session(id: string) {
      return sessionRecord((await request<SessionEnvelope>(`/sessions/${encodeURIComponent(id)}`)).data);
    },
    /** Scores by part (W3): one workout's, one benchmark's, or all, newest first. */
    async results(filter: { workout_id?: string; benchmark_key?: string; limit?: number } = {}) {
      const query = new URLSearchParams(Object.entries({ limit: 50, ...filter }).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)]));
      return (await request<ResultsPage>(`/results?${query}`)).data;
    },
    async benchmarks() {
      return (await request<BenchmarkGroup[]>("/benchmarks")).data;
    },
    async heartRateSummaries() {
      return (await request<{ available: boolean; enabled: boolean }>("/health-summary-consent")).data;
    },
    async setHeartRateSummaries(enabled: boolean) {
      return (await request<{ available: boolean; enabled: boolean }>("/health-summary-consent", "PUT", { enabled }, { generation: currentGeneration() })).data;
    },
    /** Turns storage off and deletes every saved heart-rate summary, including corrections. */
    async deleteHeartRateSummaries() {
      return (await request<{ enabled: false; deleted_sessions: number }>("/health-summary-consent", "DELETE", undefined, { generation: currentGeneration() })).data;
    },
    async saveSession(body: SessionRequest, generation: number) {
      // Only an explicit capability list can rule scores out. Unknown servers get the payload; sync retains it on 422.
      const supported = membership?.features == null || membership.features.includes("session_results_v1");
      const local = { ...body };
      if (local.recorded_on === "watch") delete local.heart_rate;
      const sendable = supported ? local : withoutResults(local);
      const saved = sessionRecord((await request<SessionEnvelope>("/sessions", "POST", sendable, { generation })).data);
      return { ...saved, ...(!supported && (body.results?.length || body.segments?.length)
        ? { unsent_results: { results: body.results, segments: body.segments } } : {}) };
    },
  };
}
export type WorkoutsApi = ReturnType<typeof createWorkoutsApi>;

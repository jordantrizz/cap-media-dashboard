import type { Config } from "./config";
import type { Database, JobRecord, SnapshotRecord } from "./db";
import {
  getInstanceJobTotals,
  insertEvent,
  insertSnapshot,
  markMissingJobsUnknown,
  pruneOldData,
  upsertJob,
} from "./db";
import { normalizeJobs, normalizeSnapshot } from "./normalize";

export interface EndpointCapture {
  ok: boolean;
  httpStatus: number | null;
  body: unknown | null;
  reason?: string;
}

export interface PollAttemptDiagnostics {
  at: number;
  health: EndpointCapture;
  video: EndpointCapture;
  error: string | null;
}

export interface SuccessfulPollDiagnostics {
  at: number;
  health: EndpointCapture;
  video: EndpointCapture;
  snapshot: SnapshotRecord;
}

export interface MediaFetchSuccess {
  ok: true;
  health: unknown;
  video: unknown;
  healthHttpStatus: number;
  videoHttpStatus: number;
}

export interface MediaFetchFailure {
  ok: false;
  reason: string;
  health: EndpointCapture;
  video: EndpointCapture;
}

export type MediaFetchResult = MediaFetchSuccess | MediaFetchFailure;

const DEFAULT_TIMEOUT_MS = 5000;
export const STALL_THRESHOLD_MS = 5 * 60 * 1000;
const PRUNE_INTERVAL_MS = 60 * 60 * 1000;

function captureEndpoint(endpoint: { ok: boolean; httpStatus: number | null; body: unknown | null; reason?: string }): EndpointCapture {
  const capture: EndpointCapture = {
    ok: endpoint.ok,
    httpStatus: endpoint.httpStatus,
    body: endpoint.body,
  };
  if (endpoint.reason !== undefined) capture.reason = endpoint.reason;
  return capture;
}

function parseJsonBody(text: string): { ok: true; data: unknown } | { ok: false } {
  try {
    return { ok: true, data: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

async function fetchJsonEndpoint(
  url: string,
  secret: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  label: string,
): Promise<EndpointCapture> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers: {
        accept: "application/json",
        "x-media-server-secret": secret,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    const reason = name === "TimeoutError" || name === "AbortError" ? `${label} request timed out` : `${label} is unreachable`;
    return { ok: false, httpStatus: null, body: null, reason };
  }

  let parsed: { ok: true; data: unknown } | { ok: false };
  try {
    parsed = parseJsonBody(await response.text());
  } catch {
    parsed = { ok: false };
  }
  const body = parsed.ok ? parsed.data : null;

  if (!response.ok) {
    if (
      response.status === 503 &&
      label === "health" &&
      parsed.ok &&
      body !== null &&
      typeof body === "object" &&
      (body as { status?: unknown }).status === "draining"
    ) {
      return { ok: true, httpStatus: response.status, body };
    }
    return { ok: false, httpStatus: response.status, body, reason: `${label} returned HTTP ${response.status}` };
  }

  if (!parsed.ok) {
    return { ok: false, httpStatus: response.status, body: null, reason: `${label} returned invalid JSON` };
  }
  return { ok: true, httpStatus: response.status, body };
}

export async function fetchMediaServer(
  config: Pick<Config, "mediaServerUrl" | "mediaServerSecret">,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<MediaFetchResult> {
  const base = config.mediaServerUrl.replace(/\/+$/, "");
  const [health, video] = await Promise.all([
    fetchJsonEndpoint(`${base}/health`, config.mediaServerSecret, fetchImpl, timeoutMs, "health"),
    fetchJsonEndpoint(`${base}/video/status`, config.mediaServerSecret, fetchImpl, timeoutMs, "video status"),
  ]);
  if (!health.ok) {
    return { ok: false, reason: health.reason ?? "health failed", health, video };
  }
  if (!video.ok) {
    return { ok: false, reason: video.reason ?? "video status failed", health, video };
  }
  return {
    ok: true,
    health: health.body,
    video: video.body,
    healthHttpStatus: health.httpStatus ?? 200,
    videoHttpStatus: video.httpStatus ?? 200,
  };
}

export interface PollerState {
  lastPollAt: number | null;
  lastSuccessfulPollAt: number | null;
  lastError: string | null;
  consecutiveFailures: number;
  unreachable: boolean;
  lastRestartAt: number | null;
  lastRestartDetail: string | null;
  lastPruneAt: number | null;
  stalledJobIds: Set<string>;
  lastAttempt: PollAttemptDiagnostics | null;
  lastSuccessfulPoll: SuccessfulPollDiagnostics | null;
}

export function createPollerState(): PollerState {
  return {
    lastPollAt: null,
    lastSuccessfulPollAt: null,
    lastError: null,
    consecutiveFailures: 0,
    unreachable: false,
    lastRestartAt: null,
    lastRestartDetail: null,
    lastPruneAt: null,
    stalledJobIds: new Set<string>(),
    lastAttempt: null,
    lastSuccessfulPoll: null,
  };
}

export interface PollerConfig {
  mediaServerUrl: string;
  mediaServerSecret: string;
  retentionDays: number;
  pollIntervalSeconds: number;
}

export interface PollerOptions {
  db: Database;
  config: PollerConfig;
  fetchImpl?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
  state?: PollerState;
}

export interface PollOutcome {
  ok: boolean;
  snapshot: SnapshotRecord;
  reason?: string;
  restart?: boolean;
  jobsObserved?: number;
}

function makeUnreachableSnapshot(ts: number): SnapshotRecord {
  return {
    ts,
    instance_id: null,
    pid: null,
    process_uptime_s: null,
    status: "unreachable",
    active_jobs: null,
    jobs_in_memory: null,
    slots_active: null,
    slots_max: null,
    slots_effective_max: null,
    can_accept: null,
    cpu_pressure: null,
    memory_pressure: null,
    host_mem_total_mb: null,
    host_mem_free_mb: null,
    host_mem_usage_percent: null,
    load_1m: null,
    load_5m: null,
    load_15m: null,
    host_cpu_count: null,
    host_uptime_s: null,
    cpu_count: null,
    rss_mb: null,
    heap_mb: null,
    container_mem_mb: null,
    container_mem_working_set_mb: null,
    container_mem_cache_mb: null,
    container_mem_limit_mb: null,
    throttle_reason: null,
    configured_max: null,
    direct_video_active: null,
    direct_video_max: null,
    probe_active: null,
    probe_max: null,
    probe_workers_running: null,
    probe_workers_idle: null,
    probe_workers_waiting: null,
    audio_active: null,
    audio_max: null,
    media_engine_available: null,
    media_engine_name: null,
    media_engine_version: null,
    video_encoder_active: null,
    nvenc_attempts: null,
    nvenc_fallbacks: null,
    nvenc_last_fallback: null,
    active_subprocesses: null,
    background_tasks: null,
    in_flight_requests: null,
    draining: null,
    totals_created: null,
    totals_completed: null,
    totals_errored: null,
    totals_cancelled: null,
    totals_expired: null,
    totals_derived: null,
  };
}

function detectRestart(previous: SnapshotRecord | null, current: SnapshotRecord): string | null {
  if (!previous) return null;
  const reasons: string[] = [];
  if (previous.instance_id && current.instance_id && previous.instance_id !== current.instance_id) {
    reasons.push("instanceId changed");
  }
  if (previous.pid !== null && current.pid !== null && previous.pid !== current.pid) {
    reasons.push("pid changed");
  }
  if (
    previous.process_uptime_s !== null &&
    current.process_uptime_s !== null &&
    current.process_uptime_s < previous.process_uptime_s
  ) {
    reasons.push("process uptime reset");
  }
  return reasons.length > 0 ? reasons.join(", ") : null;
}

function maybePrune(db: Database, state: PollerState, now: number, retentionDays: number): void {
  if (state.lastPruneAt !== null && now - state.lastPruneAt < PRUNE_INTERVAL_MS) return;
  const cutoff = now - retentionDays * 24 * 60 * 60 * 1000;
  pruneOldData(db, cutoff);
  state.lastPruneAt = now;
}

export async function pollOnce(options: PollerOptions): Promise<PollOutcome> {
  const { db, config } = options;
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ? options.now() : Date.now();
  const state = options.state ?? createPollerState();
  const latestSnapshot = db.query("SELECT * FROM snapshots ORDER BY ts DESC LIMIT 1").get() as SnapshotRecord | null;
  const previousReachable =
    (db
      .query("SELECT * FROM snapshots WHERE status != 'unreachable' ORDER BY ts DESC LIMIT 1")
      .get() as SnapshotRecord | null) ?? null;

  const result = await fetchMediaServer(config, fetchImpl, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  state.lastPollAt = now;

  if (!result.ok) {
    const snapshot = makeUnreachableSnapshot(now);
    insertSnapshot(db, snapshot);
    const wasUnreachable = state.unreachable || latestSnapshot?.status === "unreachable";
    if (!wasUnreachable) {
      insertEvent(db, { ts: now, kind: "unreachable", detail: result.reason });
    }
    state.unreachable = true;
    state.lastError = result.reason;
    state.consecutiveFailures += 1;
    state.lastAttempt = {
      at: now,
      health: captureEndpoint(result.health),
      video: captureEndpoint(result.video),
      error: result.reason,
    };
    maybePrune(db, state, now, config.retentionDays);
    return { ok: false, snapshot, reason: result.reason };
  }

  const wasUnreachable = state.unreachable || latestSnapshot?.status === "unreachable";
  if (wasUnreachable) {
    insertEvent(db, { ts: now, kind: "recovered", detail: null });
  }
  state.unreachable = false;
  state.lastError = null;
  state.consecutiveFailures = 0;

  const snapshot = normalizeSnapshot(result.health, result.video, now);
  const healthCapture = captureEndpoint({
    ok: true,
    httpStatus: result.healthHttpStatus,
    body: result.health,
  });
  const videoCapture = captureEndpoint({
    ok: true,
    httpStatus: result.videoHttpStatus,
    body: result.video,
  });
  state.lastAttempt = { at: now, health: healthCapture, video: videoCapture, error: null };
  state.lastSuccessfulPoll = {
    at: now,
    health: healthCapture,
    video: videoCapture,
    snapshot,
  };
  const restartDetail = detectRestart(previousReachable, snapshot);
  if (restartDetail) {
    insertEvent(db, { ts: now, kind: "restart", detail: restartDetail });
    state.lastRestartAt = now;
    state.lastRestartDetail = restartDetail;
  }

  if (snapshot.throttle_reason && snapshot.throttle_reason !== previousReachable?.throttle_reason) {
    insertEvent(db, { ts: now, kind: "throttled", detail: snapshot.throttle_reason });
  }

  const jobs = normalizeJobs(result.video, snapshot.instance_id);
  for (const job of jobs) {
    const existing = db.query("SELECT * FROM jobs WHERE job_id = ?").get(job.job_id) as JobRecord | null;
    const terminalError = job.phase?.toLowerCase() === "error" || job.final_phase === "error";
    if (terminalError && !existing?.final_phase) {
      insertEvent(db, {
        ts: now,
        kind: "job_error",
        detail: `${job.job_id}: ${job.error ?? "job failed"}`,
      });
    }

    const isActive = !job.final_phase && !(job.phase && ["complete", "error", "cancelled"].includes(job.phase.toLowerCase()));
    if (isActive) {
      const lastUpdated = job.updated_at ?? existing?.updated_at ?? now;
      const staleMs = now - lastUpdated;
      if (staleMs >= STALL_THRESHOLD_MS) {
        if (!state.stalledJobIds.has(job.job_id)) {
          insertEvent(db, {
            ts: now,
            kind: "job_stalled",
            detail: `${job.job_id} has not updated for ${Math.floor(staleMs / 60000)} minutes`,
          });
          state.stalledJobIds.add(job.job_id);
        }
      } else {
        state.stalledJobIds.delete(job.job_id);
      }
    } else {
      state.stalledJobIds.delete(job.job_id);
    }

    upsertJob(db, job, now);
  }

  if (snapshot.totals_derived === null && snapshot.instance_id) {
    const totals = getInstanceJobTotals(db, snapshot.instance_id);
    snapshot.totals_created = totals.created;
    snapshot.totals_completed = totals.completed;
    snapshot.totals_errored = totals.errored;
    snapshot.totals_cancelled = totals.cancelled;
    snapshot.totals_expired = totals.expired;
    snapshot.totals_derived = 1;
  }

  insertSnapshot(db, snapshot);
  markMissingJobsUnknown(db, 2);
  state.lastSuccessfulPollAt = now;
  maybePrune(db, state, now, config.retentionDays);
  return { ok: true, snapshot, restart: Boolean(restartDetail), jobsObserved: jobs.length };
}

export interface Poller {
  state: PollerState;
  poll: () => Promise<PollOutcome>;
  start: () => void;
  stop: () => void;
}

export function createPoller(options: PollerOptions): Poller {
  const state = options.state ?? createPollerState();
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const run = async (): Promise<PollOutcome> => {
    try {
      return await pollOnce({ ...options, state });
    } catch (error) {
      const message = error instanceof Error ? error.message : "poll failed";
      state.lastError = message;
      const now = options.now ? options.now() : Date.now();
      const snapshot = makeUnreachableSnapshot(now);
      try {
        insertSnapshot(options.db, snapshot);
        insertEvent(options.db, { ts: now, kind: "unreachable", detail: message });
      } catch {
        // Never let a poll tick crash the process.
      }
      state.lastPollAt = now;
      state.lastAttempt = {
        at: now,
        health: { ok: false, httpStatus: null, body: null, reason: message },
        video: { ok: false, httpStatus: null, body: null, reason: message },
        error: message,
      };
      state.consecutiveFailures += 1;
      state.unreachable = true;
      return { ok: false, snapshot, reason: message };
    }
  };

  const schedule = (): void => {
    if (stopped) return;
    const delayMs = Math.max(1, options.config.pollIntervalSeconds * 1000);
    timer = setTimeout(() => {
      void run().finally(() => schedule());
    }, delayMs);
  };

  return {
    state,
    poll: run,
    start: () => {
      stopped = false;
      void run().finally(() => schedule());
    },
    stop: () => {
      stopped = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
    },
  };
}

export function startPoller(options: PollerOptions): Poller {
  const poller = createPoller(options);
  poller.start();
  return poller;
}

import type { Database, EventRecord, JobRecord, SnapshotRecord } from "./db";
import { getLatestSnapshot, getSnapshotsBetween, listEvents } from "./db";
import type { PollerState } from "./poller";

export type RangeKey = "1h" | "6h" | "24h" | "7d";

export const RANGE_MS: Record<RangeKey, number> = {
  "1h": 60 * 60 * 1000,
  "6h": 6 * 60 * 60 * 1000,
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
};

export const BUCKET_MS: Record<RangeKey, number> = {
  "1h": 60 * 1000,
  "6h": 5 * 60 * 1000,
  "24h": 15 * 60 * 1000,
  "7d": 60 * 60 * 1000,
};

export const JOB_STATUSES = ["active", "complete", "error", "all"] as const;
export type JobStatusFilter = (typeof JOB_STATUSES)[number];

export class QueryValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QueryValidationError";
  }
}

export function isRangeKey(value: string | null | undefined): value is RangeKey {
  return value === "1h" || value === "6h" || value === "24h" || value === "7d";
}

export function parseRange(value: string | null | undefined): RangeKey {
  const range = value === null || value === undefined || value === "" ? "1h" : value;
  if (!isRangeKey(range)) {
    throw new QueryValidationError("range must be one of 1h, 6h, 24h, 7d");
  }
  return range;
}

export function parseJobStatus(value: string | null | undefined): JobStatusFilter {
  const status = value === null || value === undefined || value === "" ? "all" : value;
  if (!(JOB_STATUSES as readonly string[]).includes(status)) {
    throw new QueryValidationError("status must be one of active, complete, error, all");
  }
  return status as JobStatusFilter;
}

export function parseLimit(value: string | null | undefined, fallback = 50): number {
  if (value === null || value === undefined || value === "") return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 500) {
    throw new QueryValidationError("limit must be an integer between 1 and 500");
  }
  return n;
}

export function parseOffset(value: string | null | undefined): number {
  if (value === null || value === undefined || value === "") return 0;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) {
    throw new QueryValidationError("offset must be a non-negative integer");
  }
  return n;
}

export interface JobView {
  jobId: string;
  videoId: string | null;
  instanceId: string | null;
  phase: string | null;
  progress: number | null;
  createdAt: number | null;
  updatedAt: number | null;
  finalPhase: string | null;
  finishedAt: number | null;
  firstSeen: number;
  lastSeen: number;
  error: string | null;
}

export interface ActiveJobView extends JobView {
  ageMinutes: number;
  minutesSinceUpdate: number;
  stalling: boolean;
}

function toJobView(job: JobRecord): JobView {
  return {
    jobId: job.job_id,
    videoId: job.video_id,
    instanceId: job.instance_id,
    phase: job.phase,
    progress: job.progress,
    createdAt: job.created_at,
    updatedAt: job.updated_at,
    finalPhase: job.final_phase,
    finishedAt: job.finished_at,
    firstSeen: job.first_seen,
    lastSeen: job.last_seen,
    error: job.error,
  };
}

export interface NowState {
  snapshot: SnapshotRecord | null;
  activeJobs: ActiveJobView[];
  state: {
    unreachable: boolean;
    draining: boolean;
    lastRestartAt: number | null;
    lastRestartDetail: string | null;
    restartRecent: boolean;
    lastPollAt: number | null;
    lastSuccessfulPollAt: number | null;
    lastError: string | null;
  };
}

const RESTART_RECENT_MS = 10 * 60 * 1000;
export const DEFAULT_STALL_MINUTES = 5;

export function getLastSuccessfulPollAt(db: Database): number | null {
  const row = db
    .query("SELECT MAX(ts) AS ts FROM snapshots WHERE status != 'unreachable'")
    .get() as { ts: number | null } | null;
  return row?.ts ?? null;
}

export function getNowState(
  db: Database,
  now: number,
  stallMinutes = DEFAULT_STALL_MINUTES,
  pollerState?: PollerState | null,
): NowState {
  const snapshot = getLatestSnapshot(db);
  const activeRows = db
    .query("SELECT * FROM jobs WHERE final_phase IS NULL ORDER BY COALESCE(created_at, first_seen) DESC")
    .all() as JobRecord[];
  const stallThresholdMs = stallMinutes * 60 * 1000;
  const activeJobs: ActiveJobView[] = activeRows.map((job) => {
    const view = toJobView(job);
    const created = job.created_at ?? job.first_seen;
    const updated = job.updated_at ?? job.last_seen;
    const ageMs = Math.max(0, now - created);
    const sinceUpdateMs = Math.max(0, now - updated);
    return {
      ...view,
      ageMinutes: ageMs / 60000,
      minutesSinceUpdate: sinceUpdateMs / 60000,
      stalling: sinceUpdateMs >= stallThresholdMs,
    };
  });

  const restartEvents = db
    .query("SELECT ts, kind, detail FROM events WHERE kind = 'restart' ORDER BY ts DESC, rowid DESC LIMIT 1")
    .all() as EventRecord[];
  const lastRestart = restartEvents[0] ?? null;
  const lastPollAt = pollerState?.lastPollAt ?? snapshot?.ts ?? null;
  const lastSuccessfulPollAt = pollerState?.lastSuccessfulPollAt ?? getLastSuccessfulPollAt(db);
  const unreachable = pollerState ? pollerState.unreachable : snapshot?.status === "unreachable";

  return {
    snapshot,
    activeJobs,
    state: {
      unreachable,
      draining: snapshot?.status === "draining",
      lastRestartAt: lastRestart?.ts ?? pollerState?.lastRestartAt ?? null,
      lastRestartDetail: lastRestart?.detail ?? pollerState?.lastRestartDetail ?? null,
      restartRecent: lastRestart ? now - lastRestart.ts <= RESTART_RECENT_MS : false,
      lastPollAt,
      lastSuccessfulPollAt,
      lastError: pollerState?.lastError ?? null,
    },
  };
}

export interface HistoryPoint {
  ts: number;
  samples: number;
  unreachableSamples: number;
  activeJobs: number | null;
  slotsActive: number | null;
  slotsMax: number | null;
  slotsEffectiveMax: number | null;
  cpuPressure: number | null;
  memoryPressure: number | null;
  hostMemTotalMb: number | null;
  hostMemFreeMb: number | null;
  hostMemUsagePercent: number | null;
  load1m: number | null;
  load5m: number | null;
  load15m: number | null;
  hostCpuCount: number | null;
  hostUptimeS: number | null;
  cpuCount: number | null;
  rssMb: number | null;
  heapMb: number | null;
  containerMemMb: number | null;
  containerMemWorkingSetMb: number | null;
  containerMemCacheMb: number | null;
  containerMemLimitMb: number | null;
  configuredMax: number | null;
  directVideoActive: number | null;
  directVideoMax: number | null;
  probeActive: number | null;
  probeMax: number | null;
  probeWorkersRunning: number | null;
  probeWorkersIdle: number | null;
  probeWorkersWaiting: number | null;
  audioActive: number | null;
  audioMax: number | null;
  mediaEngineAvailable: number | null;
  mediaEngineName: string | null;
  mediaEngineVersion: string | null;
  videoEncoderActive: string | null;
  nvencAttempts: number | null;
  nvencFallbacks: number | null;
  nvencLastFallback: number | null;
  activeSubprocesses: number | null;
  backgroundTasks: number | null;
  inFlightRequests: number | null;
  draining: number | null;
  completed: number;
  errored: number;
}

export interface HistoryResponse {
  range: RangeKey;
  from: number;
  to: number;
  bucketMs: number;
  points: HistoryPoint[];
}

function avg(values: (number | null)[]): number | null {
  const present = values.filter((v): v is number => v !== null && Number.isFinite(v));
  if (present.length === 0) return null;
  return present.reduce((sum, v) => sum + v, 0) / present.length;
}

export function getHistory(db: Database, range: RangeKey, now: number): HistoryResponse {
  const bucketMs = BUCKET_MS[range];
  const from = now - RANGE_MS[range];
  const snapshots = getSnapshotsBetween(db, from, now);
  const buckets = new Map<number, { snapshots: SnapshotRecord[]; completed: number; errored: number }>();

  for (const snapshot of snapshots) {
    const bucket = Math.floor(snapshot.ts / bucketMs) * bucketMs;
    let entry = buckets.get(bucket);
    if (!entry) {
      entry = { snapshots: [], completed: 0, errored: 0 };
      buckets.set(bucket, entry);
    }
    entry.snapshots.push(snapshot);
  }

  const finished = db
    .query(
      "SELECT finished_at, final_phase FROM jobs WHERE finished_at IS NOT NULL AND finished_at >= ? AND finished_at <= ? AND final_phase IN ('complete', 'error')",
    )
    .all(from, now) as { finished_at: number; final_phase: string }[];
  for (const job of finished) {
    const bucket = Math.floor(job.finished_at / bucketMs) * bucketMs;
    let entry = buckets.get(bucket);
    if (!entry) {
      entry = { snapshots: [], completed: 0, errored: 0 };
      buckets.set(bucket, entry);
    }
    if (job.final_phase === "complete") entry.completed += 1;
    if (job.final_phase === "error") entry.errored += 1;
  }

  const points: HistoryPoint[] = [...buckets.entries()]
    .sort(([a], [b]) => a - b)
    .map(([bucket, entry]) => {
      const s = entry.snapshots;
      const latest = s[s.length - 1];
      return {
        ts: bucket,
        samples: s.length,
        unreachableSamples: s.filter((row) => row.status === "unreachable").length,
        activeJobs: avg(s.map((row) => row.active_jobs)),
        slotsActive: avg(s.map((row) => row.slots_active)),
        slotsMax: avg(s.map((row) => row.slots_max)),
        slotsEffectiveMax: avg(s.map((row) => row.slots_effective_max)),
        cpuPressure: avg(s.map((row) => row.cpu_pressure)),
        memoryPressure: avg(s.map((row) => row.memory_pressure)),
        hostMemTotalMb: avg(s.map((row) => row.host_mem_total_mb)),
        hostMemFreeMb: avg(s.map((row) => row.host_mem_free_mb)),
        hostMemUsagePercent: avg(s.map((row) => row.host_mem_usage_percent)),
        load1m: avg(s.map((row) => row.load_1m)),
        load5m: avg(s.map((row) => row.load_5m)),
        load15m: avg(s.map((row) => row.load_15m)),
        hostCpuCount: avg(s.map((row) => row.host_cpu_count)),
        hostUptimeS: avg(s.map((row) => row.host_uptime_s)),
        cpuCount: avg(s.map((row) => row.cpu_count)),
        rssMb: avg(s.map((row) => row.rss_mb)),
        heapMb: avg(s.map((row) => row.heap_mb)),
        containerMemMb: avg(s.map((row) => row.container_mem_mb)),
        containerMemWorkingSetMb: avg(s.map((row) => row.container_mem_working_set_mb)),
        containerMemCacheMb: avg(s.map((row) => row.container_mem_cache_mb)),
        containerMemLimitMb: avg(s.map((row) => row.container_mem_limit_mb)),
        configuredMax: avg(s.map((row) => row.configured_max)),
        directVideoActive: avg(s.map((row) => row.direct_video_active)),
        directVideoMax: avg(s.map((row) => row.direct_video_max)),
        probeActive: avg(s.map((row) => row.probe_active)),
        probeMax: avg(s.map((row) => row.probe_max)),
        probeWorkersRunning: avg(s.map((row) => row.probe_workers_running)),
        probeWorkersIdle: avg(s.map((row) => row.probe_workers_idle)),
        probeWorkersWaiting: avg(s.map((row) => row.probe_workers_waiting)),
        audioActive: avg(s.map((row) => row.audio_active)),
        audioMax: avg(s.map((row) => row.audio_max)),
        mediaEngineAvailable: latest?.media_engine_available ?? null,
        mediaEngineName: latest?.media_engine_name ?? null,
        mediaEngineVersion: latest?.media_engine_version ?? null,
        videoEncoderActive: latest?.video_encoder_active ?? null,
        nvencAttempts: avg(s.map((row) => row.nvenc_attempts)),
        nvencFallbacks: avg(s.map((row) => row.nvenc_fallbacks)),
        nvencLastFallback: latest?.nvenc_last_fallback ?? null,
        activeSubprocesses: avg(s.map((row) => row.active_subprocesses)),
        backgroundTasks: avg(s.map((row) => row.background_tasks)),
        inFlightRequests: avg(s.map((row) => row.in_flight_requests)),
        draining: latest?.draining ?? null,
        completed: entry.completed,
        errored: entry.errored,
      };
    });

  return { range, from, to: now, bucketMs, points };
}

export interface JobListOptions {
  status?: JobStatusFilter;
  limit?: number;
  offset?: number;
}

export interface JobListResponse {
  jobs: JobView[];
  total: number;
  limit: number;
  offset: number;
  status: JobStatusFilter;
}

export function listJobs(db: Database, options: JobListOptions = {}): JobListResponse {
  const status = options.status ?? "all";
  const limit = options.limit ?? 50;
  const offset = options.offset ?? 0;
  let where = "";
  if (status === "active") where = "WHERE final_phase IS NULL";
  else if (status === "complete") where = "WHERE final_phase = 'complete'";
  else if (status === "error") where = "WHERE final_phase = 'error'";

  const totalRow = db.query(`SELECT COUNT(*) AS n FROM jobs ${where}`).get() as { n: number };
  const rows = db
    .query(
      `SELECT * FROM jobs ${where}
       ORDER BY COALESCE(finished_at, updated_at, last_seen) DESC, job_id ASC
       LIMIT ? OFFSET ?`,
    )
    .all(limit, offset) as JobRecord[];
  return {
    jobs: rows.map(toJobView),
    total: totalRow.n,
    limit,
    offset,
    status,
  };
}

export interface StatsResponse {
  range: RangeKey;
  from: number;
  to: number;
  completed: number;
  errored: number;
  cancelled: number;
  errorRate: number;
  completedPerHour: number;
  averageDurationMs: number | null;
  p95DurationMs: number | null;
  completedToday: number;
}

function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[index];
}

function startOfLocalDay(now: number): number {
  const date = new Date(now);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

export function getStats(db: Database, range: RangeKey, now: number): StatsResponse {
  const from = now - RANGE_MS[range];
  const rows = db
    .query(
      "SELECT created_at, finished_at, final_phase FROM jobs WHERE finished_at IS NOT NULL AND finished_at >= ? AND finished_at <= ? AND final_phase IN ('complete', 'error', 'cancelled')",
    )
    .all(from, now) as { created_at: number | null; finished_at: number; final_phase: string }[];

  const completed = rows.filter((r) => r.final_phase === "complete").length;
  const errored = rows.filter((r) => r.final_phase === "error").length;
  const cancelled = rows.filter((r) => r.final_phase === "cancelled").length;
  const finishedForRate = completed + errored;
  const errorRate = finishedForRate > 0 ? errored / finishedForRate : 0;
  const hours = RANGE_MS[range] / 3600000;
  const completedPerHour = completed / hours;

  const durations = rows
    .filter((r) => r.created_at !== null && r.finished_at >= r.created_at)
    .map((r) => r.finished_at - (r.created_at as number))
    .sort((a, b) => a - b);
  const averageDurationMs =
    durations.length > 0 ? durations.reduce((sum, d) => sum + d, 0) / durations.length : null;
  const p95DurationMs = percentile(durations, 0.95);

  const dayStart = startOfLocalDay(now);
  const todayRow = db
    .query(
      "SELECT COUNT(*) AS n FROM jobs WHERE final_phase = 'complete' AND finished_at IS NOT NULL AND finished_at >= ? AND finished_at <= ?",
    )
    .get(dayStart, now) as { n: number };

  return {
    range,
    from,
    to: now,
    completed,
    errored,
    cancelled,
    errorRate,
    completedPerHour,
    averageDurationMs,
    p95DurationMs,
    completedToday: todayRow.n,
  };
}

export function getRecentEvents(db: Database, limit = 50): EventRecord[] {
  return listEvents(db, limit);
}

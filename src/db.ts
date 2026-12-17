import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export type JobFinalPhase = "complete" | "error" | "cancelled" | "unknown";

export interface SnapshotRecord {
  ts: number;
  instance_id: string | null;
  pid: number | null;
  process_uptime_s: number | null;
  status: string;
  active_jobs: number | null;
  jobs_in_memory: number | null;
  slots_active: number | null;
  slots_max: number | null;
  slots_effective_max: number | null;
  can_accept: number | null;
  cpu_pressure: number | null;
  memory_pressure: number | null;
  host_mem_total_mb: number | null;
  host_mem_free_mb: number | null;
  host_mem_usage_percent: number | null;
  load_1m: number | null;
  load_5m: number | null;
  load_15m: number | null;
  host_cpu_count: number | null;
  host_uptime_s: number | null;
  cpu_count: number | null;
  rss_mb: number | null;
  heap_mb: number | null;
  container_mem_mb: number | null;
  container_mem_working_set_mb: number | null;
  container_mem_cache_mb: number | null;
  container_mem_limit_mb: number | null;
  throttle_reason: string | null;
  configured_max: number | null;
  direct_video_active: number | null;
  direct_video_max: number | null;
  probe_active: number | null;
  probe_max: number | null;
  probe_workers_running: number | null;
  probe_workers_idle: number | null;
  probe_workers_waiting: number | null;
  audio_active: number | null;
  audio_max: number | null;
  media_engine_available: number | null;
  media_engine_name: string | null;
  media_engine_version: string | null;
  video_encoder_active: string | null;
  nvenc_attempts: number | null;
  nvenc_fallbacks: number | null;
  nvenc_last_fallback: number | null;
  active_subprocesses: number | null;
  background_tasks: number | null;
  in_flight_requests: number | null;
  draining: number | null;
  totals_created: number | null;
  totals_completed: number | null;
  totals_errored: number | null;
  totals_cancelled: number | null;
  totals_expired: number | null;
  totals_derived: number | null;
}

const SNAPSHOT_COLUMNS = [
  "ts",
  "instance_id",
  "pid",
  "process_uptime_s",
  "status",
  "active_jobs",
  "jobs_in_memory",
  "slots_active",
  "slots_max",
  "slots_effective_max",
  "can_accept",
  "cpu_pressure",
  "memory_pressure",
  "host_mem_total_mb",
  "host_mem_free_mb",
  "host_mem_usage_percent",
  "load_1m",
  "load_5m",
  "load_15m",
  "host_cpu_count",
  "host_uptime_s",
  "cpu_count",
  "rss_mb",
  "heap_mb",
  "container_mem_mb",
  "container_mem_working_set_mb",
  "container_mem_cache_mb",
  "container_mem_limit_mb",
  "throttle_reason",
  "configured_max",
  "direct_video_active",
  "direct_video_max",
  "probe_active",
  "probe_max",
  "probe_workers_running",
  "probe_workers_idle",
  "probe_workers_waiting",
  "audio_active",
  "audio_max",
  "media_engine_available",
  "media_engine_name",
  "media_engine_version",
  "video_encoder_active",
  "nvenc_attempts",
  "nvenc_fallbacks",
  "nvenc_last_fallback",
  "active_subprocesses",
  "background_tasks",
  "in_flight_requests",
  "draining",
  "totals_created",
  "totals_completed",
  "totals_errored",
  "totals_cancelled",
  "totals_expired",
  "totals_derived",
] as const satisfies readonly (keyof SnapshotRecord)[];

export interface JobRecord {
  job_id: string;
  video_id: string | null;
  instance_id: string | null;
  first_seen: number;
  last_seen: number;
  created_at: number | null;
  updated_at: number | null;
  phase: string | null;
  progress: number | null;
  final_phase: string | null;
  finished_at: number | null;
  error: string | null;
}

export interface EventRecord {
  ts: number;
  kind: string;
  detail: string | null;
}

export interface JobUpsertInput {
  job_id: string;
  video_id?: string | null;
  instance_id?: string | null;
  created_at?: number | null;
  updated_at?: number | null;
  phase?: string | null;
  progress?: number | null;
  final_phase?: string | null;
  finished_at?: number | null;
  error?: string | null;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS snapshots (
  ts INTEGER PRIMARY KEY,
  instance_id TEXT, pid INTEGER, process_uptime_s INTEGER,
  status TEXT,
  active_jobs INTEGER, jobs_in_memory INTEGER,
  slots_active INTEGER, slots_max INTEGER, slots_effective_max INTEGER,
  can_accept INTEGER,
  cpu_pressure REAL, memory_pressure REAL,
  host_mem_total_mb REAL, host_mem_free_mb REAL, host_mem_usage_percent REAL,
  load_1m REAL, load_5m REAL, load_15m REAL,
  host_cpu_count INTEGER, host_uptime_s INTEGER, cpu_count INTEGER,
  rss_mb REAL, heap_mb REAL,
  container_mem_mb REAL, container_mem_working_set_mb REAL,
  container_mem_cache_mb REAL, container_mem_limit_mb REAL,
  throttle_reason TEXT,
  configured_max INTEGER,
  direct_video_active INTEGER, direct_video_max INTEGER,
  probe_active INTEGER, probe_max INTEGER,
  probe_workers_running INTEGER, probe_workers_idle INTEGER, probe_workers_waiting INTEGER,
  audio_active INTEGER, audio_max INTEGER,
  media_engine_available INTEGER, media_engine_name TEXT, media_engine_version TEXT,
  video_encoder_active TEXT, nvenc_attempts INTEGER, nvenc_fallbacks INTEGER, nvenc_last_fallback INTEGER,
  active_subprocesses INTEGER, background_tasks INTEGER, in_flight_requests INTEGER, draining INTEGER,
  totals_created INTEGER, totals_completed INTEGER, totals_errored INTEGER,
  totals_cancelled INTEGER, totals_expired INTEGER, totals_derived INTEGER
);

CREATE TABLE IF NOT EXISTS jobs (
  job_id TEXT PRIMARY KEY,
  video_id TEXT,
  instance_id TEXT,
  first_seen INTEGER, last_seen INTEGER,
  created_at INTEGER, updated_at INTEGER,
  phase TEXT, progress REAL,
  final_phase TEXT,
  finished_at INTEGER,
  error TEXT
);

CREATE TABLE IF NOT EXISTS events (
  ts INTEGER, kind TEXT,
  detail TEXT
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_snapshots_ts ON snapshots(ts);
CREATE INDEX IF NOT EXISTS idx_jobs_final_phase ON jobs(final_phase);
CREATE INDEX IF NOT EXISTS idx_jobs_finished_at ON jobs(finished_at);
CREATE INDEX IF NOT EXISTS idx_jobs_last_seen ON jobs(last_seen);
CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts);
`;

function addSnapshotColumnIfMissing(db: Database, column: string, definition: string): void {
  const columns = db.query("PRAGMA table_info(snapshots)").all() as { name: string }[];
  if (columns.some((entry) => entry.name === column)) return;
  db.exec(`ALTER TABLE snapshots ADD COLUMN ${column} ${definition}`);
}

const ADDED_SNAPSHOT_COLUMNS: [string, string][] = [
  ["host_mem_total_mb", "REAL"],
  ["host_mem_free_mb", "REAL"],
  ["host_mem_usage_percent", "REAL"],
  ["load_5m", "REAL"],
  ["load_15m", "REAL"],
  ["host_cpu_count", "INTEGER"],
  ["host_uptime_s", "INTEGER"],
  ["cpu_count", "INTEGER"],
  ["heap_mb", "REAL"],
  ["container_mem_working_set_mb", "REAL"],
  ["container_mem_cache_mb", "REAL"],
  ["configured_max", "INTEGER"],
  ["direct_video_active", "INTEGER"],
  ["direct_video_max", "INTEGER"],
  ["probe_active", "INTEGER"],
  ["probe_max", "INTEGER"],
  ["probe_workers_running", "INTEGER"],
  ["probe_workers_idle", "INTEGER"],
  ["probe_workers_waiting", "INTEGER"],
  ["audio_active", "INTEGER"],
  ["audio_max", "INTEGER"],
  ["media_engine_available", "INTEGER"],
  ["media_engine_name", "TEXT"],
  ["media_engine_version", "TEXT"],
  ["video_encoder_active", "TEXT"],
  ["nvenc_attempts", "INTEGER"],
  ["nvenc_fallbacks", "INTEGER"],
  ["nvenc_last_fallback", "INTEGER"],
  ["active_subprocesses", "INTEGER"],
  ["background_tasks", "INTEGER"],
  ["in_flight_requests", "INTEGER"],
  ["draining", "INTEGER"],
  ["totals_derived", "INTEGER"],
];

export function openDatabase(path: string): Database {
  if (path !== ":memory:") {
    mkdirSync(dirname(path), { recursive: true });
  }
  const db = new Database(path);
  if (path !== ":memory:") {
    db.exec("PRAGMA journal_mode = WAL;");
  }
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec(SCHEMA);
  for (const [column, definition] of ADDED_SNAPSHOT_COLUMNS) {
    addSnapshotColumnIfMissing(db, column, definition);
  }
  return db;
}

export function insertSnapshot(db: Database, snapshot: SnapshotRecord): void {
  const placeholders = SNAPSHOT_COLUMNS.map(() => "?").join(", ");
  db.prepare(
    `INSERT OR REPLACE INTO snapshots (${SNAPSHOT_COLUMNS.join(", ")}) VALUES (${placeholders})`,
  ).run(...SNAPSHOT_COLUMNS.map((column) => snapshot[column]));
}

export function getLatestSnapshot(db: Database): SnapshotRecord | null {
  return (db.query("SELECT * FROM snapshots ORDER BY ts DESC LIMIT 1").get() as SnapshotRecord | null) ?? null;
}

export function getSnapshotsBetween(db: Database, fromTs: number, toTs: number): SnapshotRecord[] {
  return db
    .query("SELECT * FROM snapshots WHERE ts >= ? AND ts <= ? ORDER BY ts ASC")
    .all(fromTs, toTs) as SnapshotRecord[];
}

export const TERMINAL_PHASES = new Set(["complete", "error", "cancelled"]);

export interface InstanceJobTotals {
  created: number;
  completed: number;
  errored: number;
  cancelled: number;
  expired: number;
}

/**
 * Job totals observed by this dashboard for one media server instance.
 * Used when the media server does not report runtime.jobTotals itself.
 */
export function getInstanceJobTotals(db: Database, instanceId: string): InstanceJobTotals {
  const row = db
    .query(
      `SELECT
        COUNT(*) AS created,
        COALESCE(SUM(CASE WHEN final_phase = 'complete' THEN 1 ELSE 0 END), 0) AS completed,
        COALESCE(SUM(CASE WHEN final_phase = 'error' THEN 1 ELSE 0 END), 0) AS errored,
        COALESCE(SUM(CASE WHEN final_phase = 'cancelled' THEN 1 ELSE 0 END), 0) AS cancelled,
        COALESCE(SUM(CASE WHEN final_phase = 'unknown' THEN 1 ELSE 0 END), 0) AS expired
      FROM jobs WHERE instance_id = ?`,
    )
    .get(instanceId) as InstanceJobTotals;
  return {
    created: Number(row.created),
    completed: Number(row.completed),
    errored: Number(row.errored),
    cancelled: Number(row.cancelled),
    expired: Number(row.expired),
  };
}

export function upsertJob(db: Database, job: JobUpsertInput, now: number): void {
  const existing = db.query("SELECT * FROM jobs WHERE job_id = ?").get(job.job_id) as JobRecord | null;
  const terminal =
    job.final_phase !== undefined && job.final_phase !== null
      ? job.final_phase
      : job.phase && TERMINAL_PHASES.has(job.phase)
        ? job.phase
        : null;

  if (!existing) {
    db.prepare(
      `INSERT INTO jobs (
        job_id, video_id, instance_id, first_seen, last_seen,
        created_at, updated_at, phase, progress, final_phase, finished_at, error
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      job.job_id,
      job.video_id ?? null,
      job.instance_id ?? null,
      now,
      now,
      job.created_at ?? null,
      job.updated_at ?? null,
      job.phase ?? null,
      job.progress ?? null,
      terminal,
      terminal ? (job.finished_at ?? job.updated_at ?? now) : (job.finished_at ?? null),
      job.error ?? null,
    );
    return;
  }

  const finalPhase = existing.final_phase ?? terminal;
  const finishedAt = existing.finished_at ?? (terminal ? (job.finished_at ?? job.updated_at ?? now) : null);

  db.prepare(
    `UPDATE jobs SET
      video_id = COALESCE(?, video_id),
      instance_id = COALESCE(?, instance_id),
      last_seen = ?,
      created_at = COALESCE(?, created_at),
      updated_at = COALESCE(?, updated_at),
      phase = COALESCE(?, phase),
      progress = COALESCE(?, progress),
      final_phase = ?,
      finished_at = ?,
      error = COALESCE(?, error)
    WHERE job_id = ?`,
  ).run(
    job.video_id ?? null,
    job.instance_id ?? null,
    now,
    job.created_at ?? null,
    job.updated_at ?? null,
    job.phase ?? null,
    job.progress ?? null,
    finalPhase,
    finishedAt,
    job.error ?? null,
    job.job_id,
  );
}

/**
 * Active jobs that have been absent for `missingPolls` successful polls are
 * closed as unknown. Unreachable polls do not count as missing evidence.
 */
export function markMissingJobsUnknown(db: Database, missingPolls = 2): number {
  const result = db
    .prepare(
      `UPDATE jobs SET final_phase = 'unknown', finished_at = COALESCE(finished_at, last_seen)
       WHERE final_phase IS NULL
         AND (
           SELECT COUNT(*) FROM snapshots
           WHERE snapshots.ts > jobs.last_seen AND snapshots.status != 'unreachable'
         ) >= ?`,
    )
    .run(missingPolls);
  return result.changes;
}

export function insertEvent(db: Database, event: EventRecord): void {
  db.prepare("INSERT INTO events (ts, kind, detail) VALUES (?, ?, ?)").run(event.ts, event.kind, event.detail);
}

export function listEvents(db: Database, limit = 50): EventRecord[] {
  return db.query("SELECT ts, kind, detail FROM events ORDER BY ts DESC, rowid DESC LIMIT ?").all(limit) as EventRecord[];
}

export function getRecentEvents(db: Database, sinceTs: number, limit = 50): EventRecord[] {
  return db
    .query("SELECT ts, kind, detail FROM events WHERE ts >= ? ORDER BY ts DESC, rowid DESC LIMIT ?")
    .all(sinceTs, limit) as EventRecord[];
}

export interface PruneResult {
  snapshots: number;
  jobs: number;
  events: number;
}

export function pruneOldData(db: Database, cutoffTs: number): PruneResult {
  const snapshots = db.prepare("DELETE FROM snapshots WHERE ts < ?").run(cutoffTs).changes;
  const events = db.prepare("DELETE FROM events WHERE ts < ?").run(cutoffTs).changes;
  const jobs = db.prepare("DELETE FROM jobs WHERE last_seen < ?").run(cutoffTs).changes;
  return { snapshots, jobs, events };
}


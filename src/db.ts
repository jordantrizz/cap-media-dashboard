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
  rss_mb: number | null;
  container_mem_mb: number | null;
  container_mem_limit_mb: number | null;
  throttle_reason: string | null;
  totals_created: number | null;
  totals_completed: number | null;
  totals_errored: number | null;
  totals_cancelled: number | null;
  totals_expired: number | null;
}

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
  load_1m REAL,
  rss_mb REAL, container_mem_mb REAL, container_mem_limit_mb REAL,
  throttle_reason TEXT,
  totals_created INTEGER, totals_completed INTEGER, totals_errored INTEGER,
  totals_cancelled INTEGER, totals_expired INTEGER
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
  addSnapshotColumnIfMissing(db, "host_mem_total_mb", "REAL");
  addSnapshotColumnIfMissing(db, "host_mem_free_mb", "REAL");
  addSnapshotColumnIfMissing(db, "host_mem_usage_percent", "REAL");
  return db;
}

export function insertSnapshot(db: Database, snapshot: SnapshotRecord): void {
  db.prepare(
    `INSERT OR REPLACE INTO snapshots (
      ts, instance_id, pid, process_uptime_s, status,
      active_jobs, jobs_in_memory,
      slots_active, slots_max, slots_effective_max, can_accept,
      cpu_pressure, memory_pressure,
      host_mem_total_mb, host_mem_free_mb, host_mem_usage_percent,
      load_1m,
      rss_mb, container_mem_mb, container_mem_limit_mb,
      throttle_reason,
      totals_created, totals_completed, totals_errored, totals_cancelled, totals_expired
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    snapshot.ts,
    snapshot.instance_id,
    snapshot.pid,
    snapshot.process_uptime_s,
    snapshot.status,
    snapshot.active_jobs,
    snapshot.jobs_in_memory,
    snapshot.slots_active,
    snapshot.slots_max,
    snapshot.slots_effective_max,
    snapshot.can_accept,
    snapshot.cpu_pressure,
    snapshot.memory_pressure,
    snapshot.host_mem_total_mb,
    snapshot.host_mem_free_mb,
    snapshot.host_mem_usage_percent,
    snapshot.load_1m,
    snapshot.rss_mb,
    snapshot.container_mem_mb,
    snapshot.container_mem_limit_mb,
    snapshot.throttle_reason,
    snapshot.totals_created,
    snapshot.totals_completed,
    snapshot.totals_errored,
    snapshot.totals_cancelled,
    snapshot.totals_expired,
  );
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

export function getSetting(db: Database, key: string): string | null {
  const row = db.query("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | null;
  return row?.value ?? null;
}

export function setSetting(db: Database, key: string, value: string): void {
  db.prepare(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(key, value);
}

export function deleteSetting(db: Database, key: string): void {
  db.prepare("DELETE FROM settings WHERE key = ?").run(key);
}

export interface ImportConfig {
  total: number | null;
  startedAt: number | null;
}

const IMPORT_TOTAL_KEY = "import_total";
const IMPORT_STARTED_AT_KEY = "import_started_at";

function parseStoredPositiveInt(value: string | null): number | null {
  if (value === null) return null;
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function parseStoredTimestamp(value: string | null): number | null {
  if (value === null) return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : null;
}

export function getImportConfig(db: Database): ImportConfig {
  return {
    total: parseStoredPositiveInt(getSetting(db, IMPORT_TOTAL_KEY)),
    startedAt: parseStoredTimestamp(getSetting(db, IMPORT_STARTED_AT_KEY)),
  };
}

export function saveImportConfig(db: Database, total: number, startedAt: number): void {
  if (!Number.isInteger(total) || total <= 0) {
    throw new Error("total must be a positive integer");
  }
  if (!Number.isFinite(startedAt) || startedAt <= 0) {
    throw new Error("startedAt must be a positive timestamp");
  }
  setSetting(db, IMPORT_TOTAL_KEY, String(total));
  setSetting(db, IMPORT_STARTED_AT_KEY, String(Math.trunc(startedAt)));
}

export function clearImportConfig(db: Database): void {
  deleteSetting(db, IMPORT_TOTAL_KEY);
  deleteSetting(db, IMPORT_STARTED_AT_KEY);
}

export function seedImportConfig(db: Database, envTotal: number | undefined, now: number): void {
  if (envTotal === undefined) return;
  if (!Number.isInteger(envTotal) || envTotal <= 0) return;
  const existing = getImportConfig(db);
  if (existing.total !== null) return;
  saveImportConfig(db, envTotal, existing.startedAt ?? now);
}

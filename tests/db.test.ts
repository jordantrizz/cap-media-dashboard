import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, rmSync } from "node:fs";
import {
  getLatestSnapshot,
  getSnapshotsBetween,
  insertEvent,
  insertSnapshot,
  listEvents,
  markMissingJobsUnknown,
  openDatabase,
  pruneOldData,
  upsertJob,
  type SnapshotRecord,
} from "../src/db";

function makeSnapshot(ts: number, overrides: Partial<SnapshotRecord> = {}): SnapshotRecord {
  return {
    ts,
    instance_id: "instance-1",
    pid: 100,
    process_uptime_s: 50,
    status: "ok",
    active_jobs: 1,
    jobs_in_memory: 2,
    slots_active: 1,
    slots_max: 2,
    slots_effective_max: 2,
    can_accept: 1,
    cpu_pressure: 0.1,
    memory_pressure: 0.2,
    host_mem_total_mb: 4096,
    host_mem_free_mb: 2048,
    host_mem_usage_percent: 50,
    load_1m: 0.5,
    load_5m: 0.4,
    load_15m: 0.3,
    host_cpu_count: 8,
    host_uptime_s: 172800,
    cpu_count: 8,
    rss_mb: 64,
    heap_mb: 40,
    container_mem_mb: 128,
    container_mem_working_set_mb: 120,
    container_mem_cache_mb: 8,
    container_mem_limit_mb: 1024,
    throttle_reason: null,
    configured_max: 2,
    direct_video_active: 0,
    direct_video_max: 1,
    probe_active: 0,
    probe_max: 2,
    probe_workers_running: 1,
    probe_workers_idle: 1,
    probe_workers_waiting: 0,
    audio_active: 0,
    audio_max: 2,
    media_engine_available: 1,
    media_engine_name: "mediabunny-server",
    media_engine_version: "node-av",
    video_encoder_active: "libx264",
    nvenc_attempts: null,
    nvenc_fallbacks: null,
    nvenc_last_fallback: null,
    active_subprocesses: 0,
    background_tasks: 0,
    in_flight_requests: 0,
    draining: 0,
    totals_created: 3,
    totals_completed: 1,
    totals_errored: 0,
    totals_cancelled: 0,
    totals_expired: 0,
    totals_derived: 0,
    ...overrides,
  };
}

describe("database storage", () => {
  test("creates schema and stores snapshots", () => {
    const db = openDatabase(":memory:");
    const tables = db
      .query("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all() as { name: string }[];
    expect(tables.map((t) => t.name)).toEqual(["events", "jobs", "settings", "snapshots"]);

    insertSnapshot(db, makeSnapshot(1000));
    insertSnapshot(db, makeSnapshot(2000, { active_jobs: 3 }));
    expect(getLatestSnapshot(db)?.ts).toBe(2000);
    expect(getLatestSnapshot(db)?.active_jobs).toBe(3);
    expect(getSnapshotsBetween(db, 1000, 2000).map((s) => s.ts)).toEqual([1000, 2000]);
  });

  test("upserts jobs, preserves first_seen, and sets terminal phase once", () => {
    const db = openDatabase(":memory:");
    upsertJob(
      db,
      {
        job_id: "job-1",
        video_id: "video-1",
        instance_id: "instance-1",
        created_at: 100,
        updated_at: 200,
        phase: "transcoding",
        progress: 10,
      },
      1000,
    );
    const first = db.query("SELECT * FROM jobs WHERE job_id = 'job-1'").get() as any;
    expect(first.first_seen).toBe(1000);
    expect(first.last_seen).toBe(1000);
    expect(first.final_phase).toBeNull();

    upsertJob(
      db,
      { job_id: "job-1", progress: 50, updated_at: 300, phase: "transcoding" },
      2000,
    );
    const second = db.query("SELECT * FROM jobs WHERE job_id = 'job-1'").get() as any;
    expect(second.first_seen).toBe(1000);
    expect(second.last_seen).toBe(2000);
    expect(second.progress).toBe(50);

    upsertJob(
      db,
      { job_id: "job-1", phase: "complete", progress: 100, updated_at: 400 },
      3000,
    );
    const finished = db.query("SELECT * FROM jobs WHERE job_id = 'job-1'").get() as any;
    expect(finished.final_phase).toBe("complete");
    expect(finished.finished_at).toBe(400);

    upsertJob(
      db,
      { job_id: "job-1", phase: "error", updated_at: 500 },
      4000,
    );
    const sticky = db.query("SELECT * FROM jobs WHERE job_id = 'job-1'").get() as any;
    expect(sticky.final_phase).toBe("complete");
    expect(sticky.finished_at).toBe(400);
  });

  test("marks jobs unknown after two successful missing polls", () => {
    const db = openDatabase(":memory:");
    insertSnapshot(db, makeSnapshot(1000));
    upsertJob(db, { job_id: "job-a", phase: "processing" }, 1000);

    insertSnapshot(db, makeSnapshot(2000));
    expect(markMissingJobsUnknown(db)).toBe(0);

    insertSnapshot(db, makeSnapshot(3000, { status: "unreachable" }));
    expect(markMissingJobsUnknown(db)).toBe(0);

    insertSnapshot(db, makeSnapshot(4000));
    expect(markMissingJobsUnknown(db)).toBe(1);
    const job = db.query("SELECT * FROM jobs WHERE job_id = 'job-a'").get() as any;
    expect(job.final_phase).toBe("unknown");
    expect(job.finished_at).toBe(1000);
  });

  test("stores and lists events with limit", () => {
    const db = openDatabase(":memory:");
    insertEvent(db, { ts: 1000, kind: "restart", detail: "first" });
    insertEvent(db, { ts: 2000, kind: "unreachable", detail: "second" });
    insertEvent(db, { ts: 3000, kind: "recovered", detail: null });
    expect(listEvents(db, 2).map((e) => e.kind)).toEqual(["recovered", "unreachable"]);
    expect(listEvents(db, 50)).toHaveLength(3);
  });

  test("prunes old snapshots, jobs, and events", () => {
    const db = openDatabase(":memory:");
    insertSnapshot(db, makeSnapshot(1000));
    insertSnapshot(db, makeSnapshot(5000));
    insertEvent(db, { ts: 1000, kind: "restart", detail: null });
    insertEvent(db, { ts: 5000, kind: "restart", detail: null });
    upsertJob(db, { job_id: "old", phase: "processing" }, 1000);
    upsertJob(db, { job_id: "new", phase: "processing" }, 5000);

    const result = pruneOldData(db, 3000);
    expect(result).toEqual({ snapshots: 1, events: 1, jobs: 1 });
    expect((db.query("SELECT COUNT(*) AS n FROM snapshots").get() as any).n).toBe(1);
    expect((db.query("SELECT COUNT(*) AS n FROM events").get() as any).n).toBe(1);
    expect((db.query("SELECT COUNT(*) AS n FROM jobs").get() as any).n).toBe(1);
  });

  test("openDatabase migrates host memory columns on a legacy schema and creates parent directories", () => {
    const dir = `/tmp/cap-media-dashboard-test-${Date.now()}`;
    mkdirSync(dir, { recursive: true });
    const path = `${dir}/legacy.db`;
    const legacy = new Database(path);
    legacy.exec(`CREATE TABLE snapshots (
      ts INTEGER PRIMARY KEY,
      instance_id TEXT, pid INTEGER, process_uptime_s INTEGER,
      status TEXT,
      active_jobs INTEGER, jobs_in_memory INTEGER,
      slots_active INTEGER, slots_max INTEGER, slots_effective_max INTEGER,
      can_accept INTEGER,
      cpu_pressure REAL, memory_pressure REAL, load_1m REAL,
      rss_mb REAL, container_mem_mb REAL, container_mem_limit_mb REAL,
      throttle_reason TEXT,
      totals_created INTEGER, totals_completed INTEGER, totals_errored INTEGER,
      totals_cancelled INTEGER, totals_expired INTEGER
    );`);
    legacy.close();

    const db = openDatabase(path);
    const columns = (db.query("PRAGMA table_info(snapshots)").all() as { name: string }[]).map((c) => c.name);
    for (const column of [
      "host_mem_total_mb",
      "host_mem_free_mb",
      "host_mem_usage_percent",
      "load_5m",
      "load_15m",
      "host_cpu_count",
      "host_uptime_s",
      "cpu_count",
      "heap_mb",
      "container_mem_working_set_mb",
      "container_mem_cache_mb",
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
      "totals_derived",
    ]) {
      expect(columns).toContain(column);
    }
    insertSnapshot(db, makeSnapshot(1000));
    expect(getLatestSnapshot(db)).toMatchObject({
      ts: 1000,
      host_mem_total_mb: 4096,
      host_mem_free_mb: 2048,
      host_mem_usage_percent: 50,
      load_5m: 0.4,
      container_mem_working_set_mb: 120,
      direct_video_max: 1,
      media_engine_version: "node-av",
      video_encoder_active: "libx264",
      draining: 0,
    });
    db.close();
    const reopened = new Database(path);
    expect((reopened.query("SELECT COUNT(*) AS n FROM snapshots").get() as any).n).toBe(1);
    reopened.close();

    const fresh = openDatabase(`${dir}/nested/dashboard.db`);
    insertSnapshot(fresh, makeSnapshot(2000));
    expect(getLatestSnapshot(fresh)?.ts).toBe(2000);
    fresh.close();
    rmSync(dir, { recursive: true, force: true });
  });
});

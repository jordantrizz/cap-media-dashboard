import { describe, expect, test } from "bun:test";
import healthFixture from "./fixtures/health.json";
import videoFixture from "./fixtures/video-status.json";
import { createApp } from "../src/app";
import { insertEvent, insertSnapshot, openDatabase, upsertJob, type SnapshotRecord } from "../src/db";
import { createPollerState, pollOnce } from "../src/poller";

const NOW = new Date("2026-12-16T12:00:00Z").getTime();

function snap(ts: number, overrides: Partial<SnapshotRecord> = {}): SnapshotRecord {
  return {
    ts,
    instance_id: "inst-1",
    pid: 100,
    process_uptime_s: 100,
    status: "ok",
    active_jobs: 1,
    jobs_in_memory: 2,
    slots_active: 1,
    slots_max: 4,
    slots_effective_max: 3,
    can_accept: 1,
    cpu_pressure: 0.2,
    memory_pressure: 0.3,
    host_mem_total_mb: 4096,
    host_mem_free_mb: 2048,
    host_mem_usage_percent: 50,
    load_1m: 0.5,
    load_5m: 1,
    load_15m: 0.5,
    host_cpu_count: 8,
    host_uptime_s: 172800,
    cpu_count: 8,
    rss_mb: 100,
    heap_mb: 60,
    container_mem_mb: 200,
    container_mem_working_set_mb: 180,
    container_mem_cache_mb: 20,
    container_mem_limit_mb: 1024,
    throttle_reason: null,
    configured_max: 4,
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
    totals_created: 5,
    totals_completed: 2,
    totals_errored: 0,
    totals_cancelled: 0,
    totals_expired: 0,
    totals_derived: 0,
    ...overrides,
  };
}

describe("API routes", () => {
  test("empty database returns safe empty responses", async () => {
    const db = openDatabase(":memory:");
    const app = createApp({ db, now: () => NOW });
    const now = await (await app.request("/api/now")).json();
    expect(now.snapshot).toBeNull();
    expect(now.activeJobs).toEqual([]);
    expect(now.state.unreachable).toBe(false);

    const history = await (await app.request("/api/history?range=1h")).json();
    expect(history.points).toEqual([]);

    const jobs = await (await app.request("/api/jobs")).json();
    expect(jobs.jobs).toEqual([]);
    expect(jobs.total).toBe(0);

    const stats = await (await app.request("/api/stats?range=1h")).json();
    expect(stats.completed).toBe(0);
    expect(stats.errored).toBe(0);
    expect(stats.errorRate).toBe(0);
    expect(stats.averageDurationMs).toBeNull();
    expect(stats.p95DurationMs).toBeNull();

    const health = await app.request("/healthz");
    expect(health.status).toBe(200);
    const healthBody = await health.json();
    expect(healthBody.lastSuccessfulPollAt).toBeNull();
  });

  test("/api/now returns latest snapshot, active jobs with stalling flag, and restart state", async () => {
    const db = openDatabase(":memory:");
    insertSnapshot(db, snap(NOW - 1000, { active_jobs: 2, slots_active: 2 }));
    upsertJob(
      db,
      {
        job_id: "job-stale",
        video_id: "vid-stale",
        created_at: NOW - 10 * 60 * 1000,
        updated_at: NOW - 6 * 60 * 1000,
        phase: "transcoding",
        progress: 25,
      },
      NOW - 1000,
    );
    upsertJob(
      db,
      {
        job_id: "job-fresh",
        video_id: "vid-fresh",
        created_at: NOW - 2 * 60 * 1000,
        updated_at: NOW - 60 * 1000,
        phase: "uploading",
        progress: 80,
      },
      NOW - 1000,
    );
    upsertJob(
      db,
      {
        job_id: "job-done",
        created_at: NOW - 20 * 60 * 1000,
        updated_at: NOW - 5 * 60 * 1000,
        phase: "complete",
        progress: 100,
      },
      NOW - 1000,
    );
    insertEvent(db, { ts: NOW - 2 * 60 * 1000, kind: "restart", detail: "pid changed" });

    const app = createApp({ db, now: () => NOW });
    const body = await (await app.request("/api/now")).json();
    expect(body.snapshot.ts).toBe(NOW - 1000);
    expect(body.snapshot.load_5m).toBe(1);
    expect(body.snapshot.host_cpu_count).toBe(8);
    expect(body.snapshot.container_mem_working_set_mb).toBe(180);
    expect(body.snapshot.probe_workers_running).toBe(1);
    expect(body.snapshot.media_engine_version).toBe("node-av");
    expect(body.snapshot.active_subprocesses).toBe(0);
    expect(body.snapshot.draining).toBe(0);
    expect(body.activeJobs).toHaveLength(2);
    const stale = body.activeJobs.find((j: any) => j.jobId === "job-stale");
    expect(stale.stalling).toBe(true);
    expect(stale.minutesSinceUpdate).toBe(6);
    expect(stale.ageMinutes).toBe(10);
    const fresh = body.activeJobs.find((j: any) => j.jobId === "job-fresh");
    expect(fresh.stalling).toBe(false);
    expect(body.state.restartRecent).toBe(true);
    expect(body.state.lastRestartAt).toBe(NOW - 2 * 60 * 1000);
    expect(body.state.lastRestartDetail).toBe("pid changed");
    expect(body.state.lastSuccessfulPollAt).toBe(NOW - 1000);
  });

  test("/api/now reports unreachable and draining states", async () => {
    const db = openDatabase(":memory:");
    insertSnapshot(db, snap(NOW - 2000));
    insertSnapshot(db, snap(NOW - 1000, { status: "unreachable", active_jobs: null, slots_active: null }));
    const app = createApp({ db, now: () => NOW });
    const body = await (await app.request("/api/now")).json();
    expect(body.state.unreachable).toBe(true);
    expect(body.state.lastSuccessfulPollAt).toBe(NOW - 2000);
  });

  test("/api/history downsamples snapshots and counts finished jobs per bucket", async () => {
    const db = openDatabase(":memory:");
    const alignedNow = 1_700_000_040_000;
    const bucketA = alignedNow - 120_000;
    const bucketB = alignedNow - 60_000;
    insertSnapshot(db, snap(bucketA, { cpu_pressure: 0.2, active_jobs: 1, host_mem_usage_percent: 40 }));
    insertSnapshot(
      db,
      snap(bucketA + 1000, {
        cpu_pressure: 0.4,
        active_jobs: 3,
        host_mem_usage_percent: 60,
        load_5m: 3,
        container_mem_working_set_mb: 200,
      }),
    );
    insertSnapshot(db, snap(bucketB, { cpu_pressure: 0.6, active_jobs: 5, host_mem_usage_percent: 70 }));
    upsertJob(
      db,
      { job_id: "h-complete", created_at: bucketA - 1000, updated_at: bucketA + 500, phase: "complete", finished_at: bucketA + 500 },
      bucketA,
    );
    upsertJob(
      db,
      { job_id: "h-error", created_at: bucketB - 1000, updated_at: bucketB + 500, phase: "error", finished_at: bucketB + 500 },
      bucketB,
    );

    const app = createApp({ db, now: () => alignedNow });
    const body = await (await app.request("/api/history?range=1h")).json();
    expect(body.range).toBe("1h");
    expect(body.bucketMs).toBe(60_000);
    expect(body.points).toHaveLength(2);
    expect(body.points[0].ts).toBe(bucketA);
    expect(body.points[0].samples).toBe(2);
    expect(body.points[0].activeJobs).toBeCloseTo(2);
    expect(body.points[0].cpuPressure).toBeCloseTo(0.3);
    expect(body.points[0].hostMemUsagePercent).toBeCloseTo(50);
    expect(body.points[0].load5m).toBeCloseTo(2);
    expect(body.points[0].load15m).toBeCloseTo(0.5);
    expect(body.points[0].hostCpuCount).toBeCloseTo(8);
    expect(body.points[0].containerMemWorkingSetMb).toBeCloseTo(190);
    expect(body.points[0].heapMb).toBeCloseTo(60);
    expect(body.points[0].directVideoMax).toBeCloseTo(1);
    expect(body.points[0].probeMax).toBeCloseTo(2);
    expect(body.points[0].audioMax).toBeCloseTo(2);
    expect(body.points[0].mediaEngineVersion).toBe("node-av");
    expect(body.points[0].videoEncoderActive).toBe("libx264");
    expect(body.points[0].activeSubprocesses).toBeCloseTo(0);
    expect(body.points[0].draining).toBe(0);
    expect(body.points[0].completed).toBe(1);
    expect(body.points[0].errored).toBe(0);
    expect(body.points[1].ts).toBe(bucketB);
    expect(body.points[1].activeJobs).toBe(5);
    expect(body.points[1].hostMemUsagePercent).toBeCloseTo(70);
    expect(body.points[1].errored).toBe(1);
  });

  test("/api/jobs filters by status and paginates", async () => {
    const db = openDatabase(":memory:");
    upsertJob(db, { job_id: "a1", phase: "processing", updated_at: NOW - 1000 }, NOW - 1000);
    upsertJob(db, { job_id: "a2", phase: "uploading", updated_at: NOW - 2000 }, NOW - 1000);
    upsertJob(db, { job_id: "c1", phase: "complete", updated_at: NOW - 3000 }, NOW - 1000);
    upsertJob(db, { job_id: "e1", phase: "error", updated_at: NOW - 4000, error: "boom" }, NOW - 1000);
    upsertJob(db, { job_id: "x1", phase: "cancelled", updated_at: NOW - 5000 }, NOW - 1000);
    const app = createApp({ db, now: () => NOW });

    const active = await (await app.request("/api/jobs?status=active")).json();
    expect(active.total).toBe(2);
    expect(active.jobs.map((j: any) => j.jobId).sort()).toEqual(["a1", "a2"]);

    const complete = await (await app.request("/api/jobs?status=complete")).json();
    expect(complete.jobs.map((j: any) => j.jobId)).toEqual(["c1"]);

    const error = await (await app.request("/api/jobs?status=error")).json();
    expect(error.jobs[0].jobId).toBe("e1");
    expect(error.jobs[0].error).toBe("boom");

    const all = await (await app.request("/api/jobs?status=all&limit=2&offset=1")).json();
    expect(all.total).toBe(5);
    expect(all.limit).toBe(2);
    expect(all.offset).toBe(1);
    expect(all.jobs).toHaveLength(2);
  });

  test("/api/stats computes throughput, error rate, durations, and p95", async () => {
    const db = openDatabase(":memory:");
    const day = 60 * 60 * 1000;
    const jobs = [
      { id: "s1", phase: "complete", created: NOW - day - 1000, finished: NOW - day, dur: 1000 },
      { id: "s2", phase: "complete", created: NOW - 30 * 60 * 1000 - 2000, finished: NOW - 30 * 60 * 1000, dur: 2000 },
      { id: "s3", phase: "complete", created: NOW - 10 * 60 * 1000 - 3000, finished: NOW - 10 * 60 * 1000, dur: 3000 },
      { id: "s4", phase: "error", created: NOW - 5 * 60 * 1000 - 4000, finished: NOW - 5 * 60 * 1000, dur: 4000 },
    ];
    for (const job of jobs) {
      upsertJob(
        db,
        {
          job_id: job.id,
          created_at: job.created,
          updated_at: job.finished,
          phase: job.phase,
          finished_at: job.finished,
        },
        NOW - day * 2,
      );
    }
    upsertJob(
      db,
      { job_id: "old", created_at: NOW - 3 * 60 * 60 * 1000, updated_at: NOW - 2 * 60 * 60 * 1000, phase: "complete", finished_at: NOW - 2 * 60 * 60 * 1000 },
      NOW,
    );

    const app = createApp({ db, now: () => NOW });
    const stats = await (await app.request("/api/stats?range=1h")).json();
    expect(stats.range).toBe("1h");
    expect(stats.completed).toBe(3);
    expect(stats.errored).toBe(1);
    expect(stats.cancelled).toBe(0);
    expect(stats.errorRate).toBeCloseTo(0.25);
    expect(stats.completedPerHour).toBeCloseTo(3);
    expect(stats.averageDurationMs).toBeCloseTo(2500);
    expect(stats.p95DurationMs).toBe(4000);
    expect(stats.completedToday).toBe(4);

    const wider = await (await app.request("/api/stats?range=6h")).json();
    expect(wider.completed).toBe(4);
    expect(wider.completedPerHour).toBeCloseTo(4 / 6);
  });

  test("rejects invalid query parameters with 400 JSON", async () => {
    const db = openDatabase(":memory:");
    const app = createApp({ db, now: () => NOW });
    for (const path of [
      "/api/history?range=2h",
      "/api/stats?range=30d",
      "/api/jobs?status=pending",
      "/api/jobs?limit=0",
      "/api/jobs?limit=501",
      "/api/jobs?limit=abc",
      "/api/jobs?offset=-1",
      "/api/events?limit=0",
    ]) {
      const response = await app.request(path);
      expect(response.status).toBe(400);
      const body = await response.json();
      expect(typeof body.error).toBe("string");
    }
  });

  test("import endpoint is removed and stats no longer expose ETA fields", async () => {
    const db = openDatabase(":memory:");
    const app = createApp({ db, now: () => NOW });
    const response = await app.request("/api/import", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ total: 10 }),
    });
    expect(response.status).toBe(404);
    const stats = await (await app.request("/api/stats?range=1h")).json();
    for (const key of [
      "importTotal",
      "importStartedAt",
      "importCompleted",
      "importRemaining",
      "importPercent",
      "recentCompletedPerHour",
      "etaSeconds",
      "etaAt",
    ]) {
      expect(key in stats).toBe(false);
    }
    const html = await (await app.request("/")).text();
    expect(html).not.toContain("import-form");
    expect(html).not.toContain("/api/import");
  });

  test("never exposes the media server secret in any response", async () => {
    const secret = "super-secret-api-test-value";
    const db = openDatabase(":memory:");
    const state = createPollerState();
    const config = {
      mediaServerUrl: "http://media.test:3456",
      mediaServerSecret: secret,
      retentionDays: 14,
      pollIntervalSeconds: 5,
    };
    const fetchImpl = (async (input: string | URL | Request) => {
      return Response.json(String(input).endsWith("/health") ? healthFixture : videoFixture);
    }) as typeof fetch;
    await pollOnce({ db, config, fetchImpl, now: () => NOW, state });
    insertEvent(db, { ts: NOW, kind: "unreachable", detail: "health request timed out" });

    const app = createApp({ db, now: () => NOW, getPollerState: () => state });
    for (const path of [
      "/healthz",
      "/api/now",
      "/api/history?range=1h",
      "/api/jobs?status=all",
      "/api/stats?range=1h",
      "/api/events",
      "/api/debug",
    ]) {
      const response = await app.request(path);
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).not.toContain(secret);
    }
  });
});

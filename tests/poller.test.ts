import { describe, expect, test } from "bun:test";
import healthFixture from "./fixtures/health.json";
import videoFixture from "./fixtures/video-status.json";
import healthLegacyFixture from "./fixtures/health-legacy.json";
import videoLegacyFixture from "./fixtures/video-status-legacy.json";
import { getLatestSnapshot, insertEvent, insertSnapshot, listEvents, openDatabase, upsertJob } from "../src/db";
import { createPoller, createPollerState, pollOnce, type PollerConfig } from "../src/poller";

const config: PollerConfig = {
  mediaServerUrl: "http://media.test:3456",
  mediaServerSecret: "test-secret-value",
  retentionDays: 14,
  pollIntervalSeconds: 5,
};

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

function makeFetch(options: {
  health?: any;
  video?: any;
  fail?: "timeout" | "http" | "json" | "network";
  status?: number;
  onCall?: (url: string, init?: RequestInit) => void;
} = {}): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    options.onCall?.(url, init);
    if (options.fail === "timeout") {
      const error = new Error("timed out");
      error.name = "TimeoutError";
      throw error;
    }
    if (options.fail === "network") throw new Error("connect ECONNREFUSED");
    if (options.fail === "http") return new Response("nope", { status: options.status ?? 500 });
    if (options.fail === "json") return new Response("not json", { status: 200 });
    const isHealth = url.endsWith("/health");
    return Response.json(isHealth ? (options.health ?? healthFixture) : (options.video ?? videoFixture));
  }) as typeof fetch;
}

describe("pollOnce", () => {
  test("fetches both endpoints with auth header and stores snapshot and jobs", async () => {
    const db = openDatabase(":memory:");
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const fetchImpl = makeFetch({
      onCall: (url, init) => calls.push({ url, headers: init?.headers as Record<string, string> }),
    });
    const outcome = await pollOnce({ db, config, fetchImpl, now: () => 1_700_000_100_000 });
    expect(outcome.ok).toBe(true);
    expect(calls.map((c) => c.url).sort()).toEqual([
      "http://media.test:3456/health",
      "http://media.test:3456/video/status",
    ]);
    for (const call of calls) {
      expect(call.headers["x-media-server-secret"]).toBe("test-secret-value");
    }
    const snapshot = getLatestSnapshot(db);
    expect(snapshot?.status).toBe("ok");
    expect(snapshot?.slots_active).toBe(2);
    expect(snapshot?.slots_effective_max).toBe(3);
    expect(snapshot?.host_mem_usage_percent).toBe(75);
    expect(snapshot?.container_mem_working_set_mb).toBe(480);
    expect(snapshot?.container_mem_limit_mb).toBe(2048);
    expect(snapshot?.load_5m).toBe(1.1);
    expect(snapshot?.direct_video_active).toBe(1);
    expect(snapshot?.probe_max).toBe(3);
    expect(snapshot?.probe_workers_running).toBe(2);
    expect(snapshot?.audio_max).toBe(2);
    expect(snapshot?.media_engine_available).toBe(1);
    expect(snapshot?.video_encoder_active).toBe("nvenc");
    expect(snapshot?.active_subprocesses).toBe(2);
    expect(snapshot?.totals_created).toBe(12);
    expect(snapshot?.totals_completed).toBe(8);
    expect(snapshot?.totals_derived).toBe(0);
    const jobs = db.query("SELECT * FROM jobs ORDER BY job_id").all() as any[];
    expect(jobs.map((j) => j.job_id)).toEqual(["job-1", "job-2"]);
    expect(jobs[0].last_seen).toBe(1_700_000_100_000);
  });

  test("derives counts for legacy payloads and job totals from dashboard history", async () => {
    const db = openDatabase(":memory:");
    const state = createPollerState();
    upsertJob(
      db,
      { job_id: "legacy-old-error", instance_id: "inst-legacy-7f3a", phase: "error", updated_at: 900 },
      900,
    );
    upsertJob(
      db,
      { job_id: "legacy-old-cancelled", instance_id: "inst-legacy-7f3a", phase: "cancelled", updated_at: 900 },
      900,
    );
    upsertJob(
      db,
      { job_id: "legacy-old-unknown", instance_id: "inst-legacy-7f3a", phase: "processing", final_phase: "unknown", updated_at: 900 },
      900,
    );
    upsertJob(
      db,
      { job_id: "other-instance-complete", instance_id: "inst-other", phase: "complete", updated_at: 900 },
      900,
    );
    const fetchImpl = (async (input: string | URL | Request) => {
      return Response.json(String(input).endsWith("/health") ? healthLegacyFixture : videoLegacyFixture);
    }) as typeof fetch;
    const outcome = await pollOnce({ db, config, fetchImpl, now: () => 1_700_000_200_000, state });
    expect(outcome.ok).toBe(true);

    const snapshot = getLatestSnapshot(db);
    expect(snapshot?.jobs_in_memory).toBe(2);
    expect(snapshot?.draining).toBe(0);
    expect(snapshot?.totals_created).toBe(5);
    expect(snapshot?.totals_completed).toBe(1);
    expect(snapshot?.totals_errored).toBe(1);
    expect(snapshot?.totals_cancelled).toBe(1);
    expect(snapshot?.totals_expired).toBe(1);
    expect(snapshot?.totals_derived).toBe(1);
    expect(state.lastSuccessfulPoll?.snapshot.totals_derived).toBe(1);
  });

  test("records unreachable once, then recovered on success", async () => {
    const db = openDatabase(":memory:");
    const state = createPollerState();
    let now = 1000;
    const timeoutFetch = makeFetch({ fail: "timeout" });
    const first = await pollOnce({ db, config, fetchImpl: timeoutFetch, now: () => now, state });
    expect(first.ok).toBe(false);
    expect(first.reason).toContain("timed out");
    expect(getLatestSnapshot(db)?.status).toBe("unreachable");
    expect(listEvents(db).map((e) => e.kind)).toEqual(["unreachable"]);

    now = 2000;
    await pollOnce({ db, config, fetchImpl: makeFetch({ fail: "http", status: 503 }), now: () => now, state });
    expect(listEvents(db).filter((e) => e.kind === "unreachable")).toHaveLength(1);
    expect(state.consecutiveFailures).toBe(2);
    expect(state.lastError).toContain("HTTP 503");

    now = 3000;
    const recovered = await pollOnce({ db, config, fetchImpl: makeFetch(), now: () => now, state });
    expect(recovered.ok).toBe(true);
    expect(getLatestSnapshot(db)?.status).toBe("ok");
    const kinds = listEvents(db).map((e) => e.kind);
    expect(kinds).toContain("recovered");
    expect(kinds.filter((k) => k === "unreachable")).toHaveLength(1);
    expect(kinds.filter((k) => k === "recovered")).toHaveLength(1);
    expect(state.unreachable).toBe(false);
    expect(state.lastSuccessfulPollAt).toBe(3000);
  });

  test("handles invalid JSON as unreachable", async () => {
    const db = openDatabase(":memory:");
    const outcome = await pollOnce({
      db,
      config,
      fetchImpl: makeFetch({ fail: "json" }),
      now: () => 1000,
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.reason).toContain("invalid JSON");
  });

  test("treats a draining health 503 response as reachable and draining", async () => {
    const db = openDatabase(":memory:");
    const drainingHealth = clone(healthFixture);
    drainingHealth.status = "draining";
    const fetchImpl = (async (input: string | URL | Request) => {
      if (String(input).endsWith("/health")) return Response.json(drainingHealth, { status: 503 });
      return Response.json(videoFixture);
    }) as typeof fetch;
    const outcome = await pollOnce({ db, config, fetchImpl, now: () => 1000 });
    expect(outcome.ok).toBe(true);
    expect(getLatestSnapshot(db)?.status).toBe("draining");
    expect(listEvents(db).some((e) => e.kind === "unreachable")).toBe(false);
  });

  test("detects restart from process uptime decrease or instance/pid change", async () => {
    const db = openDatabase(":memory:");
    const state = createPollerState();
    await pollOnce({ db, config, fetchImpl: makeFetch(), now: () => 1000, state });

    const health2 = clone(healthFixture);
    health2.system.processUptimeSeconds = 5;
    await pollOnce({ db, config, fetchImpl: makeFetch({ health: health2 }), now: () => 2000, state });

    const video3 = clone(videoFixture);
    video3.instanceId = "inst-new";
    video3.pid = 9999;
    await pollOnce({ db, config, fetchImpl: makeFetch({ video: video3 }), now: () => 3000, state });

    const events = listEvents(db).filter((e) => e.kind === "restart");
    expect(events).toHaveLength(2);
    expect(events[0].detail).toContain("instanceId changed");
    expect(events[0].detail).toContain("pid changed");
    expect(state.lastRestartAt).toBe(3000);
  });

  test("records terminal phases, errors, and marks missing jobs unknown after two polls", async () => {
    const db = openDatabase(":memory:");
    const state = createPollerState();
    await pollOnce({ db, config, fetchImpl: makeFetch(), now: () => 1000, state });

    const video2 = clone(videoFixture);
    video2.jobs[0].phase = "error";
    video2.jobs[0].error = "encoder failed";
    video2.jobs[0].updatedAt = 2500;
    await pollOnce({ db, config, fetchImpl: makeFetch({ video: video2 }), now: () => 2000, state });
    const errored = db.query("SELECT * FROM jobs WHERE job_id = 'job-1'").get() as any;
    expect(errored.final_phase).toBe("error");
    expect(errored.finished_at).toBe(2500);
    expect(listEvents(db).filter((e) => e.kind === "job_error")).toHaveLength(1);

    const video3 = clone(videoFixture);
    video3.jobs = [];
    await pollOnce({ db, config, fetchImpl: makeFetch({ video: video3 }), now: () => 3000, state });
    const missingOnce = db.query("SELECT * FROM jobs WHERE job_id = 'job-2'").get() as any;
    expect(missingOnce.final_phase).toBeNull();

    await pollOnce({ db, config, fetchImpl: makeFetch({ video: video3 }), now: () => 4000, state });
    const missingTwice = db.query("SELECT * FROM jobs WHERE job_id = 'job-2'").get() as any;
    expect(missingTwice.final_phase).toBe("unknown");
    expect(missingTwice.finished_at).toBe(2000);
  });

  test("records throttled transitions and stalled jobs once", async () => {
    const db = openDatabase(":memory:");
    const state = createPollerState();
    const video = clone(videoFixture);
    video.jobs[0].updatedAt = 1000;
    await pollOnce({ db, config, fetchImpl: makeFetch({ video }), now: () => 1000, state });
    expect(listEvents(db).filter((e) => e.kind === "throttled")).toHaveLength(1);

    const stalledVideo = clone(videoFixture);
    stalledVideo.jobs[0].updatedAt = 0;
    await pollOnce({ db, config, fetchImpl: makeFetch({ video: stalledVideo }), now: () => 5 * 60 * 1000, state });
    await pollOnce({ db, config, fetchImpl: makeFetch({ video: stalledVideo }), now: () => 5 * 60 * 1000 + 1000, state });
    const stalled = listEvents(db).filter((e) => e.kind === "job_stalled");
    expect(stalled).toHaveLength(1);
    expect(stalled[0].detail).toContain("job-1");

    const throttled = clone(healthFixture);
    throttled.system.throttleReason = "memory";
    throttled.runtime.slots = throttled.runtime.slots;
    const videoMemory = clone(videoFixture);
    videoMemory.resources.throttleReason = "memory";
    videoMemory.jobs[0].updatedAt = 5 * 60 * 1000 + 500;
    videoMemory.jobs[1].updatedAt = 5 * 60 * 1000 + 500;
    await pollOnce({ db, config, fetchImpl: makeFetch({ health: throttled, video: videoMemory }), now: () => 5 * 60 * 1000 + 1000, state });
    const throttleEvents = listEvents(db).filter((e) => e.kind === "throttled");
    expect(throttleEvents.map((e) => e.detail)).toEqual(["memory", "cpu"]);
  });

  test("prunes old rows at most once per hour", async () => {
    const db = openDatabase(":memory:");
    const state = createPollerState();
    const day = 24 * 60 * 60 * 1000;
    const now = 100 * day;
    insertSnapshot(db, {
      ts: 1,
      instance_id: null,
      pid: null,
      process_uptime_s: null,
      status: "ok",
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
    });
    insertEvent(db, { ts: 1, kind: "restart", detail: "old" });
    await pollOnce({ db, config, fetchImpl: makeFetch(), now: () => now, state });
    expect((db.query("SELECT COUNT(*) AS n FROM snapshots WHERE ts = 1").get() as any).n).toBe(0);
    expect(state.lastPruneAt).toBe(now);

    insertEvent(db, { ts: 1, kind: "restart", detail: "still-old" });
    await pollOnce({ db, config, fetchImpl: makeFetch(), now: () => now + 1000, state });
    expect((db.query("SELECT COUNT(*) AS n FROM events WHERE ts = 1").get() as any).n).toBe(1);

    await pollOnce({ db, config, fetchImpl: makeFetch(), now: () => now + 60 * 60 * 1000, state });
    expect((db.query("SELECT COUNT(*) AS n FROM events WHERE ts = 1").get() as any).n).toBe(0);
  });
});

describe("createPoller", () => {
  test("polls immediately and repeats on the interval until stopped", async () => {
    const db = openDatabase(":memory:");
    let calls = 0;
    const fetchImpl = makeFetch({ onCall: () => { calls += 1; } }) as typeof fetch;
    const wrappedFetch = (async (...args: Parameters<typeof fetch>) => {
      calls += 1;
      return fetchImpl(...args);
    }) as typeof fetch;
    const poller = createPoller({ db, config: { ...config, pollIntervalSeconds: 0.01 }, fetchImpl: wrappedFetch });
    poller.start();
    await new Promise((resolve) => setTimeout(resolve, 60));
    poller.stop();
    const countAtStop = calls;
    expect(countAtStop).toBeGreaterThanOrEqual(4);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(calls).toBe(countAtStop);
  });
});

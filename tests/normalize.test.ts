import { describe, expect, test } from "bun:test";
import healthFixture from "./fixtures/health.json";
import videoFixture from "./fixtures/video-status.json";
import { normalizeJobs, normalizeSnapshot, terminalPhaseFor } from "../src/normalize";

describe("normalizeSnapshot", () => {
  test("maps complete health and video fixtures", () => {
    const snapshot = normalizeSnapshot(healthFixture, videoFixture, 123456);
    expect(snapshot).toMatchObject({
      ts: 123456,
      instance_id: "inst-abc",
      pid: 1234,
      process_uptime_s: 3600,
      status: "ok",
      active_jobs: 2,
      jobs_in_memory: 5,
      slots_active: 2,
      slots_max: 4,
      slots_effective_max: 3,
      can_accept: 1,
      cpu_pressure: 0.2,
      memory_pressure: 0.25,
      host_mem_total_mb: 2048,
      host_mem_free_mb: 900,
      host_mem_usage_percent: 75,
      load_1m: 1.25,
      load_5m: 1.1,
      load_15m: 0.9,
      host_cpu_count: 16,
      host_uptime_s: 86400,
      cpu_count: 8,
      rss_mb: 220.5,
      heap_mb: 120.2,
      container_mem_mb: 512,
      container_mem_working_set_mb: 480,
      container_mem_cache_mb: 32,
      container_mem_limit_mb: 2048,
      throttle_reason: "cpu",
      configured_max: 4,
      direct_video_active: 1,
      direct_video_max: 2,
      probe_active: 1,
      probe_max: 3,
      probe_workers_running: 2,
      probe_workers_idle: 1,
      probe_workers_waiting: 0,
      audio_active: 0,
      audio_max: 2,
      media_engine_available: 1,
      media_engine_name: "mediabunny-server",
      media_engine_version: "node-av",
      video_encoder_active: "nvenc",
      nvenc_attempts: 4,
      nvenc_fallbacks: 1,
      nvenc_last_fallback: 1,
      active_subprocesses: 2,
      background_tasks: 1,
      in_flight_requests: 0,
      draining: 0,
      totals_created: 12,
      totals_completed: 8,
      totals_errored: 1,
      totals_cancelled: 1,
      totals_expired: 2,
    });
  });

  test("survives missing or completely invalid payloads", () => {
    const snapshot = normalizeSnapshot(null, undefined, 100);
    expect(snapshot.ts).toBe(100);
    expect(snapshot.status).toBe("degraded");
    expect(snapshot.active_jobs).toBeNull();
    expect(snapshot.instance_id).toBeNull();
    expect(snapshot.totals_created).toBeNull();
    expect(snapshot.host_mem_total_mb).toBeNull();
    expect(snapshot.host_mem_free_mb).toBeNull();
    expect(snapshot.host_mem_usage_percent).toBeNull();
    expect(snapshot.load_5m).toBeNull();
    expect(snapshot.load_15m).toBeNull();
    expect(snapshot.host_cpu_count).toBeNull();
    expect(snapshot.container_mem_working_set_mb).toBeNull();
    expect(snapshot.direct_video_active).toBeNull();
    expect(snapshot.probe_max).toBeNull();
    expect(snapshot.audio_max).toBeNull();
    expect(snapshot.media_engine_available).toBeNull();
    expect(snapshot.media_engine_version).toBeNull();
    expect(snapshot.video_encoder_active).toBeNull();
    expect(snapshot.draining).toBeNull();
  });

  test("parses nested runtime slots per pool", () => {
    const snapshot = normalizeSnapshot(
      {
        status: "ok",
        runtime: {
          activeSubprocesses: 3,
          backgroundTasks: 2,
          inFlightRequests: 1,
          draining: true,
          probeWorkers: { started: 4, recycled: 1, memoryKills: 0, timeoutKills: 0, running: 3, idle: 2, waiting: 1 },
          slots: {
            video: { active: 3, max: 5, effectiveMax: 2 },
            directVideo: { active: 1, max: 2 },
            audio: { active: 1, max: 3 },
            probe: { active: 2, max: 4 },
          },
        },
      },
      {},
      350,
    );
    expect(snapshot.slots_active).toBe(3);
    expect(snapshot.slots_max).toBe(5);
    expect(snapshot.slots_effective_max).toBe(2);
    expect(snapshot.direct_video_active).toBe(1);
    expect(snapshot.direct_video_max).toBe(2);
    expect(snapshot.probe_active).toBe(2);
    expect(snapshot.probe_max).toBe(4);
    expect(snapshot.audio_active).toBe(1);
    expect(snapshot.audio_max).toBe(3);
    expect(snapshot.probe_workers_running).toBe(3);
    expect(snapshot.probe_workers_idle).toBe(2);
    expect(snapshot.probe_workers_waiting).toBe(1);
    expect(snapshot.active_subprocesses).toBe(3);
    expect(snapshot.background_tasks).toBe(2);
    expect(snapshot.in_flight_requests).toBe(1);
    expect(snapshot.draining).toBe(1);
  });

  test("handles wrong types and coerces numeric strings", () => {
    const snapshot = normalizeSnapshot(
      {
        status: "nonsense",
        system: { processUptimeSeconds: "120", cpuPressure: "0.5", loadAvg1m: "bad", processRssMB: NaN },
        runtime: { activeJobs: "3", jobTotals: "not-an-object" },
      },
      {
        pid: "42",
        instanceId: 99,
        canAcceptNewVideoProcess: "false",
        resources: { configuredMax: 5, effectiveMax: 2, throttleReason: "" },
        jobs: "not-an-array",
      },
      200,
    );
    expect(snapshot.status).toBe("degraded");
    expect(snapshot.process_uptime_s).toBe(120);
    expect(snapshot.cpu_pressure).toBe(0.5);
    expect(snapshot.load_1m).toBeNull();
    expect(snapshot.rss_mb).toBeNull();
    expect(snapshot.active_jobs).toBe(3);
    expect(snapshot.pid).toBe(42);
    expect(snapshot.instance_id).toBeNull();
    expect(snapshot.can_accept).toBe(0);
    expect(snapshot.slots_max).toBe(5);
    expect(snapshot.slots_effective_max).toBe(2);
    expect(snapshot.throttle_reason).toBeNull();
  });

  test("falls back to flat health runtime slots and resources when video fields are absent", () => {
    const snapshot = normalizeSnapshot(
      {
        status: "draining",
        system: { configuredMax: 6, effectiveMax: 4, cpuPressure: 0.7 },
        runtime: { slots: { active: 1, max: 6, effectiveMax: 4 } },
      },
      {},
      300,
    );
    expect(snapshot.status).toBe("draining");
    expect(snapshot.slots_active).toBe(1);
    expect(snapshot.slots_max).toBe(6);
    expect(snapshot.slots_effective_max).toBe(4);
    expect(snapshot.cpu_pressure).toBe(0.7);
  });

  test("derives host memory usage percent from total and free when absent", () => {
    const snapshot = normalizeSnapshot(
      { status: "ok", system: { totalMemoryMB: 4000, freeMemoryMB: 1000 } },
      {},
      400,
    );
    expect(snapshot.host_mem_total_mb).toBe(4000);
    expect(snapshot.host_mem_free_mb).toBe(1000);
    expect(snapshot.host_mem_usage_percent).toBeCloseTo(75);
  });
});

describe("normalizeJobs", () => {
  test("parses valid jobs and skips invalid entries", () => {
    const jobs = normalizeJobs(
      {
        jobs: [
          ...videoFixture.jobs,
          { videoId: "missing-id" },
          null,
          { jobId: "job-3", phase: "complete", progress: 100, updatedAt: 1700000009000 },
          { jobId: "", phase: "uploading" },
        ],
      },
      "instance-1",
    );
    expect(jobs).toHaveLength(3);
    expect(jobs[0]).toMatchObject({
      job_id: "job-1",
      video_id: "vid-1",
      instance_id: "instance-1",
      phase: "transcoding",
      progress: 42.5,
      final_phase: null,
      error: null,
    });
    expect(jobs[2]).toMatchObject({
      job_id: "job-3",
      phase: "complete",
      final_phase: "complete",
      finished_at: 1700000009000,
    });
  });

  test("returns no jobs for missing arrays or malformed payloads", () => {
    expect(normalizeJobs(null, "instance-1")).toEqual([]);
    expect(normalizeJobs({ jobs: 12 }, "instance-1")).toEqual([]);
  });

  test("detects terminal phases case-insensitively", () => {
    expect(terminalPhaseFor("complete")).toBe("complete");
    expect(terminalPhaseFor("ERROR")).toBe("error");
    expect(terminalPhaseFor("cancelled")).toBe("cancelled");
    expect(terminalPhaseFor("processing")).toBeNull();
    expect(terminalPhaseFor(null)).toBeNull();
  });
});

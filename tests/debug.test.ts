import { describe, expect, test } from "bun:test";
import healthFixture from "./fixtures/health.json";
import videoFixture from "./fixtures/video-status.json";
import healthLegacyFixture from "./fixtures/health-legacy.json";
import videoLegacyFixture from "./fixtures/video-status-legacy.json";
import { createApp } from "../src/app";
import { NORMALIZER_FIELD_SPECS } from "../src/normalize";
import { createPollerState, pollOnce, type PollerConfig } from "../src/poller";
import { openDatabase } from "../src/db";

const NOW = new Date("2026-12-16T12:00:00Z").getTime();

const config: PollerConfig = {
  mediaServerUrl: "http://media.test:3456",
  mediaServerSecret: "test-secret-value",
  retentionDays: 14,
  pollIntervalSeconds: 5,
};

function jsonFetch(
  handler: (url: string) => { status?: number; body: unknown },
): typeof fetch {
  return (async (input: string | URL | Request) => {
    const response = handler(String(input));
    return Response.json(response.body, { status: response.status ?? 200 });
  }) as typeof fetch;
}

function fixtureFetch(health: unknown = healthFixture, video: unknown = videoFixture): typeof fetch {
  return jsonFetch((url) => ({ body: url.endsWith("/health") ? health : video }));
}

function indexCoverage(entries: any[]): Record<string, any> {
  return Object.fromEntries(entries.map((entry) => [entry.field, entry]));
}

describe("GET /api/debug", () => {
  test("returns raw last successful payloads, statuses, coverage, and stored snapshot", async () => {
    const db = openDatabase(":memory:");
    const state = createPollerState();
    const outcome = await pollOnce({ db, config, fetchImpl: fixtureFetch(), now: () => NOW, state });
    expect(outcome.ok).toBe(true);

    const app = createApp({ db, now: () => NOW, getPollerState: () => state });
    const response = await app.request("/api/debug");
    expect(response.status).toBe(200);
    const report = await response.json();

    expect(report.fetchedAt).toBe(NOW);
    expect(report.lastPollAt).toBe(NOW);
    expect(report.lastSuccessfulPollAt).toBe(NOW);
    expect(report.lastError).toBeNull();
    expect(report.authenticated).toEqual({ health: true, video: true });
    expect(report.warnings).toEqual([]);

    expect(report.health).toMatchObject({ httpStatus: 200, statusOnly: false, authenticated: true });
    expect(report.health.body).toEqual(healthFixture);
    expect(report.video).toMatchObject({ httpStatus: 200, unauthorized: false, authenticated: true });
    expect(report.video.body).toEqual(videoFixture);
    expect(report.lastAttempt.health.httpStatus).toBe(200);
    expect(report.lastAttempt.video.httpStatus).toBe(200);

    expect(report.snapshot).toMatchObject({
      ts: NOW,
      status: "ok",
      instance_id: "inst-abc",
      load_1m: 1.25,
      host_mem_free_mb: 512,
      host_mem_usage_percent: 75,
      rss_mb: 221,
      slots_active: 2,
      slots_effective_max: 3,
      audio_max: 2,
      totals_completed: 8,
    });

    expect(report.fieldCoverage).toHaveLength(NORMALIZER_FIELD_SPECS.length);
    expect(report.fieldCoverage.map((entry: any) => entry.field).sort()).toEqual(
      Object.keys(report.snapshot).sort(),
    );
    expect(report.coverageSummary).toEqual({
      total: NORMALIZER_FIELD_SPECS.length,
      found: NORMALIZER_FIELD_SPECS.length,
      missing: 0,
    });

    const coverage = indexCoverage(report.fieldCoverage);
    expect(coverage.load_1m).toMatchObject({
      found: true,
      path: "health.system.loadAvg1m",
      value: 1.25,
      normalized: 1.25,
    });
    expect(coverage.load_5m).toMatchObject({ found: true, path: "health.system.loadAvg5m", value: 1.1 });
    expect(coverage.audio_max).toMatchObject({
      found: true,
      path: "health.runtime.slots.audio.max",
      value: 2,
      normalized: 2,
    });
    expect(coverage.nvenc_last_fallback).toMatchObject({
      found: true,
      path: "health.videoEncoder.nvenc.lastAttempt.fellBack",
      value: true,
      normalized: 1,
    });
    expect(coverage.ts).toMatchObject({ found: true, normalized: NOW });
  });

  test("reports an older Cap build as authenticated and warns about missing runtime stats", async () => {
    const db = openDatabase(":memory:");
    const state = createPollerState();
    const outcome = await pollOnce({
      db,
      config,
      fetchImpl: fixtureFetch(healthLegacyFixture, videoLegacyFixture),
      now: () => NOW,
      state,
    });
    expect(outcome.ok).toBe(true);

    const app = createApp({ db, now: () => NOW, getPollerState: () => state });
    const report = await (await app.request("/api/debug")).json();

    expect(report.authenticated).toEqual({ health: true, video: true });
    expect(report.health).toMatchObject({ httpStatus: 200, statusOnly: false, authenticated: true });
    expect(report.video).toMatchObject({ httpStatus: 200, unauthorized: false, authenticated: true });
    expect(report.lastAttempt.video.missingRuntime).toBe(false);
    expect(report.warnings).toHaveLength(1);
    expect(report.warnings[0]).toContain("older Cap build");
    expect(report.warnings[0]).toContain("does not report runtime/encoder stats");
    expect(report.warnings.some((warning: string) => warning.includes("authenticated: no"))).toBe(false);

    expect(report.snapshot).toMatchObject({
      instance_id: "inst-legacy-7f3a",
      jobs_in_memory: 2,
      draining: 0,
      totals_created: 2,
      totals_completed: 1,
      totals_errored: 0,
      totals_cancelled: 0,
      totals_expired: 0,
      totals_derived: 1,
      container_mem_limit_mb: 0,
      memory_pressure: 0,
      audio_max: null,
      video_encoder_active: null,
      active_subprocesses: null,
    });

    const coverage = indexCoverage(report.fieldCoverage);
    expect(coverage.jobs_in_memory).toMatchObject({
      found: true,
      path: "video.jobCount",
      value: 2,
      normalized: 2,
    });
    expect(coverage.draining).toMatchObject({
      found: true,
      path: "health.status",
      value: "ok",
      normalized: 0,
    });
    expect(coverage.totals_created).toMatchObject({
      found: false,
      path: null,
      normalized: 2,
    });
    expect(coverage.totals_derived).toMatchObject({ found: true, normalized: 1 });
    expect(coverage.audio_max).toMatchObject({ found: false, normalized: null });
    expect(report.coverageSummary.missing).toBeGreaterThan(0);
  });

  test("scrubs sensitive-looking keys from raw payloads, attempts, and coverage", async () => {
    const db = openDatabase(":memory:");
    const state = createPollerState();
    const health = {
      ...healthFixture,
      secret: "health-secret-value",
      nested: { apiToken: "nested-token-value", password: "nested-password-value", key: "nested-key-value", safe: "visible" },
      items: [{ clientSecret: "array-secret-value", label: "array-visible" }],
    };
    const video = {
      ...videoFixture,
      token: "video-token-value",
      extra: { password: "video-password-value", note: "video-visible" },
    };
    const outcome = await pollOnce({ db, config, fetchImpl: fixtureFetch(health, video), now: () => NOW, state });
    expect(outcome.ok).toBe(true);

    const app = createApp({ db, now: () => NOW, getPollerState: () => state });
    const response = await app.request("/api/debug");
    const text = await response.text();
    for (const secret of [
      "health-secret-value",
      "nested-token-value",
      "nested-password-value",
      "nested-key-value",
      "array-secret-value",
      "video-token-value",
      "video-password-value",
    ]) {
      expect(text).not.toContain(secret);
    }

    const report = JSON.parse(text);
    expect(report.health.body.secret).toBe("[redacted]");
    expect(report.health.body.nested).toEqual({
      apiToken: "[redacted]",
      password: "[redacted]",
      key: "[redacted]",
      safe: "visible",
    });
    expect(report.health.body.items[0]).toEqual({ clientSecret: "[redacted]", label: "array-visible" });
    expect(report.video.body.token).toBe("[redacted]");
    expect(report.video.body.extra).toEqual({ password: "[redacted]", note: "video-visible" });
    expect(report.lastAttempt.video.body.token).toBe("[redacted]");
  });

  test("detects unauthenticated /health that returns only {status} and falls back to /video/status", async () => {
    const db = openDatabase(":memory:");
    const state = createPollerState();
    const outcome = await pollOnce({
      db,
      config,
      fetchImpl: fixtureFetch({ status: "ok" }, videoFixture),
      now: () => NOW,
      state,
    });
    expect(outcome.ok).toBe(true);

    const app = createApp({ db, now: () => NOW, getPollerState: () => state });
    const report = await (await app.request("/api/debug")).json();

    expect(report.health.statusOnly).toBe(true);
    expect(report.health.authenticated).toBe(false);
    expect(report.health.body).toEqual({ status: "ok" });
    expect(report.authenticated.health).toBe(false);
    expect(report.authenticated.video).toBe(true);
    expect(report.warnings).toContain(
      "/health returned only {status}: authenticated: no — check MEDIA_SERVER_WEBHOOK_SECRET",
    );

    const coverage = indexCoverage(report.fieldCoverage);
    expect(coverage.load_1m).toMatchObject({
      found: true,
      path: "video.resources.loadAvg1m",
      value: 1.25,
    });
    expect(coverage.host_mem_total_mb).toMatchObject({
      found: false,
      path: null,
      value: null,
      normalized: null,
    });
    expect(report.coverageSummary.missing).toBeGreaterThan(0);
  });

  test("reports /video/status 401 in the last poll attempt and last error", async () => {
    const db = openDatabase(":memory:");
    const state = createPollerState();
    const outcome = await pollOnce({
      db,
      config,
      fetchImpl: jsonFetch((url) =>
        url.endsWith("/health")
          ? { body: healthFixture }
          : { status: 401, body: { error: "Unauthorized" } },
      ),
      now: () => NOW,
      state,
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.reason).toContain("HTTP 401");

    const app = createApp({ db, now: () => NOW, getPollerState: () => state });
    const report = await (await app.request("/api/debug")).json();

    expect(report.fetchedAt).toBeNull();
    expect(report.health).toBeNull();
    expect(report.video).toBeNull();
    expect(report.snapshot).toBeNull();
    expect(report.lastError).toContain("HTTP 401");
    expect(report.lastAttempt.health.httpStatus).toBe(200);
    expect(report.lastAttempt.health.ok).toBe(true);
    expect(report.lastAttempt.video.httpStatus).toBe(401);
    expect(report.lastAttempt.video.unauthorized).toBe(true);
    expect(report.lastAttempt.video.body).toEqual({ error: "Unauthorized" });
    expect(report.authenticated.video).toBe(false);
    expect(report.warnings).toContain(
      "/video/status returned HTTP 401: authenticated: no — check MEDIA_SERVER_WEBHOOK_SECRET",
    );
  });

  test("reports both unauthenticated health and 401 video when the secret is wrong", async () => {
    const db = openDatabase(":memory:");
    const state = createPollerState();
    await pollOnce({
      db,
      config,
      fetchImpl: jsonFetch((url) =>
        url.endsWith("/health")
          ? { body: { status: "ok" } }
          : { status: 401, body: { error: "Unauthorized" } },
      ),
      now: () => NOW,
      state,
    });

    const app = createApp({ db, now: () => NOW, getPollerState: () => state });
    const report = await (await app.request("/api/debug")).json();
    expect(report.lastAttempt.health.statusOnly).toBe(true);
    expect(report.lastAttempt.video.unauthorized).toBe(true);
    expect(report.authenticated).toEqual({ health: false, video: false });
    expect(report.warnings).toContain(
      "/health returned only {status}: authenticated: no — check MEDIA_SERVER_WEBHOOK_SECRET",
    );
    expect(report.warnings).toContain(
      "/video/status returned HTTP 401: authenticated: no — check MEDIA_SERVER_WEBHOOK_SECRET",
    );
    expect(report.fieldCoverage.every((entry: any) => entry.found === false)).toBe(true);
  });

  test("warns when /video/status returns 200 without runtime or jobs", async () => {
    const db = openDatabase(":memory:");
    const state = createPollerState();
    const { jobs: _jobs, runtime: _runtime, ...publicVideo } = videoFixture as Record<string, unknown>;
    await pollOnce({
      db,
      config,
      fetchImpl: fixtureFetch(healthFixture, publicVideo),
      now: () => NOW,
      state,
    });
    const app = createApp({ db, now: () => NOW, getPollerState: () => state });
    const report = await (await app.request("/api/debug")).json();
    expect(report.authenticated.video).toBe(false);
    expect(report.lastAttempt.video.missingRuntime).toBe(true);
    expect(report.warnings.some((warning: string) => warning.includes("did not include runtime or jobs"))).toBe(true);
  });

  test("serves /debug page and debug.js, and returns a safe empty report without poller state", async () => {
    const db = openDatabase(":memory:");
    const app = createApp({ db, now: () => NOW });

    const reportResponse = await app.request("/api/debug");
    expect(reportResponse.status).toBe(200);
    const report = await reportResponse.json();
    expect(report.fetchedAt).toBeNull();
    expect(report.snapshot).toBeNull();
    expect(report.health).toBeNull();
    expect(report.video).toBeNull();
    expect(report.lastAttempt).toBeNull();
    expect(report.fieldCoverage).toHaveLength(NORMALIZER_FIELD_SPECS.length);
    expect(report.lastError).toBeNull();

    const htmlResponse = await app.request("/debug");
    expect(htmlResponse.status).toBe(200);
    expect(htmlResponse.headers.get("content-type")).toContain("text/html");
    const html = await htmlResponse.text();
    for (const id of [
      "debug-fetched-at",
      "debug-last-poll",
      "debug-warnings",
      "debug-error",
      "debug-auth-summary",
      "health-http-status",
      "health-json",
      "video-http-status",
      "video-json",
      "attempt-health-status",
      "attempt-video-status",
      "coverage-summary",
      "coverage-body",
      "snapshot-json",
    ]) {
      expect(html).toContain(`id="${id}"`);
    }
    expect(html).toContain('src="/assets/debug.js"');
    expect(html).toContain('href="/"');
    expect(html).not.toContain("MEDIA_SERVER_WEBHOOK_SECRET");

    const jsResponse = await app.request("/assets/debug.js");
    expect(jsResponse.status).toBe(200);
    expect(jsResponse.headers.get("content-type")).toContain("javascript");
    const js = await jsResponse.text();
    expect(js).toContain("/api/debug");
    expect(js).toContain("not reported");
    expect(js).toContain("escapeHtml");
  });
});

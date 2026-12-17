import { describe, expect, test } from "bun:test";
import { createApp } from "../src/app";
import { insertSnapshot, openDatabase } from "../src/db";

const NOW = new Date("2026-12-16T12:00:00Z").getTime();

function makeApp() {
  const db = openDatabase(":memory:");
  insertSnapshot(db, {
    ts: NOW,
    instance_id: "inst-1",
    pid: 1,
    process_uptime_s: 3600,
    status: "ok",
    active_jobs: 0,
    jobs_in_memory: 0,
    slots_active: 0,
    slots_max: 4,
    slots_effective_max: 3,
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
    totals_created: 0,
    totals_completed: 0,
    totals_errored: 0,
    totals_cancelled: 0,
    totals_expired: 0,
    totals_derived: 0,
  });
  return createApp({ db, now: () => NOW });
}

describe("dashboard UI", () => {
  test("serves HTML with all required dashboard sections and assets", async () => {
    const app = makeApp();
    const response = await app.request("/");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
    const html = await response.text();

    for (const id of [
      "status-badge",
      "instance-uptime",
      "last-poll",
      "restart-warning",
      "host-load-1m",
      "host-load-5m",
      "host-load-15m",
      "host-load-per-core",
      "host-cores",
      "host-uptime",
      "host-memory",
      "host-memory-percent",
      "host-memory-bar",
      "container-cpu-percent",
      "container-cpu-bar",
      "container-cpu-limit",
      "container-memory-percent",
      "container-memory-bar",
      "container-memory-detail",
      "container-memory-cache",
      "container-rss",
      "container-heap",
      "slots-active",
      "slots-effective-max",
      "slots-configured-max",
      "throttle-reason",
      "direct-video-active",
      "direct-video-max",
      "probe-active",
      "probe-max",
      "probe-workers",
      "audio-active",
      "audio-max",
      "engine-available",
      "engine-name",
      "engine-version",
      "video-encoder",
      "nvenc-stats",
      "active-subprocesses",
      "background-tasks",
      "in-flight-requests",
      "jobs-in-memory",
      "draining-flag",
      "totals-created",
      "totals-completed",
      "totals-errored",
      "totals-cancelled",
      "totals-expired",
      "active-jobs-table",
      "active-jobs-body",
      "completed-last-hour",
      "completed-today",
      "error-rate",
      "average-duration",
      "p95-duration",
      "chart-cpu",
      "chart-memory",
      "chart-load",
      "chart-completed",
      "events-list",
    ]) {
      expect(html).toContain(`id="${id}"`);
    }
    expect(html).toContain('href="/assets/styles.css"');
    expect(html).toContain('src="/assets/app.js"');
    expect(html).toContain('src="/assets/chart.umd.min.js"');
    expect(html).toContain('href="/debug"');
    expect(html).toContain("Diagnostics");
    expect(html).toContain("Resources");
    expect(html).toContain("cap-media-server container (cgroup)");
    expect(html).toContain("Job totals since last restart");
    expect(html).toContain("Server internals");
    expect(html).toContain('title="Throttle 80%"');
    expect(html).toContain('title="Reject 95%"');
    expect(html).toContain('title="Throttle 85%"');
    expect(html).toContain('title="Reject 90%"');
    expect(html).not.toContain("{{");
    expect(html).not.toContain("import-form");
    expect(html).not.toContain("IMPORT_TOTAL");
  });

  test("serves static CSS, JS, and vendored Chart.js", async () => {
    const app = makeApp();
    const css = await app.request("/assets/styles.css");
    expect(css.status).toBe(200);
    expect(css.headers.get("content-type")).toContain("text/css");
    const cssText = await css.text();
    expect(cssText).toContain("prefers-color-scheme: dark");
    expect(cssText).toContain("tr.stalling");

    const js = await app.request("/assets/app.js");
    expect(js.status).toBe(200);
    expect(js.headers.get("content-type")).toContain("javascript");
    const jsText = await js.text();
    expect(jsText).toContain("/api/now");
    expect(jsText).toContain("/api/stats");
    expect(jsText).toContain("/api/events");
    expect(jsText).toContain("REFRESH_MS = 5000");
    expect(jsText).toContain("setInterval(refresh");

    const chart = await app.request("/assets/chart.umd.min.js");
    expect(chart.status).toBe(200);
    const chartText = await chart.text();
    expect(chartText.length).toBeGreaterThan(10000);
    expect(chartText).toContain("Chart");
  });

  test("escapeHtml neutralizes markup characters", async () => {
    const app = makeApp();
    const jsText = await (await app.request("/assets/app.js")).text();
    const match = jsText.match(/function escapeHtml\(value\) \{[\s\S]*?\n\}/);
    expect(match).not.toBeNull();
    const escapeHtml = new Function(`${match![0]}; return escapeHtml;`)();
    expect(escapeHtml('<img src=x onerror="alert(1)">')).toBe(
      "&lt;img src=x onerror=&quot;alert(1)&quot;&gt;",
    );
    expect(escapeHtml("a & b 'c'")).toBe("a &amp; b &#39;c&#39;");
    expect(escapeHtml(null)).toBe("");
  });

  test("renders stalling rows and handles API error state in client code", async () => {
    const app = makeApp();
    const jsText = await (await app.request("/assets/app.js")).text();
    expect(jsText).toContain("job.stalling");
    expect(jsText).toContain('class="stalling"');
    expect(jsText).toContain("Refresh failed:");
    expect(jsText).toContain("error-banner");
    expect(jsText).toContain("No active jobs");
    expect(jsText).toContain("No events recorded");
    expect(jsText).toContain("escapeHtml(job.videoId");
    expect(jsText).toContain('NOT_REPORTED = "not reported"');
    expect(jsText).toContain('classList.toggle("not-reported"');
    expect(jsText).not.toContain('setText("host-load-1m", "—")');
    const cssText = await (await app.request("/assets/styles.css")).text();
    expect(cssText).toContain(".not-reported");
  });

  test("wires history charts for CPU, memory, load average, and completed throughput", async () => {
    const app = makeApp();
    const jsText = await (await app.request("/assets/app.js")).text();
    expect(jsText).toContain("/api/history?range=1h");
    expect(jsText).toContain("/api/history?range=7d");
    expect(jsText).toContain("window.Chart");
    expect(jsText).toContain("new ChartCtor");
    expect(jsText).toContain("chart-cpu");
    expect(jsText).toContain("chart-memory");
    expect(jsText).toContain("chart-load");
    expect(jsText).toContain("chart-completed");
    expect(jsText).toContain("Host load / core %");
    expect(jsText).toContain("Container CPU %");
    expect(jsText).toContain("Host memory %");
    expect(jsText).toContain("Container memory %");
    expect(jsText).toContain("Throttle 85%");
    expect(jsText).toContain("Load 1m");
    expect(jsText).toContain("Load 5m");
    expect(jsText).toContain("Load 15m");
    expect(jsText).toContain("Completed");
    expect(jsText).toContain("Errored");
    expect(jsText).toContain("host_mem_usage_percent");
    expect(jsText).toContain("host_mem_total_mb");
    expect(jsText).toContain("host_cpu_count");
    expect(jsText).toContain("container_mem_working_set_mb");
    expect(jsText).toContain("container_mem_cache_mb");
    expect(jsText).toContain("active_subprocesses");
    expect(jsText).toContain("media_engine_version");
    expect(jsText).toContain("video_encoder_active");
    expect(jsText).toContain("totals_created");
    expect(jsText).toContain("probe_workers_running");
    expect(jsText).toContain("direct_video_max");
    expect(jsText).toContain("audio_max");
    expect(jsText).toContain("draining");
    expect(jsText).toContain("Array.isArray(history.points)");
    expect(jsText).toContain("Array.isArray(completedHistory.points)");
    expect(jsText).toContain("escapeHtml(event.detail)");
  });

  test("index response does not include placeholder secret values", async () => {
    const app = makeApp();
    const html = await (await app.request("/")).text();
    expect(html).not.toContain("MEDIA_SERVER_WEBHOOK_SECRET");
  });

  test("README and changelog document setup, security, and screenshot", async () => {
    const readme = await Bun.file("README.md").text();
    expect(readme).toContain("## Setup");
    expect(readme).toContain("## Security");
    expect(readme).toContain("docs/dashboard.png");
    expect(readme).toContain("bun test");
    const changelog = await Bun.file("CHANGELOG.md").text();
    expect(changelog).toContain("[Unreleased]");
    const screenshot = await Bun.file("docs/dashboard.png").arrayBuffer();
    expect(screenshot.byteLength).toBeGreaterThan(1000);
  });
});

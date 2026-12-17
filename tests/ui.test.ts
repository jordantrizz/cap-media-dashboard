import { describe, expect, test } from "bun:test";
import { createApp } from "../src/app";
import { insertSnapshot, openDatabase } from "../src/db";
import { createPollerState, pollOnce, type PollerConfig } from "../src/poller";
import healthFixture from "./fixtures/health.json";
import videoFixture from "./fixtures/video-status.json";
import healthLegacyFixture from "./fixtures/health-legacy.json";
import videoLegacyFixture from "./fixtures/video-status-legacy.json";

const NOW = new Date("2026-12-16T12:00:00Z").getTime();

const legacyConfig: PollerConfig = {
  mediaServerUrl: "http://media.test:3456",
  mediaServerSecret: "test-secret-value",
  retentionDays: 14,
  pollIntervalSeconds: 5,
};

function fixtureFetch(health: unknown, video: unknown): typeof fetch {
  return (async (input: string | URL | Request) => {
    return Response.json(String(input).endsWith("/health") ? health : video);
  }) as typeof fetch;
}

async function dashboardResponses(app: ReturnType<typeof createApp>): Promise<Record<string, unknown>> {
  const paths = [
    "/api/now",
    "/api/stats?range=1h",
    "/api/history?range=1h",
    "/api/history?range=7d",
    "/api/events?limit=50",
  ];
  const entries = await Promise.all(
    paths.map(async (path) => [path, await (await app.request(path)).json()] as const),
  );
  return Object.fromEntries(entries);
}

async function renderDashboard(
  jsText: string,
  responses: Record<string, unknown>,
): Promise<Map<string, any>> {
  const elements = new Map<string, any>();
  const makeElement = (id: string) => {
    const classes = new Set<string>();
    return {
      id,
      textContent: "",
      innerHTML: "",
      style: {},
      className: "",
      classList: {
        add: (...names: string[]) => names.forEach((name) => classes.add(name)),
        remove: (...names: string[]) => names.forEach((name) => classes.delete(name)),
        toggle: (name: string, force?: boolean) => {
          if (force === undefined) {
            if (classes.has(name)) classes.delete(name);
            else classes.add(name);
          } else if (force) {
            classes.add(name);
          } else {
            classes.delete(name);
          }
        },
        contains: (name: string) => classes.has(name),
      },
    };
  };
  const getElement = (id: string) => {
    if (!elements.has(id)) elements.set(id, makeElement(id));
    return elements.get(id);
  };
  let onReady: (() => void) | null = null;
  const g = globalThis as any;
  const previousDocument = g.document;
  const previousWindow = g.window;
  const previousFetch = globalThis.fetch;
  const previousSetInterval = globalThis.setInterval;
  g.document = {
    getElementById: getElement,
    addEventListener: (type: string, handler: () => void) => {
      if (type === "DOMContentLoaded") onReady = handler;
    },
  };
  g.window = {};
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (!(url in responses)) throw new Error(`unexpected fetch ${url}`);
    return { ok: true, json: async () => responses[url] };
  }) as unknown as typeof fetch;
  globalThis.setInterval = (() => 0) as unknown as typeof setInterval;
  try {
    new Function(jsText)();
    if (onReady) (onReady as () => void)();
    await new Promise((resolve) => setTimeout(resolve, 20));
  } finally {
    if (previousDocument === undefined) delete g.document;
    else g.document = previousDocument;
    if (previousWindow === undefined) delete g.window;
    else g.window = previousWindow;
    globalThis.fetch = previousFetch;
    globalThis.setInterval = previousSetInterval;
  }
  return elements;
}

function isHidden(elements: Map<string, any>, id: string): boolean {
  return Boolean(elements.get(id)?.classList.contains("hidden"));
}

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
      "container-cpu-throttle-tick",
      "container-cpu-reject-tick",
      "container-cpu-label-start",
      "container-cpu-label-mid",
      "container-cpu-label-end",
      "container-memory-percent",
      "container-memory-bar",
      "container-memory-detail",
      "container-memory-throttle-tick",
      "container-memory-reject-tick",
      "container-memory-label-start",
      "container-memory-label-mid",
      "container-memory-label-end",
      "container-memory-cache",
      "container-rss",
      "container-heap",
      "capacity-section",
      "card-video-slots",
      "card-direct-video",
      "card-probe",
      "probe-max-part",
      "probe-workers-line",
      "card-audio",
      "capacity-note",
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
      "engine-section",
      "card-media-engine",
      "card-video-encoder",
      "engine-note",
      "engine-available",
      "engine-name",
      "engine-version",
      "video-encoder",
      "nvenc-stats",
      "internals-section",
      "card-active-subprocesses",
      "card-background-tasks",
      "card-in-flight-requests",
      "card-jobs-in-memory",
      "card-draining",
      "internals-note",
      "active-subprocesses",
      "background-tasks",
      "in-flight-requests",
      "jobs-in-memory",
      "draining-flag",
      "totals-section",
      "totals-source",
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
    expect(html).toContain("seen by dashboard");
    expect(html).toContain("Not reported by this media server version (upgrade Cap for runtime stats)");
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

  test("renders legacy payloads by hiding absent cards, deriving values, and dropping unset limits", async () => {
    const db = openDatabase(":memory:");
    const state = createPollerState();
    await pollOnce({
      db,
      config: legacyConfig,
      fetchImpl: fixtureFetch(healthLegacyFixture, videoLegacyFixture),
      now: () => NOW,
      state,
    });
    const app = createApp({ db, now: () => NOW, getPollerState: () => state });
    const jsText = await (await app.request("/assets/app.js")).text();
    const elements = await renderDashboard(jsText, await dashboardResponses(app));

    expect(isHidden(elements, "capacity-section")).toBe(false);
    expect(isHidden(elements, "card-probe")).toBe(false);
    expect(isHidden(elements, "probe-max-part")).toBe(true);
    expect(isHidden(elements, "probe-workers-line")).toBe(true);
    expect(elements.get("probe-active").textContent).toBe("1");
    expect(isHidden(elements, "card-audio")).toBe(true);
    expect(isHidden(elements, "capacity-note")).toBe(false);

    expect(isHidden(elements, "card-media-engine")).toBe(false);
    expect(isHidden(elements, "card-video-encoder")).toBe(true);
    expect(isHidden(elements, "engine-note")).toBe(false);

    expect(isHidden(elements, "card-active-subprocesses")).toBe(true);
    expect(isHidden(elements, "card-background-tasks")).toBe(true);
    expect(isHidden(elements, "card-in-flight-requests")).toBe(true);
    expect(isHidden(elements, "card-jobs-in-memory")).toBe(false);
    expect(elements.get("jobs-in-memory").textContent).toBe("2");
    expect(isHidden(elements, "card-draining")).toBe(false);
    expect(elements.get("draining-flag").textContent).toBe("not draining");
    expect(isHidden(elements, "internals-note")).toBe(false);

    expect(elements.get("totals-created").textContent).toBe("2");
    expect(elements.get("totals-completed").textContent).toBe("1");
    expect(elements.get("totals-errored").textContent).toBe("0");
    expect(elements.get("totals-cancelled").textContent).toBe("0");
    expect(elements.get("totals-expired").textContent).toBe("0");
    expect(isHidden(elements, "totals-source")).toBe(false);

    expect(elements.get("container-memory-detail").textContent).toContain("no limit set");
    expect(elements.get("container-memory-detail").textContent).toContain("384 MB");
    expect(elements.get("container-memory-percent").textContent).toBe("2.3%");
    expect(elements.get("container-memory-label-mid").textContent).toBe("of host memory");
    expect(isHidden(elements, "container-memory-throttle-tick")).toBe(true);
    expect(isHidden(elements, "container-memory-reject-tick")).toBe(true);

    expect(elements.get("container-cpu-limit").textContent).toBe("no CPU limit, 12 host cores");
    expect(elements.get("container-cpu-label-mid").textContent).toBe("of host CPU");
    expect(isHidden(elements, "container-cpu-throttle-tick")).toBe(true);
    expect(isHidden(elements, "container-cpu-reject-tick")).toBe(true);
  });

  test("renders full main-branch payloads with all cards, ticks, and reported totals", async () => {
    const db = openDatabase(":memory:");
    const state = createPollerState();
    await pollOnce({
      db,
      config: legacyConfig,
      fetchImpl: fixtureFetch(healthFixture, videoFixture),
      now: () => NOW,
      state,
    });
    const app = createApp({ db, now: () => NOW, getPollerState: () => state });
    const jsText = await (await app.request("/assets/app.js")).text();
    const elements = await renderDashboard(jsText, await dashboardResponses(app));

    for (const id of [
      "capacity-section",
      "card-probe",
      "card-audio",
      "card-media-engine",
      "card-video-encoder",
      "internals-section",
      "card-active-subprocesses",
      "card-background-tasks",
      "card-in-flight-requests",
      "card-jobs-in-memory",
      "card-draining",
      "probe-max-part",
      "probe-workers-line",
      "container-memory-throttle-tick",
      "container-memory-reject-tick",
      "container-cpu-throttle-tick",
      "container-cpu-reject-tick",
    ]) {
      expect(isHidden(elements, id)).toBe(false);
    }
    for (const id of [
      "capacity-note",
      "engine-note",
      "internals-note",
      "totals-source",
    ]) {
      expect(isHidden(elements, id)).toBe(true);
    }
    expect(elements.get("container-memory-label-mid").textContent).toBe("85% throttle");
    expect(elements.get("container-memory-detail").textContent).toContain("limit");
    expect(elements.get("container-memory-detail").textContent).not.toContain("no limit set");
    expect(elements.get("container-cpu-limit").textContent).toBe("8 CPUs");
    expect(elements.get("totals-created").textContent).toBe("12");
    expect(elements.get("totals-completed").textContent).toBe("8");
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

import { describe, expect, test } from "bun:test";
import healthFixture from "./fixtures/health.json";
import videoFixture from "./fixtures/video-status.json";
import { createApp } from "../src/app";
import {
  clearImportConfig,
  getImportConfig,
  openDatabase,
  saveImportConfig,
  seedImportConfig,
  upsertJob,
} from "../src/db";
import { getStats } from "../src/queries";
import { createPollerState, pollOnce } from "../src/poller";

const NOW = new Date("2026-12-16T12:00:00Z").getTime();
const HOUR = 60 * 60 * 1000;

function seedCompleted(db: any, id: string, finishedAt: number, phase = "complete") {
  upsertJob(
    db,
    {
      job_id: id,
      created_at: finishedAt - 1000,
      updated_at: finishedAt,
      phase,
      finished_at: finishedAt,
    },
    finishedAt - 1000,
  );
}

describe("import configuration storage", () => {
  test("saves, reads, and clears import settings", () => {
    const db = openDatabase(":memory:");
    expect(getImportConfig(db)).toEqual({ total: null, startedAt: null });
    saveImportConfig(db, 100, NOW - HOUR);
    expect(getImportConfig(db)).toEqual({ total: 100, startedAt: NOW - HOUR });
    clearImportConfig(db);
    expect(getImportConfig(db)).toEqual({ total: null, startedAt: null });
  });

  test("seeds from env only when no import total is stored", () => {
    const db = openDatabase(":memory:");
    seedImportConfig(db, 80, NOW);
    expect(getImportConfig(db)).toEqual({ total: 80, startedAt: NOW });

    seedImportConfig(db, 200, NOW + 1000);
    expect(getImportConfig(db)).toEqual({ total: 80, startedAt: NOW });

    saveImportConfig(db, 250, NOW - HOUR);
    seedImportConfig(db, 300, NOW + 2000);
    expect(getImportConfig(db)).toEqual({ total: 250, startedAt: NOW - HOUR });
  });
});

describe("import API and stats", () => {
  test("PUT /api/import saves total and start time and stats expose ETA", async () => {
    const db = openDatabase(":memory:");
    seedCompleted(db, "before-start", NOW - 3 * HOUR);
    seedCompleted(db, "in-import-old", NOW - 90 * 60 * 1000);
    seedCompleted(db, "in-import-recent", NOW - 30 * 60 * 1000);
    seedCompleted(db, "in-import-latest", NOW - 10 * 60 * 1000);
    seedCompleted(db, "failed", NOW - 5 * 60 * 1000, "error");

    const app = createApp({ db, now: () => NOW });
    const before = await (await app.request("/api/stats?range=1h")).json();
    expect(before.importTotal).toBeNull();
    expect(before.importRemaining).toBeNull();
    expect(before.etaSeconds).toBeNull();
    expect(before.recentCompletedPerHour).toBe(2);

    const startedAt = NOW - 2 * HOUR;
    const saved = await app.request("/api/import", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ total: 10, startedAt }),
    });
    expect(saved.status).toBe(200);
    const savedBody = await saved.json();
    expect(savedBody.importTotal).toBe(10);
    expect(savedBody.importStartedAt).toBe(startedAt);
    expect(savedBody.importCompleted).toBe(3);
    expect(savedBody.importRemaining).toBe(7);
    expect(savedBody.importPercent).toBeCloseTo(30);
    expect(savedBody.recentCompletedPerHour).toBe(2);
    expect(savedBody.etaSeconds).toBe(12600);
    expect(savedBody.etaAt).toBe(NOW + 12600 * 1000);

    const stats = await (await app.request("/api/stats?range=1h")).json();
    expect(stats.importTotal).toBe(10);
    expect(stats.importCompleted).toBe(3);
    expect(stats.importRemaining).toBe(7);
    expect(stats.etaSeconds).toBe(12600);

    const cleared = await app.request("/api/import", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ total: null }),
    });
    expect(cleared.status).toBe(200);
    const clearedBody = await cleared.json();
    expect(clearedBody.importTotal).toBeNull();
    expect(clearedBody.importRemaining).toBeNull();
    expect(clearedBody.etaSeconds).toBeNull();
    expect(getImportConfig(db)).toEqual({ total: null, startedAt: null });
  });

  test("handles zero remaining and zero recent rate ETA cases", () => {
    const db = openDatabase(":memory:");
    seedCompleted(db, "one", NOW - 30 * 60 * 1000);
    saveImportConfig(db, 1, NOW - HOUR);
    const done = getStats(db, "1h", NOW);
    expect(done.importCompleted).toBe(1);
    expect(done.importRemaining).toBe(0);
    expect(done.importPercent).toBe(100);
    expect(done.etaSeconds).toBe(0);
    expect(done.etaAt).toBe(NOW);

    const db2 = openDatabase(":memory:");
    seedCompleted(db2, "old", NOW - 2 * HOUR);
    saveImportConfig(db2, 10, NOW - 3 * HOUR);
    const stalled = getStats(db2, "1h", NOW);
    expect(stalled.importCompleted).toBe(1);
    expect(stalled.importRemaining).toBe(9);
    expect(stalled.recentCompletedPerHour).toBe(0);
    expect(stalled.etaSeconds).toBeNull();
    expect(stalled.etaAt).toBeNull();
  });

  test("createApp seeds IMPORT_TOTAL without overriding saved settings", async () => {
    const db = openDatabase(":memory:");
    const app = createApp({ db, now: () => NOW, importTotal: 100 });
    const first = await (await app.request("/api/stats?range=1h")).json();
    expect(first.importTotal).toBe(100);
    expect(first.importStartedAt).toBe(NOW);

    await app.request("/api/import", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ total: 250, startedAt: new Date(NOW - HOUR).toISOString() }),
    });
    const secondApp = createApp({ db, now: () => NOW + 1000, importTotal: 100 });
    const second = await (await secondApp.request("/api/stats?range=1h")).json();
    expect(second.importTotal).toBe(250);
    expect(second.importStartedAt).toBe(NOW - HOUR);
  });

  test("POST validation rejects invalid import payloads", async () => {
    const db = openDatabase(":memory:");
    const app = createApp({ db, now: () => NOW });
    const invalidBodies: string[] = [
      "not json",
      "[]",
      JSON.stringify({}),
      JSON.stringify({ total: 0 }),
      JSON.stringify({ total: -5 }),
      JSON.stringify({ total: 1.5 }),
      JSON.stringify({ total: "10" }),
      JSON.stringify({ total: 10, startedAt: "not-a-date" }),
      JSON.stringify({ total: 10, startedAt: true }),
    ];
    for (const body of invalidBodies) {
      const response = await app.request("/api/import", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body,
      });
      expect(response.status).toBe(400);
      const parsed = await response.json();
      expect(typeof parsed.error).toBe("string");
    }
    expect(getImportConfig(db)).toEqual({ total: null, startedAt: null });
  });

  test("UI import panel exposes form, progress bar, and ETA wiring", async () => {
    const db = openDatabase(":memory:");
    const app = createApp({ db, now: () => NOW });
    const html = await (await app.request("/")).text();
    for (const id of [
      "import-form",
      "import-total-input",
      "import-started-input",
      "import-save-button",
      "import-clear-button",
      "import-form-message",
      "import-progress-fill",
      "import-progress-percent",
      "import-progress-text",
      "eta-display",
    ]) {
      expect(html).toContain(`id="${id}"`);
    }
    const jsText = await (await app.request("/assets/app.js")).text();
    expect(jsText).toContain('"/api/import"');
    expect(jsText).toContain('method: "PUT"');
    expect(jsText).toContain("import-progress-fill");
    expect(jsText).toContain("import-form-message");
    expect(jsText).toContain("Import settings saved.");
    expect(jsText).toContain("Import cleared.");
    expect(jsText).toContain("Enter a positive whole number for total videos.");
    expect(jsText).toContain("No import total set");
    expect(jsText).toContain("Waiting for throughput");
    expect(jsText).toContain("formatUptime(s.etaSeconds)");
    expect(jsText).toContain("importFormDirty");
    const css = await (await app.request("/assets/styles.css")).text();
    expect(css).toContain(".import-form");
    expect(css).toContain("#import-form-message.error");
  });

  test("import API responses never expose and secret-bearing poll errors", async () => {
    const secret = "super-secret-import-test-value";
    const db = openDatabase(":memory:");
    const state = createPollerState();
    const fetchImpl = (async (input: string | URL | Request) =>
      Response.json(String(input).endsWith("/health") ? healthFixture : videoFixture)) as typeof fetch;
    await pollOnce({
      db,
      config: {
        mediaServerUrl: "http://media.test:3456",
        mediaServerSecret: secret,
        retentionDays: 14,
        pollIntervalSeconds: 5,
      },
      fetchImpl,
      now: () => NOW,
      state,
    });
    const app = createApp({ db, now: () => NOW, getPollerState: () => state });
    const response = await app.request("/api/import", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ total: 20 }),
    });
    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain(secret);
  });
});

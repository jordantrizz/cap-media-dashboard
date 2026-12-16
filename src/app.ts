import { Hono } from "hono";
import { join } from "node:path";
import type { Database } from "./db";
import {
  clearImportConfig,
  getImportConfig,
  listEvents,
  saveImportConfig,
  seedImportConfig,
} from "./db";
import type { PollerState } from "./poller";
import {
  QueryValidationError,
  getHistory,
  getImportStats,
  getLastSuccessfulPollAt,
  getNowState,
  getStats,
  listJobs,
  parseJobStatus,
  parseLimit,
  parseOffset,
  parseRange,
} from "./queries";

export interface AppDeps {
  db: Database;
  getPollerState?: () => PollerState | null;
  now?: () => number;
  stallMinutes?: number;
  publicDir?: string;
  importTotal?: number;
}

const DEFAULT_PUBLIC_DIR = join(import.meta.dir, "..", "public");

export function createApp(deps: AppDeps): Hono {
  const app = new Hono();
  const now = deps.now ?? (() => Date.now());
  const pollerState = () => deps.getPollerState?.() ?? null;
  const publicDir = deps.publicDir ?? DEFAULT_PUBLIC_DIR;
  if (deps.importTotal !== undefined) {
    seedImportConfig(deps.db, deps.importTotal, now());
  }

  const asset = (relativePath: string, contentType: string) => async (c: any) => {
    const file = Bun.file(join(publicDir, relativePath));
    if (!(await file.exists())) return c.text("Not found", 404);
    return c.body(await file.text(), 200, { "content-type": contentType });
  };

  app.get("/", asset("index.html", "text/html; charset=utf-8"));
  app.get("/index.html", asset("index.html", "text/html; charset=utf-8"));
  app.get("/assets/styles.css", asset("styles.css", "text/css; charset=utf-8"));
  app.get("/assets/app.js", asset("app.js", "application/javascript; charset=utf-8"));
  app.get("/assets/chart.umd.min.js", asset("vendor/chart.umd.min.js", "application/javascript; charset=utf-8"));

  app.get("/healthz", (c) => {
    const state = pollerState();
    const latest = deps.db
      .query("SELECT ts, status FROM snapshots ORDER BY ts DESC LIMIT 1")
      .get() as { ts: number; status: string } | null;
    return c.json({
      status: "ok",
      lastPollAt: state?.lastPollAt ?? latest?.ts ?? null,
      lastSuccessfulPollAt: state?.lastSuccessfulPollAt ?? getLastSuccessfulPollAt(deps.db),
      unreachable: state ? state.unreachable : latest?.status === "unreachable",
      lastError: state?.lastError ?? null,
    });
  });

  app.get("/api/now", (c) => {
    return c.json(getNowState(deps.db, now(), deps.stallMinutes ?? 5, pollerState()));
  });

  app.get("/api/history", (c) => {
    try {
      const range = parseRange(c.req.query("range"));
      return c.json(getHistory(deps.db, range, now()));
    } catch (error) {
      if (error instanceof QueryValidationError) return c.json({ error: error.message }, 400);
      throw error;
    }
  });

  app.get("/api/jobs", (c) => {
    try {
      const status = parseJobStatus(c.req.query("status"));
      const limit = parseLimit(c.req.query("limit"));
      const offset = parseOffset(c.req.query("offset"));
      return c.json(listJobs(deps.db, { status, limit, offset }));
    } catch (error) {
      if (error instanceof QueryValidationError) return c.json({ error: error.message }, 400);
      throw error;
    }
  });

  app.get("/api/stats", (c) => {
    try {
      const range = parseRange(c.req.query("range"));
      return c.json(getStats(deps.db, range, now()));
    } catch (error) {
      if (error instanceof QueryValidationError) return c.json({ error: error.message }, 400);
      throw error;
    }
  });

  app.put("/api/import", async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "request body must be valid JSON" }, 400);
    }
    if (body === null || typeof body !== "object" || Array.isArray(body)) {
      return c.json({ error: "request body must be a JSON object" }, 400);
    }
    const record = body as Record<string, unknown>;
    if (!("total" in record)) {
      return c.json({ error: "total is required" }, 400);
    }

    let total: number | null;
    if (record.total === null) {
      total = null;
    } else if (typeof record.total === "number" && Number.isInteger(record.total) && record.total > 0) {
      total = record.total;
    } else {
      return c.json({ error: "total must be a positive integer or null" }, 400);
    }

    let startedAt: number | null = null;
    if ("startedAt" in record && record.startedAt !== null && record.startedAt !== undefined) {
      const raw = record.startedAt;
      if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
        startedAt = Math.trunc(raw);
      } else if (typeof raw === "string" && raw.trim() !== "") {
        const parsed = Date.parse(raw);
        if (Number.isNaN(parsed)) {
          return c.json({ error: "startedAt must be a valid timestamp or ISO date" }, 400);
        }
        startedAt = parsed;
      } else {
        return c.json({ error: "startedAt must be a valid timestamp or ISO date" }, 400);
      }
    }

    if (total === null) {
      clearImportConfig(deps.db);
    } else {
      const existing = getImportConfig(deps.db);
      const resolvedStart = startedAt ?? existing.startedAt ?? now();
      saveImportConfig(deps.db, total, resolvedStart);
    }
    return c.json(getImportStats(deps.db, now()));
  });

  app.get("/api/events", (c) => {
    try {
      const limit = parseLimit(c.req.query("limit"), 50);
      return c.json({ events: listEvents(deps.db, limit) });
    } catch (error) {
      if (error instanceof QueryValidationError) return c.json({ error: error.message }, 400);
      throw error;
    }
  });

  return app;
}

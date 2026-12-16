# PLAN: cap-media-dashboard

Build plan for a web dashboard that shows what a self-hosted Cap media server is doing. Written for a coding agent: follow the milestones in order and keep the scope to what is listed here.

## 1. Goal

Answer three questions at a glance, especially during a large video import:

1. What is the media server doing right now? (active jobs, phase, progress, stuck jobs)
2. How much capacity is left? (slots used vs. max, throttling, CPU and memory)
3. How is it going over time? (completed per hour, errors, ETA for the import)

## 2. Background: what the media server exposes

Source: `CapSoftware/Cap`, `apps/media-server` (Bun + Hono, port 3456). Checked against `main` in Dec 2026. **Re-check these files against the Cap version actually deployed before coding**, since the API is internal and can change:

- `src/routes/health.ts`
- `src/routes/video.ts` (`/status`, `/process/:jobId/status`)
- `src/lib/job-manager.ts` (`Job`, `SystemResources`, job totals)
- `src/lib/runtime-report.ts`
- `src/lib/auth.ts`

**Auth:** send `x-media-server-secret: $MEDIA_SERVER_WEBHOOK_SECRET`. Without it, `/health` returns only `{status}` and `/video/status` returns 401 (unless `MEDIA_SERVER_PUBLIC_STATUS` is set, which we do not use).

### `GET /health` (with secret)

- `status`: `ok` | `degraded` | `draining` (HTTP 503 while draining)
- `mediaEngine`, `videoEncoder`: engine availability, version and encoder info
- `system`: `SystemResources` fields plus `loadAvg5m`, `loadAvg15m`, `totalMemoryMB`, `freeMemoryMB`, `memoryUsagePercent`, `uptimeSeconds`, `processUptimeSeconds`
- `runtime`: `activeJobs`, `jobsInMemory`, `jobTotals {created, completed, errored, cancelled, expired}`, `activeSubprocesses`, `backgroundTasks`, `inFlightRequests`, `slots`, `probeWorkers`, `draining`

`SystemResources`: `cpuCount`, `hostCpuCount`, `loadAvg1m`, `cpuPressure`, `processRssMB`, `processHeapMB`, `processRssLimitMB`, `containerMemoryUsageMB`, `containerMemoryWorkingSetMB`, `containerMemoryReclaimableCacheMB`, `containerMemoryLimitMB`, `memoryPressure`, `configuredMax`, `effectiveMax`, `throttleReason`.

### `GET /video/status` (with secret)

- `instanceId`, `pid`
- `activeVideoProcesses`, `maxConcurrentVideoProcesses`, `effectiveMaxVideoProcesses`
- `activeDirectVideoProcesses`, `maxConcurrentDirectVideoProcesses`, `activeProbeProcesses`
- `canAcceptNewVideoProcess`, `canAcceptNewProbeProcess`
- `resources` (`SystemResources`)
- `jobCount`
- `jobs[]`: `jobId`, `videoId`, `phase`, `progress`, `createdAt`, `updatedAt` (epoch ms), `ageMinutes`, `stalenessMinutes`, `error`
- `runtime` (same as `/health`)

### Behaviour that shapes the design

- **Everything is in memory.** A restart clears jobs and `jobTotals`. Detect a restart when `processUptimeSeconds` goes down or `instanceId`/`pid` changes, and don't count it as negative throughput.
- **Finished jobs are dropped** after about an hour (at most 5,000 kept). Record each job's final phase ourselves when it is first seen in a terminal phase.
- Terminal phases are `complete`, `error` and `cancelled`; anything else is active. Jobs with no update for 15 minutes are marked `error` by the server; flag jobs as "stalling" in the UI well before that (default 5 minutes).
- **Poll, don't stream.** Use plain polling. The per-job SSE stream (`Accept: text/event-stream`) has an open upstream bug where timers aren't cleaned up after the stream closes (CapSoftware/Cap#4849).
- The media server does not know the import backlog, only jobs already sent to it. Overall import progress needs another source (see section 8).

## 3. Architecture

One container, joined to the same Docker network as `cap-media-server`:

```
browser ──> dashboard (Bun + Hono, :8080)
              ├─ poller: every N s → GET /health, GET /video/status (with secret)
              ├─ SQLite (/data/dashboard.db): snapshots, jobs, events
              └─ JSON API + static UI
```

- **Stack:** Bun + TypeScript + Hono (same as the media server), `bun:sqlite`, no ORM. Front end: one HTML page with plain JS or a tiny library (Alpine or htmx) and a small chart library (uPlot or Chart.js) from a CDN or vendored. No build step if possible.
- The secret is only used by the poller, server side. The dashboard API never returns it.
- No built-in login. Bind to the Docker network and/or put behind an access proxy. Document this clearly.

## 4. Data model (SQLite)

```sql
CREATE TABLE snapshots (
  ts INTEGER PRIMARY KEY,          -- epoch ms
  instance_id TEXT, pid INTEGER, process_uptime_s INTEGER,
  status TEXT,                     -- ok | degraded | draining | unreachable
  active_jobs INTEGER, jobs_in_memory INTEGER,
  slots_active INTEGER, slots_max INTEGER, slots_effective_max INTEGER,
  can_accept INTEGER,
  cpu_pressure REAL, memory_pressure REAL, load_1m REAL,
  rss_mb REAL, container_mem_mb REAL, container_mem_limit_mb REAL,
  throttle_reason TEXT,
  totals_created INTEGER, totals_completed INTEGER, totals_errored INTEGER,
  totals_cancelled INTEGER, totals_expired INTEGER
);

CREATE TABLE jobs (
  job_id TEXT PRIMARY KEY,
  video_id TEXT,
  instance_id TEXT,
  first_seen INTEGER, last_seen INTEGER,
  created_at INTEGER, updated_at INTEGER,
  phase TEXT, progress REAL,
  final_phase TEXT,                -- set once when first seen terminal
  finished_at INTEGER,
  error TEXT
);

CREATE TABLE events (
  ts INTEGER, kind TEXT,           -- restart | unreachable | recovered | job_error | job_stalled | throttled
  detail TEXT
);
```

- Insert a snapshot every poll. Upsert jobs by `job_id`.
- A job that disappears without being seen terminal: set `final_phase = 'unknown'` after it has been missing for 2 polls.
- Prune snapshots and events older than `RETENTION_DAYS` once an hour. Keep the `jobs` table for the same retention.
- If the media server can't be reached, write a snapshot with `status = 'unreachable'` and an event.

## 5. Dashboard API

- `GET /api/now`: latest snapshot plus active jobs (with `stalling` flag), restart and unreachable state
- `GET /api/history?range=1h|6h|24h|7d`: downsampled snapshots for charts (one point per bucket)
- `GET /api/jobs?status=active|complete|error|all&limit=&offset=`: job list from SQLite
- `GET /api/stats?range=`: completed, errored, error rate, completed per hour, average and p95 job duration (from `created_at` to `finished_at`), ETA
- `GET /healthz`: dashboard's own health, including the last successful poll time

Throughput comes from our `jobs` table (jobs with `finished_at` in the window), not from differences in `jobTotals`, so restarts don't break it.

## 6. UI (single page, auto-refresh every 5 s)

1. **Header:** server status badge (ok / degraded / draining / unreachable), instance uptime, last poll time, restart warning if it restarted recently.
2. **Capacity cards:** slots `active / effectiveMax` (show `configuredMax` too), `throttleReason`, CPU pressure, memory pressure, container memory vs. limit.
3. **Active jobs table:** video ID, phase, progress bar, age, minutes since last update; stalling rows highlighted.
4. **Import panel:** completed in the last hour, completed today, error rate, and ETA when an import total is known.
5. **Charts:** active jobs and slots over time; completed per hour; CPU and memory pressure.
6. **Recent errors and events:** last 50 job errors and events (restarts, unreachable, throttling).

Keep it plain and readable; dark mode is a bonus, not a requirement.

## 7. Configuration and deployment

Env vars as listed in README.md. Deliver:

- `Dockerfile` (oven/bun base, non-root user, `/data` volume)
- `docker-compose.yml` joining an external network (name set by env var, default `cap-network`, which is what Cap's compose files use) with a named volume for `/data`
- `.env.example` with no real values
- Healthcheck on `/healthz`

## 8. Import progress (phase 2, optional)

The media server can't see the backlog. Options, in order of preference:

1. `IMPORT_TOTAL` env var or a small form in the UI to set "total videos in this import" and a start time; ETA = remaining / recent completed-per-hour rate.
2. A read-only MySQL connection to Cap's database to count imported vs. processed videos. Requires checking Cap's schema first (`packages/database`) and a read-only DB user. Do not write to Cap's database.
3. An integration endpoint (`POST /api/import`) that an external import CLI can call to report total / submitted / failed counts.

Only build option 1 in phase 1. Leave options 2 and 3 as documented stubs unless asked.

## 9. Milestones

1. **Scaffold:** Bun + Hono project, config loading and validation, Dockerfile, compose file, `.env.example`.
2. **Poller + storage:** fetch both endpoints with a timeout, parse defensively (missing fields must not crash it), write snapshots and jobs, detect restarts and unreachable, prune old rows. Unit tests with recorded JSON fixtures.
3. **API:** the endpoints in section 5, with tests.
4. **UI:** the page in section 6.
5. **Phase 2:** import total and ETA (section 8, option 1).
6. **Docs:** update README.md with screenshots, setup steps and the security note.

## 10. Non-goals

- No controlling the media server (no cancel, cleanup or force-cleanup buttons). Read-only.
- No multi-user auth or roles.
- No changes to Cap or the media server.
- No multi-instance aggregation in phase 1 (design the schema so `instance_id` makes it possible later).

## 11. Acceptance checks

- With the media server running, the page shows live jobs within one poll interval.
- Restarting the media server shows a restart event, keeps history, and doesn't show negative throughput.
- Stopping the media server shows "unreachable" within two polls, and recovers by itself.
- The secret never appears in any API response, log line or page source.
- Tests pass with `bun test`.

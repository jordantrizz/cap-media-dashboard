# Changelog

All notable changes to this project are documented in this file. The format is based on Keep a Changelog, and versions follow semantic versioning.

## [Unreleased]

### Added

- Docker stack operations script `control.sh` (via `lmt-skills-docker-control-sh`) with `CONTROL_CODE_DIR`-aware Compose builds, `APP_PORT` support, and README Docker operations documentation.
- Explicit Compose container name `cap-media-dashboard`.
- Dashboard Resources section with host load average (1m/5m/15m, 1m load per host core), host uptime, host memory usage, and `cap-media-server` container CPU/memory bars with 80%/95% CPU and 85%/90% memory throttle/reject ticks, CPU limit, reclaimable cache, process RSS, and heap.
- Four-card Capacity row for video slots (configured max and throttle reason), direct video, probe (with probe workers), and audio.
- Engine row for media engine availability/version and video encoder (NVENC/hardware vs. software) with NVENC attempts and fallbacks.
- Server internals cards (active subprocesses, background tasks, in-flight requests, jobs in memory, draining flag) and job totals since last restart (created, completed, errored, cancelled, expired).
- New snapshot columns for host load/uptime/CPU count, container CPU count and memory working set/cache, process heap, capacity pools, probe worker stats, engine/encoder status, server internals, draining, and configured max, added to existing SQLite databases automatically and exposed in `/api/now` and `/api/history`.

### Changed

- Dashboard capacity cards and memory pressure chart now show host-level memory from `/health` `system.totalMemoryMB`, `freeMemoryMB`, and `memoryUsagePercent` instead of the `cap-media-server` container's cgroup memory values. Existing SQLite databases add the new host memory snapshot columns automatically on startup.
- Charts now show CPU (host load per core % vs. container CPU %), memory (host % vs. container % with an 85% throttle reference line), a separate load-average chart (1m/5m/15m), and the existing completed-per-hour chart.
- Parse the real nested `runtime.slots` shape (`video`, `directVideo`, `audio`, `probe`) with a fallback for the old flat shape, and read probe worker stats and `videoEncoder.active`/`nvenc` details from the real media server responses.
- Throughput cards (completed last hour/today, error rate, average and p95 duration) replace the import panel.

### Removed

- Import tracking feature: the Import progress panel and form, `PUT /api/import`, import settings helpers, ETA fields in `/api/stats`, and `IMPORT_TOTAL` configuration, environment, and Compose plumbing. The unused `settings` table remains in existing databases for compatibility.

### Fixed

- Support older Cap media server builds without `runtime` or `videoEncoder`: `/api/debug` keeps them authenticated and warns about the older build instead of reporting an auth failure, derives jobs in memory, draining, and dashboard-seen job totals, hides cards for unreported runtime stats, and labels unset container CPU/memory limits instead of treating them as zero.

## [0.1.0] - 2026-12-16

### Added

- Bun + TypeScript + Hono dashboard scaffold with validated environment configuration and container deployment files (Dockerfile, Compose file, `.env.example`).
- SQLite storage for snapshots, jobs, events, and settings with retention pruning.
- Defensive media server poller with timeout handling, auth header, restart/unreachable/recovery/throttling/stalled/error events, and fixture-based tests.
- JSON API endpoints: `/api/now`, `/api/history`, `/api/jobs`, `/api/stats`, `/api/events`, and `/healthz`.
- Single-page dashboard with capacity cards, active jobs and stalling highlights, import summary, Chart.js history charts, and recent events.
- Import progress tracking with `IMPORT_TOTAL`, UI form for total and start time, persisted settings, and ETA based on recent throughput.
- Draining (HTTP 503) health response handling.

### Fixed

- Treat the media server's draining health response as reachable instead of unreachable.

# Changelog

All notable changes to this project are documented in this file. The format is based on Keep a Changelog, and versions follow semantic versioning.

## [Unreleased]

### Added

- Docker stack operations script `control.sh` (via `lmt-skills-docker-control-sh`) with `CONTROL_CODE_DIR`-aware Compose builds, `APP_PORT` support, and README Docker operations documentation.
- Explicit Compose container name `cap-media-dashboard`.

### Changed

- Dashboard capacity cards and memory pressure chart now show host-level memory from `/health` `system.totalMemoryMB`, `freeMemoryMB`, and `memoryUsagePercent` instead of the `cap-media-server` container's cgroup memory values. Existing SQLite databases add the new host memory snapshot columns automatically on startup.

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

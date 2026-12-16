# Upstream fixtures

`health.json` and `video-status.json` mirror the authenticated responses of the
Cap media server in [CapSoftware/Cap](https://github.com/CapSoftware/Cap) at
commit `f23d7b34a7e2a1a0b3e613d4b195cf9fb19cc090` (main branch, checked
2026-12-16).

Source files checked in `apps/media-server/src/`:

- `routes/health.ts`
- `routes/video.ts` (`GET /video/status`)
- `lib/job-manager.ts` (`SystemResources`, `Job`, `getJobTotals`)
- `lib/runtime-report.ts`
- `lib/media-probe-pool.ts` and `lib/isolated-worker-pool.ts` (`probeWorkers`)
- `lib/nvenc-encoder.ts` (`videoEncoder`)
- `lib/media-engine.ts` (`mediaEngine`)
- `lib/temp-files.ts` (`tempDir`)
- `lib/media-transfer.ts` (`mediaTransferCache`)
- `lib/media-operations.ts` (`slots.audio`, `slots.probe` max values)
- `lib/video-capacity.ts` (`directVideo` slots)
- `lib/auth.ts` (`hasMediaServerSecret`, `canReadStatus`)

`health.json` is the response when `x-media-server-secret` matches: `/health`
without the secret returns only `{ "status": "ok" }` (or 503 while draining).
`video-status.json` includes `jobs` and `runtime`, which `/video/status` only
returns for authenticated callers; without the secret it returns HTTP 401
unless `MEDIA_SERVER_PUBLIC_STATUS` is enabled, in which case it returns the
remaining fields without `jobs` or `runtime`.

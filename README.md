# cap-media-dashboard

A small self-hosted dashboard for the [Cap](https://github.com/CapSoftware/Cap) media server (`apps/media-server`).

The media server tracks its jobs in memory and exposes them through authenticated JSON endpoints, but it has no UI and forgets everything on restart. This project polls those endpoints, keeps a history in SQLite, and shows what the server is doing right now and over time.

![Cap Media Dashboard](docs/dashboard.png)

## Features

- Live server status badge (`ok`, `degraded`, `draining`, `unreachable`), instance uptime, last poll time, and restart warnings
- Resources panels: host load average 1m/5m/15m with 1m load per host core, host uptime, and host memory used/total; `cap-media-server` container CPU % with the CPU limit and 80%/95% throttle/reject ticks, and memory working set/limit with 85%/90% ticks plus reclaimable cache, process RSS, and heap
- Capacity cards: video slots active/effective max with configured max and throttle reason, direct video, probe (with probe workers), and audio active/max
- Engine row: media engine availability and version, and the active video encoder (NVENC/hardware vs. software) with NVENC attempts and fallbacks
- Server internals: active subprocesses, background tasks, in-flight requests, jobs in memory, and draining flag
- Job totals since last restart: created, completed, errored, cancelled, and expired
- Active jobs table with video ID, phase, progress bar, age, minutes since last update, and highlighted stalling rows
- Throughput cards: completed in the last hour, completed today, error rate, average and p95 job duration
- History charts: CPU (host load per core % vs. container CPU %), memory (host % vs. container % with an 85% throttle reference line), a separate load-average chart (1m/5m/15m), and completed per hour
- Recent errors and events (restarts, unreachable/recovery, throttling, job errors, stalled jobs)
- Single page that auto-refreshes every 5 seconds; no frontend build step
- Read-only: it never sends commands to the media server

The media server secret stays on the server side and is never sent to the browser, logs, or API responses.

## Status

Phase 1 is built: polling, SQLite history, JSON API, and dashboard UI. See [PLAN.md](PLAN.md) for the original design and [CHANGELOG.md](CHANGELOG.md) for changes.

## Setup

Prerequisites: Docker with the Compose plugin, and a running `cap-media-server` container on a Docker network.

1. Copy the environment file and fill in the required secret:

   ```bash
   cp .env.example .env
   # edit .env: set MEDIA_SERVER_WEBHOOK_SECRET to the same value the Cap web app uses
   ```

2. Make sure the shared network exists. Cap's Compose files use `cap-network`; if yours has a different name, set `CAP_NETWORK` in `.env`:

   ```bash
   docker network create cap-network
   ```

3. Build and start the dashboard:

   ```bash
   docker compose up -d --build
   ```

4. Open `http://<host>:8080` and check the dashboard health endpoint:

   ```bash
   curl -s http://<host>:8080/healthz
   ```

   It returns JSON with the last successful poll time and current reachability state.

5. Put the dashboard behind an access proxy before exposing it beyond your trusted network (see [Security](#security)).

The dashboard joins the external network (default `cap-network`) and stores SQLite data in the named volume `dashboard-data` mounted at `/data`.

### Run locally without Docker

```bash
bun install
MEDIA_SERVER_URL=http://localhost:3456 \
MEDIA_SERVER_WEBHOOK_SECRET=your-secret \
DATABASE_PATH=./data/dashboard.db \
bun run src/index.ts
```

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `MEDIA_SERVER_URL` | `http://cap-media-server:3456` | Media server base URL on the Docker network |
| `MEDIA_SERVER_WEBHOOK_SECRET` | (required) | Same secret the Cap web app uses; sent as `x-media-server-secret` |
| `POLL_INTERVAL_SECONDS` | `5` | How often to poll the media server |
| `RETENTION_DAYS` | `14` | How long to keep snapshots and job history |
| `PORT` | `8080` | Dashboard port inside the container |
| `DATABASE_PATH` | `/data/dashboard.db` | SQLite file (mount a volume at `/data`) |
| `CAP_NETWORK` | `cap-network` | Optional Compose-only external network name shared with `cap-media-server` |
| `APP_PORT` | `8080` | Optional published host port (used by `control.sh` and Compose) |

The secret is loaded once by the server-side poller and is never returned by any endpoint or included in the page.

## Metric sources

- **Host values** come from the media server's `/health` `system` fields: `loadAvg1m`, `loadAvg5m`, `loadAvg15m`, `hostCpuCount`, `uptimeSeconds`, `totalMemoryMB`, `freeMemoryMB`, and `memoryUsagePercent`. The media server reads these from the host OS (`node:os`), so they describe the host running the `cap-media-server` container, not the dashboard container. If `memoryUsagePercent` is missing, the dashboard derives it from total and free memory.
- **Container values** come from the media server container's cgroup and process metrics in `system` (and `/video/status` `resources`): `cpuCount` (the container CPU limit), `cpuPressure`, `containerMemoryUsageMB`, `containerMemoryWorkingSetMB`, `containerMemoryReclaimableCacheMB`, `containerMemoryLimitMB`, `memoryPressure`, `processRssMB`, `processHeapMB`, and `processRssLimitMB`. These are the values the media server uses for its throttling decisions.
- **Capacity and runtime** come from the media server's runtime report: nested `slots.video`, `slots.directVideo`, `slots.audio`, and `slots.probe`, plus `jobTotals`, `activeSubprocesses`, `backgroundTasks`, `inFlightRequests`, `jobsInMemory`, `draining`, and `probeWorkers`. `configuredMax`, `effectiveMax`, and `throttleReason` come from `SystemResources`; the top-level `/video/status` fields are used for video process counts when present.
- **Engine status** comes from `/health` `mediaEngine` (`available`, `name`, `version`) and `videoEncoder` (`active` encoder and `nvenc` attempt/fallback counters).
- **Throttle thresholds** shown as tick marks on the container bars come from Cap: CPU throttles at 80% and rejects at 95%; memory throttles at 85% and rejects at 90%.

## Security

- **No built-in login.** The dashboard has no authentication or user accounts by design.
- **Keep it on a private network.** Join the same Docker network as the media server and avoid publishing the port to the public internet.
- **Use an access proxy.** For remote access, put the dashboard behind an SSO or access proxy such as Cloudflare Access, Tailscale, or an authenticating reverse proxy.
- **The media server secret never leaves the server.** It is only sent by the poller in the `x-media-server-secret` header to the configured media server URL. The browser receives only sanitized JSON and static assets, and error messages do not echo the secret.
- **Read-only by design.** The dashboard does not expose cancel, cleanup, or other control actions for the media server.
- **Do not commit `.env`.** Use `.env.example` as the template.

## Testing

```bash
bun test
```

The suite uses Bun's test runner, temporary/in-memory SQLite databases, recorded JSON fixtures, and mock fetch calls; no media server or network is required.

## Troubleshooting

- **Cards are blank:** open `http://<host>:8080/debug` (or `curl -s http://<host>:8080/api/debug`). It shows the last successful `/health` and `/video/status` raw payloads, HTTP statuses, which expected fields were found and where, the stored snapshot, and the last poll error. If `/health` returned only `{status}` or `/video/status` returned HTTP 401, the page warns that authentication failed: check `MEDIA_SERVER_WEBHOOK_SECRET` against the Cap web app value. Values shown as muted "not reported" mean the media server did not send that field; `0` is a real reported zero. The secret is never stored in the database, and any raw payload key matching `secret|token|password|key` is redacted before the endpoint returns it.
- **Older Cap media server versions:** if `/api/debug` says the media server does not report runtime/encoder stats while both endpoints are authenticated, the deployed Cap build predates `runtime` and `videoEncoder`. The dashboard still works from `/health` and `/video/status`: jobs in memory comes from `jobCount` (or `jobs.length`), draining comes from the `/health` status, and job totals are computed from dashboard job history for the current instance and labelled "seen by dashboard". Cards for unreported runtime stats are hidden with a note instead of showing "not reported", and container CPU/memory with no explicit limit (`containerMemoryLimitMB` 0 or `cpuCount` equal to `hostCpuCount`) are labelled as having no limit, drawn relative to host resources, and shown without throttle ticks. Upgrade Cap to populate the runtime-based cards.
- **`unreachable` badge or config error:** confirm `MEDIA_SERVER_WEBHOOK_SECRET` matches the Cap web app value and that both containers share the external network (`CAP_NETWORK`).
- **401 from the media server:** the secret is missing or wrong for the media server container.
- **No jobs after starting:** the media server keeps jobs in memory; wait one poll interval and check `/healthz` for the last successful poll time.
- **`draining` status:** the media server returns HTTP 503 on `/health` while draining; the poller treats that response as reachable and draining.
- **Behind a proxy:** forward the dashboard port only through your access proxy and keep health checks on `/healthz`.

## Development

- Stack: Bun + TypeScript + Hono, `bun:sqlite` (no ORM), single static page with vendored Chart.js 4.4.7.
- Source layout: `src/config.ts`, `src/db.ts`, `src/normalize.ts`, `src/poller.ts`, `src/queries.ts`, `src/app.ts`, `src/index.ts`; UI in `public/`.
- Run tests after changes with `bun test`.

## Docker operations

`cap-media-dashboard` runs as a Docker Compose stack (`docker-compose.yml`). Operate it through
`./control.sh`, generated by the `lmt-skills-docker-control-sh` skill. Do not
hand-write or fork the script: repo-specific commands belong in new `cmd_*`
functions and their case entries.

```sh
./control.sh create [dev|prod]             first-time setup: .env, secrets, start stack
./control.sh setup [--force] [dev|prod]    create/refresh .env, start stack
./control.sh start                         start the stack
./control.sh stop [--volumes]              stop and remove containers (+ volumes)
./control.sh restart                       restart containers (no rebuild)
./control.sh pull                          git pull --ff-only in the checkout
./control.sh build                         rebuild images + recreate (no git pull)
./control.sh rebuild                       git pull + rebuild images + recreate
./control.sh status                        show container + version status
./control.sh logs [service]                tail app log (default) or docker logs (service)
./control.sh tunnel quick                  expose app via trycloudflare (no account)
./control.sh tunnel setup                  one-time named tunnel provisioning via API
./control.sh tunnel named                  run provisioned named tunnel
./control.sh tunnel url                    print current remote URL
./control.sh tunnel status                 show tunnel process state
./control.sh tunnel stop                   stop project's cloudflared
./control.sh reset [--yes]                 DESTRUCTIVE wipe + fresh setup
./control.sh docker worktree <path> [--up|--down|--status]
                                           temporary instance from a worktree
./control.sh help                          show this help
```

In a linked `git worktree` the script uses the worktree as its own install root
and namespaces the compose project (`cap-media-dashboard-<worktree-id>`) and host port, so a
worktree stack never collides with the main one. `./control.sh docker worktree
<path> --up` provisions a throwaway instance for a worktree and `--down` removes
it again.

It auto-detects the framework, the compose files, the main service and the
empty secret-looking keys, so `.env` is the only per-host input. `pull` and
`build` are the two halves of `rebuild`, so either can run on its own. Put
host-specific changes in `docker-compose.override.yml`; a base compose file is
never overwritten. `./control.sh setup --force` and `./control.sh reset --yes`
never prompt, which is what an agent should use.

Set `MEDIA_SERVER_WEBHOOK_SECRET` in `.env` to the Cap web app's secret before
the first start. The generic secret generator may create a random value for an
empty `*_SECRET` key; a random value will not authenticate against the media
server.

### Split install

When the host keeps configuration outside the checkout — a Git-tracked install
root holds `.env` and the compose files, and the application is re-cloned
underneath it — put `control.sh` in the install root as a symlink into the
checkout:

```sh
mkdir -p /opt/containers/cap-media-dashboard && cd /opt/containers/cap-media-dashboard
git clone https://github.com/jordantrizz/cap-media-dashboard.git cap-media-dashboard-git
ln -s cap-media-dashboard-git/control.sh control.sh
./control.sh setup dev
```

`control.sh` resolves its own symlink, runs Compose from the install root and
reads source, Dockerfile and build args from `cap-media-dashboard-git/`. Never commit
`cap-media-dashboard-git/`: the script adds the ignore rule itself and refuses a checkout that
is already tracked.

Run `./control.sh help` for the live command surface.

## License

MIT

# cap-media-dashboard

A small self-hosted dashboard for the [Cap](https://github.com/CapSoftware/Cap) media server (`apps/media-server`).

The media server tracks its jobs in memory and exposes them through authenticated JSON endpoints, but it has no UI and forgets everything on restart. This project polls those endpoints, keeps a history in SQLite, and shows what the server is doing right now and over time.

![Cap Media Dashboard](docs/dashboard.png)

## Features

- Live server status badge (`ok`, `degraded`, `draining`, `unreachable`), instance uptime, last poll time, and restart warnings
- Capacity cards: active vs. effective video slots with configured max, throttle reason, CPU pressure, host memory pressure, and host memory used vs. total
- Active jobs table with video ID, phase, progress bar, age, minutes since last update, and highlighted stalling rows
- Import panel with completed in the last hour, completed today, error rate, progress bar, and ETA
- History charts for active jobs/slots, completed throughput, and CPU/memory pressure
- Recent errors and events (restarts, unreachable/recovery, throttling, job errors, stalled jobs)
- Single page that auto-refreshes every 5 seconds; no frontend build step
- Read-only: it never sends commands to the media server

The media server secret stays on the server side and is never sent to the browser, logs, or API responses.

## Status

Phase 1 is built: polling, SQLite history, JSON API, dashboard UI, and import progress/ETA (PLAN.md section 8 option 1). See [PLAN.md](PLAN.md) for the original design and [CHANGELOG.md](CHANGELOG.md) for changes.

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
| `IMPORT_TOTAL` | (optional) | Total videos in a running import, used for the progress bar and ETA |
| `CAP_NETWORK` | `cap-network` | Optional Compose-only external network name shared with `cap-media-server` |
| `APP_PORT` | `8080` | Optional published host port (used by `control.sh` and Compose) |

The secret is loaded once by the server-side poller and is never returned by any endpoint or included in the page.

## Metric sources

- **Host memory and host memory pressure** come from the media server's `/health` `system.totalMemoryMB`, `freeMemoryMB`, and `memoryUsagePercent` fields. The media server reads these from the host OS (`node:os`), so they describe the host running the `cap-media-server` container, not the dashboard container. If `memoryUsagePercent` is missing, the dashboard derives it from total and free memory.
- **Container memory**, Cap's `memoryPressure`, and (when cgroup CPU data is available) `cpuPressure` are the media server container's own cgroup-based values used for its throttling decisions. The dashboard stores them in SQLite and exposes them in the API for context, but the capacity cards and memory pressure chart use the host-level memory values.
- **Host load average** (`loadAvg1m`) is reported by `os.loadavg()` from the host kernel. Slot counts, `effectiveMax`, and `throttleReason` come from the media server's runtime status.

## Security

- **No built-in login.** The dashboard has no authentication or user accounts by design.
- **Keep it on a private network.** Join the same Docker network as the media server and avoid publishing the port to the public internet.
- **Use an access proxy.** For remote access, put the dashboard behind an SSO or access proxy such as Cloudflare Access, Tailscale, or an authenticating reverse proxy.
- **The media server secret never leaves the server.** It is only sent by the poller in the `x-media-server-secret` header to the configured media server URL. The browser receives only sanitized JSON and static assets, and error messages do not echo the secret.
- **Read-only by design.** The dashboard does not expose cancel, cleanup, or other control actions for the media server.
- **Do not commit `.env`.** Use `.env.example` as the template.

## Import progress

Set `IMPORT_TOTAL` in the environment or use the **Import progress** form on the dashboard to enter the total number of videos and the import start time. The dashboard persists these settings in its own SQLite database and calculates:

- completed videos since the import start time
- remaining count and percentage progress
- ETA = remaining / recent completed-per-hour rate (completions in the last hour)

Clearing the form removes the saved import target. The dashboard's SQLite database is the only data it writes.

PLAN.md section 8 lists two later options that are intentionally **not implemented** (documented stubs):

1. A read-only MySQL connection to Cap's database to count imported vs. processed videos. This would require checking Cap's schema (`packages/database`) and providing a read-only database user; the dashboard must never write to Cap's database.
2. An external integration endpoint (`POST /api/import`) for an import CLI to report total, submitted, and failed counts. Only the local UI/`IMPORT_TOTAL` option is built in phase 1.

## Testing

```bash
bun test
```

The suite uses Bun's test runner, temporary/in-memory SQLite databases, recorded JSON fixtures, and mock fetch calls; no media server or network is required.

## Troubleshooting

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

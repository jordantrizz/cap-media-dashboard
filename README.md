# cap-media-dashboard

A small self-hosted dashboard for the [Cap](https://github.com/CapSoftware/Cap) media server (`apps/media-server`).

The media server tracks its jobs in memory and exposes them through authenticated JSON endpoints, but it has no UI and forgets everything on restart. This project polls those endpoints, keeps a history in SQLite, and shows what the server is doing right now and over time:

- Active jobs with phase, progress, age and staleness
- Video slots in use vs. available, and why the server is throttling
- Throughput (jobs completed per hour), error rate and an ETA for large imports
- CPU and memory pressure over time
- Recent errors

It runs as one container on the same Docker network as `cap-media-server`. The media server secret stays on the server side and is never sent to the browser.

## Status

Planning. See [PLAN.md](PLAN.md) for the design and build steps.

## Quick start (once built)

```bash
cp .env.example .env   # set MEDIA_SERVER_URL and MEDIA_SERVER_WEBHOOK_SECRET
docker compose up -d
```

Then open `http://<host>:8080`. Put it behind an access proxy (for example Cloudflare Access or another SSO proxy). It has no login of its own.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `MEDIA_SERVER_URL` | `http://cap-media-server:3456` | Media server base URL on the Docker network |
| `MEDIA_SERVER_WEBHOOK_SECRET` | (required) | Same secret the Cap web app uses; sent as `x-media-server-secret` |
| `POLL_INTERVAL_SECONDS` | `5` | How often to poll the media server |
| `RETENTION_DAYS` | `14` | How long to keep snapshots and job history |
| `PORT` | `8080` | Dashboard port |
| `DATABASE_PATH` | `/data/dashboard.db` | SQLite file (mount a volume at `/data`) |
| `IMPORT_TOTAL` | (optional) | Total videos in a running import, used for the progress bar and ETA |

## License

MIT

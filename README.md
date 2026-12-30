# Plan Z Pitwall

Self-hosted Plan Z Pitwall (December 2026), for GitHub collaboration and integration into another site. The dashboard supports independent strategies for cars #317 and #311, manual/demo mode, Red Mist timing, driver stints, and race analytics.

## COTA EC timing

Load the events and confirm Rival Rampage at COTA, ID 627. Press **Start automatic updates**. If the event is missing, enter 627 under **Connect by Red Mist event ID**. Check both car numbers and class positions before relying on the estimates. Fuel remaining is entered by the crew. Previous #310 timing history stays separate from #317.

## Project layout

- `web/index.html`, `web/style.css`: interface and styling.
- `web/app.js`: dashboard state, race timing, pit strategy, driver and analytics UI, and multi-device pitwall state sync.
- `web/core.js`: time formatting and strategy-model functions.
- `server/index.mjs`: zero-dependency Node.js 22 self-hosted server (static assets, Red Mist API proxy, `/api/state` shared persistence, optional Basic Auth, `/healthz`).
- `Dockerfile`, `docker-compose.yml`, `deploy/pitwall.subdomain.conf.sample`: `plexserver` Docker + LinuxServer SWAG deployment files.
- `worker/index.js`: original Cloudflare Worker entry point (kept intact for upstream compatibility).
- `drizzle/`: database schema migrations (Cloudflare D1 mode only).
- `worker/*.test.js`, `server/*.test.mjs`: unit tests.
- `scripts/build.mjs`: builds the Cloudflare Worker with embedded web assets into `dist/server/index.js`.

## Self-Hosting with Docker + SWAG + Cloudflare DNS (`plexserver`)

### 1. Configure Secrets (`pitwall.env`)

```sh
cp .env.example pitwall.env
```

Edit `pitwall.env` (git-ignored):
- `REDMIST_CLIENT_SECRET`: your `api-planz` OAuth secret (same secret used in `redmist.env`).
- `GRAFANA_URL`: `https://grafana.whiskeybourbon.me` (shows the 1-click **Live Telemetry (Grafana) ↗** button in the Pitwall header).
- `LAP_TIMER_URL`: `http://race-lap-timer:8090` (enables the live **GPS Lap Timer** status + **Start / Pause / Reset / Track** buttons backed by `z34-telemetry-kit/docker/lap-timer`).
- `PITWALL_SHARED_STATE=true`: persists crew fuel/stint edits to `/data/pitwall-state.json` so every pit-wall laptop, tablet, and phone stays synced automatically.
- `PITWALL_BASIC_AUTH_USER` / `PITWALL_BASIC_AUTH_PASS`: optional built-in HTTP Basic Auth if SWAG does not already enforce Authelia/Authentik/`.htpasswd`.

> **Security:** Never expose `pitwall.whiskeybourbon.me` publicly without authentication enabled (either in SWAG or via `PITWALL_BASIC_AUTH_*`), or external callers could use your `api-planz` Red Mist quota.

### 2. Match Your SWAG Docker Network & Launch

Check which Docker network SWAG uses on `plexserver`:

```sh
docker inspect swag --format '{{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{end}}'
```

Update `networks.swag-proxy.name` in `docker-compose.yml` to match (e.g., `proxynet`, `swag_default`, or `lsio`), then launch:

```sh
docker compose up -d --build
docker logs -f plan-z-pitwall
```

### 3. Cloudflare DNS + SWAG Proxy Config

1. **Cloudflare DNS:** Add a `CNAME` record for `pitwall` pointing to `whiskeybourbon.me` (matching how `grafana` is configured; if SWAG uses wildcard DNS-01 cert validation with Cloudflare, SSL works automatically—otherwise add `pitwall` to SWAG's `SUBDOMAINS` env var).
2. **SWAG Proxy Conf:** Copy `deploy/pitwall.subdomain.conf.sample` into SWAG's `config/nginx/proxy-confs/pitwall.subdomain.conf`, uncomment your chosen auth method (or keep `PITWALL_BASIC_AUTH_*` set in `pitwall.env`), and restart SWAG:
   ```sh
   docker restart swag
   ```

## Build and test

Use Node.js 22+ (no `npm install` required—zero third-party dependencies):

```sh
npm test
npm start        # runs self-hosted Node server locally on http://localhost:8080
npm run build    # optional: builds Cloudflare Worker bundle in dist/server/index.js
```

For a frontend-only local preview, serve the `web/` folder over HTTP (for example, `python -m http.server 8000` from that folder). Demo/manual mode does not require live credentials. Red Mist status and timing endpoints will not work with a static server.

## Integrating the Cloudflare Worker backend (legacy / optional)

The original app ran as a Cloudflare Worker using a ChatGPT Sites-managed identity (`oai-authenticated-user-id`) and D1 database (`drizzle/`). **Do not trust a client-supplied `oai-authenticated-user-id` header outside that platform.** The Docker server in `server/index.mjs` replaces that boundary with server-side `REDMIST_CLIENT_SECRET` + SWAG/Basic Auth protection.

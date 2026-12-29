# Plan Z Pitwall

Source export of Plan Z Pitwall v7 (December 2026), for GitHub collaboration and integration into another site. The dashboard supports independent strategies for cars #310 and #311, manual/demo mode, Red Mist timing, driver stints, and race analytics.

## Project layout

- `web/index.html`, `web/style.css`: interface and styling.
- `web/app.js`: dashboard state, race timing, pit strategy, driver and analytics UI.
- `web/core.js`: time formatting and strategy-model functions.
- `worker/index.js`: authenticated Red Mist API proxy and secure credential storage.
- `drizzle/`: database schema migrations.
- `worker/*.test.js`: tests.
- `scripts/build.mjs`: builds the Worker with embedded web assets into `dist/server/index.js`.

## Build and test

Use a recent Node.js release (Node.js 24 was used to validate this export).

```sh
npm test
npm run build
```

No package dependencies are required for these commands.

For a frontend-only local preview, serve the `web/` folder over HTTP (for example, `python -m http.server 8000` from that folder). Demo/manual mode does not require live credentials. Red Mist status and timing endpoints will not work with a static server.

## Integrating the live backend

The published app previously ran as a Cloudflare Worker using a ChatGPT Sites-managed identity and D1 database. This export excludes the original hosting project ID, runtime data, session state, and credentials. GitHub Pages alone cannot run the backend.

For another deployment, configure the Worker entry point, a D1 binding named `DB`, and apply the SQL migration in `drizzle/`. Integrate trusted authentication with the existing site's login system. The current Worker uses a hosting-injected `oai-authenticated-user-id` header; **do not trust a client-supplied version of that header on another host.** Replace or protect this identity boundary before enabling the API.

Use server-side secrets: `REDMIST_CLIENT_SECRET` for a centrally managed credential, or `REDMIST_STORAGE_KEY` (a base64-encoded 32-byte random AES key) with D1 for encrypted per-user credential setup. The OAuth client ID in the source is `api-planz`; confirm authorization for the intended deployment and organization. Never commit a real client secret, storage key, access token, or database export.

Test live event and timing permissions on a real event after integration. The race strategy output is an estimate, not a guaranteed pit-release position.

## GitHub collaboration

Create a private repository and upload the extracted files (not the ZIP itself). Invite your collaborator or create an integration branch in their repository. Use a pull request so both projects can be merged after review, particularly around login, backend routing, persistence, and deployment.

This export does not alter the existing hosted Pitwall.

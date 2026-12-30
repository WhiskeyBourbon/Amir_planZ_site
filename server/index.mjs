import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { decodeMessagePack, normalize } from '../worker/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const DEFAULT_WEB_DIR = path.join(ROOT_DIR, 'web');

const REDMIST_AUTH_URL = 'https://auth.redmist.racing/realms/redmist/protocol/openid-connect/token';
const REDMIST_API_BASE = 'https://api.redmist.racing/status/v2/Events/';
const MAX_STATE_BYTES = 2 * 1024 * 1024; // 2 MiB safety cap

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function safeEqualString(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    ...extraHeaders,
  });
  res.end(body);
}

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new ApiError(413, 'Request body too large.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function createRedMistClient({ clientId, clientSecret, fetchImpl = globalThis.fetch }) {
  let cachedToken = null;
  let pendingToken = null;

  async function safeFetch(url, opts = {}) {
    return fetchImpl(url, { ...opts, redirect: 'error', signal: AbortSignal.timeout(12000) });
  }

  async function getToken(force = false) {
    if (!clientSecret) {
      throw new ApiError(503, 'Red Mist secret not configured on server (set REDMIST_CLIENT_SECRET).');
    }
    if (!force && cachedToken && Date.now() < cachedToken.expiry) {
      return cachedToken.value;
    }
    if (pendingToken) return pendingToken;

    pendingToken = (async () => {
      const r = await safeFetch(REDMIST_AUTH_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: clientId,
          client_secret: clientSecret,
        }),
      });
      if (!r.ok) {
        throw new ApiError(
          r.status === 401 || r.status === 400 ? 403 : 502,
          `Red Mist rejected authentication (HTTP ${r.status}). Check REDMIST_CLIENT_ID and REDMIST_CLIENT_SECRET.`,
        );
      }
      const d = await r.json();
      if (typeof d.access_token !== 'string') {
        throw new ApiError(502, 'Red Mist did not return an access token.');
      }
      cachedToken = {
        value: d.access_token,
        expiry: Date.now() + Math.max(0, Number(d.expires_in || 0) - 30) * 1000,
      };
      return d.access_token;
    })();

    try {
      return await pendingToken;
    } finally {
      pendingToken = null;
    }
  }

  async function upstream(endpoint, accept = 'application/json') {
    const call = async (force) =>
      safeFetch(REDMIST_API_BASE + endpoint, {
        headers: { Authorization: 'Bearer ' + (await getToken(force)), Accept: accept },
      });
    let r = await call(false);
    if (r.status === 401) r = await call(true);
    if (!r.ok) {
      throw new ApiError(
        r.status === 401 || r.status === 403 ? 403 : 502,
        `Red Mist ${endpoint.split('?')[0]} returned HTTP ${r.status}. ` +
          (r.status === 404
            ? 'The requested timing resource is unavailable.'
            : r.status === 401 || r.status === 403
              ? 'Check event permissions.'
              : 'Try again later.'),
      );
    }
    return r;
  }

  async function loadEvents() {
    const r = await upstream('LoadLiveEvents');
    const d = await r.json();
    if (!Array.isArray(d)) throw new ApiError(502, 'Unexpected live event list.');
    return d
      .map((e) => ({
        id: Number(e.eid ?? e.eventId ?? e.EventId),
        name: e.en ?? e.eventName ?? e.EventName,
        organizer: e.on ?? e.organizationName ?? e.OrganizationName,
        track: e.t ?? e.trackName ?? e.TrackName,
        date: e.ed ?? e.eventDate ?? e.EventDate,
        simulation: e.sim === true,
      }))
      .filter((e) => Number.isSafeInteger(e.id) && e.id > 0 && typeof e.name === 'string');
  }

  async function loadSnapshot(eventId) {
    if (!eventId || !/^[1-9][0-9]{0,9}$/.test(eventId)) {
      throw new ApiError(400, 'Invalid event ID.');
    }
    const r = await upstream('GetCurrentSessionStateJson?eventId=' + eventId, 'application/json');
    const content = r.headers.get('content-type') || '';
    let raw;
    if (content.includes('json')) {
      raw = await r.json();
    } else {
      const bytes = new Uint8Array(await r.arrayBuffer());
      if (bytes.length > 10_000_000) throw new ApiError(502, 'Snapshot too large.');
      raw = decodeMessagePack(bytes);
    }
    const session = normalize(raw);
    if (session.eventId !== Number(eventId)) throw new ApiError(502, 'Event ID mismatch.');
    return {
      session,
      receivedAt: new Date().toISOString(),
      permission: 'Session snapshot read succeeded',
    };
  }

  return {
    configured: () => Boolean(clientSecret),
    loadEvents,
    loadSnapshot,
  };
}

function createStateStore(dataDir) {
  const statePath = path.join(dataDir, 'pitwall-state.json');
  let memoryCache = null;
  let writeQueue = Promise.resolve();

  async function load() {
    if (memoryCache !== null) return memoryCache;
    try {
      const raw = await fsp.readFile(statePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && parsed.store && typeof parsed.store === 'object') {
        memoryCache = {
          updatedAt: Number(parsed.updatedAt) || 0,
          store: parsed.store,
        };
        return memoryCache;
      }
    } catch (err) {
      if (err.code !== 'ENOENT') {
        console.error('[pitwall] Failed to read state file:', err.message);
      }
    }
    memoryCache = { updatedAt: 0, store: null };
    return memoryCache;
  }

  async function save(store, clientUpdatedAt) {
    if (!store || typeof store !== 'object' || Array.isArray(store)) {
      throw new ApiError(400, 'Invalid pitwall state payload.');
    }
    const current = await load();
    const incomingTs = Number(clientUpdatedAt) || Date.now();
    // Prevent stale tabs from overwriting newer crew edits
    if (current.store && incomingTs < current.updatedAt) {
      return { conflict: true, ...current };
    }
    const next = {
      updatedAt: Math.max(Date.now(), incomingTs),
      store,
    };
    memoryCache = next;

    writeQueue = writeQueue.then(async () => {
      await fsp.mkdir(dataDir, { recursive: true });
      const tmp = `${statePath}.${process.pid}.${Date.now()}.tmp`;
      await fsp.writeFile(tmp, JSON.stringify(next), 'utf8');
      await fsp.rename(tmp, statePath);
    });
    await writeQueue;
    return { conflict: false, ...next };
  }

  return { load, save };
}

export function createPitwallServer(options = {}) {
  const webDir = path.resolve(options.webDir ?? DEFAULT_WEB_DIR);
  const dataDir = path.resolve(options.dataDir ?? process.env.PITWALL_DATA_DIR ?? path.join(ROOT_DIR, 'data'));
  const clientId = options.clientId ?? process.env.REDMIST_CLIENT_ID ?? 'api-planz';
  const clientSecret = options.clientSecret ?? process.env.REDMIST_CLIENT_SECRET ?? '';
  const grafanaUrl = (options.grafanaUrl ?? process.env.GRAFANA_URL ?? '').trim();
  const lapTimerUrl = (options.lapTimerUrl ?? process.env.LAP_TIMER_URL ?? '').trim().replace(/\/+$/, '');
  const basicUser = options.basicAuthUser ?? process.env.PITWALL_BASIC_AUTH_USER ?? '';
  const basicPass = options.basicAuthPass ?? process.env.PITWALL_BASIC_AUTH_PASS ?? '';
  const enableSharedState = options.sharedState ?? process.env.PITWALL_SHARED_STATE !== 'false';
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  const redmist = createRedMistClient({
    clientId,
    clientSecret,
    fetchImpl,
  });
  const stateStore = enableSharedState ? createStateStore(dataDir) : null;

  function checkBasicAuth(req, res) {
    if (!basicUser || !basicPass) return true;
    const header = req.headers.authorization || '';
    if (header.startsWith('Basic ')) {
      try {
        const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
        const idx = decoded.indexOf(':');
        if (idx !== -1) {
          const user = decoded.slice(0, idx);
          const pass = decoded.slice(idx + 1);
          if (safeEqualString(user, basicUser) && safeEqualString(pass, basicPass)) {
            return true;
          }
        }
      } catch {
        // Fall through to 401
      }
    }
    res.writeHead(401, {
      'WWW-Authenticate': 'Basic realm="Plan Z Pitwall"',
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end('Authentication required.');
    return false;
  }

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://localhost');
      const pathname = url.pathname;

      // Healthcheck stays unauthenticated for Docker HEALTHCHECK
      if (pathname === '/healthz' && (req.method === 'GET' || req.method === 'HEAD')) {
        if (req.method === 'HEAD') {
          res.writeHead(200, { 'Cache-Control': 'no-store' });
          res.end();
          return;
        }
        sendJson(res, 200, {
          ok: true,
          redmistConfigured: redmist.configured(),
          sharedState: Boolean(stateStore),
          lapTimerEnabled: Boolean(lapTimerUrl),
        });
        return;
      }

      if (!checkBasicAuth(req, res)) return;

      // App runtime configuration (Grafana URL, shared-state toggle, lap timer bridge)
      if (pathname === '/api/config') {
        if (req.method !== 'GET') {
          sendJson(res, 405, { error: 'Method not allowed' });
          return;
        }
        sendJson(res, 200, {
          selfHosted: true,
          grafanaUrl,
          sharedState: Boolean(stateStore),
          lapTimerEnabled: Boolean(lapTimerUrl),
        });
        return;
      }

      // Proxy to internal race-lap-timer HTTP control API (Start/Stop/Reset/Track)
      if (pathname.startsWith('/api/laptimer/')) {
        if (!lapTimerUrl) {
          sendJson(res, 503, { error: 'Lap timer control is not configured (set LAP_TIMER_URL).' });
          return;
        }
        const action = pathname.slice('/api/laptimer/'.length);
        const isStatus = action === 'status' && req.method === 'GET';
        const isPostAction = ['start', 'stop', 'reset', 'track'].includes(action) && req.method === 'POST';
        if (!isStatus && !isPostAction) {
          sendJson(res, action === 'status' || ['start', 'stop', 'reset', 'track'].includes(action) ? 405 : 404, {
            error: 'Invalid lap timer action or method.',
          });
          return;
        }
        let body;
        if (isPostAction) {
          body = await readBody(req, 16_384);
        }
        let upstreamResp;
        try {
          upstreamResp = await fetchImpl(`${lapTimerUrl}/${action}`, {
            method: req.method,
            headers: isPostAction ? { 'Content-Type': 'application/json' } : undefined,
            body: isPostAction ? body || '{}' : undefined,
            redirect: 'error',
            signal: AbortSignal.timeout(5000),
          });
        } catch {
          sendJson(res, 502, { error: 'Lap timer container unreachable. Check race-lap-timer on plexserver.' });
          return;
        }
        const data = await upstreamResp.json().catch(() => ({ error: 'Invalid response from lap timer.' }));
        sendJson(res, upstreamResp.status, data);
        return;
      }

      // Multi-device shared crew state
      if (pathname === '/api/state') {
        if (!stateStore) {
          sendJson(res, 404, { error: 'Shared state is disabled.' });
          return;
        }
        if (req.method === 'GET') {
          const current = await stateStore.load();
          sendJson(res, 200, current);
          return;
        }
        if (req.method === 'PUT') {
          const raw = await readBody(req, MAX_STATE_BYTES);
          let parsed;
          try {
            parsed = JSON.parse(raw);
          } catch {
            sendJson(res, 400, { error: 'Invalid JSON payload.' });
            return;
          }
          const result = await stateStore.save(parsed?.store, parsed?.updatedAt);
          sendJson(res, result.conflict ? 409 : 200, result);
          return;
        }
        sendJson(res, 405, { error: 'Method not allowed' });
        return;
      }

      // RedMist API proxy (contract-compatible with worker/index.js)
      if (pathname.startsWith('/api/redmist/')) {
        if (pathname === '/api/redmist/status') {
          if (req.method !== 'GET') {
            sendJson(res, 405, { error: 'Method not allowed' });
            return;
          }
          sendJson(res, 200, {
            configured: redmist.configured(),
            clientId,
            setupAvailable: false,
            managed: true,
          });
          return;
        }

        if (pathname === '/api/redmist/configure') {
          sendJson(res, 409, {
            error: 'Red Mist credentials are managed via server environment variables on plexserver.',
          });
          return;
        }

        if (req.method !== 'GET') {
          sendJson(res, 405, { error: 'Method not allowed' });
          return;
        }

        if (pathname === '/api/redmist/events') {
          const events = await redmist.loadEvents();
          sendJson(res, 200, {
            events,
            permission: 'Authentication succeeded; public live event list read succeeded',
          });
          return;
        }

        if (pathname === '/api/redmist/snapshot') {
          const eventId = url.searchParams.get('eventId');
          const payload = await redmist.loadSnapshot(eventId);
          sendJson(res, 200, payload);
          return;
        }

        sendJson(res, 404, { error: 'Not found' });
        return;
      }

      if (pathname.startsWith('/api/')) {
        sendJson(res, 404, { error: 'Not found' });
        return;
      }

      // Static asset serving from web/
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Method not allowed');
        return;
      }

      let relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      try {
        relPath = decodeURIComponent(relPath);
      } catch {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Bad request');
        return;
      }

      const fullPath = path.resolve(webDir, relPath);
      if (!fullPath.startsWith(webDir + path.sep)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }

      let stat;
      try {
        stat = await fsp.stat(fullPath);
      } catch {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }

      if (!stat.isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }

      const ext = path.extname(fullPath).toLowerCase();
      const isImmutableMedia = ['.png', '.webp', '.svg', '.ico'].includes(ext);
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Content-Length': stat.size,
        'Cache-Control': isImmutableMedia ? 'public, max-age=86400' : 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'SAMEORIGIN',
        'Referrer-Policy': 'same-origin',
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      fs.createReadStream(fullPath).pipe(res);
    } catch (err) {
      if (err instanceof ApiError) {
        sendJson(res, err.status, { error: err.message });
        return;
      }
      console.error('[pitwall] Request error:', err);
      sendJson(res, 502, {
        error: 'Could not read or decode Red Mist response. Retry and verify API availability.',
      });
    }
  });
}

// Start server when executed directly (`node server/index.mjs`)
const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  const host = process.env.HOST || '0.0.0.0';
  const port = Number(process.env.PORT || 8080);
  const server = createPitwallServer();
  server.listen(port, host, () => {
    console.log(
      `[pitwall] Listening on http://${host}:${port} ` +
        `(RedMist=${process.env.REDMIST_CLIENT_SECRET ? 'configured' : 'NOT SET'}, ` +
        `sharedState=${process.env.PITWALL_SHARED_STATE !== 'false'})`,
    );
  });
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => {
      server.close(() => process.exit(0));
    });
  }
}

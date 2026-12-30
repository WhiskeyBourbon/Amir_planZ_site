import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fsp from 'node:fs/promises';
import { createPitwallServer } from './index.mjs';

async function startTestServer(opts = {}) {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'pitwall-test-'));
  const server = createPitwallServer({ dataDir: tmpDir, ...opts });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const close = async () => {
    await new Promise((resolve) => server.close(resolve));
    await fsp.rm(tmpDir, { recursive: true, force: true });
  };
  return { baseUrl, tmpDir, close };
}

test('healthz, config, static assets, and path traversal guard', async () => {
  const { baseUrl, close } = await startTestServer({
    grafanaUrl: 'https://grafana.whiskeybourbon.me',
    clientSecret: '',
  });
  try {
    let r = await fetch(`${baseUrl}/healthz`);
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), {
      ok: true,
      redmistConfigured: false,
      sharedState: true,
      lapTimerEnabled: false,
    });

    r = await fetch(`${baseUrl}/api/config`);
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), {
      selfHosted: true,
      grafanaUrl: 'https://grafana.whiskeybourbon.me',
      sharedState: true,
      lapTimerEnabled: false,
    });

    r = await fetch(`${baseUrl}/api/laptimer/status`);
    assert.equal(r.status, 503);

    r = await fetch(`${baseUrl}/`);
    assert.equal(r.status, 200);
    assert.ok((await r.text()).includes('PLAN Z'));

    // Ensure directory traversal outside web/ is rejected
    r = await fetch(`${baseUrl}/..%2Fpackage.json`);
    assert.equal(r.status, 403);
  } finally {
    await close();
  }
});

test('shared crew state persists to disk and rejects stale overwrites', async () => {
  const { baseUrl, close } = await startTestServer();
  try {
    let r = await fetch(`${baseUrl}/api/state`);
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { updatedAt: 0, store: null });

    const ts1 = Date.now() + 1000;
    r = await fetch(`${baseUrl}/api/state`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ updatedAt: ts1, store: { rules: 'Lucky Dog', roster: ['Jon'] } }),
    });
    assert.equal(r.status, 200);
    const saved = await r.json();
    assert.equal(saved.conflict, false);
    assert.equal(saved.store.rules, 'Lucky Dog');

    // Stale write must return 409 with latest state
    r = await fetch(`${baseUrl}/api/state`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ updatedAt: ts1 - 5000, store: { rules: 'ChampCar' } }),
    });
    assert.equal(r.status, 409);
    const conflict = await r.json();
    assert.equal(conflict.conflict, true);
    assert.equal(conflict.store.rules, 'Lucky Dog');

    // Confirm latest state on GET
    r = await fetch(`${baseUrl}/api/state`);
    assert.equal(r.status, 200);
    assert.deepEqual((await r.json()).store, { rules: 'Lucky Dog', roster: ['Jon'] });
  } finally {
    await close();
  }
});

test('optional HTTP Basic Auth protects routes while keeping /healthz open', async () => {
  const { baseUrl, close } = await startTestServer({
    basicAuthUser: 'crew',
    basicAuthPass: 'planz-secret',
  });
  try {
    // Healthcheck stays open for Docker HEALTHCHECK
    let r = await fetch(`${baseUrl}/healthz`);
    assert.equal(r.status, 200);

    // Unauthenticated API & static routes return 401
    r = await fetch(`${baseUrl}/api/redmist/status`);
    assert.equal(r.status, 401);
    r = await fetch(`${baseUrl}/`);
    assert.equal(r.status, 401);

    // Valid Basic Auth succeeds
    const auth = 'Basic ' + Buffer.from('crew:planz-secret').toString('base64');
    r = await fetch(`${baseUrl}/api/redmist/status`, { headers: { Authorization: auth } });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), {
      configured: false,
      clientId: 'api-planz',
      setupAvailable: false,
      managed: true,
    });
  } finally {
    await close();
  }
});

test('RedMist proxy authenticates server-side without leaking secrets or tokens', async () => {
  const mockFetch = async (url, opts) => {
    if (String(url).includes('openid-connect')) {
      assert.equal(opts.body.get('client_id'), 'api-planz');
      assert.equal(opts.body.get('client_secret'), 'super-secret-value');
      return Response.json({ access_token: 'ephemeral-token', expires_in: 300 });
    }
    assert.equal(opts.headers.Authorization, 'Bearer ephemeral-token');
    if (String(url).includes('LoadLiveEvents')) {
      return Response.json([{ eid: 582, en: 'COTA Endurance', on: 'Lucky Dog', t: 'COTA' }]);
    }
    if (String(url).includes('GetCurrentSessionStateJson')) {
      return Response.json({
        eventId: 582,
        sessionId: 23,
        eventName: 'COTA Endurance',
        sessionName: 'Race',
        isLive: true,
        lastUpdated: new Date().toISOString(),
        currentFlag: 1,
        timeToGo: '04:00:00',
        eventEntries: [{ no: '310', nm: 'Driver', t: 'Plan Z', c: 'A' }],
        carPositions: [{ n: '310', class: 'A', ovp: 5, clp: 2, llp: 18, ltm: '00:02:34.123' }],
      });
    }
    throw new Error('Unexpected fetch URL: ' + url);
  };

  const { baseUrl, close } = await startTestServer({
    clientSecret: 'super-secret-value',
    fetchImpl: mockFetch,
  });
  try {
    let r = await fetch(`${baseUrl}/api/redmist/events`);
    assert.equal(r.status, 200);
    const ev = await r.json();
    assert.equal(ev.events[0].id, 582);

    r = await fetch(`${baseUrl}/api/redmist/snapshot?eventId=582`);
    assert.equal(r.status, 200);
    const raw = await r.text();
    assert.ok(!raw.includes('super-secret-value'));
    assert.ok(!raw.includes('ephemeral-token'));
    const snap = JSON.parse(raw);
    assert.equal(snap.session.cars[0].number, '310');
    assert.equal(snap.session.cars[0].overall, 5);
  } finally {
    await close();
  }
});

test('Lap Timer proxy forwards status, start, stop, and reset cleanly', async () => {
  const seen = [];
  const mockFetch = async (url, opts) => {
    seen.push({ url: String(url), method: opts.method, body: opts.body });
    if (String(url).endsWith('/status')) {
      return Response.json({ running: true, mode: 'auto', activeTrack: 'cota', mqttConnected: true, cars: {} });
    }
    if (String(url).endsWith('/stop')) {
      return Response.json({ running: false, mode: 'auto', activeTrack: 'cota', mqttConnected: true, cars: {} });
    }
    if (String(url).endsWith('/start')) {
      return Response.json({ running: true, mode: 'fixed', activeTrack: 'cota', mqttConnected: true, cars: {} });
    }
    if (String(url).endsWith('/reset')) {
      return Response.json({ running: true, mode: 'fixed', activeTrack: 'cota', mqttConnected: true, cars: {} });
    }
    return new Response('not found', { status: 404 });
  };

  const { baseUrl, close } = await startTestServer({
    lapTimerUrl: 'http://race-lap-timer:8090',
    fetchImpl: mockFetch,
  });
  try {
    let r = await fetch(`${baseUrl}/api/config`);
    assert.equal((await r.json()).lapTimerEnabled, true);

    r = await fetch(`${baseUrl}/api/laptimer/status`);
    assert.equal(r.status, 200);
    assert.equal((await r.json()).activeTrack, 'cota');

    r = await fetch(`${baseUrl}/api/laptimer/stop`, { method: 'POST', body: '{}' });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).running, false);

    r = await fetch(`${baseUrl}/api/laptimer/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ track: 'cota' }),
    });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).mode, 'fixed');

    r = await fetch(`${baseUrl}/api/laptimer/reset`, { method: 'POST', body: '{}' });
    assert.equal(r.status, 200);

    // Reject unknown action
    r = await fetch(`${baseUrl}/api/laptimer/reboot`, { method: 'POST', body: '{}' });
    assert.equal(r.status, 404);
    assert.equal(seen.length, 4);
  } finally {
    await close();
  }
});

'use strict';

const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { createHash, randomBytes } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { test } = require('node:test');
const { promisify } = require('node:util');
const { createInviteAuthServer } = require('../tools/invite-auth-server.cjs');

const run = promisify(execFile);
const MINUTE = 60e3;
const DAY = 24 * 60 * MINUTE;

function request(address, route, { method = 'GET', body, headers = {} } = {}) {
  const data = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request({
      ...(typeof address === 'string' ? { socketPath: address } : { host: address.address, port: address.port }),
      path: route, method, agent: false,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), ...headers } : headers,
    }, res => {
      res.setEncoding('utf8');
      let text = '';
      res.on('data', chunk => { text += chunk; });
      res.once('error', reject);
      res.once('end', () => resolve({
        status: res.statusCode, headers: res.headers, text,
        json() { return JSON.parse(text); },
      }));
    });
    req.once('error', reject);
    req.end(data);
  });
}

async function fixture(t, options = {}) {
  const scratch = path.join(__dirname, '..', '.test-work', `auth-${randomBytes(5).toString('hex')}`);
  fs.mkdirSync(scratch, { recursive: true, mode: 0o700 });
  const adminSocket = path.join(scratch, 'admin.sock');
  const stateFile = path.join(scratch, 'state.json');
  let time = Date.UTC(2026, 9, 1, 12);
  let sidecar, addresses;
  t.after(async () => {
    try { await sidecar?.close(); } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
  });
  async function start() {
    sidecar = createInviteAuthServer({
      stateFile, adminSocket, host: '127.0.0.1', port: 0, cookieSecure: false, fallbackAuthUrl: '',
      cookieName: '_cbeams_invite', cookiePath: '/cbeams',
      publicBase: 'https://roadtripplanner-rstory.westus3.cloudapp.azure.com/cbeams',
      now: () => time, ...options,
    });
    addresses = await sidecar.listen();
  }
  await start();
  const admin = (route, options) => request(addresses.admin, route, options);
  const pub = (route, options) => request(addresses.public, route, options);
  return {
    admin, pub, adminSocket, stateFile,
    adminAddress: addresses.admin,
    state: () => JSON.parse(fs.readFileSync(stateFile, 'utf8')),
    now: () => time,
    advance(ms) { time += ms; },
    async restart() { await sidecar.close(); await start(); },
    async create(label, options) {
      const response = await admin('/invites', { method: 'POST', body: { label, ...options } });
      assert.equal(response.status, 201, response.text);
      return response.json();
    },
    redeem: (invite, options) => pub(new URL(invite.url).pathname, { method: 'POST', ...options }),
    cli: (...args) => run(process.execPath, [path.join(__dirname, '../tools/cbeams-invite.cjs'), ...args], {
      env: { ...process.env, INVITE_AUTH_ADMIN_SOCKET: adminSocket },
    }),
  };
}

function cookieFrom(response) {
  assert.equal(response.status, 303, response.text);
  return response.headers['set-cookie'][0].split(';', 1)[0];
}

test('CLI issues one-time links; state and status never expose raw tokens', async t => {
  const f = await fixture(t);
  assert.equal(fs.statSync(f.adminSocket).mode & 0o777, 0o660);
  assert.equal(fs.statSync(f.stateFile).mode & 0o777, 0o600);
  const { stdout } = await f.cli('create', 'Friend', '--ttl-hours', '12', '--session-days', '2', '--note', 'From CIC');
  const url = new URL(stdout.split('\n')[1]);
  assert.equal(url.origin, 'https://roadtripplanner-rstory.westus3.cloudapp.azure.com');
  assert.match(url.pathname, /^\/cbeams\/invite\/[A-Za-z0-9_-]{43}$/);
  const token = url.pathname.split('/').at(-1);
  const stored = fs.readFileSync(f.stateFile, 'utf8');
  assert.ok(!stored.includes(token));
  const { version, cookieSecret, invites: [record] } = JSON.parse(stored);
  assert.equal(version, 1);
  assert.match(cookieSecret, /^[a-f0-9]{64}$/);
  assert.equal(record.tokenHash, createHash('sha256').update(token).digest('hex'));
  assert.equal(record.sessionDays, 2);
  assert.equal(record.expiresAt, f.now() + DAY / 2);
  assert.match(stdout, new RegExp(`Invite ID: ${record.id}`));
  assert.match(stdout, /Expires:/);

  const response = await f.admin('/status');
  assert.equal(response.status, 200);
  assert.ok(!response.text.includes(record.tokenHash));
  assert.ok(!response.text.includes(token));
  assert.ok(!response.text.includes(cookieSecret));
  assert.deepEqual(response.json(), {
    invites: [{
      id: record.id, label: 'Friend', note: 'From CIC', sessionDays: 2, createdAt: f.now(),
      expiresAt: record.expiresAt, usedAt: null, usedSessionId: null, revokedAt: null, status: 'active',
    }],
    sessions: [],
  });
  cookieFrom(await f.redeem({ url }));
  const listed = (await f.cli('list')).stdout;
  assert.match(listed, /Active sessions:/);
  assert.match(listed, /Friend/);
  assert.match(listed, /used/);
  assert.ok(!listed.includes(token));
  assert.match((await f.cli('revoke', 'friend')).stdout, /Revoked 1 invite\(s\) and 1 session\(s\)/);
});

test('preview GETs never consume a link; concurrent POSTs only redeem it once', async t => {
  const f = await fixture(t, { cookieSecure: true });
  const invite = await f.create(`Friend <script>'&"`);
  const route = new URL(invite.url).pathname;
  for (const userAgent of ['iMessage preview', 'Slackbot-LinkExpanding']) {
    const preview = await f.pub(route, { headers: { 'User-Agent': userAgent } });
    assert.equal(preview.status, 200);
    assert.equal(preview.headers['cache-control'], 'no-store');
    assert.equal(preview.headers['referrer-policy'], 'no-referrer');
    assert.equal(preview.headers['x-robots-tag'], 'noindex, nofollow');
    assert.equal(preview.headers['x-frame-options'], 'DENY');
    assert.equal(preview.headers['content-security-policy'],
      "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'");
    assert.match(preview.text, /Friend &lt;script&gt;&#39;&amp;&quot;/);
    assert.match(preview.text, /Link expires /);
    assert.match(preview.text, /<form method="POST" action=""><button type="submit">Enter Cbeams/);
    assert.ok(!preview.headers['set-cookie']);
  }
  assert.equal(f.state().invites[0].usedAt, null);
  const results = await Promise.all([
    f.redeem(invite), f.pub(route.replace('/cbeams', ''), { method: 'POST' }),
  ]);
  assert.deepEqual(results.map(result => result.status).sort(), [303, 403]);
  const success = results.find(result => result.status === 303);
  assert.equal(success.headers.location, '/cbeams/');
  assert.match(success.headers['set-cookie'][0],
    /^_cbeams_invite=[A-Za-z0-9_-]{32}\.[a-f0-9]{64}; Path=\/cbeams; HttpOnly; SameSite=Lax; Max-Age=2592000; Secure$/);
  const state = f.state();
  assert.equal(state.invites[0].usedAt, f.now());
  assert.equal(state.invites[0].usedSessionId, state.sessions[0].id);
  assert.equal(state.sessions.length, 1);
  for (const method of ['GET', 'POST']) {
    const used = await f.pub(route, { method });
    assert.equal(used.status, 403);
    assert.match(used.text, /This sign-in link has already been used or expired./);
  }
});

test('invite auth takes precedence, throttles last-seen saves, and forwards OAuth context', async t => {
  const calls = [];
  const upstream = http.createServer((req, res) => {
    calls.push({ method: req.method, path: req.url, headers: req.headers });
    res.writeHead(req.headers.cookie === '_oauth2=ok' ? 200 : 401).end();
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  t.after(() => upstream.listening && new Promise(resolve => upstream.close(resolve)));
  const f = await fixture(t, { fallbackAuthUrl: `http://127.0.0.1:${upstream.address().port}/cbeams/oauth2/auth` });
  const cookie = cookieFrom(await f.redeem(await f.create('Friend')));
  const authorized = await f.pub('/auth', { headers: { Cookie: cookie } });
  assert.equal(authorized.status, 200);
  assert.equal(authorized.headers['x-auth-invite-user'], 'Friend');
  assert.equal(authorized.headers['cache-control'], 'no-store');
  assert.deepEqual(calls, []);
  const created = f.now();
  f.advance(4 * MINUTE);
  await f.pub('/auth', { headers: { Cookie: cookie } });
  assert.equal(f.state().sessions[0].lastSeenAt, created);
  f.advance(MINUTE);
  await f.pub('/auth', { headers: { Cookie: cookie } });
  assert.equal(f.state().sessions[0].lastSeenAt, f.now());

  const tampered = `${cookie.slice(0, -1)}${cookie.endsWith('0') ? '1' : '0'}`;
  assert.equal((await f.pub('/auth', { headers: { Cookie: tampered } })).status, 401);
  assert.equal((await f.pub('/auth')).status, 401);
  const headers = {
    cookie: '_oauth2=ok', 'x-forwarded-uri': '/cbeams/?x=1', 'x-forwarded-proto': 'https',
    'x-forwarded-host': 'public.example', 'x-real-ip': '192.0.2.1', host: 'public.example',
  };
  assert.equal((await f.pub('/auth', { headers })).status, 202);
  const last = calls.at(-1);
  assert.equal(last.method, 'GET');
  assert.equal(last.path, '/cbeams/oauth2/auth');
  for (const [key, value] of Object.entries(headers)) assert.equal(last.headers[key], value);
  await new Promise(resolve => upstream.close(resolve));
  assert.equal((await f.pub('/auth')).status, 502);
  assert.equal((await f.pub('/auth', { headers: { Cookie: cookie } })).status, 200);
});

test('OAuth fallback preserves other statuses and times out if the upstream hangs', { timeout: 10000 }, async t => {
  const upstream = http.createServer((req, res) => {
    if (req.headers.cookie !== 'hang') res.writeHead(403).end();
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => upstream.close(resolve)));
  const f = await fixture(t, { fallbackAuthUrl: `http://127.0.0.1:${upstream.address().port}/auth` });
  assert.equal((await f.pub('/auth')).status, 403);
  assert.equal((await f.pub('/auth', { headers: { Cookie: 'hang' } })).status, 502);
});

test('restart preserves sessions and consumption; logout revokes and clears the signed cookie', async t => {
  const f = await fixture(t);
  const invite = await f.create('Friend');
  const response = await f.redeem(invite);
  assert.ok(!response.headers['set-cookie'][0].includes('Secure'));
  const cookie = cookieFrom(response);
  await f.restart();
  assert.equal((await f.pub('/auth', { headers: { Cookie: cookie } })).status, 200);
  assert.equal((await f.redeem(invite)).status, 403);
  const logout = await f.pub('/invite/logout', { method: 'POST', headers: { Cookie: cookie } });
  assert.equal(logout.status, 200);
  assert.match(logout.headers['set-cookie'][0], /^_cbeams_invite=; Path=\/cbeams; HttpOnly; SameSite=Lax; Max-Age=0$/);
  assert.equal((await f.pub('/auth', { headers: { Cookie: cookie } })).status, 401);
  await f.restart();
  assert.equal((await f.pub('/auth', { headers: { Cookie: cookie } })).status, 401);
});

test('revocation by label or unique ID affects matching records only', async t => {
  const f = await fixture(t);
  const first = await f.create('First');
  const pending = await f.create('FIRST');
  const second = await f.create('Second');
  const third = await f.create('Third');
  const firstCookie = cookieFrom(await f.redeem(first));
  const secondCookie = cookieFrom(await f.redeem(second));
  const thirdCookie = cookieFrom(await f.redeem(third));
  const auth = async cookie => (await f.pub('/auth', { headers: { Cookie: cookie } })).status;
  const revoke = (target) => f.admin('/revoke', { method: 'POST', body: { target } });
  assert.deepEqual((await revoke('first')).json(), { revokedInvites: 2, revokedSessions: 1 });
  assert.equal(await auth(firstCookie), 401);
  assert.equal((await f.redeem(pending)).status, 403);
  assert.equal(await auth(secondCookie), 200);
  assert.equal((await revoke(second.id.slice(0, 5))).status, 404);
  assert.deepEqual((await revoke(second.id.slice(0, 12))).json(), { revokedInvites: 1, revokedSessions: 1 });
  assert.equal(await auth(secondCookie), 401);
  assert.equal(await auth(thirdCookie), 200);
  const thirdSession = f.state().sessions.find(row => row.inviteId === third.id);
  assert.deepEqual((await revoke(thirdSession.id)).json(), { revokedInvites: 0, revokedSessions: 1 });
  assert.equal(await auth(thirdCookie), 401);
  assert.deepEqual((await revoke(first.id)).json(), { revokedInvites: 0, revokedSessions: 0 });
});

test('invite and session expiry are enforced at their exact deadlines', async t => {
  const f = await fixture(t);
  const invite = await f.create('Short link', { ttlHours: 1 });
  const sessionInvite = await f.create('Short session', { sessionDays: 1 });
  const cookie = cookieFrom(await f.redeem(sessionInvite));
  f.advance(60 * MINUTE);
  const route = new URL(invite.url).pathname;
  assert.equal((await f.pub(route)).status, 403);
  assert.equal((await f.redeem(invite)).status, 403);
  assert.equal((await f.pub('/auth', { headers: { Cookie: cookie } })).status, 200);
  f.advance(DAY - 60 * MINUTE);
  assert.equal((await f.pub('/auth', { headers: { Cookie: cookie } })).status, 401);
  const status = (await f.admin('/status')).json();
  assert.equal(status.invites[0].status, 'expired');
  assert.equal(status.invites[1].status, 'used');
  assert.equal(status.sessions[0].status, 'expired');
});

test('a failed state save publishes no cookie or consumption', async t => {
  const f = await fixture(t);
  const invite = await f.create('Friend');
  const backup = `${f.stateFile}.backup`;
  fs.renameSync(f.stateFile, backup);
  fs.mkdirSync(f.stateFile);
  try {
    const failed = await f.redeem(invite);
    assert.equal(failed.status, 500);
    assert.equal(failed.headers['set-cookie'], undefined);
    assert.equal((await f.admin('/status')).json().invites[0].status, 'active');
  } finally {
    fs.rmdirSync(f.stateFile);
    fs.renameSync(backup, f.stateFile);
  }
  cookieFrom(await f.redeem(invite));
});

test('invite rate limit applies to GET and POST but not to a different client IP', async t => {
  const f = await fixture(t);
  const invite = await f.create('Friend');
  const route = new URL(invite.url).pathname;
  const headers = { 'X-Real-IP': '192.0.2.1' };
  for (let i = 0; i < 30; i++) assert.equal((await f.pub(route, { headers })).status, 200);
  assert.equal((await f.redeem(invite, { headers })).status, 429);
  assert.equal((await f.pub(route, { headers: { 'X-Real-IP': '192.0.2.2' } })).status, 200);
  f.advance(MINUTE);
  cookieFrom(await f.redeem(invite, { headers }));
});

test('public listener never serves the admin API, including in loopback admin mode', async t => {
  const f = await fixture(t, { adminSocket: '', adminPort: 0 });
  assert.equal(f.adminAddress.address, '127.0.0.1');
  assert.deepEqual((await f.pub('/healthz')).json(), { ok: true });
  for (const [route, method] of [['/invites', 'POST'], ['/status', 'GET'], ['/revoke', 'POST']]) {
    assert.equal((await f.pub(route, { method })).status, 404);
  }
  assert.equal((await f.pub('/auth')).status, 401);
  assert.equal((await f.admin('/auth')).status, 404);
  assert.equal((await f.admin('/status', { headers: { Host: 'untrusted.example' } })).status, 403);
  const created = await f.create('Friend');
  assert.equal(typeof created.id, 'string');
  assert.equal((await f.admin('/invites', { method: 'POST', body: { label: 'bad\nheader' } })).status, 400);
  await assert.rejects(f.cli('create', 'Friend', '--ttl-hours', 'nope'), { code: 1, stderr: /must be a positive number/ });
  await assert.rejects(f.cli('list'), { code: 1, stderr: /Cannot reach invite auth/ });
});

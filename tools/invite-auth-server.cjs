'use strict';

const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const { URL } = require('node:url');

const HOUR = 3600e3;
const DAY = 24 * HOUR;
const MINUTE = 60e3;
const HEX_256 = /^[a-f0-9]{64}$/;
const SESSION_ID = /^[A-Za-z0-9_-]{32}$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const INVITE_HEADERS = {
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'",
};

function send(res, status, body = '', headers = {}) {
  res.writeHead(status, { 'Cache-Control': 'no-store', ...headers });
  res.end(body);
}

function sendJson(res, status, value) {
  send(res, status, JSON.stringify(value), { 'Content-Type': 'application/json' });
}

function escapeHtml(text) {
  return text.replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
}

function invitePage(res, status, content) {
  send(res, status, `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Cbeams · Friend Sign-In</title>
<style>
body{background:#071019;color:#d9f3ff;font:1rem/1.5 system-ui,sans-serif;margin:12vh auto;padding:0 1.5rem;max-width:28rem}
h1{color:#69ddf6;font-weight:600;line-height:1.2}
button{background:#102839;color:#d9f3ff;border:1px solid #69ddf6;border-radius:4px;padding:.65rem 1rem;font:inherit;cursor:pointer}
button:focus-visible{outline:2px solid #d9f3ff;outline-offset:3px}
</style></head><body><main><h1>Cbeams · Friend Sign-In</h1>${content}</main></body></html>`,
  { ...INVITE_HEADERS, 'Content-Type': 'text/html; charset=utf-8' });
}

function saveState(file, state) {
  const pending = `${file}.${crypto.randomBytes(8).toString('hex')}.new`;
  try {
    fs.writeFileSync(pending, JSON.stringify(state), { flag: 'wx', mode: 0o600, flush: true });
    fs.renameSync(pending, file);
  } catch (error) {
    if (error.code !== 'EEXIST') {
      try { fs.unlinkSync(pending); } catch { /* Preserve the original error. */ }
    }
    throw error;
  }
}

function loadState(file) {
  let state;
  try {
    state = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    state = { version: 1, invites: [], sessions: [] };
  }
  if (state?.version !== 1 || !Array.isArray(state.invites) || !Array.isArray(state.sessions)) {
    throw new Error('Unsupported or invalid invite auth state');
  }
  if (!Object.hasOwn(state, 'cookieSecret')) {
    state.cookieSecret = crypto.randomBytes(32).toString('hex');
    saveState(file, state);
  } else if (typeof state.cookieSecret !== 'string' || !HEX_256.test(state.cookieSecret)) {
    throw new Error('Invalid invite auth cookie secret');
  }
  return state;
}

function parsePort(value, name) {
  if (!/^\d+$/.test(value) || Number(value) > 65535) throw new Error(`Invalid ${name}`);
  return Number(value);
}

function readConfig(options) {
  const { env } = process;
  const publicBase = new URL(options.publicBase ?? env.INVITE_AUTH_PUBLIC_BASE ??
    'https://roadtripplanner-rstory.westus3.cloudapp.azure.com/cbeams');
  if (!['http:', 'https:'].includes(publicBase.protocol) ||
      publicBase.username || publicBase.password || publicBase.search || publicBase.hash) {
    throw new Error('Invalid public base URL');
  }
  const fallback = options.fallbackAuthUrl ?? env.INVITE_AUTH_FALLBACK_AUTH_URL ??
    'http://127.0.0.1:4181/cbeams/oauth2/auth';
  const fallbackAuthUrl = fallback ? new URL(fallback) : null;
  if (fallbackAuthUrl && fallbackAuthUrl.protocol !== 'http:') {
    throw new Error('Fallback auth URL must use HTTP');
  }
  const cookieName = options.cookieName ?? env.INVITE_AUTH_COOKIE_NAME ?? '_cbeams_invite';
  const cookiePath = options.cookiePath ?? env.INVITE_AUTH_COOKIE_PATH ?? '/cbeams';
  if (!/^[\w.-]+$/.test(cookieName) || !/^\/(?:[\w.-]+\/)*[\w.-]*$/.test(cookiePath) ||
      cookiePath.split('/').some(part => part === '.' || part === '..')) {
    throw new Error('Invalid invite cookie name or path');
  }
  const cookieSecure = options.cookieSecure ?? env.INVITE_AUTH_COOKIE_SECURE ?? '1';
  return {
    host: options.host ?? env.INVITE_AUTH_HOST ?? '127.0.0.1',
    port: parsePort(options.port ?? env.INVITE_AUTH_PORT ?? 4182, 'public port'),
    adminSocket: options.adminSocket ?? env.INVITE_AUTH_ADMIN_SOCKET ?? '',
    adminPort: parsePort(options.adminPort ?? env.INVITE_AUTH_ADMIN_PORT ?? 4183, 'admin port'),
    stateFile: options.stateFile ?? env.INVITE_AUTH_STATE_FILE ?? '/var/lib/cbeams-auth/state.json',
    publicBase: publicBase.href.replace(/\/$/, ''),
    publicPrefix: publicBase.pathname.replace(/\/$/, ''),
    cookieName, cookiePath,
    cookieSecure: cookieSecure !== '0' && cookieSecure !== false,
    fallbackAuthUrl,
  };
}

function active(record, at) {
  return record.revokedAt === null && at < record.expiresAt;
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function fallbackStatus(url, req, res) {
  const headers = {};
  for (const name of ['cookie', 'x-forwarded-uri', 'x-forwarded-proto',
    'x-forwarded-host', 'x-real-ip', 'host']) {
    if (req.headers[name] !== undefined) headers[name] = req.headers[name];
  }
  const finish = status => {
    if (!res.headersSent && !res.destroyed) send(res, status);
  };
  const upstream = http.get(url, { headers, agent: false }, reply => {
    const status = reply.statusCode;
    finish(status === 200 || status === 202 ? 202 : status >= 200 && status <= 599 ? status : 502);
    reply.destroy();
  });
  const timer = setTimeout(() => upstream.destroy(new Error('Fallback auth timeout')), 5000);
  upstream.once('error', () => finish(502));
  upstream.once('close', () => {
    clearTimeout(timer);
    finish(502);
  });
  res.once('close', () => upstream.destroy());
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    if (req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
      req.resume();
      reject(new HttpError(415, 'Expected application/json'));
      return;
    }
    let size = 0;
    const chunks = [];
    req.on('error', reject);
    req.on('data', chunk => {
      size += chunk.length;
      if (size > 8192) reject(new HttpError(413, 'Request body is too large'));
      else chunks.push(chunk);
    });
    req.on('end', () => {
      if (size > 8192) return;
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
        resolve(value);
      } catch {
        reject(new HttpError(400, 'Expected a JSON object'));
      }
    });
  });
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function createInviteAuthServer(options = {}) {
  const config = readConfig(options);
  const now = options.now ?? Date.now;
  let state = loadState(config.stateFile);
  const secret = Buffer.from(state.cookieSecret, 'hex');
  const rateLimits = new Map();
  let nextRateSweep = 0;

  function commit(changes) {
    const next = { ...state, ...changes };
    saveState(config.stateFile, next);
    state = next;
  }

  function signature(id) {
    return crypto.createHmac('sha256', secret).update(id).digest('hex');
  }

  function getSession(req, at) {
    const prefix = `${config.cookieName}=`;
    const cookie = (req.headers.cookie ?? '').split(';').map(part => part.trim())
      .find(part => part.startsWith(prefix));
    if (!cookie) return;
    const [id, mac, extra] = cookie.slice(prefix.length).split('.');
    if (extra !== undefined || !SESSION_ID.test(id) || !mac || !HEX_256.test(mac) ||
        !crypto.timingSafeEqual(Buffer.from(mac, 'hex'), Buffer.from(signature(id), 'hex'))) return;
    return state.sessions.find(session => session.id === id && active(session, at));
  }

  function cookie(value, seconds) {
    return `${config.cookieName}=${value}; Path=${config.cookiePath}; HttpOnly; SameSite=Lax; Max-Age=${seconds}` +
      (config.cookieSecure ? '; Secure' : '');
  }

  function limited(req, at) {
    if (at >= nextRateSweep) {
      for (const [ip, limit] of rateLimits) if (at >= limit.until) rateLimits.delete(ip);
      nextRateSweep = at + MINUTE;
    }
    const ip = req.headers['x-real-ip'] || req.socket.remoteAddress;
    let limit = rateLimits.get(ip);
    if (!limit || at >= limit.until) {
      limit = { count: 0, until: at + MINUTE };
      rateLimits.set(ip, limit);
    }
    return ++limit.count > 30;
  }

  function publicRequest(req, res) {
    req.resume();
    const path = req.url.split('?', 1)[0];
    if (req.method === 'GET' && path === '/healthz') return sendJson(res, 200, { ok: true });
    const at = now();
    if (req.method === 'GET' && path === '/auth') {
      const session = getSession(req, at);
      if (!session) return config.fallbackAuthUrl ?
        fallbackStatus(config.fallbackAuthUrl, req, res) : send(res, 401);
      if (at - session.lastSeenAt >= 5 * MINUTE) {
        session.lastSeenAt = at;
        try { saveState(config.stateFile, state); } catch {
          // A telemetry write cannot invalidate an otherwise valid login.
        }
      }
      const label = /^[\x20-\x7e]*$/.test(session.label) ? session.label : encodeURIComponent(session.label);
      return send(res, 200, '', { 'X-Auth-Invite-User': label });
    }

    const prefix = ['', '/cbeams', config.publicPrefix].find(base => path.startsWith(`${base}/invite/`));
    if (prefix === undefined || !['GET', 'POST'].includes(req.method)) return send(res, 404);
    const token = path.slice(prefix.length + '/invite/'.length);
    if (req.method === 'POST' && token === 'logout') {
      const session = getSession(req, at);
      if (session) commit({ sessions: state.sessions.map(row =>
        row === session ? { ...row, revokedAt: at } : row) });
      return send(res, 200, '', { ...INVITE_HEADERS, 'Set-Cookie': cookie('', 0) });
    }
    if (limited(req, at)) return send(res, 429, 'Too many requests', INVITE_HEADERS);
    const tokenHash = TOKEN.test(token) && hashToken(token);
    const invite = tokenHash && state.invites.find(row =>
      row.tokenHash === tokenHash && row.usedAt === null && active(row, at));
    if (!invite) return invitePage(res, 403, '<p>This sign-in link has already been used or expired.</p>');
    if (req.method === 'GET') return invitePage(res, 200, `<p>Invited as <strong>${escapeHtml(invite.label)}</strong>.</p>
<p>Link expires <time datetime="${new Date(invite.expiresAt).toISOString()}">${new Date(invite.expiresAt).toUTCString()}</time>.</p>
<form method="POST" action=""><button type="submit">Enter Cbeams</button></form>`);

    const session = {
      id: crypto.randomBytes(24).toString('base64url'),
      label: invite.label, note: invite.note, inviteId: invite.id,
      createdAt: at, expiresAt: at + Math.floor(invite.sessionDays * DAY), lastSeenAt: at, revokedAt: null,
    };
    commit({
      invites: state.invites.map(row => row === invite ? { ...row, usedAt: at, usedSessionId: session.id } : row),
      sessions: [...state.sessions, session],
    });
    return send(res, 303, '', {
      ...INVITE_HEADERS,
      'Set-Cookie': cookie(`${session.id}.${signature(session.id)}`, Math.floor((session.expiresAt - at) / 1000)),
      Location: `${config.cookiePath.replace(/\/$/, '')}/`,
    });
  }

  function createInvite({ label, ttlHours = 72, sessionDays = 30, note = '' }, at) {
    if (typeof label !== 'string' || !label.trim() || label.length > 128 ||
        /[\u0000-\u001f\u007f-\u009f]/.test(label) || !label.isWellFormed()) {
      throw new HttpError(400, 'Label must be 1–128 printable characters');
    }
    if (typeof note !== 'string' || note.length > 1024) throw new HttpError(400, 'Note must be at most 1024 characters');
    const expiresAt = Number.isFinite(ttlHours) ? at + Math.floor(ttlHours * HOUR) : NaN;
    if (!(expiresAt > at) || expiresAt > 8.64e15) {
      throw new HttpError(400, 'ttlHours must be a positive number with a valid expiry');
    }
    const sessionMs = Number.isFinite(sessionDays) ? Math.floor(sessionDays * DAY) : NaN;
    if (!(sessionMs >= 1000 && expiresAt + sessionMs <= 8.64e15)) {
      throw new HttpError(400, 'sessionDays must give a session of at least one second with a valid expiry');
    }
    const token = crypto.randomBytes(32).toString('base64url');
    const id = crypto.randomBytes(12).toString('hex');
    label = label.trim();
    commit({ invites: [...state.invites, {
      id, label, note, tokenHash: hashToken(token), createdAt: at, expiresAt, sessionDays,
      usedAt: null, usedSessionId: null, revokedAt: null,
    }] });
    return { id, label, note, url: `${config.publicBase}/invite/${token}`, expiresAt, sessionDays };
  }

  function revoke(target, at) {
    if (typeof target !== 'string' || !target.trim()) throw new HttpError(400, 'A label or ID is required');
    target = target.trim();
    const records = [...state.invites, ...state.sessions];
    const exact = records.find(row => row.id === target);
    let matches = exact ? [exact] : records.filter(row => row.label.toLowerCase() === target.toLowerCase());
    if (!matches.length && target.length >= 6) {
      matches = records.filter(row => row.id.startsWith(target));
      if (matches.length > 1) throw new HttpError(409, 'Ambiguous ID prefix; use a full ID');
    }
    if (!matches.length) throw new HttpError(404, 'No matching invite or session');
    const ids = new Set(matches.map(row => row.id));
    let revokedInvites = 0;
    let revokedSessions = 0;
    const invites = state.invites.map(row => {
      if (!ids.has(row.id) || row.revokedAt !== null) return row;
      revokedInvites++;
      return { ...row, revokedAt: at };
    });
    const sessions = state.sessions.map(row => {
      if ((!ids.has(row.id) && !ids.has(row.inviteId)) || row.revokedAt !== null) return row;
      revokedSessions++;
      return { ...row, revokedAt: at };
    });
    if (revokedInvites || revokedSessions) commit({ invites, sessions });
    return { revokedInvites, revokedSessions };
  }

  async function adminRequest(req, res) {
    if (!config.adminSocket && !/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(req.headers.host)) {
      req.resume();
      return send(res, 403);
    }
    const path = req.url.split('?', 1)[0];
    if (req.method === 'POST' && path === '/invites') {
      const body = await readJson(req);
      return sendJson(res, 201, createInvite(body, now()));
    }
    if (req.method === 'POST' && path === '/revoke') {
      const { target } = await readJson(req);
      return sendJson(res, 200, revoke(target, now()));
    }
    req.resume();
    if (req.method !== 'GET' || path !== '/status') return send(res, 404);
    const at = now();
    const status = row => row.revokedAt !== null ? 'revoked' :
      row.usedAt != null ? 'used' : at >= row.expiresAt ? 'expired' : 'active';
    return sendJson(res, 200, {
      invites: state.invites.map(({ tokenHash, ...row }) => ({ ...row, status: status(row) })),
      sessions: state.sessions.map(row => ({ ...row, status: status(row) })),
    });
  }

  const server = http.createServer((req, res) => {
    try { publicRequest(req, res); } catch (error) {
      console.error(`Invite auth request failed: ${error.code ?? 'internal error'}`);
      send(res, 500, 'Sign-in unavailable', INVITE_HEADERS);
    }
  });
  const adminServer = http.createServer((req, res) => {
    adminRequest(req, res).catch(error => {
      if (error instanceof HttpError) return sendJson(res, error.status, { error: error.message });
      console.error(`Invite auth admin request failed: ${error.code ?? 'internal error'}`);
      if (!res.destroyed) sendJson(res, 500, { error: 'Invite auth request failed' });
    });
  });

  function bind(listener, address) {
    return new Promise((resolve, reject) => {
      listener.once('error', reject);
      listener.listen(address, () => {
        listener.removeListener('error', reject);
        resolve(listener.address());
      });
    });
  }

  async function close() {
    await Promise.all([server, adminServer].filter(listener => listener.listening)
      .map(listener => new Promise((resolve, reject) =>
        listener.close(error => error ? reject(error) : resolve()))));
  }

  async function listen() {
    try {
      if (config.adminSocket) {
        try {
          if (fs.lstatSync(config.adminSocket).isSocket()) fs.unlinkSync(config.adminSocket);
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
      }
      const admin = await bind(adminServer, config.adminSocket ?
        { path: config.adminSocket } : { port: config.adminPort, host: '127.0.0.1' });
      if (config.adminSocket) fs.chmodSync(config.adminSocket, 0o660);
      const publicAddress = await bind(server, { port: config.port, host: config.host });
      return { public: publicAddress, admin };
    } catch (error) {
      await close();
      throw error;
    }
  }

  return { listen, close, server, adminServer };
}

module.exports = { createInviteAuthServer };

if (require.main === module) {
  async function main() {
    const sidecar = createInviteAuthServer();
    const { public: address, admin } = await sidecar.listen();
    console.log(`Invite auth listening on ${address.address}:${address.port}; admin on ${
      typeof admin === 'string' ? admin : `${admin.address}:${admin.port}`}`);
    for (const signal of ['SIGINT', 'SIGTERM']) {
      process.once(signal, () => sidecar.close().catch(error => {
        console.error(error.message);
        process.exitCode = 1;
      }));
    }
  }
  main().catch(error => {
    console.error(`Invite auth failed to start: ${error.message}`);
    process.exitCode = 1;
  });
}

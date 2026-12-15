'use strict';

const http = require('node:http');

const USAGE = `Usage:
  node tools/cbeams-invite.cjs create <label> [--ttl-hours 72] [--session-days 30] [--note "..."]
  node tools/cbeams-invite.cjs list
  node tools/cbeams-invite.cjs revoke <label-or-id>`;

function parseArgs([command, value, ...flags]) {
  if (command === 'list' && value === undefined) return { command };
  if (!value?.trim() || value.startsWith('--')) throw new Error(USAGE);
  if (command === 'revoke' && !flags.length) return { command, body: { target: value } };
  if (command !== 'create') throw new Error(USAGE);

  const body = { label: value };
  const fields = new Map([['--ttl-hours', 'ttlHours'], ['--session-days', 'sessionDays'], ['--note', 'note']]);
  for (let i = 0; i < flags.length; i += 2) {
    const flag = flags[i];
    const field = fields.get(flag);
    const value = flags[i + 1];
    if (!field || value === undefined || value.startsWith('--') || Object.hasOwn(body, field)) {
      throw new Error(`Unknown, repeated, or missing-value option: ${flag}\n${USAGE}`);
    }
    if (field === 'note') {
      body[field] = value;
    } else {
      const number = Number(value);
      if (!Number.isFinite(number) || number <= 0) throw new Error(`${flag} must be a positive number`);
      body[field] = number;
    }
  }
  return { command, body };
}

function request(path, body) {
  const { INVITE_AUTH_ADMIN_SOCKET: configuredSocket, INVITE_AUTH_ADMIN_PORT: configuredPort } = process.env;
  const socketPath = configuredSocket ?? (configuredPort ? '' : '/run/cbeams-auth/admin.sock');
  const port = configuredPort ?? '4183';
  const address = socketPath || `127.0.0.1:${port}`;
  if (!socketPath && (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535)) {
    throw new Error('Invalid INVITE_AUTH_ADMIN_PORT');
  }
  const data = body && JSON.stringify(body);

  return new Promise((resolve, reject) => {
    const req = http.request({
      ...(socketPath ? { socketPath } : { host: '127.0.0.1', port }),
      path, method: body ? 'POST' : 'GET', agent: false, timeout: 5000,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {},
    }, res => {
      res.setEncoding('utf8');
      let text = '';
      res.on('data', chunk => { text += chunk; });
      res.once('error', reject);
      res.once('end', () => {
        let result;
        try { result = JSON.parse(text); } catch {
          return reject(new Error(`Unexpected admin response (HTTP ${res.statusCode})`));
        }
        if (res.statusCode >= 200 && res.statusCode < 300) return resolve(result);
        reject(new Error(result.error ?? `Admin request failed (HTTP ${res.statusCode})`));
      });
    });
    req.once('error', error => reject(new Error(`Cannot reach invite auth at ${address}: ${error.code ?? error.message}`)));
    req.once('timeout', () => req.destroy(new Error('request timed out')));
    req.end(data);
  });
}

async function main(args) {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
    console.log(USAGE);
    return;
  }
  const { command, body } = parseArgs(args);
  if (command === 'create') {
    const { url, id, expiresAt } = await request('/invites', body);
    console.log(`Share this single-use sign-in link:\n${url}\nExpires: ${new Date(expiresAt).toISOString()}\nInvite ID: ${id}`);
  } else if (command === 'revoke') {
    const { revokedInvites, revokedSessions } = await request('/revoke', body);
    console.log(`Revoked ${revokedInvites} invite(s) and ${revokedSessions} session(s).`);
  } else {
    const { invites, sessions } = await request('/status');
    function table(title, records) {
      console.log(`${title}:`);
      if (!records.length) return console.log('  None');
      console.table(records.map(({ id, label, status, expiresAt }) =>
        ({ ID: id, Label: label, Status: status, 'Expires (UTC)': new Date(expiresAt).toISOString() })));
    }
    table('Invites', invites);
    table('Active sessions', sessions.filter(session => session.status === 'active'));
  }
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});

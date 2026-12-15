# Cbeams invite sign-in

Run `node tools/invite-auth-server.cjs` with Node.js 22. Start only one
process per state file. For systemd, provision `StateDirectory=cbeams-auth`
with mode `0700`, `RuntimeDirectory=cbeams-auth` with mode `0750`, and
`UMask=0077` for the service user. Set
`INVITE_AUTH_ADMIN_SOCKET=/run/cbeams-auth/admin.sock`. The socket is `0660`;
run the CLI as root or an authorized service-group member. A stale socket
left after an unclean shutdown can be removed once no process is listening.

| Environment variable | Default |
| --- | --- |
| `INVITE_AUTH_HOST` | `127.0.0.1` |
| `INVITE_AUTH_PORT` | `4182` |
| `INVITE_AUTH_ADMIN_SOCKET` | Server: unset (loopback admin port); CLI: `/run/cbeams-auth/admin.sock` |
| `INVITE_AUTH_ADMIN_PORT` | `4183` on `127.0.0.1` when no admin socket is configured |
| `INVITE_AUTH_STATE_FILE` | `/var/lib/cbeams-auth/state.json` |
| `INVITE_AUTH_PUBLIC_BASE` | `https://roadtripplanner-rstory.westus3.cloudapp.azure.com/cbeams` |
| `INVITE_AUTH_COOKIE_NAME` | `_cbeams_invite` |
| `INVITE_AUTH_COOKIE_PATH` | `/cbeams` |
| `INVITE_AUTH_COOKIE_SECURE` | `1`; use `0` only for local HTTP tests |
| `INVITE_AUTH_FALLBACK_AUTH_URL` | `http://127.0.0.1:4181/cbeams/oauth2/auth`; empty disables |

Use the Unix socket in production. The loopback admin port trusts local
processes and must never be proxied. To use it with the CLI locally, explicitly
set `INVITE_AUTH_ADMIN_PORT` or set `INVITE_AUTH_ADMIN_SOCKET` to an empty string.

```sh
node tools/cbeams-invite.cjs create 'Friend' --ttl-hours 72 --session-days 30
node tools/cbeams-invite.cjs list
node tools/cbeams-invite.cjs revoke 'Friend'
```

Give the generated URL only to the intended friend. Opening the link shows a
confirmation page; clicking **Enter Cbeams** redeems it. The CLI cannot recover
the URL afterward. A revoke by invite ID also revokes its issued session;
revoking a label affects all matching invites and sessions.

In nginx, proxy `/cbeams/invite/` directly to the sidecar without the existing
auth gate and disable access logging for that location so raw invite URLs are
not retained. Keep `/auth` internal and point the protected Cbeams location's
`auth_request` at it; use a body-free `GET` subrequest and pass the original
cookie, URI, proto and host. Overwrite `X-Real-IP` with nginx's trusted client
address. Keep the existing OAuth sign-in/redirect flow and do not cache auth
responses. If consuming `X-Auth-Invite-User`, its value is literal for ASCII
names and percent-encoded UTF-8 otherwise.

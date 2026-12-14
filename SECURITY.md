# Security Policy

PacketChat is a self-hosted application. Each deployment is operated by whoever
installs it, so the operator is responsible for patching, secrets and network
exposure. This document covers how to report a vulnerability in the code and
what the code does to protect a deployment.

## Reporting a vulnerability

Please do not open a public issue for a suspected vulnerability. Contact the
maintainer privately through the [packetloss404 GitHub profile](https://github.com/packetloss404)
and ask for a private channel before you share details. If the repository's
Security tab offers "Report a vulnerability", use that instead. Include the
affected version (shown in the account menu, and returned by `GET /api/readyz`
as `version`), reproduction steps, and the impact you expect.

## Supported versions

Only the latest release on `main` receives security fixes. PacketChat is
pre-1.0 (0.x).

## What the application does

- Local accounts use argon2id password hashes. Access tokens are short-lived
  JWTs held in memory by the browser. Refresh tokens are httpOnly,
  `SameSite=Lax` cookies that rotate on every use, and a replayed refresh token
  revokes its family. The two cookie-authenticated endpoints (refresh and
  logout) require a CSRF token.
- Authorization is enforced server-side on every route: owner filters on
  user-owned records, an ACL for shared agents, and `requireAdmin` for `/api/admin/*`.
- Provider API keys and PacketAgent credentials are encrypted at rest
  (AES-256-GCM with `ENCRYPTION_KEY_BASE64`) and never returned to the browser.
- Requests to user-supplied URLs (agent URL fetch, OpenAPI actions, PacketAgent
  calls and callbacks) are refused when the host resolves to a loopback,
  private, link-local or reserved address. The check runs at connect time,
  which also covers DNS rebinding. Redirects are not followed.
- Login, bootstrap, chat, agent, provider and upload endpoints are rate limited.
  Client IPs come from `X-Forwarded-For` only when `APP_TRUSTED_PROXY=true`, and
  then only from the entry the trusted proxy appended.
- `APP_ENV=production` and `APP_ENV=staging` refuse to start with placeholder
  secrets. Production also requires https and secure cookies.
- Pages are sent with `frame-ancestors 'self'`, `X-Frame-Options`, `nosniff`, a
  referrer policy and a permissions policy. API responses are `no-store`, and
  send HSTS in production.
- Generated artifacts render in a script-free sandboxed iframe.

## Operator checklist

1. Replace every placeholder in `.env` (`BOOTSTRAP_TOKEN`,
   `ENCRYPTION_KEY_BASE64`, `JWT_SECRET`, database and object-storage
   credentials) before the stack is reachable by anyone else.
2. Expose only `web`, behind a TLS-terminating reverse proxy. Keep Postgres,
   Redis and MinIO on the private Compose network.
3. Set `APP_TRUSTED_PROXY=true` only when `web` is reachable solely through
   that proxy, and set `APP_TRUSTED_PROXY_HOPS` to the number of proxies.
4. Run `npm run audit:prod` before each upgrade. Take the backups described in
   `docs/runbooks/backup-restore.md`.

Known limitations and deferred hardening are listed in `BACKLOG.md` under
"Security and reliability".

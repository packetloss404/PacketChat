# Deployment

PacketChat V1 is designed for a single private deployment with an external reverse proxy.

## Services

- `web`: Next.js UI and API on port `3000`.
- `worker`: background jobs for file ingestion, provider-sync model discovery, asynchronous agent runs, and scheduled retention cleanup. Synchronous agent runs still execute in `web`; only runs started with `{"async": true}` are enqueued.
- `migrate`: one-shot DB migration command.
- `postgres`: primary database.
- `redis`: queues and transient coordination.
- `minio`: S3-compatible object storage.

## External Reverse Proxy

Only expose `web` to your proxy. Keep Postgres, Redis, and MinIO private on the Docker network.

Required proxy behavior:

- forward HTTPS traffic to `web:3000`
- preserve `Host`
- set `X-Forwarded-Proto`
- set `X-Forwarded-For`
- allow long-running SSE responses for chat streams

## First Deploy

1. Copy `.env.example` to `.env`.
2. Replace `BOOTSTRAP_TOKEN`, `JWT_SECRET`, and `ENCRYPTION_KEY_BASE64`.
3. Set `APP_BASE_URL` to the public HTTPS URL served by your proxy.
4. Set `COOKIE_SECURE=true` for HTTPS deployments.
5. Set `APP_TRUSTED_PROXY=true` only when `web` is reachable solely through your reverse proxy (bind the Compose port to `127.0.0.1` or firewall it), and set `APP_TRUSTED_PROXY_HOPS` to the number of proxies in front of `web` (default `1`). PacketChat then takes the client IP from the `X-Forwarded-For` entry those proxies appended; anything to its left is client-supplied and ignored. Leave it `true` behind a proxy (the `.env.example` default): with it off, every anonymous request (login, token refresh) shares one rate-limit bucket. Set it `false` only when `web` is exposed with no proxy at all.
6. Start dependencies and app: `npm run compose:up`. If the machine cannot pull `minio/minio` (MinIO removed its community images from Docker Hub in September 2026), use `npm run compose:up:ci`, which adds `infrastructure/compose/docker-compose.ci.yml` and substitutes a pullable MinIO build. An existing deployment that already runs the pinned images is unaffected.
7. Run migrations: `npm run compose:migrate` (or `npm run compose:migrate:ci` with the override).
8. Bootstrap the first admin account by calling `POST /api/admin/bootstrap` with your `BOOTSTRAP_TOKEN` (there is no bootstrap UI; `/` redirects to `/chat`). See `docs/local-run.md` for the exact request.
9. Optional: configure email delivery below if invite and password-reset links should be mailed rather than handed over by the admin.

For local operator commands and API examples, see `docs/local-run.md`.

## Provider Keys

Provider accounts are app-wide. Only admins can create, edit, rotate, test, or delete them, from `/admin/providers`. Every enabled account is available to every user; there is no per-user provider scope.

Supported provider IDs are `openai`, `anthropic`, `google`, `xai`, `sugar`, `opencode-go`, `ollama-cloud`, `cline-pass`, `openai-compatible`, `azure-openai`, `perplexity`, and `minimax`. Provider model sync reads each service's current catalog. OpenCode Go, Ollama Cloud, and ClinePass expose public catalogs that do not prove key validity or plan access; use a small live chat request to verify those accounts. ClinePass sync uses its plan-only `clinePass` catalog rather than the usage-billed `/models` catalog.

Provider key API examples are in `docs/local-run.md`.

## Email Delivery

Invite links and admin-triggered password-reset links are the only mail PacketChat sends. There are no notification, digest, or run-completion emails.

`EMAIL_PROVIDER` selects the transport:

| Value | Behavior | Required settings |
| --- | --- | --- |
| `manual` (default) | Nothing is sent. The API response and `/admin/users` carry the link for the admin to deliver by hand. | none |
| `smtp` | Sends through an SMTP relay. | `SMTP_HOST`, plus `SMTP_USER` / `SMTP_PASSWORD` if the relay authenticates |
| `resend` | Posts the message to the Resend API. | `RESEND_API_KEY` |

Shared settings:

- `EMAIL_FROM` — the From address, default `PacketChat <noreply@example.com>`. Set a sender your relay or Resend domain is allowed to use.
- `EMAIL_SEND_TIMEOUT_MS` — default `10000`. Every send is bounded by it, so a relay that accepts the connection and then stops answering fails the send instead of hanging the admin request.
- `APP_BASE_URL` — the invite and reset links in the message body are built from it. A wrong value produces mail whose links point at the wrong host.

SMTP settings:

- `SMTP_PORT` — default `587`.
- `SMTP_SECURE` — default `false`. `true` connects with TLS from the start, which is what port `465` expects; `false` connects in the clear and upgrades with STARTTLS when the relay offers it.
- `SMTP_REJECT_UNAUTHORIZED` — default `true`. Setting it to `false` accepts an untrusted relay certificate; use it only for an internal relay with a self-signed certificate, and know that it disables the check rather than pinning anything.

### When Delivery Fails

The invite or reset token is committed before the send, and the URL is returned whatever the send does. A dead relay therefore costs the operator a copy-paste, not the invite.

- The response carries `emailDelivery` with `provider` and a `status` of `sent`, `failed`, or `manual`. A configured provider that cannot send — `resend` with no API key, `smtp` with no host, a refused connection, an error response, a timeout — is reported as `failed`, never as `manual`, so a misconfiguration cannot be mistaken for a deliberate hand-delivery deployment.
- `/admin/users` shows `Email delivery failed via <provider> (<reason>). <manual instruction>` and keeps the link on screen.
- The audit event for the invite or reset records the same `emailDelivery` object in its metadata, so a failure is visible after the fact in `/admin/audit`.
- Failure text is stripped of the SMTP password, the Resend API key, and the link itself before it reaches a response or an audit row, because relay errors quote what was offered.
- There is no retry and no queue for auth email. Re-issue the invite or the password reset to try again.

## Rate Limiting

API rate limits are Redis-backed and use `REDIS_URL`. Auth endpoints use `RATE_LIMIT_AUTH_PER_MINUTE` with a fixed one-minute window. Chat, agent-run, and expensive provider endpoints use `RATE_LIMIT_CHAT_PER_MINUTE` with a sliding one-minute window. File uploads use `RATE_LIMIT_FILE_UPLOAD_PER_MINUTE` with a sliding one-minute window.

Requests over the limit return `429` with `Retry-After`, `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `X-RateLimit-Reset` headers plus JSON retry details. Authenticated requests are keyed by user id. Anonymous requests are keyed by client IP from the trusted proxy's `X-Forwarded-For` entry when `APP_TRUSTED_PROXY=true`; otherwise they share a single anonymous bucket, so set `APP_TRUSTED_PROXY=true` behind a proxy (and only then) to keep one client from consuming the anonymous budget. `POST /api/admin/bootstrap` shares the auth limit. The key is never derived from the caller-controlled `User-Agent`.

## Background Jobs and Retention

The `worker` service consumes four queues on `REDIS_URL`. `file-ingestion`, `provider-sync` and `agent-run` are producer-driven, and `cleanup` is scheduled by the worker itself.

An `agent-run` job is enqueued by `POST /api/agents/{agentId}/runs` when the caller asks for an asynchronous run. If Redis is unreachable the enqueue is refused within five seconds and `web` executes the run in its own process instead, so the caller still gets an answer; that run is durable only until `web` restarts. Either way exactly one executor claims the run, so a retried or redelivered job cannot run it twice.

The 20-minute reconcile that `GET /api/agents/{agentId}/runs/{runId}` performs only ages runs that have **started** (`status` of `preparing` or `running` with a non-null `started_at`). A run that is still `queued` has no `started_at` and is not reaped for queue age: if the worker is down, saturated, or backlogged, a queued run simply waits rather than being marked `timed_out` by a status poll. Keep `worker` running and the queue short, or use synchronous runs.

A `sync-provider` job is enqueued when an admin creates a provider account and when an admin runs a model sync from `/admin/providers`. A queue error there is logged as a warning and does not fail the request. The worker only syncs accounts whose status is `enabled`, and it never disables a binding on its own — retiring a model that a provider stopped reporting stays an explicit admin action.

Retention cleanup runs daily at 03:15 in the worker container's timezone, which is UTC in the shipped image unless you set `TZ`. Each run sweeps all three targets:

| Target | Table | Default window |
| --- | --- | --- |
| `job-failures` | `job_failures` | 30 days |
| `completed-runs` | `agent_runs`, terminal statuses only | 90 days |
| `orphan-attachments` | `attachments` with no owning conversation, message, or knowledge document | 7 days |

The windows are compiled into the worker; changing them is a code change and a redeploy. A one-off job may pass `olderThanDays` to override the window for the targets it selects. The worker re-registers the schedule under a fixed key on every boot, so restarts and multiple replicas do not stack duplicate schedules.

Jobs on all four queues retry 3 times with exponential backoff, then land in `job_failures` and appear in the job-failure rollup on `/admin/operations`.

Two limitations matter operationally: the first scheduled run after this change deploys will delete whatever backlog the deployment has already accumulated, and the `completed-runs` sweep removes terminal `agent_runs` older than 90 days. Back up Postgres before that worker restart. Orphan-attachment cleanup deletes the MinIO object before its row, so a failed object delete leaves the row in place to retry rather than stranding an unidentifiable object.

For the manual trigger, log lines to check, and the full limitation list, see `docs/runbooks/worker-queues.md`.

## Smoke Testing

Run `npm run smoke` and the checklist in `docs/smoke-test.md` after first deploy, upgrades, restore drills, and operator changes. Set `PACKETCHAT_BASE_URL` for non-local targets and `PACKETCHAT_SMOKE_EMAIL` / `PACKETCHAT_SMOKE_PASSWORD` when login should be included.

## UI Routes

- `/login`: local password login.
- `/`: redirects to `/chat`.
- `/chat`: authenticated chat surface.
- `/providers`: browsable model library (read-only for non-admins).
- `/projects`: user-owned project workspaces with persistent instructions and linked chats.
- `/prompts`: prompt management.
- `/knowledge`: knowledge base, document management, retrieval test search, and per-result debug metadata.
- `/agents`: single-pass augmented agent drafts, publishing, sharing, manual/chat-launched runs, and run history.
- `/approvals`: user approval queue for pending agent action checkpoints.
- `/share/[token]`: public read-only shared conversation.
- `/settings`: account, API-key link, and local preferences.
- `/admin/users`: admin user operations.
- `/admin/providers`: admin provider-account and key governance.
- `/admin/usage`: usage governance, run-rate projection, and estimated-cost review.
- `/admin/audit`: latest audit events and action summaries.
- `/admin/operations`: provider/model/knowledge/run/job health rollups.
- `/admin/approvals`: admin view of pending approval steps.

## Backups

Before upgrades and restore drills, run `npm run backup` for the Compose stack or use the documented `pg_dump` and MinIO tar commands in `docs/runbooks/backup-restore.md`.

## V1 Production Readiness

Compose is the supported V1 deployment shape. Treat a deployment as pilot/prod-ready only after the deployment-specific checklist is complete:

- Do not use `latest` image tags for pilot/prod.
- Set non-default `BOOTSTRAP_TOKEN`, `JWT_SECRET`, and `ENCRYPTION_KEY_BASE64`.
- Serve through HTTPS with `COOKIE_SECURE=true`.
- Do not publish Postgres, Redis, or MinIO ports.
- Keep `.env` and backup artifacts out of source control.
- Verify provider keys with `POST /api/providers/{providerId}/test` or `scripts/provider-health.mjs` before relying on chat/agent runs.
- Back up Postgres and MinIO before upgrades, and specifically before the first worker restart that carries scheduled retention cleanup.
- Run a restore drill before calling the deployment production-ready.
- Run the migration job exactly once per release before app rollout.
- Run `npm run smoke` after first deploy, upgrades, and restore drills. Include `PACKETCHAT_SMOKE_EMAIL` / `PACKETCHAT_SMOKE_PASSWORD` for authenticated coverage.
- Confirm the worker logged `Cleanup schedule registered` after rollout; without it there is no retention schedule until the next boot.
- If `EMAIL_PROVIDER` is not `manual`, send one invite to a real mailbox after rollout and confirm the response reports `sent`. A failed send still returns the link, so nothing else signals a broken relay.
- If callers use asynchronous agent runs, confirm `worker` is up and consuming `agent-run` before rollout; a run that has started and then gone quiet is failed by the first status poll that sees it past 20 minutes, while a still-queued run is not reaped for queue age.
- Review the release-readiness surfaces in `docs/release-readiness.md` before pilot/prod handoff.
- Stop the Compose stack with `npm run compose:down`; do not remove volumes unless intentionally wiping local data.

Outside the V1 promise: multi-tenant workspaces/teams, SSO, high availability orchestration, external managed-service recipes, Kubernetes manifests, scheduled agent runs, evaluations, and true multi-step tool loops.

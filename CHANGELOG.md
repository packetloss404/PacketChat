# Changelog

All notable PacketChat changes are tracked here.

## Unreleased

## 0.2.1 - 2026-12-15

### Security

- **Pages now send a script Content-Security-Policy with a per-request nonce.** Middleware generates a nonce for every page request and sends `script-src 'self' 'nonce-…' 'strict-dynamic'` and `style-src 'self' 'unsafe-inline'` alongside the existing `frame-ancestors`, `base-uri`, `object-src` and `form-action` directives. Next.js puts the nonce on its own scripts, and the root layout puts it on the pre-hydration theme script, so an injected `<script>` or inline event handler no longer runs. API responses are unchanged. Every page now renders per request (the nonce cannot be baked into a prerendered page); the pages were already client-rendered behind a session check, so there is no visible change. Development (`next dev`) adds `'unsafe-eval'` for React's dev build; production never does.
- **Remote images in model output are click-to-load.** An `![…](https://…)` image in an assistant, tool or system message, in a Markdown artifact, or in an assistant turn on a share page renders as a "Load image" placeholder showing the host; nothing is fetched until the reader clicks it, and the loaded image sends no referrer. Injected content (a file, a web page, a tool result) can no longer make the browser request a URL carrying conversation data just by getting the model to write an image. Images in the reader's own messages render as before.

### Upgrade notes

- This release adds no database migrations. After updating, check that `/api/readyz` reports `"version": "0.2.1"`.
- If your reverse proxy sets a `Content-Security-Policy` header on PacketChat pages, remove that override or ensure it allows the app's nonced scripts. Browsers enforce both policies when both headers are present.

## 0.2.0 - 2026-12-14

The first tagged release. It contains every change since 0.1.0 (the LibreChat-parity program, queue-durable agents, PacketAgent integration, provider expansion and the browser test suite, listed below) and a modernization pass that fixed a data-integrity defect affecting most stored JSON.

### Upgrade notes

1. **Back up Postgres and MinIO first** (`npm run backup`). This release carries data-repair migration `0013` and, for deployments upgrading from 0.1.0, the destructive `0003`/`0004` migrations and the first daily retention cleanup.
2. Build or pull the 0.2.0 images, then run the migration job once (`npm run compose:migrate`) before restarting `web` and `worker`.
   - `0013_unwrap_stringified_jsonb.sql` rewrites jsonb values that were stored as JSON strings back into objects or arrays. It scans every jsonb column once; on a large database run it in a quiet window.
   - `0014_foreign_key_and_history_indexes.sql` adds nine indexes with plain `CREATE INDEX`, which briefly blocks writes to each table while it builds.
3. Review the proxy settings in `.env`. With `APP_TRUSTED_PROXY=true`, the client IP now comes from the `X-Forwarded-For` entry your proxy appended (counted from the right by the new `APP_TRUSTED_PROXY_HOPS`, default `1`), instead of the client-supplied first entry. Set `APP_TRUSTED_PROXY_HOPS` if more than one proxy sits in front of `web`, and make sure clients cannot reach `web` directly. `APP_ENV=staging` also needs real `S3_ACCESS_KEY`/`S3_SECRET_KEY` values now (see 4).
4. `APP_ENV=staging` now refuses to start with placeholder secrets, as production already did.
5. Confirm the upgrade with `GET /api/readyz`, which now reports `"version": "0.2.0"`.

Rollback: restore the pre-upgrade Postgres backup and redeploy the previous images. Restoring the backup discards anything written after the upgrade. Migrations `0013` and `0014` have no down migration; dropping the `0014` indexes is harmless, but `0013`'s repair is only reversible from the backup (the old string-wrapped form was the defect).

### Fixed (0.2.0 modernization pass)

- **Most JSON stored in Postgres was a JSON string, not an object.** Writes used `${JSON.stringify(value)}::jsonb`; postgres.js serialises a jsonb-typed parameter itself, so the value was encoded twice. Agent specs, message content and metadata, run steps and output, attachment and knowledge metadata, chunk embeddings, prompts and usage records were affected. Visible effects included agents created through the API failing to run (the spec's `providerAccountId` read as undefined), chat attachments contributing no text (`metadata->>'extractedText'` was null), the duplicate-reply guard for agent runs never matching, and `column || patch` updates producing arrays. All 60 writes now use `sql.json(...)`, the demo seed is fixed, migration `0013` repairs existing rows, and `npm run lint` fails on any `${...}::jsonb` parameter.
- "Refresh models" no longer re-enables model bindings an admin disabled.
- A synchronous agent run that is cancelled while failing can no longer post two replies; it records its outcome through the same locked, idempotent writer as async runs.
- Malformed conversation, message, agent and provider-account ids return `400`/`404` instead of a `500` from Postgres.
- A database error while saving a streamed chat reply no longer leaves the run `running` and the stream hanging; the client receives a `persist_failed` error.
- During a Redis outage, request-path commands fail immediately instead of queueing in memory and replaying when Redis returns (which could re-enqueue ingestion for a file the route had already deleted).
- Stopping the worker aborts in-flight agent runs after a 10-second grace, so each records a `cancelled` status and a conversation message instead of staying `running`.
- "New chat" (and deleting or archiving the open chat from the rail) now starts a new conversation; previously the next message was appended to the old one. A reply still streaming when you leave can no longer pull the old conversation back.
- Malformed ids in any API path return `404` instead of a `500` (28 handlers passed them to a uuid column); the upload route validates its `knowledgeBaseId`.
- The worker's background model sync and a manual refresh now agree: a refresh re-enables only models it retired itself, and an empty provider listing retires nothing.
- The composer keeps focus while a reply streams. Error text is readable in the light theme. Escape in the mobile drawer no longer hides an open dialog. Toasts no longer collide. Confirm buttons manage focus. Duplicating an agent copies its full configuration.

### Security (0.2.0 modernization pass)

- Requests to user-supplied URLs (agent URL fetch, OpenAPI actions, PacketAgent calls and callbacks) check the resolved address at connect time, closing a DNS-rebinding bypass of the private-address block.
- Client IPs come from the `X-Forwarded-For` entry the trusted proxy appended (`APP_TRUSTED_PROXY_HOPS`), not the client-supplied first entry; ports are stripped and non-IP values ignored, so a client can no longer pick a fresh rate-limit bucket per request.
- Outbound address checks also block IPv6 transition ranges that embed an IPv4 target (NAT64, 6to4, Teredo, IPv4-compatible), the full `fe80::/10` link-local range and deprecated site-local `fec0::/10`.
- `POST /api/admin/bootstrap` is rate limited and compares its token in constant time; staging refuses placeholder secrets.
- Pages send `frame-ancestors 'self'`, `X-Frame-Options: SAMEORIGIN`, `nosniff`, `Referrer-Policy` and `Permissions-Policy`; JSON API requests that declare a body over 8 MiB (`Content-Length`) are rejected with `413`, and chunked bodies are cut at the same 8 MiB (the route then rejects the truncated JSON with `400`).
- Login spends the same argon2 work for unknown emails, removing a timing signal for account enumeration.
- Provider requests cannot be switched back to following redirects by a caller; storage errors are logged instead of returned; the CI token is read-only.
- Dependencies: zod 4 (clears GHSA-mrhx-c7xc-m3w5, the remaining high advisory), Next.js 15.5.29 (clears three moderate advisories), current AWS SDK (clears two fast-xml-parser advisories). `npm audit --omit=dev` reports 0 vulnerabilities.

### Performance (0.2.0 modernization pass)

- Migration `0014` adds indexes for foreign keys and hot reads that had none; `usage_records` previously had no index beyond its primary key, so every agent run poll and every run or conversation delete scanned it.
- Streamed chat deltas are applied once per animation frame and message bodies memoise their markdown, instead of re-rendering the transcript per token.
- `/chat` no longer ships zod to the browser: page JS 34.9 kB to 22.6 kB, first-load JS 147 kB to 135 kB (`next build` output).
- Session activity is written at most once a minute per session instead of on every API request; knowledge chunks are inserted 200 per statement; the admin usage queries run concurrently.

### Added (0.2.0 modernization pass)

- `AGENTS.md`, `SECURITY.md`, `docs/ARCHITECTURE.md` and `docs/CASE-STUDY.md`.
- The running version is shown in the account menu and returned by `/api/readyz`.
- `npm run lint:sql`, a guard against stringified jsonb writes, is part of `npm run lint`.

### Known issues

- Pages have no `script-src` Content-Security-Policy yet; it needs per-request nonces for Next.js's inline scripts (tracked in `BACKLOG.md`).
- A fresh `npm run compose:up` cannot pull the pinned `minio/minio` image (MinIO withdrew it); use `npm run compose:up:ci` or a host that already has it.
- Agent runs are single-pass; the model-driven multi-step tool loop, MCP tools and a code interpreter remain deferred.
- Knowledge retrieval is local and non-neural (feature hashing plus BM25).
- The repository declares no license.

### Changes since 0.1.0 (previously listed as Unreleased)

#### Added

- User-owned project workspaces now surface reusable instructions, default-model readiness, linked chat counts, and workspace search.
- Knowledge search now includes a retrieval debugger with matched terms, score breakdown, source metadata, freshness, embedding status, and citations.
- Provider governance now surfaces enabled/disabled routes, default route state, synced model bindings, capability metadata, and pricing coverage.
- Admin release-readiness pages now cover usage governance, audit logs, operations health, pending approval steps, and approval queue monitoring.
- Agent runs now expose persisted run history with run status, step/event traces, provider/model usage, token counts, estimated cost, and approval decisions.
- Local cost estimation now covers the Claude Opus 4 and Claude Sonnet 4 model families in the `apps/web/src/lib/usage.ts` pricing table.
- Tested runtime foundations for deferred backlog items: a multi-step agent loop with step/token/time/payload budgets, tool-call/result step modeling, and approval-resume logic (`apps/web/src/lib/agent-runtime/`); artifact parsing, XSS sanitization, persistence mapping, and chat-attachment bounded context (`apps/web/src/lib/artifacts/`, `apps/web/src/lib/chat-files/`); and a worker queue registry with enqueue helpers plus cleanup-retention and provider-sync orchestration (`packages/jobs/src/queues.ts`, `apps/worker/src/`). These began as unit-tested modules; the cleanup-retention and provider-sync orchestration, the artifact parser/renderer and the chat-file context have since been wired (see the entries below). The multi-step agent loop remains unwired.
- Invite and password-reset emails are delivered. `EMAIL_PROVIDER` picks the transport: `manual` (the default and unchanged behaviour — nothing is sent and the admin is handed the link), `smtp` (`SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_REJECT_UNAUTHORIZED`), or `resend` (`RESEND_API_KEY`). The token is committed before the send and the link is returned whatever the send does, so a dead relay costs a copy-paste rather than the invite. Every send is bounded by `EMAIL_SEND_TIMEOUT_MS` (10s default), because a relay that accepts the connection and then stops answering would otherwise hang the admin request. A configured provider that cannot send reports `failed`, never `manual`, in the API response, on `/admin/users`, and in the audit event; the failure text is stripped of the SMTP password, the Resend key, and the link itself. There is no retry queue — re-issue the invite or reset to try again. Links are built from `APP_BASE_URL`. Invites and resets are the only mail PacketChat sends. Configuration is in `docs/deployment.md`.
- The `provider-sync` worker queue now executes real model discovery. A `sync-provider` job is enqueued when an admin creates a provider account (a manual model sync from `/admin/providers` refreshes synchronously and no longer also enqueues); the worker lists models through the provider adapters and upserts `model_catalog` and `model_account_bindings`. Existing bindings keep their `enabled` state and capability overrides, and a model the provider stopped reporting is left alone rather than disabled by a background job — retiring a model stays an explicit admin action. A queue error at either producer is logged and does not fail the request.
- The `cleanup` worker queue now executes, on a daily schedule the worker registers on boot (`daily-cleanup`, `15 3 * * *`, worker container timezone). Retention windows are job failures 30 days, terminal agent runs 90 days, and orphan attachments 7 days; each pass claims at most 5000 rows per target and logs the selected targets, deleted counts, and cutoffs. An orphan attachment's object is deleted from MinIO before its row (a failed object delete keeps the row to retry), and the first scheduled run after upgrading deletes whatever backlog a deployment has already accumulated — back up Postgres before the worker restart that carries this change. Cadence, the manual trigger, and known limitations are in `docs/runbooks/worker-queues.md`.
- The `agent-run` worker queue now executes. `POST /api/agents/{agentId}/runs` with `{"async": true}` (or `Prefer: respond-async`) enqueues a `run-agent` job instead of running detached inside `web`, so an asynchronous run survives a web restart and gets BullMQ retries. Synchronous runs are unchanged. If the enqueue fails, the run still executes in `web` rather than failing the caller, and is durable only until that process ends. Exactly one executor ever owns a run: ownership is a single conditional update out of `queued`, so a retry or a redelivered job cannot repeat a run's paid provider calls, and a retry of a run that already failed does not re-execute it. Runs stay capped at 15 minutes, and `GET /api/agents/{agentId}/runs/{runId}` still reconciles anything stranded past 20 minutes. Queue wait and execution clocks are separate: a run that is still `queued` is never reaped for queue age (a stalled queue can leave it waiting indefinitely), while a run that started and then stopped renewing its lease is reconciled to `timed_out`. Keep `worker` consuming the queue, or use synchronous runs. The full list is in `docs/runbooks/worker-queues.md`.
- **Migration `0006`:** `agent_runs` gains nullable `resolved_provider_account_id` and `resolved_model`, recording the provider account and model a run was resolved against. Both are resolved per request and nothing else persisted them, so a worker that re-resolved them could execute a run against a different model than the caller asked for. The columns are nullable with no default and no foreign key: the change is catalog-only and safe to apply to a live database. Runs created before this migration keep NULLs and the worker refuses them rather than guessing at a binding.
- **Breaking (queue payload):** `AgentRunJob.ownerUserId` is now `resourceOwnerUserId` and carries the **agent's** owner rather than the caller. The executor resolves knowledge bases and child agents against it, and an agent shared through `agent_permissions` is run by someone who owns neither; the caller remains on the run row as `agent_runs.owner_user_id`. Nothing produced `agent-run` jobs before this change, so no in-flight payload can be affected.
- A browser end-to-end suite (`tests/e2e`, `npm run test:e2e`, Playwright) walks every UI route in a real Chromium and asserts no console errors, no uncaught page errors, no same-origin 5xx responses, no horizontal overflow at the 390/430/768/960/1200/1440 breakpoints, theme and General-preference persistence, the account-popover entries, and the themed not-found surface. CI runs it in a new `e2e` job that starts the Compose stack, bootstraps an admin, and runs the suite headless. The suite logs in once per worker because refresh-token rotation revokes a replayed token.
- Project workspaces are now wired into chat: a chat started from `/projects` (Open in chat) is owned by the project, the project's reusable instructions are injected as a system prelude for every turn of that chat, and the project's linked-chat count reflects it. `POST /api/conversations` and the chat controls accept an optional `projectId`.

#### Removed

- **Breaking:** per-user BYOK is gone. Provider accounts are now app-wide: `provider_accounts.scope` and `owner_user_id` and `users.byok_enabled` are dropped by `0004_app_wide_provider_accounts.sql`, existing per-user accounts are promoted to shared ones, and only the most recently updated default survives the collapse of the per-user partition. Provider accounts are created and managed by admins from the new admin providers console.
- **Breaking:** break-glass emergency admin access is gone. `POST /api/auth/break-glass/login`, the login-form break-glass toggle and its audit acknowledgement, the short-lived break-glass sessions and `BREAK_GLASS_ACCESS_TOKEN_TTL_SECONDS` are all removed, and `0003_drop_break_glass.sql` drops `users.is_break_glass`. Existing break-glass accounts are demoted to ordinary admins rather than deleted, so operators do not lose the account they can still reach. Keep a second ordinary admin for recovery.

#### Fixed

- Protected pages no longer render before the client-side auth guard redirects. The middleware only checks that a refresh cookie exists, so a stale cookie previously let a page paint before bouncing to `/login`.
- The chat model settings panel no longer opens on its own when no model is configured. A notice under the composer explains what is missing and opens the panel when clicked, and send-time validation messages are now visible on an empty chat instead of being set but never rendered.
- The loading spinner no longer stretches to the full content width. `.ui-state > :first-child { flex: 1 }` outranked the spinner's own sizing because `LoadingBlock` leads with the spinner, turning a 16px ring into a page-wide rotating bar that read as a diagonal line during every data load.
- PWA splash and icon background colours realigned with `--bg` (`#0a0b10`); both had drifted while claiming in comments to match it.
- A signed-out visitor no longer triggers a background `/api/auth/refresh` call that logged a `403` to the console on every public page load. The client only refreshes when the CSRF cookie shows a session may exist.
- The documentation no longer advertises surfaces that were removed or never wired: the right-rail Memories/Parameters/Bookmarks drawers, the `/` welcome dashboard, a "read-only" `/providers` with no toggle, in-chat attachments as a known gap, the per-binding model toggle as stubbed, agent-run conversations as always flat, and the queued-run timeout. The README route table, `docs/deployment.md`, `docs/local-run.md`, `docs/smoke-test.md`, `docs/demo-seed.md`, and the worker-queues and backup-restore runbooks were corrected against the code.
- A fresh `npm run compose:up` can no longer pull `minio/minio`: MinIO deleted its community images from Docker Hub in September 2026 and closed the Quay mirror. `npm run compose:up:ci` and `npm run compose:migrate:ci` add `infrastructure/compose/docker-compose.ci.yml`, which substitutes Bitnami's archived MinIO build for an environment without the cached images; the production compose keeps the pinned images, so an existing deployment is unchanged. The browser-test CI job uses the override.
- Provider credentials are stored correctly. `POST /api/providers` and the key-rotation route wrote the encrypted envelope as `JSON.stringify(envelope)::jsonb`, which Postgres reads back as a JSON **string**, so `decryptJsonSecret` saw `payload.iv === undefined` and threw `Buffer.from(undefined)`. Every chat or agent call against an API-created provider account then returned a raw `500` before it could report the intended error. Both routes now write the envelope with `sql.json(...)`; the reader also accepts the old stringified shape, so an account created before the fix keeps working, and a credential that genuinely cannot be decrypted now returns a clear `502` instead of a `500`.
- `apps/worker/package.json` now declares `@packetchat/auth`, which `provider-sync-deps.ts` imports. It previously resolved only through npm workspace hoisting.

#### Security

- PacketAgent is no longer an SSRF vector. The Agent base URL and every signed callback URL are validated before use and must resolve to a public address; loopback, private, link-local, and reserved targets (including IPv4-mapped IPv6 forms) are rejected. Previously any authenticated user could point a connection at an internal host and read the response through the run/inspect proxies.
- The agent URL-fetch and OpenAPI-action SSRF guard now unwraps IPv4-mapped IPv6 and blocks the full reserved set (CGNAT, `192.0.0.0/24`, `198.18/19`, `203.0.113`, multicast). The classifier is shared by the provider guard, the agent runtime, and the PacketAgent client.
- The auth rate limiter no longer keys anonymous requests on the caller-controlled `User-Agent`. Anonymous requests fall back to a single shared bucket when no trusted client IP is available, so the limit can no longer be bypassed by rotating the header.
- `npm run audit:prod` gates high-severity production advisories. A non-breaking `npm audit fix` moved Next.js to 15.5.28 (lockfile; the manifest floor was raised in the 0.2.0 dependency update below) and nodemailer to 10.2.1, clearing the Next.js cache-poisoning/RCE/DoS advisories and the nodemailer addressparser advisories. One high advisory remains in `zod` (`GHSA-mrhx-c7xc-m3w5`, memory exhaustion on oversized constrained collections); its only fix is `zod` 4, a breaking upgrade deliberately deferred, so the gate is expected to fail on that one line until then. PostCSS is held at `^8.5.26` through an override because Next 15 pins `8.4.31` exactly. Verified with `npm run verify`, a production build, and a runtime smoke test of the App Router, middleware redirect, auth cookie handling and API authorisation.

#### Changed

- Worker now fails loudly on unsupported jobs: each queue handler validates the job name. `provider-sync` and `cleanup` now execute and rethrow on failure, so a failed job is retried and recorded in `job_failures` instead of completing as a success that did nothing. The `agent-run` queue rejected every job it received at the time of that change; it was wired later in this same cycle and now executes runs (see the Added entry above).
- **Breaking (queue payload):** `CleanupJob.target` no longer accepts `agent-runs`. The value is now `completed-runs`, matching the worker's `CleanupTarget`. Cleanup only ever deletes runs already in a terminal status, so `agent-runs` overstated its reach; no producer used the old value. The worker asserts at compile time that the queue's targets and the worker's targets remain the same set, so renaming one side without the other now fails the build.
- Current docs now treat approvals, agent run history, audit, operations, model governance, and usage governance as wired V1 surfaces while keeping scheduled runs, evaluations, and true multi-step loops outside V1.
- Default Anthropic model suggestions in the providers and agents UIs now point at `claude-opus-4-8`. Provider health probes intentionally stay on a low-cost model.

## 0.1.0 - 2026-05-13

### Added

- Single-pass augmented agent runs with file search, file context, artifact instructions, calculator, URL fetch, HTTPS OpenAPI actions, and bounded same-owner pre-run agent context.
- Agent ACL sharing with viewer / runner / editor / owner roles, including chat handoff for published runnable agents.
- Prompt-to-chat handoff and `/chat?conversation=<id>` transcript restoration.
- Local production audit script: `npm run audit:prod`.
- Focused regression tests for agent access, HTTP security helpers, provider URL validation, and provider stream error handling.

### Changed

- Tightened the product language around current agents: PacketChat now describes them as single-pass augmented agents rather than full multi-step tool-loop agents.
- Hardened provider runtime behavior: custom provider base URLs are validated, hosted providers cannot target private/local networks, OpenAI-compatible local endpoints remain supported, redirects are blocked, and enabled model bindings are enforced at runtime.
- Reduced agent run event write amplification by summarizing provider text deltas.
- Chat-launched agent runs now persist user and assistant messages into the conversation transcript.
- Upgraded Next.js to the patched 15.5 line for the high-severity production audit gate.

### Fixed

- Viewer access no longer allows running shared agents with the owner’s provider account and knowledge context.
- Forced password-reset users can no longer receive normal login sessions before changing their password.
- Invite acceptance, password-reset completion, and bootstrap setup now use safer transactional locking / atomic token consumption.
- OpenAI-compatible provider stream error chunks are surfaced instead of being silently ignored.

### Known Remaining Work

- `npm run audit:prod` passes the high-severity gate but still reports a moderate Next.js/PostCSS install-graph advisory.
- MCP tools, code interpreter, rendered artifacts, chat file attachments, scheduled runs, evaluations, approvals, and true multi-step tool loops are not V1 runtime features yet.

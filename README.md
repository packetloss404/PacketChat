# PacketChat

[![CI](https://github.com/packetloss404/PacketChat/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/packetloss404/PacketChat/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/packetloss404/PacketChat?include_prereleases&sort=semver)](https://github.com/packetloss404/PacketChat/releases/latest)

PacketChat is a self-hosted, multi-user AI workspace for a small private
deployment, such as a team, a household or a lab. One operator runs it with
Docker Compose, adds model provider keys once, and invites users. Each user
gets private chats, projects, prompts, knowledge bases and agents. Usage, audit
and operations views stay with the admin.

**Status:** 0.2.0, pre-1.0. It is built and tested as a private, single-instance
deployment, not a multi-tenant service. See [CHANGELOG.md](CHANGELOG.md) for
release notes and upgrade steps, and [BACKLOG.md](BACKLOG.md) for what is next.

![PacketChat chat view with the left rail, a demo conversation and the composer](docs/screenshots/chat-dark.png)

<table>
  <tr>
    <td><img src="docs/screenshots/agents.png" alt="Agent library with a published demo agent" width="100%"></td>
    <td><img src="docs/screenshots/knowledge.png" alt="Knowledge library showing a knowledge base, its document counts and the upload panel" width="100%"></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/chat-light.png" alt="The same chat in the light theme" width="100%"></td>
    <td><img src="docs/screenshots/admin-operations.png" alt="Admin operations page with provider, model, ingestion and run health" width="100%"></td>
  </tr>
</table>

Screenshots show the demo workspace from `npm run seed:demo` on a local stack,
with no provider configured.

## Why it exists

Hosted chat products put every conversation and provider key in someone else's
account. LibreChat-style self-hosted alternatives bring MongoDB, Meilisearch
and a separate RAG service along with them. PacketChat keeps the stack lean
(Next.js, Postgres, Redis, MinIO) and puts provider governance in the
operator's hands:

- Admins manage provider accounts and keys app-wide. Users never handle keys.
- Each model binding can be turned on or off, and the runtime refuses disabled
  ones.
- Usage, estimated cost, audit events and operations health are on admin pages.

## Features

- **Chat** with a real message tree: edit and rerun, regenerate, branch
  navigation, rename, archive, search, Markdown/JSON/text export, and
  revocable read-only share links. Replies stream over SSE.
- **Twelve provider adapters:** OpenAI, Anthropic, Google Gemini, xAI, Azure
  OpenAI, Perplexity, MiniMax, OpenAI-compatible endpoints (Ollama, LM Studio,
  vLLM), Sugar, OpenCode Go, Ollama Cloud and ClinePass. Admins sync each
  provider's current model catalogue.
- **Projects** with reusable instructions, which are injected into the
  project's chats.
- **Prompt library** with templates, tags and favourites.
- **Knowledge bases:** upload PDFs, Office files, text and images (OCR). The
  worker chunks and indexes them, and a retrieval debugger shows why each
  result matched.
- **Agents** in a tabbed builder: model and parameters, knowledge, file
  context, URL fetch, HTTPS OpenAPI actions, artifact instructions, ACL
  sharing, approval checkpoints, and persisted run history with steps, events,
  tokens and cost. Runs are synchronous, or durable through the worker queue.
- **Artifacts** render in a script-free sandboxed iframe.
- **Admin pages:** users and invites (email via SMTP or Resend, or manual
  links), providers and keys, usage, audit log, operations health, approvals.
- **PacketAgent integration:** project-scoped worker run cards.

Limits worth knowing: agents are single-pass (one model call after their tools
run), retrieval is local and non-neural, and MCP tools and the code interpreter
are not implemented.

## Architecture

```text
browser ──HTTPS──> reverse proxy ──> web (Next.js 15: UI + /api + SSE)
                                       │            │
                         Postgres 16 ◄─┤            ├─► model providers
                         Redis 7    ◄──┤  worker ◄──┘   (streaming chat)
                         MinIO      ◄──┘  (BullMQ: ingestion, model sync,
                                           durable agent runs, cleanup)
```

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) covers processes, packages, the
key flows, the data model and the design trade-offs.
[docs/CASE-STUDY.md](docs/CASE-STUDY.md) is the engineering write-up of the
0.2.0 modernization.

**Stack:** TypeScript, Next.js 15 / React 19, Node.js 22, PostgreSQL 16
(postgres.js, plain SQL migrations), Redis 7 with BullMQ, MinIO (S3 API), zod,
undici, Playwright and Docker Compose.

## Quick start

Requires Docker with Compose v2, Node.js 22+ and npm 10+.

1. `cp .env.example .env`, then replace every placeholder secret
   (`BOOTSTRAP_TOKEN`, `ENCRYPTION_KEY_BASE64`, `JWT_SECRET`, and the database
   and object-storage passwords). The example trusts `X-Forwarded-For`
   (`APP_TRUSTED_PROXY=true`), which is right behind a reverse proxy. If
   clients can reach port 3000 directly, firewall it, set
   `PACKETCHAT_WEB_PORT=127.0.0.1:3000`, or set `APP_TRUSTED_PROXY=false`.
2. `npm ci`
3. `npm run compose:up`. On a machine without the pinned MinIO image, use
   `npm run compose:up:ci` (see the note below).
4. `npm run compose:migrate` (or `npm run compose:migrate:ci`).
5. Create the first admin. There is no bootstrap page; call the API with your
   `BOOTSTRAP_TOKEN`:

   ```shell
   curl -X POST http://localhost:3000/api/admin/bootstrap -H "Content-Type: application/json" \
     -d '{"bootstrapToken":"<BOOTSTRAP_TOKEN>","email":"admin@example.com","displayName":"Admin","password":"<a strong password>"}'
   ```

6. Open `http://localhost:3000`, sign in, and add a provider account under
   **Admin → Providers**.
7. `npm run smoke` checks readiness. Set `PACKETCHAT_SMOKE_EMAIL` and
   `PACKETCHAT_SMOKE_PASSWORD` to include the authenticated checks.

`npm run seed:demo` fills a workspace with demo projects, prompts, a knowledge
base and an agent for evaluation. See [docs/demo-seed.md](docs/demo-seed.md).

> **MinIO images.** MinIO removed its community images from Docker Hub in
> September 2026 and closed the Quay mirror, so `npm run compose:up` cannot
> pull `minio/minio` on a machine that does not already have it. Use
> `npm run compose:up:ci` and `npm run compose:migrate:ci` instead. They add
> `infrastructure/compose/docker-compose.ci.yml`, which substitutes a pullable
> MinIO build. A host that already runs the pinned images, such as an existing
> deployment, is unaffected and keeps them.

## Development and testing

```shell
npm run verify       # typecheck, JS syntax, SQL json guard, unit tests
npm run build        # worker + web production builds
npm run audit:prod   # fails on high-severity production advisories
npm run test:e2e     # Playwright browser suite against a running stack
```

Database integration tests run when `TEST_DATABASE_URL` is set; CI sets it.
[AGENTS.md](AGENTS.md) lists the repository conventions and the rules that are
easy to break. [docs/git-workflow.md](docs/git-workflow.md) describes the
branch and pull-request flow.

CI (`.github/workflows/ci.yml`) runs three jobs on every pull request and every
push to `main`: lint, tests (with Postgres) and production builds; a Docker
Compose image build; and the browser suite against a live Compose stack.

## Documentation

| Topic | Document |
| --- | --- |
| Architecture and design decisions | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| Local operation, API examples, health checks | [docs/local-run.md](docs/local-run.md) |
| Deployment, configuration, email, rate limits | [docs/deployment.md](docs/deployment.md) |
| Release procedure | [docs/runbooks/release.md](docs/runbooks/release.md) |
| Backup and restore | [docs/runbooks/backup-restore.md](docs/runbooks/backup-restore.md) |
| Worker queues and retention | [docs/runbooks/worker-queues.md](docs/runbooks/worker-queues.md) |
| Smoke and release-readiness checks | [docs/smoke-test.md](docs/smoke-test.md), [docs/release-readiness.md](docs/release-readiness.md) |
| Security model and reporting | [SECURITY.md](SECURITY.md) |
| Engineering case study | [docs/CASE-STUDY.md](docs/CASE-STUDY.md) |

## Current Scope

- Single deployment. V1 includes user-owned project workspaces, but not multi-tenant org / team workspaces.
- Local users with admin-created accounts, invite links, and admin-triggered reset links.
- Invite and password-reset links can be emailed. `EMAIL_PROVIDER` selects `manual` (the default: nothing is sent and the admin is handed the link), `smtp`, or `resend`. A send that fails is reported as failed and the link is still returned, so delivery never costs the invite. Configuration is in `docs/deployment.md`.
- Self-service password change for the signed-in user (POST `/api/auth/change-password`), accessible from the account popover.
- Forced password-reset accounts cannot mint normal sessions until the password is changed.
- App-wide provider accounts, managed by admins at `/admin/providers` and browsed by everyone at `/providers`. Settings → API Keys links there instead of storing local provider keys.
- Admin release-readiness surfaces for usage governance, audit events, operations health, pending approvals, and persisted agent run history.
- Custom provider base URLs are validated before save and again before runtime use. Local OpenAI-compatible endpoints are allowed for tools such as Ollama / LM Studio / vLLM; hosted providers must not target loopback, private, link-local, or reserved network addresses.
- Postgres, Redis, and MinIO as durable / runtime dependencies.

## UI Routes

| Route | What it does | Wired? |
| --- | --- | --- |
| `/` | Redirects to `/chat`. There is no separate welcome dashboard. | ✅ |
| `/login` | Local password login, invite acceptance, password-reset completion | ✅ |
| `/chat` | Empty-state greet + pill composer; restyled transcript with turn copy, markdown rendering (tables, blockquotes, images, hr, nested lists), and active-path / branch navigation; user edit-and-rerun and assistant regenerate **persist** as new sibling branches; the header shows the conversation title and model label; reads and applies the General preferences (send-on-Enter, draft autosave, token counts, composer font size); bookmarks are stored in localStorage only and are not server-backed; left rail supports conversation search, rename, archive, delete, export (md/json/txt), and share-link create/revoke; SSE streaming for normal chat; `?conversation=<id>` restores transcripts; `?prompt=<id>` opens a prompt in the composer; `?agent=<id>` runs published single-pass augmented agents with chat persistence; `?project=<id>` starts a chat owned by that project and injects its instructions; per-message timestamps; speech-recognition mic when supported | ✅ |
| `/share/[token]` | Public, read-only view of a shared conversation. The token is the sole credential and the route fails closed for a missing or revoked share. | ✅ |
| `/agents` | Library grid with deterministic avatars + Create / Search / Sort / Pin; Create modal (scratch or template); builder with provider/model/parameters, file search, file context, artifact instructions, OpenAPI actions, pre-run agent context, supported tools, ACL sharing, manual runs, and persisted run history with steps/events/usage for published single-pass augmented agents | ✅ |
| `/providers` | Model library — synced model bindings, pricing coverage, and capability metadata for every app-wide provider account, browsable by everyone. Runtime use is available for all twelve provider IDs listed above. The per-binding enable/disable toggle is shown to admins only, and the API enforces the same rule. | ✅ |
| `/admin/providers` | Admin-only provider and key governance — add/edit/delete app-wide provider accounts, rotate keys, enable/disable, set the default route, connection test, and model sync. Operator HTTPS-proxy URL / OpenAI Organization ID and manual custom-model registration were **not** added: the backend has no field or endpoint for them, so they are intentionally absent rather than faked client-side. | ✅ |
| `/projects` | User-owned project workspaces with reusable instructions, default-model readiness (the preset is shown for reference only — the projects API does not accept one), linked chat counts, create/edit/delete, workspace search, and an Open-in-chat action that starts a chat owned by the project. A project's instructions are injected as a system prelude for chats in that project. | ✅ |
| `/prompts` | Prompt Library — Add prompt modal, Browse-templates modal that creates real prompts, search + tag filter + Title / Recently-updated sort, list/grid views, star favorites (localStorage), Use in chat opens the body in the chat composer | ✅ |
| `/knowledge` | Knowledge bases — create, edit, archive, delete; drag-drop file upload with type-filtered accept; documents list with rename / delete; reembed with detailed counts; Enter-to-search retrieval plus per-result debug details for score, matched terms, source, freshness, and embedding metadata | ✅ |
| `/approvals` | User approval queue for pending agent action checkpoints, approve/reject decisions, and recent safe action activity | ✅ |
| `/admin/users` | Admin-only user management, invite links, password reset links | ✅ |
| `/admin/usage` | Usage governance with daily/user/provider/model totals, recent records, estimated/unknown-cost flags, monthly run-rate projection, and chargeback warnings | ✅ |
| `/admin/audit` | Admin audit log with actor/action/outcome/target/IP/user-agent/metadata filters and action summaries | ✅ |
| `/admin/operations` | Operations health for provider accounts, model bindings, knowledge ingestion, seven-day agent runs, job failures, and recent provider audit signals | ✅ |
| `/admin/approvals` | Admin shortcut into the actionable approval queue for pending agent approval steps across users and agents | ✅ |
| `/settings` | Account & Data (server-backed storage description, backup guidance, and an API Keys section linking to the app-wide provider accounts) and Preferences (General, Appearance/theme, informational Keyboard Shortcuts). The Cloud Sync, License Key, Text-to-speech, Voice Input, MCP, Internal Prompts, Extensions, and Proxy & Org ID stub sections were removed. Appearance uses the same persisted theme implementation as the account-popover toggle. General preferences persist to localStorage and are read and applied by `/chat` (send-on-Enter, draft autosave, token counts, composer font size). | ✅ (local preferences) |
| `/not-found`, `/global-error` | Themed error surfaces | ✅ |

## Account popover

Click the avatar / display name in the left-rail footer to open the account drop-up. It contains exactly three entries:

- **Change password** — opens a modal that calls `POST /api/auth/change-password`, verifies the current password, applies the policy, and revokes all other sessions while keeping the current one alive.
- **API Keys** — link to `/settings` → API Keys.
- **GitHub** — opens `https://github.com/packetloss404`.
- Footer: Fifty Eleven LLC © 2026 and a theme toggle. The toggle and Settings → Appearance share one persisted implementation that stores `packetchat.settings.appearance.theme` and applies `.light` to `<html>` only; `app/layout.tsx` runs a pre-hydration script that reads the same key before paint.

The settings gear (next to the popover trigger) routes to `/settings`.

## Bookmarks

The right-rail Memories / Parameters / Bookmarks drawers were removed; the shell is left rail plus content. The only surviving behavior is the per-message bookmark button in `/chat`, which reads and writes `packetchat.chat.bookmarks` in localStorage. Bookmarks are not server-backed and nothing else consumes them.

## Wiring status — what's stubbed vs wired

**Wired:**

- All auth endpoints: login, refresh, logout, invite accept, password reset complete, change password, /me.
- All conversation, project, prompt, knowledge base, agent, agent draft, agent publish, agent run, approval, admin user, admin usage, admin audit, admin operations, and admin approval endpoints.
- SSE streaming chat at `POST /api/chat`.
- Agent publish, ACL sharing, and single-pass augmented agent runs — synchronous by default, or asynchronous with `{"async": true}` (or `Prefer: respond-async`), which returns `202` and hands the run to the `agent-run` worker queue — including file search, file context injection, artifact-format instructions, calculator, hardened URL fetch, HTTPS OpenAPI actions, bounded same-owner pre-run agent context, provider streaming, run steps/events/usage, approval checkpoints, user/admin approval queues, and chat-launched run transcript persistence. Viewers can inspect shared agents, while runners/editors/owners can run them. Scheduled runs, evaluations, and true multi-step tool loops are outside V1.
- Invite and password-reset email delivery through SMTP or Resend. `manual` (the default) sends nothing. A configured provider that cannot send reports `failed` rather than passing as manual delivery, in the API response, on `/admin/users`, and in the audit event; the token and its link survive either way. There is no retry — re-issue the invite or reset to try again.
- Runtime model use is checked against enabled model bindings for chat and agent runs.
- Worker background queues: file ingestion, provider-sync model discovery, queue-durable agent runs, and scheduled retention cleanup. A provider-sync job is enqueued when an admin creates a provider account or runs a model sync; the worker registers a daily cleanup schedule on boot. Cadence, retention windows, the manual trigger, and known limitations are in `docs/runbooks/worker-queues.md`.
- Provider-account toggles persist via `providers.updateAccount` (account-level granularity), and each model binding has its own enable/disable toggle at `PATCH /api/providers/accounts/{accountId}/bindings/{bindingId}` (admin-only), surfaced in `/admin/providers` and `/providers`.
- Theme in `/settings` → Appearance and the account-popover toggle share one persisted implementation (`packetchat.settings.appearance.theme`) that toggles `.light` on `<html>`; a pre-hydration script in `app/layout.tsx` applies the stored choice before paint to avoid a dark flash. The header model pill renders the conversation title and model label published through `apps/web/src/lib/chat-header-store.ts` (a store the chat page drives; clicking the pill calls `requestModelPicker()`), falling back to the route title. The General preferences (autosave drafts, send on Enter, token counts, composer font size) persist to `localStorage` under `packetchat.settings.general.<key>` and are read and applied by the chat page; no agent-run path reads them.

**Stubbed (UI-complete, backend pending):**

- Code interpreter and MCP tools — the agent builder shows a note that MCP and code execution are not enabled; they are not rendered as selectable tools until their runtimes exist.

**Known gaps (private-first scope):**

- Bookmarks are stored in `localStorage` only and are not server-backed.
- In-chat file attachments are wired: `/chat` has a file picker and `POST /api/files/upload` accepts a chat scope without a knowledge base, injecting bounded extracted text as a system prelude for that turn.
- Retrieval uses a local-embedding fallback plus lexical scoring (`apps/web/src/app/api/knowledge/[knowledgeBaseId]/search/route.ts`), not a production embedding/vector store.
- Agent-run conversations persist a parent/active-leaf message tree like normal chat for runs created after the message-tree change; only legacy runs (written before it) are flat, so the chat page falls back to a chronological thread for those.

## Deployment Notes

- Only the `web` service should be exposed to your reverse proxy.
- Postgres, Redis, and MinIO stay private on the Compose network.
- Use immutable image tags for pilot / prod.
- Treat Compose as the supported V1 deployment shape. Kubernetes, multi-region HA, external managed databases, and SSO are not included in the V1 promise.
- Email delivery is off by default (`EMAIL_PROVIDER=manual`). Before relying on emailed invites or resets, set the SMTP or Resend credentials and a correct `APP_BASE_URL` — the link in the message is built from it — and send one invite to a real mailbox to confirm the response reports `sent`.
- Asynchronous agent runs are executed by `worker`. With Redis unreachable the run falls back to executing inside `web` and is lost if that process restarts. A run that has **started** and then gone quiet is marked `timed_out` by the next status poll once it is older than 20 minutes; a run that is still `queued` (never started) is not reaped for queue age, so a stalled queue can leave a run waiting indefinitely. Keep `worker` running, or use synchronous runs.
- The worker runs a daily retention cleanup: job failures 30 days, terminal agent runs 90 days, orphan attachments 7 days. An orphan attachment's object is deleted from MinIO before its row, so a failed object delete leaves the row in place to retry rather than stranding an unidentifiable object. Back up Postgres before the first worker restart that carries this change — the first pass deletes whatever backlog already exists.
- Run a restore drill before calling a deployment production-ready.
- Use `npm run backup`, `npm run backup:postgres`, or `npm run backup:minio` for local Compose backup artifacts before upgrades.

See `docs/deployment.md`, `docs/local-run.md`, `docs/smoke-test.md`, `docs/runbooks/worker-queues.md`, and `docs/runbooks/backup-restore.md`.

## PacketAgent integration

A private project can connect a PacketAgent deployment, start a worker run, and display the versioned Worker notifications as a threaded run card. Nothing is added to the browser: the ingest credential is shown once, and the signed Agent callback URLs are encrypted at rest and proxied by PacketChat.

1. **Create a PacketAgent product credential** (for example `pkchat...`) in PacketAgent. This is the Agent token PacketChat presents when it reads a worker deployment and activates a run. In PacketAgent: `node --import tsx src/db/cli.ts packet-product-credential issue --workspace <workspaceId> --product PacketChat` prints the `pkchat.<credentialId>.<secret>` token exactly once.
2. **Deploy and activate a worker** in PacketAgent so the workspace, deployment, and worker version exist.
3. **Create a PacketChat connection** on `/projects` for the selected project. Enter a name, the PacketAgent workspace id, an optional deployment id, the Agent base URL (an `http(s)` origin, no userinfo/query/hash), and the Agent token. PacketChat stores the Agent token encrypted and returns the ingest **endpoint URL** and **bearer token once**.
4. **Paste the endpoint and token into the Worker version's `packetchat` notification route config** in PacketAgent. The returned `routeConfig` already has the shape `{ schemaVersion: "packetagent.packetchat-route/v1", endpoint, bearerToken, ... }`.
5. **Set `callbackBaseUrl` and `callbackSecret`** in that route config to the operator's PacketAgent callback host and secret. PacketAgent puts the signed `open`/`inspect` URLs it mints into each notification; PacketChat encrypts them and fetches/redirects server-side.
6. **Rotate or revoke** the connection from the project panel. Rotating mints a new token (shown once, old one rejected immediately); revoking deletes the connection and cascades its runs and events.

Signed callback URLs are never returned to the browser or logged: `GET .../runs/{id}/inspect` and `GET .../runs/{id}/open` fetch the signed callback server-side and return only the Agent's read-only detail or plain UI URL. An expired callback returns `{ ok: false, expired: true }`, which the project panel explains honestly rather than opening a dead link. The Agent base URL and every signed callback URL are validated before use and must resolve to a public address: loopback, private, link-local, and reserved targets (including IPv4-mapped IPv6 forms) are rejected, so a connection cannot be used to reach internal services. The endpoints live under `/api/projects/{projectId}/packet-agent/` (connections, runs, inspect, open) and `/api/packet-agent/worker-notifications` (ingest).

## Front-end conventions

- Dark monochrome tokens in `apps/web/src/app/globals.css` (`--bg`, `--ink`, `--line`, etc.) plus a `.light` override.
- Canonical breakpoints at **720**, **960**, and **1200 px**. Below 720 the rails collapse and a mobile topbar overlays the left rail.
- Focus-visible outlines, `prefers-reduced-motion` honoured, `forced-colors` fallbacks for Windows High Contrast, themed `<dialog>` backdrops.
- Page shells are wrapped in `.sheet > .sheet__inner` for consistent padding + scroll behaviour.
- Icons are inline SVGs in `apps/web/src/components/icons.tsx`.
- Pages persist user-scoped UI state under `packetchat.*` localStorage keys.

## Contributing

Issues and pull requests are welcome. Read [AGENTS.md](AGENTS.md) and
[docs/git-workflow.md](docs/git-workflow.md) first. `npm run verify` must pass,
and user-visible changes need a `CHANGELOG.md` entry. Report security issues
privately, as described in [SECURITY.md](SECURITY.md).

## License

The repository does not currently declare a license, so no rights beyond those
GitHub's terms grant are given to use, copy or modify the code. Ask the owner
before reusing it.

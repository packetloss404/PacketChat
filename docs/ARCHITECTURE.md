# Architecture

PacketChat is a privately deployed, multi-user AI workspace: chat with a branch
tree, projects, prompts, knowledge bases, agents, approvals and admin
governance. It runs as two Node.js processes over three stateful services, all
under Docker Compose.

```mermaid
flowchart LR
  browser["Browser<br/>(Next.js client)"] -->|HTTPS via reverse proxy| web
  subgraph compose["Docker Compose network"]
    web["web<br/>Next.js 15 App Router<br/>UI + /api routes + SSE"]
    worker["worker<br/>BullMQ consumers"]
    pg[("Postgres 16<br/>system of record")]
    redis[("Redis 7<br/>queues + rate limits")]
    minio[("MinIO<br/>uploads / exports / artifacts")]
  end
  web --> pg
  web --> redis
  web --> minio
  worker --> pg
  worker --> redis
  worker --> minio
  web -->|streaming chat| providers["Model providers<br/>OpenAI, Anthropic, Gemini, xAI,<br/>Azure, OpenAI-compatible, ..."]
  worker -->|agent runs, model sync| providers
  web -.->|optional| packetagent["PacketAgent"]
```

Only `web` is published. Postgres, Redis and MinIO stay on the private Compose
network.

## Processes

| Process | Code | Responsibilities |
| --- | --- | --- |
| `web` | `apps/web` | Pages, every HTTP API, SSE chat streaming, auth, synchronous agent runs, the in-process fallback for async runs when Redis is unavailable |
| `worker` | `apps/worker` | Queues `file-ingestion` (extract, chunk, embed), `provider-sync` (model discovery), `agent-run` (durable async runs, approval resume), `cleanup` (daily retention at 03:15) |
| `migrate` | `packages/db/src/migrate.ts` | Applies `packages/db/src/migrations/*.sql` in order, one transaction per file. Run once per release. |

The two app processes share code through `packages/*`. The worker image runs
compiled `dist` output. The web image builds Next.js against the same packages
(see `infrastructure/docker/Dockerfile`).

## Packages

| Package | Role |
| --- | --- |
| `config` | zod-validated environment. Production and staging refuse placeholder secrets. |
| `contracts` | Shared types and zod schemas for the chat request, stream events and PacketAgent messages. `contracts/chat-tree` is the zod-free subpath for client code. |
| `db` | postgres.js client (pool of 10, `prepare: false`), audit helper, migrations |
| `auth` | Password hashing (argon2id), JWT access tokens, refresh rotation, secret envelope encryption, invite/reset email |
| `providers` | One adapter per provider ID (streaming chat, model listing, connection test), outbound URL validation, `publicOnlyFetch` |
| `agent-runtime` | `executeRun` and its database ports: run claim, lease heartbeat, steps/events, usage, `recordRunOutcome` |
| `jobs` | BullMQ queues and producers, the request-path Redis connection, rate limiting |
| `files` | S3 client, text extraction (PDF, Office, OCR), chunking, the local hybrid retrieval scorer |
| `observability` | JSON line logger |

## Key flows

**Chat turn** (`POST /api/chat`). The route validates the request and checks
that the model binding is enabled. It then writes the user message under its
parent (the message tree uses `parent_message_id` plus
`conversations.active_leaf_message_id`), streams provider deltas to the
browser as SSE, and in one transaction writes the assistant message, closes the
`conversation_runs` row and moves the active leaf. If that final write fails,
the run is marked failed and the client gets a `persist_failed` error rather
than a hung stream.

**Agent run** (`POST /api/agents/{id}/runs`). Agents are single-pass augmented:
knowledge search, file context, URL fetch, OpenAPI actions and child-agent
context are gathered before one model call. Runs are synchronous by default.
With `{"async": true}` the run is enqueued, and the worker rebuilds it from
`agent_runs` plus the pinned agent version and resolved binding. A single
conditional update out of `queued` gives exactly one executor ownership, so
retries never repeat paid provider calls. Executors renew a 30-second lease
every five seconds. Approval checkpoints pause a run in `waiting_input`, and
approving resumes it through the queue. Every path writes the conversation
reply through `recordRunOutcome`, which serialises per run and skips
duplicates.

**Knowledge ingestion.** An upload stores the object in MinIO and creates a
`knowledge_documents` row in `queued`, then enqueues `file-ingestion`. The
worker extracts text, chunks it, computes a versioned 256-dimension local
feature-hash embedding, and inserts the chunks in batches. Retrieval combines
that vector with BM25-style lexical scoring. It is deliberately labelled
non-neural; pgvector and neural embeddings are on the backlog.

## Data model (abridged)

- Identity: `users`, `password_credentials`, `sessions`, `refresh_tokens`,
  `invite_tokens`, `password_reset_tokens`, `audit_events`
- Chat: `conversations`, `messages` (tree), `conversation_runs`,
  `conversation_shares`, `attachments`
- Workspace: `projects`, `prompt_templates`, `prompt_versions`,
  `knowledge_bases`, `knowledge_documents`, `knowledge_chunks`, `retrieval_runs`
- Agents: `agents`, `agent_drafts`, `agent_versions`, `agent_permissions`,
  `agent_knowledge_bindings`, `agent_tool_bindings`, `agent_runs`,
  `agent_run_steps`, `agent_run_events`
- Providers: `provider_accounts`, `provider_credentials` (encrypted),
  `model_catalog`, `model_account_bindings`, `usage_records`
- Operations: `job_failures`, `announcements`, `_migrations`
- Integration: `packet_agent_connections`, `packet_agent_runs`,
  `packet_agent_run_events` (0010)
- Reserved, not yet used by the app: `model_presets`, `tools`, `tool_versions`

jsonb columns hold objects and arrays written with `sql.json`. Migration 0013
repaired rows written before 0.2.0 that had been stored as JSON strings.

## Security boundaries

See `SECURITY.md`. In short: server-side authorization on every route,
encrypted credentials, connect-time SSRF checks for user-supplied URLs, rate
limits keyed by user or trusted client IP, and page and API security headers.
Pages get a Content-Security-Policy whose `script-src` allows only scripts
carrying a per-request nonce; `src/middleware.ts` issues it (`src/lib/csp.ts`),
Next applies it to its own scripts, and the root layout reads it from the
`x-nonce` request header for the theme script. Remote images in model output
are click-to-load (`src/lib/markdown.tsx`), so injected content cannot use an
image URL to send conversation data out.

## Decisions and trade-offs

- **Stay on a lean Next.js + Postgres stack rather than fork LibreChat**
  (2026-09-21, recorded in `BACKLOG.md`). It keeps foreign keys, transactions
  and advisory locks and avoids operating MongoDB, Meilisearch and a Python
  RAG service. The cost is building parity features deliberately.
- **Single-pass agents for V1.** One model call per run is easy to budget,
  audit and approve. A model-driven multi-step tool loop is deferred until its
  contracts are explicit.
- **Exactly-once execution over automatic recovery.** A run whose executor dies
  mid-flight is reconciled to `timed_out`, never re-executed, because
  re-running would repeat paid and possibly side-effecting calls.
- **Local, non-neural retrieval by default.** It needs no external embedding
  service and no extension, at the cost of semantic recall.
- **Compose as the deployment shape.** Kubernetes, multi-region HA, managed
  databases and SSO are outside V1.

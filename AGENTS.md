# AGENTS.md

Guidance for AI coding agents (and people) working in this repository. Read
`README.md` for what PacketChat does and `docs/ARCHITECTURE.md` for how it is
put together.

## Layout

- `apps/web`: Next.js 15 App Router. It holds the UI and every HTTP API
  (`src/app/api/**/route.ts`). Shared server helpers live in `src/lib`.
- `apps/worker`: BullMQ worker for file ingestion, provider sync, agent runs
  and scheduled cleanup.
- `packages/*`: TypeScript libraries shared by web and worker: `agent-runtime`,
  `auth`, `config`, `contracts`, `db` (SQL migrations plus the migrator),
  `files`, `jobs`, `observability` and `providers`.
- `infrastructure/`: Docker Compose, the multi-stage Dockerfile and a systemd
  unit. Compose is the supported deployment shape.
- `tests/e2e`: Playwright browser tests that run against a live stack.
- `docs/`: operator and developer documentation. `docs/runbooks/` covers
  release, backup/restore and worker queues.

## Commands (verified)

```shell
npm ci                 # install (Node >= 22, npm >= 10)
npm run verify         # typecheck + JS syntax + SQL json guard + unit tests
npm run build          # worker + web production builds
npm run audit:prod     # fails on high-severity production advisories
```

Database-backed tests skip themselves unless `TEST_DATABASE_URL` is set. A
disposable Postgres is enough:

```shell
docker run -d --name pc-test-pg -e POSTGRES_USER=packetchat -e POSTGRES_PASSWORD=packetchat -e POSTGRES_DB=packetchat -p 55432:5432 postgres:16-bookworm
# Then set TEST_DATABASE_URL, DATABASE_URL and PACKETCHAT_AUTH_DB_TEST=1
# (see the env block in .github/workflows/ci.yml for the full list) and run:
npm run db:migrate
npm test
```

The full stack and browser tests are covered in `docs/local-run.md` and
`docs/git-workflow.md` (`npm run compose:up`, `npm run compose:migrate`,
`npm run smoke`, `npm run test:e2e`).

## Rules that are easy to break

- **jsonb writes go through `sql.json(value)`.** Never write
  `${JSON.stringify(value)}::jsonb` or any `${...}::jsonb`. postgres.js
  serialises a jsonb-typed parameter itself, so the value would be stored as a
  JSON string (the 0.2.0 data bug that migration 0013 repaired).
  `npm run lint` enforces this through `scripts/lint-sql-json.mjs`.
- **Migrations are append-only.** Add `packages/db/src/migrations/NNNN_name.sql`
  with the next number, and never edit one that has shipped. The runner wraps
  each file in a transaction, so `CREATE INDEX CONCURRENTLY` is not available.
  Migrations must be safe on a live database or say otherwise in CHANGELOG.
- **Ids from clients are validated before they reach SQL.** Use `isUuid` from
  `@packetchat/contracts` (or `z.guid()` in a zod schema). A malformed uuid otherwise makes
  Postgres raise `22P02`, which surfaces as a 500.
- **Outbound requests to user-supplied URLs use `publicOnlyFetch`** from
  `@packetchat/providers`. It checks addresses at connect time. Do not call
  `fetch` directly on a user-controlled host.
- **Conversation outcomes for agent runs go through `recordRunOutcome`.** It
  takes a per-run lock and is idempotent.
- **Client bundles must not import the `@packetchat/contracts` root.** The root
  builds zod schemas at import time. Client code imports pure subpaths such as
  `@packetchat/contracts/chat-tree`. The Dockerfile keeps subpath exports when
  it rewrites package exports to `dist`.
- **Ownership checks on every by-id route.** Filter by `owner_user_id`, or use
  `getAgentAccess` for agents. Admin routes use `requireAdminOrJson`.
- **No secrets in the repo, logs or responses.** `.env` is ignored, and
  `.env.example` holds placeholders only. Provider keys and PacketAgent
  credentials are encrypted at rest with `encryptJsonSecret`.

## Change hygiene

- Work on a branch (`<agent>/<topic>`), and keep `main` releasable.
- Update `CHANGELOG.md` (under `## Unreleased`) for user-visible or operational
  changes, and `BACKLOG.md` when you finish, defer or discover work.
- Add a regression test next to the code you fix: `*.test.ts` for units, and
  `*.integration.test.ts` under `packages/db/test` for real SQL.
- Windows checkouts use `core.autocrlf=true`. The index stores LF, and mixed
  endings in the working copy are normalised on commit.
- The Compose file reads `../../.env` directly, and `docker compose` defaults
  to project `packetchat`. To test against a throwaway stack without touching
  an existing one, use a separate worktree with its own `.env`, plus
  `-p <other-project>` and a distinct `PACKETCHAT_IMAGE_TAG` and
  `PACKETCHAT_WEB_PORT`.

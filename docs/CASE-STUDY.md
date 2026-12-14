# Case study: PacketChat 0.2.0 modernization

PacketChat is a personal project: a self-hosted, multi-user AI workspace that
one operator runs with Docker Compose for a small private group. It is
pre-1.0. Nothing here describes production adoption or customer usage. This
document covers the engineering review and hardening pass that produced
release 0.2.0 (December 2026), and what it found and changed.

## Starting point

- A Next.js 15 web app, a BullMQ worker, and nine shared TypeScript packages
  over Postgres 16, Redis 7 and MinIO. See `docs/ARCHITECTURE.md`.
- Feature-rich: a chat branch tree, twelve provider adapters, knowledge
  ingestion with OCR, single-pass agents with approvals and durable async
  runs, an admin governance console, and a PacketAgent integration.
- Baseline (`589784e`): lint and typecheck clean, 281 unit tests passing with
  29 database tests skipped (310 of 310 with a database), production build
  green, CI green. `npm audit --omit=dev` reported 1 high, 2 moderate and 1 low
  advisory.

A green baseline did not mean the system was correct. Most of the real defects
below were invisible to the existing tests, because those tests exercised the
database through fakes.

## Method

1. **Parallel independent review.** Five reviewers each covered one area
   (correctness/architecture, security, performance, UI/accessibility,
   tests/docs) by reading code, and every finding had to cite file and line
   evidence. The reports were triaged rather than accepted wholesale. For
   example, the "toggle shown to non-admins" issue had already been fixed.
2. **Evidence before change.** The highest-severity claim was reproduced
   against a disposable Postgres before any code moved.
3. **Fix, test, then a second set of eyes.** After implementation, three fresh
   reviewers read only the diff. They found one Critical and several High
   regressions in the new code, all fixed before merge.
4. **Run the real thing.** The Compose images were built and run under an
   isolated project name and port, then checked with smoke tests, the
   Playwright suite, targeted API probes and an upgrade test against data
   written by the previous release's code.

## Findings and decisions

### 1. Most stored JSON was a JSON string, not an object (critical, data integrity)

**Problem.** Every jsonb write used ``${JSON.stringify(value)}::jsonb``. With
postgres.js, the `::jsonb` cast types the parameter as jsonb, and the driver
then serialises it again. Postgres stored `"{\"a\":1}"`, a string, rather than
`{"a":1}`. Sixty writes were affected, across agent specs, message
content, run steps, attachment and knowledge metadata, embeddings, prompts and
usage. Reads in JavaScript mostly happened to work, because a string came back
and was displayed or passed along. SQL that looked inside the values silently
matched nothing:

- `metadata->>'extractedText'` was null, so chat attachments contributed no
  text to the model.
- `metadata->>'agentRunId'` was null, so the duplicate-reply guard for agent
  runs never fired.
- `column || patch` on a string produced a two-element array instead of a
  merged object.
- A spec published through the API stored `providerAccountId` inside a string,
  so those agents could not run.

A previous fix had found the same pattern in provider credentials and patched
those two writes alone.

**Verification.** A three-line script against a disposable Postgres showed
`jsonb_typeof(${JSON.stringify(x)}::jsonb)` returning `string` and
`jsonb_typeof(${sql.json(x)})` returning `object`.

**Solution.**
- All 60 writes now use `sql.json(value)`. A codemod made most of the
  changes and placed the type import; the rest were done by hand, and every
  changed site was reviewed.
- Migration `0013` repairs existing rows:
  - It decodes string-wrapped values in every jsonb column, repeatedly, for
    specs that had been encoded twice.
  - It merges the `[string, object]` arrays produced by `||` updates back into
    one object, for the four columns written that way.
  - It decodes the nested `manifest.spec`.
  - Genuine strings and arrays are left alone, and re-running it is a no-op.
- A lint rule (`scripts/lint-sql-json.mjs`, part of `npm run lint`) fails on
  any `${...}::jsonb` template parameter. When it was first run it immediately
  found the demo seed script, which had the same bug.

**Trade-off.** The repair could not be a pure schema migration. It rewrites
data, and the only exact inverse is the pre-upgrade backup, so the upgrade
notes require that backup. Unwrapping is limited to values that decode to an
object or array, so a column that legitimately holds a string is never
reinterpreted.

**Evidence.**
- `packages/db/test/jsonb-storage.integration.test.ts` pins the write path and
  the repair.
- An upgrade test applied migrations 0001–0012 to an empty database and ran
  the *previous release's* seed script, giving 7 column groups stored as
  `string`. It then applied 0013 and 0014; every group read back as `object`
  or `array`, including `agent_versions.manifest.spec`.

### 2. DNS rebinding around the SSRF guard (high, security)

**Problem.** Agent URL fetch, OpenAPI actions and PacketAgent calls resolved
the host, rejected private addresses, and then called `fetch`, which resolved
the name *again*. A host with a short TTL could pass the check with a public
address and connect to a private one: internal services, MinIO or cloud
metadata. A logged-in user could then read the response back.

**Solution.** `publicOnlyFetch` uses undici with a `connect.lookup` hook that
checks every address the socket is about to use, plus a pre-check for literal
IPs (which skip lookup). Redirects are never followed. The second review then
widened the address classifier to the IPv6 transition ranges that embed an
IPv4 target (NAT64, 6to4, Teredo, IPv4-compatible) and to all of `fe80::/10`.

**Trade-off.** Admin-configured provider base URLs keep using the global fetch
with a pre-check. They are operator-controlled, and local OpenAI-compatible
endpoints are allowed on purpose, so a public-only transport would break a
supported setup.

### 3. Rate limits bypassable through X-Forwarded-For (medium, security)

The client IP was taken from the **first** `X-Forwarded-For` entry, which the
client controls, so each request could pick its own rate-limit bucket. It now
uses the entry the trusted proxy appended (`APP_TRUSTED_PROXY_HOPS`), drops
ports, and ignores non-IP values.

My first attempt also changed the example default to `APP_TRUSTED_PROXY=false`.
The security re-review showed that this put every anonymous login and token
refresh into one shared bucket, which let a single client lock everyone out.
The default was restored, and the exposure requirement is now documented
instead. This is a concrete case of a well-meant hardening change creating a
denial-of-service vector.

### 4. Correctness defects found by review

- **Model refresh re-enabled models an admin had disabled.** The first fix
  overcorrected. A partial provider listing could then switch models off
  permanently. The final design marks bindings the refresh retires
  (`retiredBySync`) and re-enables only those, while an empty listing retires
  nothing.
- **A synchronous agent run could post two replies** when a cancel raced a
  failure. Every path now records outcomes through one locked, idempotent
  writer.
- **Malformed ids produced 500s.** A live probe of all 33 dynamic API routes
  found 28 handlers passing a malformed id into a uuid column, where Postgres
  raises `22P02`. Middleware now answers these with a 404, and a test walks the
  route tree so a new `[id]` route cannot be added without coverage.
- **A failed save at the end of a streamed reply** left the run `running` and
  the stream hanging. The client now gets a `persist_failed` error.
- **"New chat" did not reset an open conversation**, because the page is not
  remounted on a query-string change. The first fix introduced a race:
  resetting mid-stream let the settling turn reload the old tree into the new
  chat. The final fix gives each turn a generation, and leaving the
  conversation invalidates it.

### 5. A regression caught only by running the stack

Disabling ioredis's offline queue on the request-path connection, so that
Redis outages fail fast instead of replaying stale commands later, made every
command sent before the connection was `ready` fail. That included the
worker's boot-time health check. **The worker would have exited on every
start.** The unit tests passed. The second review flagged it, and the fix (a
bounded wait for readiness) was confirmed by the worker logging `Cleanup
schedule registered` on the rebuilt stack.

A related near-miss: adding `/api` to the middleware matcher made Next.js copy
every request body, and that copy stops at 10 MiB, so uploads between 10 and
50 MiB would have been truncated. The upload route is excluded from the
matcher, and a live 12 MiB upload was verified. It ingested into 486 chunks
through the new batched insert.

## Performance

| Change | Evidence |
| --- | --- |
| `/chat` stopped importing the zod-bearing `@packetchat/contracts` root | `next build`: page JS **34.9 kB → 22.6 kB**, first-load JS **147 kB → 135 kB** |
| Streamed deltas applied once per animation frame; message bodies memoised | Removes a full transcript re-render and re-parse per token (code-level; not benchmarked) |
| Migration `0014`: 9 indexes, including the first on `usage_records` | The run-detail poll and cascade deletes no longer scan the table (verified by reading the query shapes; not benchmarked) |
| Session `last_seen_at` written at most once a minute | Removes a row write per authenticated API request |
| Knowledge chunks inserted 200 per statement | 486-chunk ingestion verified on the live stack |

Only the bundle sizes were measured before and after. The other rows are
code-level changes whose effect is argued from the query shapes, not
benchmarked.

## Validation at release

- `npm run verify`: lint, the SQL guard and 324 tests, 0 failures, run with a
  database (baseline: 310). The new tests cover jsonb storage and repair,
  connect-time address checks, forwarded-IP parsing, Redis readiness, worker
  shutdown, path-id coverage and the staging config rule.
- `npm run build`; Docker images built for `web`, `worker` and `migrate`.
- On the isolated Compose stack: `/api/readyz` reports `version: 0.2.0`;
  `npm run smoke` passes with authenticated CRUD, knowledge upload and search;
  the Playwright suite passes (31 tests); the malformed-id probe reports no
  5xx; a request declaring a body over 8 MiB returns `413`; security headers are present on pages.
- `npm audit --omit=dev`: **0 vulnerabilities** (from 1 high, 2 moderate,
  1 low).

## What remains

`BACKLOG.md` → "Status at 0.2.0" lists the open items, mainly:

- a nonce-based script CSP;
- click-to-load remote images in model output;
- a worker sweep for runs left behind by a crashed worker;
- a knowledge-search prefilter in Postgres;
- a smaller web image built from Next's standalone output;
- replacing the MinIO image that can no longer be pulled.

## Lessons

- **Tests that fake the database cannot catch serialisation bugs.** One real
  integration test that asked Postgres for `jsonb_typeof` would have caught a
  defect that touched 60 writes.
- **Fix the class, then guard it.** The previous fix patched two instances of
  the same bug. This one fixed all instances, repaired the data and added a
  lint rule that immediately found another.
- **Hardening changes need adversarial review as well.** Both regressions
  that would have shipped (the worker boot failure and the shared login
  bucket) came from security and reliability fixes, not features.
- **Run the artifact.** Two of the most serious problems would only have shown
  up in a running container: the worker crash loop and upload truncation.

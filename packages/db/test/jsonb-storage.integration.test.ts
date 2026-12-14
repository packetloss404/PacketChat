import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { createTestDatabase, hasTestDatabase, skipWithoutDatabase, type TestDatabase } from "./integration-helpers";

// Until 0.2.0 most jsonb writes used `${JSON.stringify(value)}::jsonb`, which
// postgres.js serialises a second time, so Postgres stored a JSON string rather
// than the object. These tests pin the correct write path and the 0013 repair of
// rows written the old way.

const repairMigration = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "src",
  "migrations",
  "0013_unwrap_stringified_jsonb.sql"
);

let db: TestDatabase | undefined;

before(async () => {
  if (!hasTestDatabase) return;
  db = await createTestDatabase();
});

after(async () => {
  await db?.close();
});

test("sql.json stores an object; a stringified parameter stores a string", skipWithoutDatabase, async () => {
  const sql = db!.sql;
  const [row] = await sql<{ good: string; legacy: string }[]>`
    select
      jsonb_typeof(${sql.json({ a: 1 })}) as good,
      jsonb_typeof(${JSON.stringify({ a: 1 })}::jsonb) as legacy
  `;
  assert.equal(row!.good, "object");
  // Documents the trap the codebase used to fall into. If postgres.js ever
  // stops double-encoding, this flips and the repair migration becomes moot.
  assert.equal(row!.legacy, "string");
});

async function seedLegacyRows() {
  const sql = db!.sql;
  const [user] = await sql<{ id: string }[]>`
    insert into users (email, display_name, role, status)
    values (${`${randomUUID()}@example.test`}, 'Legacy', 'user', 'active')
    returning id
  `;
  const userId = user!.id;
  const [agent] = await sql<{ id: string }[]>`
    insert into agents (owner_user_id, name, description, status)
    values (${userId}, 'Legacy agent', 'fixture', 'active')
    returning id
  `;
  // Published specs could be encoded twice: publish stringified a value that
  // the draft writer had already stored as a string.
  const spec = { providerAccountId: randomUUID(), model: "m" };
  const doubleEncoded = JSON.stringify(JSON.stringify(spec));
  const [version] = await sql<{ id: string }[]>`
    insert into agent_versions (agent_id, owner_user_id, version_number, spec, manifest, content_hash)
    values (${agent!.id}, ${userId}, 1, ${doubleEncoded}::jsonb, ${JSON.stringify({ spec: JSON.stringify(spec) })}::jsonb, ${randomUUID()})
    returning id
  `;
  // `metadata || ${patch}` on a string produced an array of the string and the patch.
  const [attachment] = await sql<{ id: string }[]>`
    insert into attachments (owner_user_id, bucket, object_key, file_name, status, metadata)
    values (
      ${userId}, 'b', ${randomUUID()}, 'a.txt', 'ready',
      ${JSON.stringify({ extractedText: "hello" })}::jsonb || ${sql.json({ chunkCount: 2 })}
    )
    returning id
  `;
  // A genuine string value and a genuine array of objects must survive untouched.
  const [plain] = await sql<{ id: string }[]>`
    insert into attachments (owner_user_id, bucket, object_key, file_name, status, metadata)
    values (${userId}, 'b', ${randomUUID()}, 'b.txt', 'ready', ${sql.json("just text")})
    returning id
  `;
  const [list] = await sql<{ id: string }[]>`
    insert into attachments (owner_user_id, bucket, object_key, file_name, status, metadata)
    values (${userId}, 'b', ${randomUUID()}, 'c.txt', 'ready', ${sql.json([{ a: 1 }, { b: 2 }])})
    returning id
  `;
  return { versionId: version!.id, spec, attachmentId: attachment!.id, plainId: plain!.id, listId: list!.id };
}

test("0013 unwraps stringified values and merges concatenated patches", skipWithoutDatabase, async () => {
  const sql = db!.sql;
  const seeded = await seedLegacyRows();

  const before = await sql<{ t: string }[]>`select jsonb_typeof(spec) as t from agent_versions where id = ${seeded.versionId}`;
  assert.equal(before[0]!.t, "string");

  const migration = await readFile(repairMigration, "utf8");
  await sql.begin(async (tx) => {
    await tx.unsafe(migration);
  });

  const [version] = await sql<{ spec: Record<string, unknown>; manifest: Record<string, unknown> }[]>`
    select spec, manifest from agent_versions where id = ${seeded.versionId}
  `;
  assert.deepEqual(version!.spec, seeded.spec);
  assert.deepEqual(version!.manifest, { spec: seeded.spec }, "the manifest's nested spec is decoded too");

  const [merged] = await sql<{ metadata: Record<string, unknown> }[]>`
    select metadata from attachments where id = ${seeded.attachmentId}
  `;
  assert.deepEqual(merged!.metadata, { extractedText: "hello", chunkCount: 2 });

  const [plain] = await sql<{ metadata: unknown }[]>`select metadata from attachments where id = ${seeded.plainId}`;
  assert.equal(plain!.metadata, "just text");

  const [list] = await sql<{ metadata: unknown }[]>`select metadata from attachments where id = ${seeded.listId}`;
  assert.deepEqual(list!.metadata, [{ a: 1 }, { b: 2 }]);

  // Re-running is a no-op.
  await sql.begin(async (tx) => {
    await tx.unsafe(migration);
  });
  const [again] = await sql<{ spec: Record<string, unknown> }[]>`select spec from agent_versions where id = ${seeded.versionId}`;
  assert.deepEqual(again!.spec, seeded.spec);
});

// Fails when a SQL template casts a parameter to jsonb: `${value}::jsonb`.
//
// The cast makes Postgres type the parameter as jsonb, and postgres.js then runs
// its jsonb serializer on it. A value that was already JSON.stringify'd is
// therefore encoded twice and stored as a JSON *string* instead of the object -
// the bug fixed in 0.2.0 by migration 0013. Write jsonb with `sql.json(value)`
// (no cast). Literal casts such as '{}'::jsonb are fine and are not matched.
import { spawnSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";

const listed = spawnSync("git", ["ls-files", "*.ts", "*.tsx", "*.mjs"], { encoding: "utf8" });
if (listed.status !== 0) throw new Error(listed.stderr || "git ls-files failed");

const files = listed.stdout
  .split(/\r?\n/)
  .map((file) => file.trim())
  .filter((file) => file && existsSync(file) && !file.includes("/test/") && !file.endsWith(".test.ts") && file !== "scripts/lint-sql-json.mjs");

// `${ ... }::jsonb`, allowing the expression to span lines.
const pattern = /\$\{(?:[^`{}]|\{[^`{}]*\})*\}\s*::\s*jsonb/g;
const problems = [];
for (const file of files) {
  const source = readFileSync(file, "utf8");
  for (const match of source.matchAll(pattern)) {
    // Only report when the match stays inside one template expression.
    if (match[0].includes("`")) continue;
    const line = source.slice(0, match.index).split("\n").length;
    problems.push(`${file}:${line}`);
  }
}

if (problems.length > 0) {
  console.error("A template parameter is cast with ::jsonb - write jsonb with sql.json(value) instead:");
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}
console.log(`SQL json writes ok (${files.length} files)`);

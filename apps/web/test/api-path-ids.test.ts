import assert from "node:assert/strict";
import { readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { hasMalformedPathId } from "../src/lib/api-path-ids";

const ID = "11111111-1111-4111-8111-111111111111";

test("malformed uuid segments on id routes are detected", () => {
  for (const path of [
    "/api/conversations/abc",
    "/api/conversations/abc/messages",
    `/api/conversations/${ID}/share/nope`,
    "/api/knowledge/abc/documents",
    `/api/knowledge/${ID}/documents/x`,
    "/api/projects/abc/packet-agent/runs",
    `/api/projects/${ID}/packet-agent/connections/x/rotate`,
    "/api/prompts/undefined",
    "/api/agents/abc/runs",
    `/api/agents/${ID}/runs/abc`,
    "/api/providers/accounts/abc/key",
    `/api/providers/accounts/${ID}/bindings/abc`,
    "/api/admin/users/abc/password-reset",
    "/api/approvals/abc"
  ]) {
    assert.equal(hasMalformedPathId(path), true, path);
  }
});

test("well-formed ids, static routes and non-uuid params pass through", () => {
  for (const path of [
    `/api/conversations/${ID}/messages`,
    `/api/conversations/${ID}/share/${ID}`,
    `/api/projects/${ID}/packet-agent/runs/${ID}/open`,
    `/api/providers/accounts/${ID}/bindings/${ID}`,
    "/api/conversations",
    "/api/providers/openai/models",
    "/api/providers/accounts",
    "/api/share/opaque-token-value",
    "/api/admin/users",
    "/api/auth/login"
  ]) {
    assert.equal(hasMalformedPathId(path), false, path);
  }
});

test("every dynamic API route segment is either covered or a known non-uuid param", () => {
  // Guards against adding a new [id] route without teaching the middleware.
  const apiRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "app", "api");
  const nonUuidParams = new Set(["providerId", "token"]);
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((entry) => {
      const full = join(dir, entry);
      return statSync(full).isDirectory() ? walk(full) : entry === "route.ts" ? [dir] : [];
    });
  for (const dir of walk(apiRoot)) {
    const route = "/api/" + relative(apiRoot, dir).split(/[\\/]/).join("/");
    const params = [...route.matchAll(/\[([^\]]+)\]/g)].map((match) => match[1]!);
    const uuidParams = params.filter((param) => !nonUuidParams.has(param));
    if (uuidParams.length === 0) continue;
    // Replace only the last uuid param with a bad value; the rest stay valid.
    let replaced = 0;
    const path = route.replace(/\[([^\]]+)\]/g, (_all, name: string) => {
      if (nonUuidParams.has(name)) return "openai";
      replaced += 1;
      return replaced === uuidParams.length ? "bad" : ID;
    });
    assert.equal(hasMalformedPathId(path), true, `${route} is not covered by api-path-ids.ts`);
  }
});

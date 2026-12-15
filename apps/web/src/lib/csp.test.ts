import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPageCsp, createNonce } from "./csp";

function directives(policy: string): Map<string, string[]> {
  return new Map(
    policy.split(";").map((part) => {
      const [name, ...values] = part.trim().split(/\s+/);
      return [name, values] as const;
    })
  );
}

test("createNonce returns 128 random bits, base64 encoded, different every call", () => {
  const seen = new Set<string>();
  for (let i = 0; i < 50; i += 1) {
    const nonce = createNonce();
    assert.match(nonce, /^[A-Za-z0-9+/]{22}==$/);
    seen.add(nonce);
  }
  assert.equal(seen.size, 50);
});

test("the page policy allows scripts only by nonce, with strict-dynamic for Next's chunk loader", () => {
  const policy = directives(buildPageCsp("abc123"));
  assert.deepEqual(policy.get("script-src"), ["'self'", "'nonce-abc123'", "'strict-dynamic'"]);
  assert.equal(policy.get("script-src")?.includes("'unsafe-inline'"), false);
  assert.equal(policy.get("script-src")?.includes("'unsafe-eval'"), false);
});

test("the page policy keeps the 0.2.0 framing, base, object and form directives", () => {
  const policy = directives(buildPageCsp("n"));
  assert.deepEqual(policy.get("frame-ancestors"), ["'self'"]);
  assert.deepEqual(policy.get("base-uri"), ["'self'"]);
  assert.deepEqual(policy.get("object-src"), ["'none'"]);
  assert.deepEqual(policy.get("form-action"), ["'self'"]);
});

test("style-src allows inline styles and carries no nonce (a nonce would disable 'unsafe-inline')", () => {
  const styles = directives(buildPageCsp("n")).get("style-src") ?? [];
  assert.deepEqual(styles, ["'self'", "'unsafe-inline'"]);
});

test("development adds unsafe-eval for React's dev build, production never does", () => {
  assert.equal(directives(buildPageCsp("n", { dev: true })).get("script-src")?.includes("'unsafe-eval'"), true);
  assert.equal(directives(buildPageCsp("n", { dev: false })).get("script-src")?.includes("'unsafe-eval'"), false);
});

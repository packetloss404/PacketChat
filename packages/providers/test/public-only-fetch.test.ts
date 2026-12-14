import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { publicOnlyLookup, PublicOnlyFetchError } from "../src/provider-http";
import { publicOnlyFetch } from "../src/index";

// A local server stands in for an internal service. publicOnlyFetch must never
// reach it, whether it is named by a literal address or by a host name that
// resolves to loopback at connect time (the DNS-rebinding case).

let server: Server;
let port = 0;
let hits = 0;

before(async () => {
  server = createServer((_request, response) => {
    hits += 1;
    response.end("internal");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test("literal loopback, private and mapped addresses are refused before any request", async () => {
  for (const url of [
    `http://127.0.0.1:${port}/`,
    "http://10.0.0.1/",
    "http://169.254.169.254/latest/meta-data/",
    "http://[::ffff:127.0.0.1]/",
    "http://[::127.0.0.1]/",
    "http://[64:ff9b::a00:1]/",
    "http://[2002:a00:1::1]/",
    "http://[2001:0:4136:e378::1]/",
    "http://[fec0::1]/",
    "http://[febf::1]/",
    `http://localhost:${port}/`
  ]) {
    await assert.rejects(publicOnlyFetch(url), PublicOnlyFetchError, url);
  }
  assert.equal(hits, 0);
});

test("the connect-time lookup refuses a name that resolves to loopback", async () => {
  // `localhost` resolves through the OS resolver to 127.0.0.1 / ::1, which is
  // exactly what a rebinding name returns on its second lookup.
  const error = await new Promise<unknown>((resolve) => {
    publicOnlyLookup("localhost", {}, (lookupError) => resolve(lookupError));
  });
  assert.ok(error instanceof PublicOnlyFetchError);

  const all = await new Promise<unknown>((resolve) => {
    publicOnlyLookup("localhost", { all: true }, (lookupError) => resolve(lookupError));
  });
  assert.ok(all instanceof PublicOnlyFetchError);
});


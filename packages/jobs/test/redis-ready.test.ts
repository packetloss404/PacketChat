import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { waitForRedisReady } from "../src/index";

// The command connection has ioredis's offline queue disabled, so a command
// sent while it is still connecting is rejected outright. Before 0.2.0 shipped,
// that made the worker's boot-time Redis check fail on every start.

function fakeConnection(status: string) {
  return Object.assign(new EventEmitter(), { status });
}

test("resolves immediately when the connection is already ready", async () => {
  await waitForRedisReady(fakeConnection("ready"), 10);
});

test("waits for a connecting connection to become ready", async () => {
  const connection = fakeConnection("connecting");
  const waiting = waitForRedisReady(connection, 1_000);
  setTimeout(() => {
    connection.status = "ready";
    connection.emit("ready");
  }, 5);
  await waiting;
  assert.equal(connection.listenerCount("ready"), 0, "the ready listener is removed");
});

test("rejects after the timeout when Redis never becomes ready", async () => {
  const connection = fakeConnection("reconnecting");
  await assert.rejects(waitForRedisReady(connection, 20), /not ready within 20ms/);
  assert.equal(connection.listenerCount("ready"), 0, "a timed-out wait does not leak a listener");
});

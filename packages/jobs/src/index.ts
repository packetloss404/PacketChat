import { Queue, Worker, type Processor } from "bullmq";
import { createHash, randomUUID } from "node:crypto";
import IORedis from "ioredis";
import { getConfig } from "@packetchat/config";

export const queueNames = {
  providerSync: "provider-sync",
  fileIngestion: "file-ingestion",
  agentRun: "agent-run",
  cleanup: "cleanup"
} as const;

export type FileIngestionJob = {
  documentId: string;
  knowledgeBaseId: string;
  ownerUserId: string;
  attachmentId: string;
};

export type RateLimitAlgorithm = "fixed-window" | "sliding-window";

export type RateLimitInput = {
  namespace: string;
  identifier: string;
  limit: number;
  windowSeconds: number;
  algorithm?: RateLimitAlgorithm;
};

export type RateLimitResult = {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAt: Date;
  retryAfterSeconds: number;
};

let connection: IORedis | undefined;
let commandConnection: IORedis | undefined;
const queues = new Map<string, Queue>();

function rateLimitKey(namespace: string, identifier: string, windowId?: number) {
  const safeNamespace = namespace.replace(/[^a-zA-Z0-9:_-]/g, "_");
  const identityHash = createHash("sha256").update(identifier).digest("hex");
  return ["packetchat", "rate-limit", safeNamespace, identityHash, windowId].filter((part) => part !== undefined).join(":");
}

/**
 * The blocking connection BullMQ Workers need: `maxRetriesPerRequest: null` and
 * the offline queue on, so a worker rides out a Redis restart. Only Workers use
 * it.
 */
export function getRedisConnection(): IORedis {
  if (!connection) {
    connection = new IORedis(getConfig().REDIS_URL, { maxRetriesPerRequest: null });
  }

  return connection;
}

/**
 * The connection for request-path commands: queue producers, rate limiting and
 * the readiness probe. With the offline queue off, a command issued while Redis
 * is unreachable fails at once instead of being buffered. Buffering only moved
 * the failure: a caller timed out and reported the enqueue as failed, and then
 * the buffered command replayed when Redis returned (an ingestion job for a
 * file the route had already deleted, a burst of stale rate-limit hits), and
 * the buffer grew for the length of the outage.
 */
export function getRedisCommandConnection(): IORedis {
  if (!commandConnection) {
    commandConnection = new IORedis(getConfig().REDIS_URL, {
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1
    });
    // Without a listener ioredis logs every failed reconnect as an unhandled
    // error event. Callers already see the failure on the command itself.
    commandConnection.on("error", () => {});
  }

  return commandConnection;
}

type ReadyEmitter = {
  status: string;
  on(event: "ready", listener: () => void): unknown;
  off(event: "ready", listener: () => void): unknown;
};

/**
 * Resolves once `connection` is ready, or rejects after `timeoutMs`.
 *
 * With the offline queue off, ioredis rejects any command sent before the
 * connection reaches `ready` (at process start and during every reconnect)
 * instead of holding it. Commands on the command connection therefore wait for
 * readiness first, and the wait is bounded so an outage still fails fast.
 */
export function waitForRedisReady(connection: ReadyEmitter, timeoutMs: number): Promise<void> {
  if (connection.status === "ready") return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const onReady = () => {
      clearTimeout(timer);
      connection.off("ready", onReady);
      resolve();
    };
    const timer = setTimeout(() => {
      connection.off("ready", onReady);
      reject(new Error(`Redis was not ready within ${timeoutMs}ms`));
    }, timeoutMs);
    connection.on("ready", onReady);
  });
}

// The readiness probe and the worker's boot check can afford a longer wait
// than a rate-limit check on a request path.
const REDIS_CHECK_READY_TIMEOUT_MS = 5_000;
const RATE_LIMIT_READY_TIMEOUT_MS = 1_500;

async function readyCommandConnection(timeoutMs: number): Promise<IORedis> {
  const connection = getRedisCommandConnection();
  await waitForRedisReady(connection, timeoutMs);
  return connection;
}

// Producers must never block a request path. Queues use the command connection
// (no offline queue), but BullMQ still waits for that connection to become
// ready before its first command, and that wait has no bound of its own while
// Redis is unreachable. Bounding every enqueue keeps the caller's catch
// reachable.
export const ENQUEUE_TIMEOUT_MS = 5_000;

export async function withEnqueueTimeout<T>(describe: string, add: () => Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      add(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${describe} timed out after ${ENQUEUE_TIMEOUT_MS}ms`)), ENQUEUE_TIMEOUT_MS);
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function createQueue(name: string): Queue {
  return new Queue(name, { connection: getRedisCommandConnection() });
}

export function getQueue(name: string): Queue {
  const existing = queues.get(name);
  if (existing) return existing;

  const queue = createQueue(name);
  queues.set(name, queue);
  return queue;
}

export async function enqueueFileIngestionJob(input: FileIngestionJob) {
  // Bounded for the same reason as the producers in ./queues: an unreachable
  // Redis must surface as a rejection the caller can catch, not a hung request.
  return withEnqueueTimeout("file-ingestion enqueue", () => getQueue(queueNames.fileIngestion).add("ingest-file", input, {
    attempts: 3,
    backoff: { type: "exponential", delay: 5_000 },
    removeOnComplete: 100,
    removeOnFail: 500
  }));
}

export function createWorker<T>(name: string, handler: Processor<T>): Worker<T> {
  return new Worker<T>(name, handler, {
    connection: getRedisConnection(),
    concurrency: getConfig().WORKER_CONCURRENCY
  });
}

export async function checkRedis(): Promise<void> {
  await (await readyCommandConnection(REDIS_CHECK_READY_TIMEOUT_MS)).ping();
}

export async function checkRateLimit(input: RateLimitInput): Promise<RateLimitResult> {
  const limit = Math.max(1, Math.floor(input.limit));
  const windowSeconds = Math.max(1, Math.floor(input.windowSeconds));
  const nowMs = Date.now();
  const algorithm = input.algorithm ?? "sliding-window";

  if (algorithm === "fixed-window") {
    const windowId = Math.floor(nowMs / (windowSeconds * 1_000));
    const key = rateLimitKey(input.namespace, input.identifier, windowId);
    const count = Number(await (await readyCommandConnection(RATE_LIMIT_READY_TIMEOUT_MS)).eval(
      `
        local count = redis.call("INCR", KEYS[1])
        if count == 1 then redis.call("EXPIRE", KEYS[1], tonumber(ARGV[1])) end
        return count
      `,
      1,
      key,
      windowSeconds + 1
    ));

    const resetAtMs = (windowId + 1) * windowSeconds * 1_000;
    return {
      allowed: count <= limit,
      limit,
      remaining: Math.max(0, limit - count),
      resetAt: new Date(resetAtMs),
      retryAfterSeconds: Math.max(1, Math.ceil((resetAtMs - nowMs) / 1_000))
    };
  }

  const key = rateLimitKey(input.namespace, input.identifier);
  const member = `${nowMs}:${randomUUID()}`;
  const windowMs = windowSeconds * 1_000;
  const result = await (await readyCommandConnection(RATE_LIMIT_READY_TIMEOUT_MS)).eval(
    `
      local key = KEYS[1]
      local now = tonumber(ARGV[1])
      local window = tonumber(ARGV[2])
      local limit = tonumber(ARGV[3])
      local member = ARGV[4]
      local min = now - window

      redis.call("ZREMRANGEBYSCORE", key, 0, min)
      local count = redis.call("ZCARD", key)
      if count >= limit then
        local oldest = redis.call("ZRANGE", key, 0, 0, "WITHSCORES")
        local reset = now + window
        if oldest[2] then reset = tonumber(oldest[2]) + window end
        redis.call("PEXPIRE", key, window)
        return {0, limit, 0, reset}
      end

      redis.call("ZADD", key, now, member)
      redis.call("PEXPIRE", key, window)
      return {1, limit, limit - count - 1, now + window}
    `,
    1,
    key,
    nowMs,
    windowMs,
    limit,
    member
  ) as [number, number, number, number];

  const resetAtMs = Number(result[3]);
  return {
    allowed: result[0] === 1,
    limit: Number(result[1]),
    remaining: Number(result[2]),
    resetAt: new Date(resetAtMs),
    retryAfterSeconds: Math.max(1, Math.ceil((resetAtMs - nowMs) / 1_000))
  };
}

export * from "./queues";

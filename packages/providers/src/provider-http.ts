import type { ProviderId, StreamEvent } from "@packetchat/contracts";
import { lookup as lookupCallback, type LookupAddress } from "node:dns";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { Agent, fetch as undiciFetch } from "undici";

export const MODEL_LIST_TIMEOUT_MS = 15_000;
export const STREAM_CONNECT_TIMEOUT_MS = 30_000;
export const STREAM_READ_TIMEOUT_MS = 120_000;

type ProviderFetchErrorOptions = {
  code: string;
  message: string;
  retryable: boolean;
  status?: number;
  cause?: unknown;
};

export type ProviderBaseUrlValidation =
  | { ok: true; value: string | null; local: boolean }
  | { ok: false; code: string; message: string };

export class ProviderFetchError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly status?: number;

  constructor(options: ProviderFetchErrorOptions) {
    super(options.message, { cause: options.cause });
    this.name = "ProviderFetchError";
    this.code = options.code;
    this.retryable = options.retryable;
    this.status = options.status;
  }
}

export function providerDisplayName(provider: ProviderId) {
  switch (provider) {
    case "azure-openai":
      return "Azure OpenAI";
    case "openai-compatible":
      return "OpenAI-compatible provider";
    case "openai":
      return "OpenAI";
    case "anthropic":
      return "Anthropic";
    case "google":
      return "Google Gemini";
    case "xai":
      return "xAI";
    case "sugar":
      return "Sugar";
    case "opencode-go":
      return "OpenCode Go";
    case "ollama-cloud":
      return "Ollama Cloud";
    case "cline-pass":
      return "ClinePass";
    case "perplexity":
      return "Perplexity";
    case "minimax":
      return "Minimax";
  }
}

function isLoopbackHostname(hostname: string) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return host === "localhost" || host.endsWith(".localhost") || host === "host.docker.internal" || host === "gateway.docker.internal";
}

function isLoopbackAddress(address: string) {
  const normalized = address.toLowerCase().replace(/^\[|\]$/g, "");
  return normalized === "::1" || normalized === "0:0:0:0:0:0:0:1" || normalized.startsWith("127.");
}

function addressForCheck(address: string) {
  return address.toLowerCase().replace(/^\[|\]$/g, "");
}

function isBlockedIpv4(address: string) {
  const parts = address.split(".").map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
  const [first, second] = parts as [number, number, number, number];
  if (first === 0 || first === 10 || first === 127 || first >= 224) return true;
  if (first === 100 && second >= 64 && second <= 127) return true;
  if (first === 169 && second === 254) return true;
  if (first === 172 && second >= 16 && second <= 31) return true;
  if (first === 192 && (second === 0 || second === 168)) return true;
  if (first === 198 && (second === 18 || second === 19 || second === 51)) return true;
  if (first === 203 && second === 0) return true;
  return false;
}

function isBlockedIpv6(address: string) {
  const normalized = address.toLowerCase();
  return (
    normalized === "::" ||
    normalized === "::1" ||
    // fe80::/10 link-local and the deprecated fec0::/10 site-local range.
    /^fe[89a-f]/.test(normalized) ||
    normalized.startsWith("fc") ||
    normalized.startsWith("fd") ||
    normalized.startsWith("ff") ||
    // Transition ranges that route to an embedded IPv4 address, so a private
    // IPv4 target can hide behind them: NAT64 (64:ff9b::/96, 64:ff9b:1::/48),
    // 6to4 (2002::/16) and Teredo (2001:0::/32).
    normalized.startsWith("64:ff9b:") ||
    normalized.startsWith("2002:") ||
    normalized.startsWith("2001:0:") ||
    normalized.startsWith("2001::")
  );
}

// An IPv6 address can embed an IPv4 address (IPv4-mapped `::ffff:a.b.c.d`,
// IPv4-compatible `::a.b.c.d`, or the expanded `0:0:0:0:0:ffff:a9fe:a9fe`
// form). isIP() reports these as family 6, so without unwrapping them the
// private-range rules would never see the IPv4 they actually target.
function ipv4FromMappedIpv6(normalized: string): string | null {
  const dotted = normalized.match(/^(?:0:0:0:0:0:ffff:|::ffff:|::)(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (dotted) return dotted[1] ?? null;
  // `::` alone is the deprecated IPv4-compatible form; the URL parser rewrites
  // `[::127.0.0.1]` to `::7f00:1`.
  const hex = normalized.match(/^(?:0:0:0:0:0:ffff:|::ffff:|::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) {
    const high = Number.parseInt(hex[1]!, 16);
    const low = Number.parseInt(hex[2]!, 16);
    return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
  }
  return null;
}

/**
 * True when an address literal must not be reached by an outbound request:
 * loopback, private, link-local, CGNAT, multicast, or otherwise reserved.
 * Shared by the provider base-URL guard, the agent-runtime URL tools, and the
 * PacketAgent client so a fix here covers every outbound fetch.
 */
export function isBlockedAddress(address: string) {
  const normalized = addressForCheck(address);
  const mapped = ipv4FromMappedIpv6(normalized);
  if (mapped) return isBlockedIpv4(mapped);
  if (isLoopbackAddress(normalized)) return true;
  const family = isIP(normalized);
  if (family === 4) return isBlockedIpv4(normalized);
  if (family === 6) return isBlockedIpv6(normalized);
  return true;
}

function isLocalOpenAiCompatibleUrl(provider: ProviderId, url: URL) {
  if (provider !== "openai-compatible") return false;
  if (isLoopbackHostname(url.hostname)) return true;
  const hostname = addressForCheck(url.hostname);
  return isIP(hostname) !== 0 && isLoopbackAddress(hostname);
}

export function validateProviderBaseUrl(provider: ProviderId, rawBaseUrl: string | null | undefined): ProviderBaseUrlValidation {
  const input = rawBaseUrl?.trim();
  if (!input) return { ok: true, value: null, local: false };

  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return { ok: false, code: "provider_base_url_invalid", message: "Provider base URL must be an absolute http(s) URL." };
  }

  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return { ok: false, code: "provider_base_url_protocol_blocked", message: "Provider base URL must use https, or http for local OpenAI-compatible endpoints." };
  }
  if (url.username || url.password) {
    return { ok: false, code: "provider_base_url_credentials_blocked", message: "Provider base URL must not include embedded credentials." };
  }
  if (url.search || url.hash) {
    return { ok: false, code: "provider_base_url_shape_invalid", message: "Provider base URL must not include a query string or fragment." };
  }

  const local = isLocalOpenAiCompatibleUrl(provider, url);
  if (local) return { ok: true, value: url.toString().replace(/\/$/, ""), local: true };

  if (isLoopbackHostname(url.hostname)) {
    return { ok: false, code: "provider_base_url_local_blocked", message: "Local provider base URLs are only allowed for OpenAI-compatible accounts." };
  }
  const hostname = addressForCheck(url.hostname);
  if (isIP(hostname) && isBlockedAddress(hostname)) {
    return { ok: false, code: "provider_base_url_private_blocked", message: "Provider base URL must not target loopback, private, link-local, or reserved network addresses." };
  }
  if (url.protocol !== "https:") {
    return { ok: false, code: "provider_base_url_insecure", message: "Non-local provider base URLs must use https." };
  }

  return { ok: true, value: url.toString().replace(/\/$/, ""), local: false };
}

export async function assertSafeProviderBaseUrl(provider: ProviderId, rawBaseUrl: string | null | undefined) {
  const validation = validateProviderBaseUrl(provider, rawBaseUrl);
  if (!validation.ok) {
    throw new ProviderFetchError({
      code: validation.code,
      message: validation.message,
      retryable: false
    });
  }

  if (validation.value && !validation.local) {
    const url = new URL(validation.value);
    const hostname = addressForCheck(url.hostname);
    if (!isIP(hostname)) {
      const records = await lookup(hostname, { all: true, verbatim: true }).catch(() => []);
      if (records.length === 0 || records.some((record) => isBlockedAddress(record.address))) {
        throw new ProviderFetchError({
          code: "provider_base_url_dns_blocked",
          message: "Provider base URL could not be resolved to a public provider address.",
          retryable: false
        });
      }
    }
  }

  return validation.value;
}

export type PublicUrlValidation =
  | { ok: true; value: string }
  | { ok: false; code: string; message: string };

/**
 * Shape + literal-address validation for an outbound http(s) URL that must
 * reach a public host (PacketAgent base URLs and its signed callback URLs).
 * Callers that can afford a DNS lookup should follow up with
 * `assertSafePublicOutboundUrl`, which also blocks a name resolving anywhere
 * private.
 */
export function validatePublicOutboundUrl(rawUrl: string): PublicUrlValidation {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { ok: false, code: "outbound_url_invalid", message: "URL must be an absolute http(s) URL." };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, code: "outbound_url_protocol_blocked", message: "URL must use http or https." };
  }
  if (url.username || url.password) {
    return { ok: false, code: "outbound_url_credentials_blocked", message: "URL must not include embedded credentials." };
  }
  const hostname = addressForCheck(url.hostname);
  if (isLoopbackHostname(hostname) || (isIP(hostname) && isBlockedAddress(hostname))) {
    return { ok: false, code: "outbound_url_private_blocked", message: "URL must not target loopback, private, link-local, or reserved network addresses." };
  }
  return { ok: true, value: url.toString() };
}

/**
 * Validates an outbound URL and resolves its host, blocking a name that
 * resolves anywhere loopback/private/link-local/reserved. A lookup that
 * returns nothing is treated as blocked, so a transient DNS failure cannot
 * open the door.
 */
export async function assertSafePublicOutboundUrl(rawUrl: string): Promise<PublicUrlValidation> {
  const validation = validatePublicOutboundUrl(rawUrl);
  if (!validation.ok) return validation;

  const url = new URL(validation.value);
  const hostname = addressForCheck(url.hostname);
  if (!isIP(hostname)) {
    const records = await lookup(hostname, { all: true, verbatim: true }).catch(() => []);
    if (records.length === 0 || records.some((record) => isBlockedAddress(record.address))) {
      return { ok: false, code: "outbound_url_dns_blocked", message: "URL could not be resolved to a public address." };
    }
  }
  return validation;
}

export class PublicOnlyFetchError extends Error {
  readonly code = "outbound_address_blocked";
  constructor() {
    super("Outbound request blocked: the host resolves to a loopback, private, link-local, or reserved address.");
    this.name = "PublicOnlyFetchError";
  }
}

type LookupOptions = { all?: boolean; family?: number | string; hints?: number };
type LookupCallback = (error: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;

/**
 * DNS lookup used at connect time by `publicOnlyFetch`. Validating a URL and
 * then calling fetch resolves the name twice, so a host with a short TTL can
 * answer the check with a public address and the connection with a private
 * one (DNS rebinding). Checking the addresses the socket is about to use
 * closes that gap: whatever the name resolves to at connect time is what is
 * checked.
 */
export function publicOnlyLookup(hostname: string, options: LookupOptions, callback: LookupCallback) {
  lookupCallback(hostname, { family: options.family as number | undefined, hints: options.hints, all: true, verbatim: true }, (error, addresses) => {
    if (error) {
      callback(error, "", 0);
      return;
    }
    const records = addresses as LookupAddress[];
    if (records.length === 0 || records.some((record) => isBlockedAddress(record.address))) {
      callback(Object.assign(new PublicOnlyFetchError(), { errno: undefined }) as NodeJS.ErrnoException, "", 0);
      return;
    }
    if (options.all) callback(null, records);
    else callback(null, records[0]!.address, records[0]!.family);
  });
}

let publicOnlyAgent: Agent | undefined;
let transportOverride: ((input: string, init: RequestInit) => Promise<Response>) | null = null;

/**
 * Test seam: replaces the network transport behind publicOnlyFetch (the
 * literal-address checks still run). Pass null to restore the real transport.
 * Production code never calls this.
 */
export function setPublicOnlyFetchTransportForTests(transport: typeof transportOverride) {
  if (process.env.NODE_ENV === "production") {
    throw new Error("setPublicOnlyFetchTransportForTests is not available in production");
  }
  transportOverride = transport;
}

function getPublicOnlyAgent() {
  publicOnlyAgent ??= new Agent({ connect: { lookup: publicOnlyLookup as never } });
  return publicOnlyAgent;
}

/**
 * `fetch` for URLs that a user (not an operator) controls: agent URL fetch,
 * OpenAPI actions, and PacketAgent calls and callbacks. Every connection is
 * checked against the blocked address ranges at the moment it is made, and a
 * literal IP host is checked before the request. Redirects are never followed;
 * callers that pass `redirect: "manual"` see the 3xx themselves.
 */
export async function publicOnlyFetch(input: string | URL, init: RequestInit = {}): Promise<Response> {
  const url = new URL(input);
  const hostname = addressForCheck(url.hostname);
  if (isLoopbackHostname(hostname) || (isIP(hostname) && isBlockedAddress(hostname))) {
    throw new PublicOnlyFetchError();
  }
  if (transportOverride) return transportOverride(url.toString(), { ...init, redirect: "manual" });
  const response = await undiciFetch(url, {
    ...(init as Record<string, unknown>),
    redirect: init.redirect === "follow" ? "manual" : (init.redirect ?? "manual"),
    dispatcher: getPublicOnlyAgent()
  } as never);
  return response as unknown as Response;
}

export async function providerBaseUrlForRequest(provider: ProviderId, defaultBaseUrl: string, rawBaseUrl: string | null | undefined) {
  if (!rawBaseUrl?.trim()) return defaultBaseUrl.replace(/\/$/, "");
  const safeBaseUrl = await assertSafeProviderBaseUrl(provider, rawBaseUrl);
  return (safeBaseUrl ?? defaultBaseUrl).replace(/\/$/, "");
}

function isAbortLike(error: unknown) {
  return error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
}

function unrefTimeout(timeout: ReturnType<typeof setTimeout>) {
  if (typeof timeout === "object" && "unref" in timeout && typeof timeout.unref === "function") timeout.unref();
}

export function normalizeFetchError(error: unknown, providerName = "Provider"): ProviderFetchError {
  if (error instanceof ProviderFetchError) return error;
  if (isAbortLike(error)) {
    return new ProviderFetchError({
      code: "provider_request_timeout",
      message: `${providerName} request timed out`,
      retryable: true,
      cause: error
    });
  }
  if (error instanceof TypeError) {
    return new ProviderFetchError({
      code: "provider_network_error",
      message: `${providerName} network request failed: ${error.message}`,
      retryable: true,
      cause: error
    });
  }
  if (error instanceof Error) {
    return new ProviderFetchError({
      code: "provider_request_failed",
      message: error.message,
      retryable: false,
      cause: error
    });
  }
  return new ProviderFetchError({
    code: "provider_request_failed",
    message: `${providerName} request failed`,
    retryable: false,
    cause: error
  });
}

export async function fetchWithTimeout(
  input: string,
  init: RequestInit,
  timeoutMs: number,
  providerName = "Provider"
): Promise<Response> {
  const timeoutController = new AbortController();
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    timeoutController.abort(new DOMException("Request timed out", "TimeoutError"));
  }, timeoutMs);
  unrefTimeout(timeout);

  const signal = init.signal
    ? AbortSignal.any([init.signal, timeoutController.signal])
    : timeoutController.signal;

  try {
    // `redirect` is spread last so a caller's init cannot switch following back
    // on: a provider redirect must never carry the API key to another host.
    return await fetch(input, { ...init, redirect: "error", signal });
  } catch (error) {
    if (timedOut && isAbortLike(error)) {
      throw new ProviderFetchError({
        code: "provider_request_timeout",
        message: `${providerName} request timed out`,
        retryable: true,
        cause: error
      });
    }
    if (init.signal?.aborted && isAbortLike(error)) {
      throw new ProviderFetchError({
        code: "provider_request_cancelled",
        message: `${providerName} request was cancelled`,
        retryable: false,
        cause: error
      });
    }
    throw normalizeFetchError(error, providerName);
  } finally {
    clearTimeout(timeout);
  }
}

export function isUnsupportedModelDiscovery(error: unknown) {
  return error instanceof ProviderFetchError && [404, 405, 501].includes(error.status ?? 0);
}

export function testFailureResult(error: unknown, providerName: string) {
  const normalized = normalizeFetchError(error, providerName);
  return {
    ok: false,
    message: normalized.status
      ? `${providerName} validation failed (${normalized.status}): ${normalized.message}`
      : `${providerName} validation failed: ${normalized.message}`
  };
}

export async function readWithTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  timeoutMs: number,
  providerName: string,
  signal?: AbortSignal
) {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  let timedOut = false;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => {
      timedOut = true;
      reject(new ProviderFetchError({
        code: "provider_stream_timeout",
        message: `${providerName} stream timed out waiting for data`,
        retryable: true
      }));
    }, timeoutMs);
    unrefTimeout(timeout);
  });
  const abortPromise = new Promise<never>((_, reject) => {
    if (!signal) return;
    onAbort = () => {
      reject(new ProviderFetchError({
        code: "provider_stream_cancelled",
        message: `${providerName} stream was cancelled`,
        retryable: false
      }));
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([reader.read(), timeoutPromise, abortPromise]);
  } catch (error) {
    if (timedOut) throw error;
    throw normalizeFetchError(error, providerName);
  } finally {
    if (timeout) clearTimeout(timeout);
    if (signal && onAbort) signal.removeEventListener("abort", onAbort);
  }
}

export function streamErrorEvent(error: unknown, providerName: string): StreamEvent {
  const normalized = normalizeFetchError(error, providerName);
  return {
    type: "error",
    error: {
      code: normalized.code,
      message: normalized.message,
      retryable: normalized.retryable,
      status: normalized.status
    }
  };
}

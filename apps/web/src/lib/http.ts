import { NextResponse } from "next/server";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

export const csrfCookieName = "packetchat_csrf";
const csrfHeaderName = "x-csrf-token";

export function jsonOk<T>(data: T, init?: ResponseInit) {
  return withSecurityHeaders(NextResponse.json(data, init));
}

export function jsonError(message: string, status = 400, details?: unknown) {
  return withSecurityHeaders(NextResponse.json({ error: { message, details } }, { status }));
}

/**
 * The client address as seen by the trusted reverse proxy, or null when no
 * proxy is trusted.
 *
 * Proxies append the address they received the request from to
 * X-Forwarded-For, so everything to the left of the entries the trusted proxies
 * added is whatever the client chose to send. Taking the first entry (the old
 * behaviour) let a client pick a fresh value per request and get a fresh
 * rate-limit bucket each time. `APP_TRUSTED_PROXY_HOPS` is the number of
 * trusted proxies in front of PacketChat (1 for a single nginx/Caddy/Traefik).
 */
export function requestIp(request: Request): string | null {
  if (!trustsProxy()) return null;
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded !== null) {
    const entries = forwarded.split(",").map((entry) => entry.trim()).filter(Boolean);
    const hops = trustedProxyHops();
    // Fewer entries than trusted proxies means the request did not pass through
    // all of them, so no entry can be trusted.
    if (entries.length < hops) return null;
    return clientAddress(entries[entries.length - hops]!);
  }
  const realIp = request.headers.get("x-real-ip");
  return realIp ? clientAddress(realIp.trim()) : null;
}

/**
 * Normalises a forwarded address and rejects anything that is not an IP. Some
 * proxies append `ip:port` or `[v6]:port`; the source port changes per
 * connection, so keeping it would give every request its own rate-limit bucket.
 */
function clientAddress(entry: string): string | null {
  let address = entry;
  const bracketed = address.match(/^\[([^\]]+)\](?::\d+)?$/);
  if (bracketed) address = bracketed[1]!;
  else if (/^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(address)) address = address.slice(0, address.lastIndexOf(":"));
  return isIP(address) ? address : null;
}

function trustedProxyHops() {
  const value = Number.parseInt(String(process.env.APP_TRUSTED_PROXY_HOPS ?? "1"), 10);
  return Number.isInteger(value) && value >= 1 ? Math.min(value, 10) : 1;
}

export function userAgent(request: Request): string | null {
  return request.headers.get("user-agent");
}

export function cookieOptions(maxAge: number, request?: Request) {
  const secure = shouldUseSecureCookies(request);
  return {
    httpOnly: true,
    secure,
    sameSite: "lax" as const,
    path: "/",
    maxAge
  };
}

export function csrfCookieOptions(maxAge: number, request?: Request) {
  return {
    httpOnly: false,
    secure: shouldUseSecureCookies(request),
    sameSite: "lax" as const,
    path: "/",
    maxAge
  };
}

export function setCsrfCookie(response: NextResponse, maxAge: number, request?: Request) {
  const token = createCsrfToken();
  response.cookies.set(csrfCookieName, token, csrfCookieOptions(maxAge, request));
}

export function validateCsrf(request: Request): string | null {
  const cookieToken = readCookie(request, csrfCookieName);
  const headerToken = request.headers.get(csrfHeaderName);
  if (!cookieToken || !headerToken) return "Missing CSRF token";
  if (!safeEqual(cookieToken, headerToken)) return "Invalid CSRF token";
  return null;
}

export function readCookie(request: Request, name: string): string | null {
  const cookie = request.headers.get("cookie");
  const value = cookie?.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${name}=`))?.slice(name.length + 1);
  return value ? decodeURIComponent(value) : null;
}

function createCsrfToken() {
  return randomBytes(32).toString("base64url");
}

function safeEqual(left: string, right: string) {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.byteLength === rightBuffer.byteLength && timingSafeEqual(leftBuffer, rightBuffer);
}

function shouldUseSecureCookies(request?: Request) {
  if (process.env.COOKIE_SECURE === "true" || process.env.APP_ENV === "production") return true;
  if (!request || !trustsProxy()) return false;
  return request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() === "https";
}

function trustsProxy() {
  return ["1", "true", "yes", "on"].includes(String(process.env.APP_TRUSTED_PROXY ?? "").toLowerCase());
}

function withSecurityHeaders(response: NextResponse) {
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Referrer-Policy", "same-origin");
  response.headers.set("X-Frame-Options", "DENY");
  response.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  response.headers.set("Cache-Control", "no-store");
  if (process.env.APP_ENV === "production" || process.env.COOKIE_SECURE === "true") {
    response.headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  return response;
}

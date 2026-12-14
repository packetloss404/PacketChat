import { NextRequest, NextResponse } from "next/server";
import { hasMalformedPathId } from "./lib/api-path-ids";

const refreshCookieName = "packetchat_refresh";

/**
 * Largest request body accepted by a JSON API route. Route handlers parse bodies
 * with request.json() and validate afterwards, so without a cap one
 * authenticated request could make the server buffer and parse an arbitrarily
 * large document. 8 MiB leaves room for a long chat history. The upload route
 * has its own, larger limit (see lib/upload-limits.ts).
 *
 * This check covers bodies that declare their length. A chunked body has none;
 * for those, next.config.mjs sets middlewareClientMaxBodySize to the same
 * 8 MiB, so the route receives a truncated body and rejects it with a 400.
 */
export const MAX_API_BODY_BYTES = 8 * 1024 * 1024;

export function middleware(request: NextRequest) {
  const { pathname, search } = request.nextUrl;

  if (pathname.startsWith("/api/")) return apiBodyLimit(request, pathname);

  if (isPublicPage(pathname) || request.cookies.has(refreshCookieName)) {
    return NextResponse.next();
  }

  const loginUrl = request.nextUrl.clone();
  loginUrl.pathname = "/login";
  loginUrl.search = "";
  loginUrl.searchParams.set("next", `${pathname}${search}`);

  return NextResponse.redirect(loginUrl);
}

function apiBodyLimit(request: NextRequest, pathname: string) {
  if (hasMalformedPathId(pathname)) {
    return NextResponse.json(
      { error: { message: "Not found" } },
      { status: 404, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } }
    );
  }
  if (!["POST", "PUT", "PATCH"].includes(request.method)) return NextResponse.next();
  const length = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(length) && length > MAX_API_BODY_BYTES) {
    return NextResponse.json(
      { error: { message: "Request body is too large" } },
      { status: 413, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } }
    );
  }
  return NextResponse.next();
}

function isPublicPage(pathname: string) {
  return (
    pathname === "/login" ||
    pathname.startsWith("/login/") ||
    pathname === "/share" ||
    pathname.startsWith("/share/")
  );
}

export const config = {
  // The upload route is excluded from the matcher, not just skipped inside
  // middleware: Next copies the body of every non-GET request middleware runs
  // on, and that copy stops at 10 MiB (middlewareClientMaxBodySize), which
  // truncated uploads above it. Uploads enforce their own limit.
  matcher: ["/api/((?!files/upload).*)", "/((?!api|_next|favicon.ico|.*\\..*).*)"]
};

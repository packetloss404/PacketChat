/**
 * Path segments of API routes that name a database row by uuid.
 *
 * A malformed id that reaches a query makes Postgres raise `22P02` (invalid
 * input syntax for type uuid), which every route surfaced as an unhandled 500.
 * Middleware answers those requests with the 404 a missing row gets, so no
 * route needs its own check. Each pattern's capture groups are the uuid
 * segments; non-uuid dynamic segments (`/api/providers/{providerId}` is a
 * provider name, `/api/share/{token}` an opaque token) are deliberately absent.
 *
 * Kept free of imports so it can run in the edge middleware bundle.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ID_ROUTES: RegExp[] = [
  /^\/api\/admin\/users\/([^/]+)/,
  /^\/api\/agents\/([^/]+)(?:\/runs\/([^/]+))?/,
  /^\/api\/approvals\/([^/]+)/,
  /^\/api\/conversations\/([^/]+)(?:\/share\/([^/]+))?/,
  /^\/api\/knowledge\/([^/]+)(?:\/documents\/([^/]+))?/,
  /^\/api\/projects\/([^/]+)(?:\/packet-agent\/(?:connections|runs)\/([^/]+))?/,
  /^\/api\/prompts\/([^/]+)/,
  /^\/api\/providers\/accounts\/([^/]+)(?:\/bindings\/([^/]+))?/
];

/** True when `pathname` is an id route whose uuid segment is malformed. */
export function hasMalformedPathId(pathname: string): boolean {
  for (const pattern of ID_ROUTES) {
    const match = pattern.exec(pathname);
    if (!match) continue;
    return match.slice(1).some((segment) => segment !== undefined && !UUID.test(decodeSegment(segment)));
  }
  return false;
}

function decodeSegment(segment: string) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

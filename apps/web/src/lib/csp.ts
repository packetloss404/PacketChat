/**
 * Content-Security-Policy for HTML pages. Middleware builds it once per request
 * with a fresh nonce, sends it on the response, and also passes it (and the
 * nonce) on the request headers: Next reads the nonce from the request's
 * Content-Security-Policy header and puts it on its own bootstrap and chunk
 * scripts, and app/layout.tsx reads `x-nonce` for the pre-hydration theme
 * script.
 *
 * script-src uses 'strict-dynamic', so a script that a nonced script loads
 * (Next's chunk loader) is trusted and the host list is ignored by browsers that
 * support it; 'self' is the fallback for those that do not. Inline event
 * handlers and injected <script> elements without the nonce are refused.
 *
 * style-src allows inline styles: React writes `style` attributes, and the
 * sandboxed artifact iframe (a srcdoc document, which inherits this policy)
 * carries its own inline <style>. A nonce is deliberately not listed there,
 * because a nonce makes browsers ignore 'unsafe-inline'.
 *
 * API responses do not go through this: they set their own headers in
 * lib/http.ts.
 */
export const NONCE_HEADER = "x-nonce";

export function createNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function buildPageCsp(nonce: string, options: { dev?: boolean } = {}): string {
  // React's development build uses eval for stack reconstruction; production
  // never needs it.
  const scriptSrc = ["'self'", `'nonce-${nonce}'`, "'strict-dynamic'", ...(options.dev ? ["'unsafe-eval'"] : [])];
  return [
    `script-src ${scriptSrc.join(" ")}`,
    "style-src 'self' 'unsafe-inline'",
    "frame-ancestors 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "form-action 'self'"
  ].join("; ");
}

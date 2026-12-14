import { readFileSync } from "node:fs";

// The release version, from this app's package.json, baked into the build so
// the UI and /api/readyz can report which release is running.
const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));

// Headers for every page and static asset. API responses set their own
// (stricter) set in src/lib/http.ts, so they are excluded here to avoid sending
// two values for the same header.
//
// The CSP deliberately does not restrict scripts or styles: Next injects inline
// bootstrap scripts and app/layout.tsx has a pre-hydration theme script, so a
// script-src policy needs per-request nonces (tracked in BACKLOG.md). What it
// does set has no such dependency: no framing by other origins (clickjacking on
// approve/delete/share), no <base> or <object> injection, forms post only here.
const pageSecurityHeaders = [
  { key: "Content-Security-Policy", value: "frame-ancestors 'self'; base-uri 'self'; object-src 'none'; form-action 'self'" },
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // The chat composer's dictation button uses the microphone; nothing uses the rest.
  { key: "Permissions-Policy", value: "camera=(), geolocation=(), payment=(), usb=(), microphone=(self)" }
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "standalone",
  poweredByHeader: false,
  env: {
    NEXT_PUBLIC_PACKETCHAT_VERSION: version
  },
  async headers() {
    return [{ source: "/((?!api/).*)", headers: pageSecurityHeaders }];
  },
  transpilePackages: [
    "@packetchat/auth",
    "@packetchat/config",
    "@packetchat/contracts",
    "@packetchat/db",
    "@packetchat/files",
    "@packetchat/jobs",
    "@packetchat/observability",
    "@packetchat/providers"
  ]
};

export default nextConfig;

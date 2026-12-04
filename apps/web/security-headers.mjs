// Security headers applied to every route by next.config.mjs.
//
// Session tokens live in localStorage, so an XSS would mean token theft; the
// CSP below is the main mitigation, plus anti-framing and MIME-sniffing guards.
//
// CSP decision (script-src):
//   Next 15 App Router emits inline bootstrap scripts (`self.__next_f.push(...)`
//   RSC payload chunks and the webpack/runtime bootstrap) in every prerendered
//   page. Two ways to allow them:
//     1. nonce-based CSP via middleware - requires every page to be rendered
//        dynamically per request, which disables static prerender/caching of
//        the login page, print page, etc. and adds a nonce plumbing cost.
//     2. 'unsafe-inline' for script-src - weaker against reflected/stored script
//        injection, but static prerender keeps working.
//   We pick (2) for now ('unsafe-inline', NO 'unsafe-eval' in production) because
//   the app renders all user data through React (auto-escaped), has no
//   third-party scripts, and the only dangerouslySetInnerHTML is a locally
//   generated QR SVG. All other directives stay strict (connect-src allow-list,
//   frame-ancestors 'none', object-src 'none', base-uri/form-action 'self').
//   'unsafe-eval' is only added in development (React/HMR need it there).
//   Upgrade path: switch to nonces in middleware (+ 'strict-dynamic') if the
//   pages are moved to dynamic rendering.

export const DEFAULT_API_URL = 'http://localhost:4000';

/**
 * Derive the API origin (scheme://host[:port]) from NEXT_PUBLIC_API_URL
 * (e.g. http://localhost:4000/api/v1 -> http://localhost:4000).
 * Falls back to the default on missing/invalid values.
 */
export function resolveApiOrigin(rawApiUrl) {
  const raw = typeof rawApiUrl === 'string' ? rawApiUrl.trim() : '';
  if (raw.length === 0) {
    return DEFAULT_API_URL;
  }
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return DEFAULT_API_URL;
    }
    return parsed.origin;
  } catch {
    return DEFAULT_API_URL;
  }
}

export function buildContentSecurityPolicy({ apiUrl, isDev = false } = {}) {
  const apiOrigin = resolveApiOrigin(apiUrl);
  const scriptSrc = ["'self'", "'unsafe-inline'"];
  const connectSrc = ["'self'", apiOrigin];
  if (isDev) {
    scriptSrc.push("'unsafe-eval'");
    connectSrc.push('ws://localhost:*', 'ws://127.0.0.1:*');
  }
  return [
    "default-src 'self'",
    `script-src ${scriptSrc.join(' ')}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src ${connectSrc.join(' ')}`,
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ].join('; ');
}

export function buildSecurityHeaders({ apiUrl, isDev = false } = {}) {
  return [
    {
      key: 'Content-Security-Policy',
      value: buildContentSecurityPolicy({ apiUrl, isDev }),
    },
    { key: 'X-Frame-Options', value: 'DENY' },
    { key: 'X-Content-Type-Options', value: 'nosniff' },
    { key: 'Referrer-Policy', value: 'same-origin' },
    {
      key: 'Permissions-Policy',
      value: 'camera=(), microphone=(), geolocation=()',
    },
  ];
}

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_API_URL,
  buildContentSecurityPolicy,
  buildSecurityHeaders,
  resolveApiOrigin,
} from '../../security-headers.mjs';
import nextConfig from '../../next.config.mjs';

function directive(csp: string, name: string): string {
  const found = csp.split(';').map((d) => d.trim()).find((d) => d.startsWith(`${name} `));
  expect(found, `directive ${name}`).toBeDefined();
  return found as string;
}

describe('security headers (next.config.mjs)', () => {
  it('derives the API origin from NEXT_PUBLIC_API_URL with a localhost default', () => {
    expect(resolveApiOrigin(undefined)).toBe(DEFAULT_API_URL);
    expect(resolveApiOrigin('')).toBe('http://localhost:4000');
    expect(resolveApiOrigin('http://localhost:4000/api/v1')).toBe('http://localhost:4000');
    expect(resolveApiOrigin('https://api.example.com/api/v1/')).toBe('https://api.example.com');
    expect(resolveApiOrigin('not a url')).toBe(DEFAULT_API_URL);
    expect(resolveApiOrigin('javascript:alert(1)')).toBe(DEFAULT_API_URL);
  });

  it('builds a strict production CSP without unsafe-eval', () => {
    const csp = buildContentSecurityPolicy({ apiUrl: 'https://api.example.com/api/v1' });
    expect(directive(csp, 'default-src')).toBe("default-src 'self'");
    expect(directive(csp, 'frame-ancestors')).toBe("frame-ancestors 'none'");
    expect(directive(csp, 'object-src')).toBe("object-src 'none'");
    expect(directive(csp, 'base-uri')).toBe("base-uri 'self'");
    expect(directive(csp, 'form-action')).toBe("form-action 'self'");
    expect(directive(csp, 'connect-src')).toBe("connect-src 'self' https://api.example.com");
    expect(directive(csp, 'img-src')).toBe("img-src 'self' data: blob:");
    expect(directive(csp, 'font-src')).toBe("font-src 'self'");
    expect(directive(csp, 'style-src')).toContain("'unsafe-inline'");
    expect(directive(csp, 'script-src')).not.toContain('unsafe-eval');
    expect(csp).not.toMatch(/\*(?!:)/);
  });

  it('defaults connect-src to the local API and allows unsafe-eval only in dev', () => {
    const prod = buildContentSecurityPolicy({});
    expect(directive(prod, 'connect-src')).toContain('http://localhost:4000');
    const dev = buildContentSecurityPolicy({ isDev: true });
    expect(directive(dev, 'script-src')).toContain("'unsafe-eval'");
  });

  it('emits the full set of hardening headers', () => {
    const headers = Object.fromEntries(
      buildSecurityHeaders({ apiUrl: 'http://localhost:4000/api/v1' }).map((h) => [h.key, h.value]),
    );
    expect(headers['X-Frame-Options']).toBe('DENY');
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
    expect(headers['Referrer-Policy']).toBe('same-origin');
    expect(headers['Permissions-Policy']).toBe('camera=(), microphone=(), geolocation=()');
    expect(headers['Content-Security-Policy']).toContain("frame-ancestors 'none'");
  });

  it('applies the headers to every route via next.config headers()', async () => {
    const rules = (await nextConfig.headers?.()) ?? [];
    expect(rules).toHaveLength(1);
    expect(rules[0]?.source).toBe('/:path*');
    const csp = rules[0]?.headers.find((h) => h.key === 'Content-Security-Policy');
    expect(csp?.value).toContain("frame-ancestors 'none'");
    expect(csp?.value).toContain('connect-src');
  });
});

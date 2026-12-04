import crypto from 'node:crypto';
import type { ExecutionContext } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { ThrottlerModuleOptions } from '@nestjs/throttler';
import { getThrottleConfig } from '../config/env';

/**
 * Tracker for credential endpoints: client IP + normalised e-mail (hashed so oversized or hostile
 * bodies cannot bloat the in-memory store). Falls back to the bare IP when no e-mail is present.
 */
export function loginTracker(req: Record<string, any>): string {
  const ip = typeof req.ip === 'string' && req.ip.length > 0 ? req.ip : 'unknown-ip';
  const rawEmail: unknown = req.body?.email;
  if (typeof rawEmail !== 'string' || rawEmail.trim() === '') {
    return ip;
  }
  const digest = crypto
    .createHash('sha256')
    .update(rawEmail.trim().toLowerCase())
    .digest('hex')
    .slice(0, 32);
  return `${ip}|${digest}`;
}

function isHealthRequest(context: ExecutionContext): boolean {
  const req = context.switchToHttp().getRequest<{ path?: string; url?: string }>();
  const path = req.path ?? req.url ?? '';
  return /\/health\/?$/.test(path.split('?')[0] ?? '');
}

function isLoginRequest(context: ExecutionContext): boolean {
  const req = context.switchToHttp().getRequest<{ path?: string; url?: string; method?: string }>();
  if ((req.method ?? '').toUpperCase() !== 'POST') {
    return false;
  }
  const path = req.path ?? req.url ?? '';
  return /\/auth\/login\/?$/.test(path.split('?')[0] ?? '');
}

/** Name of the per-IP login bucket (counts every e-mail together, so password spraying is limited). */
export const LOGIN_IP_THROTTLER = 'loginIp';

/**
 * Global limiter (per client IP) plus a per-IP bucket that only applies to POST /auth/login.
 * Limits are resolved lazily so the env can be loaded after import.
 */
export const appThrottlerOptions: ThrottlerModuleOptions = {
  throttlers: [
    {
      name: 'default',
      ttl: () => getThrottleConfig().global.ttlMs,
      limit: () => getThrottleConfig().global.limit,
    },
    {
      // Keyed by IP only (default tracker). Complements the per IP+e-mail bucket on the route.
      name: LOGIN_IP_THROTTLER,
      ttl: () => getThrottleConfig().loginIp.ttlMs,
      limit: () => getThrottleConfig().loginIp.limit,
      skipIf: (context) => !isLoginRequest(context),
    },
  ],
  skipIf: isHealthRequest,
};

/** Tighter limit for POST /auth/login, keyed by IP + e-mail. */
export const LoginThrottle = (): MethodDecorator & ClassDecorator =>
  Throttle({
    default: {
      ttl: () => getThrottleConfig().login.ttlMs,
      limit: () => getThrottleConfig().login.limit,
      getTracker: loginTracker,
    },
  });

/** Tighter limit for POST /auth/refresh, keyed by IP. */
export const RefreshThrottle = (): MethodDecorator & ClassDecorator =>
  Throttle({
    default: {
      ttl: () => getThrottleConfig().refresh.ttlMs,
      limit: () => getThrottleConfig().refresh.limit,
    },
  });

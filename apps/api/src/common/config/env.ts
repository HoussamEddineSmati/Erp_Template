import { z } from 'zod';

/**
 * Centralised, fail-fast runtime configuration for the API.
 *
 * - `validateEnv()` is called once at boot (main.ts) BEFORE the Nest application is created.
 * - Production-strict is the DEFAULT: every secret/credential must be explicitly configured and the
 *   dev fallbacks below are tolerated ONLY when NODE_ENV is `development` or `test` (or the operator
 *   explicitly opts in with ALLOW_INSECURE_DEV_SECRETS=1). An unset / unknown / typo'd NODE_ENV
 *   therefore fails closed instead of silently running with forgeable placeholder secrets.
 */

/** Dev-only JWT secret fallback (never accepted in production). */
export const DEV_JWT_ACCESS_SECRET = 'dev_erp_jwt_access_secret_change_me';

/** Known placeholder secrets (code fallback + .env.example value) that must never reach production. */
export const KNOWN_DEV_JWT_SECRETS: readonly string[] = [
  DEV_JWT_ACCESS_SECRET,
  'dev-access-secret-replace-in-prod-min-32-chars',
];

export const DEFAULT_DEV_DATABASE_URL =
  'postgresql://erp:erp_dev_password@localhost:5432/erp_db';

const KNOWN_DEV_DB_PASSWORDS: readonly string[] = ['erp_dev_password'];
const KNOWN_DEV_S3_CREDENTIALS: readonly string[] = ['minioadmin'];
const MIN_PROD_JWT_SECRET_LENGTH = 32;

export const DEFAULT_CORS_ORIGINS: readonly string[] = [
  'http://localhost:3000',
  'http://127.0.0.1:3000',
];

type Env = NodeJS.ProcessEnv;

function isPlaceholderSecret(secret: string): boolean {
  const lower = secret.toLowerCase();
  return (
    KNOWN_DEV_JWT_SECRETS.includes(secret) ||
    /replace[-_]?in[-_]?prod|change[-_]?me|^dev[-_]/.test(lower)
  );
}

/** NODE_ENV values for which insecure dev fallbacks (placeholder secrets, default DB URL) are allowed. */
const DEV_LIKE_NODE_ENVS: readonly string[] = ['development', 'test'];

/**
 * True when insecure development fallbacks are explicitly permitted: NODE_ENV is `development` /
 * `test`, or ALLOW_INSECURE_DEV_SECRETS=1 (explicit operator opt-in, e.g. a local gate run).
 * Everything else (including an unset NODE_ENV) is production-strict.
 */
export function isInsecureDevAllowed(env: Env = process.env): boolean {
  if (env.ALLOW_INSECURE_DEV_SECRETS?.trim() === '1') {
    return true;
  }
  return DEV_LIKE_NODE_ENVS.includes((env.NODE_ENV ?? '').trim());
}

/**
 * Production-strict mode (the default). Despite the name this is true for ANY environment that is not
 * explicitly development/test, so a missing NODE_ENV cannot downgrade security.
 */
export function isProduction(env: Env = process.env): boolean {
  return !isInsecureDevAllowed(env);
}

/**
 * Returns the JWT access-token signing secret.
 * Production-strict mode never falls back to a hardcoded secret (it throws instead).
 */
export function getJwtAccessSecret(env: Env = process.env): string {
  const secret = env.JWT_ACCESS_SECRET;
  if (secret !== undefined && secret.trim() !== '') {
    return secret;
  }
  if (isProduction(env)) {
    throw new Error('JWT_ACCESS_SECRET is required in production');
  }
  return DEV_JWT_ACCESS_SECRET;
}

/** Parses CORS_ORIGINS (comma separated) into an allow-list; falls back to the local web origins. */
export function parseCorsOrigins(raw: string | undefined): string[] {
  const parsed = (raw ?? '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter((o) => o.length > 0);
  return parsed.length > 0 ? parsed : [...DEFAULT_CORS_ORIGINS];
}

function blankToUndefined(value: unknown): unknown {
  return typeof value === 'string' && value.trim() === '' ? undefined : value;
}

function optionalInt(min: number, max: number) {
  return z.preprocess(
    blankToUndefined,
    z.coerce.number().int().min(min).max(max).optional(),
  );
}

const optionalString = z.preprocess(blankToUndefined, z.string().optional());

const envSchema = z.object({
  NODE_ENV: optionalString,
  ALLOW_INSECURE_DEV_SECRETS: optionalString,
  TRUST_PROXY: optionalString,
  API_PORT: optionalInt(1, 65535),
  DATABASE_URL: optionalString,
  JWT_ACCESS_SECRET: optionalString,
  CORS_ORIGINS: optionalString,
  STORAGE_DRIVER: z.preprocess(
    (v) => (typeof v === 'string' ? blankToUndefined(v.trim().toLowerCase()) : v),
    z.enum(['local', 's3']).optional(),
  ),
  S3_ACCESS_KEY: optionalString,
  S3_SECRET_KEY: optionalString,
  S3_ENDPOINT: optionalString,
  // Rate limiting / lockout knobs (all optional, positive integers)
  THROTTLE_TTL_SECONDS: optionalInt(1, 86_400),
  THROTTLE_LIMIT: optionalInt(1, 1_000_000),
  THROTTLE_LOGIN_TTL_SECONDS: optionalInt(1, 86_400),
  THROTTLE_LOGIN_LIMIT: optionalInt(1, 1_000_000),
  THROTTLE_LOGIN_IP_TTL_SECONDS: optionalInt(1, 86_400),
  THROTTLE_LOGIN_IP_LIMIT: optionalInt(1, 1_000_000),
  THROTTLE_REFRESH_TTL_SECONDS: optionalInt(1, 86_400),
  THROTTLE_REFRESH_LIMIT: optionalInt(1, 1_000_000),
  LOGIN_MAX_FAILED_ATTEMPTS: optionalInt(1, 1000),
  LOGIN_LOCKOUT_MINUTES: optionalInt(1, 10_080),
  // DB pool
  PG_POOL_MAX: optionalInt(1, 500),
  PG_IDLE_TIMEOUT_MS: optionalInt(0, 3_600_000),
  PG_CONNECTION_TIMEOUT_MS: optionalInt(100, 600_000),
  PG_STATEMENT_TIMEOUT_MS: optionalInt(0, 3_600_000),
  MAX_ATTACHMENT_BYTES: optionalInt(1, 2_147_483_647),
});

export interface EnvValidationResult {
  production: boolean;
  /** Non-fatal findings to be logged loudly at boot (dev/test only). */
  warnings: string[];
}

export class EnvValidationError extends Error {
  constructor(readonly problems: string[]) {
    super(
      `Invalid environment configuration:\n${problems.map((p) => `  - ${p}`).join('\n')}`,
    );
    this.name = 'EnvValidationError';
  }
}

function databasePassword(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.password ? decodeURIComponent(parsed.password) : null;
  } catch {
    return null;
  }
}

/**
 * Validates process.env. Throws {@link EnvValidationError} on any problem; in production the
 * dev fallbacks/credentials are fatal, elsewhere they yield warnings.
 */
export function validateEnv(env: Env = process.env): EnvValidationResult {
  const problems: string[] = [];
  const warnings: string[] = [];

  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      problems.push(`${issue.path.join('.') || 'env'}: ${issue.message}`);
    }
    throw new EnvValidationError(problems);
  }
  const cfg = parsed.data;
  // Fail closed: anything but development/test (or an explicit opt-in) is production-strict.
  const production = isProduction(env);

  if (production) {
    const secret = cfg.JWT_ACCESS_SECRET;
    if (!secret) {
      problems.push('JWT_ACCESS_SECRET is required in production');
    } else {
      if (secret.length < MIN_PROD_JWT_SECRET_LENGTH) {
        problems.push(
          `JWT_ACCESS_SECRET must be at least ${MIN_PROD_JWT_SECRET_LENGTH} characters in production`,
        );
      }
      if (isPlaceholderSecret(secret)) {
        problems.push(
          'JWT_ACCESS_SECRET is a known development placeholder and must not be used in production',
        );
      }
    }

    if (!cfg.DATABASE_URL) {
      problems.push('DATABASE_URL is required in production');
    } else {
      const password = databasePassword(cfg.DATABASE_URL);
      if (password === null || KNOWN_DEV_DB_PASSWORDS.includes(password)) {
        problems.push(
          'DATABASE_URL must carry a non-default password in production (dev default credentials are rejected)',
        );
      }
    }

    if (!cfg.CORS_ORIGINS) {
      problems.push(
        'CORS_ORIGINS is required in production (comma-separated list of allowed web origins)',
      );
    } else if (parseCorsOrigins(cfg.CORS_ORIGINS).includes('*')) {
      problems.push('CORS_ORIGINS must be an explicit allow-list, not "*"');
    }

    if (cfg.STORAGE_DRIVER === 's3') {
      if (!cfg.S3_ENDPOINT) {
        problems.push('S3_ENDPOINT is required in production when STORAGE_DRIVER=s3');
      }
      for (const [name, value] of [
        ['S3_ACCESS_KEY', cfg.S3_ACCESS_KEY],
        ['S3_SECRET_KEY', cfg.S3_SECRET_KEY],
      ] as const) {
        if (!value || KNOWN_DEV_S3_CREDENTIALS.includes(value)) {
          problems.push(
            `${name} must be set to a non-default value in production when STORAGE_DRIVER=s3`,
          );
        }
      }
    }

    const trustProxyRaw = (cfg.TRUST_PROXY ?? '').trim();
    if (parseTrustProxy(trustProxyRaw) === true) {
      problems.push(
        'TRUST_PROXY=true trusts every X-Forwarded-For hop (clients could spoof their IP and bypass rate limits); use a hop count (e.g. 1), "loopback" or a subnet list',
      );
    } else if (trustProxyRaw === '') {
      warnings.push(
        'TRUST_PROXY is not set: req.ip is the direct peer. Behind a reverse proxy every client then shares one IP (rate limits, audit); set a hop count (e.g. TRUST_PROXY=1), or TRUST_PROXY=false when no proxy is used.',
      );
    }

    if (problems.length > 0) {
      if (cfg.NODE_ENV !== 'production') {
        problems.push(
          `NODE_ENV is ${cfg.NODE_ENV === undefined ? 'unset' : `"${cfg.NODE_ENV}"`}, which is treated as production-strict. For local/E2E runs set NODE_ENV=development (or ALLOW_INSECURE_DEV_SECRETS=1)`,
        );
      }
      throw new EnvValidationError(problems);
    }
  } else {
    if (cfg.NODE_ENV !== 'development' && cfg.NODE_ENV !== 'test') {
      warnings.push(
        `ALLOW_INSECURE_DEV_SECRETS=1 overrides NODE_ENV=${cfg.NODE_ENV ?? '(unset)'}: insecure development fallbacks are enabled. Never use this on a reachable deployment.`,
      );
    }
    if (!cfg.JWT_ACCESS_SECRET) {
      warnings.push(
        'JWT_ACCESS_SECRET is not set: using the INSECURE development fallback secret. Never run like this in production.',
      );
    } else if (isPlaceholderSecret(cfg.JWT_ACCESS_SECRET)) {
      warnings.push(
        'JWT_ACCESS_SECRET is a development placeholder. Tokens are forgeable by anyone who has read the repository; production boots will refuse it.',
      );
    }
    if (!cfg.DATABASE_URL) {
      warnings.push(
        'DATABASE_URL is not set: using the development default connection string.',
      );
    }
  }

  return { production, warnings };
}

/** DATABASE_URL, falling back to the dev default only in development/test (throws otherwise). */
export function getDatabaseUrl(env: Env = process.env): string {
  const url = env.DATABASE_URL;
  if (url !== undefined && url.trim() !== '') {
    return url;
  }
  if (isProduction(env)) {
    throw new Error('DATABASE_URL is required in production');
  }
  return DEFAULT_DEV_DATABASE_URL;
}

function intFromEnv(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

export interface ThrottleRule {
  limit: number;
  ttlMs: number;
}

/**
 * Rate-limit rules. Defaults are deliberately generous for the global bucket (an ERP behind a
 * reverse proxy without TRUST_PROXY sees ONE client IP) and tighter for auth endpoints, where the
 * per-account lockout is the primary brute-force control.
 */
export function getThrottleConfig(env: Env = process.env): {
  global: ThrottleRule;
  login: ThrottleRule;
  /** Per-IP bucket on POST /auth/login (all e-mails together): limits password spraying. */
  loginIp: ThrottleRule;
  refresh: ThrottleRule;
} {
  return {
    global: {
      limit: intFromEnv(env.THROTTLE_LIMIT, 3000),
      ttlMs: intFromEnv(env.THROTTLE_TTL_SECONDS, 60) * 1000,
    },
    login: {
      limit: intFromEnv(env.THROTTLE_LOGIN_LIMIT, 100),
      ttlMs: intFromEnv(env.THROTTLE_LOGIN_TTL_SECONDS, 60) * 1000,
    },
    loginIp: {
      limit: intFromEnv(env.THROTTLE_LOGIN_IP_LIMIT, 300),
      ttlMs: intFromEnv(env.THROTTLE_LOGIN_IP_TTL_SECONDS, 60) * 1000,
    },
    refresh: {
      limit: intFromEnv(env.THROTTLE_REFRESH_LIMIT, 100),
      ttlMs: intFromEnv(env.THROTTLE_REFRESH_TTL_SECONDS, 60) * 1000,
    },
  };
}

export function getLockoutConfig(env: Env = process.env): {
  maxFailedAttempts: number;
  lockoutMs: number;
} {
  return {
    maxFailedAttempts: intFromEnv(env.LOGIN_MAX_FAILED_ATTEMPTS, 5),
    lockoutMs: intFromEnv(env.LOGIN_LOCKOUT_MINUTES, 15) * 60_000,
  };
}

/** `trust proxy` setting: unset/false -> false, integer -> hop count, anything else -> passthrough string. */
export function parseTrustProxy(raw: string | undefined): boolean | number | string {
  if (raw === undefined || raw.trim() === '') {
    return false;
  }
  const v = raw.trim();
  if (/^(false|0|no|off)$/i.test(v)) {
    return false;
  }
  if (/^(true|yes|on)$/i.test(v)) {
    return true;
  }
  if (/^\d+$/.test(v)) {
    return Number(v);
  }
  return v;
}

export const DEFAULT_MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

/** Maximum accepted upload size in bytes (MAX_ATTACHMENT_BYTES, default 10 MiB). */
export function getMaxAttachmentBytes(env: Env = process.env): number {
  return intFromEnv(env.MAX_ATTACHMENT_BYTES, DEFAULT_MAX_ATTACHMENT_BYTES);
}

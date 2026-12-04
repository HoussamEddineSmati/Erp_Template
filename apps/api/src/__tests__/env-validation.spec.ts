import { describe, expect, it } from 'vitest';
import {
  DEV_JWT_ACCESS_SECRET,
  EnvValidationError,
  getDatabaseUrl,
  getJwtAccessSecret,
  getLockoutConfig,
  getMaxAttachmentBytes,
  getThrottleConfig,
  KNOWN_DEV_JWT_SECRETS,
  parseCorsOrigins,
  parseTrustProxy,
  validateEnv,
} from '../common/config/env';

const STRONG_SECRET = 'k3J9xQ2mZp7LwR5vT8yB1nC4dF6gH0sA-prod-grade-random';

function prodEnv(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'production',
    JWT_ACCESS_SECRET: STRONG_SECRET,
    DATABASE_URL: 'postgresql://erp:Xr7!strongDbPass@db.internal:5432/erp_db',
    CORS_ORIGINS: 'https://erp.example.com',
    ...overrides,
  };
}

function problemsOf(env: NodeJS.ProcessEnv): string[] {
  try {
    validateEnv(env);
  } catch (err) {
    expect(err).toBeInstanceOf(EnvValidationError);
    return (err as EnvValidationError).problems;
  }
  return [];
}

describe('validateEnv (B1: no forgeable JWT secret in production)', () => {
  it('accepts a fully configured production environment', () => {
    const result = validateEnv(prodEnv({ TRUST_PROXY: '1' }));
    expect(result.production).toBe(true);
    expect(result.warnings).toEqual([]);
  });

  it('warns in production while TRUST_PROXY is unset, rejects TRUST_PROXY=true, accepts hop counts / loopback / false', () => {
    const unset = validateEnv(prodEnv());
    expect(unset.warnings.join('\n')).toMatch(/TRUST_PROXY is not set/);
    expect(validateEnv(prodEnv({ TRUST_PROXY: 'false' })).warnings).toEqual([]);
    expect(validateEnv(prodEnv({ TRUST_PROXY: 'loopback' })).warnings).toEqual([]);
    expect(validateEnv(prodEnv({ TRUST_PROXY: '2' })).warnings).toEqual([]);
    for (const bad of ['true', 'TRUE', 'yes', 'on']) {
      expect(problemsOf(prodEnv({ TRUST_PROXY: bad })).join('\n')).toMatch(/TRUST_PROXY=true/);
    }
    // boolean true is only tolerated in explicit dev/test mode
    expect(validateEnv({ NODE_ENV: 'development', TRUST_PROXY: 'true' }).production).toBe(false);
  });

  it('rejects every known development JWT secret in production', () => {
    expect(KNOWN_DEV_JWT_SECRETS.length).toBeGreaterThanOrEqual(2);
    for (const devSecret of KNOWN_DEV_JWT_SECRETS) {
      const problems = problemsOf(prodEnv({ JWT_ACCESS_SECRET: devSecret }));
      expect(problems.join('\n')).toMatch(/JWT_ACCESS_SECRET/);
    }
  });

  it('rejects the .env.example placeholder even though it is >= 32 chars', () => {
    const placeholder = 'dev-access-secret-replace-in-prod-min-32-chars';
    expect(placeholder.length).toBeGreaterThanOrEqual(32);
    expect(problemsOf(prodEnv({ JWT_ACCESS_SECRET: placeholder })).join('\n')).toMatch(
      /development placeholder/,
    );
  });

  it('rejects short and missing secrets in production', () => {
    expect(problemsOf(prodEnv({ JWT_ACCESS_SECRET: 'short-secret' })).join('\n')).toMatch(
      /at least 32 characters/,
    );
    expect(problemsOf(prodEnv({ JWT_ACCESS_SECRET: undefined })).join('\n')).toMatch(
      /JWT_ACCESS_SECRET is required/,
    );
    expect(problemsOf(prodEnv({ JWT_ACCESS_SECRET: '   ' })).join('\n')).toMatch(
      /JWT_ACCESS_SECRET is required/,
    );
  });

  it('requires DATABASE_URL (non-default password) and an explicit CORS allow-list in production', () => {
    expect(problemsOf(prodEnv({ DATABASE_URL: undefined })).join('\n')).toMatch(/DATABASE_URL is required/);
    expect(
      problemsOf(
        prodEnv({ DATABASE_URL: 'postgresql://erp:erp_dev_password@localhost:5432/erp_db' }),
      ).join('\n'),
    ).toMatch(/non-default password/);
    expect(problemsOf(prodEnv({ CORS_ORIGINS: undefined })).join('\n')).toMatch(/CORS_ORIGINS is required/);
    expect(problemsOf(prodEnv({ CORS_ORIGINS: '*' })).join('\n')).toMatch(/not "\*"/);
  });

  it('rejects default MinIO credentials in production only when the s3 driver is selected', () => {
    expect(problemsOf(prodEnv({ STORAGE_DRIVER: 'local' }))).toEqual([]);
    const problems = problemsOf(
      prodEnv({
        STORAGE_DRIVER: 's3',
        S3_ENDPOINT: 'https://s3.internal',
        S3_ACCESS_KEY: 'minioadmin',
        S3_SECRET_KEY: 'minioadmin',
      }),
    ).join('\n');
    expect(problems).toMatch(/S3_ACCESS_KEY/);
    expect(problems).toMatch(/S3_SECRET_KEY/);
    expect(
      problemsOf(
        prodEnv({
          STORAGE_DRIVER: 's3',
          S3_ENDPOINT: 'https://s3.internal',
          S3_ACCESS_KEY: 'AKIAREALKEY',
          S3_SECRET_KEY: 'real-secret-value',
        }),
      ),
    ).toEqual([]);
  });

  it('only warns (loudly) in development/test and still allows the dev fallback', () => {
    const missing = validateEnv({ NODE_ENV: 'development' });
    expect(missing.production).toBe(false);
    expect(missing.warnings.join('\n')).toMatch(/INSECURE development fallback/);

    const placeholder = validateEnv({
      NODE_ENV: 'development',
      JWT_ACCESS_SECRET: KNOWN_DEV_JWT_SECRETS[1],
      DATABASE_URL: 'postgresql://erp:erp_dev_password@localhost:5432/erp_db',
    });
    expect(placeholder.warnings.join('\n')).toMatch(/development placeholder/);

    expect(validateEnv({ NODE_ENV: 'test' }).production).toBe(false);
  });

  it('fails closed: unset / unknown NODE_ENV is production-strict and rejects dev placeholder secrets', () => {
    for (const nodeEnv of [undefined, '', 'staging', 'prod', 'Development', 'stage']) {
      const env: NodeJS.ProcessEnv = {
        ...(nodeEnv === undefined ? {} : { NODE_ENV: nodeEnv }),
        JWT_ACCESS_SECRET: KNOWN_DEV_JWT_SECRETS[1],
        DATABASE_URL: 'postgresql://erp:erp_dev_password@localhost:5432/erp_db',
        CORS_ORIGINS: 'http://localhost:3000',
      };
      const problems = problemsOf(env).join('\n');
      expect(problems).toMatch(/development placeholder/);
      expect(problems).toMatch(/treated as production-strict/);
      expect(() => getJwtAccessSecret({ ...(nodeEnv ? { NODE_ENV: nodeEnv } : {}) })).toThrow(
        /JWT_ACCESS_SECRET/,
      );
      expect(() => getDatabaseUrl({ ...(nodeEnv ? { NODE_ENV: nodeEnv } : {}) })).toThrow(/DATABASE_URL/);
    }
    expect(problemsOf({}).join('\n')).toMatch(/JWT_ACCESS_SECRET is required/);
  });

  it('ALLOW_INSECURE_DEV_SECRETS=1 is the only other way to enable the dev fallbacks (with a loud warning)', () => {
    const optIn = validateEnv({ ALLOW_INSECURE_DEV_SECRETS: '1' });
    expect(optIn.production).toBe(false);
    expect(optIn.warnings.join('\n')).toMatch(/ALLOW_INSECURE_DEV_SECRETS=1 overrides NODE_ENV/);
    expect(getJwtAccessSecret({ ALLOW_INSECURE_DEV_SECRETS: '1' })).toBe(DEV_JWT_ACCESS_SECRET);
    expect(getDatabaseUrl({ ALLOW_INSECURE_DEV_SECRETS: '1' })).toMatch(/^postgresql:\/\//);
    // any other value is NOT an opt-in
    expect(validateEnv.bind(null, { ALLOW_INSECURE_DEV_SECRETS: 'true' })).toThrow(EnvValidationError);
  });

  it('rejects malformed numeric knobs everywhere', () => {
    expect(problemsOf({ API_PORT: 'abc' }).join('\n')).toMatch(/API_PORT/);
    expect(problemsOf({ THROTTLE_LOGIN_LIMIT: '0' }).join('\n')).toMatch(/THROTTLE_LOGIN_LIMIT/);
    expect(problemsOf({ STORAGE_DRIVER: 'ftp' }).join('\n')).toMatch(/STORAGE_DRIVER/);
  });
});

describe('runtime config helpers', () => {
  it('getJwtAccessSecret never falls back to a hardcoded secret in production', () => {
    expect(() => getJwtAccessSecret({ NODE_ENV: 'production' })).toThrow(/JWT_ACCESS_SECRET/);
    expect(getJwtAccessSecret({ NODE_ENV: 'production', JWT_ACCESS_SECRET: STRONG_SECRET })).toBe(
      STRONG_SECRET,
    );
    expect(getJwtAccessSecret({ NODE_ENV: 'development' })).toBe(DEV_JWT_ACCESS_SECRET);
  });

  it('getDatabaseUrl fails fast in production without DATABASE_URL', () => {
    expect(() => getDatabaseUrl({ NODE_ENV: 'production' })).toThrow(/DATABASE_URL/);
    expect(getDatabaseUrl({ NODE_ENV: 'development' })).toMatch(/^postgresql:\/\//);
    expect(getDatabaseUrl({ NODE_ENV: 'test' })).toMatch(/^postgresql:\/\//);
    expect(() => getDatabaseUrl({})).toThrow(/DATABASE_URL/);
    expect(getDatabaseUrl({ DATABASE_URL: 'postgresql://u:p@h/db' })).toBe('postgresql://u:p@h/db');
  });

  it('parseCorsOrigins defaults to the local web origins and normalises the list', () => {
    expect(parseCorsOrigins(undefined)).toEqual(['http://localhost:3000', 'http://127.0.0.1:3000']);
    expect(parseCorsOrigins(' https://a.example.com/ , https://b.example.com ')).toEqual([
      'https://a.example.com',
      'https://b.example.com',
    ]);
  });

  it('parseTrustProxy maps env strings to express settings', () => {
    expect(parseTrustProxy(undefined)).toBe(false);
    expect(parseTrustProxy('false')).toBe(false);
    expect(parseTrustProxy('true')).toBe(true);
    expect(parseTrustProxy('1')).toBe(1);
    expect(parseTrustProxy('loopback')).toBe('loopback');
  });

  it('throttle / lockout / upload knobs have safe defaults and are overridable', () => {
    const d = getThrottleConfig({});
    expect(d.login.limit).toBeGreaterThan(0);
    expect(d.login.limit).toBeLessThan(d.global.limit);
    expect(getThrottleConfig({ THROTTLE_LOGIN_LIMIT: '7', THROTTLE_LOGIN_TTL_SECONDS: '30' }).login).toEqual({
      limit: 7,
      ttlMs: 30_000,
    });
    expect(getLockoutConfig({})).toEqual({ maxFailedAttempts: 5, lockoutMs: 15 * 60_000 });
    expect(getLockoutConfig({ LOGIN_MAX_FAILED_ATTEMPTS: '3', LOGIN_LOCKOUT_MINUTES: '1' })).toEqual({
      maxFailedAttempts: 3,
      lockoutMs: 60_000,
    });
    expect(d.loginIp).toEqual({ limit: 300, ttlMs: 60_000 });
    expect(getThrottleConfig({ THROTTLE_LOGIN_IP_LIMIT: '50', THROTTLE_LOGIN_IP_TTL_SECONDS: '10' }).loginIp).toEqual({
      limit: 50,
      ttlMs: 10_000,
    });
    expect(getMaxAttachmentBytes({})).toBe(10 * 1024 * 1024);
    expect(getMaxAttachmentBytes({ MAX_ATTACHMENT_BYTES: '2048' })).toBe(2048);
  });
});

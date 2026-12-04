import { describe, expect, it } from 'vitest';
import { ErpApiClient, assertStatus } from '../helpers/api-client.js';
import { ERP_API_URL, shouldRunLiveApi } from '../helpers/env.js';
import { SEEDED_ADMIN_CREDENTIALS, runTag } from '../helpers/fixtures.js';
import { existsRel, readTextRel } from '../helpers/workspace-inspector.js';

/**
 * Tier 5 / R1: authentication & transport hardening.
 *
 * Static source assertions always run. Live assertions need the API (shouldRunLiveApi()) and use
 * dedicated, uniquely named users / e-mails so they never lock or throttle the shared seeded admin.
 */

function intEnv(name: string, fallback: number): number {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

const LOGIN_LIMIT = intEnv('THROTTLE_LOGIN_LIMIT', 100);
const MAX_FAILED = intEnv('LOGIN_MAX_FAILED_ATTEMPTS', 5);
const GENERIC_401 = 'Invalid email or password';

function allowedOrigin(): string {
  const configured = (process.env.CORS_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  return configured[0] ?? 'http://localhost:3000';
}

async function apiBase(client: ErpApiClient): Promise<string> {
  const prefix = await client.probePrefix();
  return `${ERP_API_URL}${prefix}`;
}

async function createDedicatedUser(admin: ErpApiClient, password: string): Promise<string> {
  const email = `${runTag('r1user').toLowerCase()}@alnoor.erp.local`;
  const res = await admin.post('/iam/users', {
    email,
    password,
    fullNameEn: 'R1 Hardening User',
    fullNameAr: 'مستخدم اختبار الأمان',
    companyId: admin.getContext().companyId,
    branchId: admin.getContext().branchId,
    dataScope: 'BRANCH',
  });
  assertStatus(res, [200, 201], 'create dedicated R1 user');
  return email;
}

async function loginAdmin(): Promise<ErpApiClient> {
  const admin = new ErpApiClient();
  const res = await admin.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);
  assertStatus(res, [200, 201], 'admin login');
  return admin;
}

describe('Tier 5 / R1 (static): auth & transport hardening is wired in source', () => {
  it('main.ts uses an origin allow-list with credentials disabled (no reflected origins)', () => {
    expect(existsRel('apps/api/src/main.ts')).toBe(true);
    const main = readTextRel('apps/api/src/main.ts');
    expect(main).not.toMatch(/origin\s*:\s*true/);
    expect(main).toMatch(/credentials\s*:\s*false/);
    expect(main).toMatch(/enableShutdownHooks\(\)/);
    expect(main).toMatch(/validateEnv\(/);
  });

  it('JWT guard has no hardcoded secret fallback and no refresh-secret helper remains', () => {
    const guard = readTextRel('apps/api/src/common/guards/jwt-auth.guard.ts');
    expect(guard).not.toMatch(/dev_erp_jwt/);
    expect(guard).not.toMatch(/getJwtRefreshSecret/);
    expect(readTextRel('.env.example')).not.toMatch(/JWT_REFRESH_SECRET/);
  });

  it('users table has lockout columns and login/refresh routes are rate limited', () => {
    const iam = readTextRel('packages/database/src/schema/iam.schema.ts');
    expect(iam).toMatch(/failed_login_count/);
    expect(iam).toMatch(/locked_until/);
    const auth = readTextRel('apps/api/src/modules/core/iam/auth.controller.ts');
    expect(auth).toMatch(/@LoginThrottle\(\)/);
    expect(auth).toMatch(/@RefreshThrottle\(\)/);
  });

  it('config is production-strict by default: start forces NODE_ENV=production, dev fallbacks only for development/test', () => {
    const pkg = JSON.parse(readTextRel('apps/api/package.json')) as { scripts: Record<string, string> };
    expect(pkg.scripts.start).toMatch(/NODE_ENV=production/);
    expect(pkg.scripts.dev).toMatch(/NODE_ENV=development/);
    expect(pkg.scripts['start:dev-local']).toMatch(/NODE_ENV=development/);
    const env = readTextRel('apps/api/src/common/config/env.ts');
    expect(env).not.toMatch(/NODE_ENV\s*===\s*'production'/);
    expect(env).toMatch(/ALLOW_INSECURE_DEV_SECRETS/);
    expect(readTextRel('packages/database/src/harden.ts')).toMatch(/NODE_ENV/);
  });

  it('login reserves the attempt atomically before bcrypt and re-checks the lock FOR UPDATE on success', () => {
    const iam = readTextRel('apps/api/src/modules/core/iam/iam.service.ts');
    expect(iam).toMatch(/reserveLoginAttempt/);
    expect(iam).toMatch(/FOR UPDATE/);
    expect(iam).toMatch(/lockVetoesSuccess/);
    expect(readTextRel('apps/api/src/modules/core/iam/iam.controller.ts')).toMatch(
      /users\/:id\/unlock/,
    );
  });

  it('upload interceptor caps file size, file count and field count', () => {
    const controller = readTextRel('apps/api/src/modules/core/attachments/attachments.controller.ts');
    expect(controller).toMatch(/fileSize:\s*getMaxAttachmentBytes\(\)/);
    expect(controller).toMatch(/files:\s*1/);
    expect(controller).toMatch(/fields:\s*10/);
  });
});

describe.skipIf(!shouldRunLiveApi())('Tier 5 / R1 (live): brute-force & CORS protections', () => {
  it('returns 429 once one e-mail exceeds the login rate limit, without throttling other e-mails', async () => {
    const client = new ErpApiClient();
    const base = await apiBase(client);
    const victim = `${runTag('r1rate').toLowerCase()}@alnoor.erp.local`;

    // An empty password fails request validation (400) before any bcrypt work, but the throttler
    // (which runs first, keyed by IP + e-mail) still counts the attempt.
    const attempt = async (email: string): Promise<number> => {
      const res = await fetch(`${base}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password: '' }),
        signal: AbortSignal.timeout(15_000),
      });
      await res.text();
      return res.status;
    };

    const statuses: number[] = [];
    for (let i = 0; i < LOGIN_LIMIT + 5; i += 1) {
      statuses.push(await attempt(victim));
    }

    expect(statuses[0]).not.toBe(429);
    expect(statuses.slice(0, LOGIN_LIMIT).every((s) => s !== 429)).toBe(true);
    expect(statuses.slice(LOGIN_LIMIT)).toContain(429);
    expect(statuses[statuses.length - 1]).toBe(429);

    const other = await attempt(`${runTag('r1rate2').toLowerCase()}@alnoor.erp.local`);
    expect(other).not.toBe(429);
  }, 120_000);

  it('locks a dedicated account after repeated wrong passwords: the correct password is then rejected with the same generic 401', async () => {
    const admin = await loginAdmin();
    const password = 'Lockout@12345';
    const email = await createDedicatedUser(admin, password);

    const client = new ErpApiClient();
    let wrongMessage = '';
    for (let i = 0; i < MAX_FAILED; i += 1) {
      const res = await client.login(email, 'Wrong#Password1');
      expect(res.status).toBe(401);
      wrongMessage = JSON.stringify((res.data as { message?: unknown }).message);
    }
    expect(wrongMessage).toContain(GENERIC_401);

    const locked = await client.login(email, password);
    expect(locked.status).toBe(401);
    expect(JSON.stringify((locked.data as { message?: unknown }).message)).toContain(GENERIC_401);
    expect(client.getContext().accessToken).toBeUndefined();
  }, 120_000);

  it('resets the failure counter after a successful login (failures below the threshold never lock)', async () => {
    const admin = await loginAdmin();
    const password = 'Reset@12345678';
    const email = await createDedicatedUser(admin, password);
    const client = new ErpApiClient();

    for (let round = 0; round < 2; round += 1) {
      for (let i = 0; i < MAX_FAILED - 1; i += 1) {
        const bad = await client.login(email, 'Wrong#Password1');
        expect(bad.status).toBe(401);
      }
      const ok = await client.login(email, password);
      assertStatus(ok, [200, 201], `round ${round} successful login after ${MAX_FAILED - 1} failures`);
    }
  }, 120_000);

  it('does not reflect a disallowed Origin and never sends Access-Control-Allow-Credentials', async () => {
    const client = new ErpApiClient();
    const base = await apiBase(client);
    const evil = 'https://evil.example.invalid';

    const simple = await fetch(`${base}/health`, {
      headers: { Origin: evil },
      signal: AbortSignal.timeout(10_000),
    });
    await simple.text();
    expect(simple.headers.get('access-control-allow-origin')).toBeNull();
    expect(simple.headers.get('access-control-allow-credentials')).toBeNull();

    const preflight = await fetch(`${base}/auth/login`, {
      method: 'OPTIONS',
      headers: {
        Origin: evil,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'authorization,content-type',
      },
      signal: AbortSignal.timeout(10_000),
    });
    await preflight.text();
    expect(preflight.headers.get('access-control-allow-origin')).toBeNull();
    expect(preflight.headers.get('access-control-allow-credentials')).toBeNull();
  });

  it('allows the configured web origin exactly (not "*") and still omits Allow-Credentials', async () => {
    const client = new ErpApiClient();
    const base = await apiBase(client);
    const origin = allowedOrigin();

    const res = await fetch(`${base}/health`, {
      headers: { Origin: origin },
      signal: AbortSignal.timeout(10_000),
    });
    await res.text();
    expect(res.headers.get('access-control-allow-origin')).toBe(origin);
    expect(res.headers.get('access-control-allow-credentials')).toBeNull();
  });
});

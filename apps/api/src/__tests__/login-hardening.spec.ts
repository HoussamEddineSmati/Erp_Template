import { type INestApplication, Controller, HttpCode, Post } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { Test } from '@nestjs/testing';
import { UnauthorizedException } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getLockoutConfig } from '../common/config/env';
import type { ErpDatabase } from '../common/db/drizzle.tokens';
import {
  appThrottlerOptions,
  LoginThrottle,
  loginTracker,
} from '../common/throttle/throttle.config';
import type { AuditService } from '../modules/core/audit/audit.service';
import { IamService } from '../modules/core/iam/iam.service';
import {
  DUMMY_PASSWORD_HASH,
  isLocked,
  lockVetoesSuccess,
  registerFailedAttempt,
} from '../modules/core/iam/login-lockout';

const CONFIG = { maxFailedAttempts: 3, lockoutMs: 10 * 60_000 };
const NOW = new Date('2026-12-04T10:00:00.000Z');

describe('login lockout state machine (R1 M-1)', () => {
  it('counts failures and locks exactly when the threshold is reached', () => {
    let state = { failedLoginCount: 0, lockedUntil: null as Date | null };
    state = registerFailedAttempt(state, NOW, CONFIG);
    expect(state).toEqual({ failedLoginCount: 1, lockedUntil: null });
    state = registerFailedAttempt(state, NOW, CONFIG);
    expect(state).toEqual({ failedLoginCount: 2, lockedUntil: null });
    state = registerFailedAttempt(state, NOW, CONFIG);
    expect(state.failedLoginCount).toBe(3);
    expect(state.lockedUntil?.getTime()).toBe(NOW.getTime() + CONFIG.lockoutMs);
    expect(isLocked(state, NOW)).toBe(true);
    expect(isLocked(state, new Date(NOW.getTime() + CONFIG.lockoutMs - 1))).toBe(true);
    expect(isLocked(state, new Date(NOW.getTime() + CONFIG.lockoutMs))).toBe(false);
  });

  it('does not extend an active lock', () => {
    const locked = { failedLoginCount: 3, lockedUntil: new Date(NOW.getTime() + 60_000) };
    expect(registerFailedAttempt(locked, NOW, CONFIG)).toBe(locked);
  });

  it('restarts the counter after a lock has expired', () => {
    const expired = { failedLoginCount: 3, lockedUntil: new Date(NOW.getTime() - 1) };
    expect(registerFailedAttempt(expired, NOW, CONFIG)).toEqual({
      failedLoginCount: 1,
      lockedUntil: null,
    });
  });
});

describe('dummy bcrypt hash', () => {
  it('is a well-formed cost-10 bcrypt hash that matches nothing realistic', () => {
    expect(bcrypt.getRounds(DUMMY_PASSWORD_HASH)).toBe(10);
    expect(bcrypt.compareSync('ErpAdmin@2026', DUMMY_PASSWORD_HASH)).toBe(false);
    expect(bcrypt.compareSync('', DUMMY_PASSWORD_HASH)).toBe(false);
  });
});

interface FakeUser {
  id: string;
  companyId: string;
  defaultBranchId: string | null;
  email: string;
  passwordHash: string;
  fullNameEn: string;
  fullNameAr: string;
  preferredLocale: 'en';
  isActive: boolean;
  failedLoginCount: number;
  lockedUntil: Date | null;
}

/**
 * The fake models what Postgres guarantees for the reservation statement: the single conditional
 * `UPDATE ... WHERE not locked RETURNING *` executes atomically per row (here: synchronously inside
 * `returning()`), so parallel callers observe each other's increments.
 */
function buildIam(user: FakeUser | undefined) {
  const txUpdates: Array<Record<string, unknown>> = [];
  const refreshInserts: unknown[] = [];
  const state = {
    failedLoginCount: user?.failedLoginCount ?? 0,
    lockedUntil: user?.lockedUntil ?? null,
  };
  const reservation = {
    calls: 0,
    matched: 0,
  };
  const reserve = () => {
    reservation.calls += 1;
    if (!user || !user.isActive) {
      return [];
    }
    const now = new Date();
    if (isLocked(state, now)) {
      return [];
    }
    const next = registerFailedAttempt(state, now, getLockoutConfig());
    state.failedLoginCount = next.failedLoginCount;
    state.lockedUntil = next.lockedUntil;
    reservation.matched += 1;
    return [{ ...user, ...state }];
  };
  const tx = {
    execute: vi.fn(async () => ({
      rows: user
        ? [{ is_active: user.isActive, locked_until: state.lockedUntil }]
        : [],
    })),
    update: vi.fn(() => ({
      set: vi.fn((vals: Record<string, unknown>) => ({
        where: vi.fn(async () => {
          txUpdates.push(vals);
          if ('failedLoginCount' in vals) {
            state.failedLoginCount = vals.failedLoginCount as number;
            state.lockedUntil = (vals.lockedUntil as Date | null) ?? null;
          }
          return [];
        }),
      })),
    })),
    insert: vi.fn(() => ({
      values: vi.fn(async (v: unknown) => {
        refreshInserts.push(v);
        return [];
      }),
    })),
  };
  const db = {
    // db.update(...) outside a transaction == the atomic attempt reservation
    update: vi.fn(() => ({
      set: vi.fn(() => ({
        where: vi.fn(() => ({ returning: vi.fn(async () => reserve()) })),
      })),
    })),
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        innerJoin: vi.fn(() => ({ where: vi.fn(async () => []) })),
      })),
    })),
    transaction: vi.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx)),
  } as unknown as ErpDatabase;
  const iam = new IamService(
    db,
    new JwtService({ secret: 'unit-test-secret-unit-test-secret-1234' }),
    { log: vi.fn() } as unknown as AuditService,
  );
  return { iam, db, tx, txUpdates, refreshInserts, state, reservation };
}

describe('lockVetoesSuccess', () => {
  const at = (ms: number) => new Date(NOW.getTime() + ms);
  it('never vetoes when no lock exists', () => {
    expect(lockVetoesSuccess(null, null)).toBe(false);
    expect(lockVetoesSuccess(null, at(1000))).toBe(false);
  });
  it('vetoes a lock set by a concurrent attempt but not the lock this very attempt set', () => {
    expect(lockVetoesSuccess(at(1000), null)).toBe(true);
    expect(lockVetoesSuccess(at(1000), at(2000))).toBe(true);
    expect(lockVetoesSuccess(at(1000), at(1000))).toBe(false);
  });
});

describe('IamService.login hardening', () => {
  const baseUser: FakeUser = {
    id: '44444444-4444-4444-8444-444444444444',
    companyId: '11111111-1111-4111-8111-111111111111',
    defaultBranchId: null,
    email: 'user@erp.local',
    passwordHash: bcrypt.hashSync('Correct#Pass1', 4),
    fullNameEn: 'U',
    fullNameAr: 'م',
    preferredLocale: 'en',
    isActive: true,
    failedLoginCount: 0,
    lockedUntil: null,
  };

  beforeEach(() => {
    process.env.LOGIN_MAX_FAILED_ATTEMPTS = '3';
    process.env.LOGIN_LOCKOUT_MINUTES = '10';
  });
  afterEach(() => {
    delete process.env.LOGIN_MAX_FAILED_ATTEMPTS;
    delete process.env.LOGIN_LOCKOUT_MINUTES;
    vi.restoreAllMocks();
  });

  it('compares against the constant dummy hash when the user does not exist (timing parity)', async () => {
    const compareSpy = vi.spyOn(bcrypt, 'compare');
    const { iam, reservation, db } = buildIam(undefined);
    await expect(
      iam.login({ email: 'ghost@erp.local', password: 'Whatever#1' }),
    ).rejects.toThrow('Invalid email or password');
    expect(compareSpy).toHaveBeenCalledTimes(1);
    expect(compareSpy).toHaveBeenCalledWith('Whatever#1', DUMMY_PASSWORD_HASH);
    // m1: the same single statement runs for unknown e-mails; no transaction on the failure path.
    expect(reservation.calls).toBe(1);
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it('compares against the dummy hash for inactive accounts and returns the same generic 401', async () => {
    const compareSpy = vi.spyOn(bcrypt, 'compare');
    const { iam, state } = buildIam({ ...baseUser, isActive: false });
    await expect(
      iam.login({ email: baseUser.email, password: 'Correct#Pass1' }),
    ).rejects.toThrow(new UnauthorizedException('Invalid email or password'));
    expect(compareSpy).toHaveBeenCalledWith('Correct#Pass1', DUMMY_PASSWORD_HASH);
    expect(state.failedLoginCount).toBe(0);
  });

  it('a wrong password on an existing user does the same work as an unknown e-mail: one statement, one bcrypt, no transaction', async () => {
    const compareSpy = vi.spyOn(bcrypt, 'compare');
    const { iam, reservation, db } = buildIam({ ...baseUser });
    await expect(
      iam.login({ email: baseUser.email, password: 'Wrong#Pass' }),
    ).rejects.toThrow('Invalid email or password');
    expect(reservation.calls).toBe(1);
    expect(compareSpy).toHaveBeenCalledTimes(1);
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it('locks the account after N failures; the correct password is then rejected with the same generic 401', async () => {
    const { iam, state, txUpdates, reservation } = buildIam({ ...baseUser });
    for (let i = 1; i <= 3; i += 1) {
      await expect(
        iam.login({ email: baseUser.email, password: 'Wrong#Pass' }),
      ).rejects.toThrow('Invalid email or password');
      expect(state.failedLoginCount).toBe(i);
    }
    expect(state.lockedUntil).not.toBeNull();
    expect(state.lockedUntil!.getTime()).toBeGreaterThan(Date.now() + 9 * 60_000);
    const lockedUntilAtLock = state.lockedUntil!.getTime();
    const matchedAtLock = reservation.matched;

    const compareSpy = vi.spyOn(bcrypt, 'compare');
    const err = await iam
      .login({ email: baseUser.email, password: 'Correct#Pass1' })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnauthorizedException);
    expect((err as UnauthorizedException).message).toBe('Invalid email or password');
    expect(compareSpy).toHaveBeenCalledWith('Correct#Pass1', DUMMY_PASSWORD_HASH);
    // attempts while locked must not be counted, rewrite or extend the lock
    expect(reservation.matched).toBe(matchedAtLock);
    expect(state.lockedUntil!.getTime()).toBe(lockedUntilAtLock);
    expect(txUpdates).toHaveLength(0);
  });

  it('resets the (pre-incremented) counter on a successful login', async () => {
    const { iam, txUpdates, state, refreshInserts } = buildIam({ ...baseUser, failedLoginCount: 1 });
    const result = await iam.login({ email: baseUser.email, password: 'Correct#Pass1' });
    expect(result.accessToken).toBeTruthy();
    expect(refreshInserts).toHaveLength(1);
    const reset = txUpdates.find((u) => 'failedLoginCount' in u);
    expect(reset).toMatchObject({ failedLoginCount: 0, lockedUntil: null });
    expect(state.failedLoginCount).toBe(0);
    expect(state.lockedUntil).toBeNull();
  });

  it('the attempt that itself reaches the limit may still succeed with the right password and clears its own lock', async () => {
    const { iam, state } = buildIam({ ...baseUser, failedLoginCount: 2 });
    const result = await iam.login({ email: baseUser.email, password: 'Correct#Pass1' });
    expect(result.accessToken).toBeTruthy();
    expect(state.failedLoginCount).toBe(0);
    expect(state.lockedUntil).toBeNull();
  });

  it('parallel wrong guesses: at most N attempts are verified by bcrypt, then the account is locked (M1 race)', async () => {
    const compareSpy = vi.spyOn(bcrypt, 'compare');
    const { iam, state, reservation } = buildIam({ ...baseUser });
    const parallel = 12;
    const results = await Promise.allSettled(
      Array.from({ length: parallel }, () =>
        iam.login({ email: baseUser.email, password: 'Wrong#Pass' }),
      ),
    );
    expect(results.every((r) => r.status === 'rejected')).toBe(true);
    for (const r of results) {
      expect((r as PromiseRejectedResult).reason).toBeInstanceOf(UnauthorizedException);
      expect(((r as PromiseRejectedResult).reason as Error).message).toBe('Invalid email or password');
    }
    const verified = compareSpy.mock.calls.filter(([, hash]) => hash === baseUser.passwordHash);
    expect(verified).toHaveLength(3); // LOGIN_MAX_FAILED_ATTEMPTS
    expect(reservation.matched).toBe(3);
    expect(state.failedLoginCount).toBe(3);
    expect(state.lockedUntil).not.toBeNull();
    // every other attempt burned a dummy comparison instead
    expect(compareSpy).toHaveBeenCalledTimes(parallel);

    // the correct password during the lock is still a generic 401
    const err = await iam
      .login({ email: baseUser.email, password: 'Correct#Pass1' })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnauthorizedException);
    expect((err as Error).message).toBe('Invalid email or password');
  });

  it('a correct password whose bcrypt finishes after parallel wrong guesses locked the account is refused', async () => {
    const { iam, state, refreshInserts } = buildIam({ ...baseUser });
    // correct guess reserves attempt 1; the two wrong guesses reserve 2 and 3 (=> lock) before any
    // bcrypt comparison completes. The success path must notice the lock under FOR UPDATE.
    const results = await Promise.allSettled([
      iam.login({ email: baseUser.email, password: 'Correct#Pass1' }),
      iam.login({ email: baseUser.email, password: 'Wrong#Pass' }),
      iam.login({ email: baseUser.email, password: 'Wrong#Pass' }),
    ]);
    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected', 'rejected']);
    expect(((results[0] as PromiseRejectedResult).reason as Error).message).toBe(
      'Invalid email or password',
    );
    expect(refreshInserts).toHaveLength(0);
    expect(state.lockedUntil).not.toBeNull();
    expect(state.failedLoginCount).toBe(3);
  });
});

describe('IamService unlock / reactivation (m2)', () => {
  const ctx = {
    userId: '55555555-5555-4555-8555-555555555555',
    companyId: '11111111-1111-4111-8111-111111111111',
    branchId: null,
    effectiveScope: 'ALL',
    permissions: ['iam:user:manage'],
    correlationId: 'c-1',
  } as never;

  function buildAdminIam(existing: Record<string, unknown> | undefined) {
    const sets: Array<Record<string, unknown>> = [];
    const log = vi.fn(async () => ({}));
    const tx = {
      update: vi.fn(() => ({
        set: vi.fn((vals: Record<string, unknown>) => {
          sets.push(vals);
          return { where: vi.fn(() => ({ returning: vi.fn(async () => [{ id: 'u' }]) })) };
        }),
      })),
    };
    const db = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({ limit: vi.fn(async () => (existing ? [existing] : [])) })),
        })),
      })),
      transaction: vi.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx)),
    } as unknown as ErpDatabase;
    const iam = new IamService(
      db,
      new JwtService({ secret: 'unit-test-secret-unit-test-secret-1234' }),
      { log } as unknown as AuditService,
    );
    return { iam, sets, log };
  }

  it('unlockUser clears failed_login_count / locked_until and audits it', async () => {
    const { iam, sets, log } = buildAdminIam({
      id: '44444444-4444-4444-8444-444444444444',
      defaultBranchId: null,
      failedLoginCount: 5,
      lockedUntil: new Date(Date.now() + 60_000),
    });
    const res = await iam.unlockUser(ctx, '44444444-4444-4444-8444-444444444444');
    expect(res).toEqual({ id: '44444444-4444-4444-8444-444444444444', unlocked: true });
    expect(sets[0]).toMatchObject({ failedLoginCount: 0, lockedUntil: null });
    expect(log).toHaveBeenCalledTimes(1);
  });

  it('unlockUser returns 404 for users outside the company', async () => {
    const { iam } = buildAdminIam(undefined);
    await expect(iam.unlockUser(ctx, '44444444-4444-4444-8444-444444444444')).rejects.toThrow(
      /not found/i,
    );
  });

  it('re-activating a user via updateUser also clears the lock', async () => {
    const { iam, sets } = buildAdminIam({
      id: '44444444-4444-4444-8444-444444444444',
      defaultBranchId: null,
      fullNameEn: 'U',
      isActive: false,
    });
    await iam.updateUser(ctx, '44444444-4444-4444-8444-444444444444', { isActive: true });
    expect(sets[0]).toMatchObject({ isActive: true, failedLoginCount: 0, lockedUntil: null });
    const { iam: iam2, sets: sets2 } = buildAdminIam({
      id: '44444444-4444-4444-8444-444444444444',
      defaultBranchId: null,
      fullNameEn: 'U',
      isActive: true,
    });
    await iam2.updateUser(ctx, '44444444-4444-4444-8444-444444444444', { fullNameEn: 'X' });
    expect(sets2[0]).not.toHaveProperty('failedLoginCount');
  });
});

describe('login throttling (R1 M-1)', () => {
  it('loginTracker keys by IP + hashed, case-insensitive e-mail', () => {
    const a = loginTracker({ ip: '10.0.0.1', body: { email: 'Admin@ERP.local ' } });
    const b = loginTracker({ ip: '10.0.0.1', body: { email: 'admin@erp.local' } });
    const c = loginTracker({ ip: '10.0.0.1', body: { email: 'other@erp.local' } });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).not.toContain('admin');
    expect(loginTracker({ ip: '10.0.0.1', body: {} })).toBe('10.0.0.1');
    expect(loginTracker({ ip: '10.0.0.1', body: { email: { $ne: 1 } } })).toBe('10.0.0.1');
  });

  describe('HTTP', () => {
    let app: INestApplication;
    let baseUrl: string;

    @Controller('auth')
    class ProbeController {
      @Post('login')
      @HttpCode(200)
      @LoginThrottle()
      login() {
        return { ok: true };
      }
    }

    beforeEach(async () => {
      process.env.THROTTLE_LOGIN_LIMIT = '3';
      process.env.THROTTLE_LOGIN_TTL_SECONDS = '60';
      const moduleRef = await Test.createTestingModule({
        imports: [ThrottlerModule.forRoot(appThrottlerOptions)],
        controllers: [ProbeController],
        providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
      }).compile();
      app = moduleRef.createNestApplication();
      await app.listen(0);
      baseUrl = await app.getUrl();
    });
    afterEach(async () => {
      await app.close();
      delete process.env.THROTTLE_LOGIN_LIMIT;
      delete process.env.THROTTLE_LOGIN_TTL_SECONDS;
    });

    async function login(email: string): Promise<number> {
      const res = await fetch(`${baseUrl.replace('[::1]', 'localhost')}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password: 'x' }),
      });
      return res.status;
    }

    it('returns 429 after the configured number of attempts for one e-mail, without affecting other e-mails', async () => {
      const statuses: number[] = [];
      for (let i = 0; i < 5; i += 1) {
        statuses.push(await login('victim@erp.local'));
      }
      expect(statuses).toEqual([200, 200, 200, 429, 429]);
      expect(await login('someone-else@erp.local')).toBe(200);
    });

    it('m2: a per-IP bucket limits password spraying across many different e-mails', async () => {
      process.env.THROTTLE_LOGIN_LIMIT = '1000';
      process.env.THROTTLE_LOGIN_IP_LIMIT = '4';
      try {
        const statuses: number[] = [];
        for (let i = 0; i < 6; i += 1) {
          statuses.push(await login(`spray-${i}@erp.local`));
        }
        expect(statuses).toEqual([200, 200, 200, 200, 429, 429]);
      } finally {
        delete process.env.THROTTLE_LOGIN_IP_LIMIT;
        process.env.THROTTLE_LOGIN_LIMIT = '3';
      }
    });
  });
});

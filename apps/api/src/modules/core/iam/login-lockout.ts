/**
 * Pure per-account brute-force lockout logic (no I/O) so it can be unit-tested in isolation.
 */

/**
 * bcrypt (cost 10) hash of a random value nobody knows. Compared against when the account does
 * not exist, is inactive or is locked, so every login attempt spends the same CPU time and the
 * response time does not reveal which e-mails are registered.
 */
export const DUMMY_PASSWORD_HASH =
  '$2b$10$FjC2CDqKqoNKMLP1ee5HPeyx/pe0DlWYnBkByNKmK8J3hZ51fW.xq';

export interface LockoutState {
  failedLoginCount: number;
  lockedUntil: Date | null;
}

export interface LockoutConfig {
  maxFailedAttempts: number;
  lockoutMs: number;
}

export function isLocked(
  state: Pick<LockoutState, 'lockedUntil'>,
  now: Date,
): boolean {
  return state.lockedUntil !== null && state.lockedUntil.getTime() > now.getTime();
}

/**
 * State after one more failed password attempt. An expired lock restarts the counter at 1 (the
 * attacker does not get a free re-lock on the first miss, a legitimate user is not punished for old
 * failures). Attempts made while still locked do not extend the lock.
 */
export function registerFailedAttempt(
  state: LockoutState,
  now: Date,
  config: LockoutConfig,
): LockoutState {
  if (isLocked(state, now)) {
    return state;
  }
  const previous = state.lockedUntil !== null ? 0 : state.failedLoginCount;
  const failedLoginCount = previous + 1;
  if (failedLoginCount >= config.maxFailedAttempts) {
    return {
      failedLoginCount,
      lockedUntil: new Date(now.getTime() + config.lockoutMs),
    };
  }
  return { failedLoginCount, lockedUntil: null };
}

export const RESET_LOCKOUT_STATE: LockoutState = {
  failedLoginCount: 0,
  lockedUntil: null,
};

/**
 * Decides, inside the success transaction (row locked FOR UPDATE), whether a lock that appeared
 * while the password was being verified must veto the login.
 *
 * `reservedLockedUntil` is the lock value returned by THIS attempt's reservation: non-null only when
 * this very attempt was the one that reached the limit (its own verified guess is still allowed to
 * succeed). Any other non-null `currentLockedUntil` means a concurrent attempt locked the account in
 * the meantime, so the (even correct) password must be refused with the generic 401.
 */
export function lockVetoesSuccess(
  currentLockedUntil: Date | null,
  reservedLockedUntil: Date | null,
): boolean {
  if (currentLockedUntil === null) {
    return false;
  }
  return (
    reservedLockedUntil === null ||
    currentLockedUntil.getTime() !== reservedLockedUntil.getTime()
  );
}

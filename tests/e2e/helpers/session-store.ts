import crypto from 'node:crypto';
import fs from 'node:fs';

/**
 * Shared, short-lived "setup session" store for the E2E suite.
 *
 * Why: the API throttles POST /auth/login (per IP+e-mail, per IP, plus account lockout). The suite
 * has ~150 incidental setup logins with the three seeded users, spread over ~60 test files running
 * in parallel forks. global-setup performs ONE real login per seeded user and publishes the access
 * tokens in a JSON file; `ErpApiClient.loginCached()` reads them instead of calling the endpoint.
 *
 * Safety rules (do not weaken):
 *  - Only the stateless ACCESS token is shared. The refresh token is never written to the file and
 *    never handed to a cached client, so refresh rotation / logout / reuse-detection tests (which
 *    must call the real `login()` for their own session) cannot be disturbed by a shared session.
 *  - Entries are keyed by e-mail and bound to a hash of the password used, so a caller passing
 *    different credentials never receives somebody else's session.
 *  - global-setup re-logs in on a timer (a real login, not a refresh) so tokens stay valid during
 *    runs longer than JWT_ACCESS_EXPIRES_IN; readers also reject tokens that are about to expire.
 */

export const SESSION_FILE_ENV = '__ERP_E2E_SESSION_FILE';

/** A cached token must have at least this much life left (or a quarter of its lifetime) to be handed out. */
export const MIN_REMAINING_MS = 90_000;

export interface StoredSession {
  email: string;
  passwordHash: string;
  /** Login response body with the refresh token removed. */
  body: Record<string, unknown>;
  accessToken: string;
  /** Epoch ms of JWT `exp`. */
  expiresAtMs: number;
  /** Epoch ms of JWT `iat` (null when absent); used to scale the freshness margin for short-lived tokens. */
  issuedAtMs: number | null;
}

export interface SessionFile {
  sessions: Record<string, StoredSession>;
}

export function sessionKey(email: string): string {
  return email.trim().toLowerCase();
}

export function hashPassword(password: string): string {
  return crypto.createHash('sha256').update(password).digest('hex');
}

/** Reads `exp` (and `iat`) from a JWT without verifying it; null when unparseable. */
export function decodeJwtTimes(token: string): { expMs: number; iatMs: number | null } | null {
  const part = token.split('.')[1];
  if (!part) {
    return null;
  }
  try {
    const json = JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as {
      exp?: unknown;
      iat?: unknown;
    };
    if (typeof json.exp !== 'number') {
      return null;
    }
    return {
      expMs: json.exp * 1000,
      iatMs: typeof json.iat === 'number' ? json.iat * 1000 : null,
    };
  } catch {
    return null;
  }
}

export function isFresh(
  session: Pick<StoredSession, 'expiresAtMs' | 'issuedAtMs'>,
  now = Date.now(),
): boolean {
  const lifetimeMs = session.issuedAtMs === null ? null : session.expiresAtMs - session.issuedAtMs;
  const margin =
    lifetimeMs === null ? MIN_REMAINING_MS : Math.min(MIN_REMAINING_MS, lifetimeMs / 4);
  return session.expiresAtMs - now >= margin;
}

/** Atomic write (temp file + rename) so readers never observe a half-written file. */
export function writeSessionFile(file: string, content: SessionFile): void {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(content), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function readSessionFile(file: string | undefined): SessionFile | null {
  if (!file) {
    return null;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as SessionFile;
    return parsed && typeof parsed === 'object' && parsed.sessions ? parsed : null;
  } catch {
    return null;
  }
}

export function readSharedSession(email: string, password: string): StoredSession | null {
  const file = readSessionFile(process.env[SESSION_FILE_ENV]);
  const entry = file?.sessions[sessionKey(email)];
  if (!entry || entry.passwordHash !== hashPassword(password) || !isFresh(entry)) {
    return null;
  }
  return entry;
}

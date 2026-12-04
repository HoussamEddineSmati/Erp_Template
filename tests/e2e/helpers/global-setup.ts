import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSharedSession } from './api-client.js';
import { ERP_API_URL, loadEnvFiles, probeApiLive, probeDbLive, probeWebLive } from './env.js';
import { SEEDED_SESSION_USERS } from './fixtures.js';
import {
  SESSION_FILE_ENV,
  type SessionFile,
  type StoredSession,
  sessionKey,
  writeSessionFile,
} from './session-store.js';

const MAX_REFRESH_INTERVAL_MS = 5 * 60_000;
const MIN_REFRESH_INTERVAL_MS = 5_000;

/**
 * One REAL login per seeded user, published for `ErpApiClient.loginCached()` (see session-store.ts).
 * A failed login is simply omitted: workers then fall back to one real login per process.
 */
async function publishSessions(file: string, previous: SessionFile): Promise<number> {
  const next: SessionFile = { sessions: { ...previous.sessions } };
  let shortestLifetimeMs = Number.POSITIVE_INFINITY;
  for (const user of SEEDED_SESSION_USERS) {
    const result = await createSharedSession(ERP_API_URL, user.email, user.password);
    if ('status' in result) {
      console.warn(
        `[e2e global-setup] shared session login for ${user.email} failed (HTTP ${result.status}); ` +
          'tests will fall back to per-process logins',
      );
      continue;
    }
    const stored: StoredSession = result;
    next.sessions[sessionKey(user.email)] = stored;
    shortestLifetimeMs = Math.min(shortestLifetimeMs, stored.expiresAtMs - Date.now());
  }
  writeSessionFile(file, next);
  sessionsState = next;
  return shortestLifetimeMs;
}

let sessionsState: SessionFile = { sessions: {} };

function refreshInterval(shortestLifetimeMs: number): number {
  if (!Number.isFinite(shortestLifetimeMs)) {
    return MAX_REFRESH_INTERVAL_MS;
  }
  // Renew well before expiry (a third of the token life, capped), so readers always see a fresh token.
  return Math.max(MIN_REFRESH_INTERVAL_MS, Math.min(MAX_REFRESH_INTERVAL_MS, shortestLifetimeMs / 3));
}

export async function setup(): Promise<() => Promise<void>> {
  loadEnvFiles();

  const [apiLive, webLive, dbLive] = await Promise.all([
    probeApiLive(),
    probeWebLive(),
    probeDbLive(),
  ]);

  process.env.__ERP_API_LIVE = apiLive ? '1' : '0';
  process.env.__ERP_WEB_LIVE = webLive ? '1' : '0';
  process.env.__ERP_DB_LIVE = dbLive ? '1' : '0';

  let timer: NodeJS.Timeout | undefined;
  let sessionFile: string | undefined;

  if (apiLive) {
    sessionFile = path.join(os.tmpdir(), `erp-e2e-sessions-${process.pid}-${Date.now()}.json`);
    process.env[SESSION_FILE_ENV] = sessionFile;
    const file = sessionFile;
    const lifetime = await publishSessions(file, sessionsState);
    const schedule = (delayMs: number): void => {
      timer = setTimeout(() => {
        void publishSessions(file, sessionsState)
          .then((nextLifetime) => schedule(refreshInterval(nextLifetime)))
          .catch(() => schedule(MIN_REFRESH_INTERVAL_MS * 6));
      }, delayMs);
      timer.unref();
    };
    schedule(refreshInterval(lifetime));
  }

  return async () => {
    if (timer) {
      clearTimeout(timer);
    }
    if (sessionFile) {
      fs.rmSync(sessionFile, { force: true });
      delete process.env[SESSION_FILE_ENV];
    }
  };
}

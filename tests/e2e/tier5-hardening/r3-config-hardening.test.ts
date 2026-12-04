import { describe, expect, it } from 'vitest';
import {
  existsRel,
  listFilesRel,
  readJsonRel,
  readTextRel,
} from '../helpers/workspace-inspector.js';

/**
 * Tier 5 / R3: static infrastructure & configuration hardening checks (no live services needed).
 */

interface TurboConfig {
  globalEnv?: string[];
  globalPassThroughEnv?: string[];
  tasks?: Record<string, { dependsOn?: string[] }>;
}

/** Every `process.env.NAME` read by runtime code of the api, web app and shared packages. */
function runtimeEnvVarsRead(): string[] {
  const roots = ['apps/api/src', 'apps/web/src', 'packages/database/src', 'packages/shared/src'];
  const files = roots.flatMap((root) =>
    listFilesRel(root, { extensions: ['.ts', '.tsx'], ignoreDirs: ['__tests__'] }),
  );
  files.push(...['apps/web/next.config.mjs', 'apps/web/security-headers.mjs'].filter(existsRel));
  const names = new Set<string>();
  for (const file of files) {
    for (const m of readTextRel(file).matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)) {
      names.add(m[1]!);
    }
  }
  return [...names].sort();
}

describe('Tier 5 / R3: config hardening (static)', () => {
  it('turbo.json disables telemetry and lists TURBO/DO_NOT_TRACK in globalEnv', () => {
    const turbo = readJsonRel<TurboConfig>('turbo.json');
    expect(turbo.globalEnv).toEqual(
      expect.arrayContaining(['TURBO_TELEMETRY_DISABLED', 'DO_NOT_TRACK', 'NEXT_TELEMETRY_DISABLED']),
    );
    const env = readTextRel('.env.example');
    expect(env).toMatch(/^TURBO_TELEMETRY_DISABLED=1$/m);
    expect(env).toMatch(/^DO_NOT_TRACK=1$/m);
  });

  it('turbo strict env mode passes through every runtime variable the api/web read', () => {
    const turbo = readJsonRel<TurboConfig>('turbo.json');
    const declared = new Set([...(turbo.globalEnv ?? []), ...(turbo.globalPassThroughEnv ?? [])]);
    const read = runtimeEnvVarsRead();
    expect(read.length).toBeGreaterThan(5);
    const missing = read.filter((name) => !declared.has(name));
    expect(
      missing,
      `turbo.json globalEnv/globalPassThroughEnv is missing runtime vars: ${missing.join(', ')}`,
    ).toEqual([]);
  });

  it('typecheck waits for upstream builds (packages are consumed via dist)', () => {
    const turbo = readJsonRel<TurboConfig>('turbo.json');
    expect(turbo.tasks?.typecheck?.dependsOn).toContain('^build');
  });

  it('drizzle.config.ts filters vertical tables so db:push --force cannot drop them', () => {
    const cfg = readTextRel('packages/database/drizzle.config.ts');
    expect(cfg).toMatch(/tablesFilter:\s*\[\s*['"]!v_\*['"]\s*\]/);
  });

  it('docker-compose publishes every port on 127.0.0.1 only', () => {
    const compose = readTextRel('docker-compose.yml');
    const portLines = compose
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => /^-\s*['"]?[^'"]*:\d+['"]?$/.test(l) && /\$\{[A-Z_]+_PORT|\d+:\d+/.test(l));
    expect(portLines.length).toBeGreaterThanOrEqual(4);
    for (const line of portLines) {
      expect(line, `port mapping must be loopback-bound: ${line}`).toMatch(/['"]?127\.0\.0\.1:/);
    }
  });

  it('docker-compose pins the minio image and password-protects redis', () => {
    const compose = readTextRel('docker-compose.yml');
    const imageLine = compose.split(/\r?\n/).find((l) => /image:.*minio\/minio/.test(l));
    expect(imageLine).toBeDefined();
    expect(imageLine).not.toMatch(/:latest/);
    expect(imageLine).toMatch(/RELEASE\.\d{4}-\d{2}-\d{2}T/);
    expect(compose).toMatch(/--requirepass/);
    const env = readTextRel('.env.example');
    expect(env).toMatch(/^REDIS_PASSWORD=.+$/m);
    expect(env).toMatch(/^REDIS_URL=redis:\/\/:[^@]+@/m);
    expect(env).toMatch(/^MINIO_API_PORT=/m);
    expect(env).toMatch(/^MINIO_CONSOLE_PORT=/m);
  });

  it('.gitignore blocks env variants, keys and compose overrides; .gitattributes enforces LF', () => {
    const ignore = readTextRel('.gitignore');
    for (const entry of ['.env.*', '!.env.example', '*.pem', 'docker-compose.override.yml']) {
      expect(ignore.split(/\r?\n/)).toContain(entry);
    }
    expect(existsRel('.gitattributes')).toBe(true);
    expect(readTextRel('.gitattributes')).toMatch(/^\*\s+text=auto\s+eol=lf$/m);
  });

  it('engines/pnpm settings are consistent and no dead pnpm-11-ignored .npmrc keys remain', () => {
    const pkg = readJsonRel<{ engines?: Record<string, string>; packageManager?: string }>('package.json');
    expect(pkg.engines?.node).toBe('>=24');
    expect(pkg.engines?.pnpm).toBe('>=11.7.0');
    const npmrc = existsRel('.npmrc') ? readTextRel('.npmrc') : '';
    const activeKeys = npmrc
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l !== '' && !l.startsWith('#'));
    expect(activeKeys, '.npmrc must not carry settings that pnpm 11 ignores').toEqual([]);
  });

  it('package manifests: typecheck is --noEmit, api has no unused ioredis and uses env-file start scripts', () => {
    for (const pkgPath of ['packages/shared/package.json', 'packages/database/package.json']) {
      const pkg = readJsonRel<{ scripts?: Record<string, string> }>(pkgPath);
      expect(pkg.scripts?.typecheck, pkgPath).toMatch(/tsc .*--noEmit/);
      expect(pkg.scripts?.build, pkgPath).not.toMatch(/--noEmit/);
    }
    const api = readJsonRel<{
      scripts?: Record<string, string>;
      dependencies?: Record<string, string>;
    }>('apps/api/package.json');
    expect(api.dependencies?.ioredis).toBeUndefined();
    expect(api.dependencies?.['@nestjs/throttler']).toMatch(/6\./);
    expect(api.scripts?.start).toMatch(/--env-file-if-exists=\.\.\/\.\.\/\.env/);
    expect(api.scripts?.dev).toMatch(/--env-file-if-exists=\.\.\/\.\.\/\.env/);
  });

  it('every rate-limit/lockout/CORS knob read by the api is documented in .env.example', () => {
    const env = readTextRel('.env.example');
    for (const name of [
      'CORS_ORIGINS',
      'THROTTLE_LIMIT',
      'THROTTLE_LOGIN_LIMIT',
      'THROTTLE_LOGIN_TTL_SECONDS',
      'THROTTLE_REFRESH_LIMIT',
      'LOGIN_MAX_FAILED_ATTEMPTS',
      'LOGIN_LOCKOUT_MINUTES',
      'MAX_ATTACHMENT_BYTES',
    ]) {
      expect(env, `${name} must be documented in .env.example`).toMatch(new RegExp(`^#?\\s*${name}=`, 'm'));
    }
  });
});

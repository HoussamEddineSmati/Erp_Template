import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import path from 'node:path';

const HELPERS_DIR =
  typeof __dirname !== 'undefined' ? __dirname : path.resolve(process.cwd(), 'tests/e2e/helpers');
export const TESTS_E2E_DIR = path.resolve(HELPERS_DIR, '..');
export const REPO_ROOT = path.resolve(TESTS_E2E_DIR, '../..');

function parseDotEnvLine(line: string): [string, string] | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) {
    return null;
  }
  const withoutExport = trimmed.startsWith('export ') ? trimmed.slice(7).trim() : trimmed;
  const eqIndex = withoutExport.indexOf('=');
  if (eqIndex <= 0) {
    return null;
  }
  const key = withoutExport.slice(0, eqIndex).trim();
  let value = withoutExport.slice(eqIndex + 1).trim();
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    value = value.slice(1, -1);
  }
  return [key, value];
}

export function loadEnvFiles(): void {
  for (const filename of ['.env', '.env.e2e']) {
    const filePath = path.join(REPO_ROOT, filename);
    if (!fs.existsSync(filePath)) {
      continue;
    }
    const content = fs.readFileSync(filePath, 'utf8');
    for (const line of content.split(/\r?\n/)) {
      const parsed = parseDotEnvLine(line);
      if (parsed && process.env[parsed[0]] === undefined) {
        process.env[parsed[0]] = parsed[1];
      }
    }
  }
}

loadEnvFiles();

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

export const ERP_API_URL = stripTrailingSlash(process.env.ERP_API_URL ?? 'http://127.0.0.1:4000');
export const ERP_WEB_URL = stripTrailingSlash(process.env.ERP_WEB_URL ?? 'http://127.0.0.1:3000');
export const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgresql://erp:erp_dev_password@127.0.0.1:5432/erp_db';

export const REQUIRE_FULL_APP = process.env.ERP_REQUIRE_FULL_APP === '1';
export const REQUIRE_M1 = REQUIRE_FULL_APP || process.env.ERP_REQUIRE_M1 === '1';

export function hasRootConfigs(): boolean {
  const required = [
    'package.json',
    'pnpm-workspace.yaml',
    'turbo.json',
    'tsconfig.base.json',
    'docker-compose.yml',
    '.env.example',
  ];
  return required.every((rel) => fs.existsSync(path.join(REPO_ROOT, rel)));
}

export function hasDocsArchitecture(): boolean {
  const docsDir = path.join(REPO_ROOT, 'docs', 'architecture');
  if (!fs.existsSync(docsDir)) {
    return false;
  }
  return fs.readdirSync(docsDir).some((name) => name.endsWith('.md'));
}

export function hasSharedPackage(): boolean {
  const pkgDir = path.join(REPO_ROOT, 'packages', 'shared');
  if (!fs.existsSync(path.join(pkgDir, 'package.json'))) {
    return false;
  }
  return (
    fs.existsSync(path.join(pkgDir, 'src', 'index.ts')) ||
    fs.existsSync(path.join(pkgDir, 'src', 'money.ts')) ||
    fs.existsSync(path.join(pkgDir, 'dist', 'index.js'))
  );
}

export function hasDatabasePackage(): boolean {
  const pkgDir = path.join(REPO_ROOT, 'packages', 'database');
  if (!fs.existsSync(path.join(pkgDir, 'package.json'))) {
    return false;
  }
  return fs.existsSync(path.join(pkgDir, 'src', 'schema'));
}

export function hasApiApp(): boolean {
  const apiDir = path.join(REPO_ROOT, 'apps', 'api');
  return (
    fs.existsSync(path.join(apiDir, 'package.json')) &&
    fs.existsSync(path.join(apiDir, 'src', 'main.ts'))
  );
}

export function hasWebApp(): boolean {
  const webDir = path.join(REPO_ROOT, 'apps', 'web');
  return (
    fs.existsSync(path.join(webDir, 'package.json')) &&
    fs.existsSync(path.join(webDir, 'src', 'app'))
  );
}

export function hasAnyWorkspaceArtifact(): boolean {
  return (
    fs.existsSync(path.join(REPO_ROOT, 'package.json')) ||
    fs.existsSync(path.join(REPO_ROOT, 'packages')) ||
    fs.existsSync(path.join(REPO_ROOT, 'apps')) ||
    fs.existsSync(path.join(REPO_ROOT, 'docs', 'architecture'))
  );
}

export function isWorkspaceReady(): boolean {
  return hasRootConfigs() && hasSharedPackage() && hasDatabasePackage();
}

export function isApiLive(): boolean {
  return process.env.__ERP_API_LIVE === '1';
}

export function isDbLive(): boolean {
  return process.env.__ERP_DB_LIVE === '1';
}

export function isWebLive(): boolean {
  return process.env.__ERP_WEB_LIVE === '1';
}

export function shouldRunLiveApi(): boolean {
  return isApiLive() || REQUIRE_FULL_APP;
}

export function shouldRunLiveDb(): boolean {
  return isDbLive() || REQUIRE_FULL_APP;
}

export function shouldRunLiveWeb(): boolean {
  return isWebLive() || REQUIRE_FULL_APP;
}

export function isTcpPortOpen(host: string, port: number, timeoutMs = 800): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    let settled = false;
    const finish = (result: boolean) => {
      if (!settled) {
        settled = true;
        socket.destroy();
        resolve(result);
      }
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

export async function probeApiLive(): Promise<boolean> {
  for (const healthPath of ['/health', '/api/health', '/api/v1/health']) {
    try {
      const res = await fetch(`${ERP_API_URL}${healthPath}`, {
        signal: AbortSignal.timeout(1500),
      });
      if (res.ok) {
        return true;
      }
    } catch {
      // Try next prefix or treat offline
    }
  }
  return false;
}

export async function probeWebLive(): Promise<boolean> {
  try {
    const res = await fetch(`${ERP_WEB_URL}/en`, {
      redirect: 'manual',
      signal: AbortSignal.timeout(1500),
    });
    return res.status >= 200 && res.status < 400;
  } catch {
    return false;
  }
}

export interface PgClientInstance {
  connect: () => Promise<void>;
  query: <R extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ) => Promise<{ rows: R[] }>;
  end: () => Promise<void>;
}

export interface PgClientConstructor {
  new (opts: { connectionString: string; connectionTimeoutMillis?: number }): PgClientInstance;
}

export interface PgModule {
  Client: PgClientConstructor;
}

export async function loadPgModule(): Promise<PgModule> {
  const pkgJsonPath = path.join(REPO_ROOT, 'packages', 'database', 'package.json');
  const pgName = ['p', 'g'].join('');
  let raw: unknown;

  if (fs.existsSync(pkgJsonPath)) {
    try {
      const dbRequire = createRequire(pkgJsonPath);
      raw = dbRequire(pgName);
    } catch {
      raw = await import(pgName);
    }
  } else {
    raw = await import(pgName);
  }

  const candidate = raw as {
    Client?: PgClientConstructor;
    default?: { Client?: PgClientConstructor };
  };
  const Client = candidate.Client ?? candidate.default?.Client;
  if (!Client) {
    throw new Error(
      `Cannot resolve pg Client constructor from ${pkgJsonPath} or hoisted node_modules`,
    );
  }
  return { Client };
}

export async function probeDbLive(): Promise<boolean> {
  try {
    const parsed = new URL(DATABASE_URL);
    const host = parsed.hostname || '127.0.0.1';
    const port = Number(parsed.port || '5432');
    const tcpOk = await isTcpPortOpen(host, port, 800);
    if (!tcpOk) {
      return false;
    }
    const { Client } = await loadPgModule();
    const client = new Client({
      connectionString: DATABASE_URL,
      connectionTimeoutMillis: 1500,
    });
    try {
      await client.connect();
      await client.query('SELECT 1');
      return true;
    } finally {
      await client.end().catch(() => undefined);
    }
  } catch {
    return false;
  }
}

export async function loadSharedModule<T = Record<string, unknown>>(subpath?: string): Promise<T> {
  if (!hasSharedPackage()) {
    throw new Error(
      `Cannot load @erp/shared${subpath ? `/${subpath}` : ''}: packages/shared is not present in ${REPO_ROOT}`,
    );
  }
  const base = ['@erp', 'shared'].join('/');
  if (subpath) {
    const candidates = [
      path.join(REPO_ROOT, 'packages/shared/src', `${subpath}.ts`),
      path.join(REPO_ROOT, 'packages/shared/src', subpath, 'index.ts'),
      path.join(REPO_ROOT, 'packages/shared/dist', `${subpath}.js`),
    ];
    if (candidates.some((p) => fs.existsSync(p))) {
      const target = `${base}/${subpath}`;
      return (await import(target)) as T;
    }
  }
  return (await import(base)) as T;
}

export async function loadDatabaseModule<T = Record<string, unknown>>(subpath?: string): Promise<T> {
  if (!hasDatabasePackage()) {
    throw new Error(
      `Cannot load @erp/database${subpath ? `/${subpath}` : ''}: packages/database is not present in ${REPO_ROOT}`,
    );
  }
  const base = ['@erp', 'database'].join('/');
  if (subpath) {
    const candidates = [
      path.join(REPO_ROOT, 'packages/database/src', `${subpath}.ts`),
      path.join(REPO_ROOT, 'packages/database/src', subpath, 'index.ts'),
      path.join(REPO_ROOT, 'packages/database/dist', `${subpath}.js`),
    ];
    if (candidates.some((p) => fs.existsSync(p))) {
      const target = `${base}/${subpath}`;
      return (await import(target)) as T;
    }
  }
  return (await import(base)) as T;
}

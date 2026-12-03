import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vitest/config';

const TESTS_E2E_DIR =
  typeof __dirname !== 'undefined' ? __dirname : path.resolve(process.cwd(), 'tests/e2e');
const REPO_ROOT = path.resolve(TESTS_E2E_DIR, '../..');

interface AliasEntry {
  find: string | RegExp;
  replacement: string;
}

function buildWorkspaceAliases(): AliasEntry[] {
  const aliases: AliasEntry[] = [];

  const sharedSrcIndex = path.join(REPO_ROOT, 'packages/shared/src/index.ts');
  const sharedDistIndex = path.join(REPO_ROOT, 'packages/shared/dist/index.js');
  if (fs.existsSync(sharedSrcIndex)) {
    aliases.push({
      find: /^@erp\/shared\/(.+)$/,
      replacement: path.join(REPO_ROOT, 'packages/shared/src/$1'),
    });
    aliases.push({
      find: '@erp/shared',
      replacement: sharedSrcIndex,
    });
  } else if (fs.existsSync(sharedDistIndex)) {
    aliases.push({
      find: /^@erp\/shared\/(.+)$/,
      replacement: path.join(REPO_ROOT, 'packages/shared/dist/$1'),
    });
    aliases.push({
      find: '@erp/shared',
      replacement: sharedDistIndex,
    });
  }

  const dbSrcIndex = path.join(REPO_ROOT, 'packages/database/src/index.ts');
  const dbDistIndex = path.join(REPO_ROOT, 'packages/database/dist/index.js');
  if (fs.existsSync(dbSrcIndex)) {
    aliases.push({
      find: /^@erp\/database\/(.+)$/,
      replacement: path.join(REPO_ROOT, 'packages/database/src/$1'),
    });
    aliases.push({
      find: '@erp/database',
      replacement: dbSrcIndex,
    });
  } else if (fs.existsSync(dbDistIndex)) {
    aliases.push({
      find: /^@erp\/database\/(.+)$/,
      replacement: path.join(REPO_ROOT, 'packages/database/dist/$1'),
    });
    aliases.push({
      find: '@erp/database',
      replacement: dbDistIndex,
    });
  }

  return aliases;
}

export default defineConfig({
  resolve: {
    alias: buildWorkspaceAliases(),
    extensions: ['.ts', '.tsx', '.mts', '.js', '.mjs', '.json'],
    conditions: ['import', 'node', 'default'],
  },
  test: {
    root: TESTS_E2E_DIR,
    globalSetup: ['./helpers/global-setup.ts'],
    include: ['**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    environment: 'node',
    globals: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
    pool: 'forks',
    passWithNoTests: false,
    reporters: ['default'],
  },
});

import { defineConfig } from 'drizzle-kit';

const DEV_DATABASE_URL = 'postgresql://erp:erp_dev_password@localhost:5432/erp_db';

if (process.env.NODE_ENV === 'production' && !process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is required when running drizzle-kit in production');
}

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema/*.schema.ts',
  out: './migrations',
  strict: true,
  verbose: true,
  // Vertical extensions own their tables (prefix `v_`, defined outside ./src/schema). Without this
  // filter `db:push --force` sees them as drift and DROPS them.
  tablesFilter: ['!v_*'],
  dbCredentials: {
    url: process.env.DATABASE_URL ?? DEV_DATABASE_URL,
  },
});

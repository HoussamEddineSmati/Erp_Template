# Team Collaboration & Gemini Setup Guide

Everything needed to share the exact same architecture, plan, rules, and workflow is committed inside this GitHub repository — no extra external files are required.

## 1. Key Plan & Workflow Files in This Repo
- `HANDOFF.md` — Current progress checkpoint (**ALL milestones M1–M7 & the E2E track are DONE**; full live E2E **84/84 files, 407/407 tests, 0 skipped** on a fresh DB) + implemented API routes, the M6 page map, the `GET /api/v1/dashboard/summary` contract, "Project status: template complete; suggested next work", and the known-gaps list.
- `docs/handoff/PROJECT.md` — Master architecture spec, feature inventory (`F1–F27`), milestones (`M1–M7`, all done), schema contracts, and toolchain pins.
- `docs/handoff/M7_TIER5_HARDENING.md` — Tier 5 adversarial hardening record: findings → fixes table, operational changes (`db:harden`, new env vars, new permission), API contract changes, known issues / deferred work, final verification.
- `docs/handoff/TEST_READY.md` & `docs/handoff/TEST_INFRA.md` — How to run the E2E suite (`tests/e2e/`, 84 files / 407 tests incl. `tier5-hardening/`).
- `docs/handoff/M3_M4_VICTORY_AUDIT.md` — Verification report for completed M3 & M4 backend milestones.
- `docs/architecture/01..05*.md` — Full ERP architecture playbook (system overview, platform engines, ledgers incl. the global lock order in `03` section 6, ERD, 60/40 vertical guide).
- `.agents/rules/erp-project-rules.md` — Workspace rule file **auto-loaded** by Antigravity / Gemini when you open this repo, keeping both machines aligned on toolchain pins, 60/40 boundaries, RTL CSS, and zero-telemetry rules.

## 2. Local Setup on Your PC

Prerequisites: **Node >= 24**, **pnpm >= 11.7.0**, **Docker Desktop** (live PostgreSQL 16; the Redis container is reserved/unused by the API).

```powershell
git clone https://github.com/HoussamEddineSmati/Erp_Template.git
cd Erp_Template
Copy-Item .env.example .env
$env:NEXT_TELEMETRY_DISABLED="1"
pnpm install
pnpm build   # required once on a fresh clone: web tests need @erp/shared's dist/ (do NOT export NODE_ENV=development for the build)
```

> pnpm can also be run without a global install via `npx pnpm@11.7.0 <command>` (the pinned version).

Verify your environment matches the current passing baseline:

```powershell
pnpm -r typecheck                     # 0 errors
pnpm build                            # 4/4 packages; must run BEFORE the web tests on a fresh clone (shared dist needed)
pnpm --filter @erp/shared test        # 25
pnpm --filter @erp/api test           # 288
pnpm --filter @erp/web test           # 99
pnpm exec vitest run --config tests/e2e/vitest.config.ts compliance/   # 24
```

The full E2E without live servers (`pnpm exec vitest run --config tests/e2e/vitest.config.ts`) skips the live tests; they run for real in the live gate below.

### Live run (full E2E, `ERP_REQUIRE_FULL_APP=1`) — verified: 84/84 files, 407/407 tests, 0 skipped

The live suite needs a **FRESH database** every run (the tests mutate seed data). Details and the port-conflict workaround: `docs/handoff/TEST_READY.md`.

```powershell
# Fresh DB
docker compose down
docker rm -f erp_postgres 2>$null
docker volume rm erp_template_erp_pg_data 2>$null
docker compose up -d                                   # postgres:16 + redis:7

# Schema + seed + hardening: use db:push, NOT db:migrate (never mix them on one DB)
pnpm --filter @erp/database db:push --force
pnpm --filter @erp/database db:seed                    # idempotent
pnpm --filter @erp/database db:harden                  # append-only triggers + credited_amount backfill; run after EVERY db:push (idempotent)

# Build + start API and Web (separate terminals)
$env:NEXT_TELEMETRY_DISABLED="1"
pnpm build
pnpm --filter @erp/api start:dev-local                 # :4000, /api/v1/health (forces NODE_ENV=development: .env dev secrets allowed)
# `pnpm --filter @erp/api start` forces NODE_ENV=production (strict: refuses the .env.example placeholder secrets).
pnpm --filter @erp/web start                           # :3000, /en/login

# Strict full-app gate (default throttle settings: do not set THROTTLE_* vars)
$env:ERP_REQUIRE_FULL_APP="1"; pnpm exec vitest run --config tests/e2e/vitest.config.ts
```

> **Existing database from before Tier 5?** Run `db:push`, `db:seed` (new permission `accounting:journal:post_control`, `STKR` series) and `db:harden`.

> **Port conflict:** if a native PostgreSQL (5432) / Redis (6379) runs on your host, the docker ports collide (`28P01 auth_failed`). Set `POSTGRES_PORT=5433` (and/or `REDIS_PORT`) in `.env` or the shell before `docker compose up -d` (compose publishes `127.0.0.1:${POSTGRES_PORT:-5432}:5432`), and set `$env:DATABASE_URL="postgresql://erp:erp_dev_password@127.0.0.1:5433/erp_db"` (it must match `POSTGRES_PORT`) in every shell that runs `db:push`, `db:seed`, `db:harden`, the API and vitest. See `docs/handoff/TEST_READY.md`.

## 3. Resuming With Gemini / Antigravity

Open this cloned folder in Antigravity on your PC (`.agents/rules/erp-project-rules.md` loads automatically).

### Option A — Multi-Agent (`/teamwork`)
All milestones are done; paste this prompt to continue with follow-up work without repeating the interview:

```text
/teamwork [skip-interview] Continue the ERP template from HANDOFF.md.
M1-M7 (including Tier 5 hardening, F27) and the E2E track are DONE and verified: the full live E2E passes 84/84 files, 407/407 tests, 0 skipped on a fresh database. The template is complete.
Pick work from HANDOFF.md section 3 "Project status: template complete; suggested next work" (e.g. segregation of duties, posting-date bounds, draft-number gaps), following docs/handoff/PROJECT.md contracts, docs/handoff/M7_TIER5_HARDENING.md and the toolchain pins. Run db:harden after every db:push, keep the lock order in docs/architecture/03 section 6, and re-run the full live gate on a FRESH database after any change (docs/handoff/TEST_READY.md).
Integrity mode: development. Zero telemetry / no Google services.
```

### Option B — Single Agent
```text
Read HANDOFF.md and docs/handoff/PROJECT.md, then continue with the next item from "Project status: template complete; suggested next work" (all milestones M1–M7 are done; the live E2E is 84/84 files, 407/407 tests).
```

## 4. Splitting Follow-Up Work Between Two Developers (Avoid Merge Conflicts)
Everything through M7 is done. For follow-up work (see `HANDOFF.md` section 3 and `docs/handoff/M7_TIER5_HARDENING.md` section 5) use separate Git branches off `main`:
- **Backend branch (Person 1)**: `apps/api`, `packages/database`, `packages/shared` items: segregation of duties, posting-date bounds, draft-number gaps, credit/debit of fully paid documents, shared throttler store. Any change to posting/reversal flows must respect the global lock order (`docs/architecture/03` section 6), and any schema change needs `db:push` + `db:harden`.
- **Frontend / ops branch (Person 2)**: `apps/web` known gaps (role/workflow `PATCH` UI, audit total, partner/category account forms), CSP nonce upgrade, manual click-through of the M6 pages, and E2E self-reset so the suite no longer needs a fresh DB.

Re-run the full live gate on a FRESH database after merging either branch.

# Team Collaboration & Gemini Setup Guide

Everything needed to share the exact same architecture, plan, rules, and workflow is committed inside this GitHub repository — no extra external files are required.

## 1. Key Plan & Workflow Files in This Repo
- `HANDOFF.md` — Current progress checkpoint (**M1–M6 & E2E DONE**; **M7 IN PROGRESS — live DB + full live E2E ✅ 345/345; only Tier 5 hardening + integrity audit remaining**) + implemented M4 API routes, the M6 page map and `GET /api/v1/dashboard/summary` contract, M7 part 1 results, open follow-ups and a known-gaps list.
- `docs/handoff/PROJECT.md` — Master architecture spec, feature inventory (`F1–F27`), milestones (`M1–M7`), schema contracts, and locked toolchain pins.
- `docs/handoff/TEST_READY.md` & `docs/handoff/TEST_INFRA.md` — How to run the 345-test E2E suite (`tests/e2e/`).
- `docs/handoff/M3_M4_VICTORY_AUDIT.md` — Verification report for completed M3 & M4 backend milestones.
- `docs/architecture/01..05*.md` — Full ERP architecture playbook (system overview, platform engines, ledgers, ERD, 60/40 vertical guide).
- `.agents/rules/erp-project-rules.md` — Workspace rule file **auto-loaded** by Antigravity / Gemini when you open this repo, keeping both machines aligned on toolchain pins, 60/40 boundaries, RTL CSS, and zero-telemetry rules.

## 2. Local Setup on Your PC

Prerequisites: **Node 24+**, **pnpm 11+**, **Docker Desktop** (needed for M7 live PostgreSQL + Redis).

```powershell
git clone https://github.com/HoussamEddineSmati/Erp_Template.git
cd Erp_Template
Copy-Item .env.example .env
$env:NEXT_TELEMETRY_DISABLED="1"
pnpm install
pnpm build   # required once on a fresh clone: web tests need @erp/shared's dist/
```

> pnpm can also be run without a global install via `npx pnpm@11.7.0 <command>` (the pinned version).

Verify your environment matches the current passing baseline:

```powershell
pnpm -r typecheck
pnpm build                            # 4/4 packages; must run BEFORE the web tests on a fresh clone (shared dist needed)
pnpm --filter @erp/shared test        # 25/25
pnpm --filter @erp/api test           # 143/143 (19 files)
pnpm --filter @erp/web test           # 81/81 (7 files)
pnpm exec vitest run --config tests/e2e/vitest.config.ts compliance/   # 23/23
```

Full E2E without live servers (`pnpm exec vitest run --config tests/e2e/vitest.config.ts`): 116 passed / 229 skipped / 0 failed. The skipped tests need live DB + API + Web; they were run live in M7 part 1 (below).

### Live run (full E2E, `ERP_REQUIRE_FULL_APP=1`) — verified in M7 part 1: 73/73 files, 345/345 tests, 0 skipped

The live suite must run on a **FRESH database** (a second run on a used DB fails 2 test-owned-fragility tests — see `HANDOFF.md` §3). Details and the port-conflict workaround: `docs/handoff/TEST_READY.md`.

```powershell
# Fresh DB
docker compose down
docker rm -f erp_postgres 2>$null
docker volume rm erp_template_erp_pg_data 2>$null
docker compose up -d                                   # postgres:16 + redis:7

# Schema + seed: use db:push, NOT db:migrate (never mix them on one DB)
pnpm --filter @erp/database db:push --force
pnpm --filter @erp/database db:seed                    # idempotent

# Build + start API and Web (separate terminals)
$env:NEXT_TELEMETRY_DISABLED="1"
pnpm build
pnpm --filter @erp/api start                           # :4000, /api/v1/health
pnpm --filter @erp/web start                           # :3000, /en/login

# Strict full-app gate
$env:ERP_REQUIRE_FULL_APP="1"; pnpm exec vitest run --config tests/e2e/vitest.config.ts
```

> **Port conflict:** if a native PostgreSQL (5432) / Redis (6379) runs on your host, the docker ports collide (`28P01 auth_failed`). Use an untracked compose override mapping postgres to `5433:5432` (`ports: !override`) and set `$env:DATABASE_URL="postgresql://erp:erp_dev_password@127.0.0.1:5433/erp_db"` in every shell that runs `db:push`, `db:seed`, the API and vitest. See `docs/handoff/TEST_READY.md`.

## 3. Resuming With Gemini / Antigravity

Open this cloned folder in Antigravity on your PC (`.agents/rules/erp-project-rules.md` loads automatically).

### Option A — Multi-Agent (`/teamwork`)
Paste this prompt to continue with the remaining M7 work (Tier 5) without repeating the interview:

```text
/teamwork [skip-interview] Resume the ERP template build from HANDOFF.md.
M1, M2, M3, M4 (sales, purchasing, treasury, verticals), M5, M6 (apps/web feature pages — F25) and the E2E track are DONE and verified.
M7 part 1 is DONE: live Docker DB (db:push + seed) and the full live E2E under ERP_REQUIRE_FULL_APP=1 pass 345/345 (0 skipped) on a fresh DB.
Only M7 Tier 5 remains (white-box adversarial hardening + whole-project integrity audit — F27) plus the follow-ups in HANDOFF.md §3, following docs/handoff/PROJECT.md contracts and toolchain pins. Re-run the full live gate on a FRESH database after any fix (see docs/handoff/TEST_READY.md).
Integrity mode: development. Zero telemetry / no Google services.
```

### Option B — Single Agent
```text
Read HANDOFF.md and docs/handoff/PROJECT.md, then continue with the remaining M7 work: Tier 5 white-box adversarial hardening and the whole-project integrity audit (live DB + full E2E are already green, 345/345).
```

## 4. Splitting the Remaining M7 Work Between Two Developers (Avoid Merge Conflicts)
M6 is merged on `main` (commit `830463b`) and M7 part 1 (live DB + full live E2E, 345/345) is done and green. Only Tier 5 and the follow-ups remain. Use separate Git branches off `main`:
- **Branch `feat/m7-tier5-api-hardening` (Person 1)**: Tier 5 white-box adversarial hardening of `apps/api` (auth/permission/scope bypass, validation, double-posting/race conditions, ledger and posting invariants, IDOR across company/branch) and the API-side follow-ups (fixing the 2 fragile tests `f18-accounting.test.ts:125` and `tier4-scenarios/s11`).
- **Branch `feat/m7-web-audit-infra` (Person 2)**: whole-project integrity audit, `apps/web` / RTL / no-telemetry review and manual click-through of the M6 pages against the live API (see "Known gaps" in `HANDOFF.md`), plus infra follow-ups (configurable compose host port `${POSTGRES_PORT:-5432}:5432`, move `pnpm.onlyBuiltDependencies` to `pnpm-workspace.yaml`).

Re-run the full live gate on a FRESH database after merging either branch.

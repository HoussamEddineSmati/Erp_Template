# Team Collaboration & Gemini Setup Guide

Everything needed to share the exact same architecture, plan, rules, and workflow is committed inside this GitHub repository — no extra external files are required.

## 1. Key Plan & Workflow Files in This Repo
- `HANDOFF.md` — Current progress checkpoint (**M1–M5 & E2E DONE**; **M6 & M7 remaining**) + implemented M4 API routes.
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
```

Verify your environment matches the current passing baseline:

```powershell
pnpm -r typecheck
pnpm --filter @erp/shared test        # 25/25
pnpm --filter @erp/api test           # 117/117
pnpm --filter @erp/web test           # 20/20
pnpm build
pnpm exec vitest run --config tests/e2e/vitest.config.ts compliance/   # 23/23
```

## 3. Resuming With Gemini / Antigravity

Open this cloned folder in Antigravity on your PC (`.agents/rules/erp-project-rules.md` loads automatically).

### Option A — Multi-Agent (`/teamwork`)
Paste this prompt to continue straight from **M6 → M7** without repeating the interview:

```text
/teamwork [skip-interview] Resume the ERP template build from HANDOFF.md.
M1, M2, M3, M4 (sales, purchasing, treasury, verticals), M5 and the E2E track are DONE and verified.
Complete M6 (apps/web feature pages — F25 across Login, Dashboard, Org, Master Data, Inventory, Sales + Print QR, Purchasing, Treasury, Accounting, Admin) and M7 (Docker drizzle-kit push + seed, full live E2E pass under ERP_REQUIRE_FULL_APP=1, compliance, and Tier 5 adversarial hardening — F27), following docs/handoff/PROJECT.md contracts and toolchain pins.
Integrity mode: development. Zero telemetry / no Google services.
```

### Option B — Single Agent
```text
Read HANDOFF.md and docs/handoff/PROJECT.md, then continue from M6 (apps/web feature pages).
```

## 4. Splitting M6 & M7 Between Two Developers (Avoid Merge Conflicts)
Create separate Git branches off `main`:
- **Branch `feat/m6-core-and-commercial` (Person 1)**: `apps/web/src/app/[locale]/` pages for Login, Dashboard, Org, Master Data, Inventory, Sales (+ Print QR), and Purchasing.
- **Branch `feat/m6-finance-and-admin` (Person 2)**: `apps/web/src/app/[locale]/` pages for Treasury, Accounting (CoA, Journals, Trial Balance, GL), Platform Admin, plus M7 Docker `db:push`/`db:seed` & live E2E verification (`ERP_REQUIRE_FULL_APP=1`) once both M6 branches merge.

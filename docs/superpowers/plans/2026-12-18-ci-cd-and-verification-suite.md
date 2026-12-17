# CI/CD and Verification Suite Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add GitHub Actions CI workflows, real PostgreSQL integration tests, an automated Playwright UI/API smoke suite covering all 5 mapped features, and a local `pre-push` + `dev`-target workflow that gates pushes to GitHub without ever pushing to `main`.

**Architecture:** Use existing `node:test`, `pg`, and `playwright` dependencies (zero new packages). Add `tests/postgresIntegration.test.js` (skipped cleanly when `TEST_DATABASE_URL` is unset, required in CI with a `postgres:16` service container), `scripts/verify-smoke.js` driving `.agents/skills/verify/scripts/verify-server.js` end-to-end, `.github/workflows/ci.yml` running all 4 verification jobs on pushes and PRs to `dev`, and `.githooks/pre-push` + `AGENTS.md` rules enforcing local verification and blocking direct pushes to `main`.

**Tech Stack:** GitHub Actions, PostgreSQL 16, Node.js 20 (`node:test`), Playwright, Docker, Git hooks.

**Spec:** User decisions from 2026-12-18 `/grill-me` interview (feature branches -> CI -> `dev` branch, never auto-push `main`; full CI suite; zero new dependencies).

## Global Constraints

- Do not add npm dependencies (`AGENTS.md` + user decision).
- Never push to `main` automatically; `.githooks/pre-push` must reject direct pushes to `main`.
- Do not modify shipped `CREATE TABLE` or `ALTER TABLE` SQL statements in `src/db/schema.js`.
- Keep CommonJS and 4-space indentation in `scripts/` and `tests/`.

## Review Focus

- `tests/postgresIntegration.test.js` must skip cleanly (`{ skip: ... }`) when `TEST_DATABASE_URL` is not set so local `npm test` without Postgres stays green, while failing loudly in CI if `TEST_DATABASE_URL` is set and the DB is unreachable or SQL fails.
- `scripts/verify-smoke.js` must always close its spawned `verify-server.js` child process and Playwright browser in `finally` even when an assertion fails.
- `.githooks/pre-push` must block `refs/heads/main` pushes unconditionally and run `npm test` + `cd dashboard && npm run lint` before allowing any feature-branch or `dev` push.
- `.github/workflows/ci.yml` must verify `public/` matches `dashboard/dist/` after `npm run build` so stale `public/` commits fail CI.

---

### Task 1: Add Automated Playwright UI & API Smoke Script (`scripts/verify-smoke.js`)

**Files:**
- Create: `scripts/verify-smoke.js`
- Modify: `package.json` (add `"verify:smoke": "node scripts/verify-smoke.js"`)

**Interfaces:**
- Consumes: `.agents/skills/verify/scripts/verify-server.js`, `playwright` (`chromium`)
- Produces: runnable `npm run verify:smoke` covering all 5 features in `.agents/skills/verify/features/` (`login`, `clients-and-controls`, `failed-apps-and-logs`, `analytics-graphs`, `applications-api`)

- [ ] **Step 1: Write `scripts/verify-smoke.js`**

Spawn `.agents/skills/verify/scripts/verify-server.js` on an isolated port (`VERIFY_PORT=3199`), wait for `[VERIFY] Dice verification server listening`, launch headless Chromium, and assert all 5 feature journeys:
1. `login`: invalid password shows `Invalid username or password`; valid `admin` / `applywizz2026` loads `Dice Automation` and `AWL_1001`.
2. `clients-and-controls`: searching `AWL_1001` filters the table; opening `AWL_1001` opens the client modal; `POST /api/run-client` for `AWL_1001` returns `409` with `requires_cap_extension: true`.
3. `failed-apps-and-logs`: clicking `Failed Apps` shows `AWL_1002` and `AWL_1003`; clicking `Live Logs` and filtering `AWL_1003` isolates the `AWL_1003` log line.
4. `analytics-graphs`: clicking `Graphs` renders chart controls; `GET /api/analytics/graph-data.json` and `.xml` return `200`.
5. `applications-api`: `GET /api/applications/daywise?applywizz_id=AWL_1001`, `GET /api/applications/counts?date=$TODAY`, `GET /api/applications?applywizz_id=AWL_1001&date=$TODAY` return `200`, and invalid `date=not-a-date` returns `422`.
Always close browser and kill the spawned server child in `finally`.

- [ ] **Step 2: Add `"verify:smoke"` script to `package.json`**

Add `"verify:smoke": "node scripts/verify-smoke.js"` to `package.json` `"scripts"`.

- [ ] **Step 3: Run `npm run verify:smoke` to verify it passes**

Run: `npm run verify:smoke`
Expected: Exit code 0, prints `PASS` for all 5 feature journeys and exits cleanly with no leftover server process.

- [ ] **Step 4: Commit**

```bash
git add scripts/verify-smoke.js package.json
git commit -m "test: add automated Playwright UI and API smoke suite"
```

---

### Task 2: Add PostgreSQL Integration Test (`tests/postgresIntegration.test.js`)

**Files:**
- Create: `tests/postgresIntegration.test.js`

**Interfaces:**
- Consumes: `src/db/pool.js` (`createDbPool`), `src/db/schema.js` (`createSchemaInitializer`), `src/http/app.js` (`createApp`), `src/http/routes/analytics.js`, `src/http/routes/applications.js`, `src/http/routes/monitoring.js`
- Produces: real PostgreSQL integration test suite gated on `process.env.TEST_DATABASE_URL`

- [ ] **Step 1: Write `tests/postgresIntegration.test.js`**

Skip the suite with `{ skip: !process.env.TEST_DATABASE_URL }` when `TEST_DATABASE_URL` is unset. When set:
1. Connect with `createDbPool({ connectionString: process.env.TEST_DATABASE_URL })`.
2. Create `clients_additional_info` if missing (matching `worker.js` schema expectations) and run `createSchemaInitializer({ queryDB, sysLog: () => {}, blacklistedClients: new Set(), clientCredentialsMap: new Map(), purgedClientsToday: new Set() })()`.
3. Seed one test client (`AWL_PG_TEST`) and 2 `dicev2_applied_jobs` rows (`Completed` and `Failed`), mount `createApp(...)`, and hit `/api/stats`, `/api/errors`, `/api/analytics/daily`, `/api/analytics/hourly`, `/api/applications/counts`, and `/api/applications` over HTTP, asserting HTTP `200` and expected row counts.
4. Clean up seeded rows and close `pool.end()` in `after()`.

- [ ] **Step 2: Verify local `npm test` skips cleanly without `TEST_DATABASE_URL`**

Run: `npm test`
Expected: Exit code 0 (`postgresIntegration.test.js` skipped when `TEST_DATABASE_URL` is unset; all 147 existing tests pass).

- [ ] **Step 3: Commit**

```bash
git add tests/postgresIntegration.test.js
git commit -m "test: add PostgreSQL schema and SQL route integration test"
```

---

### Task 3: Add GitHub Actions CI Workflow (`.github/workflows/ci.yml`)

**Files:**
- Create: `.github/workflows/ci.yml`

**Interfaces:**
- Consumes: `package.json`, `dashboard/package.json`, `tests/postgresIntegration.test.js`, `scripts/verify-smoke.js`, `Dockerfile`
- Produces: CI workflow running on `push` (all branches except `main` auto-deploy) and `pull_request` targeting `dev` or `main`

- [ ] **Step 1: Write `.github/workflows/ci.yml`**

Configure 4 jobs on `ubuntu-latest`:
1. `unit-and-dashboard`: `actions/checkout@v4`, `actions/setup-node@v4` (`node-version: 20`), `npm ci`, `cd dashboard && npm ci && npm run lint && npm run build`, verify `diff -rq dashboard/dist public` (fails if `public/` is out of sync), `npm test`.
2. `postgres-integration`: `services.postgres` (`postgres:16` with `POSTGRES_USER=postgres`, `POSTGRES_PASSWORD=postgres`, `POSTGRES_DB=dice_test`, healthcheck), `npm ci`, run `TEST_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/dice_test node --test tests/postgresIntegration.test.js`.
3. `e2e-smoke`: `npm ci`, `npx playwright install --with-deps chromium`, `npm run verify:smoke`.
4. `docker-build`: `docker/setup-buildx-action@v3` + `docker build -t dice-ci-check .`.

- [ ] **Step 2: Validate workflow YAML syntax**

Run: `node -e "const fs=require('node:fs'); const y=fs.readFileSync('.github/workflows/ci.yml','utf8'); if(!y.includes('unit-and-dashboard')||!y.includes('postgres-integration')||!y.includes('e2e-smoke')||!y.includes('docker-build')) process.exit(1); console.log('CI YAML OK');"`
Expected: `CI YAML OK`

- [ ] **Step 3: Commit**

```bash
git add .github/workflows/ci.yml
git commit -m "ci: add GitHub Actions workflow for tests, Postgres, Playwright smoke, and Docker"
```

---

### Task 4: Add Local Git Push Gate (`.githooks/pre-push`) and Update `AGENTS.md`

**Files:**
- Create: `.githooks/pre-push`
- Modify: `package.json` (add `"prepare": "git config core.hooksPath .githooks || true"`)
- Modify: `AGENTS.md` (document feature-branch -> `dev` workflow, never push to `main`, and `npm run verify:smoke`)

**Interfaces:**
- Consumes: `npm test`, `cd dashboard && npm run lint`
- Produces: local git `pre-push` hook blocking direct `main` pushes and gating pushes on passing tests and lint

- [ ] **Step 1: Write `.githooks/pre-push` and make it executable**

In `.githooks/pre-push`:
1. Read stdin ref updates; if any remote ref is `refs/heads/main`, print `ERROR: Direct pushes to main are blocked. Push a feature branch and merge via dev after CI passes.` and exit `1`.
2. Run `npm test` and `cd dashboard && npm run lint`; fail the push if either exits non-zero.

- [ ] **Step 2: Wire `"prepare"` in `package.json` and update `AGENTS.md`**

Add `"prepare": "git config core.hooksPath .githooks || true"` to `package.json`, run `git config core.hooksPath .githooks`, and add a short **Git Workflow and CI** section to `AGENTS.md` documenting: work on feature branches, run `npm test`, `cd dashboard && npm run lint`, and `npm run verify:smoke`, push to GitHub and merge into `dev` after CI passes, and never push directly to `main`.

- [ ] **Step 3: Test `.githooks/pre-push` blocks `refs/heads/main` and passes for feature branches**

Run: `printf "refs/heads/test 0000 refs/heads/main 0000\n" | .githooks/pre-push`
Expected: Exit code 1 with `Direct pushes to main are blocked`.

- [ ] **Step 4: Commit**

```bash
git add .githooks/pre-push package.json AGENTS.md
git commit -m "chore: add pre-push test gate, main-push guard, and dev workflow docs"
```

---

## Self-Review

1. **Spec coverage:** Covers feature-branch -> CI -> `dev` workflow with `main` push guard (Task 4), full CI suite with Postgres + Playwright smoke + Docker build (Tasks 1-3), and zero new dependencies.
2. **Step scan:** Every task has concrete file paths, behaviors, and verification commands.
3. **Review Focus:** Covered `TEST_DATABASE_URL` skip/fail behavior, `verify-smoke.js` cleanup in `finally`, `pre-push` `main` guard, and `public/` vs `dashboard/dist/` diff check in CI.

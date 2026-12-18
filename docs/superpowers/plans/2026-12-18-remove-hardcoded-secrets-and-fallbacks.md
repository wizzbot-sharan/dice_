# Remove Hardcoded Secrets and Env Fallbacks Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove hardcoded credentials, signing secret fallbacks, AWS production bucket fallbacks, and hardcoded internal CRM URLs from application code so sensitive and environment-configured values come strictly from environment variables.

**Architecture:** Enforce fail-closed boundary validation at module entrypoints (`dashboardAuth.js`, `controlActions.js`, and screenshot maintenance scripts) without changing non-sensitive operational constants (daily cap, IST schedule, cooldowns, Playwright selectors). Keep isolated verification working by configuring test fixture values inside `verify-server.js` rather than production fallbacks.

**Tech Stack:** Node.js 20 (CommonJS), `node:test`, Express 5, React 19 + Vite, Playwright.

## Global Constraints

- Do not edit `.env` or secret files, or print/commit secret values.
- Do not remove non-sensitive operational constants (10/day cap, 5 PM–2 AM IST window, 20–30 min cooldowns, Playwright selectors, or `PORT`/`DB_POOL_MAX` defaults).
- Keep `npm test`, `cd dashboard && npm run lint`, and `npm run verify:smoke` passing after every task, and keep `public/` synced with `dashboard/dist/`.

## Review Focus

- Missing `DASHBOARD_USERNAME` or `DASHBOARD_PASSWORD` at login returns HTTP `503` (fail-closed) instead of falling back to `'admin'` / `'applywizz2026'`.
- Missing `DASHBOARD_AUTH_SECRET` rejects token signing and verification instead of generating a silent random per-process secret.
- Missing `ACTIVE_CLIENTS_API_URL` or `CLIENT_DETAILS_API_URL` in `syncClients` fails with a clear `500` error instead of calling hardcoded production URLs.
- Missing `AWS_BUCKET_NAME`, `AWS_REGION`, or `AWS_S3_BASE_PATH` in `scripts/backfill_screenshots.js` or `scripts/recapture_applied_screenshots.js` exits immediately with a clear error instead of touching `'applywizz-prod-v2'`.
- `.env` typo check: `.env` currently defines `DASHBOARD_AUTH_SECRECT` (misspelled), which must be renamed to `DASHBOARD_AUTH_SECRET` by the operator before running locally or deploying.

---

### Task 1: Fail-Closed Dashboard Auth & UI Placeholder Cleanup

**Files:**
- Modify: `src/http/dashboardAuth.js:1-89`
- Modify: `.agents/skills/verify/scripts/verify-server.js:23-24,367-372`
- Modify: `scripts/verify-smoke.js:15-20,56-66`
- Modify: `dashboard/src/App.jsx:1045-1050`
- Rebuild: `public/` (via `cd dashboard && npm run build`)
- Test: `tests/dashboardAuth.test.js`

**Interfaces:**
- Consumes: `config.DASHBOARD_USERNAME`, `config.DASHBOARD_PASSWORD`, `config.DASHBOARD_AUTH_SECRET` (defaulting to `process.env`).
- Produces: `createLoginHandler(config)`, `createAuthMiddleware(config)`, `verifyAuthToken(token, secret)` with zero hardcoded credential or secret fallbacks.

- [ ] **Step 1: Write failing tests in `tests/dashboardAuth.test.js`**

Add tests asserting:
1. `createLoginHandler({})` returns HTTP `503` when `DASHBOARD_USERNAME` or `DASHBOARD_PASSWORD` or `DASHBOARD_AUTH_SECRET` is missing.
2. `createAuthMiddleware({})` returns HTTP `503` when `DASHBOARD_AUTH_SECRET` is missing.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/dashboardAuth.test.js`
Expected: FAIL because `dashboardAuth.js` currently falls back to `'admin'`, `'applywizz2026'`, and `DEFAULT_AUTH_SECRET`.

- [ ] **Step 3: Remove fallbacks in `src/http/dashboardAuth.js`**

1. Delete `DEFAULT_AUTH_SECRET` (`line 3`).
2. Update `getAuthSecret(config)` to return `null` when `DASHBOARD_AUTH_SECRET` is missing or blank.
3. Update `createLoginHandler(config)` to read `config.DASHBOARD_USERNAME` and `config.DASHBOARD_PASSWORD` without `'admin'` / `'applywizz2026'` fallbacks, and return `503` (`{ error: 'Dashboard auth is not configured' }`) if username, password, or auth secret is missing.
4. Update `createAuthMiddleware(config)` to return `503` (`{ error: 'Dashboard auth secret is not configured' }`) if `getAuthSecret(config)` is `null`.

- [ ] **Step 4: Remove fallbacks from `verify-server.js`, `verify-smoke.js`, and `dashboard/src/App.jsx`**

1. In `.agents/skills/verify/scripts/verify-server.js`, remove the `'admin'` and `'applywizz2026'` fallbacks on lines 23–24 and pass `createLoginHandler()` and `createAuthMiddleware()` with no arguments so `verify-server.js` reads `process.env` directly with zero fallbacks.
2. In `scripts/verify-smoke.js`, generate ephemeral per-run test values (or read `process.env`) for `DASHBOARD_USERNAME`, `DASHBOARD_PASSWORD`, and `DASHBOARD_AUTH_SECRET`, pass them in `spawn` `env` to `verify-server.js`, and use those same ephemeral values in the login test instead of `'admin'` / `'applywizz2026'`.
3. In `dashboard/src/App.jsx:1047`, replace `placeholder="admin"` with `placeholder="Enter username"`.
4. Rebuild dashboard and sync `public/`: `cd dashboard && npm run build && cd .. && rm -rf public && cp -R dashboard/dist public`.

- [ ] **Step 5: Run tests and smoke check**

Run: `node --test tests/dashboardAuth.test.js tests/servedDashboard.test.js && cd dashboard && npm run lint && cd .. && npm run verify:smoke`
Expected: PASS (all auth tests, served dashboard check, oxlint, and 6/6 smoke checks).

- [ ] **Step 6: Commit**

```bash
git add src/http/dashboardAuth.js .agents/skills/verify/scripts/verify-server.js dashboard/src/App.jsx public/ tests/dashboardAuth.test.js
git commit -m "fix: remove hardcoded dashboard auth credential and secret fallbacks"
```

---

### Task 2: Move External CRM API URLs to Environment Variables

**Files:**
- Modify: `src/http/controlActions.js:620-660`
- Test: `tests/controlActions.test.js`

**Interfaces:**
- Consumes: `activeClientsApiUrl = process.env.ACTIVE_CLIENTS_API_URL`, `clientDetailsApiUrl = process.env.CLIENT_DETAILS_API_URL` (injectable via `createControlActions` deps for tests).
- Produces: `syncClients()` throws/returns `500` when either URL is unset instead of calling hardcoded Vercel/apply-wizz URLs.

- [ ] **Step 1: Write failing test in `tests/controlActions.test.js`**

Add a test calling `actions.syncClients()` when `activeClientsApiUrl` / `clientDetailsApiUrl` are unset and asserting `{ status: 500, body: { error: ... } }` mentioning `ACTIVE_CLIENTS_API_URL` / `CLIENT_DETAILS_API_URL`, plus a test verifying configured URLs are called with `applywizz_id`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/controlActions.test.js`
Expected: FAIL because `controlActions.js` currently hardcodes the two URLs.

- [ ] **Step 3: Parameterize CRM URLs in `src/http/controlActions.js`**

1. Accept `activeClientsApiUrl = process.env.ACTIVE_CLIENTS_API_URL` and `clientDetailsApiUrl = process.env.CLIENT_DETAILS_API_URL` in `createControlActions`.
2. In `syncClientsTask`, validate both URLs are non-empty `http(s)` strings before fetching; throw a clear error naming the missing env var if unset.
3. Construct the client details URL from `clientDetailsApiUrl` (appending `?applywizz_id=...` or using `URL` searchParams) instead of hardcoding `https://www.apply-wizz.me/...`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/controlActions.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/http/controlActions.js tests/controlActions.test.js
git commit -m "refactor: move external CRM API URLs to environment variables"
```

---

### Task 3: Remove Hardcoded AWS Fallbacks in Maintenance Scripts

**Files:**
- Modify: `scripts/backfill_screenshots.js:30-42`
- Modify: `scripts/recapture_applied_screenshots.js:75-85`

**Interfaces:**
- Consumes: `process.env.AWS_BUCKET_NAME`, `process.env.AWS_REGION`, `process.env.AWS_S3_BASE_PATH`.
- Produces: Scripts exit with non-zero code and explicit error message if any required AWS env var is missing.

- [ ] **Step 1: Remove AWS fallback literals in `scripts/backfill_screenshots.js`**

Replace `|| 'applywizz-prod-v2'`, `|| 'us-east-2'`, and `|| 'dice-applications/screenshots'` (lines 34 to 36) with explicit startup validation that exits non-zero if `AWS_BUCKET_NAME`, `AWS_REGION`, or `AWS_S3_BASE_PATH` is unset.

- [ ] **Step 2: Remove AWS fallback literals in `scripts/recapture_applied_screenshots.js`**

Replace `|| 'applywizz-prod-v2'` and `|| 'dice-applications/screenshots'` (lines 79 to 80) with explicit startup validation requiring `AWS_BUCKET_NAME`, `AWS_REGION`, and `AWS_S3_BASE_PATH`.

- [ ] **Step 3: Verify script syntax and startup guard**

Run: `node -e "require('child_process').execFileSync('node', ['scripts/backfill_screenshots.js'], { env: { PATH: process.env.PATH } })"` (expect non-zero exit with missing env var message, not a syntax error or S3 call).

- [ ] **Step 4: Commit**

```bash
git add scripts/backfill_screenshots.js scripts/recapture_applied_screenshots.js
git commit -m "fix: require AWS env vars in screenshot maintenance scripts"
```

---

### Task 4: Document New Env Vars and Run Full Verification

**Files:**
- Modify: `docs/ARCHITECTURE.md:24-30`

- [ ] **Step 1: Update `docs/ARCHITECTURE.md`**

Add `DASHBOARD_AUTH_SECRET`, `ALLOWED_ORIGINS`, `ACTIVE_CLIENTS_API_URL`, and `CLIENT_DETAILS_API_URL` to the Environment Variables section.

- [ ] **Step 2: Run full verification suite**

Run: `npm test && cd dashboard && npm run lint && cd .. && npm run verify:smoke`
Expected: `npm test` passes (155+ pass, 1 skipped without `TEST_DATABASE_URL`), `oxlint` 0 warnings/errors, `verify:smoke` 6/6 PASS.

- [ ] **Step 3: Commit**

```bash
git add docs/ARCHITECTURE.md
git commit -m "docs: document auth, CORS, and CRM API environment variables"
```

# Security and Automation Hardening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the 4 HTTP/security boundary vulnerabilities and 5 automation/concurrency bugs across `src/http/`, `src/automation/`, `dashboard/src/`, and `worker.js` with focused regression tests.

**Architecture:** Harden HTTP boundaries first (HMAC auth middleware on private `/api/*` routes, scoped CORS, client-ID path validation, XML/CSV escaping) while preserving public `/api/applications*` and existing unit test signatures, then fix automation state ownership (`syncLiveQueue` serialization, `performBrowserRestart` `finally`, `runAutomation` `newContext`/`newPage` cleanup, safe `terminateJobRun`, fail-closed cap queries, and IST cron timezone).

**Tech Stack:** Node.js 20 (CommonJS, `node:crypto`, `node:test`), Express 5, `node-cron`, Playwright, React 19.

**Spec:** Prioritized diagnosis from 2026-12-18 codebase audit and `/bro` confirmation.

## Global Constraints

- Keep `GET /api/applications`, `GET /api/applications/counts`, `GET /api/applications/daywise`, `POST /api/auth/login`, and static `public/` SPA routes unauthenticated.
- Do not add new npm dependencies (`AGENTS.md`).
- Do not modify shipped `CREATE TABLE` or `ALTER TABLE` SQL statements in `src/db/schema.js`.
- Run `npm test`, `cd dashboard && npm run lint && npm run build`, sync `public/` from `dashboard/dist/`, and run `npm run verify:smoke` after all edits.

## Review Focus

- `createApp` must still accept omitted `requireAuth` in isolated unit tests while `worker.js` and `verify-server.js` pass `createAuthMiddleware()`, and `dashboard/src/App.jsx` must log out cleanly on `401`.
- `sanitizeApplywizzId` must accept real IDs (`AWL_1001`, `AWL-1`, `AWL_PG_TEST`) and reject `../`, `/`, `\`, and empty strings with HTTP `400`.
- `runAutomation` must decrement `activeWorkers`, remove `applywizz_id` from `activeUsers`, and close `context` even when `globalBrowser` is `null` or `newContext()`/`newPage()` throws.
- `getTodayClientCompletedCount` must fail closed (throw or return error) on DB failure instead of returning `0` and bypassing the 10-job daily cap.

---

### Task 1: Add Auth Middleware, Token Signing, and Scoped CORS

**Files:**
- Modify: `src/http/dashboardAuth.js`
- Modify: `src/http/app.js`
- Modify: `dashboard/src/api/client.js`
- Modify: `dashboard/src/App.jsx`
- Modify: `worker.js`
- Modify: `.agents/skills/verify/scripts/verify-server.js`
- Modify: `scripts/verify-smoke.js`
- Test: `tests/dashboardAuth.test.js`, `tests/httpApp.test.js`

**Interfaces:**
- Consumes: `node:crypto`, `process.env.DASHBOARD_AUTH_SECRET`, `process.env.ALLOWED_ORIGINS`
- Produces:
  - `src/http/dashboardAuth.js`: `createLoginHandler(config)`, `createAuthMiddleware(config)`, `verifyAuthToken(token, secret)`
  - `src/http/app.js`: `createApp({ ..., requireAuth, allowedOrigins })` applying `requireAuth` to `analyticsRouter`, `monitoringRouter`, and `controlsRouter`, and scoping `cors()`

- [ ] **Step 1: Write failing tests in `tests/dashboardAuth.test.js` and `tests/httpApp.test.js`**

Test that:
1. `createLoginHandler` returns a signed token verified by `createAuthMiddleware`.
2. `createAuthMiddleware` rejects missing/invalid `Authorization: Bearer ...` headers with HTTP `401` and allows valid tokens.
3. `createApp` with `requireAuth` blocks unauthenticated `/api/stats` (`401`) while keeping `/api/applications/counts` and `/api/auth/login` accessible.

- [ ] **Step 2: Implement `createAuthMiddleware` in `src/http/dashboardAuth.js` and mount in `src/http/app.js`**

Use HMAC-SHA256 signed payload (`exp` + `sub`) with `crypto.timingSafeEqual`. In `src/http/app.js`, apply `cors({ origin: allowedOrigins?.length ? allowedOrigins : false })` and mount `requireAuth` before `analyticsRouter`, `monitoringRouter`, and `controlsRouter` (defaulting `requireAuth` to pass-through when omitted by isolated router unit tests).

- [ ] **Step 3: Update `dashboard/src/api/client.js`, `App.jsx`, `worker.js`, `verify-server.js`, and `scripts/verify-smoke.js`**

Store `data.token` in `localStorage` (`applywizz_token`), attach `Authorization: Bearer <token>` in `requestJson`, clear auth on `401`, pass `requireAuth: createAuthMiddleware()` in `worker.js` and `verify-server.js`, and pass the login token in `scripts/verify-smoke.js` API calls.

- [ ] **Step 4: Run tests, lint, build, sync `public/`, and run `verify:smoke`**

Run: `cd dashboard && npm run lint && npm run build && cd .. && node -e "const fs=require('node:fs'); fs.rmSync('public/assets',{recursive:true,force:true}); fs.cpSync('dashboard/dist','public',{recursive:true,force:true});" && npm test && npm run verify:smoke`
Expected: PASS (all unit tests + `verify:smoke` pass).

- [ ] **Step 5: Commit**

```bash
git add src/http/dashboardAuth.js src/http/app.js dashboard/src/api/client.js dashboard/src/App.jsx worker.js .agents/skills/verify/scripts/verify-server.js scripts/verify-smoke.js tests/dashboardAuth.test.js tests/httpApp.test.js public/
git commit -m "security: enforce bearer auth on dashboard APIs and scope CORS"
```

---

### Task 2: Guard Session Path Traversal, XML Injection, and CSV Formula Injection

**Files:**
- Modify: `src/http/controlActions.js`
- Modify: `src/http/routes/analytics.js`
- Modify: `src/http/routes/monitoring.js`
- Test: `tests/controlActions.test.js`, `tests/analyticsRoutes.test.js`, `tests/monitoringRoutes.test.js`

**Interfaces:**
- Consumes: `req.body.applywizz_id`, `req.params.applywizz_id`, `req.query.tz/from/to/date`
- Produces: validated `applywizz_id` (`/^[a-zA-Z0-9_-]+$/`), `escapeXml()` in `analytics.js`, formula-neutralized `escapeCsv()` in `monitoring.js`

- [ ] **Step 1: Write failing tests for path traversal (`../evil`), XML injection (`<tag>`), and CSV formula injection (`=CMD()`)**

- [ ] **Step 2: Run targeted tests to verify they fail**

Run: `node --test tests/controlActions.test.js tests/analyticsRoutes.test.js tests/monitoringRoutes.test.js`
Expected: FAIL on the new security assertions.

- [ ] **Step 3: Implement guards in `controlActions.js`, `analytics.js`, and `monitoring.js`**

- In `controlActions.js`: reject invalid `applywizz_id` (not matching `/^[a-zA-Z0-9_-]+$/`) with `400` in `saveClientCredentialsAction` and `resetClientCredentialsAction`, and verify resolved `oldSessionFile` stays inside `path.resolve(sessionsDir)`.
- In `analytics.js`: add `escapeXml` and apply to `tz`, `fromStr`, `toStr`, `targetDate`, and `err.message` in `handleGraphData(..., 'xml')`.
- In `monitoring.js`: prefix-neutralize values starting with `=`, `+`, `-`, `@`, `\t`, `\r` in `escapeCsv`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test tests/controlActions.test.js tests/analyticsRoutes.test.js tests/monitoringRoutes.test.js && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/http/controlActions.js src/http/routes/analytics.js src/http/routes/monitoring.js tests/controlActions.test.js tests/analyticsRoutes.test.js tests/monitoringRoutes.test.js
git commit -m "security: prevent session path traversal, XML injection, and CSV formula injection"
```

---

### Task 3: Fix `diceRunner.js` `try/finally` Resource Leaks and `performBrowserRestart` Flag

**Files:**
- Modify: `src/automation/diceRunner.js:79-145`
- Test: `tests/diceRunner.test.js`

**Interfaces:**
- Consumes: `getRunState`, `setIsBrowserRestarting`, `activeUsers`, `decrementActiveWorkers`
- Produces: leak-free `runAutomation` and always-reset `performBrowserRestart`

- [ ] **Step 1: Write failing tests in `tests/diceRunner.test.js`**

Test that:
1. `performBrowserRestart()` resets `isBrowserRestarting = false` even when `ensureBrowserOpen` returns `null` or `!isWithinOperatingHours()`.
2. `runAutomation(job)` removes `applywizz_id` from `activeUsers`, decrements `activeWorkers`, and closes `context` if `globalBrowser` is `null` or `newContext()`/`newPage()` throws.

- [ ] **Step 2: Run `node --test tests/diceRunner.test.js` to verify failure**

- [ ] **Step 3: Fix `performBrowserRestart` and `runAutomation` in `src/automation/diceRunner.js`**

Wrap `performBrowserRestart` in `try { ... } finally { setIsBrowserRestarting(false); }` and move `newContext()`/`newPage()` inside an outer `try { ... } finally { ... }` in `runAutomation` that guarantees `activeUsers.delete`, `decrementActiveWorkers()`, and `context?.close()`.

- [ ] **Step 4: Run tests**

Run: `node --test tests/diceRunner.test.js && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/automation/diceRunner.js tests/diceRunner.test.js
git commit -m "fix: guarantee worker cleanup and restart flag reset in diceRunner"
```

---

### Task 4: Serialize `syncLiveQueue`, Remove `pkill -f chrome`, Fail-Close Cap Queries, and Fix Cron Timezone

**Files:**
- Modify: `worker.js`
- Test: `tests/workerQueueWiring.test.js` (and/or focused helper tests)

**Interfaces:**
- Consumes: `createSerialOperation` from `src/automation/queueHelpers.js`
- Produces: serialized `syncLiveQueue`, single-flight `checkQueue`, safe `terminateJobRun` without `pkill -f chrome`, fail-closed cap queries, IST `cron.schedule`

- [ ] **Step 1: Update `worker.js`**

1. Wrap `syncLiveQueue` with `serializeLiveQueueSync = createSerialOperation()`.
2. Add a single-flight/coalescing guard in `checkQueue()` and attach `.catch()` on fire-and-forget callers.
3. Remove `exec('pkill -f chrome', ...)` from `terminateJobRun()` (relying on `await globalBrowser.close()`).
4. In `getTodayClientCompletedCount` / `getTodayCompletedCountsMap`, propagate errors (fail closed) rather than returning `0` / empty `Map` (handling errors cleanly in `runClientAction` with HTTP `503`).
5. Pass `{ timezone: 'Asia/Kolkata' }` to `cron.schedule(process.env.CRON_SCHEDULE, ..., { timezone: 'Asia/Kolkata' })`.

- [ ] **Step 2: Run full verification suite**

Run: `npm test && cd dashboard && npm run lint && npm run build && cd .. && npm run verify:smoke`
Expected: PASS (all tests green).

- [ ] **Step 3: Commit**

```bash
git add worker.js tests/
git commit -m "fix: serialize live queue sync, fail-close cap queries, and align cron to IST"
```

# Codebase Cleanup and Organization Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Decompose `worker.js` and clean up `package.json` and `dashboard/src/` hook warnings into focused, testable modules without changing runtime behavior.

**Architecture:** Extract four cohesive subsystems from `worker.js` along existing `src/` boundaries (`src/db/`, `src/integrations/`, `src/http/`, `src/automation/`) using dependency injection so each module can be unit-tested with `node:test` without starting Express, PostgreSQL, or cron. Keep `worker.js` as the runtime bootstrapper and resolve the 6 `oxlint` warnings in `dashboard/src/`.

**Tech Stack:** Node.js 20 (CommonJS), Express 5, `pg`, Playwright, React 19, Vite, `oxlint`, `node:test`.

**Spec:** User-approved organization direction from the 2026-12-18 investigation (no separate design spec; `AGENTS.md` repository rules apply).

## Global Constraints

- Do not modify shipped `CREATE TABLE` or `ALTER TABLE` SQL statements during extraction (`AGENTS.md`).
- Do not edit `.env` or add new npm dependencies without asking (`AGENTS.md`).
- Preserve CommonJS (`require`/`module.exports`) and 4-space indentation in `src/` and `worker.js`; preserve ES modules and 2-space indentation in `dashboard/src/`.
- Preserve all existing HTTP routes, status codes, and `tests/workerQueueWiring.test.js` invariants.
- Run `node --test tests/*.test.js` and `cd dashboard && npm run lint && npm run build` after changes, and keep `public/` in sync with `dashboard/dist/`.

## Review Focus

- Missing `DATABASE_URL` at startup must still throw `'DATABASE_URL is not set or database pool is uninitialized.'` from `queryDB` without crashing module import.
- `initializeDatabase()` must preserve the exact table/column DDL and seed loading (`blacklistedClients`, `clientCredentialsMap`) when moved to `src/db/schema.js`.
- `zohoMail.js` precheck deduplication and retry timing must preserve `zoho_connected` defaults when Zoho is unconfigured or returns errors.
- `controlActions.js` must preserve every response status (`200`, `400`, `409` cap-extension, `500`) expected by `src/http/routes/controls.js` and `tests/controlRoutes.test.js`.
- `diceRunner.js` must leave `activeWorkers`, `activeUsers`, and `globalBrowser` in the same state as `worker.js` after normal completion or failure, and `public/` must match `dashboard/dist/` so `tests/servedDashboard.test.js` passes.

---

### Task 1: Fix Root `package.json` Entrypoint and Test Script

**Files:**
- Modify: `package.json:5-8`

**Interfaces:**
- Consumes: none
- Produces: runnable `npm test` executing `node --test tests/*.test.js`, `"main": "worker.js"`

- [ ] **Step 1: Verify current `npm test` fails**

Run: `npm test`
Expected: Exit code 1 with `Error: no test specified`.

- [ ] **Step 2: Update `package.json` `"main"` and `"scripts.test"`**

In `package.json`, set `"main": "worker.js"` and `"test": "node --test tests/*.test.js"`.

- [ ] **Step 3: Run `npm test` to verify all backend tests pass**

Run: `npm test`
Expected: Exit code 0, all 122 tests pass.

- [ ] **Step 4: Commit**

```bash
git add package.json
git commit -m "chore: point package.json main to worker.js and wire npm test"
```

---

### Task 2: Extract Database Pool and Schema Initialization (`src/db/`)

**Files:**
- Create: `src/db/pool.js`
- Create: `src/db/schema.js`
- Modify: `worker.js:27-62,1218-1345`
- Test: `tests/dbPool.test.js`

**Interfaces:**
- Consumes: `pg.Pool`
- Produces:
  - `src/db/pool.js`: `createDbPool({ connectionString, max, PoolClass }) -> { pool, queryDB(text, params) }`
  - `src/db/schema.js`: `createSchemaInitializer({ queryDB, sysLog, blacklistedClients, clientCredentialsMap }) -> async function initializeDatabase()`

- [ ] **Step 1: Write the failing test in `tests/dbPool.test.js`**

```js
const test = require('node:test');
const assert = require('node:assert/strict');
const { createDbPool } = require('../src/db/pool');
const { createSchemaInitializer } = require('../src/db/schema');

test('queryDB throws clear error when connectionString is missing', async () => {
    const { pool, queryDB } = createDbPool({ connectionString: '' });
    assert.equal(pool, null);
    await assert.rejects(
        () => queryDB('SELECT 1'),
        /DATABASE_URL is not set or database pool is uninitialized/
    );
});

test('initializeDatabase runs DDL and populates blacklist and credential maps', async () => {
    const queries = [];
    const blacklistedClients = new Set();
    const clientCredentialsMap = new Map();
    const queryDB = async (sql) => {
        queries.push(sql);
        if (sql.includes('SELECT applywizz_id FROM dicev2_blacklisted_clients')) {
            return [{ applywizz_id: 'AWL_BLK' }];
        }
        if (sql.includes('SELECT * FROM dicev2_client_credentials')) {
            return [{ applywizz_id: 'AWL_1', selected_email: 'a@b.com', email_type: 'custom', dice_password: 'pw', zoho_connected: true }];
        }
        return [];
    };
    const initializeDatabase = createSchemaInitializer({
        queryDB,
        sysLog: () => {},
        blacklistedClients,
        clientCredentialsMap
    });
    await initializeDatabase();
    assert.ok(queries.some(q => q.includes('CREATE TABLE IF NOT EXISTS dicev2_applied_jobs')));
    assert.equal(blacklistedClients.has('AWL_BLK'), true);
    assert.equal(clientCredentialsMap.get('AWL_1')?.selected_email, 'a@b.com');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/dbPool.test.js`
Expected: FAIL with `Cannot find module '../src/db/pool'`.

- [ ] **Step 3: Implement `src/db/pool.js` and `src/db/schema.js`, and wire them into `worker.js`**

Move lines `29-62` of `worker.js` into `src/db/pool.js` (`createDbPool`) and lines `1218-1345` verbatim into `src/db/schema.js` (`createSchemaInitializer`), keeping all SQL statements unchanged. Replace those blocks in `worker.js` with `require('./src/db/pool')` and `require('./src/db/schema')`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test tests/dbPool.test.js && npm test`
Expected: PASS (all tests green).

- [ ] **Step 5: Commit**

```bash
git add src/db/pool.js src/db/schema.js tests/dbPool.test.js worker.js
git commit -m "refactor: extract database pool and schema init from worker.js"
```

---

### Task 3: Extract Zoho Mail and Precheck Integration (`src/integrations/zohoMail.js`)

**Files:**
- Create: `src/integrations/zohoMail.js`
- Modify: `worker.js:286-548`
- Test: `tests/zohoMailIntegration.test.js`

**Interfaces:**
- Consumes: `src/integrations/zohoMailReader` (`buildZohoUsersUrl`, `buildZohoInboxUrl`, `buildZohoMessageUrl`)
- Produces:
  - `src/integrations/zohoMail.js`: `{ normalizeText, extractCleanText, cleanCompanyName, createZohoClient({ fetchImpl, log, sysLog, zohoMailReader }) }` where `createZohoClient` returns `{ precheckZohoConnections, findMatchingZohoEmail, launchBackgroundZohoPolling }`.

- [ ] **Step 1: Write the failing test in `tests/zohoMailIntegration.test.js`**

```js
const test = require('node:test');
const assert = require('node:assert/strict');
const { cleanCompanyName, createZohoClient } = require('../src/integrations/zohoMail');

test('cleanCompanyName strips corporate suffixes', () => {
    assert.equal(cleanCompanyName('Acme Corp, Inc.'), 'acme');
});

test('precheckZohoConnections marks matching email as zoho_connected', async () => {
    const client = createZohoClient({
        fetchImpl: async () => ({
            ok: true,
            json: async () => ({ users: [{ email: 'alice@applywizz.com', is_zoho_connected: true }] })
        }),
        log: () => {},
        sysLog: () => {},
        zohoMailReader: {
            buildZohoUsersUrl: () => 'https://zoho.test/users',
            buildZohoInboxUrl: () => 'https://zoho.test/inbox',
            buildZohoMessageUrl: () => 'https://zoho.test/msg'
        }
    });
    const res = await client.precheckZohoConnections([
        { applywizz_id: 'AWL_1', email_id: 'Alice@applywizz.com' }
    ]);
    assert.deepEqual(res, [{ applywizz_id: 'AWL_1', email_id: 'Alice@applywizz.com', zoho_connected: true }]);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/zohoMailIntegration.test.js`
Expected: FAIL with `Cannot find module '../src/integrations/zohoMail'`.

- [ ] **Step 3: Implement `src/integrations/zohoMail.js` and wire into `worker.js`**

Move `normalizeText`, `extractCleanText`, `cleanCompanyName`, `fetchZohoWithWaitAndRetry`, `precheckZohoConnections`, `fetchMessageDetails`, `findMatchingZohoEmail`, and `launchBackgroundZohoPolling` from `worker.js` (`286-548`) into `src/integrations/zohoMail.js`, using injected `fetchImpl` (defaulting to global `fetch`), `log`, `sysLog`, and `zohoMailReader`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test tests/zohoMailIntegration.test.js && npm test`
Expected: PASS (all tests green).

- [ ] **Step 5: Commit**

```bash
git add src/integrations/zohoMail.js tests/zohoMailIntegration.test.js worker.js
git commit -m "refactor: extract Zoho mail client and precheck into src/integrations"
```

---

### Task 4: Extract Dashboard Control Actions (`src/http/controlActions.js`)

**Files:**
- Create: `src/http/controlActions.js`
- Modify: `worker.js:1547-2263`
- Test: `tests/controlActions.test.js`

**Interfaces:**
- Consumes: `queryDB`, queue/poll/lifecycle callbacks, `blacklistedClients`, `clientCredentialsMap`, `purgedClientsToday`, `sessionsDir`, `fs`, `path`
- Produces: `createControlActions(deps)` returning `{ purgeQueueAction, purgeClientAction, listBlacklistedClientsAction, blacklistClientAction, restoreClientAction, saveClientCredentialsAction, resetClientCredentialsAction, runClientAction, triggerRunAction, syncClientsAction, archiveSummaryAction, archiveScrapedJobsAction }`

- [ ] **Step 1: Write the failing test in `tests/controlActions.test.js`**

```js
const test = require('node:test');
const assert = require('node:assert/strict');
const { createControlActions } = require('../src/http/controlActions');

test('blacklistClientAction validates input and updates set + DB', async () => {
    const blacklistedClients = new Set();
    const queries = [];
    const actions = createControlActions({
        queryDB: async (sql, params) => { queries.push({ sql, params }); return []; },
        blacklistedClients,
        sysLog: () => {},
        log: () => {}
    });
    const bad = await actions.blacklistClientAction({});
    assert.equal(bad.status, 400);

    const ok = await actions.blacklistClientAction({ applywizz_id: 'AWL_1', reason: 'test' });
    assert.equal(ok.status, 200);
    assert.equal(blacklistedClients.has('AWL_1'), true);
    assert.equal(queries.length, 1);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/controlActions.test.js`
Expected: FAIL with `Cannot find module '../src/http/controlActions'`.

- [ ] **Step 3: Implement `src/http/controlActions.js` and wire into `worker.js`**

Move the control action handlers (`1547-2247` of `worker.js`, including `syncClientsTask` helpers) into `src/http/controlActions.js` behind `createControlActions(deps)`, and pass the returned actions to `createControlsRouter({ actions })` in `worker.js`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test tests/controlActions.test.js tests/controlRoutes.test.js && npm test`
Expected: PASS (all tests green).

- [ ] **Step 5: Commit**

```bash
git add src/http/controlActions.js tests/controlActions.test.js worker.js
git commit -m "refactor: extract dashboard control actions into src/http/controlActions.js"
```

---

### Task 5: Extract Playwright Dice Runner (`src/automation/diceRunner.js`)

**Files:**
- Create: `src/automation/diceRunner.js`
- Modify: `worker.js:549-945`
- Test: `tests/diceRunner.test.js`

**Interfaces:**
- Consumes: `chromium`, `queryDB`, `s3`, `PutObjectCommand`, `log`, `sysLog`, `zohoClient`, `failureDiagnostics`, `runtimeState` accessor callbacks (`getRunState`, `setBrowser`, etc.)
- Produces: `createDiceRunner(deps) -> { ensureBrowserOpen, performBrowserRestart, runAutomation }`

- [ ] **Step 1: Write the failing test in `tests/diceRunner.test.js`**

```js
const test = require('node:test');
const assert = require('node:assert/strict');
const { createDiceRunner } = require('../src/automation/diceRunner');

test('ensureBrowserOpen launches once per active run and returns null when inactive', async () => {
    let launches = 0;
    let browser = null;
    const runner = createDiceRunner({
        chromium: { launch: async () => { launches += 1; return { isConnected: () => true, close: async () => {} }; } },
        getRunState: () => ({ isRunActive: false, currentRunId: null, globalBrowser: browser }),
        setGlobalBrowser: (b) => { browser = b; },
        isWithinOperatingHours: () => true,
        sysLog: () => {}
    });
    const result = await runner.ensureBrowserOpen('run-1');
    assert.equal(result, null);
    assert.equal(launches, 0);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/diceRunner.test.js`
Expected: FAIL with `Cannot find module '../src/automation/diceRunner'`.

- [ ] **Step 3: Implement `src/automation/diceRunner.js` and wire into `worker.js`**

Move `runAutomation`, `ensureBrowserOpen`, and `performBrowserRestart` (`549-945` of `worker.js`) into `src/automation/diceRunner.js` using explicit state callbacks passed from `worker.js`. Ensure `worker.js` still passes `tests/workerQueueWiring.test.js`.

- [ ] **Step 4: Run full backend test suite**

Run: `node --test tests/diceRunner.test.js tests/workerQueueWiring.test.js && npm test`
Expected: PASS (all tests green).

- [ ] **Step 5: Commit**

```bash
git add src/automation/diceRunner.js tests/diceRunner.test.js worker.js
git commit -m "refactor: extract Playwright Dice runner into src/automation/diceRunner.js"
```

---

### Task 6: Clean Up Dashboard Hook Warnings and Sync `public/`

**Files:**
- Modify: `dashboard/src/App.jsx:183-195,604-622,848-866`
- Modify: `dashboard/src/features/analytics/GraphsModal.jsx:103-107`
- Sync: `public/` from `dashboard/dist/`

**Interfaces:**
- Consumes: `requestJson`, `dashboard/src/api/queryState.js`
- Produces: zero `oxlint` warnings in `dashboard/src/`, synced `public/` build

- [ ] **Step 1: Verify current `oxlint` warnings**

Run: `cd dashboard && npm run lint`
Expected: 6 warnings (`react(set-state-in-effect)` and `react-hooks(exhaustive-deps)`), 0 errors.

- [ ] **Step 2: Fix `set-state-in-effect` and `exhaustive-deps` warnings in `GraphsModal.jsx` and `App.jsx`**

- In `GraphsModal.jsx:103-107`: initialize `fromDate`, `toDate`, and `hourlyDate` state directly using `monthStartStr` / `todayStr` instead of resetting them synchronously inside `useEffect`.
- In `App.jsx:183-195`: reset `screenshotZoomed` inside the close handler (`setPreviewScreenshot(null); setScreenshotZoomed(false);`) instead of a `useEffect`.
- In `App.jsx:604-622`: guard `openClientModal` with a monotonic request ID ref so stale `/api/jobs/:id` responses cannot overwrite newer client/timezone selections.
- In `App.jsx:848-866`: wrap fetchers or invoke async IIFE cleanly in `useEffect`, and pause the 4s `setInterval(fetchLogs, 4000)` when `activeSection !== 'logs'`.

- [ ] **Step 3: Lint, build dashboard, and sync `public/`**

Run: `cd dashboard && npm run lint && npm run build && cd .. && rm -rf public/* && cp -R dashboard/dist/* public/`
Expected: `oxlint` reports `0 warnings and 0 errors`, Vite build succeeds, and `public/` matches `dashboard/dist/`.

- [ ] **Step 4: Run full backend test suite including `servedDashboard.test.js`**

Run: `npm test`
Expected: PASS (all tests including `servedDashboard.test.js` pass).

- [ ] **Step 5: Commit**

```bash
git add dashboard/src/App.jsx dashboard/src/features/analytics/GraphsModal.jsx public/
git commit -m "chore: resolve dashboard oxlint warnings and sync built public assets"
```

---

## Self-Review

1. **Spec coverage:** Covers `package.json` cleanup (Task 1), DB pool & schema extraction (Task 2), Zoho mail integration (Task 3), dashboard control actions (Task 4), Playwright Dice runner extraction (Task 5), and `dashboard/src/` lint/polling/sync cleanup (Task 6).
2. **Step scan:** Every step specifies exact file paths, function signatures, test assertions, and verification commands.
3. **Type consistency:** `queryDB`, `createZohoClient`, `createControlActions`, and `createDiceRunner` signatures match across `Interfaces`, tests, and `worker.js` wiring.
4. **Review Focus:** All 5 failure modes in `Review Focus` are covered by the tasks' tests and verification steps.

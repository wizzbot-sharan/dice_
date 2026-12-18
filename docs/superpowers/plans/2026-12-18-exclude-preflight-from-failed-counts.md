# Exclude Preflight Failures From Actual Failure Counts Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stop counting preflight skips (`no_apply_button` / `no apply button`) as actual failures in run summaries (`dicev2_runs.total_failed`, `GET /api/runs`) and the 2 AM stop report email (`graphMail.js`), while keeping `dicev2_applied_jobs` rows so `jobSource.js` does not re-queue those URLs.

**Architecture:** Keep `diceRunner.js` writing `status = 'Failed'` and `reason = 'no_apply_button'` so no historical backfill or UI filter rewrite is needed. Align the three `status != 'Completed'` SQL aggregations (`worker.js`, `monitoring.js`, `graphMail.js`) with the preflight exclusion already used in `/api/stats` (`analytics.js`) and `/api/failures/export` (`monitoring.js`).

**Tech Stack:** Node.js 20 (CommonJS), PostgreSQL, `node:test`.

## Global Constraints

- Do not modify shipped DDL in `src/db/schema.js`.
- Keep `dicev2_applied_jobs` recording `no_apply_button` rows so `jobSource.js` continues excluding already-checked URLs.
- Keep `ErrorsView`'s `Preflight (N)` and `App Errors (N)` tabs working.

## Review Focus

- `reason IS NULL` on a real failure must still be counted as an actual failure (SQL `COALESCE(reason, '') NOT ILIKE ...`).
- Both `'no_apply_button'` and legacy `'no apply button'` are excluded consistently across `worker.js`, `monitoring.js`, and `graphMail.js`.
- `dicev2_runs.total_completed` remains unaffected.
- `GET /api/runs` falls back to `r.total_failed` only when `j.failed` is null (runs with zero `dicev2_applied_jobs` rows).
- `STOP_REPORT_BREAKDOWN_SQL` excludes `no_apply_button` from both `failed_count` and `failure_reasons`.

---

### Task 1: Exclude Preflight Failures From 2 AM Stop Report (`graphMail.js`)

**Files:**
- Modify: `src/integrations/graphMail.js:182-192`
- Test: `tests/mailer.test.js`

- [ ] **Step 1: Write failing test in `tests/mailer.test.js`**

Add a test asserting `STOP_REPORT_BREAKDOWN_SQL` excludes `no_apply_button` / `no apply button` from `failed_count` and `failure_reasons` while keeping `reason IS NULL` failures counted.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/mailer.test.js`
Expected: FAIL because `STOP_REPORT_BREAKDOWN_SQL` currently checks only `status != 'Completed'`.

- [ ] **Step 3: Update `STOP_REPORT_BREAKDOWN_SQL` in `src/integrations/graphMail.js`**

Add `AND COALESCE(reason, '') NOT ILIKE '%no_apply_button%' AND COALESCE(reason, '') NOT ILIKE '%no apply button%'` to both `failed_count` and `failure_reasons` `FILTER` clauses.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/mailer.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/integrations/graphMail.js tests/mailer.test.js
git commit -m "fix: exclude preflight failures from stop report breakdown"
```

---

### Task 2: Exclude Preflight Failures From `GET /api/runs` and `terminateJobRun`

**Files:**
- Modify: `src/http/routes/monitoring.js:23-31`
- Modify: `worker.js:411-416`
- Test: `tests/monitoringRoutes.test.js`
- Test: `tests/workerSafety.test.js`

- [ ] **Step 1: Write failing tests in `tests/monitoringRoutes.test.js` and `tests/workerSafety.test.js`**

1. In `tests/monitoringRoutes.test.js`, verify the SQL query passed to `queryDB` in `GET /api/runs` excludes `no_apply_button` and `no apply button` from `failed`.
2. In `tests/workerSafety.test.js`, assert `worker.js`'s `terminateJobRun` query excludes `no_apply_button` and `no apply button` from `failed`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test tests/monitoringRoutes.test.js tests/workerSafety.test.js`
Expected: FAIL.

- [ ] **Step 3: Update SQL filters in `src/http/routes/monitoring.js` and `worker.js`**

Update `COUNT(*) FILTER (WHERE status != 'Completed')` in both files to:
`COUNT(*) FILTER (WHERE status != 'Completed' AND COALESCE(reason, '') NOT ILIKE '%no_apply_button%' AND COALESCE(reason, '') NOT ILIKE '%no apply button%') as failed`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test tests/monitoringRoutes.test.js tests/workerSafety.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/http/routes/monitoring.js worker.js tests/monitoringRoutes.test.js tests/workerSafety.test.js
git commit -m "fix: exclude preflight failures from run failure counts"
```

---

### Task 3: Full Verification

- [ ] **Step 1: Run full suite, lint, and smoke tests**

Run: `npm test && cd dashboard && npm run lint && cd .. && npm run verify:smoke`
Expected: All unit/route tests pass, `oxlint` 0 warnings/errors, `verify:smoke` 6/6 PASS.

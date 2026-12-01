# Per-Client URL Deduplication & No-Apply-Button Cooldown Skip Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the global `existingUrls` deduplication bug so shared Dice job URLs are deduplicated per `(applywizz_id, url)` instead of globally by `url`, and skip the 20–30 minute cooldown when a job fails with `no_apply_button`.

**Architecture:** Extract pure queue-scheduling and deduplication helpers into `lib/queueHelpers.js` so they can be unit-tested with Node's built-in `node:test` runner without requiring a live PostgreSQL or Playwright instance. Then wire those helpers into the four ingestion sites and the post-job `finally` block in `worker.js`.

**Tech Stack:** Node.js (CommonJS, `v24.19.0`), `node:test`, `node:assert/strict`, `worker.js`.

**Spec:** User-approved scope from 3-run investigation (`RUN-2026-11-30`, `RUN-2026-11-25`, `RUN-2026-11-24`): items A and C.

## Global Constraints

- CommonJS module format (`"type": "commonjs"` in `package.json`).
- Zero new npm dependencies; use Node's built-in `node --test` and `node:assert/strict`.
- Preserve all existing comments and unrelated logic in `worker.js`.
- Keep all four ingestion sites in `worker.js` consistent (`pollAndIngestNewJobs`, `startJobRun` merge mode, `pollClientStatusApi`, and the manual client trigger endpoint).

## Review Focus

- Two different clients (`AWL-33238`, `AWL-31114`) sharing the exact same Dice job `url` in the same poll batch: both must be retained, while a duplicate `(applywizz_id, url)` for the same client in the same batch is dropped.
- A job already in `jobQueue` or `masterBacklog` for client A must not block client B from queuing that same `url`.
- Rows with missing/undefined `applywizz_id` or `url` must not throw or collide with valid client keys.
- `jobReason === 'no_apply_button'` must pull the next job as `PENDING` with `cooldown_until_ms === 0` and `cooldown_until === ''` so `checkQueue()` can pick it up immediately.
- Successful applications (`jobReason === ''` / `null`) and non-`no_apply_button` failures (e.g. timeouts) must still enter a 20–30 minute `COOLDOWN`.

---

### Task 1: Per-Client `(applywizz_id, url)` Deduplication

**Files:**
- Create: `lib/queueHelpers.js`
- Create: `tests/queueHelpers.test.js`
- Modify: `worker.js:1158-1178`, `worker.js:1460-1461`, `worker.js:1700-1701`, `worker.js:2715-2716`
- Modify: `worker.js` (top-level `require('./lib/queueHelpers')`)

**Interfaces:**
- Produces in `lib/queueHelpers.js`:
  - `jobDedupKey(applywizzId: string, url: string): string`
  - `buildExistingJobKeys(jobQueue: Array<{applywizz_id: string, url: string}>, masterBacklog: Array<{applywizz_id: string, url: string}>): Set<string>`
  - `filterUnqueuedJobs<T extends {applywizz_id: string, url: string}>(rows: T[], existingKeys: Set<string>): T[]`

- [ ] **Step 1: Write the failing tests for per-client deduplication**

Create `tests/queueHelpers.test.js`:

```js
const test = require('node:test');
const assert = require('node:assert/strict');
const {
    jobDedupKey,
    buildExistingJobKeys,
    filterUnqueuedJobs
} = require('../lib/queueHelpers');

test('jobDedupKey scopes by applywizz_id and url', () => {
    assert.equal(
        jobDedupKey('AWL-1', 'https://dice.com/job/1'),
        'AWL-1::https://dice.com/job/1'
    );
    assert.notEqual(
        jobDedupKey('AWL-1', 'https://dice.com/job/1'),
        jobDedupKey('AWL-2', 'https://dice.com/job/1')
    );
});

test('filterUnqueuedJobs keeps shared URLs across different clients and drops same-client duplicates', () => {
    const existingKeys = buildExistingJobKeys(
        [{ applywizz_id: 'AWL-1', url: 'https://dice.com/job/already-live' }],
        [{ applywizz_id: 'AWL-1', url: 'https://dice.com/job/already-backlog' }]
    );

    const rows = [
        { applywizz_id: 'AWL-1', url: 'https://dice.com/job/already-live' },
        { applywizz_id: 'AWL-2', url: 'https://dice.com/job/already-live' },
        { applywizz_id: 'AWL-1', url: 'https://dice.com/job/shared' },
        { applywizz_id: 'AWL-2', url: 'https://dice.com/job/shared' },
        { applywizz_id: 'AWL-2', url: 'https://dice.com/job/shared' },
        { applywizz_id: '', url: 'https://dice.com/job/missing-id' },
        { applywizz_id: 'AWL-3', url: '' }
    ];

    const filtered = filterUnqueuedJobs(rows, existingKeys);
    assert.deepEqual(
        filtered.map(r => `${r.applywizz_id}::${r.url}`),
        [
            'AWL-2::https://dice.com/job/already-live',
            'AWL-1::https://dice.com/job/shared',
            'AWL-2::https://dice.com/job/shared'
        ]
    );
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/queueHelpers.test.js`
Expected: FAIL with `Cannot find module '../lib/queueHelpers'`

- [ ] **Step 3: Implement `jobDedupKey`, `buildExistingJobKeys`, and `filterUnqueuedJobs` in `lib/queueHelpers.js`**

- `jobDedupKey(applywizzId, url)` returns `${String(applywizzId || '').trim()}::${String(url || '').trim()}`.
- `buildExistingJobKeys(jobQueue = [], masterBacklog = [])` returns a `Set` of `jobDedupKey(j.applywizz_id, j.url)` for all items in both arrays.
- `filterUnqueuedJobs(rows, existingKeys)` skips any row with empty `applywizz_id` or `url`, skips if `existingKeys.has(key)`, otherwise adds `key` to `existingKeys` and pushes the row to the result array.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/queueHelpers.test.js`
Expected: PASS (2/2 tests passing)

- [ ] **Step 5: Wire `buildExistingJobKeys` and `filterUnqueuedJobs` into `worker.js`**

Import `{ buildExistingJobKeys, filterUnqueuedJobs }` from `./lib/queueHelpers` near the top of `worker.js` and update all 4 deduplication sites:
1. `pollAndIngestNewJobs` (`worker.js:1158-1178`): build `existingKeys = buildExistingJobKeys(jobQueue, masterBacklog)` and use `jobDedupKey(row.applywizz_id, row.url)` (or `filterUnqueuedJobs`) while keeping the `purgedClientsToday`, `blacklistedClients`, `clientSuccessCounts >= 10`, and `fatalLoginClients` checks.
2. `startJobRun` merge mode (`worker.js:1460-1461`): replace `existingUrls` with `filterUnqueuedJobs(rawJobs, buildExistingJobKeys(jobQueue, masterBacklog))`.
3. `pollClientStatusApi` (`worker.js:1700-1701`): replace `existingUrls` with `filterUnqueuedJobs(jobs, buildExistingJobKeys(jobQueue, masterBacklog))`.
4. Manual client trigger (`worker.js:2715-2716`): replace `existingUrls` with `filterUnqueuedJobs(jobs, buildExistingJobKeys(jobQueue, masterBacklog))`.

- [ ] **Step 6: Verify syntax of `worker.js` and run tests**

Run: `node -c worker.js && node --test tests/queueHelpers.test.js`
Expected: `worker.js` syntax check exits 0 and all tests pass.

- [ ] **Step 7: Commit**

```bash
git add lib/queueHelpers.js tests/queueHelpers.test.js worker.js
git commit -m "fix: deduplicate queued jobs per (applywizz_id, url) instead of global url"
```

---

### Task 2: Skip 20–30 Min Cooldown on `no_apply_button`

**Files:**
- Modify: `lib/queueHelpers.js`
- Modify: `tests/queueHelpers.test.js`
- Modify: `worker.js:836-850`

**Interfaces:**
- Consumes from Task 1: `lib/queueHelpers.js`
- Produces in `lib/queueHelpers.js`:
  - `computeNextJobSchedule(jobReason: string | null | undefined, nowMs?: number, randomFn?: () => number): { status: 'PENDING' | 'COOLDOWN', cooldown_until_ms: number, cooldown_until: string, delayMs: number, skipCooldown: boolean }`

- [ ] **Step 1: Write failing tests for `computeNextJobSchedule`**

Append to `tests/queueHelpers.test.js`:

```js
const { computeNextJobSchedule } = require('../lib/queueHelpers');

test('computeNextJobSchedule skips cooldown when jobReason is no_apply_button', () => {
    const sched = computeNextJobSchedule('no_apply_button', 1700000000000, () => 0.5);
    assert.equal(sched.skipCooldown, true);
    assert.equal(sched.status, 'PENDING');
    assert.equal(sched.cooldown_until_ms, 0);
    assert.equal(sched.cooldown_until, '');
    assert.equal(sched.delayMs, 0);
});

test('computeNextJobSchedule applies 20-30 min cooldown for Completed and other failures', () => {
    const minSched = computeNextJobSchedule('', 1700000000000, () => 0);
    assert.equal(minSched.skipCooldown, false);
    assert.equal(minSched.status, 'COOLDOWN');
    assert.equal(minSched.delayMs, 20 * 60 * 1000);
    assert.equal(minSched.cooldown_until_ms, 1700000000000 + 20 * 60 * 1000);
    assert.ok(minSched.cooldown_until.length > 0);

    const maxSched = computeNextJobSchedule('Login Timeout: Did not reach Next/Submit button after login.', 1700000000000, () => 0.9999);
    assert.equal(maxSched.skipCooldown, false);
    assert.equal(maxSched.status, 'COOLDOWN');
    assert.equal(maxSched.delayMs, 30 * 60 * 1000);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/queueHelpers.test.js`
Expected: FAIL with `computeNextJobSchedule is not a function`

- [ ] **Step 3: Implement `computeNextJobSchedule` in `lib/queueHelpers.js`**

- When `jobReason === 'no_apply_button'`, return `{ status: 'PENDING', cooldown_until_ms: 0, cooldown_until: '', delayMs: 0, skipCooldown: true }`.
- Otherwise, compute `delayMs = Math.floor(randomFn() * (30 - 20 + 1) + 20) * 60 * 1000` and `targetTime = nowMs + delayMs`, returning `{ status: 'COOLDOWN', cooldown_until_ms: targetTime, cooldown_until: new Date(targetTime).toLocaleTimeString(), delayMs, skipCooldown: false }`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/queueHelpers.test.js`
Expected: PASS (4/4 tests passing)

- [ ] **Step 5: Wire `computeNextJobSchedule` into `worker.js:836-850`**

In the `else if (isRunActive)` branch of `runAutomation`'s `finally` block:
- Call `const sched = computeNextJobSchedule(jobReason);`
- Assign `nextJob.status = sched.status`, `nextJob.cooldown_until_ms = sched.cooldown_until_ms`, `nextJob.cooldown_until = sched.cooldown_until`.
- Push `nextJob` to `jobQueue`.
- Log `Next job pulled immediately as PENDING (skipped cooldown after no_apply_button).` when `sched.skipCooldown` is true, or `Next job pulled. On 20-30 min COOLDOWN until ${nextJob.cooldown_until}` otherwise.

- [ ] **Step 6: Verify syntax and run all tests**

Run: `node -c worker.js && node --test tests/queueHelpers.test.js`
Expected: `worker.js` syntax check exits 0 and all 4 tests pass.

- [ ] **Step 7: Commit**

```bash
git add lib/queueHelpers.js tests/queueHelpers.test.js worker.js
git commit -m "perf: skip 20-30 min cooldown when job fails with no_apply_button"
```

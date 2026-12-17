# Run Start & Stop Email Notifications Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Send a start notification email via Microsoft Graph API when a daily run begins at 5:00 PM IST and a stop summary report email when the run ends at 2:00 AM IST.

**Architecture:** Build a zero-dependency Microsoft Graph mailer and message-formatting module (`lib/mailer.js`) using Node's built-in `fetch`, unit-test all token/send/formatting/error paths with `node:test`, and wire non-blocking start/stop hooks into `getOrCreateDailyRun()` and `terminateJobRun()` in `worker.js`.

**Tech Stack:** Node.js (CommonJS, `v24.19.0`), built-in `fetch`, `node:test`, `node:assert/strict`, PostgreSQL (`worker.js`).

**Spec:** User-specified requirements: Microsoft Graph (`AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `MAIL_SENDER`, `MAIL_RECEIVERS`), lifecycle hooks in `worker.js`, start subject `"Dice automation Start"` / body `"5pm dice automation has started for <active_clients number> clients"`, stop subject `"dice automation ended"` / body `"2am dice automation stop - report"` with `<number of clients with 1 or more applied>`, `<number of total applications made>`, and `<client breakdown>`.

## Global Constraints

- CommonJS module format (`"type": "commonjs"` in `package.json`).
- Zero new npm dependencies; use Node's built-in `fetch`, `node --test`, and `node:assert/strict`.
- Preserve all existing comments and unrelated logic in `worker.js`.
- Email failures or missing env vars must never throw out of `getOrCreateDailyRun()` or `terminateJobRun()` or interrupt automation.
- Exact subject & body copy:
  - Start subject: `Dice automation Start`
  - Start body: `5pm dice automation has started for <N> clients`
  - Stop subject: `dice automation ended`
  - Stop body header: `2am dice automation stop - report`

## Review Focus

- Missing or incomplete env vars (`AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `MAIL_SENDER`, `MAIL_RECEIVERS`) return `{ sent: false, reason: 'missing_config' }` without calling `fetch` or throwing.
- `MAIL_RECEIVERS` with extra whitespace or trailing commas (`"a@x.com, , b@y.com,"`) parses cleanly to `['a@x.com', 'b@y.com']`.
- HTTP 4xx/5xx or network errors from Microsoft OAuth token or Graph `sendMail` endpoints return `{ sent: false, reason }` without throwing.
- `formatStartMail(activeCount)` renders exact subject and body for `0` and positive counts.
- `formatStopReportMail(...)` safely HTML-escapes client names and failure reasons (`<`, `>`, `&`, `"`) and handles an empty `clientBreakdown` array cleanly.

---

### Task 1: Microsoft Graph Mailer & Report Formatters (`lib/mailer.js`)

**Files:**
- Create: `lib/mailer.js`
- Create: `tests/mailer.test.js`

**Interfaces:**
- Produces in `lib/mailer.js`:
  - `parseReceivers(raw: string | undefined): string[]`
  - `escapeHtml(value: unknown): string`
  - `formatStartMail(activeClientsCount: number): { subject: string, content: string, contentType: 'Text' }`
  - `formatStopReportMail(report: { runId: string, clientsWithApplied: number, totalApplications: number, totalFailed?: number, clientBreakdown: Array<{ applywizz_id: string, full_name?: string, completed_count: number, failed_count: number, failure_reasons?: string }> }): { subject: string, content: string, contentType: 'HTML' }`
  - `sendGraphMail(options: { subject: string, content: string, contentType?: 'Text' | 'HTML', config?: Record<string, string | undefined>, fetchFn?: typeof fetch }): Promise<{ sent: boolean, reason?: string }>`

- [ ] **Step 1: Write the failing tests in `tests/mailer.test.js`**

```js
const test = require('node:test');
const assert = require('node:assert/strict');
const {
    parseReceivers,
    escapeHtml,
    formatStartMail,
    formatStopReportMail,
    sendGraphMail
} = require('../lib/mailer');

test('parseReceivers trims whitespace and drops empty entries', () => {
    assert.deepEqual(parseReceivers('a@x.com, , b@y.com,'), ['a@x.com', 'b@y.com']);
    assert.deepEqual(parseReceivers(''), []);
    assert.deepEqual(parseReceivers(undefined), []);
});

test('formatStartMail returns exact subject and body', () => {
    const mail = formatStartMail(136);
    assert.equal(mail.subject, 'Dice automation Start');
    assert.equal(mail.content, '5pm dice automation has started for 136 clients');
    assert.equal(mail.contentType, 'Text');

    assert.equal(formatStartMail(0).content, '5pm dice automation has started for 0 clients');
});

test('formatStopReportMail includes metrics, escapes HTML, and handles empty breakdown', () => {
    const mail = formatStopReportMail({
        runId: 'RUN-2026-12-01',
        clientsWithApplied: 78,
        totalApplications: 541,
        totalFailed: 327,
        clientBreakdown: [
            {
                applywizz_id: 'AWL-1',
                full_name: 'Alice <Test> & Co',
                completed_count: 10,
                failed_count: 1,
                failure_reasons: 'no_apply_button'
            }
        ]
    });
    assert.equal(mail.subject, 'dice automation ended');
    assert.equal(mail.contentType, 'HTML');
    assert.ok(mail.content.includes('2am dice automation stop - report'));
    assert.ok(mail.content.includes('78'));
    assert.ok(mail.content.includes('541'));
    assert.ok(mail.content.includes('AWL-1'));
    assert.ok(mail.content.includes('Alice &lt;Test&gt; &amp; Co'));
    assert.ok(!mail.content.includes('<Test>'));

    const emptyMail = formatStopReportMail({
        runId: 'RUN-2026-12-01',
        clientsWithApplied: 0,
        totalApplications: 0,
        totalFailed: 0,
        clientBreakdown: []
    });
    assert.ok(emptyMail.content.includes('No client applications recorded'));
});

test('sendGraphMail skips gracefully when config is missing', async () => {
    let called = false;
    const res = await sendGraphMail({
        subject: 'Test',
        content: 'Body',
        config: { AZURE_TENANT_ID: 't' },
        fetchFn: async () => { called = true; }
    });
    assert.equal(res.sent, false);
    assert.equal(res.reason, 'missing_config');
    assert.equal(called, false);
});

test('sendGraphMail requests token and sends mail via Graph API', async () => {
    const calls = [];
    const mockFetch = async (url, opts) => {
        calls.push({ url, opts });
        if (url.includes('/oauth2/v2.0/token')) {
            return { ok: true, status: 200, json: async () => ({ access_token: 'tok-123' }) };
        }
        return { ok: true, status: 202, text: async () => '' };
    };

    const res = await sendGraphMail({
        subject: 'Dice automation Start',
        content: '5pm dice automation has started for 50 clients',
        contentType: 'Text',
        config: {
            AZURE_TENANT_ID: 'tenant-1',
            AZURE_CLIENT_ID: 'client-1',
            AZURE_CLIENT_SECRET: 'secret-1',
            MAIL_SENDER: 'bot@applywizard.ai',
            MAIL_RECEIVERS: 'a@x.com, b@y.com'
        },
        fetchFn: mockFetch
    });

    assert.deepEqual(res, { sent: true });
    assert.equal(calls.length, 2);
    assert.ok(calls[0].url.includes('tenant-1/oauth2/v2.0/token'));
    assert.ok(calls[1].url.includes('/users/bot%40applywizard.ai/sendMail'));
    const payload = JSON.parse(calls[1].opts.body);
    assert.equal(payload.message.subject, 'Dice automation Start');
    assert.equal(payload.message.toRecipients.length, 2);
});

test('sendGraphMail returns sent=false on Graph API HTTP error without throwing', async () => {
    const mockFetch = async (url) => {
        if (url.includes('/oauth2/v2.0/token')) {
            return { ok: true, status: 200, json: async () => ({ access_token: 'tok-123' }) };
        }
        return { ok: false, status: 403, text: async () => 'ErrorAccessDenied' };
    };

    const res = await sendGraphMail({
        subject: 'Test',
        content: 'Body',
        config: {
            AZURE_TENANT_ID: 't',
            AZURE_CLIENT_ID: 'c',
            AZURE_CLIENT_SECRET: 's',
            MAIL_SENDER: 'bot@applywizard.ai',
            MAIL_RECEIVERS: 'a@x.com'
        },
        fetchFn: mockFetch
    });

    assert.equal(res.sent, false);
    assert.ok(res.reason.includes('403'));
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/mailer.test.js`
Expected: FAIL with `Cannot find module '../lib/mailer'`

- [ ] **Step 3: Implement `lib/mailer.js`**

Implement `parseReceivers`, `escapeHtml`, `formatStartMail`, `formatStopReportMail`, and `sendGraphMail` matching the Interfaces block and tests.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test tests/mailer.test.js`
Expected: PASS (6/6 tests passing)

- [ ] **Step 5: Commit**

```bash
git add lib/mailer.js tests/mailer.test.js
git commit -m "feat: add Microsoft Graph mailer and run report formatters"
```

---

### Task 2: Wire Start & Stop Mail Hooks into `worker.js`

**Files:**
- Modify: `worker.js` (top-level `require('./lib/mailer')`)
- Modify: `worker.js:121-147` (`getOrCreateDailyRun`)
- Modify: `worker.js:1014-1035` (`terminateJobRun`)

**Interfaces:**
- Consumes from Task 1 (`lib/mailer.js`):
  - `sendGraphMail`, `formatStartMail`, `formatStopReportMail`

- [ ] **Step 1: Import mailer helpers in `worker.js`**

Add `const { sendGraphMail, formatStartMail, formatStopReportMail } = require('./lib/mailer');` right after `./lib/queueHelpers` at the top of `worker.js`.

- [ ] **Step 2: Wire Start Mail in `getOrCreateDailyRun()` (`worker.js:121-147`)**

Right after `INSERT INTO dicev2_runs` registers a **new** `runId` (when `existing.length === 0`, so container restarts/re-attaches do not re-send):
1. Query active clients count:
   `SELECT COUNT(DISTINCT applywizz_id) as count FROM clients_additional_info WHERE applywizz_id IS NOT NULL AND applywizz_id NOT IN (SELECT applywizz_id FROM dicev2_blacklisted_clients)`
2. Build `{ subject, content, contentType } = formatStartMail(activeCount)`.
3. Call `await sendGraphMail({ subject, content, contentType })` inside `try/catch` and log `[MAIL] Start notification sent.` or `[MAIL] Start notification skipped/failed: ...` via `sysLog`.

- [ ] **Step 3: Wire Stop Report Mail in `terminateJobRun()` (`worker.js:1014-1035`)**

Right after `UPDATE dicev2_runs` finalizes `total_completed` and `total_failed` (and before `currentRunId = null`):
1. Query per-client breakdown for `currentRunId`:
   ```sql
   SELECT
       j.applywizz_id,
       COALESCE(MAX(c.full_name), '') as full_name,
       COUNT(*) FILTER (WHERE j.status = 'Completed')::int as completed_count,
       COUNT(*) FILTER (WHERE j.status != 'Completed')::int as failed_count,
       STRING_AGG(DISTINCT NULLIF(j.reason, ''), ', ') FILTER (WHERE j.status != 'Completed') as failure_reasons
   FROM dicev2_applied_jobs j
   LEFT JOIN clients_additional_info c ON j.applywizz_id = c.applywizz_id
   WHERE j.run_id = $1
   GROUP BY j.applywizz_id
   ORDER BY completed_count DESC, failed_count DESC, j.applywizz_id ASC
   ```
2. Compute `clientsWithApplied = clientBreakdown.filter(r => r.completed_count >= 1).length`, `totalApplications = parseInt(stats[0]?.completed || 0, 10)`, `totalFailed = parseInt(stats[0]?.failed || 0, 10)`.
3. Build `{ subject, content, contentType } = formatStopReportMail({ runId: currentRunId, clientsWithApplied, totalApplications, totalFailed, clientBreakdown })`.
4. Call `await sendGraphMail({ subject, content, contentType })` inside `try/catch` and log `[MAIL] Stop report sent.` or `[MAIL] Stop report skipped/failed: ...` via `sysLog`.

- [ ] **Step 4: Verify syntax and run full test suite**

Run: `node -c worker.js && node -c lib/mailer.js && node --test tests/queueHelpers.test.js tests/mailer.test.js`
Expected: `worker.js` and `lib/mailer.js` syntax checks exit `0`, and all tests pass (`10/10`).

- [ ] **Step 5: Commit**

```bash
git add worker.js
git commit -m "feat: send start and 2am stop report emails via Microsoft Graph"
```

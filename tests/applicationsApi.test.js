const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const {
    createApplicationsRouter,
    rowToTask,
    emailReceived,
    screenshotUrl,
    toIsoformat,
    isValidDate
} = require('../src/http/routes/applications');

// --- Pure helpers ---

test('emailReceived matches the Python rules', () => {
    assert.equal(emailReceived(null), false);
    assert.equal(emailReceived('received'), false);
    assert.equal(emailReceived([]), false);
    assert.equal(emailReceived({}), false);
    assert.equal(emailReceived({ receivedTime: '2026-12-01T10:00:00Z' }), true);
    assert.equal(emailReceived({ receivedTime: '' }), false);
    assert.equal(emailReceived({ status: '  Email Received ' }), true);
    assert.equal(emailReceived({ status: 'Connected' }), true);
    assert.equal(emailReceived({ status: 'pending' }), false);
});

test('screenshotUrl trims strings and nulls everything else', () => {
    assert.equal(screenshotUrl('  https://s3/x.png '), 'https://s3/x.png');
    assert.equal(screenshotUrl('   '), null);
    assert.equal(screenshotUrl(null), null);
    assert.equal(screenshotUrl(42), null);
});

test('toIsoformat drops zero microseconds like Python isoformat()', () => {
    assert.equal(toIsoformat('2026-12-01T10:05:00.000000'), '2026-12-01T10:05:00');
    assert.equal(toIsoformat('2026-12-01T10:05:00.123400'), '2026-12-01T10:05:00.123400');
    assert.equal(toIsoformat(null), null);
});

test('isValidDate accepts real YYYY-MM-DD dates only', () => {
    assert.equal(isValidDate('2026-12-01'), true);
    assert.equal(isValidDate('2024-02-29'), true);
    assert.equal(isValidDate('2026-02-29'), false);
    assert.equal(isValidDate('2026-13-01'), false);
    assert.equal(isValidDate('2026-1-01'), false);
    assert.equal(isValidDate('yesterday'), false);
});

test('rowToTask produces the ApplicationSummaryList shape', () => {
    const task = rowToTask({
        id: 7,
        applywizz_id: 'AWL-1',
        url: 'https://dice.com/job/1',
        name: 'Engineer',
        company: 'Acme',
        status: 'Completed',
        reason: null,
        time_iso: '2026-12-01T10:05:00.000000',
        email_proof: { status: 'verified' },
        screenshot: ' https://s3/x.png '
    });
    assert.deepEqual(task, {
        id: 'dice-7',
        jobTitle: 'Engineer',
        company: 'Acme',
        status: 'Completed',
        description: '',
        createdAt: '2026-12-01T10:05:00',
        dueDate: '2026-12-01T10:05:00',
        jobUrl: 'https://dice.com/job/1',
        is_email_received: true,
        screenshotUrl: 'https://s3/x.png',
        source: 'DICE'
    });
});

// --- Router (fake queryDB, real Express) ---

async function withServer(queryDB, fn) {
    const app = express();
    app.use(createApplicationsRouter({ queryDB }));
    const server = await new Promise((resolve) => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
        await fn(base);
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
}

test('GET /api/applications/daywise returns counts keyed by day', async () => {
    const calls = [];
    const queryDB = async (sql, params) => {
        calls.push(params);
        return [{ day: '2026-11-30', count: 3 }, { day: '2026-12-01', count: 10 }];
    };
    await withServer(queryDB, async (base) => {
        const res = await fetch(`${base}/api/applications/daywise?applywizz_id=AWL-1`);
        assert.equal(res.status, 200);
        assert.deepEqual(await res.json(), { counts: { '2026-11-30': 3, '2026-12-01': 10 } });
    });
    assert.deepEqual(calls, [['AWL-1', 'Completed']]);
});

test('GET /api/applications/counts returns per-client counts for the date', async () => {
    const queryDB = async () => [{ applywizz_id: 'AWL-1', count: 4 }, { applywizz_id: 'AWL-2', count: 9 }];
    await withServer(queryDB, async (base) => {
        const res = await fetch(`${base}/api/applications/counts?date=2026-12-01`);
        assert.equal(res.status, 200);
        assert.deepEqual(await res.json(), { date: '2026-12-01', counts: { 'AWL-1': 4, 'AWL-2': 9 } });
    });
});

test('GET /api/applications returns tasks', async () => {
    const calls = [];
    const queryDB = async (sql, params) => {
        calls.push(params);
        return [{ id: 1, name: 'Dev', company: 'X', status: 'Completed', reason: 'ok', time_iso: '2026-12-01T01:02:03.000000', url: 'u', email_proof: null, screenshot: null }];
    };
    await withServer(queryDB, async (base) => {
        const res = await fetch(`${base}/api/applications?applywizz_id=AWL-1&date=2026-12-01`);
        assert.equal(res.status, 200);
        const body = await res.json();
        assert.equal(body.tasks.length, 1);
        assert.equal(body.tasks[0].id, 'dice-1');
        assert.equal(body.tasks[0].description, 'ok');
        assert.equal(body.tasks[0].is_email_received, false);
    });
    assert.deepEqual(calls, [['AWL-1', 'Completed', '2026-12-01']]);
});

test('missing or invalid params return 422 without querying', async () => {
    let called = false;
    const queryDB = async () => { called = true; return []; };
    await withServer(queryDB, async (base) => {
        let res = await fetch(`${base}/api/applications/daywise`);
        assert.equal(res.status, 422);
        assert.equal((await res.json()).detail[0].loc[1], 'applywizz_id');

        res = await fetch(`${base}/api/applications/counts?date=2026-02-30`);
        assert.equal(res.status, 422);

        res = await fetch(`${base}/api/applications?applywizz_id=`);
        assert.equal(res.status, 422);
        const { detail } = await res.json();
        assert.deepEqual(detail.map((e) => e.type), ['string_too_short', 'missing']);
    });
    assert.equal(called, false);
});

test('database errors do not expose connection details', async () => {
    const queryDB = async () => { throw new Error('failed for postgres://user:secret@db.example.test/app'); };
    await withServer(queryDB, async (base) => {
        const res = await fetch(`${base}/api/applications/daywise?applywizz_id=AWL-1`);
        assert.equal(res.status, 500);
        assert.deepEqual(await res.json(), { detail: 'Internal server error' });
    });
});

const test = require('node:test');
const assert = require('node:assert/strict');
const { createJobQueueState } = require('../src/automation/jobQueue');

// Characterization contract for the five intake paths in worker.js. The queue
// module is not wired to those callers yet, so these are transition contracts,
// not end-to-end worker tests. The caller still owns SQL filtering, Zoho
// prechecks, persistence, and browser startup.
// These tests are expected to be red until the queue module supports the
// source-specific decisions. Preserve even surprising existing behavior.
const row = (applywizz_id, url, extras = {}) => ({
    applywizz_id, url, job_name: 'Engineer', company: 'Acme',
    email_id: `${applywizz_id}@example.test`, ...extras
});
const urls = jobs => jobs.map(job => `${job.applywizz_id}:${job.url}`);

test('background poll excludes purged, blacklisted, fatal-login, and capped clients', () => {
    // worker.js pollAndIngestNewJobs: in-memory eligibility after SQL filtering.
    const queue = createJobQueueState({
        successCounts: { CAP: 10 },
        purgedClients: new Set(['PURGED']),
        blacklistedClients: new Set(['BLOCKED']),
        fatalLoginClients: new Set(['FATAL'])
    });
    const result = queue.ingest([
        row('PURGED', '/1'), row('BLOCKED', '/2'), row('FATAL', '/3'),
        row('CAP', '/4'), row('OK', '/5')
    ], { source: 'background' });
    assert.equal(result.accepted, 1);
    assert.deepEqual(urls(queue.snapshot().live), ['OK:/5']);
    assert.deepEqual(queue.snapshot().backlog, []);
});

test('background poll promotes an older backlog job before a newly fetched job', () => {
    // worker.js polls uniqueBacklogUsers after appending new rows.
    const queue = createJobQueueState({
        backlog: [{ id: 8, ...row('A', '/older'), status: 'PENDING' }]
    });
    queue.ingest([row('A', '/newer')], { source: 'background' });
    assert.deepEqual(urls(queue.snapshot().live), ['A:/older']);
    assert.deepEqual(urls(queue.snapshot().backlog), ['A:/newer']);
});

test('scheduled merge skips a client at ten completions without consuming an ID', () => {
    // worker.js startJobRun merge: dedup first; cap check uses today's DB count.
    const queue = createJobQueueState({ live: [{ id: 4, ...row('EXISTING', '/live') }] });
    const result = queue.ingest([
        row('CAP', '/skip'), row('A', '/first'), row('A', '/second')
    ], { source: 'merge', todayCounts: new Map([['CAP', 10], ['A', 9]]) });
    assert.equal(result.accepted, 2);
    assert.deepEqual(queue.snapshot().live.map(job => [job.id, job.applywizz_id, job.url]), [
        [4, 'EXISTING', '/live'], [5, 'A', '/first']
    ]);
    assert.deepEqual(queue.snapshot().backlog.map(job => [job.id, job.applywizz_id, job.url]), [
        [6, 'A', '/second']
    ]);
});

test('scheduled merge ignores fatal-login flag when deciding whether to queue', () => {
    // The current merge branch does not check fatalLoginClients; this is a
    // compatibility test, not a proposed policy change.
    const queue = createJobQueueState({ fatalLoginClients: new Set(['A']) });
    queue.ingest([row('A', '/job')], { source: 'merge', todayCounts: new Map() });
    assert.deepEqual(urls(queue.snapshot().live), ['A:/job']);
});

test('fresh run starts IDs at one and retains duplicate source rows', () => {
    // worker.js startJobRun fresh: rawJobs go straight into masterBacklog;
    // unlike merge/polls/manual, this branch has no in-memory dedup pass.
    const queue = createJobQueueState();
    const result = queue.ingest([
        row('A', '/same'), row('A', '/same'), row('B', '/other')
    ], { source: 'fresh', todayCounts: new Map() });
    assert.equal(result.accepted, 3);
    assert.deepEqual(queue.snapshot().live.map(job => [job.id, job.applywizz_id, job.url]), [
        [1, 'A', '/same'], [3, 'B', '/other']
    ]);
    assert.deepEqual(queue.snapshot().backlog.map(job => [job.id, job.applywizz_id, job.url]), [
        [2, 'A', '/same']
    ]);
});

test('fresh run skips capped clients but gives each remaining client one live job', () => {
    const queue = createJobQueueState();
    queue.ingest([
        row('CAP', '/skip'), row('A', '/one'), row('A', '/two'), row('B', '/three')
    ], { source: 'fresh', todayCounts: new Map([['CAP', 10]]) });
    assert.deepEqual(urls(queue.snapshot().live), ['A:/one', 'B:/three']);
    assert.deepEqual(urls(queue.snapshot().backlog), ['A:/two']);
});

test('manual run without extension adds only remaining daily quota', () => {
    const queue = createJobQueueState();
    const result = queue.ingest([
        row('A', '/one'), row('A', '/two'), row('A', '/three')
    ], { source: 'manual', clientId: 'A', todayCount: 9, extendCap: false });
    assert.equal(result.accepted, 1);
    assert.deepEqual(urls(queue.snapshot().live), ['A:/one']);
    assert.deepEqual(queue.snapshot().backlog, []);
});

test('manual run with extension can queue jobs after ten completions', () => {
    const queue = createJobQueueState({ successCounts: { A: 10 } });
    const result = queue.ingest([
        row('A', '/one'), row('A', '/two')
    ], { source: 'manual', clientId: 'A', todayCount: 10, extendCap: true });
    assert.equal(result.accepted, 2);
    assert.deepEqual(urls(queue.snapshot().live), ['A:/one']);
    assert.deepEqual(urls(queue.snapshot().backlog), ['A:/two']);
    assert.equal(queue.snapshot().live[0].capOverride, true);
    assert.equal(queue.snapshot().backlog[0].capOverride, true);
});

test('manual extension skips an ordinary backlog job when idle at the cap', () => {
    const queue = createJobQueueState({
        backlog: [{ id: 1, ...row('A', '/ordinary'), status: 'PENDING' }],
        successCounts: { A: 10 }
    });
    queue.ingest([row('A', '/extended')], {
        source: 'manual', clientId: 'A', todayCount: 10, extendCap: true
    });
    const next = queue.nextDispatchable({ activeUsers: new Set(), activeWorkers: 0, maxWorkers: 10 });
    assert.equal(next?.url, '/extended');
    assert.equal(next?.capOverride, true);
    assert.deepEqual(urls(queue.snapshot().backlog), []);
});

test('manual extension hands off from capped pending and cooldown jobs', () => {
    for (const status of ['PENDING', 'COOLDOWN']) {
        const queue = createJobQueueState({
            live: [{ id: 1, ...row('A', '/ordinary'), status, cooldown_until_ms: 1000 }],
            successCounts: { A: 10 }
        });
        queue.ingest([row('A', '/extended')], {
            source: 'manual', clientId: 'A', todayCount: 10, extendCap: true
        });
        const next = queue.nextDispatchable({ activeUsers: new Set(), activeWorkers: 0, maxWorkers: 10 });
        assert.equal(next?.url, '/extended', `status ${status}`);
        assert.equal(next?.capOverride, true, `status ${status}`);
        assert.deepEqual(queue.snapshot().backlog, [], `status ${status}`);
    }
});

test('manual extension keeps processing work and promotes after it completes', () => {
    const processing = { id: 1, ...row('A', '/processing'), status: 'PROCESSING' };
    const queue = createJobQueueState({ live: [processing], successCounts: { A: 10 } });
    queue.ingest([row('A', '/extended')], {
        source: 'manual', clientId: 'A', todayCount: 10, extendCap: true
    });
    assert.deepEqual(queue.snapshot().live.map(job => job.url), ['/processing']);
    assert.deepEqual(queue.snapshot().backlog.map(job => job.url), ['/extended']);

    const outcome = queue.complete(processing, {
        reason: 'no_apply_button', isRunActive: true, nowMs: 100, randomFn: () => 0
    });
    assert.equal(outcome.kind, 'immediate');
    assert.equal(outcome.nextJob.url, '/extended');
    assert.equal(outcome.nextJob.capOverride, true);
});

test('manual run reactivates a purged client and preserves an existing live job', () => {
    const queue = createJobQueueState({
        live: [{ id: 2, ...row('A', '/in-progress'), status: 'PROCESSING' }],
        purgedClients: new Set(['A'])
    });
    queue.ingest([row('A', '/next')], {
        source: 'manual', clientId: 'A', todayCount: 0, extendCap: false
    });
    assert.deepEqual(urls(queue.snapshot().live), ['A:/in-progress']);
    assert.deepEqual(urls(queue.snapshot().backlog), ['A:/next']);
    const laterPoll = queue.ingest([row('A', '/later')], { source: 'background' });
    assert.equal(laterPoll.accepted, 1);
});

test('background poll builds the persisted queue job shape', () => {
    const queue = createJobQueueState();
    queue.ingest([row('A', '/job', { custom_password: 'row-pass' })], {
        source: 'background',
        precheckedClients: [{ applywizz_id: 'A', zoho_connected: true }],
        credentials: new Map(), defaultPassword: 'default-pass'
    });
    assert.deepEqual(queue.snapshot().live[0], {
        id: 1, applywizz_id: 'A', email_id: 'A@example.test',
        password: 'row-pass', zoho_connected: true, url: '/job',
        job_name: 'Engineer', company: 'Acme', status: 'PENDING',
        cooldown_until: '', cooldown_until_ms: 0
    });
});

test('manual intake skips a job already queued for the same client', () => {
    const queue = createJobQueueState({
        live: [{ id: 7, ...row('A', '/already') }]
    });
    const result = queue.ingest([
        row('A', '/already'), row('A', '/new')
    ], { source: 'manual', clientId: 'A', todayCount: 0, extendCap: false });
    assert.equal(result.accepted, 1);
    assert.deepEqual(urls(queue.snapshot().live), ['A:/already']);
    assert.deepEqual(urls(queue.snapshot().backlog), ['A:/new']);
});

test('intake uses credential override before the default password', () => {
    const queue = createJobQueueState();
    queue.ingest([row('A', '/one')], {
        source: 'background',
        credentials: new Map([['A', { dice_password: 'override-pass' }]]),
        defaultPassword: 'default-pass', precheckedClients: []
    });
    assert.equal(queue.snapshot().live[0].password, 'override-pass');
    assert.equal(queue.snapshot().live[0].zoho_connected, false);
});

test('scheduled merge can promote an older backlog job when new rows are capped', () => {
    const queue = createJobQueueState({
        backlog: [{ id: 3, ...row('A', '/older'), status: 'PENDING' }]
    });
    const result = queue.ingest([row('A', '/new-capped')], {
        source: 'merge', todayCounts: new Map([['A', 10]])
    });
    assert.equal(result.accepted, 0);
    assert.deepEqual(urls(queue.snapshot().live), ['A:/older']);
    assert.deepEqual(queue.snapshot().backlog, []);
});

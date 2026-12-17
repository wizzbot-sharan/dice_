const test = require('node:test');
const assert = require('node:assert/strict');
const { createJobQueueState } = require('../src/automation/jobQueue');

test('queue state keeps ordered live and backlog jobs separate', () => {
    const first = { id: 1, applywizz_id: 'A', url: '/one' };
    const second = { id: 2, applywizz_id: 'B', url: '/two' };
    const third = { id: 3, applywizz_id: 'A', url: '/three' };
    const queue = createJobQueueState({ live: [first, second], backlog: [third] });

    assert.deepEqual(queue.snapshot(), { live: [first, second], backlog: [third] });
});

test('ingestion deduplicates per client and promotes one job per idle client', () => {
    const queue = createJobQueueState({ live: [{ id: 4, applywizz_id: 'A', url: '/live' }] });
    const result = queue.ingest([
        { applywizz_id: 'A', url: '/live' },
        { applywizz_id: 'A', url: '/next' },
        { applywizz_id: 'A', url: '/next' },
        { applywizz_id: 'B', url: '/live' },
        { applywizz_id: 'B', url: '/later' }
    ]);

    assert.equal(result.accepted, 3);
    assert.deepEqual(queue.snapshot().live.map(job => [job.id, job.applywizz_id, job.url]), [
        [4, 'A', '/live'], [6, 'B', '/live']
    ]);
    assert.deepEqual(queue.snapshot().backlog.map(job => [job.id, job.applywizz_id, job.url]), [
        [5, 'A', '/next'], [7, 'B', '/later']
    ]);
});

test('dispatch chooses first pending job whose client is idle', () => {
    const queue = createJobQueueState({ live: [
        { id: 1, applywizz_id: 'A', status: 'PENDING' },
        { id: 2, applywizz_id: 'B', status: 'COOLDOWN' },
        { id: 3, applywizz_id: 'C', status: 'PENDING' }
    ] });
    assert.equal(queue.nextDispatchable({ activeUsers: new Set(['A']), activeWorkers: 1, maxWorkers: 10 })?.id, 3);
});

test('dispatch drops the first capped pending job before retrying', () => {
    const queue = createJobQueueState({
        live: [{ id: 1, applywizz_id: 'A', status: 'PENDING' }, { id: 2, applywizz_id: 'B', status: 'PENDING' }],
        successCounts: { A: 10 }
    });
    assert.equal(queue.nextDispatchable({ activeUsers: new Set(), activeWorkers: 0, maxWorkers: 10 })?.id, 2);
    assert.deepEqual(queue.snapshot().live.map(job => job.id), [2]);
});

test('dispatch permits a manually extended job after the client reaches ten', () => {
    const queue = createJobQueueState({
        live: [{ id: 1, applywizz_id: 'A', status: 'PENDING', capOverride: true }],
        successCounts: { A: 10 }
    });
    assert.equal(queue.nextDispatchable({ activeUsers: new Set(), activeWorkers: 0, maxWorkers: 10 })?.id, 1);
});

test('cooldown expires at the deadline and clears its timestamps', () => {
    const queue = createJobQueueState({ live: [
        { id: 1, applywizz_id: 'A', status: 'COOLDOWN', cooldown_until_ms: 100, cooldown_until: 'later' },
        { id: 2, applywizz_id: 'B', status: 'COOLDOWN', cooldown_until_ms: 101, cooldown_until: 'later' }
    ] });
    assert.deepEqual(queue.expireCooldowns(100), ['A']);
    assert.deepEqual(queue.snapshot().live.map(job => [job.status, job.cooldown_until_ms, job.cooldown_until]), [
        ['PENDING', 0, ''], ['COOLDOWN', 101, 'later']
    ]);
});

test('completion promotes the next job immediately after no_apply_button', () => {
    const queue = createJobQueueState({
        live: [{ id: 1, applywizz_id: 'A' }],
        backlog: [{ id: 2, applywizz_id: 'A', status: 'PENDING' }]
    });
    const outcome = queue.complete({ id: 1, applywizz_id: 'A' }, {
        reason: 'no_apply_button', isRunActive: true, nowMs: 100, randomFn: () => 0
    });
    assert.equal(outcome.kind, 'immediate');
    assert.deepEqual(queue.snapshot().live.map(job => [job.id, job.status]), [[2, 'PENDING']]);
});

test('completion clears backlog when the client reaches the daily cap', () => {
    const queue = createJobQueueState({
        live: [{ id: 1, applywizz_id: 'A' }],
        backlog: [{ id: 2, applywizz_id: 'A' }, { id: 3, applywizz_id: 'B' }],
        successCounts: { A: 10 }
    });
    assert.equal(queue.complete({ id: 1, applywizz_id: 'A' }, { isRunActive: true }).kind, 'capped');
    assert.deepEqual(queue.snapshot().backlog.map(job => job.id), [3]);
});

test('completion at the cap preserves and promotes only manually extended jobs', () => {
    const queue = createJobQueueState({
        live: [{ id: 1, applywizz_id: 'A', status: 'PROCESSING', capOverride: true }],
        backlog: [
            { id: 2, applywizz_id: 'A', status: 'PENDING' },
            { id: 3, applywizz_id: 'A', status: 'PENDING', capOverride: true }
        ],
        successCounts: { A: 10 }
    });
    const outcome = queue.complete({ id: 1, applywizz_id: 'A', capOverride: true }, {
        reason: 'no_apply_button', isRunActive: true, nowMs: 100, randomFn: () => 0
    });
    assert.equal(outcome.kind, 'immediate');
    assert.equal(outcome.nextJob.id, 3);
    assert.equal(outcome.nextJob.capOverride, true);
    assert.deepEqual(queue.snapshot().backlog, []);
});

test('completion drops the client backlog after fatal login', () => {
    const fatalLoginClients = new Set();
    const queue = createJobQueueState({
        live: [{ id: 1, applywizz_id: 'A' }],
        backlog: [{ id: 2, applywizz_id: 'A' }], fatalLoginClients
    });
    assert.equal(queue.complete({ id: 1, applywizz_id: 'A' }, { fatalLoginError: true, isRunActive: true }).kind, 'fatal');
    assert.deepEqual(queue.snapshot().backlog, []);
    assert.equal(fatalLoginClients.has('A'), true);
});

test('purge removes selected client pending jobs but keeps processing work', () => {
    const queue = createJobQueueState({
        live: [{ id: 1, applywizz_id: 'A', status: 'PROCESSING' }, { id: 2, applywizz_id: 'A', status: 'COOLDOWN' }],
        backlog: [{ id: 3, applywizz_id: 'A' }, { id: 4, applywizz_id: 'B' }]
    });
    assert.deepEqual(queue.purgeClient('A'), { clearedQueue: 1, clearedBacklog: 1 });
    assert.deepEqual(queue.snapshot().live.map(job => job.id), [1]);
    assert.deepEqual(queue.snapshot().backlog.map(job => job.id), [4]);
});

test('credential update changes only selected client jobs in both queues', () => {
    const queue = createJobQueueState({
        live: [{ id: 1, applywizz_id: 'A' }, { id: 2, applywizz_id: 'B' }],
        backlog: [{ id: 3, applywizz_id: 'A' }]
    });
    assert.equal(queue.updateClientCredentials('A', {
        email_id: 'new@example.test', password: 'new-pass', zoho_connected: true
    }), 2);
    assert.equal(queue.snapshot().live[0].email_id, 'new@example.test');
    assert.equal(queue.snapshot().live[1].email_id, undefined);
    assert.equal(queue.snapshot().backlog[0].password, 'new-pass');
});

test('clear removes all live and backlog jobs', () => {
    const queue = createJobQueueState({
        live: [{ id: 1, applywizz_id: 'A' }], backlog: [{ id: 2, applywizz_id: 'B' }]
    });
    queue.clear();
    assert.deepEqual(queue.snapshot(), { live: [], backlog: [] });
});

test('marking a dispatched job processing updates its live queue status', () => {
    const queue = createJobQueueState({ live: [{ id: 5, applywizz_id: 'A', status: 'PENDING' }] });
    queue.setJobStatus(5, 'PROCESSING');
    assert.equal(queue.snapshot().live[0].status, 'PROCESSING');
});

test('manual cap extension marks matching pending jobs without duplicating processing jobs', () => {
    const processing = { id: 1, applywizz_id: 'A', url: '/processing', status: 'PROCESSING' };
    const pending = { id: 2, applywizz_id: 'A', url: '/pending', status: 'COOLDOWN' };
    const unrelated = { id: 3, applywizz_id: 'B', url: '/pending', status: 'PENDING' };
    const ordinary = { id: 4, applywizz_id: 'A', url: '/ordinary', status: 'PENDING' };
    const queue = createJobQueueState({ live: [processing, pending, unrelated, ordinary] });

    assert.equal(queue.markCapOverrides([{ applywizz_id: 'A', url: '/processing' }, { applywizz_id: 'A', url: '/pending' }], 'A'), 1);
    const intake = queue.ingest([
        { applywizz_id: 'A', url: '/pending' },
        { applywizz_id: 'A', url: '/new' }
    ], { source: 'manual', clientId: 'A', todayCount: 10, extendCap: true });
    assert.equal(intake.accepted, 1);
    const { live, backlog } = queue.snapshot();
    assert.deepEqual(live.map(job => [job.id, job.capOverride]), [[1, undefined], [2, true], [3, undefined], [4, undefined]]);
    assert.equal([...live, ...backlog].filter(job => job.applywizz_id === 'A' && job.url === '/pending').length, 1);
    assert.ok(live.some(job => job.url === '/ordinary'), 'unmatched ordinary work remains queued');
});

test('manual cap extension promotes an already queued override when the client has no live job', () => {
    const queued = { id: 1, applywizz_id: 'A', url: '/older', status: 'PENDING' };
    const queue = createJobQueueState({ backlog: [queued], successCounts: { A: 10 } });

    assert.equal(queue.markCapOverrides([{ applywizz_id: 'A', url: '/older' }], 'A'), 1);
    const next = queue.nextDispatchable({ activeUsers: new Set(), activeWorkers: 0, maxWorkers: 10 });

    assert.equal(next, queued);
    assert.deepEqual(queue.snapshot(), { live: [queued], backlog: [] });
});

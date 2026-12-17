const test = require('node:test');
const assert = require('node:assert/strict');
const {
    jobDedupKey,
    buildExistingJobKeys,
    filterUnqueuedJobs,
    computeNextJobSchedule
} = require('../src/automation/queueHelpers');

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

test('queue intake retains a shared URL for another client while rejecting repeated backlog jobs', () => {
    const existing = buildExistingJobKeys([], [{ applywizz_id: 'A', url: 'https://dice.com/job/1' }]);
    const accepted = filterUnqueuedJobs([
        { applywizz_id: 'A', url: 'https://dice.com/job/1' },
        { applywizz_id: 'B', url: 'https://dice.com/job/1' },
        { applywizz_id: 'B', url: 'https://dice.com/job/1' }
    ], existing);
    assert.deepEqual(accepted, [{ applywizz_id: 'B', url: 'https://dice.com/job/1' }]);
});

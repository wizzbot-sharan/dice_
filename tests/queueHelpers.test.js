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

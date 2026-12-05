const test = require('node:test');
const assert = require('node:assert/strict');

const { refreshLogs } = require('../dashboard/src/features/logs/refreshLogs.js');

test('a logs error stays visible while retries are pending and clears only on success', async () => {
    const state = { logs: ['previous row'], error: 'first failure' };
    let rejectRetry;
    const failedRetry = refreshLogs(() => new Promise((_, reject) => { rejectRetry = reject; }), {
        setLogs: logs => { state.logs = logs; },
        setError: error => { state.error = error; }
    });

    assert.equal(state.error, 'first failure');
    assert.deepEqual(state.logs, ['previous row']);
    rejectRetry(new Error('retry failure'));
    await failedRetry;
    assert.equal(state.error, 'retry failure');

    let resolveRetry;
    const successfulRetry = refreshLogs(() => new Promise(resolve => { resolveRetry = resolve; }), {
        setLogs: logs => { state.logs = logs; },
        setError: error => { state.error = error; }
    });
    assert.equal(state.error, 'retry failure');
    resolveRetry(['fresh row']);
    await successfulRetry;

    assert.equal(state.error, '');
    assert.deepEqual(state.logs, ['fresh row']);
});

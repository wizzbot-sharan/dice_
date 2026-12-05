const test = require('node:test');
const assert = require('node:assert/strict');
const { runHardCutoff } = require('../src/automation/hardCutoff');

test('hard cutoff starts run termination before awaiting deferred queue snapshots', async () => {
    const events = [];
    let releaseSnapshots;
    const snapshots = new Promise(resolve => { releaseSnapshots = resolve; });
    const cutoff = runHardCutoff({
        stopRun: async () => { events.push('stop'); },
        persistLiveQueue: () => { events.push('live-snapshot'); return snapshots; },
        persistBacklog: () => { events.push('backlog-snapshot'); return snapshots; },
        flushLogs: async () => { events.push('flush'); }
    });

    await Promise.resolve();
    assert.deepEqual(events, ['stop', 'live-snapshot', 'backlog-snapshot']);
    releaseSnapshots();
    await cutoff;
    assert.deepEqual(events, ['stop', 'live-snapshot', 'backlog-snapshot', 'flush']);
});

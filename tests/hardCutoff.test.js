const test = require('node:test');
const assert = require('node:assert/strict');
const { runHardCutoff, shouldRunHardCutoff } = require('../src/automation/hardCutoff');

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

test('shouldRunHardCutoff returns false when automation is completely idle', () => {
    assert.equal(shouldRunHardCutoff({
        isRunActive: false,
        currentRunId: null,
        globalBrowser: null,
        jobQueue: [],
        masterBacklog: []
    }), false);
});

test('shouldRunHardCutoff returns true when any run, browser, or queue state is active', () => {
    const idle = {
        isRunActive: false,
        currentRunId: null,
        globalBrowser: null,
        jobQueue: [],
        masterBacklog: []
    };

    assert.equal(shouldRunHardCutoff({ ...idle, isRunActive: true }), true);
    assert.equal(shouldRunHardCutoff({ ...idle, currentRunId: 'run-1' }), true);
    assert.equal(shouldRunHardCutoff({ ...idle, globalBrowser: {} }), true);
    assert.equal(shouldRunHardCutoff({ ...idle, jobQueue: [{ url: 'https://dice.com/1' }] }), true);
    assert.equal(shouldRunHardCutoff({ ...idle, masterBacklog: [{ url: 'https://dice.com/2' }] }), true);
});

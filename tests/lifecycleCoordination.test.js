const test = require('node:test');
const assert = require('node:assert/strict');
const {
    createSerialOperation,
    createSingleFlight,
    launchForCurrentRun
} = require('../src/automation/lifecycleCoordination');

test('scheduled handoff snapshot waits for stale poll snapshot replacement to settle', async () => {
    const serialize = createSerialOperation();
    const calls = [];
    let finishStaleInsert;
    const stalePoll = serialize(async () => {
        calls.push('stale-truncate');
        await new Promise(resolve => { finishStaleInsert = resolve; });
        calls.push('stale-insert');
    });
    const handoff = serialize(async () => {
        calls.push('handoff-truncate');
        calls.push('handoff-insert');
    });

    await Promise.resolve();
    assert.deepEqual(calls, ['stale-truncate']);
    finishStaleInsert();
    await Promise.all([stalePoll, handoff]);

    assert.deepEqual(calls, [
        'stale-truncate', 'stale-insert', 'handoff-truncate', 'handoff-insert'
    ]);
});

test('stopped run closes a browser launch instead of publishing it', async () => {
    let current = true;
    let finishLaunch;
    const closed = [];
    let published = null;
    const launch = launchForCurrentRun({
        runId: 7,
        isCurrent: id => current && id === 7,
        launchBrowser: () => new Promise(resolve => { finishLaunch = resolve; }),
        publishBrowser: browser => { published = browser; }
    });

    await Promise.resolve();
    current = false;
    const browser = { close: async () => { closed.push('closed'); } };
    finishLaunch(browser);
    assert.equal(await launch, false);
    assert.equal(published, null);
    assert.deepEqual(closed, ['closed']);
});

test('concurrent daily run initialization shares one start-mail path', async () => {
    const initialize = createSingleFlight();
    const calls = [];
    let finishInitialization;
    const createRun = () => initialize('RUN-2026-12-05', async () => {
        calls.push('upsert');
        await new Promise(resolve => { finishInitialization = resolve; });
        calls.push('start-mail');
        return { run_id: 'RUN-2026-12-05' };
    });

    const manualStartup = createRun();
    const scheduledHandoff = createRun();
    await Promise.resolve();
    assert.deepEqual(calls, ['upsert']);
    finishInitialization();

    const [manualRun, scheduledRun] = await Promise.all([manualStartup, scheduledHandoff]);
    assert.deepEqual(manualRun, scheduledRun);
    assert.deepEqual(calls, ['upsert', 'start-mail']);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const {
    createSerialOperation,
    createSingleFlight,
    launchForCurrentRun,
    createBrowserLaunchOwner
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

test('concurrent manual and scheduled merge startup share one browser launch', async () => {
    let browser = null;
    let finishLaunch;
    let launches = 0;
    const owner = createBrowserLaunchOwner({
        getBrowser: () => browser,
        publishBrowser: value => { browser = value; },
        isCurrent: runId => runId === 4,
        isWithinOperatingHours: () => true,
        launchBrowser: () => {
            launches++;
            return new Promise(resolve => { finishLaunch = resolve; });
        }
    });

    const manual = owner(4);
    const merge = owner(4);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(launches, 1);
    finishLaunch({ close: async () => {} });
    assert.deepEqual(await Promise.all([manual, merge]), [true, true]);
    assert.ok(browser);
});

test('synchronous browser launch failure clears single-flight state for retry', async () => {
    let browser = null;
    let attempts = 0;
    const owner = createBrowserLaunchOwner({
        getBrowser: () => browser,
        publishBrowser: value => { browser = value; },
        isCurrent: runId => runId === 5,
        isWithinOperatingHours: () => true,
        launchBrowser: () => {
            attempts++;
            if (attempts === 1) throw new Error('launch failed');
            return Promise.resolve({ close: async () => {} });
        }
    });

    await assert.rejects(owner(5), /launch failed/);
    assert.equal(await owner(5), true);
    assert.equal(attempts, 2);
    assert.ok(browser);
});

test('run invalidated before deferred launch does not launch and allows later retry', async () => {
    let active = true;
    let browser = null;
    let launches = 0;
    const owner = createBrowserLaunchOwner({
        getBrowser: () => browser,
        publishBrowser: value => { browser = value; },
        isCurrent: runId => active && runId === 6,
        isWithinOperatingHours: () => true,
        launchBrowser: () => {
            launches++;
            return Promise.resolve({ close: async () => {} });
        }
    });

    queueMicrotask(() => { active = false; });
    assert.equal(await owner(6), false);
    assert.equal(launches, 0);

    active = true;
    assert.equal(await owner(6), true);
    assert.equal(launches, 1);
    assert.ok(browser);
});

test('stop during a shared browser launch prevents publication and dispatch', async () => {
    let active = true;
    let browser = null;
    let finishLaunch;
    const closed = [];
    let dispatched = 0;
    const owner = createBrowserLaunchOwner({
        getBrowser: () => browser,
        publishBrowser: value => { browser = value; },
        isCurrent: runId => active && runId === 9,
        isWithinOperatingHours: () => true,
        launchBrowser: () => new Promise(resolve => { finishLaunch = resolve; })
    });

    const startup = owner(9);
    await Promise.resolve();
    active = false;
    finishLaunch({ close: async () => { closed.push('closed'); } });
    if (await startup) dispatched++;
    assert.equal(browser, null);
    assert.equal(dispatched, 0);
    assert.deepEqual(closed, ['closed']);
});

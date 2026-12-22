const test = require('node:test');
const assert = require('node:assert/strict');
const { createDiceRunner } = require('../src/automation/diceRunner');

test('ensureBrowserOpen launches once per active run and returns null when inactive', async () => {
    let launches = 0;
    let browser = null;
    const runner = createDiceRunner({
        chromium: { launch: async () => { launches += 1; return { isConnected: () => true, close: async () => {} }; } },
        getRunState: () => ({ isRunActive: false, currentRunId: null, globalBrowser: browser }),
        setGlobalBrowser: (b) => { browser = b; },
        isWithinOperatingHours: () => true,
        sysLog: () => {}
    });
    const result = await runner.ensureBrowserOpen('run-1');
    assert.equal(result, null);
    assert.equal(launches, 0);
});

test('ensureBrowserOpen launches once for an active run and reuses existing browser', async () => {
    let launches = 0;
    let browser = null;
    let idleClosed = true;
    let jobsSinceRestart = 12;
    const fakeBrowser = { isConnected: () => true, close: async () => {} };

    const runner = createDiceRunner({
        chromium: { launch: async () => { launches += 1; return fakeBrowser; } },
        getRunState: () => ({ isRunActive: true, currentRunId: 'run-1', globalBrowser: browser }),
        setGlobalBrowser: (b) => { browser = b; },
        isCurrentRun: (runId) => runId === 'run-1',
        isWithinOperatingHours: () => true,
        setIsBrowserIdleClosed: (v) => { idleClosed = v; },
        setJobsProcessedSinceRestart: (v) => { jobsSinceRestart = v; },
        sysLog: () => {}
    });

    const first = await runner.ensureBrowserOpen('run-1');
    const second = await runner.ensureBrowserOpen('run-1');
    assert.equal(first, fakeBrowser);
    assert.equal(second, fakeBrowser);
    assert.equal(launches, 1);
    assert.equal(idleClosed, false);
    assert.equal(jobsSinceRestart, 0);
});

test('performBrowserRestart closes existing browser, relaunches, resets flags, and triggers checkQueue', async () => {
    let closedCount = 0;
    let launches = 0;
    let checkQueueCalls = 0;
    let browser = { isConnected: () => true, close: async () => { closedCount += 1; } };
    const freshBrowser = { isConnected: () => true, close: async () => {} };
    let isRestarting = true;
    let isIdleClosed = true;
    let jobsSinceRestart = 50;

    const runner = createDiceRunner({
        chromium: { launch: async () => { launches += 1; return freshBrowser; } },
        getRunState: () => ({ isRunActive: true, currentRunId: 'run-1', globalBrowser: browser }),
        setGlobalBrowser: (b) => { browser = b; },
        isCurrentRun: (runId) => runId === 'run-1',
        isWithinOperatingHours: () => true,
        setIsBrowserRestarting: (v) => { isRestarting = v; },
        setIsBrowserIdleClosed: (v) => { isIdleClosed = v; },
        setJobsProcessedSinceRestart: (v) => { jobsSinceRestart = v; },
        checkQueue: () => {
            assert.equal(isRestarting, false);
            checkQueueCalls += 1;
        },
        sysLog: () => {}
    });

    await runner.performBrowserRestart();

    assert.equal(closedCount, 1);
    assert.equal(launches, 1);
    assert.equal(browser, freshBrowser);
    assert.equal(isRestarting, false);
    assert.equal(isIdleClosed, false);
    assert.equal(jobsSinceRestart, 0);
    assert.equal(checkQueueCalls, 1);
});

test('runAutomation records Failed status on no_apply_button and cleans up worker state', async () => {
    const dbCalls = [];
    const activeUsers = new Set(['U1']);
    let activeWorkers = 1;
    let checkQueueCalls = 0;
    let liveQueue = [{ id: 1, applywizz_id: 'U1', url: 'https://dice.com/job/1', status: 'PENDING' }];
    let backlog = [];

    const fakeLocator = {
        waitFor: async () => { throw new Error('timeout'); },
        first: () => fakeLocator,
        or: () => fakeLocator,
        filter: () => fakeLocator
    };
    const fakePage = {
        goto: async () => {},
        waitForTimeout: async () => {},
        locator: () => fakeLocator,
        close: async () => {}
    };
    const fakeContext = {
        newPage: async () => fakePage,
        close: async () => {}
    };
    const fakeBrowser = {
        newContext: async () => fakeContext,
        isConnected: () => true,
        close: async () => {}
    };

    const runner = createDiceRunner({
        chromium: { launch: async () => fakeBrowser },
        getRunState: () => ({ isRunActive: true, currentRunId: 'RUN-2026-12-18', globalBrowser: fakeBrowser }),
        setGlobalBrowser: () => {},
        isWithinOperatingHours: () => true,
        queryDB: async (sql, params) => {
            dbCalls.push({ sql, params });
            return [];
        },
        log: () => {},
        sysLog: () => {},
        updateJobStatus: async (job, status) => {
            liveQueue = liveQueue.map(j => (j.id === job.id ? { ...j, status } : j));
        },
        getQueues: () => ({ jobQueue: liveQueue, masterBacklog: backlog }),
        setQueues: ({ live, backlog: nextBacklog }) => {
            liveQueue = live;
            backlog = nextBacklog;
        },
        clientSuccessCounts: {},
        fatalLoginClients: new Set(),
        clientCredentialsMap: new Map(),
        activeUsers,
        decrementActiveWorkers: () => { activeWorkers -= 1; },
        syncLiveQueue: async () => {},
        syncMasterBacklog: async () => {},
        printDashboard: () => {},
        checkQueue: () => { checkQueueCalls += 1; },
        sessionsDir: '/tmp',
        fs: { writeFileSync: () => {}, readFileSync: () => '{}' },
        path: require('path')
    });

    await runner.runAutomation(liveQueue[0]);

    const insertCall = dbCalls.find(c => c.sql.includes('INSERT INTO dicev2_applied_jobs'));
    assert.ok(insertCall, 'expected INSERT into dicev2_applied_jobs');
    assert.equal(insertCall.params[4], 'Failed');
    assert.equal(insertCall.params[5], 'no_apply_button');
    assert.equal(activeUsers.has('U1'), false);
    assert.equal(activeWorkers, 0);
    assert.equal(checkQueueCalls, 1);
});

test('runAutomation reads and increments replaced clientSuccessCounts via getClientSuccessCounts across runs', async () => {
    const initialCounts = {};
    let clientSuccessCounts = initialCounts;
    const activeUsers = new Set(['U1']);
    let liveQueue = [{ id: 1, applywizz_id: 'U1', email_id: 'u1@example.test', url: 'https://dice.com/job/1', status: 'PENDING' }];
    let backlog = [{ id: 2, applywizz_id: 'U1', email_id: 'u1@example.test', url: 'https://dice.com/job/2', status: 'PENDING' }];

    const makeLocator = (visible) => {
        const loc = {
            waitFor: async () => {},
            isVisible: async () => visible,
            click: async () => {},
            first: () => loc,
            or: (other) => other || loc,
            filter: () => loc
        };
        return loc;
    };
    const submitLocator = makeLocator(true);
    const hiddenLocator = makeLocator(false);

    const fakePage = {
        goto: async () => {},
        waitForTimeout: async () => {},
        url: () => 'https://dice.com/job/1',
        screenshot: async () => Buffer.from(''),
        locator: (selector) => {
            if (selector === 'button') {
                return {
                    filter: ({ hasText }) => (hasText.source === '^Submit$' || hasText.source === 'Applied' ? submitLocator : hiddenLocator)
                };
            }
            if (selector.includes('email')) return hiddenLocator;
            return makeLocator(true);
        },
        close: async () => {}
    };
    const fakeBrowser = {
        newContext: async () => ({ newPage: async () => fakePage, close: async () => {} }),
        isConnected: () => true,
        close: async () => {}
    };

    const runner = createDiceRunner({
        chromium: { launch: async () => fakeBrowser },
        getRunState: () => ({ isRunActive: true, currentRunId: 'RUN-2026-12-18', globalBrowser: fakeBrowser }),
        setGlobalBrowser: () => {},
        isWithinOperatingHours: () => true,
        queryDB: async () => [],
        log: () => {},
        sysLog: () => {},
        updateJobStatus: async (job, status) => {
            liveQueue = liveQueue.map(j => (j.id === job.id ? { ...j, status } : j));
        },
        getQueues: () => ({ jobQueue: liveQueue, masterBacklog: backlog }),
        setQueues: ({ live, backlog: nextBacklog }) => {
            liveQueue = live;
            backlog = nextBacklog;
        },
        getClientSuccessCounts: () => clientSuccessCounts,
        fatalLoginClients: new Set(),
        clientCredentialsMap: new Map(),
        activeUsers,
        decrementActiveWorkers: () => {},
        syncLiveQueue: async () => {},
        syncMasterBacklog: async () => {},
        printDashboard: () => {},
        checkQueue: () => {},
        sessionsDir: '/tmp',
        fs: { writeFileSync: () => {}, readFileSync: () => '{}' },
        path: require('path')
    });

    // Simulate terminateJobRun() reassigning clientSuccessCounts = {} before a new run
    clientSuccessCounts = { U1: 9 };

    await runner.runAutomation(liveQueue[0]);

    assert.equal(initialCounts.U1, undefined);
    assert.equal(clientSuccessCounts.U1, 10);
    assert.deepEqual(backlog, []);
});

test('performBrowserRestart resets isBrowserRestarting when outside operating hours or ensureBrowserOpen returns null', async () => {
    let isRestarting = true;
    const runnerOutsideHours = createDiceRunner({
        chromium: { launch: async () => null },
        getRunState: () => ({ isRunActive: true, currentRunId: 'run-1', globalBrowser: null }),
        setGlobalBrowser: () => {},
        isCurrentRun: (runId) => runId === 'run-1',
        isWithinOperatingHours: () => false,
        setIsBrowserRestarting: (v) => { isRestarting = v; },
        sysLog: () => {}
    });

    await runnerOutsideHours.performBrowserRestart();
    assert.equal(isRestarting, false);

    isRestarting = true;
    const runnerNullBrowser = createDiceRunner({
        chromium: { launch: async () => null },
        getRunState: () => ({ isRunActive: true, currentRunId: 'run-2', globalBrowser: null }),
        setGlobalBrowser: () => {},
        isCurrentRun: (runId) => runId === 'run-2',
        isWithinOperatingHours: () => true,
        setIsBrowserRestarting: (v) => { isRestarting = v; },
        sysLog: () => {}
    });

    await runnerNullBrowser.performBrowserRestart();
    assert.equal(isRestarting, false);
});

test('runAutomation cleans up activeUsers, activeWorkers, and context when globalBrowser is null or newContext/newPage throws', async () => {
    async function runWithBrowser(globalBrowser) {
        const activeUsers = new Set(['U1']);
        let activeWorkers = 1;
        let checkQueueCalls = 0;
        let liveQueue = [{ id: 1, applywizz_id: 'U1', url: 'https://dice.com/job/1', status: 'PENDING' }];
        let backlog = [];
        let storedReason;

        const runner = createDiceRunner({
            chromium: { launch: async () => globalBrowser },
            getRunState: () => ({ isRunActive: true, currentRunId: 'RUN-1', globalBrowser }),
            setGlobalBrowser: () => {},
            isWithinOperatingHours: () => true,
            queryDB: async (sql, params) => {
                if (sql.includes('INSERT INTO dicev2_applied_jobs')) storedReason = params[5];
                return [];
            },
            log: () => {},
            sysLog: () => {},
            updateJobStatus: async (job, status) => {
                liveQueue = liveQueue.map(j => (j.id === job.id ? { ...j, status } : j));
            },
            getQueues: () => ({ jobQueue: liveQueue, masterBacklog: backlog }),
            setQueues: ({ live, backlog: nextBacklog }) => {
                liveQueue = live;
                backlog = nextBacklog;
            },
            clientSuccessCounts: {},
            fatalLoginClients: new Set(),
            clientCredentialsMap: new Map(),
            activeUsers,
            decrementActiveWorkers: () => { activeWorkers -= 1; },
            syncLiveQueue: async () => {},
            syncMasterBacklog: async () => {},
            printDashboard: () => {},
            checkQueue: () => { checkQueueCalls += 1; },
            sessionsDir: '/tmp',
            fs: { writeFileSync: () => {}, readFileSync: () => '{}' },
            path: require('path')
        });

        await runner.runAutomation(liveQueue[0]);
        return { activeUsers, activeWorkers, checkQueueCalls, storedReason };
    }

    const nullRes = await runWithBrowser(null);
    assert.equal(nullRes.activeUsers.has('U1'), false);
    assert.equal(nullRes.activeWorkers, 0);
    assert.equal(nullRes.checkQueueCalls, 1);

    const newContextErrRes = await runWithBrowser({
        newContext: async () => { throw new Error('context launch failed for postgres://user:secret@db.example.test/app'); }
    });
    assert.equal(newContextErrRes.activeUsers.has('U1'), false);
    assert.equal(newContextErrRes.activeWorkers, 0);
    assert.equal(newContextErrRes.checkQueueCalls, 1);
    assert.equal(newContextErrRes.storedReason.includes('secret'), false);

    let contextClosed = false;
    const newPageErrRes = await runWithBrowser({
        newContext: async () => ({
            newPage: async () => { throw new Error('page creation failed'); },
            close: async () => { contextClosed = true; }
        })
    });
    assert.equal(contextClosed, true);
    assert.equal(newPageErrRes.activeUsers.has('U1'), false);
    assert.equal(newPageErrRes.activeWorkers, 0);
    assert.equal(newPageErrRes.checkQueueCalls, 1);
});

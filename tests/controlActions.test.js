const test = require('node:test');
const assert = require('node:assert/strict');
const { createControlActions } = require('../src/http/controlActions');

function createBaseDeps(overrides = {}) {
    let live = overrides.live ? [...overrides.live] : [];
    let backlog = overrides.backlog ? [...overrides.backlog] : [];
    let isRunActive = overrides.isRunActive ?? false;
    let isBrowserIdleClosed = overrides.isBrowserIdleClosed ?? false;
    let consecutiveEmptyPolls = overrides.consecutiveEmptyPolls ?? 0;
    let isArchivingInProgress = overrides.isArchivingInProgress ?? false;
    let globalBrowser = overrides.globalBrowser ?? null;
    let cooldownTimer = overrides.cooldownTimer ?? null;

    const queries = [];
    const logs = [];

    return {
        queries,
        logs,
        state: {
            get live() { return live; },
            get backlog() { return backlog; },
            get isRunActive() { return isRunActive; },
            get isBrowserIdleClosed() { return isBrowserIdleClosed; },
            get consecutiveEmptyPolls() { return consecutiveEmptyPolls; },
            get isArchivingInProgress() { return isArchivingInProgress; }
        },
        deps: {
            queryDB: async (sql, params) => {
                queries.push({ sql, params });
                return [];
            },
            sysLog: msg => logs.push(msg),
            blacklistedClients: new Set(),
            purgedClientsToday: new Set(),
            clientCredentialsMap: new Map(),
            fatalLoginClients: new Set(),
            clientSuccessCounts: {},
            sessionsDir: '/tmp/sessions-test',
            fs: {
                existsSync: () => false,
                unlinkSync: () => {}
            },
            path: require('node:path'),
            defaultPassword: 'default-password',
            getJobQueue: () => live,
            setJobQueue: val => { live = val; },
            getMasterBacklog: () => backlog,
            setMasterBacklog: val => { backlog = val; },
            getIsRunActive: () => isRunActive,
            setIsRunActive: val => { isRunActive = val; },
            setIsBrowserIdleClosed: val => { isBrowserIdleClosed = val; },
            setConsecutiveEmptyPolls: val => { consecutiveEmptyPolls = val; },
            getIsArchivingInProgress: () => isArchivingInProgress,
            setIsArchivingInProgress: val => { isArchivingInProgress = val; },
            getGlobalBrowser: () => globalBrowser,
            getCooldownTimer: () => cooldownTimer,
            syncLiveQueue: async () => {},
            syncMasterBacklog: async () => {},
            getOrCreateDailyRun: async () => {},
            precheckZohoConnections: async () => [],
            getTodayClientCompletedCount: async () => 0,
            ensureBrowserOpen: async () => true,
            startCooldownEngine: () => {},
            checkQueue: () => {},
            startJobRun: async () => {},
            pollLifecycle: {
                stop: () => {},
                claimManual: () => 1,
                isCurrent: () => true,
                continueIfCurrent: (_id, fn) => { fn(); return true; }
            },
            ...overrides
        }
    };
}

test('blacklistClientAction validates input and updates set + DB', async () => {
    const blacklistedClients = new Set();
    const queries = [];
    const { deps } = createBaseDeps({
        queryDB: async (sql, params) => { queries.push({ sql, params }); return []; },
        blacklistedClients
    });
    const actions = createControlActions(deps);

    const bad = await actions.blacklistClientAction({});
    assert.equal(bad.status, 400);

    const ok = await actions.blacklistClientAction({ applywizz_id: 'AWL_1', reason: 'test' });
    assert.equal(ok.status, 200);
    assert.equal(blacklistedClients.has('AWL_1'), true);
    assert.equal(queries.length, 3);
});

test('purgeQueueAction clears live and backlog queues and stops poll lifecycle', async () => {
    let stopped = false;
    const { state, deps } = createBaseDeps({
        live: [{ applywizz_id: 'A', url: '/1', status: 'PENDING' }],
        backlog: [{ applywizz_id: 'A', url: '/2', status: 'PENDING' }],
        isRunActive: true,
        pollLifecycle: { stop: () => { stopped = true; } }
    });
    const actions = createControlActions(deps);

    const res = await actions.purgeQueueAction();
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { message: 'Queue Purged Successfully', cleared: 2 });
    assert.equal(state.live.length, 0);
    assert.equal(state.backlog.length, 0);
    assert.equal(state.isRunActive, false);
    assert.equal(stopped, true);
});

test('purgeClientAction validates applywizz_id and purges client jobs', async () => {
    const { state, deps } = createBaseDeps({
        live: [
            { applywizz_id: 'A', url: '/1', status: 'PENDING' },
            { applywizz_id: 'B', url: '/2', status: 'PENDING' }
        ],
        backlog: [{ applywizz_id: 'A', url: '/3', status: 'PENDING' }]
    });
    const actions = createControlActions(deps);

    const bad = await actions.purgeClientAction({});
    assert.equal(bad.status, 400);

    const ok = await actions.purgeClientAction({ applywizz_id: 'A' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.total_cleared, 2);
    assert.equal(deps.purgedClientsToday.has('A'), true);
    assert.equal(state.live.length, 1);
    assert.equal(state.backlog.length, 0);
});

test('restoreClientAction validates input and removes client from blacklist', async () => {
    const blacklistedClients = new Set(['AWL_1']);
    const { deps } = createBaseDeps({ blacklistedClients });
    const actions = createControlActions(deps);

    const bad = await actions.restoreClientAction('');
    assert.equal(bad.status, 400);

    const ok = await actions.restoreClientAction('AWL_1');
    assert.equal(ok.status, 200);
    assert.equal(blacklistedClients.has('AWL_1'), false);
});

test('saveClientCredentialsAction and resetClientCredentialsAction update map and return expected payload', async () => {
    const unlinked = [];
    const { deps } = createBaseDeps({
        fatalLoginClients: new Set(['AWL_1']),
        precheckZohoConnections: async () => [{ zoho_connected: true }],
        fs: {
            existsSync: () => true,
            unlinkSync: p => unlinked.push(p)
        },
        queryDB: async sql => {
            if (sql.includes('SELECT company_email')) return [{ company_email: 'default@example.com' }];
            return [];
        }
    });
    const actions = createControlActions(deps);

    const badSave = await actions.saveClientCredentialsAction({ applywizz_id: 'AWL_1' });
    assert.equal(badSave.status, 400);

    const saved = await actions.saveClientCredentialsAction({
        applywizz_id: 'AWL_1',
        selected_email: ' custom@example.com ',
        email_type: 'PERSONAL',
        dice_password: ' secret '
    });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.body.client, {
        applywizz_id: 'AWL_1',
        active_email: 'custom@example.com',
        email_type: 'personal',
        has_custom_password: true,
        zoho_connected: true
    });
    assert.equal(deps.fatalLoginClients.has('AWL_1'), false);
    assert.equal(unlinked.length, 1);

    const reset = await actions.resetClientCredentialsAction('AWL_1');
    assert.equal(reset.status, 200);
    assert.equal(deps.clientCredentialsMap.has('AWL_1'), false);
    assert.equal(reset.body.client.active_email, 'default@example.com');
});

test('saveClientCredentialsAction and resetClientCredentialsAction reject path traversal applywizz_id', async () => {
    const unlinked = [];
    const queries = [];
    const { deps } = createBaseDeps({
        fs: {
            existsSync: () => true,
            unlinkSync: p => unlinked.push(p)
        },
        queryDB: async (sql, params) => {
            queries.push({ sql, params });
            return [];
        }
    });
    const actions = createControlActions(deps);

    for (const badId of ['../evil', '..\\evil', 'a/b', 'AWL 1']) {
        const saveRes = await actions.saveClientCredentialsAction({
            applywizz_id: badId,
            selected_email: 'user@example.com'
        });
        assert.equal(saveRes.status, 400);

        const resetRes = await actions.resetClientCredentialsAction(badId);
        assert.equal(resetRes.status, 400);
    }

    assert.equal(unlinked.length, 0);
    assert.equal(queries.length, 0);
});

test('runClientAction enforces blacklist and daily cap unless extend_cap is set', async () => {
    const { deps } = createBaseDeps({
        blacklistedClients: new Set(['BLK_1']),
        getTodayClientCompletedCount: async id => (id === 'CAP_1' ? 10 : 0)
    });
    const actions = createControlActions(deps);

    const missing = await actions.runClientAction({});
    assert.equal(missing.status, 400);

    const blacklisted = await actions.runClientAction({ applywizz_id: 'BLK_1' });
    assert.equal(blacklisted.status, 400);

    const capped = await actions.runClientAction({ applywizz_id: 'CAP_1' });
    assert.equal(capped.status, 400);
    assert.equal(capped.body.requires_confirmation, true);
    assert.equal(capped.body.completed_count, 10);
});

test('runClientAction reads and updates replaced clientSuccessCounts after reset and supports extend_cap happy path', async () => {
    const initialCounts = { CAP_1: 10 };
    let currentCounts = initialCounts;
    const { state, deps } = createBaseDeps({
        getClientSuccessCounts: () => currentCounts,
        getTodayClientCompletedCount: async () => 10,
        precheckZohoConnections: async () => [{ zoho_connected: true }],
        queryDB: async sql => {
            if (sql.includes('FROM dice_scraped_jobs')) {
                return [{
                    url: 'https://www.dice.com/job-detail/123',
                    applywizz_id: 'CAP_1',
                    job_name: 'Backend Engineer',
                    company: 'Acme',
                    email_id: 'cap@example.com',
                    custom_password: null
                }];
            }
            return [];
        }
    });
    const actions = createControlActions(deps);

    // Simulate terminateJobRun() reassigning clientSuccessCounts = {}
    currentCounts = {};

    const res = await actions.runClientAction({ applywizz_id: 'CAP_1', extend_cap: true });
    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.applywizz_id, 'CAP_1');
    assert.equal(res.body.count, 1);
    assert.equal(currentCounts.CAP_1, 10);
    assert.equal(initialCounts.CAP_1, 10);
    assert.equal(state.backlog.length + state.live.length, 1);
});

test('triggerRunAction rejects when queues are non-empty and starts run when idle', async () => {
    let startedMode = null;
    const { deps: busyDeps } = createBaseDeps({
        live: [{ applywizz_id: 'A', url: '/1', status: 'PENDING' }]
    });
    const busyActions = createControlActions(busyDeps);
    const busyRes = await busyActions.triggerRunAction({ mode: 'fresh' });
    assert.equal(busyRes.status, 400);

    const { deps: idleDeps } = createBaseDeps({
        startJobRun: async isFresh => { startedMode = isFresh; }
    });
    const idleActions = createControlActions(idleDeps);
    const okRes = await idleActions.triggerRunAction({ mode: 'fresh' });
    assert.equal(okRes.status, 200);
    assert.equal(startedMode, true);
});

test('archiveSummaryAction and archiveScrapedJobsAction handle counts and concurrency guard', async () => {
    const { state, deps } = createBaseDeps({
        isArchivingInProgress: true,
        queryDB: async () => [{ count: '3' }]
    });
    const actions = createControlActions(deps);

    const summary = await actions.archiveSummaryAction();
    assert.equal(summary.status, 200);
    assert.equal(summary.body.countOlderThan24h, 3);
    assert.equal(summary.body.isArchiving, true);

    const conflict = await actions.archiveScrapedJobsAction();
    assert.equal(conflict.status, 409);

    deps.setIsArchivingInProgress(false);
    const ok = await actions.archiveScrapedJobsAction();
    assert.equal(ok.status, 200);
    assert.equal(ok.body.archived_count, 1);
    assert.equal(state.isArchivingInProgress, false);
});

test('runClientAction returns 503 when daily cap query fails', async () => {
    const { deps, logs } = createBaseDeps({
        getTodayClientCompletedCount: async () => {
            throw new Error('DB connection lost');
        }
    });
    const actions = createControlActions(deps);

    const res = await actions.runClientAction({ applywizz_id: 'CAP_ERR' });
    assert.equal(res.status, 503);
    assert.match(res.body.error, /Unable to verify daily completion cap/);
    assert.ok(logs.some(msg => msg.includes('[CAP-QUERY ERROR]') && msg.includes('DB connection lost')));
});

test('syncClientsAction fails closed when CRM API URLs are missing and uses configured URLs when set', async () => {
    const originalActive = process.env.ACTIVE_CLIENTS_API_URL;
    const originalDetails = process.env.CLIENT_DETAILS_API_URL;
    delete process.env.ACTIVE_CLIENTS_API_URL;
    delete process.env.CLIENT_DETAILS_API_URL;

    try {
        const { deps } = createBaseDeps();
        const unconfigured = createControlActions(deps);
        const denied = await unconfigured.syncClientsAction();
        assert.equal(denied.status, 500);
        assert.match(denied.body.error, /ACTIVE_CLIENTS_API_URL/);

        const fetchedUrls = [];
        const configured = createControlActions({
            ...deps,
            activeClientsApiUrl: 'https://crm.example.test/active-clients',
            clientDetailsApiUrl: 'https://crm.example.test/client-details',
            fetchImpl: async url => {
                fetchedUrls.push(url);
                if (url.includes('active-clients')) {
                    return { json: async () => ({ applywizz_ids: ['AWL_1'] }) };
                }
                return { json: async () => ({}) };
            },
            queryDB: async () => []
        });
        const ok = await configured.syncClientsAction();
        assert.equal(ok.status, 200);
        await new Promise(resolve => setTimeout(resolve, 600));
        assert.equal(fetchedUrls[0], 'https://crm.example.test/active-clients');
        assert.equal(fetchedUrls[1], 'https://crm.example.test/client-details?applywizz_id=AWL_1');
    } finally {
        if (originalActive === undefined) delete process.env.ACTIVE_CLIENTS_API_URL;
        else process.env.ACTIVE_CLIENTS_API_URL = originalActive;
        if (originalDetails === undefined) delete process.env.CLIENT_DETAILS_API_URL;
        else process.env.CLIENT_DETAILS_API_URL = originalDetails;
    }
});

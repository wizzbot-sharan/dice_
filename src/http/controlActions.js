const nodeFs = require('fs');
const nodePath = require('path');
const { createJobQueueState } = require('../automation/jobQueue');
const { buildExistingJobKeys, filterUnqueuedJobs } = require('../automation/queueHelpers');
const { INTERNAL_ERROR } = require('./internalError');

function parseArrayIfNeeded(key, val) {
    if (typeof val === 'string') {
        if (val.startsWith('[') && val.endsWith(']')) {
            try { return JSON.parse(val); } catch (e) { }
        }
        // Explicitly wrap known array fields if they come as raw strings (e.g. "NA" instead of ["NA"])
        const arrayFields = ['exclude_companies', 'job_role_preferences', 'location_preferences', 'add_ons_info'];
        if (arrayFields.includes(key)) {
            return [val];
        }
    }
    return val;
}

function mapClientKeys(client) {
    const mapped = {};
    for (const [k, v] of Object.entries(client)) {
        let key = k;
        if (k === 'created_at') key = 'crm_created_at';
        else if (k === 'update_at') key = 'crm_updated_at';
        else if (k === 'careerassociateid') key = 'career_associate_id';
        else if (k === 'scraperid') key = 'scraper_id';
        else if (k === 'careerassociatemanagerid') key = 'career_associate_manager_id';
        else if (k === 'clientofficeid') key = 'client_office_id';
        else if (k === 'onboardingdate') key = 'onboarding_date';

        mapped[key] = parseArrayIfNeeded(k, v);
    }

    // Satisfy NOT NULL constraints in DB
    mapped.raw_payload = JSON.stringify(client);
    mapped.imported_at = new Date().toISOString();

    return mapped;
}

function mapProfileKeys(profile) {
    const mapped = {};
    for (const [k, v] of Object.entries(profile)) {
        let key = k;
        if (k === 'created_at') key = 'crm_created_at';
        else if (k === 'updated_at') key = 'crm_updated_at';

        mapped[key] = parseArrayIfNeeded(k, v);
    }

    // Satisfy NOT NULL constraints in DB
    mapped.raw_payload = JSON.stringify(profile);
    if (!mapped['Time Zone']) mapped['Time Zone'] = 'UTC';

    return mapped;
}

const APPLYWIZZ_ID_PATTERN = /^[a-zA-Z0-9_-]+$/;

function isValidApplywizzId(id) {
    return typeof id === 'string' && APPLYWIZZ_ID_PATTERN.test(id);
}

function createControlActions(deps) {
    const {
        queryDB,
        sysLog = () => {},
        blacklistedClients = new Set(),
        purgedClientsToday = new Set(),
        clientCredentialsMap = new Map(),
        fatalLoginClients = new Set(),
        clientSuccessCounts = {},
        getClientSuccessCounts = () => clientSuccessCounts,
        sessionsDir = '',
        fs = nodeFs,
        path = nodePath,
        defaultPassword = process.env.DICE_PASSWORD,
        getJobQueue = () => [],
        setJobQueue = () => {},
        getMasterBacklog = () => [],
        setMasterBacklog = () => {},
        setIsRunActive = () => {},
        setIsBrowserIdleClosed = () => {},
        setConsecutiveEmptyPolls = () => {},
        getIsArchivingInProgress = () => false,
        setIsArchivingInProgress = () => {},
        getGlobalBrowser = () => null,
        getCooldownTimer = () => null,
        syncLiveQueue = async () => {},
        syncMasterBacklog = async () => {},
        getOrCreateDailyRun = async () => {},
        precheckZohoConnections = async () => [],
        getTodayClientCompletedCount = async () => 0,
        ensureBrowserOpen = async () => true,
        startCooldownEngine = () => {},
        checkQueue = () => {},
        startJobRun = async () => {},
        pollLifecycle,
        fetchImpl = fetch,
        activeClientsApiUrl,
        clientDetailsApiUrl
    } = deps;

    function snapshotQueueState(queueState) {
        const snap = queueState.snapshot();
        setJobQueue(snap.live);
        setMasterBacklog(snap.backlog);
        return snap;
    }

    function invalidateSessionFile(applywizz_id) {
        const baseDir = path.resolve(sessionsDir);
        const oldSessionFile = path.resolve(baseDir, `${applywizz_id}_session.json`);
        const basePrefix = baseDir.endsWith(path.sep) ? baseDir : `${baseDir}${path.sep}`;
        if (!oldSessionFile.startsWith(basePrefix)) {
            throw new Error('Invalid session file path');
        }
        if (fs.existsSync(oldSessionFile)) {
            fs.unlinkSync(oldSessionFile);
        }
    }

    // Purge the entire Master Backlog and Job Queue from RAM instantly
    const purgeQueueAction = async () => {
        try {
            const jobQueue = getJobQueue();
            const masterBacklog = getMasterBacklog();
            const deletedCount = masterBacklog.length + jobQueue.length;
            const queueState = createJobQueueState({ live: jobQueue, backlog: masterBacklog });
            queueState.clear();
            snapshotQueueState(queueState);
            pollLifecycle.stop();
            setIsRunActive(false);
            sysLog(`Queue manually purged via Dashboard API. Cleared ${deletedCount} items from memory.`);
            return { status: 200, body: { message: 'Queue Purged Successfully', cleared: deletedCount } };
        } catch (err) {
            return { status: 500, body: { error: INTERNAL_ERROR } };
        }
    };

    // Purge single client's backlog and live queue from RAM and DB
    const purgeClientAction = async body => {
        try {
            const { applywizz_id } = body || {};
            if (!applywizz_id) {
                return { status: 400, body: { error: 'applywizz_id is required' } };
            }
            if (!isValidApplywizzId(applywizz_id)) {
                return { status: 400, body: { error: 'Invalid applywizz_id format.' } };
            }

            // 1. Mark in memory immediately
            purgedClientsToday.add(applywizz_id);

            const queueState = createJobQueueState({ live: getJobQueue(), backlog: getMasterBacklog() });
            const { clearedBacklog: clearedRamBacklog, clearedQueue: clearedRamQueue } = queueState.purgeClient(applywizz_id);
            snapshotQueueState(queueState);

            // 4. Purge from PostgreSQL Database tables
            await queryDB('DELETE FROM dicev2_master_backlog WHERE applywizz_id = $1', [applywizz_id]);
            await queryDB("DELETE FROM dicev2_live_queue WHERE applywizz_id = $1 AND status != 'PROCESSING'", [applywizz_id]);

            // 5. Persist 'purged' marker into trigger_client
            await queryDB(`
                INSERT INTO trigger_client (applywizz_id, status) 
                VALUES ($1, 'purged') 
                ON CONFLICT (applywizz_id) DO UPDATE SET status = 'purged'
            `, [applywizz_id]);

            // 6. Synchronize DB tables with RAM state
            await syncLiveQueue();
            await syncMasterBacklog();

            const totalCleared = clearedRamBacklog + clearedRamQueue;
            sysLog(`Purged client [${applywizz_id}] from active run queues & marked as purged in trigger_client. Cleared ${clearedRamBacklog} backlog & ${clearedRamQueue} queued jobs.`);

            return { status: 200, body: {
                success: true,
                applywizz_id,
                cleared_backlog: clearedRamBacklog,
                cleared_queue: clearedRamQueue,
                total_cleared: totalCleared,
                message: `Successfully purged ${totalCleared} jobs for ${applywizz_id}`
            } };
        } catch (err) {
            sysLog(`ERROR purging client [${body?.applywizz_id}]: ${err.message}`);
            return { status: 500, body: { error: INTERNAL_ERROR } };
        }
    };

    // --- BLACKLIST MANAGEMENT ENDPOINTS ---
    const listBlacklistedClientsAction = async () => {
        try {
            const rows = await queryDB(`
                SELECT 
                    b.applywizz_id,
                    b.reason,
                    b.created_at,
                    COALESCE(c.company_email, '') as company_email
                FROM dicev2_blacklisted_clients b
                LEFT JOIN clients_additional_info c ON b.applywizz_id = c.applywizz_id
                ORDER BY b.created_at DESC
            `);
            return { status: 200, body: rows };
        } catch (err) {
            sysLog(`ERROR fetching blacklisted clients: ${err.message}`);
            return { status: 500, body: { error: INTERNAL_ERROR } };
        }
    };

    const blacklistClientAction = async body => {
        try {
            const { applywizz_id, reason = 'Manually excluded' } = body || {};
            if (!applywizz_id) {
                return { status: 400, body: { error: 'applywizz_id is required' } };
            }
            if (!isValidApplywizzId(applywizz_id)) {
                return { status: 400, body: { error: 'Invalid applywizz_id format.' } };
            }

            // 1. Insert into database
            await queryDB(`
                INSERT INTO dicev2_blacklisted_clients (applywizz_id, reason, created_at)
                VALUES ($1, $2, NOW())
                ON CONFLICT (applywizz_id) DO UPDATE SET reason = EXCLUDED.reason
            `, [applywizz_id, reason]);

            // 2. Add to in-memory blacklist
            blacklistedClients.add(applywizz_id);

            // 3. Clear from active RAM queues (pending or cooldown)
            const queueState = createJobQueueState({ live: getJobQueue(), backlog: getMasterBacklog(), blacklistedClients });
            const { clearedBacklog: clearedRamBacklog, clearedQueue: clearedRamQueue } = queueState.blacklistClient(applywizz_id);
            snapshotQueueState(queueState);

            // 4. Delete from active queue database tables
            await queryDB('DELETE FROM dicev2_master_backlog WHERE applywizz_id = $1', [applywizz_id]);
            await queryDB("DELETE FROM dicev2_live_queue WHERE applywizz_id = $1 AND status != 'PROCESSING'", [applywizz_id]);

            await syncLiveQueue();
            await syncMasterBacklog();

            sysLog(`[BLACKLIST] Client [${applywizz_id}] has been BLACKLISTED. Removed ${clearedRamBacklog} backlog & ${clearedRamQueue} queued jobs.`);

            return { status: 200, body: {
                success: true,
                applywizz_id,
                cleared_backlog: clearedRamBacklog,
                cleared_queue: clearedRamQueue,
                message: `Client ${applywizz_id} blacklisted successfully. Evicted from pending queues.`
            } };
        } catch (err) {
            sysLog(`ERROR blacklisting client [${body?.applywizz_id}]: ${err.message}`);
            return { status: 500, body: { error: INTERNAL_ERROR } };
        }
    };

    const restoreClientAction = async applywizz_id => {
        try {
            if (!applywizz_id) {
                return { status: 400, body: { error: 'applywizz_id is required' } };
            }
            if (!isValidApplywizzId(applywizz_id)) {
                return { status: 400, body: { error: 'Invalid applywizz_id format.' } };
            }

            // 1. Remove from database
            await queryDB('DELETE FROM dicev2_blacklisted_clients WHERE applywizz_id = $1', [applywizz_id]);

            // 2. Remove from in-memory blacklist
            blacklistedClients.delete(applywizz_id);

            sysLog(`[BLACKLIST] Client [${applywizz_id}] has been RESTORED from blacklist.`);

            return { status: 200, body: {
                success: true,
                applywizz_id,
                message: `Client ${applywizz_id} restored from blacklist successfully.`
            } };
        } catch (err) {
            sysLog(`ERROR restoring client [${applywizz_id}]: ${err.message}`);
            return { status: 500, body: { error: INTERNAL_ERROR } };
        }
    };

    // --- CLIENT CREDENTIALS OVERRIDES ---
    const saveClientCredentialsAction = async body => {
        try {
            const { applywizz_id, selected_email, email_type, dice_password } = body || {};
            if (!applywizz_id || !selected_email) {
                return { status: 400, body: { error: 'applywizz_id and selected_email are required.' } };
            }
            if (!isValidApplywizzId(applywizz_id)) {
                return { status: 400, body: { error: 'Invalid applywizz_id format.' } };
            }

            const cleanEmail = selected_email.trim();
            const cleanType = (email_type || 'company').toLowerCase();
            const cleanPassword = (dice_password && dice_password.trim() !== '') ? dice_password.trim() : null;

            // 1. Zoho connectivity check for the chosen email
            let isZohoConnected = false;
            try {
                const zohoResults = await precheckZohoConnections([{ email_id: cleanEmail, applywizz_id }]);
                isZohoConnected = zohoResults[0]?.zoho_connected || false;
            } catch (zErr) {
                sysLog(`[CREDENTIALS] Zoho precheck notice for ${applywizz_id}: ${zErr.message}`);
            }

            // 2. Upsert into dicev2_client_credentials
            await queryDB(`
                INSERT INTO dicev2_client_credentials (applywizz_id, selected_email, email_type, dice_password, zoho_connected, updated_at)
                VALUES ($1, $2, $3, $4, $5, NOW())
                ON CONFLICT (applywizz_id) DO UPDATE SET
                    selected_email = EXCLUDED.selected_email,
                    email_type = EXCLUDED.email_type,
                    dice_password = EXCLUDED.dice_password,
                    zoho_connected = EXCLUDED.zoho_connected,
                    updated_at = NOW()
            `, [applywizz_id, cleanEmail, cleanType, cleanPassword, isZohoConnected]);

            // 3. Update in-memory Map
            clientCredentialsMap.set(applywizz_id, {
                selected_email: cleanEmail,
                email_type: cleanType,
                dice_password: cleanPassword,
                zoho_connected: isZohoConnected
            });

            // 4. Invalidate cached browser sessions for this client (forces fresh login on next run)
            try {
                await queryDB('DELETE FROM dicev2_sessions WHERE email_id = $1', [cleanEmail]);
                invalidateSessionFile(applywizz_id);
            } catch (sErr) {
                sysLog(`[CREDENTIALS] Session invalidation notice for ${applywizz_id}: ${sErr.message}`);
            }

            // 5. Update active RAM queues (jobQueue and masterBacklog)
            const effectivePassword = cleanPassword || defaultPassword;
            const queueState = createJobQueueState({ live: getJobQueue(), backlog: getMasterBacklog() });
            const updatedCount = queueState.updateClientCredentials(applywizz_id, {
                email_id: cleanEmail, password: effectivePassword, zoho_connected: isZohoConnected
            });
            snapshotQueueState(queueState);

            if (updatedCount > 0) {
                await syncLiveQueue();
                await syncMasterBacklog();
            }

            // 6. Clear fatal login flag if client previously failed today
            if (fatalLoginClients.has(applywizz_id)) {
                fatalLoginClients.delete(applywizz_id);
                sysLog(`[CREDENTIALS] Cleared fatal login flag for ${applywizz_id} after credential update.`);
            }

            sysLog(`[CREDENTIALS] Updated credentials for [${applywizz_id}]: ${cleanEmail} (${cleanType}), Custom Password: ${cleanPassword ? 'Yes' : 'No'}, Zoho: ${isZohoConnected}, Queued jobs updated: ${updatedCount}`);

            return { status: 200, body: {
                success: true,
                client: {
                    applywizz_id,
                    active_email: cleanEmail,
                    email_type: cleanType,
                    has_custom_password: !!cleanPassword,
                    zoho_connected: isZohoConnected
                }
            } };
        } catch (err) {
            sysLog(`[CREDENTIALS ERROR] Failed to save credentials for [${body?.applywizz_id}]: ${err.message}`);
            return { status: 500, body: { error: INTERNAL_ERROR } };
        }
    };

    const resetClientCredentialsAction = async applywizz_id => {
        try {
            if (!applywizz_id) {
                return { status: 400, body: { error: 'applywizz_id is required' } };
            }
            if (!isValidApplywizzId(applywizz_id)) {
                return { status: 400, body: { error: 'Invalid applywizz_id format.' } };
            }

            // 1. Delete override from DB
            await queryDB('DELETE FROM dicev2_client_credentials WHERE applywizz_id = $1', [applywizz_id]);

            // 2. Remove from in-memory Map
            clientCredentialsMap.delete(applywizz_id);

            // 3. Look up original company_email from clients_additional_info
            const clientRes = await queryDB('SELECT company_email FROM clients_additional_info WHERE applywizz_id = $1', [applywizz_id]);
            const defaultEmail = clientRes[0]?.company_email || '';

            // 4. Invalidate sessions
            try {
                await queryDB('DELETE FROM dicev2_sessions WHERE email_id = $1', [defaultEmail]);
                invalidateSessionFile(applywizz_id);
            } catch (_) { }

            // 5. Precheck Zoho for default email
            let isZohoConnected = false;
            if (defaultEmail) {
                try {
                    const zRes = await precheckZohoConnections([{ email_id: defaultEmail, applywizz_id }]);
                    isZohoConnected = zRes[0]?.zoho_connected || false;
                } catch (_) { }
            }

            // 6. Reset RAM jobs back to default
            const queueState = createJobQueueState({ live: getJobQueue(), backlog: getMasterBacklog() });
            queueState.updateClientCredentials(applywizz_id, {
                email_id: defaultEmail, password: defaultPassword,
                zoho_connected: isZohoConnected
            });
            snapshotQueueState(queueState);
            await syncLiveQueue();
            await syncMasterBacklog();

            sysLog(`[CREDENTIALS] Reset credentials for [${applywizz_id}] back to default company email.`);

            return { status: 200, body: {
                success: true,
                client: {
                    applywizz_id,
                    active_email: defaultEmail,
                    email_type: 'company',
                    has_custom_password: false,
                    zoho_connected: isZohoConnected
                }
            } };
        } catch (err) {
            sysLog(`[CREDENTIALS ERROR] Failed to reset credentials for [${applywizz_id}]: ${err.message}`);
            return { status: 500, body: { error: INTERNAL_ERROR } };
        }
    };

    // Run single client on-demand (loads unapplied scraped jobs into masterBacklog and triggers worker)
    const runClientAction = async (body, options = {}) => {
        try {
            const { applywizz_id, extend_cap } = body || {};
            if (!applywizz_id) {
                return { status: 400, body: { error: 'applywizz_id is required' } };
            }
            if (!isValidApplywizzId(applywizz_id)) {
                return { status: 400, body: { error: 'Invalid applywizz_id format.' } };
            }

            if (blacklistedClients.has(applywizz_id)) {
                return { status: 400, body: {
                    error: `Client ${applywizz_id} is currently blacklisted. Please restore the client before running.`
                } };
            }

            let todayCount;
            try {
                todayCount = await getTodayClientCompletedCount(applywizz_id);
            } catch (capErr) {
                sysLog(`[CAP-QUERY ERROR] Failed to verify daily cap for [${applywizz_id}]: ${capErr.message}`);
                return { status: 503, body: { error: `Unable to verify daily completion cap for ${applywizz_id}. Please try again.` } };
            }
            const currentSuccessCounts = getClientSuccessCounts();
            currentSuccessCounts[applywizz_id] = Math.max(currentSuccessCounts[applywizz_id] || 0, todayCount);
            if (todayCount >= 10 && !extend_cap) {
                return { status: 400, body: {
                    error: `Client ${applywizz_id} has already reached 10 completed applications today.`,
                    requires_confirmation: true,
                    completed_count: todayCount
                } };
            }

            // Un-purge in memory if previously purged
            purgedClientsToday.delete(applywizz_id);

            // Record in trigger_client
            await queryDB('INSERT INTO trigger_client (applywizz_id, status) VALUES ($1, $2) ON CONFLICT (applywizz_id) DO UPDATE SET status = EXCLUDED.status', [applywizz_id, 'manual_run']);

            // Ingest unapplied scraped jobs from dice_scraped_jobs (last 24 hours)
            const jobs = await queryDB(`
                SELECT d.url, d.applywizz_id, d.title as job_name, d.company,
                       COALESCE(cred.selected_email, c.company_email) as email_id,
                       cred.dice_password as custom_password
                FROM dice_scraped_jobs d
                JOIN clients_additional_info c ON d.applywizz_id = c.applywizz_id
                LEFT JOIN dicev2_client_credentials cred ON d.applywizz_id = cred.applywizz_id
                WHERE d.applywizz_id = $1
                  AND d.scraped_at > NOW() - INTERVAL '24 hours'
                  AND NOT EXISTS (
                      SELECT 1 FROM dicev2_applied_jobs a 
                      WHERE a.url = d.url AND a.applywizz_id = d.applywizz_id
                  );
            `, [applywizz_id]);

            if (jobs.length === 0) {
                return { status: 200, body: {
                    success: true,
                    count: 0,
                    message: `No new unapplied scraped jobs found in the last 24 hours for ${applywizz_id}.`
                } };
            }

            // Deduplicate against active queues per (applywizz_id, url)
            const existingKeys = buildExistingJobKeys(getJobQueue(), getMasterBacklog());
            const unqueuedJobs = filterUnqueuedJobs(jobs, existingKeys);
            const remainingQuota = extend_cap ? unqueuedJobs.length : Math.max(1, 10 - todayCount);
            const freshJobs = unqueuedJobs.slice(0, remainingQuota);

            let prechecked = [];
            if (freshJobs.length > 0) {
                prechecked = await precheckZohoConnections([{ email_id: freshJobs[0].email_id, applywizz_id }]);
            }

            const queueState = options.createIntakeQueueState
                ? options.createIntakeQueueState()
                : createJobQueueState({
                    live: getJobQueue(), backlog: getMasterBacklog(), successCounts: currentSuccessCounts
                });
            const markedQueuedJobs = extend_cap ? queueState.markCapOverrides(jobs, applywizz_id) : 0;

            if (freshJobs.length === 0 && markedQueuedJobs === 0) {
                return { status: 200, body: {
                    success: true,
                    count: 0,
                    message: `All ${jobs.length} jobs are already queued in the active backlog.`
                } };
            }

            let acceptedNewJobs = 0;
            if (freshJobs.length > 0) {
                const zohoConn = prechecked[0]?.zoho_connected || false;
                const intake = queueState.ingest(freshJobs, {
                    source: 'manual', clientId: applywizz_id, todayCount, extendCap: !!extend_cap,
                    precheckedClients: [{ applywizz_id, zoho_connected: zohoConn }],
                    credentials: clientCredentialsMap, defaultPassword
                });
                acceptedNewJobs = intake.accepted;
            }
            snapshotQueueState(queueState);

            // Claim a manual run as soon as its queue is published, before persistence can yield to cron.
            const manualRunId = pollLifecycle.claimManual(applywizz_id);
            setIsRunActive(true);
            await syncMasterBacklog();
            if (!pollLifecycle.isCurrent(manualRunId)) {
                return { status: 409, body: { error: 'Manual run was stopped before startup completed.' } };
            }
            await syncLiveQueue();
            if (!pollLifecycle.isCurrent(manualRunId)) {
                return { status: 409, body: { error: 'Manual run was stopped before startup completed.' } };
            }
            await getOrCreateDailyRun();
            if (!pollLifecycle.isCurrent(manualRunId)) {
                return { status: 409, body: { error: 'Manual run was stopped before startup completed.' } };
            }

            // Wake up automation engine if idle
            if (!pollLifecycle.continueIfCurrent(manualRunId, () => {
                setIsRunActive(true);
                setIsBrowserIdleClosed(false);
                setConsecutiveEmptyPolls(0);
            })) {
                return { status: 409, body: { error: 'Manual run was stopped before startup completed.' } };
            }

            if (!getGlobalBrowser()) {
                sysLog(`[MANUAL-RUN] Launching Chromium browser for client ${applywizz_id}...`);
                if (!await ensureBrowserOpen(manualRunId)) {
                    return { status: 409, body: { error: 'Manual run was stopped before startup completed.' } };
                }
            }

            if (!pollLifecycle.isCurrent(manualRunId)) {
                return { status: 409, body: { error: 'Manual run was stopped before startup completed.' } };
            }
            if (!getCooldownTimer()) startCooldownEngine();
            checkQueue();

            return { status: 200, body: {
                success: true,
                applywizz_id,
                count: acceptedNewJobs + markedQueuedJobs,
                message: `Successfully loaded or enabled ${acceptedNewJobs + markedQueuedJobs} jobs for ${applywizz_id}!`
            } };
        } catch (err) {
            sysLog(`ERROR in /api/run-client: ${err.message}`);
            return { status: 500, body: { error: INTERNAL_ERROR } };
        }
    };

    const triggerRunAction = async body => {
        try {
            if (getJobQueue().length > 0 || getMasterBacklog().length > 0) {
                return { status: 400, body: { error: 'A job run is already currently active.' } };
            }
            const isFresh = body && body.mode === 'fresh';
            sysLog(`Manual trigger activated via Dashboard. Mode: ${isFresh ? 'FRESH' : 'RESUME'}`);

            // Fire and forget so we don't hold the HTTP request open for hours
            startJobRun(isFresh).catch(err => sysLog(`MANUAL RUN ERROR: ${err.message}`));

            return { status: 200, body: { message: 'Automation started successfully.' } };
        } catch (e) {
            return { status: 500, body: { error: INTERNAL_ERROR } };
        }
    };

    async function upsertTable(tableName, dataObj) {
        if (!dataObj || Object.keys(dataObj).length === 0) return;
        const keys = Object.keys(dataObj);
        const values = Object.values(dataObj);

        const cols = keys.map(k => `"${k}"`).join(', ');
        const vals = keys.map((_, i) => '$' + (i + 1)).join(', ');

        const updates = keys.filter(k => k !== 'id')
            .map(k => `"${k}" = EXCLUDED."${k}"`)
            .join(', ');

        const query = `
            INSERT INTO ${tableName} (${cols})
            VALUES (${vals})
            ON CONFLICT (id) DO UPDATE SET ${updates}
        `;
        await queryDB(query, values);
    }

    function resolveSyncApiUrls() {
        const activeUrl = (activeClientsApiUrl ?? process.env.ACTIVE_CLIENTS_API_URL ?? '').trim();
        const detailsUrl = (clientDetailsApiUrl ?? process.env.CLIENT_DETAILS_API_URL ?? '').trim();
        if (!activeUrl) {
            throw new Error('ACTIVE_CLIENTS_API_URL is required for client sync');
        }
        if (!detailsUrl) {
            throw new Error('CLIENT_DETAILS_API_URL is required for client sync');
        }
        return { activeUrl, detailsUrl };
    }

    async function syncClientsTask() {
        const { activeUrl, detailsUrl } = resolveSyncApiUrls();
        sysLog('Starting Client Sync Process...');
        try {
            const res1 = await fetchImpl(activeUrl);
            const data1 = await res1.json();
            const activeIds = data1.applywizz_ids || [];

            if (activeIds.length === 0) {
                sysLog('No active clients found in API.');
                return;
            }

            const dbRes = await queryDB("SELECT applywizz_id FROM clients_additional_info WHERE applywizz_id IS NOT NULL");
            let toDelete = dbRes.map(row => row.applywizz_id);

            const batchSize = 5;
            for (let i = 0; i < activeIds.length; i += batchSize) {
                const batch = activeIds.slice(i, i + batchSize);
                await Promise.all(batch.map(async (id) => {
                    try {
                        const targetUrl = new URL(detailsUrl);
                        targetUrl.searchParams.set('applywizz_id', id);
                        const r = await fetchImpl(targetUrl.toString());
                        const data2 = await r.json();

                        if (data2.client) {
                            const mappedClient = mapClientKeys(data2.client);
                            await upsertTable('clients_additional_info', mappedClient);
                        }
                        if (data2.additional_information) {
                            const mappedProfile = mapProfileKeys(data2.additional_information);
                            await upsertTable('client_profiles', mappedProfile);
                        }

                        toDelete = toDelete.filter(existing => existing !== id);
                    } catch (err) {
                        sysLog(`Failed to sync client ${id}: ${err.message}`);
                    }
                }));
                await new Promise(resolve => setTimeout(resolve, 500));
            }

            if (toDelete.length > 0) {
                sysLog(`Removing ${toDelete.length} inactive clients from DB.`);
                const placeholders = toDelete.map((_, i) => `$${i + 1}`).join(',');

                // Delete safely catching errors in case of FK constraints
                await queryDB(`DELETE FROM clients_additional_info WHERE applywizz_id IN (${placeholders})`, toDelete).catch(e => sysLog("Delete CAI Error: " + e.message));
                await queryDB(`DELETE FROM client_profiles WHERE applywizz_id IN (${placeholders})`, toDelete).catch(e => sysLog("Delete CP Error: " + e.message));
            }

            sysLog('Client Sync Process Complete!');
        } catch (e) {
            sysLog(`SYNC ERROR: ${e.message}`);
        }
    }

    const syncClientsAction = async () => {
        try {
            resolveSyncApiUrls();
        } catch (err) {
            return { status: 500, body: { error: INTERNAL_ERROR } };
        }
        sysLog('Client Sync activated via Dashboard.');
        syncClientsTask().catch(err => sysLog(`SYNC RUN ERROR: ${err.message}`));
        return { status: 200, body: { message: 'Sync started successfully.' } };
    };

    // --- SCRAPED JOBS ARCHIVER ---
    const archiveSummaryAction = async () => {
        try {
            const olderCountRes = await queryDB(`
                SELECT COUNT(*) as count 
                FROM dice_scraped_jobs 
                WHERE scraped_at < NOW() - INTERVAL '24 hours'
            `);
            const totalScrapedRes = await queryDB(`SELECT COUNT(*) as count FROM dice_scraped_jobs`);
            const totalArchivedRes = await queryDB(`SELECT COUNT(*) as count FROM dice_archived_jobs`);

            return { status: 200, body: {
                countOlderThan24h: parseInt(olderCountRes[0]?.count || 0, 10),
                totalScraped: parseInt(totalScrapedRes[0]?.count || 0, 10),
                totalArchived: parseInt(totalArchivedRes[0]?.count || 0, 10),
                isArchiving: getIsArchivingInProgress()
            } };
        } catch (err) {
            return { status: 500, body: { error: INTERNAL_ERROR } };
        }
    };

    const archiveScrapedJobsAction = async () => {
        if (getIsArchivingInProgress()) {
            return { status: 409, body: { error: 'Job archiving is already in progress.' } };
        }

        setIsArchivingInProgress(true);
        const startTime = Date.now();
        const cutoffDate = new Date(Date.now() - 24 * 60 * 60 * 1000);

        sysLog(`[ARCHIVE] Archive process initiated for scraped jobs older than ${cutoffDate.toISOString()}...`);

        try {
            let totalMoved = 0;
            let batchIndex = 0;
            const batchSize = 5000;

            // Collect URLs currently queued in RAM to ensure in-flight jobs are never touched
            const activeUrls = [
                ...getJobQueue().map(j => j.url),
                ...getMasterBacklog().map(j => j.url)
            ].filter(Boolean);

            while (true) {
                batchIndex++;
                let querySql = `
                    WITH to_archive AS (
                        SELECT id
                        FROM dice_scraped_jobs
                        WHERE scraped_at < $1
                `;
                const params = [cutoffDate];

                if (activeUrls.length > 0) {
                    querySql += ` AND url != ALL($2) `;
                    params.push(activeUrls);
                }

                querySql += `
                        LIMIT ${batchSize}
                    ),
                    inserted AS (
                        INSERT INTO dice_archived_jobs (
                            id, url, title, company, applywizz_id, company_email, scraped_at, preflight_status, archived_at
                        )
                        SELECT s.id, s.url, s.title, s.company, s.applywizz_id, s.company_email, s.scraped_at, s.preflight_status, NOW()
                        FROM dice_scraped_jobs s
                        JOIN to_archive a ON s.id = a.id
                        ON CONFLICT (id) DO UPDATE SET
                            archived_at = EXCLUDED.archived_at
                        RETURNING id
                    )
                    DELETE FROM dice_scraped_jobs
                    WHERE id IN (SELECT id FROM inserted)
                    RETURNING id;
                `;

                const movedRows = await queryDB(querySql, params);
                const countInBatch = movedRows.length;
                totalMoved += countInBatch;

                if (countInBatch > 0) {
                    sysLog(`[ARCHIVE] Batch #${batchIndex}: Transferred and deleted ${countInBatch} jobs (Cumulative: ${totalMoved}).`);
                }

                if (countInBatch < batchSize) {
                    break;
                }
            }

            const durationSeconds = ((Date.now() - startTime) / 1000).toFixed(1);
            sysLog(`[ARCHIVE] Completed! Successfully archived ${totalMoved} jobs in ${durationSeconds}s.`);

            return { status: 200, body: {
                success: true,
                archived_count: totalMoved,
                duration_seconds: durationSeconds,
                message: `Successfully moved ${totalMoved} jobs from dice_scraped_jobs to dice_archived_jobs.`
            } };
        } catch (err) {
            sysLog(`[ARCHIVE] Error during archive process: ${err.message}`);
            return { status: 500, body: { error: INTERNAL_ERROR } };
        } finally {
            setIsArchivingInProgress(false);
        }
    };

    return {
        purgeQueue: purgeQueueAction,
        purgeClient: purgeClientAction,
        listBlacklistedClients: listBlacklistedClientsAction,
        blacklistClient: blacklistClientAction,
        restoreClient: restoreClientAction,
        saveClientCredentials: saveClientCredentialsAction,
        resetClientCredentials: resetClientCredentialsAction,
        runClient: runClientAction,
        triggerRun: triggerRunAction,
        syncClients: syncClientsAction,
        archiveSummary: archiveSummaryAction,
        archiveScrapedJobs: archiveScrapedJobsAction,
        purgeQueueAction,
        purgeClientAction,
        listBlacklistedClientsAction,
        blacklistClientAction,
        restoreClientAction,
        saveClientCredentialsAction,
        resetClientCredentialsAction,
        runClientAction,
        triggerRunAction,
        syncClientsAction,
        archiveSummaryAction,
        archiveScrapedJobsAction
    };
}

module.exports = {
    createControlActions,
    parseArrayIfNeeded,
    mapClientKeys,
    mapProfileKeys
};

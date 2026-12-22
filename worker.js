require('dotenv').config();
const { chromium } = require('playwright');
const { S3Client, PutObjectCommand, GetObjectCommand } = require('@aws-sdk/client-s3');
const cron = require('node-cron');
const fs = require('fs');
const path = require('path');
const { buildExistingJobKeys, filterUnqueuedJobs } = require('./src/automation/queueHelpers');
const { sendGraphMail, formatStartMail, formatStopReportMail, claimActiveRunId, STOP_REPORT_BREAKDOWN_SQL } = require('./src/integrations/graphMail');
const zohoMailReader = require('./src/integrations/zohoMailReader');
const { createZohoClient } = require('./src/integrations/zohoMail');
const { createDiceRunner } = require('./src/automation/diceRunner');
const { createLoginHandler, createAuthMiddleware } = require('./src/http/dashboardAuth');
const { createJobQueueState } = require('./src/automation/jobQueue');
const { createApplicationsRouter } = require('./src/http/routes/applications');
const { createAnalyticsRouter } = require('./src/http/routes/analytics');
const { createMonitoringRouter } = require('./src/http/routes/monitoring');
const { createControlsRouter } = require('./src/http/routes/controls');
const { createControlActions } = require('./src/http/controlActions');
const { createApp } = require('./src/http/app');
const { getTargetCycleDate, isWithinOperatingHours } = require('./src/automation/schedule');
const { buildFreshJobsQuery } = require('./src/automation/jobSource');
const { createPollLifecycle } = require('./src/automation/pollLifecycle');
const { runHardCutoff, shouldRunHardCutoff } = require('./src/automation/hardCutoff');
const { completeScheduledMerge } = require('./src/automation/scheduledMergeHandoff');
const { createSerialOperation, createSingleFlight } = require('./src/automation/lifecycleCoordination');
const { createDbPool } = require('./src/db/pool');
const { createSchemaInitializer } = require('./src/db/schema');
const { redactSecrets } = require('./src/security/redactSecrets');

// --- DATABASE SETUP (CONNECTION POOL) ---
const { pool, queryDB } = createDbPool({
    connectionString: process.env.DATABASE_URL,
    max: parseInt(process.env.DB_POOL_MAX, 10) || 15
});

// --- IN-MEMORY BATCH LOGGING ---
let logBuffer = [];
let isFlushingLogs = false;
const LOG_FLUSH_INTERVAL_MS = 5000;
const LOG_BUFFER_MAX_THRESHOLD = 50;
const LOG_BATCH_CHUNK_SIZE = 100;

async function flushLogs() {
    if (!pool || logBuffer.length === 0 || isFlushingLogs) return;
    isFlushingLogs = true;

    try {
        while (logBuffer.length > 0) {
            const batch = logBuffer.splice(0, LOG_BATCH_CHUNK_SIZE);
            if (batch.length === 0) break;

            const values = [];
            const flatParams = [];
            let pIdx = 1;

            for (const item of batch) {
                values.push(`($${pIdx++}, $${pIdx++})`);
                flatParams.push(item.applywizz_id, item.message);
            }

            const queryText = `INSERT INTO dicev2_logs (applywizz_id, message) VALUES ${values.join(', ')}`;
            await queryDB(queryText, flatParams);
        }
    } catch (err) {
        console.error('[LOG FLUSH ERROR] Failed to flush batch logs to DB:', redactSecrets(err.message));
    } finally {
        isFlushingLogs = false;
    }
}

// Periodic log flush timer (every 5 seconds)
const logFlushTimer = setInterval(flushLogs, LOG_FLUSH_INTERVAL_MS);

// --- AWS S3 SETUP ---
let s3;
if (process.env.AWS_REGION && process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY) {
    s3 = new S3Client({
        region: process.env.AWS_REGION,
        credentials: {
            accessKeyId: process.env.AWS_ACCESS_KEY_ID,
            secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
        }
    });
}

// --- FILE PATHS (Local overrides/temps) ---
const sessionsDir = path.join(__dirname, 'sessions');
if (!fs.existsSync(sessionsDir)) {
    fs.mkdirSync(sessionsDir, { recursive: true });
}

// --- STATE & QUEUE MANAGEMENT ---
let masterBacklog = [];
let jobQueue = [];
let activeUsers = new Set();
let activeWorkers = 0;
const MAX_WORKERS = 10;
let globalBrowser = null;
let jobsProcessedSinceRestart = 0;
let isBrowserRestarting = false;
let isBrowserIdleClosed = false;
const BROWSER_RESTART_LIMIT = 50;
let cooldownTimer = null;
let consecutiveEmptyPolls = 0;
let fatalLoginClients = new Set();
let isRunActive = false;
let isArchivingInProgress = false;
let currentRunId = null;
const serializeBacklogSync = createSerialOperation();
const serializeLiveQueueSync = createSerialOperation();
const singleFlightDailyRun = createSingleFlight();
const pollLifecycle = createPollLifecycle({
    onPoll: pollAndIngestNewJobs,
    onScopeWidened: () => { consecutiveEmptyPolls = 0; }
});

function getOrCreateDailyRun(targetDate = getTargetCycleDate()) {
    const runId = `RUN-${targetDate}`;
    return singleFlightDailyRun(runId, () => initializeDailyRun(targetDate, runId));
}

async function initializeDailyRun(targetDate, runId) {
    try {
        const existing = await queryDB('SELECT * FROM dicev2_runs WHERE run_id = $1', [runId]);
        if (existing.length > 0) {
            currentRunId = runId;
            sysLog(`[RUN] Attached to active run session: ${runId}`);
            return existing[0];
        }
        const parts = targetDate.split('-');
        const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
        const formattedDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }).format(d);
        const runName = `Run: ${formattedDate} (5 PM – 2 AM)`;
        await queryDB(`
            INSERT INTO dicev2_runs (run_id, name, run_type, status, target_date, started_at)
            VALUES ($1, $2, 'scheduled', 'running', $3, CURRENT_TIMESTAMP)
            ON CONFLICT (run_id) DO UPDATE SET status = 'running'
        `, [runId, runName, targetDate]);
        currentRunId = runId;
        sysLog(`[RUN] Registered new daily run session: ${runId} ("${runName}")`);

        try {
            const activeRes = await queryDB("SELECT COUNT(DISTINCT applywizz_id) as count FROM clients_additional_info WHERE applywizz_id IS NOT NULL AND applywizz_id NOT IN (SELECT applywizz_id FROM dicev2_blacklisted_clients)");
            const activeCount = parseInt(activeRes[0]?.count || 0, 10);
            const startMail = formatStartMail({ activeClientsCount: activeCount, runId });
            const mailRes = await sendGraphMail(startMail);
            if (mailRes.sent) {
                sysLog(`[MAIL] Start notification sent (${activeCount} active clients).`);
            } else {
                sysLog(`[MAIL] Start notification skipped/failed: ${mailRes.reason}`);
            }
        } catch (mailErr) {
            sysLog(`[MAIL] Start notification error: ${mailErr.message}`);
        }

        return { run_id: runId, name: runName, status: 'running' };
    } catch (e) {
        sysLog(`Error in getOrCreateDailyRun: ${e.message}`);
        currentRunId = runId;
        return { run_id: runId };
    }
}

// --- LOGGING HELPERS ---
function sysLog(msg) {
    const text = redactSecrets(`[SYSTEM] ${msg}`);
    console.log(text);
    if (pool) {
        logBuffer.push({ applywizz_id: 'SYSTEM', message: text });
        if (logBuffer.length >= LOG_BUFFER_MAX_THRESHOLD) {
            flushLogs().catch(() => { });
        }
    }
}
function log(applywizz_id, msg) {
    const text = redactSecrets(`[${applywizz_id}] ${msg}`);
    console.log(text);
    if (pool) {
        logBuffer.push({ applywizz_id: applywizz_id || 'UNKNOWN', message: text });
        if (logBuffer.length >= LOG_BUFFER_MAX_THRESHOLD) {
            flushLogs().catch(() => { });
        }
    }
}

function printDashboard() {
    console.log(`\n--- ACTIVE WORKERS (${activeWorkers}/${MAX_WORKERS}) ---`);
    if (activeUsers.size > 0) {
        console.log(`Currently processing: [${Array.from(activeUsers).join('], [')}]`);
    } else {
        console.log(`Currently processing: None`);
    }
    const pendingCount = jobQueue.filter(j => j.status === 'PENDING').length;
    const cooldownCount = jobQueue.filter(j => j.status === 'COOLDOWN').length;
    console.log(`Dashboard -> PENDING: ${pendingCount} | COOLDOWN: ${cooldownCount}`);
    console.log(`Master Backlog remaining: ${masterBacklog.length}`);
    console.log(`----------------------------\n`);
}

// --- DB SYNC HELPERS ---
async function syncLiveQueue() {
    return serializeLiveQueueSync(async () => {
        try {
            if (jobQueue.length === 0) {
                await queryDB('TRUNCATE TABLE dicev2_live_queue');
                return;
            }
            const values = [];
            const flatParams = [];
            let counter = 1;
            for (const j of jobQueue) {
                values.push(`($${counter++}, $${counter++}, $${counter++}, $${counter++})`);
                flatParams.push(j.applywizz_id, j.url, j.status, j.cooldown_until);
            }
            await queryDB('TRUNCATE TABLE dicev2_live_queue');
            await queryDB(`INSERT INTO dicev2_live_queue (applywizz_id, url, status, cooldown_until) VALUES ${values.join(',')}`, flatParams);
        } catch (err) {
            sysLog(`Warning: Failed to sync live queue to DB (${err.message}). Continuing.`);
        }
    });
}

async function syncMasterBacklog() {
    return serializeBacklogSync(async () => {
        try {
            await queryDB('TRUNCATE TABLE dicev2_master_backlog');
            if (masterBacklog.length === 0) return;

            const chunkSize = 500;
            for (let i = 0; i < masterBacklog.length; i += chunkSize) {
                const chunk = masterBacklog.slice(i, i + chunkSize);
                const values = [];
                const flatParams = [];
                let counter = 1;
                for (const j of chunk) {
                    values.push(`($${counter++}, $${counter++}, $${counter++})`);
                    flatParams.push(j.applywizz_id, j.email_id, j.url);
                }
                await queryDB(`INSERT INTO dicev2_master_backlog (applywizz_id, email_id, url) VALUES ${values.join(',')}`, flatParams);
            }
        } catch (err) {
            sysLog(`Warning: Failed to sync master backlog to DB (${err.message}). Continuing.`);
        }
    });
}

async function updateJobStatus(job, newStatus) {
    const queueState = createJobQueueState({ live: jobQueue, backlog: masterBacklog });
    queueState.setJobStatus(job.id, newStatus);
    jobQueue = queueState.snapshot().live;
    await syncLiveQueue();
}

// --- ZOHO LOGIC ---
const {
    precheckZohoConnections,
    launchBackgroundZohoPolling
} = createZohoClient({
    fetchImpl: fetch,
    log,
    sysLog,
    zohoMailReader,
    isWithinOperatingHours,
    isRunActive: () => isRunActive,
    queryDB
});

// --- QUEUE MANAGER ---

let isCheckQueueRunning = false;
let hasPendingCheckQueue = false;

async function checkQueue() {
    if (isCheckQueueRunning) {
        hasPendingCheckQueue = true;
        return;
    }
    isCheckQueueRunning = true;
    try {
        do {
            hasPendingCheckQueue = false;
            await runCheckQueuePass();
        } while (hasPendingCheckQueue);
    } finally {
        isCheckQueueRunning = false;
    }
}

async function runCheckQueuePass() {
    if (!isWithinOperatingHours()) {
        if (isRunActive || activeWorkers > 0 || jobQueue.length > 0) {
            sysLog('[QUEUE-GATE] Current time/day is outside active operating schedule. Enforcing standby.');
            await terminateJobRun('Schedule Standby Gate');
        }
        return;
    }

    if (!isRunActive && activeWorkers === 0) return;

    if (isBrowserRestarting) {
        if (activeWorkers === 0) await performBrowserRestart();
        return;
    }

    if (jobsProcessedSinceRestart >= BROWSER_RESTART_LIMIT) {
        sysLog(`Reached ${BROWSER_RESTART_LIMIT} tabs. Pausing queue to safely restart Chromium and free RAM...`);
        isBrowserRestarting = true;
        if (activeWorkers === 0) await performBrowserRestart();
        return;
    }

    const queueState = createJobQueueState({
        live: jobQueue, backlog: masterBacklog, successCounts: clientSuccessCounts
    });
    const nextJob = queueState.nextDispatchable({
        activeUsers, activeWorkers, maxWorkers: MAX_WORKERS
    });
    ({ live: jobQueue, backlog: masterBacklog } = queueState.snapshot());
    if (!nextJob) return;

    // Ensure browser is launched if it was idle-closed
    const runId = pollLifecycle.currentRunId();
    if (!runId || !isRunActive) return;
    // Reserve the client before yielding so concurrent queue wakes cannot select the same job.
    activeUsers.add(nextJob.applywizz_id);
    activeWorkers++;
    const releaseReservation = () => {
        activeUsers.delete(nextJob.applywizz_id);
        activeWorkers--;
    };
    try {
        if (!globalBrowser && !await ensureBrowserOpen(runId)) {
            releaseReservation();
            return;
        }
    } catch (err) {
        releaseReservation();
        sysLog(`[QUEUE] Chromium launch failed: ${err.message}`);
        return;
    }
    // Launch can yield while this run is stopped or the operating window closes.
    if (!pollLifecycle.isCurrent(runId) || !isRunActive || !isWithinOperatingHours() ||
        !jobQueue.some(job => job.id === nextJob.id && job.status === 'PENDING')) {
        releaseReservation();
        return;
    }

    jobsProcessedSinceRestart++;
    printDashboard();

    runAutomation(nextJob).finally(() => { });
    checkQueue().catch(err => sysLog(`[QUEUE] Dispatch error: ${err.message}`));
}

function startCooldownEngine() {
    if (cooldownTimer) clearInterval(cooldownTimer);
    cooldownTimer = setInterval(async () => {
        if (!isWithinOperatingHours()) {
            clearInterval(cooldownTimer);
            cooldownTimer = null;
            return;
        }
        const queueState = createJobQueueState({ live: jobQueue });
        const expiredClients = queueState.expireCooldowns(Date.now());
        jobQueue = queueState.snapshot().live;
        for (const uid of expiredClients) {
            log(uid, `Cooldown finished! Job is now PENDING.`);
        }

        if (expiredClients.length > 0) {
            await syncLiveQueue();
            checkQueue().catch(err => sysLog(`[QUEUE] Dispatch error: ${err.message}`));
        }

        if (jobQueue.length === 0 && masterBacklog.length === 0 && activeWorkers === 0) {
            if (consecutiveEmptyPolls >= 2) {
                await terminateJobRun("No new scraped jobs discovered after 2 consecutive 30-minute background checks.");
            } else {
                if (globalBrowser && !isBrowserIdleClosed) {
                    isBrowserIdleClosed = true;
                    try {
                        await globalBrowser.close();
                    } catch (e) { }
                    globalBrowser = null;
                    sysLog(`[SYSTEM] Queues temporarily empty. Closed Chromium to save RAM while waiting for next 30-min background scraper check (Empty checks: ${consecutiveEmptyPolls}/2)...`);
                }
            }
        }
    }, 10000);
}

async function terminateJobRun(reason) {
    pollLifecycle.stop();
    if (cooldownTimer) {
        clearInterval(cooldownTimer);
        cooldownTimer = null;
    }

    isRunActive = false;
    consecutiveEmptyPolls = 0;
    sysLog(`${reason} Initiating Aggressive RAM Cleanup.`);

    if (globalBrowser) {
        await globalBrowser.close().catch(() => { });
        globalBrowser = null;
    }
    isBrowserIdleClosed = false;

    const runIdToFinalize = claimActiveRunId(() => currentRunId, () => { currentRunId = null; });
    if (runIdToFinalize) {
        try {
            const stats = await queryDB(`
                SELECT 
                    COUNT(*) FILTER (WHERE status = 'Completed') as completed,
                    COUNT(*) FILTER (WHERE status != 'Completed' AND COALESCE(reason, '') NOT ILIKE '%no_apply_button%' AND COALESCE(reason, '') NOT ILIKE '%no apply button%') as failed,
                    COUNT(*) FILTER (WHERE status != 'Completed' AND (COALESCE(reason, '') ILIKE '%no_apply_button%' OR COALESCE(reason, '') ILIKE '%no apply button%')) as preflight
                FROM dicev2_applied_jobs WHERE run_id = $1
            `, [runIdToFinalize]);
            await queryDB(`
                UPDATE dicev2_runs 
                SET status = 'completed', 
                    ended_at = CURRENT_TIMESTAMP,
                    total_completed = $2,
                    total_failed = $3
                WHERE run_id = $1
            `, [runIdToFinalize, parseInt(stats[0]?.completed || 0, 10), parseInt(stats[0]?.failed || 0, 10)]);
            sysLog(`[RUN] Finalized run session: ${runIdToFinalize} (${stats[0]?.completed} completed, ${stats[0]?.failed} failed)`);

            try {
                const clientBreakdown = await queryDB(STOP_REPORT_BREAKDOWN_SQL, [runIdToFinalize]);
                const clientsWithApplied = clientBreakdown.filter(r => r.completed_count >= 1).length;
                const totalApplications = parseInt(stats[0]?.completed || 0, 10);
                const preflightSkipped = parseInt(stats[0]?.preflight || 0, 10);
                const totalFailed = parseInt(stats[0]?.failed || 0, 10);
                const stopMail = formatStopReportMail({
                    runId: runIdToFinalize,
                    stopReason: reason,
                    clientsWithApplied,
                    totalApplications,
                    preflightSkipped,
                    totalFailed
                });
                const mailRes = await sendGraphMail(stopMail);
                if (mailRes.sent) {
                    sysLog(`[MAIL] Stop report sent (${clientsWithApplied} clients with 1+ applied, ${totalApplications} total applied).`);
                } else {
                    sysLog(`[MAIL] Stop report skipped/failed: ${mailRes.reason}`);
                }
            } catch (mailErr) {
                sysLog(`[MAIL] Stop report error: ${mailErr.message}`);
            }
        } catch (e) {
            sysLog(`[RUN] Error finalizing run session: ${e.message}`);
        }
    }

    activeUsers.clear();
    clientSuccessCounts = {};
    purgedClientsToday.clear();
    fatalLoginClients.clear();
    jobsProcessedSinceRestart = 0;
    isBrowserRestarting = false;

    await queryDB("DELETE FROM trigger_client WHERE status != 'purged'").catch(() => { });

    if (global.gc) {
        global.gc();
        sysLog("Forced V8 Garbage Collection complete.");
    } else {
        sysLog("Garbage Collection not exposed.");
    }

    sysLog("Chromium terminated and Memory flushed. Standing by for next Cron trigger...");
}

async function pollAndIngestNewJobs(clientId, runId, pollToken) {
    if (!pollLifecycle.isCurrentPoll(runId, pollToken) || !isRunActive || !isWithinOperatingHours()) return;
    try {
        sysLog('[POLLER] Running 30-minute background check for newly scraped jobs...');

        const freshJobsQuery = buildFreshJobsQuery(clientId);
        const freshJobs = await queryDB(freshJobsQuery.sql, freshJobsQuery.params);
        if (!pollLifecycle.isCurrentPoll(runId, pollToken)) return;

        const existingKeys = buildExistingJobKeys(jobQueue, masterBacklog);

        const todayCountsMap = await getTodayCompletedCountsMap();
        if (!pollLifecycle.continueIfCurrentPoll(runId, pollToken, () => {
            for (const [uid, count] of todayCountsMap.entries()) {
                clientSuccessCounts[uid] = Math.max(clientSuccessCounts[uid] || 0, count);
            }
        })) return;

        const eligibleRows = freshJobs.filter(row => {
            if (purgedClientsToday.has(row.applywizz_id)) return false;
            if (blacklistedClients.has(row.applywizz_id)) return false;
            if ((clientSuccessCounts[row.applywizz_id] || 0) >= 10) return false;
            if (fatalLoginClients.has(row.applywizz_id)) return false;
            return true;
        });
        const newJobs = filterUnqueuedJobs(eligibleRows, existingKeys);

        if (newJobs.length === 0) {
            sysLog('[POLLER] No new matching scraped jobs found during check.');
            if (pollLifecycle.isCurrentPoll(runId, pollToken) && jobQueue.length === 0 && masterBacklog.length === 0 && activeWorkers === 0) {
                consecutiveEmptyPolls++;
                sysLog(`[POLLER] Queues are empty. Consecutive empty checks: ${consecutiveEmptyPolls}/2.`);
                if (consecutiveEmptyPolls >= 2) {
                    if (!pollLifecycle.isCurrentPoll(runId, pollToken)) return;
                    await terminateJobRun("No new scraped jobs discovered after 2 consecutive 30-minute background checks.");
                }
            }
            return;
        }

        consecutiveEmptyPolls = 0;
        const uniqueNewClients = [...new Set(newJobs.map(j => j.applywizz_id))];
        sysLog(`[POLLER] Discovered ${newJobs.length} new scraped jobs across ${uniqueNewClients.length} clients.`);

        const clientsToPrecheck = newJobs.map(r => ({ email_id: r.email_id, applywizz_id: r.applywizz_id }));
        const precheckedClients = await precheckZohoConnections(clientsToPrecheck);
        if (!pollLifecycle.isCurrentPoll(runId, pollToken)) return;

        const queueState = createJobQueueState({
            live: jobQueue, backlog: masterBacklog, successCounts: clientSuccessCounts,
            fatalLoginClients, purgedClients: purgedClientsToday, blacklistedClients
        });
        const previousLiveCount = jobQueue.length;
        if (!pollLifecycle.continueIfCurrentPoll(runId, pollToken, () => {
            queueState.ingest(newJobs, {
                source: 'background', precheckedClients, credentials: clientCredentialsMap,
                defaultPassword: process.env.DICE_PASSWORD
            });
            ({ live: jobQueue, backlog: masterBacklog } = queueState.snapshot());
        })) return;
        const promotedCount = jobQueue.length - previousLiveCount;

        if (promotedCount > 0) {
            sysLog(`[POLLER] Promoted ${promotedCount} jobs directly to live queue for idle clients.`);
        }

        await syncMasterBacklog();
        if (!pollLifecycle.isCurrentPoll(runId, pollToken)) return;
        await syncLiveQueue();
        if (!pollLifecycle.isCurrentPoll(runId, pollToken)) return;
        await getOrCreateDailyRun();
        if (!pollLifecycle.isCurrentPoll(runId, pollToken)) return;

        if (jobQueue.some(j => j.status === 'PENDING')) {
            await ensureBrowserOpen(runId);
            if (!pollLifecycle.isCurrentPoll(runId, pollToken)) return;
            checkQueue().catch(err => sysLog(`[QUEUE] Dispatch error: ${err.message}`));
        }
    } catch (err) {
        sysLog(`[POLLER ERROR] Error during background backlog polling: ${err.message}`);
    }
}

// --- INITIALIZATION ---
let clientSuccessCounts = {};
const purgedClientsToday = new Set();
const blacklistedClients = new Set();
const clientCredentialsMap = new Map();

const initializeDatabase = createSchemaInitializer({
    queryDB,
    sysLog,
    blacklistedClients,
    clientCredentialsMap,
    purgedClientsToday
});

const { ensureBrowserOpen, performBrowserRestart, runAutomation } = createDiceRunner({
    chromium,
    queryDB,
    s3,
    PutObjectCommand,
    log,
    sysLog,
    launchBackgroundZohoPolling,
    getRunState: () => ({ isRunActive, currentRunId, globalBrowser }),
    getCurrentRunId: () => pollLifecycle.currentRunId(),
    setGlobalBrowser: browser => { globalBrowser = browser; },
    isCurrentRun: runId => pollLifecycle.isCurrent(runId),
    isWithinOperatingHours,
    setIsBrowserIdleClosed: val => { isBrowserIdleClosed = val; },
    setIsBrowserRestarting: val => { isBrowserRestarting = val; },
    setJobsProcessedSinceRestart: val => { jobsProcessedSinceRestart = val; },
    updateJobStatus,
    getQueues: () => ({ jobQueue, masterBacklog }),
    setQueues: ({ live, backlog }) => {
        jobQueue = live;
        masterBacklog = backlog;
    },
    clientCredentialsMap,
    getClientSuccessCounts: () => clientSuccessCounts,
    fatalLoginClients,
    activeUsers,
    decrementActiveWorkers: () => { activeWorkers--; },
    syncLiveQueue,
    syncMasterBacklog,
    printDashboard,
    checkQueue,
    sessionsDir,
    fs,
    path
});

async function getTodayClientCompletedCount(applywizz_id) {
    const res = await queryDB(`
        SELECT COUNT(*) as count 
        FROM dicev2_applied_jobs 
        WHERE applywizz_id = $1 
          AND status = 'Completed' 
          AND ((time AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata') - INTERVAL '17 hours')::date = 
              ((NOW() AT TIME ZONE 'Asia/Kolkata') - INTERVAL '17 hours')::date
    `, [applywizz_id]);
    return parseInt(res[0]?.count || 0, 10);
}

async function getTodayCompletedCountsMap() {
    const rows = await queryDB(`
        SELECT applywizz_id, COUNT(*) as count 
        FROM dicev2_applied_jobs 
        WHERE status = 'Completed' 
          AND ((time AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata') - INTERVAL '17 hours')::date = 
              ((NOW() AT TIME ZONE 'Asia/Kolkata') - INTERVAL '17 hours')::date
        GROUP BY applywizz_id
    `);
    const map = new Map();
    for (const r of rows) {
        map.set(r.applywizz_id, parseInt(r.count, 10));
    }
    return map;
}

async function startJobRun(isFresh = true) {
    if (!isWithinOperatingHours()) {
        sysLog('[RUN] Refusing to start job run: Current time/day is outside active operating schedule.');
        return;
    }

    const isAlreadyRunning = isRunActive || jobQueue.length > 0 || masterBacklog.length > 0;

    if (isAlreadyRunning) {
        const scheduledRunId = pollLifecycle.claimScheduled();
        sysLog('=== SCHEDULED CRON FIRED (MERGE MODE) ===');
        sysLog('Automation is currently active with early triggered clients. Merging remaining clients...');

        // Fetch remaining clients not yet triggered via trigger_client
        const rawJobs = await queryDB(`
            SELECT d.url, d.applywizz_id, d.title as job_name, d.company,
                   COALESCE(cred.selected_email, c.company_email) as email_id,
                   cred.dice_password as custom_password
            FROM dice_scraped_jobs d
            JOIN clients_additional_info c ON d.applywizz_id = c.applywizz_id
            LEFT JOIN dicev2_client_credentials cred ON d.applywizz_id = cred.applywizz_id
            WHERE d.applywizz_id NOT IN (SELECT applywizz_id FROM trigger_client)
              AND d.applywizz_id NOT IN (SELECT applywizz_id FROM dicev2_blacklisted_clients)
              AND d.scraped_at > NOW() - INTERVAL '24 hours'
              AND NOT EXISTS (
                  SELECT 1 FROM dicev2_applied_jobs a 
                  WHERE a.url = d.url AND a.applywizz_id = d.applywizz_id
              );
        `);

        if (rawJobs.length === 0) {
            sysLog('[MERGE] No remaining clients or fresh jobs to merge. Continuing with current active queues.');
            await completeScheduledMerge({
                runId: scheduledRunId, lifecycle: pollLifecycle,
                persistBacklog: syncMasterBacklog, persistLiveQueue: syncLiveQueue,
                ensureDailyRun: getOrCreateDailyRun, ensureBrowserOpen,
                hasPendingJobs: () => jobQueue.some(job => job.status === 'PENDING'),
                dispatch: checkQueue
            });
            return;
        }

        // Deduplicate against active memory per (applywizz_id, url)
        const existingKeys = buildExistingJobKeys(jobQueue, masterBacklog);
        const newJobs = filterUnqueuedJobs(rawJobs, existingKeys);

        if (newJobs.length === 0) {
            sysLog('[MERGE] All remaining jobs are already in memory. Continuing.');
            await completeScheduledMerge({
                runId: scheduledRunId, lifecycle: pollLifecycle,
                persistBacklog: syncMasterBacklog, persistLiveQueue: syncLiveQueue,
                ensureDailyRun: getOrCreateDailyRun, ensureBrowserOpen,
                hasPendingJobs: () => jobQueue.some(job => job.status === 'PENDING'),
                dispatch: checkQueue
            });
            return;
        }

        const clientsToPrecheck = newJobs.map(r => ({ email_id: r.email_id, applywizz_id: r.applywizz_id }));
        const precheckedClients = await precheckZohoConnections(clientsToPrecheck);
        let todayCountsMap;
        try {
            todayCountsMap = await getTodayCompletedCountsMap();
        } catch (err) {
            sysLog(`[MERGE] Aborting merge due to cap query error: ${err.message}`);
            return;
        }
        for (const [uid, count] of todayCountsMap.entries()) {
            clientSuccessCounts[uid] = Math.max(clientSuccessCounts[uid] || 0, count);
        }

        const queueState = createJobQueueState({ live: jobQueue, backlog: masterBacklog });
        queueState.ingest(newJobs, {
            source: 'merge', todayCounts: todayCountsMap, precheckedClients,
            credentials: clientCredentialsMap, defaultPassword: process.env.DICE_PASSWORD
        });
        ({ live: jobQueue, backlog: masterBacklog } = queueState.snapshot());

        await syncMasterBacklog();
        await syncLiveQueue();
        await getOrCreateDailyRun();

        if (!pollLifecycle.isCurrent(scheduledRunId) || !isRunActive || !isWithinOperatingHours()) return;
        if (!globalBrowser) {
            sysLog('[MERGE] Launching Chromium browser for merged clients...');
            if (!await ensureBrowserOpen(scheduledRunId)) return;
        }

        if (!pollLifecycle.isCurrent(scheduledRunId) || !isRunActive || !isWithinOperatingHours()) return;
        checkQueue().catch(err => sysLog(`[QUEUE] Dispatch error: ${err.message}`));
        sysLog(`[MERGE] Merged ${newJobs.length} fresh jobs for remaining clients. Active queue size: ${jobQueue.length}, Backlog: ${masterBacklog.length}`);
        return;
    }

    sysLog('=== STARTING SCHEDULED JOB RUN (FRESH MODE) ===');
    const scheduledRunId = pollLifecycle.claimScheduled();
    isRunActive = true;
    consecutiveEmptyPolls = 0;
    fatalLoginClients.clear();
    isBrowserIdleClosed = false;

    // Start 30-minute background backlog scraper poller
    sysLog('Started 30-minute background backlog scraper poller.');

    if (!process.env.DATABASE_URL) {
        sysLog('CRITICAL ERROR: DATABASE_URL not set in .env');
        return;
    }

    await initializeDatabase();
    await getOrCreateDailyRun();
    await queryDB('TRUNCATE TABLE dicev2_live_queue, dicev2_master_backlog');

    // 1. Fetch valid jobs < 24 hours old
    const rawJobs = await queryDB(`
        SELECT d.url, d.applywizz_id, d.title as job_name, d.company,
               COALESCE(cred.selected_email, c.company_email) as email_id,
               cred.dice_password as custom_password
        FROM dice_scraped_jobs d
        JOIN clients_additional_info c ON d.applywizz_id = c.applywizz_id
        LEFT JOIN dicev2_client_credentials cred ON d.applywizz_id = cred.applywizz_id
        WHERE d.scraped_at > NOW() - INTERVAL '24 hours'
          AND d.applywizz_id NOT IN (SELECT applywizz_id FROM dicev2_blacklisted_clients)
          AND NOT EXISTS (
              SELECT 1 FROM dicev2_applied_jobs a 
              WHERE a.url = d.url AND a.applywizz_id = d.applywizz_id
          );
    `);

    if (rawJobs.length === 0) {
        sysLog('No valid fresh jobs found in DB initially. Standing by with 30-minute background scraper poller active.');
        startCooldownEngine();
        return;
    }

    sysLog(`Fetched ${rawJobs.length} fresh jobs from DB.`);

    // 2. Zoho Precheck
    const clientsToPrecheck = rawJobs.map(r => ({ email_id: r.email_id, applywizz_id: r.applywizz_id }));
    const precheckedClients = await precheckZohoConnections(clientsToPrecheck);

    // Batch query today completed counts for all clients in 1 single query
    let todayCountsMap;
    try {
        todayCountsMap = await getTodayCompletedCountsMap();
    } catch (err) {
        sysLog(`[RUN] Aborting scheduled run due to cap query error: ${err.message}`);
        pollLifecycle.stop();
        isRunActive = false;
        return;
    }
    for (const [uid, count] of todayCountsMap.entries()) {
        clientSuccessCounts[uid] = Math.max(clientSuccessCounts[uid] || 0, count);
    }
    sysLog(`Fetched today completed counts for ${todayCountsMap.size} clients in 1 batch query.`);

    const queueState = createJobQueueState({ live: jobQueue, backlog: masterBacklog });
    queueState.ingest(rawJobs, {
        source: 'fresh', todayCounts: todayCountsMap, precheckedClients,
        credentials: clientCredentialsMap, defaultPassword: process.env.DICE_PASSWORD
    });
    ({ live: jobQueue, backlog: masterBacklog } = queueState.snapshot());

    await syncMasterBacklog();
    await syncLiveQueue();
    startCooldownEngine();

    sysLog('Launching global Chromium browser...');
    if (!await ensureBrowserOpen(scheduledRunId)) return;
    if (!pollLifecycle.isCurrent(scheduledRunId) || !isRunActive || !isWithinOperatingHours()) return;

    sysLog('Starting Queue Manager...');
    checkQueue().catch(err => sysLog(`[QUEUE] Dispatch error: ${err.message}`));
}

// --- EXPRESS DASHBOARD SERVER ---
const controlActions = createControlActions({
    queryDB,
    sysLog,
    blacklistedClients,
    purgedClientsToday,
    clientCredentialsMap,
    fatalLoginClients,
    getClientSuccessCounts: () => clientSuccessCounts,
    sessionsDir,
    fs,
    path,
    defaultPassword: process.env.DICE_PASSWORD,
    getJobQueue: () => jobQueue,
    setJobQueue: val => { jobQueue = val; },
    getMasterBacklog: () => masterBacklog,
    setMasterBacklog: val => { masterBacklog = val; },
    setIsRunActive: val => { isRunActive = val; },
    setIsBrowserIdleClosed: val => { isBrowserIdleClosed = val; },
    setConsecutiveEmptyPolls: val => { consecutiveEmptyPolls = val; },
    getIsArchivingInProgress: () => isArchivingInProgress,
    setIsArchivingInProgress: val => { isArchivingInProgress = val; },
    getGlobalBrowser: () => globalBrowser,
    getCooldownTimer: () => cooldownTimer,
    syncLiveQueue,
    syncMasterBacklog,
    getOrCreateDailyRun,
    precheckZohoConnections,
    getTodayClientCompletedCount,
    ensureBrowserOpen,
    startCooldownEngine,
    checkQueue,
    startJobRun,
    pollLifecycle
});

const runClientAction = async body => {
    return controlActions.runClient(body, {
        createIntakeQueueState: () => createJobQueueState({ live: jobQueue, backlog: masterBacklog, successCounts: clientSuccessCounts })
    });
};

const triggerRunAction = async body => {
    return controlActions.triggerRun(body);
};

const controlsRouter = createControlsRouter({
    actions: {
        ...controlActions,
        runClient: runClientAction,
        triggerRun: triggerRunAction
    }
});

const allowedOrigins = (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map(origin => origin.trim())
    .filter(Boolean);

const app = createApp({
    loginHandler: createLoginHandler(),
    requireAuth: createAuthMiddleware(),
    allowedOrigins,
    applicationsRouter: createApplicationsRouter({ queryDB }),
    analyticsRouter: createAnalyticsRouter({ queryDB }),
    monitoringRouter: createMonitoringRouter({
        queryDB,
        flushLogs,
        loadScreenshot: async (screenshot) => {
            const s3Prefix = `https://${process.env.AWS_BUCKET_NAME}.s3.${process.env.AWS_REGION}.amazonaws.com/`;
            let key = screenshot;
            if (key.startsWith(s3Prefix)) key = decodeURI(key.slice(s3Prefix.length));
            if (!s3 || !process.env.AWS_BUCKET_NAME) return { status: 500, body: 'S3 client not configured' };
            const result = await s3.send(new GetObjectCommand({ Bucket: process.env.AWS_BUCKET_NAME, Key: key }));
            return { contentType: result.ContentType || 'image/png', contentLength: result.ContentLength, body: result.Body };
        }
    }),
    controlsRouter,
    publicDir: path.join(__dirname, 'public')
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, '0.0.0.0', () => {
    console.log(`[SYSTEM] Dashboard server running on port ${PORT}`);
});

// --- SERVER ENTRY POINT ---
initializeDatabase().catch(e => console.error("DB Init Error:", redactSecrets(e.message)));

// Schedule Daily Hard Stop at 2:00 AM IST (Asia/Kolkata)
cron.schedule('0 2 * * *', async () => {
    if (!shouldRunHardCutoff({ isRunActive, currentRunId, globalBrowser, jobQueue, masterBacklog })) {
        return;
    }
    sysLog('=== DAILY HARD CUTOFF: 2:00 AM IST REACHED ===');
    sysLog('Terminating active automation, closing browser, and clearing queues for the night.');
    const queueState = createJobQueueState({ live: jobQueue, backlog: masterBacklog });
    queueState.clear();
    ({ live: jobQueue, backlog: masterBacklog } = queueState.snapshot());
    await runHardCutoff({
        stopRun: () => terminateJobRun('Daily 2:00 AM IST Hard Stop.'),
        persistLiveQueue: syncLiveQueue,
        persistBacklog: syncMasterBacklog,
        flushLogs
    });
}, {
    timezone: 'Asia/Kolkata'
});
sysLog('Scheduled Daily Hard Stop at 2:00 AM IST.');

// --- GRACEFUL PROCESS SHUTDOWN ---
let isShuttingDown = false;
async function gracefulShutdown(signal) {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log(`\n[SYSTEM] Received ${signal}. Starting graceful shutdown...`);

    if (logFlushTimer) clearInterval(logFlushTimer);

    try {
        console.log('[SYSTEM] Flushing buffered logs to database...');
        await flushLogs();
        console.log('[SYSTEM] Buffered logs successfully flushed.');
    } catch (err) {
        console.error('[SYSTEM] Error flushing logs on shutdown:', redactSecrets(err.message));
    }

    if (globalBrowser) {
        try {
            console.log('[SYSTEM] Closing browser...');
            await globalBrowser.close();
        } catch (_) { }
    }

    if (pool) {
        try {
            console.log('[SYSTEM] Draining database connection pool...');
            await pool.end();
            console.log('[SYSTEM] Database connection pool closed cleanly.');
        } catch (err) {
            console.error('[SYSTEM] Error closing database pool:', redactSecrets(err.message));
        }
    }

    process.exit(0);
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

if (process.env.CRON_SCHEDULE) {
    sysLog(`Starting Railway Node-Cron Scheduler: ${process.env.CRON_SCHEDULE}`);
    cron.schedule(process.env.CRON_SCHEDULE, () => {
        startJobRun(true).catch(err => sysLog(`CRON ERROR: ${err.message}`));
    });

    // Auto-resume today's run if container restarted within 4 hours after scheduled cron time
    setTimeout(() => {
        try {
            const parts = process.env.CRON_SCHEDULE.trim().split(/\s+/);
            if (parts.length >= 2) {
                const cronMinute = parseInt(parts[0], 10);
                const cronHour = parseInt(parts[1], 10);
                const now = new Date();
                const nowMinutes = now.getUTCHours() * 60 + now.getUTCMinutes();
                const cronMinutes = cronHour * 60 + cronMinute;

                if (nowMinutes >= cronMinutes && nowMinutes <= (cronMinutes + 240) && !isRunActive && isWithinOperatingHours()) {
                    sysLog(`[BOOT] Server restarted within scheduled run window (${cronHour}:${cronMinute} UTC). Auto-starting today's run...`);
                    startJobRun(true).catch(err => sysLog(`AUTO-START ERROR: ${err.message}`));
                }
            }
        } catch (e) {
            sysLog(`Auto-start check notice: ${e.message}`);
        }
    }, 5000);
} else {
    sysLog('No CRON_SCHEDULE provided. Running immediately for testing.');
    startJobRun(true).catch(err => sysLog(`RUN ERROR: ${err.message}`));
}

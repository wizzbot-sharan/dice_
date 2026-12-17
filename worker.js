require('dotenv').config();
const { chromium } = require('playwright');
const { S3Client, PutObjectCommand, GetObjectCommand } = require('@aws-sdk/client-s3');
const cron = require('node-cron');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');
const { buildExistingJobKeys, filterUnqueuedJobs } = require('./src/automation/queueHelpers');
const { sendGraphMail, formatStartMail, formatStopReportMail, claimActiveRunId, STOP_REPORT_BREAKDOWN_SQL } = require('./src/integrations/graphMail');
const zohoMailReader = require('./src/integrations/zohoMailReader');
const { createZohoClient } = require('./src/integrations/zohoMail');
const { shouldCaptureFailureArtifacts, buildFailureS3Keys, formatFailureReason, buildFailureDebugPayload } = require('./src/integrations/failureDiagnostics');
const { createLoginHandler } = require('./src/http/dashboardAuth');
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
const { createSerialOperation, createSingleFlight, createBrowserLaunchOwner } = require('./src/automation/lifecycleCoordination');
const { createDbPool } = require('./src/db/pool');
const { createSchemaInitializer } = require('./src/db/schema');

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
        console.error('[LOG FLUSH ERROR] Failed to flush batch logs to DB:', err.message);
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
const singleFlightDailyRun = createSingleFlight();
const pollLifecycle = createPollLifecycle({
    onPoll: pollAndIngestNewJobs,
    onScopeWidened: () => { consecutiveEmptyPolls = 0; }
});
const launchBrowserForRun = createBrowserLaunchOwner({
    getBrowser: () => globalBrowser,
    publishBrowser: browser => { globalBrowser = browser; },
    isCurrent: runId => pollLifecycle.isCurrent(runId),
    isWithinOperatingHours,
    launchBrowser: () => chromium.launch({ headless: process.env.HEADLESS !== 'false' })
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
            const startMail = formatStartMail(activeCount);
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
    const text = `[SYSTEM] ${msg}`;
    console.log(text);
    if (pool) {
        logBuffer.push({ applywizz_id: 'SYSTEM', message: text });
        if (logBuffer.length >= LOG_BUFFER_MAX_THRESHOLD) {
            flushLogs().catch(() => { });
        }
    }
}
function log(applywizz_id, msg) {
    const text = `[${applywizz_id}] ${msg}`;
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

async function randomWait(applywizz_id, page, minMs, maxMs) {
    const delay = Math.floor(Math.random() * (maxMs - minMs + 1)) + minMs;
    log(applywizz_id, `[Wait] Sleeping for ${(delay / 1000).toFixed(1)}s...`);
    await page.waitForTimeout(delay);
}

// --- ZOHO LOGIC ---
const {
    precheckZohoConnections,
    findMatchingZohoEmail,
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

// --- BROWSER AUTOMATION ---
async function runAutomation(job) {
    const { url, applywizz_id, email_id, zoho_connected, job_name, company } = job;
    await updateJobStatus(job, 'PROCESSING');
    const jobLogs = [];
    const jobLog = (message) => {
        jobLogs.push(message);
        if (jobLogs.length > 20) jobLogs.shift();
        log(applywizz_id, message);
    };
    jobLog(`Starting Dice automation for: ${url}`);

    let jobStatus = 'Failed';
    let jobReason = 'Unknown error';
    let emailProof = { status: "failed application" };
    let screenshotUrl = null;
    let currentStage = 'page_load';

    let contextOptions = {};
    const newSessionPath = path.join(sessionsDir, `${applywizz_id}_session.json`);

    try {
        // Fetch session state from Postgres
        const sessionData = await queryDB('SELECT session_state FROM dicev2_sessions WHERE email_id = $1', [email_id]);
        if (sessionData.length > 0 && sessionData[0].session_state) {
            log(applywizz_id, `Using existing PostgreSQL session state.`);
            fs.writeFileSync(newSessionPath, JSON.stringify(sessionData[0].session_state));
            contextOptions.storageState = newSessionPath;
        }
    } catch (dbErr) {
        log(applywizz_id, `Failed to fetch session from DB: ${dbErr.message}`);
    }

    const context = await globalBrowser.newContext(contextOptions);
    const page = await context.newPage();

    try {
        await page.goto(url, { waitUntil: 'domcontentloaded' });
        await randomWait(applywizz_id, page, 3000, 6000);

        currentStage = 'wait_apply_button';
        jobLog('Waiting for Apply button...');
        const applyButton = page.locator('[data-testid="apply-button"]');
        try {
            await applyButton.waitFor({ state: 'visible', timeout: 15000 });
        } catch (e) {
            throw new Error("no_apply_button");
        }

        if (!isWithinOperatingHours() || !isRunActive) {
            throw new Error("Action aborted: Outside active operating window or cutoff reached.");
        }

        currentStage = 'click_apply';
        jobLog('Clicking Apply...');
        await applyButton.click();
        await randomWait(applywizz_id, page, 5000, 10000);

        currentStage = 'wait_login_or_wizard';
        jobLog('Checking if login is required or wizard...');
        const emailInput = page.locator('input[name="email"]').first()
            .or(page.locator('input[type="email"]').first())
            .or(page.locator('input[inputmode="email"]').first());

        const nextButton = page.locator('button').filter({ hasText: /^Next$/i }).first();
        const submitButton = page.locator('button').filter({ hasText: /^Submit$/i }).first();

        const expectedElement = emailInput.or(nextButton).or(submitButton);
        await expectedElement.waitFor({ state: 'visible', timeout: 30000 });

        const isLoginPage = page.url().includes('/login') || await emailInput.isVisible().catch(() => false);

        if (isLoginPage) {
            jobLog('Login page confirmed via URL/DOM. Proceeding with login flow...');
            const password = job.password || (clientCredentialsMap.get(applywizz_id)?.dice_password) || process.env.DICE_PASSWORD;
            if (!password) throw new Error("DICE_PASSWORD is not set in .env and no custom password configured");

            try {
                currentStage = 'login_email';
                await emailInput.fill(email_id);
                const continueBtn = page.locator('[data-testid="sign-in-button"]')
                    .or(page.locator('button:has-text("Continue with email")'))
                    .or(page.locator('button[type="submit"]'))
                    .first();
                await continueBtn.click();
                await randomWait(applywizz_id, page, 3000, 6000);

                currentStage = 'login_password';
                const passwordInput = page.locator('input[name="password"]').first();
                await passwordInput.waitFor({ state: 'visible', timeout: 15000 });
                await passwordInput.fill(password);

                jobLog('Logging in...');
                const submitPassBtn = page.locator('[data-testid="submit-password"]')
                    .or(page.locator('button[type="submit"]'))
                    .first();
                await submitPassBtn.click();
                await randomWait(applywizz_id, page, 5000, 10000);

                currentStage = 'login_post_submit';
                const afterLoginElement = nextButton.or(submitButton);
                await afterLoginElement.waitFor({ state: 'visible', timeout: 30000 });
            } catch (err) {
                // Failproof Check: Are we literally still trapped on the login screens?
                const stuckOnEmail = await emailInput.isVisible().catch(() => false);
                const stuckOnPassword = await page.locator('input[name="password"]').isVisible().catch(() => false);
                const stillOnLoginUrl = page.url().includes('/login');

                if (stuckOnEmail || stuckOnPassword || stillOnLoginUrl) {
                    throw new Error(`Login Failed: Invalid credentials or account blocked (${err.message})`);
                } else {
                    // Login succeeded, but we got intercepted by a random Dice popup or slow network.
                    // We throw a standard error so it only fails THIS job, and doesn't drop the whole client.
                    throw new Error(`Login Timeout: Did not reach Next/Submit button after login (${err.message})`);
                }
            }

            await context.storageState({ path: newSessionPath });
            const savedState = JSON.parse(fs.readFileSync(newSessionPath, 'utf8'));

            // Save to Postgres
            await queryDB(`
                INSERT INTO dicev2_sessions (email_id, session_state) 
                VALUES ($1, $2) 
                ON CONFLICT (email_id) DO UPDATE SET session_state = EXCLUDED.session_state
            `, [email_id, JSON.stringify(savedState)]);

            log(applywizz_id, `Session state saved to Azure PostgreSQL.`);
        } else {
            log(applywizz_id, 'Already logged in. Wizard page detected.');
        }

        // --- DYNAMIC WIZARD LOOP ---
        let isSubmitted = false;
        let stepCount = 0;
        const maxSteps = 5;

        jobLog('Starting dynamic wizard navigation...');
        while (!isSubmitted && stepCount < maxSteps) {
            stepCount++;
            currentStage = `wizard_step_${stepCount}`;
            const nextOrSubmit = nextButton.or(submitButton);
            await nextOrSubmit.waitFor({ state: 'visible', timeout: 15000 });

            if (await submitButton.isVisible()) {
                if (!isWithinOperatingHours() || !isRunActive) {
                    throw new Error("Action aborted: Outside active operating window or cutoff reached.");
                }
                currentStage = 'submit_click';
                jobLog(`Submit button found (Step ${stepCount}). Clicking Submit...`);
                await submitButton.click();
                isSubmitted = true;
                await randomWait(applywizz_id, page, 5000, 10000);
            } else if (await nextButton.isVisible()) {
                log(applywizz_id, `Next button found (Step ${stepCount}). Clicking Next...`);
                await nextButton.click();
                await randomWait(applywizz_id, page, 10000, 15000);
            } else {
                throw new Error("Wizard navigation failed: Neither Next nor Submit was found.");
            }
        }

        if (!isSubmitted) {
            throw new Error(`Stuck on wizard: Exceeded ${maxSteps} steps without finding Submit.`);
        }

        // Navigate back to the original job detail URL in the same page/context
        log(applywizz_id, 'Navigating back to main job page to capture Applied status proof...');
        try {
            await page.goto(url, { waitUntil: 'domcontentloaded' });
            await randomWait(applywizz_id, page, 5000, 7000); // ~6 seconds wait
        } catch (navErr) {
            log(applywizz_id, `Navigation to job URL encountered notice: ${navErr.message}`);
        }

        // Check for the "Applied" button
        const appliedButton = page.locator('button[data-testid="apply-button"]').filter({ hasText: /Applied/i })
            .or(page.locator('button').filter({ hasText: /Applied/i }))
            .first();

        try {
            log(applywizz_id, 'Checking for "Applied" status button on job page...');
            await appliedButton.waitFor({ state: 'visible', timeout: 12000 });
            log(applywizz_id, 'Confirmed: "Applied" button is visible on job page.');
        } catch (e) {
            log(applywizz_id, 'Notice: "Applied" button wait timed out. Capturing fallback screenshot...');
        }

        log(applywizz_id, 'Taking clean full-page screenshot and sending to AWS S3...');
        const screenshotBuffer = await page.screenshot();

        // Push to AWS S3
        if (s3 && process.env.AWS_BUCKET_NAME && process.env.AWS_S3_BASE_PATH) {
            const safeCompany = company ? company.replace(/[/\\?%*:|"<>\x00-\x1F]/g, '-') : 'UnknownCompany';
            const safeJobName = job_name ? job_name.replace(/[/\\?%*:|"<>\x00-\x1F]/g, '-') : 'UnknownJob';
            const objectKey = `${process.env.AWS_S3_BASE_PATH}/${applywizz_id}/${applywizz_id}|${safeCompany}|${safeJobName}.png`;

            await s3.send(new PutObjectCommand({
                Bucket: process.env.AWS_BUCKET_NAME,
                Key: objectKey,
                Body: screenshotBuffer,
                ContentType: 'image/png'
            }));
            screenshotUrl = `https://${process.env.AWS_BUCKET_NAME}.s3.${process.env.AWS_REGION}.amazonaws.com/${encodeURI(objectKey)}`;
            log(applywizz_id, `Screenshot securely uploaded to S3: ${screenshotUrl}`);
        } else {
            log(applywizz_id, `WARNING: S3 missing config. Skipping upload.`);
        }

        const submissionTimeMs = Date.now();
        jobStatus = 'Completed';

        if (zoho_connected) {
            jobReason = 'awaiting zoho';
            emailProof = { status: "pending receipt" };
            launchBackgroundZohoPolling(job, submissionTimeMs);
        } else {
            jobReason = 'zoho skipped';
            emailProof = { status: "not connected" };
        }

    } catch (error) {
        jobLog(`ERROR [${currentStage}]: ${error.message}`);
        jobStatus = 'Failed';
        jobReason = error.message;
        emailProof = { status: "failed application" };

        if (shouldCaptureFailureArtifacts(error.message)) {
            let pageUrl = '';
            let pageTitle = '';
            let headingText = '';
            let alertText = '';

            try {
                pageUrl = page.url() || '';
                pageTitle = await page.title().catch(() => '');
                headingText = await page.locator('h1, h2').first().innerText({ timeout: 1000 }).catch(() => '');
                alertText = await page.locator('[role="alert"], .error, .alert').first().innerText({ timeout: 1000 }).catch(() => '');
            } catch {
                // Keep failure reason even when page diagnostics cannot be read.
            }

            jobReason = formatFailureReason({
                stage: currentStage,
                errorMessage: error.message,
                pageUrl,
                headingText
            });

            try {
                if (s3 && process.env.AWS_BUCKET_NAME && process.env.AWS_S3_BASE_PATH) {
                    const timestampMs = Date.now();
                    const { pngKey, jsonKey } = buildFailureS3Keys({
                        basePath: process.env.AWS_S3_BASE_PATH,
                        runId: currentRunId,
                        applywizzId: applywizz_id,
                        company,
                        jobName: job_name,
                        timestamp: timestampMs
                    });

                    const failureScreenshot = await page.screenshot().catch(() => null);
                    if (failureScreenshot) {
                        await s3.send(new PutObjectCommand({
                            Bucket: process.env.AWS_BUCKET_NAME,
                            Key: pngKey,
                            Body: failureScreenshot,
                            ContentType: 'image/png'
                        }));
                        screenshotUrl = `https://${process.env.AWS_BUCKET_NAME}.s3.${process.env.AWS_REGION}.amazonaws.com/${encodeURI(pngKey)}`;
                        jobLog(`Failure screenshot uploaded to S3: ${screenshotUrl}`);
                    }

                    const debugPayload = buildFailureDebugPayload({
                        runId: currentRunId,
                        applywizzId: applywizz_id,
                        emailId: email_id,
                        jobName: job_name,
                        company,
                        jobUrl: url,
                        stage: currentStage,
                        errorMessage: error.message,
                        pageUrl,
                        pageTitle,
                        headingText,
                        alertText,
                        screenshotUrl,
                        recentLogs: [...jobLogs],
                        timestamp: new Date(timestampMs).toISOString()
                    });

                    await s3.send(new PutObjectCommand({
                        Bucket: process.env.AWS_BUCKET_NAME,
                        Key: jsonKey,
                        Body: JSON.stringify(debugPayload, null, 2),
                        ContentType: 'application/json'
                    }));
                }
            } catch (diagErr) {
                jobLog(`WARNING: Failed to upload failure diagnostics to S3: ${diagErr.message}`);
            }
        }

        if (error.message.includes('Login Failed')) {
            job.fatalLoginError = true;
        }
    } finally {
        if (page) await page.close().catch(() => { });
        if (context) await context.close().catch(() => { });

        // Write exactly to Azure DB specifications
        try {
            await queryDB(`
                INSERT INTO dicev2_applied_jobs (applywizz_id, url, name, company, status, reason, email_proof, screenshot, run_id)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
            `, [applywizz_id, url, job_name, company, jobStatus, jobReason, JSON.stringify(emailProof), screenshotUrl, currentRunId]);
            log(applywizz_id, `Job Finished with status: ${jobStatus}. Saved to PostgreSQL.`);

            if (jobStatus === 'Completed') {
                clientSuccessCounts[applywizz_id] = (clientSuccessCounts[applywizz_id] || 0) + 1;
                await queryDB(`
                    INSERT INTO dicev2_client_counters (applywizz_id, completed_count) 
                    VALUES ($1, 1) 
                    ON CONFLICT (applywizz_id) DO UPDATE 
                    SET completed_count = dicev2_client_counters.completed_count + 1
                `, [applywizz_id]).catch(() => { });
            }
        } catch (dbSaveErr) {
            log(applywizz_id, `CRITICAL DB ERROR saving job result: ${dbSaveErr.message}`);
        }

        const queueState = createJobQueueState({
            live: jobQueue, backlog: masterBacklog,
            successCounts: clientSuccessCounts, fatalLoginClients
        });
        const outcome = queueState.complete(job, {
            reason: jobReason, fatalLoginError: !!job.fatalLoginError, isRunActive
        });
        ({ live: jobQueue, backlog: masterBacklog } = queueState.snapshot());

        if (outcome.kind === 'capped') {
            log(applywizz_id, `Client reached 10 completed jobs! Dropping remaining backlog.`);
        } else if (outcome.kind === 'fatal') {
            log(applywizz_id, `Fatal Login Error detected! Dropping all remaining jobs for this client to save resources.`);
        } else if (outcome.kind === 'immediate') {
            log(applywizz_id, `Next job pulled immediately as PENDING (skipped cooldown after no_apply_button).`);
        } else if (outcome.kind === 'cooldown') {
            log(applywizz_id, `Next job pulled. On 20-30 min COOLDOWN until ${outcome.nextJob.cooldown_until}`);
        }

        await syncLiveQueue();
        await syncMasterBacklog();

        activeUsers.delete(applywizz_id);
        activeWorkers--;
        printDashboard();
        checkQueue();
    }
}

// --- QUEUE MANAGER ---

async function ensureBrowserOpen(runId = pollLifecycle.currentRunId()) {
    if (!runId || !pollLifecycle.isCurrent(runId) || !isWithinOperatingHours()) return false;
    if (!globalBrowser) {
        sysLog('Launching Chromium browser for active jobs...');
        const opened = await launchBrowserForRun(runId);
        if (!opened) return false;
        isBrowserIdleClosed = false;
        jobsProcessedSinceRestart = 0;
    }
    return pollLifecycle.isCurrent(runId) && isWithinOperatingHours() && !!globalBrowser;
}

async function performBrowserRestart() {
    const runId = pollLifecycle.currentRunId();
    if (!runId || !isRunActive || !isWithinOperatingHours()) return;
    try {
        if (globalBrowser) {
            sysLog('Closing Chromium to clear Memory/RAM leak...');
            await globalBrowser.close().catch(() => { });
            globalBrowser = null;
        }
    } catch (e) {
        sysLog(`Error closing browser: ${e.message}`);
    }

    sysLog('Relaunching fresh Chromium instance...');
    if (!await ensureBrowserOpen(runId) || !pollLifecycle.isCurrent(runId) || !isRunActive || !isWithinOperatingHours()) return;

    jobsProcessedSinceRestart = 0;
    isBrowserRestarting = false;
    isBrowserIdleClosed = false;

    sysLog('Browser restarted successfully. Resuming queue...');
    checkQueue();
}

async function checkQueue() {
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
    checkQueue();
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
            checkQueue();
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
                    COUNT(*) FILTER (WHERE status != 'Completed') as failed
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
                const totalFailed = parseInt(stats[0]?.failed || 0, 10);
                const stopMail = formatStopReportMail({
                    runId: runIdToFinalize,
                    clientsWithApplied,
                    totalApplications,
                    totalFailed,
                    clientBreakdown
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

    exec('pkill -f chrome', (err) => {
        if (!err) sysLog("Assassinated stray Chrome zombie processes.");

        if (global.gc) {
            global.gc();
            sysLog("Forced V8 Garbage Collection complete.");
        } else {
            sysLog("Garbage Collection not exposed.");
        }

        sysLog("Chromium terminated and Memory flushed. Standing by for next Cron trigger...");
    });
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
            checkQueue();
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

async function getTodayClientCompletedCount(applywizz_id) {
    try {
        const res = await queryDB(`
            SELECT COUNT(*) as count 
            FROM dicev2_applied_jobs 
            WHERE applywizz_id = $1 
              AND status = 'Completed' 
              AND ((time AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata') - INTERVAL '17 hours')::date = 
                  ((NOW() AT TIME ZONE 'Asia/Kolkata') - INTERVAL '17 hours')::date
        `, [applywizz_id]);
        return parseInt(res[0]?.count || 0, 10);
    } catch (e) {
        return 0;
    }
}

async function getTodayCompletedCountsMap() {
    try {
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
    } catch (e) {
        sysLog(`Warning: Failed to fetch today completed counts map: ${e.message}`);
        return new Map();
    }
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
        const todayCountsMap = await getTodayCompletedCountsMap();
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
        checkQueue();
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
    const todayCountsMap = await getTodayCompletedCountsMap();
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
    checkQueue();
}

// --- EXPRESS DASHBOARD SERVER ---
const controlActions = createControlActions({
    queryDB,
    sysLog,
    blacklistedClients,
    purgedClientsToday,
    clientCredentialsMap,
    fatalLoginClients,
    clientSuccessCounts,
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

const app = createApp({
    loginHandler: createLoginHandler(),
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
initializeDatabase().catch(e => console.error("DB Init Error:", e));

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
        console.error('[SYSTEM] Error flushing logs on shutdown:', err.message);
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
            console.error('[SYSTEM] Error closing database pool:', err.message);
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

const defaultFs = require('fs');
const defaultPath = require('path');
const { createJobQueueState: defaultCreateJobQueueState } = require('./jobQueue');
const { createBrowserLaunchOwner } = require('./lifecycleCoordination');
const defaultFailureDiagnostics = require('../integrations/failureDiagnostics');
const { redactSecrets } = require('../security/redactSecrets');

function createDiceRunner({
    chromium,
    queryDB,
    s3,
    PutObjectCommand,
    log = () => {},
    sysLog = () => {},
    zohoClient,
    launchBackgroundZohoPolling,
    failureDiagnostics = defaultFailureDiagnostics,
    createJobQueueState = defaultCreateJobQueueState,
    getRunState,
    getCurrentRunId = () => getRunState().currentRunId,
    setGlobalBrowser,
    isCurrentRun,
    isWithinOperatingHours,
    setIsBrowserIdleClosed = () => {},
    setIsBrowserRestarting = () => {},
    setJobsProcessedSinceRestart = () => {},
    updateJobStatus,
    getQueues,
    setQueues,
    clientCredentialsMap = new Map(),
    clientSuccessCounts = {},
    getClientSuccessCounts = () => clientSuccessCounts,
    fatalLoginClients = new Set(),
    activeUsers = new Set(),
    decrementActiveWorkers = () => {},
    syncLiveQueue = async () => {},
    syncMasterBacklog = async () => {},
    printDashboard = () => {},
    checkQueue = () => {},
    sessionsDir,
    fs = defaultFs,
    path = defaultPath,
    headless = process.env.HEADLESS !== 'false',
    defaultPassword,
    getDefaultPassword = () => process.env.DICE_PASSWORD
}) {
    const isRunCurrent = (runId) => {
        if (typeof isCurrentRun === 'function') return isCurrentRun(runId);
        const state = getRunState();
        return Boolean(state.isRunActive && state.currentRunId === runId);
    };

    const launchBrowserForRun = createBrowserLaunchOwner({
        getBrowser: () => getRunState().globalBrowser,
        publishBrowser: browser => setGlobalBrowser(browser),
        isCurrent: isRunCurrent,
        isWithinOperatingHours,
        launchBrowser: () => chromium.launch({ headless })
    });

    async function randomWait(applywizz_id, page, minMs, maxMs) {
        const delay = Math.floor(Math.random() * (maxMs - minMs + 1)) + minMs;
        log(applywizz_id, `[Wait] Sleeping for ${(delay / 1000).toFixed(1)}s...`);
        await page.waitForTimeout(delay);
    }

    async function ensureBrowserOpen(runId = getCurrentRunId()) {
        if (!runId || !isRunCurrent(runId) || !isWithinOperatingHours()) return null;
        if (!getRunState().globalBrowser) {
            sysLog('Launching Chromium browser for active jobs...');
            const opened = await launchBrowserForRun(runId);
            if (!opened) return null;
            setIsBrowserIdleClosed(false);
            setJobsProcessedSinceRestart(0);
        }
        const { globalBrowser } = getRunState();
        return isRunCurrent(runId) && isWithinOperatingHours() && globalBrowser ? globalBrowser : null;
    }

    async function performBrowserRestart() {
        let shouldResumeQueue = false;
        try {
            const { isRunActive, globalBrowser } = getRunState();
            const runId = getCurrentRunId();
            if (!runId || !isRunActive || !isWithinOperatingHours()) return;
            try {
                if (globalBrowser) {
                    sysLog('Closing Chromium to clear Memory/RAM leak...');
                    await globalBrowser.close().catch(() => {});
                    setGlobalBrowser(null);
                }
            } catch (e) {
                sysLog(`Error closing browser: ${e.message}`);
            }

            sysLog('Relaunching fresh Chromium instance...');
            if (!await ensureBrowserOpen(runId) || !isRunCurrent(runId) || !getRunState().isRunActive || !isWithinOperatingHours()) return;

            setJobsProcessedSinceRestart(0);
            setIsBrowserIdleClosed(false);

            sysLog('Browser restarted successfully. Resuming queue...');
            shouldResumeQueue = true;
        } finally {
            setIsBrowserRestarting(false);
        }
        if (shouldResumeQueue) checkQueue();
    }

    async function runAutomation(job) {
        const { url, applywizz_id, email_id, zoho_connected, job_name, company } = job;
        await updateJobStatus(job, 'PROCESSING');
        const jobLogs = [];
        const jobLog = (message) => {
            message = redactSecrets(message);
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

        const contextOptions = {};
        const newSessionPath = path.join(sessionsDir, `${applywizz_id}_session.json`);

        try {
            const sessionData = await queryDB('SELECT session_state FROM dicev2_sessions WHERE email_id = $1', [email_id]);
            if (sessionData.length > 0 && sessionData[0].session_state) {
                log(applywizz_id, `Using existing PostgreSQL session state.`);
                fs.writeFileSync(newSessionPath, JSON.stringify(sessionData[0].session_state));
                contextOptions.storageState = newSessionPath;
            }
        } catch (dbErr) {
            log(applywizz_id, `Failed to fetch session from DB: ${dbErr.message}`);
        }

        let context = null;
        let page = null;

        try {
            const { globalBrowser } = getRunState();
            if (!globalBrowser) {
                throw new Error('Browser is not open');
            }
            context = await globalBrowser.newContext(contextOptions);
            page = await context.newPage();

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

            if (!isWithinOperatingHours() || !getRunState().isRunActive) {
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
                const password = job.password || (clientCredentialsMap.get(applywizz_id)?.dice_password) || defaultPassword || getDefaultPassword();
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
                    const stuckOnEmail = await emailInput.isVisible().catch(() => false);
                    const stuckOnPassword = await page.locator('input[name="password"]').isVisible().catch(() => false);
                    const stillOnLoginUrl = page.url().includes('/login');

                    if (stuckOnEmail || stuckOnPassword || stillOnLoginUrl) {
                        throw new Error(`Login Failed: Invalid credentials or account blocked (${err.message})`);
                    } else {
                        throw new Error(`Login Timeout: Did not reach Next/Submit button after login (${err.message})`);
                    }
                }

                await context.storageState({ path: newSessionPath });
                const savedState = JSON.parse(fs.readFileSync(newSessionPath, 'utf8'));

                await queryDB(`
                    INSERT INTO dicev2_sessions (email_id, session_state) 
                    VALUES ($1, $2) 
                    ON CONFLICT (email_id) DO UPDATE SET session_state = EXCLUDED.session_state
                `, [email_id, JSON.stringify(savedState)]);

                log(applywizz_id, `Session state saved to Azure PostgreSQL.`);
            } else {
                log(applywizz_id, 'Already logged in. Wizard page detected.');
            }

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
                    if (!isWithinOperatingHours() || !getRunState().isRunActive) {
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

            log(applywizz_id, 'Navigating back to main job page to capture Applied status proof...');
            try {
                await page.goto(url, { waitUntil: 'domcontentloaded' });
                await randomWait(applywizz_id, page, 5000, 7000);
            } catch (navErr) {
                log(applywizz_id, `Navigation to job URL encountered notice: ${navErr.message}`);
            }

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

            if (s3 && process.env.AWS_BUCKET_NAME && process.env.AWS_S3_BASE_PATH) {
                const safeCompany = company ? company.replace(/[/\\?%*:|"<>\x00-\x1F]/g, '-') : 'UnknownCompany';
                const safeJobName = job_name ? job_name.replace(/[/\\?%*:|"<>\x00-\x1F]/g, '-') : 'UnknownJob';
                const cleanBasePath = process.env.AWS_S3_BASE_PATH.replace(/\/+$/, '');
                const objectKey = `${cleanBasePath}/success/${applywizz_id}/${applywizz_id}|${safeCompany}|${safeJobName}.png`;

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

            const pollZoho = zohoClient?.launchBackgroundZohoPolling || launchBackgroundZohoPolling;
            if (zoho_connected) {
                jobReason = 'awaiting zoho';
                emailProof = { status: "pending receipt" };
                if (typeof pollZoho === 'function') {
                    pollZoho(job, submissionTimeMs);
                }
            } else {
                jobReason = 'zoho skipped';
                emailProof = { status: "not connected" };
            }

        } catch (error) {
            const safeError = redactSecrets(error.message);
            jobLog(`ERROR [${currentStage}]: ${safeError}`);
            jobStatus = 'Failed';
            jobReason = safeError;
            emailProof = { status: "failed application" };

            const {
                shouldCaptureFailureArtifacts,
                buildFailureS3Keys,
                formatFailureReason,
                buildFailureDebugPayload
            } = failureDiagnostics;

            if (shouldCaptureFailureArtifacts(safeError)) {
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
                    errorMessage: safeError,
                    pageUrl,
                    headingText
                });

                try {
                    if (s3 && process.env.AWS_BUCKET_NAME && process.env.AWS_S3_BASE_PATH) {
                        const timestampMs = Date.now();
                        const { pngKey, jsonKey } = buildFailureS3Keys({
                            basePath: process.env.AWS_S3_BASE_PATH,
                            runId: getRunState().currentRunId,
                            applywizzId: applywizz_id,
                            company,
                            jobName: job_name,
                            timestamp: timestampMs
                        });

                        const failureScreenshot = page ? await page.screenshot().catch(() => null) : null;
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
                            runId: getRunState().currentRunId,
                            applywizzId: applywizz_id,
                            emailId: email_id,
                            jobName: job_name,
                            company,
                            jobUrl: url,
                            stage: currentStage,
                            errorMessage: safeError,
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

            if (safeError.includes('Login Failed')) {
                job.fatalLoginError = true;
            }
        } finally {
            if (page) await page.close().catch(() => {});
            if (context) await context.close().catch(() => {});

            const activeRunId = getRunState().currentRunId;
            const successCounts = getClientSuccessCounts();
            try {
                await queryDB(`
                    INSERT INTO dicev2_applied_jobs (applywizz_id, url, name, company, status, reason, email_proof, screenshot, run_id)
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
                `, [applywizz_id, url, job_name, company, jobStatus, jobReason, JSON.stringify(emailProof), screenshotUrl, activeRunId]);
                log(applywizz_id, `Job Finished with status: ${jobStatus}. Saved to PostgreSQL.`);

                if (jobStatus === 'Completed') {
                    successCounts[applywizz_id] = (successCounts[applywizz_id] || 0) + 1;
                    await queryDB(`
                        INSERT INTO dicev2_client_counters (applywizz_id, completed_count) 
                        VALUES ($1, 1) 
                        ON CONFLICT (applywizz_id) DO UPDATE 
                        SET completed_count = dicev2_client_counters.completed_count + 1
                    `, [applywizz_id]).catch(() => {});
                }
            } catch (dbSaveErr) {
                log(applywizz_id, `CRITICAL DB ERROR saving job result: ${dbSaveErr.message}`);
            }

            const { jobQueue, masterBacklog } = getQueues();
            const queueState = createJobQueueState({
                live: jobQueue, backlog: masterBacklog,
                successCounts, fatalLoginClients
            });
            const outcome = queueState.complete(job, {
                reason: jobReason, fatalLoginError: !!job.fatalLoginError, isRunActive: getRunState().isRunActive
            });
            setQueues(queueState.snapshot());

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
            decrementActiveWorkers();
            printDashboard();
            checkQueue();
        }
    }

    return {
        ensureBrowserOpen,
        performBrowserRestart,
        runAutomation
    };
}

module.exports = { createDiceRunner };

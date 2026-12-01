require('dotenv').config();
const { chromium } = require('playwright');
const { Pool } = require('pg');
const { S3Client, PutObjectCommand, GetObjectCommand } = require('@aws-sdk/client-s3');
const cron = require('node-cron');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');
const { buildExistingJobKeys, filterUnqueuedJobs, computeNextJobSchedule } = require('./lib/queueHelpers');
const { sendGraphMail, formatStartMail, formatStopReportMail } = require('./lib/mailer');

// --- DATABASE SETUP (CONNECTION POOL) ---
let pool = null;
if (process.env.DATABASE_URL) {
    const isLocalhost = process.env.DATABASE_URL.includes('localhost') || process.env.DATABASE_URL.includes('127.0.0.1');
    pool = new Pool({
        connectionString: process.env.DATABASE_URL,
        max: parseInt(process.env.DB_POOL_MAX, 10) || 15,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 10000,
        ...(isLocalhost ? {} : { ssl: { rejectUnauthorized: false } })
    });

    pool.on('error', (err) => {
        console.error('[DATABASE POOL ERROR] Unexpected error on idle client:', err.message);
    });
}

async function queryDB(text, params) {
    if (!pool) {
        throw new Error('DATABASE_URL is not set or database pool is uninitialized.');
    }
    const client = await pool.connect();
    try {
        const res = await client.query(text, params);
        return res.rows;
    } finally {
        client.release();
    }
}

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
let backlogPollerInterval = null;
let consecutiveEmptyPolls = 0;
let fatalLoginClients = new Set();
let isRunActive = false;
let isArchivingInProgress = false;
let currentRunId = null;

function getTargetCycleDate(date = new Date()) {
    const cycleMs = date.getTime() + (5.5 * 3600 * 1000) - (17 * 3600 * 1000);
    return new Date(cycleMs).toISOString().slice(0, 10);
}

async function getOrCreateDailyRun(targetDate = getTargetCycleDate()) {
    const runId = `RUN-${targetDate}`;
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
}

async function updateJobStatus(job, newStatus) {
    job.status = newStatus;
    await syncLiveQueue();
}

async function randomWait(applywizz_id, page, minMs, maxMs) {
    const delay = Math.floor(Math.random() * (maxMs - minMs + 1)) + minMs;
    log(applywizz_id, `[Wait] Sleeping for ${(delay / 1000).toFixed(1)}s...`);
    await page.waitForTimeout(delay);
}

// --- TEXT PARSING HELPERS ---
function normalizeText(str) {
    if (!str) return '';
    return str.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function extractCleanText(html) {
    if (!html) return '';
    let text = html;
    text = text.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '');
    text = text.replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '');
    text = text.replace(/<br\s*[\/]?>/gi, '\n');
    text = text.replace(/<\/div>|<\/p>|<\/tr>|<\/h[1-6]>/gi, '\n');
    text = text.replace(/<[^>]*>?/gm, '');
    text = text.replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>');
    text = text.replace(/\n\s*\n/g, '\n\n').trim();
    return text;
}

// --- TIME & SCHEDULE HELPERS ---
function isScheduledDay(date = new Date()) {
    const cronExpr = process.env.CRON_SCHEDULE;
    if (!cronExpr) return true;
    try {
        const parsed = cron.parse(cronExpr);
        let evalDate = date;
        const minutes = getIstMinutes(date);
        // If between midnight and 2:00 AM IST, evaluate schedule against the start day (yesterday)
        if (minutes < 120) {
            evalDate = new Date(date.getTime() - 3 * 60 * 60 * 1000);
        }
        const istDate = new Date(evalDate.toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
        const istDay = istDate.getDay(); // 0 is Sunday, 1 is Monday ... 6 is Saturday
        return parsed.dayOfWeek.includes(istDay) || (istDay === 0 && parsed.dayOfWeek.includes(7));
    } catch (e) {
        return true;
    }
}

function getIstMinutes(date = new Date()) {
    return (date.getUTCHours() * 60 + date.getUTCMinutes() + 330) % 1440;
}

function isWithinOperatingHours(date = new Date()) {
    if (process.env.ENABLE_MIDNIGHT_FLUSH === 'false') {
        return true;
    }
    if (!isScheduledDay(date)) return false;
    const minutes = getIstMinutes(date);
    // 5:00 PM IST = 1020 minutes; 2:00 AM IST = 120 minutes
    return minutes >= 1020 || minutes < 120;
}

function isWithinStatusPollerHours(date = new Date()) {
    if (!isScheduledDay(date)) return false;
    const minutes = getIstMinutes(date);
    // 10:00 AM IST (600) to 11:00 PM IST (1380) strictly
    return minutes >= 600 && minutes < 1380;
}

function cleanCompanyName(company) {
    if (!company) return '';
    return company
        .replace(/\b(llp|llc|inc|corp|corporation|technologies|technology|tech|pvt|ltd|limited|services|group|holdings|solutions)\b/gi, '')
        .replace(/[^a-zA-Z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
}

// --- ZOHO CONCURRENCY & RETRY HELPERS ---
class ZohoConcurrencyLimiter {
    constructor(maxConcurrent = 2) {
        this.maxConcurrent = maxConcurrent;
        this.currentRunning = 0;
        this.queue = [];
    }

    async acquire() {
        if (this.currentRunning < this.maxConcurrent) {
            this.currentRunning++;
            return;
        }
        await new Promise(resolve => this.queue.push(resolve));
        this.currentRunning++;
    }

    release() {
        this.currentRunning--;
        if (this.queue.length > 0) {
            const next = this.queue.shift();
            next();
        }
    }
}
const zohoLimiter = new ZohoConcurrencyLimiter(2);

async function fetchZohoWithWaitAndRetry(url, maxRetries = 3) {
    await zohoLimiter.acquire();
    try {
        for (let attempt = 1; attempt <= maxRetries; attempt++) {
            try {
                const res = await fetch(url);
                if (res.status >= 500 && attempt < maxRetries) {
                    const waitMs = attempt * 5000;
                    sysLog(`[ZOHO-API] Received HTTP ${res.status}. Waiting ${waitMs / 1000}s before retry (Attempt ${attempt}/${maxRetries})...`);
                    await new Promise(r => setTimeout(r, waitMs));
                    continue;
                }
                return res;
            } catch (err) {
                if (attempt < maxRetries) {
                    const waitMs = attempt * 5000;
                    sysLog(`[ZOHO-API] Network error (${err.message}). Waiting ${waitMs / 1000}s before retry...`);
                    await new Promise(r => setTimeout(r, waitMs));
                    continue;
                }
                throw err;
            }
        }
    } finally {
        zohoLimiter.release();
    }
}

// --- ZOHO LOGIC ---
async function precheckZohoConnections(clientsArray, attempt = 1) {
    sysLog(`Running Zoho API Pre-Check (Attempt ${attempt}/2)...`);
    let apiUsers = [];
    const controller = new AbortController();
    const timeout = setTimeout(() => { controller.abort(); }, 150000); // 150s cold-boot timeout
    try {
        const res = await fetch('https://zoho-mail-reader.onrender.com/api/zoho/ui/users', { signal: controller.signal });
        clearTimeout(timeout);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        apiUsers = data.users || [];
        sysLog(`Fetched ${apiUsers.length} users from Zoho API.`);
    } catch (err) {
        clearTimeout(timeout);
        if (attempt === 1) {
            sysLog(`Zoho Pre-Check attempt 1 failed (${err.message}). Waiting 5s before retry...`);
            await new Promise(r => setTimeout(r, 5000));
            return precheckZohoConnections(clientsArray, 2);
        }
        sysLog(`ERROR during Zoho Pre-Check: ${err.message}. Defaulting all to unconnected.`);
    }

    // Process unique users only
    const uniqueClients = [];
    const seenEmails = new Set();

    for (const client of clientsArray) {
        if (!client || !client.email_id) continue;
        if (seenEmails.has(client.email_id)) continue;
        seenEmails.add(client.email_id);

        try {
            const apiUser = apiUsers.find(u => u.email && u.email.toLowerCase() === client.email_id.trim().toLowerCase());
            client.zoho_connected = apiUser ? (apiUser.connected === true) : false;
            uniqueClients.push(client);
        } catch (e) {
            sysLog(`Error matching client ${client.email_id}: ${e.message}`);
        }
    }

    sysLog(`Zoho precheck finished processing ${uniqueClients.length} unique clients.`);
    return uniqueClients;
}

async function refreshDisconnectedZohoClients() {
    try {
        const disconnectedClients = [];
        const checkedEmails = new Set();
        for (const j of [...jobQueue, ...masterBacklog]) {
            if (!j.zoho_connected && j.email_id && !checkedEmails.has(j.email_id)) {
                checkedEmails.add(j.email_id);
                disconnectedClients.push({ email_id: j.email_id, applywizz_id: j.applywizz_id });
            }
        }

        if (disconnectedClients.length === 0) return;

        sysLog(`[ZOHO-3HR] Re-checking Zoho status for ${disconnectedClients.length} currently disconnected client(s)...`);
        const prechecked = await precheckZohoConnections(disconnectedClients);
        let reconnectedCount = 0;

        for (const c of prechecked) {
            if (c.zoho_connected) {
                reconnectedCount++;
                for (const j of jobQueue) {
                    if (j.applywizz_id === c.applywizz_id) j.zoho_connected = true;
                }
                for (const j of masterBacklog) {
                    if (j.applywizz_id === c.applywizz_id) j.zoho_connected = true;
                }
                sysLog(`[ZOHO-3HR] Client ${c.applywizz_id} (${c.email_id}) is now CONNECTED in Zoho. Future jobs will poll Zoho.`);
            }
        }
        sysLog(`[ZOHO-3HR] Re-check finished. ${reconnectedCount} client(s) updated to connected.`);
    } catch (e) {
        sysLog(`[ZOHO-3HR] Error refreshing disconnected clients: ${e.message}`);
    }
}

async function fetchMessageDetails(email_id, accountId, msg) {
    const folderId = msg.folderId;
    const messageId = msg.messageId;

    const messageUrl = `https://zoho-mail-reader.onrender.com/api/zoho/ui/message?email=${encodeURIComponent(email_id)}&accountId=${accountId}&folderId=${folderId}&messageId=${messageId}`;
    const messageRes = await fetchZohoWithWaitAndRetry(messageUrl);
    if (!messageRes.ok) throw new Error(`HTTP error fetching message! status: ${messageRes.status}`);

    const messageData = await messageRes.json();
    const rawTimeMs = parseInt(messageData.message.receivedTime || msg.receivedTime || '0', 10);
    const readableDate = new Date(rawTimeMs).toLocaleString();

    return {
        from: messageData.message.from || msg.from,
        to: messageData.message.to || msg.to,
        subject: messageData.message.subject || msg.subject,
        receivedTime: readableDate,
        text: extractCleanText(messageData.message.htmlContent || messageData.message.content || '')
    };
}

async function findMatchingZohoEmail(email_id, jobName, company, submissionTimeMs) {
    const normJob = normalizeText(jobName);
    const coreJob = (jobName || '').split(/[-–—(\[/:]/)[0].trim();
    const normCoreJob = coreJob.length >= 4 ? normalizeText(coreJob) : '';

    const normCleanComp = normalizeText(cleanCompanyName(company));
    const normRawComp = normalizeText(company);

    const inboxUrl = `https://zoho-mail-reader.onrender.com/api/zoho/ui/inbox?email=${encodeURIComponent(email_id)}&limit=10&start=1`;
    const inboxRes = await fetchZohoWithWaitAndRetry(inboxUrl);
    if (!inboxRes.ok) throw new Error(`HTTP error! status: ${inboxRes.status}`);

    const inboxData = await inboxRes.json();
    const accountId = inboxData.accountId;
    const messages = inboxData.messages || [];

    // Filter by sender and submission timestamp window (with 5 min buffer)
    const bufferMs = 5 * 60 * 1000;
    const diceMessages = messages.filter(msg => {
        const fromLower = (msg.from || '').toLowerCase();
        const isFromDice = fromLower.includes('applyonline@dice.com') || fromLower.includes('@dice.com');
        const receivedMs = parseInt(msg.receivedTime || '0', 10);
        return isFromDice && receivedMs >= (submissionTimeMs - bufferMs);
    });

    for (const msg of diceMessages) {
        const normSubject = normalizeText(msg.subject);

        // Tier 1: Check if Subject contains clean/raw Company AND Job Title (full or core)
        const subjectHasComp = (!normCleanComp && !normRawComp)
            || (normCleanComp && normSubject.includes(normCleanComp))
            || (normRawComp && normSubject.includes(normRawComp));

        const subjectHasJob = !normJob
            || normSubject.includes(normJob)
            || (normCoreJob && normSubject.includes(normCoreJob));

        if (subjectHasComp && subjectHasJob) {
            return await fetchMessageDetails(email_id, accountId, msg);
        }

        // Tier 2 Fallback: If Subject matches company OR contains "application", inspect Body
        if (subjectHasComp || normSubject.includes('application')) {
            const fullReceipt = await fetchMessageDetails(email_id, accountId, msg);
            if (fullReceipt) {
                const normBody = normalizeText(fullReceipt.text);
                const bodyHasComp = (!normCleanComp && !normRawComp)
                    || (normCleanComp && normBody.includes(normCleanComp))
                    || (normRawComp && normBody.includes(normRawComp));

                const bodyHasJob = !normJob
                    || normBody.includes(normJob)
                    || (normCoreJob && normBody.includes(normCoreJob));

                if (bodyHasComp && (bodyHasJob || subjectHasJob)) {
                    return fullReceipt;
                }
            }
        }
    }

    return null;
}

function launchBackgroundZohoPolling(job, submissionTimeMs) {
    const { email_id, applywizz_id, job_name, company, url } = job;

    (async () => {
        if (!isWithinOperatingHours() || !isRunActive) {
            log(applywizz_id, `[Zoho-BG] Outside active operating window or cutoff reached. Skipping detached background polling.`);
            return;
        }

        log(applywizz_id, `[Zoho-BG] Launched detached background polling for ${email_id}...`);
        for (let i = 1; i <= 10; i++) {
            if (!isWithinOperatingHours() || !isRunActive) {
                log(applywizz_id, `[Zoho-BG] Operating cutoff reached during polling. Terminating polling loop.`);
                return;
            }
            log(applywizz_id, `[Zoho-BG] Attempt ${i}/10 - Checking inbox...`);
            try {
                const receipt = await findMatchingZohoEmail(email_id, job_name, company, submissionTimeMs);
                if (receipt) {
                    log(applywizz_id, `[Zoho-BG] Found matching email on Attempt ${i}! Updating DB.`);
                    await queryDB(`
                        UPDATE dicev2_applied_jobs 
                        SET email_proof = $1, reason = '' 
                        WHERE applywizz_id = $2 AND url = $3
                    `, [JSON.stringify(receipt), applywizz_id, url]);
                    log(applywizz_id, `[Zoho-BG] Success! PostgreSQL updated with email proof.`);
                    return;
                }
            } catch (err) {
                log(applywizz_id, `[Zoho-BG] Error during polling Attempt ${i}: ${err.message}`);
            }

            if (i < 10) await new Promise(r => setTimeout(r, 60000));
        }

        log(applywizz_id, `[Zoho-BG] Timeout reached (10 min). Updating DB.`);
        await queryDB(`
            UPDATE dicev2_applied_jobs 
            SET email_proof = $1, reason = 'zoho skipped' 
            WHERE applywizz_id = $2 AND url = $3
        `, [JSON.stringify({ status: "failed to fetch" }), applywizz_id, url]);
    })().catch(err => {
        log(applywizz_id, `[Zoho-BG] Fatal unhandled error in background task: ${err.message}`);
    });
}

// --- BROWSER AUTOMATION ---
async function runAutomation(job) {
    const { url, applywizz_id, email_id, zoho_connected, job_name, company } = job;
    await updateJobStatus(job, 'PROCESSING');
    log(applywizz_id, `Starting Dice automation for: ${url}`);

    let jobStatus = 'Failed';
    let jobReason = 'Unknown error';
    let emailProof = { status: "failed application" };
    let screenshotUrl = null;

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

        log(applywizz_id, 'Waiting for Apply button...');
        const applyButton = page.locator('[data-testid="apply-button"]');
        try {
            await applyButton.waitFor({ state: 'visible', timeout: 15000 });
        } catch (e) {
            throw new Error("no_apply_button");
        }

        if (!isWithinOperatingHours() || !isRunActive) {
            throw new Error("Action aborted: Outside active operating window or cutoff reached.");
        }

        log(applywizz_id, 'Clicking Apply...');
        await applyButton.click();
        await randomWait(applywizz_id, page, 5000, 10000);

        log(applywizz_id, 'Checking if login is required or wizard...');
        const emailInput = page.locator('input[name="email"]').first()
            .or(page.locator('input[type="email"]').first())
            .or(page.locator('input[inputmode="email"]').first());

        const nextButton = page.locator('button').filter({ hasText: /^Next$/i }).first();
        const submitButton = page.locator('button').filter({ hasText: /^Submit$/i }).first();

        const expectedElement = emailInput.or(nextButton).or(submitButton);
        await expectedElement.waitFor({ state: 'visible', timeout: 30000 });

        const isLoginPage = page.url().includes('/login') || await emailInput.isVisible().catch(() => false);

        if (isLoginPage) {
            log(applywizz_id, 'Login page confirmed via URL/DOM. Proceeding with login flow...');
            const password = job.password || (clientCredentialsMap.get(applywizz_id)?.dice_password) || process.env.DICE_PASSWORD;
            if (!password) throw new Error("DICE_PASSWORD is not set in .env and no custom password configured");

            try {
                await emailInput.fill(email_id);
                const continueBtn = page.locator('[data-testid="sign-in-button"]')
                    .or(page.locator('button:has-text("Continue with email")'))
                    .or(page.locator('button[type="submit"]'))
                    .first();
                await continueBtn.click();
                await randomWait(applywizz_id, page, 3000, 6000);

                const passwordInput = page.locator('input[name="password"]').first();
                await passwordInput.waitFor({ state: 'visible', timeout: 15000 });
                await passwordInput.fill(password);

                log(applywizz_id, 'Logging in...');
                const submitPassBtn = page.locator('[data-testid="submit-password"]')
                    .or(page.locator('button[type="submit"]'))
                    .first();
                await submitPassBtn.click();
                await randomWait(applywizz_id, page, 5000, 10000);

                const afterLoginElement = nextButton.or(submitButton);
                await afterLoginElement.waitFor({ state: 'visible', timeout: 30000 });
            } catch (err) {
                // Failproof Check: Are we literally still trapped on the login screens?
                const stuckOnEmail = await emailInput.isVisible().catch(() => false);
                const stuckOnPassword = await page.locator('input[name="password"]').isVisible().catch(() => false);
                const stillOnLoginUrl = page.url().includes('/login');

                if (stuckOnEmail || stuckOnPassword || stillOnLoginUrl) {
                    throw new Error("Login Failed: Invalid credentials or account blocked.");
                } else {
                    // Login succeeded, but we got intercepted by a random Dice popup or slow network.
                    // We throw a standard error so it only fails THIS job, and doesn't drop the whole client.
                    throw new Error("Login Timeout: Did not reach Next/Submit button after login.");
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

        log(applywizz_id, 'Starting dynamic wizard navigation...');
        while (!isSubmitted && stepCount < maxSteps) {
            stepCount++;
            const nextOrSubmit = nextButton.or(submitButton);
            await nextOrSubmit.waitFor({ state: 'visible', timeout: 15000 });

            if (await submitButton.isVisible()) {
                if (!isWithinOperatingHours() || !isRunActive) {
                    throw new Error("Action aborted: Outside active operating window or cutoff reached.");
                }
                log(applywizz_id, `Submit button found (Step ${stepCount}). Clicking Submit...`);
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
        log(applywizz_id, `ERROR: ${error.message}`);
        jobStatus = 'Failed';
        jobReason = error.message;
        emailProof = { status: "failed application" };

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

        // Dashboard Queue Replacement
        const jobIndex = jobQueue.findIndex(j => j.id === job.id);
        if (jobIndex !== -1) jobQueue.splice(jobIndex, 1);

        if ((clientSuccessCounts[applywizz_id] || 0) >= 10) {
            log(applywizz_id, `Client reached 10 completed jobs! Dropping remaining backlog.`);
            for (let i = masterBacklog.length - 1; i >= 0; i--) {
                if (masterBacklog[i].applywizz_id === applywizz_id) {
                    masterBacklog.splice(i, 1);
                }
            }
        } else if (job.fatalLoginError) {
            fatalLoginClients.add(applywizz_id);
            log(applywizz_id, `Fatal Login Error detected! Dropping all remaining jobs for this client to save resources.`);
            for (let i = masterBacklog.length - 1; i >= 0; i--) {
                if (masterBacklog[i].applywizz_id === applywizz_id) {
                    masterBacklog.splice(i, 1);
                }
            }
        } else if (isRunActive) {
            const nextJobIndex = masterBacklog.findIndex(j => j.applywizz_id === applywizz_id);
            if (nextJobIndex !== -1) {
                const nextJob = masterBacklog.splice(nextJobIndex, 1)[0];
                const sched = computeNextJobSchedule(jobReason);

                nextJob.status = sched.status;
                nextJob.cooldown_until_ms = sched.cooldown_until_ms;
                nextJob.cooldown_until = sched.cooldown_until;

                jobQueue.push(nextJob);
                if (sched.skipCooldown) {
                    log(applywizz_id, `Next job pulled immediately as PENDING (skipped cooldown after no_apply_button).`);
                } else {
                    log(applywizz_id, `Next job pulled. On 20-30 min COOLDOWN until ${nextJob.cooldown_until}`);
                }
            }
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

async function ensureBrowserOpen() {
    if (!globalBrowser) {
        sysLog('Launching Chromium browser for active jobs...');
        const isHeadless = process.env.HEADLESS !== 'false';
        globalBrowser = await chromium.launch({ headless: isHeadless });
        isBrowserIdleClosed = false;
        jobsProcessedSinceRestart = 0;
    }
}

async function performBrowserRestart() {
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
    const isHeadless = process.env.HEADLESS !== 'false';
    globalBrowser = await chromium.launch({ headless: isHeadless });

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

    if (activeWorkers >= MAX_WORKERS) return;

    const nextJob = jobQueue.find(j => j.status === 'PENDING' && !activeUsers.has(j.applywizz_id));
    if (!nextJob) return;

    // Safeguard: Drop job immediately if client already reached 10 completed jobs
    if ((clientSuccessCounts[nextJob.applywizz_id] || 0) >= 10) {
        const idx = jobQueue.indexOf(nextJob);
        if (idx !== -1) jobQueue.splice(idx, 1);
        checkQueue();
        return;
    }

    // Ensure browser is launched if it was idle-closed
    if (!globalBrowser) {
        await ensureBrowserOpen();
    }

    activeUsers.add(nextJob.applywizz_id);
    activeWorkers++;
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
        let changed = false;
        const now = Date.now();

        for (const job of jobQueue) {
            if (job.status === 'COOLDOWN' && now >= job.cooldown_until_ms) {
                job.status = 'PENDING';
                job.cooldown_until = '';
                job.cooldown_until_ms = 0;
                changed = true;
                log(job.applywizz_id, `Cooldown finished! Job is now PENDING.`);
            }
        }

        if (changed) {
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
    if (backlogPollerInterval) {
        clearInterval(backlogPollerInterval);
        backlogPollerInterval = null;
    }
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

    if (currentRunId) {
        try {
            const stats = await queryDB(`
                SELECT 
                    COUNT(*) FILTER (WHERE status = 'Completed') as completed,
                    COUNT(*) FILTER (WHERE status != 'Completed') as failed
                FROM dicev2_applied_jobs WHERE run_id = $1
            `, [currentRunId]);
            await queryDB(`
                UPDATE dicev2_runs 
                SET status = 'completed', 
                    ended_at = CURRENT_TIMESTAMP,
                    total_completed = $2,
                    total_failed = $3
                WHERE run_id = $1
            `, [currentRunId, parseInt(stats[0]?.completed || 0, 10), parseInt(stats[0]?.failed || 0, 10)]);
            sysLog(`[RUN] Finalized run session: ${currentRunId} (${stats[0]?.completed} completed, ${stats[0]?.failed} failed)`);

            try {
                const clientBreakdown = await queryDB(`
                    SELECT
                        j.applywizz_id,
                        COALESCE(MAX(c.full_name), '') as full_name,
                        COUNT(*) FILTER (WHERE j.status = 'Completed')::int as completed_count,
                        COUNT(*) FILTER (WHERE j.status != 'Completed')::int as failed_count,
                        STRING_AGG(DISTINCT NULLIF(j.reason, ''), ', ') FILTER (WHERE j.status != 'Completed') as failure_reasons
                    FROM dicev2_applied_jobs j
                    LEFT JOIN clients_additional_info c ON j.applywizz_id = c.applywizz_id
                    WHERE j.run_id = $1
                    GROUP BY j.applywizz_id
                    ORDER BY completed_count DESC, failed_count DESC, j.applywizz_id ASC
                `, [currentRunId]);
                const clientsWithApplied = clientBreakdown.filter(r => r.completed_count >= 1).length;
                const totalApplications = parseInt(stats[0]?.completed || 0, 10);
                const totalFailed = parseInt(stats[0]?.failed || 0, 10);
                const stopMail = formatStopReportMail({
                    runId: currentRunId,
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
        currentRunId = null;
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

// --- AZURE SCRAPED JOBS SYNC ---
let isAzureSyncing = false;
async function syncScrapedJobsFromAzure(hoursBack = 24) {
    if (!process.env.AZURE_DATABASE_URL) {
        sysLog('[AZURE-SYNC] Notice: AZURE_DATABASE_URL is not set. Skipping sync.');
        return { totalFetched: 0, insertedCount: 0, skipped: true };
    }
    if (isAzureSyncing) {
        sysLog('[AZURE-SYNC] Sync already in progress. Skipping concurrent execution.');
        return { inProgress: true };
    }

    isAzureSyncing = true;
    const startTime = Date.now();
    const azurePool = new Pool({
        connectionString: process.env.AZURE_DATABASE_URL,
        ssl: { rejectUnauthorized: false }
    });

    const COLS = [
        'id', 'url', 'title', 'company', 'applywizz_id', 'company_email',
        'scraped_at', 'preflight_status', 'description', 'location', 'job_type',
        'scraped_experience', 'search_keyword', 'search_location', 'posted_at', 'updated_at'
    ];

    try {
        sysLog(`[AZURE-SYNC] Pulling scraped jobs from Azure (past ${hoursBack} hours)...`);
        const azureRes = await azurePool.query(`
            SELECT ${COLS.join(', ')}
            FROM dice_scraped_jobs
            WHERE scraped_at > NOW() - INTERVAL '${parseInt(hoursBack, 10)} hours'
            ORDER BY scraped_at ASC;
        `);

        const rows = azureRes.rows;
        sysLog(`[AZURE-SYNC] Fetched ${rows.length} rows from Azure.`);
        if (rows.length === 0) {
            return { totalFetched: 0, insertedCount: 0, duration_seconds: 0 };
        }

        const BATCH_SIZE = 200;
        let totalInserted = 0;

        for (let i = 0; i < rows.length; i += BATCH_SIZE) {
            const chunk = rows.slice(i, i + BATCH_SIZE);
            const valuesList = [];
            const flatParams = [];
            let pIdx = 1;

            for (const row of chunk) {
                const rowPlaceholders = [];
                for (const col of COLS) {
                    rowPlaceholders.push(`$${pIdx++}`);
                    flatParams.push(row[col]);
                }
                valuesList.push(`(${rowPlaceholders.join(', ')})`);
            }

            const insertQuery = `
                INSERT INTO dice_scraped_jobs (${COLS.join(', ')})
                VALUES ${valuesList.join(', ')}
                ON CONFLICT (url, applywizz_id) DO NOTHING
                RETURNING id;
            `;

            const res = await queryDB(insertQuery, flatParams);
            totalInserted += (res && res.length) ? res.length : 0;
        }

        const durationSeconds = ((Date.now() - startTime) / 1000).toFixed(1);
        sysLog(`[AZURE-SYNC] Successfully synced ${totalInserted} new jobs (out of ${rows.length} fetched) into Supabase in ${durationSeconds}s.`);
        return { totalFetched: rows.length, insertedCount: totalInserted, duration_seconds: durationSeconds };
    } catch (err) {
        sysLog(`[AZURE-SYNC] Error syncing from Azure: ${err.message}`);
        return { totalFetched: 0, insertedCount: 0, error: err.message };
    } finally {
        await azurePool.end().catch(() => { });
        isAzureSyncing = false;
    }
}

async function pollAndIngestNewJobs() {
    if (!isRunActive || !isWithinOperatingHours()) return;
    try {
        sysLog('[POLLER] Running 30-minute background check for newly scraped jobs...');

        const freshJobs = await queryDB(`
            SELECT d.url, d.applywizz_id, d.title as job_name, d.company,
                   COALESCE(cred.selected_email, c.company_email) as email_id,
                   cred.dice_password as custom_password
            FROM dice_scraped_jobs d
            JOIN clients_additional_info c ON d.applywizz_id = c.applywizz_id
            LEFT JOIN dicev2_client_credentials cred ON d.applywizz_id = cred.applywizz_id
            WHERE d.scraped_at > NOW() - INTERVAL '24 hours'
              AND d.applywizz_id NOT IN (SELECT applywizz_id FROM trigger_client WHERE status = 'purged')
              AND d.applywizz_id NOT IN (SELECT applywizz_id FROM dicev2_blacklisted_clients)
              AND NOT EXISTS (
                  SELECT 1 FROM dicev2_applied_jobs a 
                  WHERE a.url = d.url AND a.applywizz_id = d.applywizz_id
              );
        `);

        const existingKeys = buildExistingJobKeys(jobQueue, masterBacklog);

        const todayCountsMap = await getTodayCompletedCountsMap();
        for (const [uid, count] of todayCountsMap.entries()) {
            clientSuccessCounts[uid] = Math.max(clientSuccessCounts[uid] || 0, count);
        }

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
            if (jobQueue.length === 0 && masterBacklog.length === 0 && activeWorkers === 0) {
                consecutiveEmptyPolls++;
                sysLog(`[POLLER] Queues are empty. Consecutive empty checks: ${consecutiveEmptyPolls}/2.`);
                if (consecutiveEmptyPolls >= 2) {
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

        let maxId = Math.max(
            0,
            ...jobQueue.map(j => j.id || 0),
            ...masterBacklog.map(j => j.id || 0)
        );

        for (const row of newJobs) {
            const client = precheckedClients.find(c => c.applywizz_id === row.applywizz_id);
            masterBacklog.push({
                id: ++maxId,
                applywizz_id: row.applywizz_id,
                email_id: row.email_id,
                password: row.custom_password || (clientCredentialsMap.get(row.applywizz_id)?.dice_password) || process.env.DICE_PASSWORD,
                zoho_connected: client ? client.zoho_connected : false,
                url: row.url,
                job_name: row.job_name,
                company: row.company,
                status: 'PENDING',
                cooldown_until: '',
                cooldown_until_ms: 0
            });
        }

        // Promote 1 job into jobQueue for any eligible client who currently has NO job in jobQueue
        let promotedCount = 0;
        const clientsInQueue = new Set(jobQueue.map(j => j.applywizz_id));
        const uniqueBacklogUsers = [...new Set(masterBacklog.map(j => j.applywizz_id))];

        for (const uid of uniqueBacklogUsers) {
            if ((clientSuccessCounts[uid] || 0) >= 10) continue;
            if (fatalLoginClients.has(uid)) continue;
            if (clientsInQueue.has(uid)) continue;

            const nextIdx = masterBacklog.findIndex(j => j.applywizz_id === uid);
            if (nextIdx !== -1) {
                const job = masterBacklog.splice(nextIdx, 1)[0];
                jobQueue.push(job);
                clientsInQueue.add(uid);
                promotedCount++;
            }
        }

        if (promotedCount > 0) {
            sysLog(`[POLLER] Promoted ${promotedCount} jobs directly to live queue for idle clients.`);
        }

        await syncMasterBacklog();
        await syncLiveQueue();
        await getOrCreateDailyRun();

        if (jobQueue.some(j => j.status === 'PENDING')) {
            await ensureBrowserOpen();
            checkQueue();
        }
    } catch (err) {
        sysLog(`[POLLER ERROR] Error during background backlog polling: ${err.message}`);
    }
}

// --- INITIALIZATION ---
async function initializeDatabase() {
    sysLog('Initializing PostgreSQL tables if not exist...');
    await queryDB(`
        CREATE TABLE IF NOT EXISTS dicev2_sessions (
            email_id VARCHAR PRIMARY KEY,
            session_state JSONB
        );
        CREATE TABLE IF NOT EXISTS dicev2_live_queue (
            id SERIAL PRIMARY KEY,
            applywizz_id VARCHAR,
            url VARCHAR,
            status VARCHAR,
            cooldown_until VARCHAR
        );
        CREATE TABLE IF NOT EXISTS dicev2_master_backlog (
            id SERIAL PRIMARY KEY,
            applywizz_id VARCHAR,
            email_id VARCHAR,
            url VARCHAR
        );
        CREATE TABLE IF NOT EXISTS dicev2_applied_jobs (
            id SERIAL PRIMARY KEY,
            applywizz_id VARCHAR,
            url VARCHAR,
            name VARCHAR,
            company VARCHAR,
            status VARCHAR,
            reason VARCHAR,
            time TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            email_proof JSONB,
            screenshot TEXT
        );
        ALTER TABLE dicev2_applied_jobs ADD COLUMN IF NOT EXISTS screenshot TEXT;
        ALTER TABLE dicev2_applied_jobs ADD COLUMN IF NOT EXISTS run_id VARCHAR;
        CREATE TABLE IF NOT EXISTS dicev2_runs (
            id SERIAL PRIMARY KEY,
            run_id VARCHAR UNIQUE NOT NULL,
            name VARCHAR NOT NULL,
            run_type VARCHAR DEFAULT 'scheduled',
            status VARCHAR DEFAULT 'running',
            started_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
            ended_at TIMESTAMP WITH TIME ZONE,
            target_date DATE NOT NULL,
            total_completed INT DEFAULT 0,
            total_failed INT DEFAULT 0,
            created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS idx_dicev2_runs_started_at ON dicev2_runs (started_at DESC);
        CREATE INDEX IF NOT EXISTS idx_dicev2_applied_jobs_run_id ON dicev2_applied_jobs (run_id);
        CREATE TABLE IF NOT EXISTS dicev2_logs (
            id SERIAL PRIMARY KEY,
            applywizz_id VARCHAR,
            message TEXT,
            time TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        ); 
        CREATE TABLE IF NOT EXISTS dicev2_client_counters (
            applywizz_id VARCHAR PRIMARY KEY,
            completed_count INT DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS trigger_client (
            applywizz_id VARCHAR PRIMARY KEY,
            status VARCHAR,
            triggered_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS dicev2_blacklisted_clients (
            applywizz_id VARCHAR PRIMARY KEY,
            reason TEXT DEFAULT 'Manually excluded',
            created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS dicev2_client_credentials (
            applywizz_id VARCHAR PRIMARY KEY,
            selected_email VARCHAR NOT NULL,
            email_type VARCHAR DEFAULT 'company',
            dice_password VARCHAR,
            zoho_connected BOOLEAN DEFAULT FALSE,
            updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
        );
        ALTER TABLE clients_additional_info ADD COLUMN IF NOT EXISTS personal_email VARCHAR;
    `);

    try {
        const blRows = await queryDB("SELECT applywizz_id FROM dicev2_blacklisted_clients");
        blacklistedClients.clear();
        for (const r of blRows) {
            blacklistedClients.add(r.applywizz_id);
        }
        if (blacklistedClients.size > 0) {
            sysLog(`Loaded ${blacklistedClients.size} blacklisted client(s) into memory: ${Array.from(blacklistedClients).join(', ')}`);
        }
    } catch (e) {
        sysLog(`Warning: Failed to load blacklisted clients on startup: ${e.message}`);
    }

    try {
        const credRows = await queryDB("SELECT applywizz_id, selected_email, email_type, dice_password, zoho_connected FROM dicev2_client_credentials");
        clientCredentialsMap.clear();
        for (const r of credRows) {
            clientCredentialsMap.set(r.applywizz_id, {
                selected_email: r.selected_email,
                email_type: r.email_type,
                dice_password: r.dice_password,
                zoho_connected: r.zoho_connected
            });
        }
        if (clientCredentialsMap.size > 0) {
            sysLog(`Loaded ${clientCredentialsMap.size} client credential override(s) into memory.`);
        }
    } catch (e) {
        sysLog(`Warning: Failed to load client credentials on startup: ${e.message}`);
    }

    try {
        const purgedRows = await queryDB("SELECT applywizz_id FROM trigger_client WHERE status = 'purged'");
        for (const r of purgedRows) {
            purgedClientsToday.add(r.applywizz_id);
        }
        if (purgedClientsToday.size > 0) {
            sysLog(`Loaded ${purgedClientsToday.size} previously purged client(s) into memory: ${Array.from(purgedClientsToday).join(', ')}`);
        }
    } catch (e) {
        sysLog(`Warning: Failed to load purged clients on startup: ${e.message}`);
    }
}

let clientSuccessCounts = {};
const purgedClientsToday = new Set();
const blacklistedClients = new Set();
const clientCredentialsMap = new Map();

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
            return;
        }

        // Deduplicate against active memory per (applywizz_id, url)
        const existingKeys = buildExistingJobKeys(jobQueue, masterBacklog);
        const newJobs = filterUnqueuedJobs(rawJobs, existingKeys);

        if (newJobs.length === 0) {
            sysLog('[MERGE] All remaining jobs are already in memory. Continuing.');
            return;
        }

        const clientsToPrecheck = newJobs.map(r => ({ email_id: r.email_id, applywizz_id: r.applywizz_id }));
        const precheckedClients = await precheckZohoConnections(clientsToPrecheck);
        const todayCountsMap = await getTodayCompletedCountsMap();
        for (const [uid, count] of todayCountsMap.entries()) {
            clientSuccessCounts[uid] = Math.max(clientSuccessCounts[uid] || 0, count);
        }

        let maxId = Math.max(0, ...jobQueue.map(j => j.id || 0), ...masterBacklog.map(j => j.id || 0));
        for (const row of newJobs) {
            const todayCount = todayCountsMap.get(row.applywizz_id) || 0;
            if (todayCount >= 10) continue;

            const client = precheckedClients.find(c => c.applywizz_id === row.applywizz_id);
            masterBacklog.push({
                id: ++maxId,
                applywizz_id: row.applywizz_id,
                email_id: row.email_id,
                password: row.custom_password || (clientCredentialsMap.get(row.applywizz_id)?.dice_password) || process.env.DICE_PASSWORD,
                zoho_connected: client ? client.zoho_connected : false,
                url: row.url,
                job_name: row.job_name,
                company: row.company,
                status: 'PENDING',
                cooldown_until: '',
                cooldown_until_ms: 0
            });
        }

        // Promote exactly 1 job per remaining client who has 0 jobs in jobQueue
        const uniqueRemainingUsers = [...new Set(newJobs.map(j => j.applywizz_id))];
        for (const uid of uniqueRemainingUsers) {
            const hasInQueue = jobQueue.some(j => j.applywizz_id === uid);
            if (!hasInQueue) {
                const nextIdx = masterBacklog.findIndex(j => j.applywizz_id === uid);
                if (nextIdx !== -1) {
                    jobQueue.push(masterBacklog.splice(nextIdx, 1)[0]);
                }
            }
        }

        await syncMasterBacklog();
        await syncLiveQueue();
        await getOrCreateDailyRun();

        if (!globalBrowser) {
            sysLog('[MERGE] Launching Chromium browser for merged clients...');
            const isHeadless = process.env.HEADLESS !== 'false';
            globalBrowser = await chromium.launch({ headless: isHeadless });
        }

        checkQueue();
        sysLog(`[MERGE] Merged ${newJobs.length} fresh jobs for remaining clients. Active queue size: ${jobQueue.length}, Backlog: ${masterBacklog.length}`);
        return;
    }

    sysLog('=== STARTING SCHEDULED JOB RUN (FRESH MODE) ===');
    isRunActive = true;
    consecutiveEmptyPolls = 0;
    fatalLoginClients.clear();
    isBrowserIdleClosed = false;

    // Start 30-minute background backlog scraper poller
    if (backlogPollerInterval) clearInterval(backlogPollerInterval);
    backlogPollerInterval = setInterval(pollAndIngestNewJobs, 30 * 60 * 1000);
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

    let jobIdCounter = 1;
    for (const row of rawJobs) {
        const todayCount = todayCountsMap.get(row.applywizz_id) || 0;
        if (todayCount >= 10) continue;

        const client = precheckedClients.find(c => c.applywizz_id === row.applywizz_id);
        masterBacklog.push({
            id: jobIdCounter++,
            applywizz_id: row.applywizz_id,
            email_id: row.email_id,
            password: row.custom_password || (clientCredentialsMap.get(row.applywizz_id)?.dice_password) || process.env.DICE_PASSWORD,
            zoho_connected: client ? client.zoho_connected : false,
            url: row.url,
            job_name: row.job_name,
            company: row.company,
            status: 'PENDING',
            cooldown_until: '',
            cooldown_until_ms: 0
        });
    }

    // 3. Initialize the Dashboard (Exactly 1 job per unique user)
    const uniqueUsers = [...new Set(masterBacklog.map(j => j.applywizz_id))];
    for (const uid of uniqueUsers) {
        const nextIdx = masterBacklog.findIndex(j => j.applywizz_id === uid);
        if (nextIdx !== -1) {
            const job = masterBacklog.splice(nextIdx, 1)[0];
            jobQueue.push(job);
        }
    }

    await syncMasterBacklog();
    await syncLiveQueue();
    startCooldownEngine();

    sysLog('Launching global Chromium browser...');
    const isHeadless = process.env.HEADLESS !== 'false';
    globalBrowser = await chromium.launch({ headless: isHeadless });

    sysLog('Starting Queue Manager...');
    checkQueue();
}

async function pollClientStatusApi() {
    if (process.env.ENABLE_STATUS_POLLER === 'false') {
        return;
    }
    const apiUrl = process.env.CLIENT_STATUS_API_URL;
    if (!apiUrl) return;

    try {
        // Only poll during scheduled days and between 10:00 AM IST and 11:00 PM IST (complete standby on non-scheduled days and overnight)
        if (!isWithinStatusPollerHours()) {
            return;
        }

        sysLog(`[STATUS-POLLER] Checking client status API: ${apiUrl}...`);
        const response = await fetch(apiUrl);
        if (!response.ok) {
            sysLog(`[STATUS-POLLER] API returned HTTP ${response.status}`);
            return;
        }

        const data = await response.json();
        const clientList = data.clients || (Array.isArray(data) ? data : []);
        if (!Array.isArray(clientList) || clientList.length === 0) return;

        const completedClients = clientList.filter(item =>
            item.applywizz_id &&
            item.status &&
            item.status.trim().toLowerCase() === 'completed'
        );

        if (completedClients.length === 0) return;

        const existingRecords = await queryDB('SELECT applywizz_id FROM trigger_client');
        const triggeredSet = new Set(existingRecords.map(r => r.applywizz_id));

        const newlyCompleted = completedClients.filter(c => !triggeredSet.has(c.applywizz_id));
        if (newlyCompleted.length === 0) return;

        sysLog(`[STATUS-POLLER] Found ${newlyCompleted.length} new completed client(s): ${newlyCompleted.map(c => c.applywizz_id).join(', ')}`);

        let newlyAddedJobsCount = 0;
        for (const clientItem of newlyCompleted) {
            if (!isWithinStatusPollerHours()) {
                sysLog('[STATUS-POLLER] 11:00 PM IST status cutoff or inactive schedule reached during candidate loop. Aborting loop.');
                break;
            }
            const uid = clientItem.applywizz_id;
            if (blacklistedClients.has(uid)) {
                sysLog(`[STATUS-POLLER] Client ${uid} is blacklisted. Skipping.`);
                continue;
            }
            const todayCount = await getTodayClientCompletedCount(uid);
            clientSuccessCounts[uid] = Math.max(clientSuccessCounts[uid] || 0, todayCount);

            if (todayCount >= 10) {
                sysLog(`[STATUS-POLLER] Client ${uid} already completed ${todayCount} jobs today (cap reached). Skipping.`);
                await queryDB('INSERT INTO trigger_client (applywizz_id, status) VALUES ($1, $2) ON CONFLICT (applywizz_id) DO NOTHING', [uid, 'capped']);
                continue;
            }

            await queryDB('INSERT INTO trigger_client (applywizz_id, status) VALUES ($1, $2) ON CONFLICT (applywizz_id) DO UPDATE SET status = EXCLUDED.status', [uid, clientItem.status]);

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
            `, [uid]);

            if (jobs.length === 0) continue;

            const existingKeys = buildExistingJobKeys(jobQueue, masterBacklog);
            const freshJobs = filterUnqueuedJobs(jobs, existingKeys);
            if (freshJobs.length === 0) continue;

            // Only queue up to remaining quota for today
            const remainingQuota = 10 - todayCount;
            const jobsToQueue = freshJobs.slice(0, remainingQuota);

            const prechecked = await precheckZohoConnections([{ email_id: jobsToQueue[0].email_id, applywizz_id: uid }]);
            const zohoConn = prechecked[0]?.zoho_connected || false;

            let maxId = Math.max(0, ...jobQueue.map(j => j.id || 0), ...masterBacklog.map(j => j.id || 0));
            for (const j of jobsToQueue) {
                masterBacklog.push({
                    id: ++maxId,
                    applywizz_id: uid,
                    email_id: j.email_id,
                    password: j.custom_password || (clientCredentialsMap.get(uid)?.dice_password) || process.env.DICE_PASSWORD,
                    zoho_connected: zohoConn,
                    url: j.url,
                    job_name: j.job_name,
                    company: j.company,
                    status: 'PENDING',
                    cooldown_until: '',
                    cooldown_until_ms: 0
                });
            }

            const hasInQueue = jobQueue.some(j => j.applywizz_id === uid);
            if (!hasInQueue) {
                const nextIdx = masterBacklog.findIndex(j => j.applywizz_id === uid);
                if (nextIdx !== -1) {
                    jobQueue.push(masterBacklog.splice(nextIdx, 1)[0]);
                }
            }

            newlyAddedJobsCount += jobsToQueue.length;
        }

        if (newlyAddedJobsCount > 0) {
            if (!isWithinOperatingHours()) {
                sysLog('[STATUS-POLLER] Operating cutoff reached before activating jobs. Aborting activation.');
                return;
            }

            await syncMasterBacklog();
            await syncLiveQueue();

            isRunActive = true;
            isBrowserIdleClosed = false;
            consecutiveEmptyPolls = 0;

            if (!globalBrowser) {
                sysLog('[STATUS-POLLER] Launching Chromium browser for triggered clients...');
                const isHeadless = process.env.HEADLESS !== 'false';
                globalBrowser = await chromium.launch({ headless: isHeadless });
            }

            if (!cooldownTimer) startCooldownEngine();
            if (!backlogPollerInterval) backlogPollerInterval = setInterval(pollAndIngestNewJobs, 30 * 60 * 1000);

            checkQueue();
            sysLog(`[STATUS-POLLER] Successfully queued ${newlyAddedJobsCount} jobs. Active queue size: ${jobQueue.length}, Backlog: ${masterBacklog.length}`);
        }
    } catch (err) {
        sysLog(`[STATUS-POLLER] Error: ${err.message}`);
    }
}

// --- EXPRESS DASHBOARD SERVER ---
const express = require('express');
const cors = require('cors');
const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

app.post('/api/auth/login', async (req, res) => {
    try {
        const { username, password } = req.body || {};
        const expectedUser = (process.env.DASHBOARD_USERNAME || 'admin').trim();
        const expectedPass = (process.env.DASHBOARD_PASSWORD || 'applywizz2026').trim();
        const inputUser = (username ? String(username) : '').trim();
        const inputPass = (password ? String(password) : '').trim();

        if (inputUser === expectedUser && inputPass === expectedPass) {
            return res.json({ success: true, token: 'applywizz-session-token' });
        }
        return res.status(401).json({ error: 'Invalid username or password' });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

const TZ_MAP = {
    IST: 'Asia/Kolkata',
    UTC: 'UTC',
    EST: 'America/New_York',
    CST: 'America/Chicago',
    PST: 'America/Los_Angeles'
};

function getTimeFilter(from, to, tzKey, startIdx = 1) {
    if (!from || !to) return { clause: "", params: [] };
    const tzName = TZ_MAP[tzKey] || 'Asia/Kolkata';
    return {
        clause: `(time AT TIME ZONE 'UTC' AT TIME ZONE $${startIdx}) >= $${startIdx + 1}::timestamp AND (time AT TIME ZONE 'UTC' AT TIME ZONE $${startIdx}) <= $${startIdx + 2}::timestamp`,
        params: [tzName, from, to]
    };
}

// --- RUNS API ---
app.get('/api/runs', async (req, res) => {
    try {
        const runs = await queryDB(`
            SELECT 
                r.id,
                r.run_id,
                r.name,
                r.run_type,
                r.status,
                r.started_at,
                r.ended_at,
                r.target_date,
                COALESCE(j.completed, r.total_completed) as total_completed,
                COALESCE(j.failed, r.total_failed) as total_failed
            FROM dicev2_runs r
            LEFT JOIN (
                SELECT 
                    run_id,
                    COUNT(*) FILTER (WHERE status = 'Completed') as completed,
                    COUNT(*) FILTER (WHERE status != 'Completed') as failed
                FROM dicev2_applied_jobs
                WHERE run_id IS NOT NULL
                GROUP BY run_id
            ) j ON r.run_id = j.run_id
            ORDER BY r.started_at DESC
            LIMIT 50
        `);
        res.json(runs);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// --- ANALYTICS APIS FOR GRAPHS ---
app.get('/api/analytics/daily', async (req, res) => {
    try {
        const { from, to, tz = 'IST' } = req.query;
        const tzName = TZ_MAP[tz] || 'Asia/Kolkata';

        let timeCondition = "status = 'Completed'";
        const params = [tzName];
        if (from && to) {
            timeCondition += ` AND (time AT TIME ZONE 'UTC' AT TIME ZONE $1) >= $2::timestamp AND (time AT TIME ZONE 'UTC' AT TIME ZONE $1) <= $3::timestamp`;
            params.push(from, to);
        }

        const rows = await queryDB(`
            SELECT 
                TO_CHAR((time AT TIME ZONE 'UTC' AT TIME ZONE $1), 'YYYY-MM-DD') as day,
                COUNT(*)::int as count,
                COUNT(DISTINCT applywizz_id)::int as clients
            FROM dicev2_applied_jobs
            WHERE ${timeCondition}
            GROUP BY day
            ORDER BY day ASC
        `, params);

        res.json(rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/analytics/hourly', async (req, res) => {
    try {
        const { date, tz = 'IST', run_id } = req.query;
        const tzName = TZ_MAP[tz] || 'Asia/Kolkata';

        if (run_id) {
            const rows = await queryDB(`
                SELECT 
                    EXTRACT(HOUR FROM (time AT TIME ZONE 'UTC' AT TIME ZONE $1))::int as hour,
                    COUNT(*)::int as count,
                    COUNT(DISTINCT applywizz_id)::int as clients
                FROM dicev2_applied_jobs
                WHERE status = 'Completed' AND run_id = $2
                GROUP BY hour
                ORDER BY hour ASC
            `, [tzName, run_id]);

            const statsByHour = {};
            for (const r of rows) {
                statsByHour[r.hour] = { count: r.count, clients: r.clients };
            }

            // Sequential 9-hour timeline for the run: 5 PM to 2 AM
            const runHours = [
                { sqlHour: 17, label: '5 PM', displayRange: '5:00 PM - 6:00 PM' },
                { sqlHour: 18, label: '6 PM', displayRange: '6:00 PM - 7:00 PM' },
                { sqlHour: 19, label: '7 PM', displayRange: '7:00 PM - 8:00 PM' },
                { sqlHour: 20, label: '8 PM', displayRange: '8:00 PM - 9:00 PM' },
                { sqlHour: 21, label: '9 PM', displayRange: '9:00 PM - 10:00 PM' },
                { sqlHour: 22, label: '10 PM', displayRange: '10:00 PM - 11:00 PM' },
                { sqlHour: 23, label: '11 PM', displayRange: '11:00 PM - 12:00 AM' },
                { sqlHour: 0, label: '12 AM', displayRange: '12:00 AM - 1:00 AM' },
                { sqlHour: 1, label: '1 AM', displayRange: '1:00 AM - 2:00 AM' }
            ];

            const hourlyData = runHours.map((slot, idx) => ({
                hour: idx + 1,
                label: slot.label,
                displayRange: slot.displayRange,
                count: statsByHour[slot.sqlHour]?.count || 0,
                clients: statsByHour[slot.sqlHour]?.clients || 0
            }));

            return res.json(hourlyData);
        }

        if (!date) {
            return res.status(400).json({ error: 'date or run_id query parameter is required (YYYY-MM-DD)' });
        }

        const rows = await queryDB(`
            SELECT 
                EXTRACT(HOUR FROM (time AT TIME ZONE 'UTC' AT TIME ZONE $1))::int as hour,
                COUNT(*)::int as count,
                COUNT(DISTINCT applywizz_id)::int as clients
            FROM dicev2_applied_jobs
            WHERE status = 'Completed'
              AND (time AT TIME ZONE 'UTC' AT TIME ZONE $1)::date = $2::date
            GROUP BY hour
            ORDER BY hour ASC
        `, [tzName, date]);

        const statsByHour = {};
        for (const r of rows) {
            statsByHour[r.hour] = { count: r.count, clients: r.clients };
        }

        const hourlyData = [
            {
                hour: 0,
                label: '0:00',
                displayRange: '0:00 (Start of Day)',
                count: 0,
                clients: 0
            }
        ];
        for (let h = 1; h <= 24; h++) {
            const sqlHour = h - 1;
            hourlyData.push({
                hour: h,
                label: `${h}:00`,
                displayRange: `${sqlHour}:00 - ${h}:00`,
                count: statsByHour[sqlHour]?.count || 0,
                clients: statsByHour[sqlHour]?.clients || 0
            });
        }

        res.json(hourlyData);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// --- UNIFIED GRAPH DATA API (JSON & XML BY URL EXTENSION) ---
async function handleGraphData(req, res, format = 'json') {
    try {
        const tz = (req.query.tz || 'IST').toUpperCase();
        const tzName = TZ_MAP[tz] || 'Asia/Kolkata';

        // Current date in target timezone (YYYY-MM-DD)
        const todayStr = new Intl.DateTimeFormat('en-CA', {
            timeZone: tzName,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit'
        }).format(new Date());

        // Default range: 1st of current month to today
        const defaultFrom = todayStr.slice(0, 8) + '01';
        const fromStr = (req.query.from || defaultFrom).slice(0, 10);
        const toStr = (req.query.to || todayStr).slice(0, 10);

        // Target date for hourly graph: defaults to today
        const targetDate = (req.query.date || req.query.hourly_date || todayStr).slice(0, 10);

        // 1. Daily Histogram Data
        const dailyRows = await queryDB(`
            SELECT 
                TO_CHAR((time AT TIME ZONE 'UTC' AT TIME ZONE $1), 'YYYY-MM-DD') as day,
                COUNT(*)::int as count,
                COUNT(DISTINCT applywizz_id)::int as clients
            FROM dicev2_applied_jobs
            WHERE status = 'Completed'
              AND (time AT TIME ZONE 'UTC' AT TIME ZONE $1) >= $2::timestamp
              AND (time AT TIME ZONE 'UTC' AT TIME ZONE $1) <= $3::timestamp
            GROUP BY day
            ORDER BY day ASC
        `, [tzName, `${fromStr} 00:00:00`, `${toStr} 23:59:59`]);

        const dailyMap = new Map();
        for (const r of dailyRows) {
            dailyMap.set(r.day, { count: r.count, clients: r.clients });
        }

        // Fill continuous days
        const populatedDaily = [];
        const [sy, sm, sd] = fromStr.split('-').map(Number);
        const [ey, em, ed] = toStr.split('-').map(Number);
        let curr = new Date(sy, sm - 1, sd, 12, 0, 0);
        const end = new Date(ey, em - 1, ed, 12, 0, 0);

        let totalCompletedJobs = 0;
        let peakDay = { date: null, completedJobs: 0, activeClients: 0 };

        while (curr <= end) {
            const y = curr.getFullYear();
            const m = String(curr.getMonth() + 1).padStart(2, '0');
            const d = String(curr.getDate()).padStart(2, '0');
            const dStr = `${y}-${m}-${d}`;
            const entry = dailyMap.get(dStr) || { count: 0, clients: 0 };

            totalCompletedJobs += entry.count;
            if (entry.count > peakDay.completedJobs) {
                peakDay = { date: dStr, completedJobs: entry.count, activeClients: entry.clients };
            }

            populatedDaily.push({
                date: dStr,
                completedJobs: entry.count,
                activeClients: entry.clients
            });
            curr.setDate(curr.getDate() + 1);
        }

        // 2. Unique Clients Count across the range
        const totalClientsRow = await queryDB(`
            SELECT COUNT(DISTINCT applywizz_id)::int as total_clients
            FROM dicev2_applied_jobs
            WHERE status = 'Completed'
              AND (time AT TIME ZONE 'UTC' AT TIME ZONE $1) >= $2::timestamp
              AND (time AT TIME ZONE 'UTC' AT TIME ZONE $1) <= $3::timestamp
        `, [tzName, `${fromStr} 00:00:00`, `${toStr} 23:59:59`]);
        const totalUniqueClients = totalClientsRow[0]?.total_clients || 0;

        // 3. Hourly 24-Hour Distribution for targetDate
        const hourlyRows = await queryDB(`
            SELECT 
                EXTRACT(HOUR FROM (time AT TIME ZONE 'UTC' AT TIME ZONE $1))::int as hour,
                COUNT(*)::int as count,
                COUNT(DISTINCT applywizz_id)::int as clients
            FROM dicev2_applied_jobs
            WHERE status = 'Completed'
              AND (time AT TIME ZONE 'UTC' AT TIME ZONE $1)::date = $2::date
            GROUP BY hour
            ORDER BY hour ASC
        `, [tzName, targetDate]);

        const hourlyMap = {};
        for (const r of hourlyRows) {
            hourlyMap[r.hour] = { count: r.count, clients: r.clients };
        }

        let totalHourlyJobs = 0;
        let peakHour = { hour: '0:00', timeRange: '0:00', completedJobs: 0, activeClients: 0 };
        const hours = [
            {
                hour: 0,
                label: '0:00',
                timeRange: '0:00 (Start of Day)',
                completedJobs: 0,
                activeClients: 0
            }
        ];
        for (let h = 1; h <= 24; h++) {
            const sqlHour = h - 1;
            const hCount = hourlyMap[sqlHour]?.count || 0;
            const hClients = hourlyMap[sqlHour]?.clients || 0;
            totalHourlyJobs += hCount;

            if (hCount > peakHour.completedJobs) {
                peakHour = { hour: `${h}:00`, timeRange: `${sqlHour}:00 - ${h}:00`, completedJobs: hCount, activeClients: hClients };
            }

            hours.push({
                hour: h,
                label: `${h}:00`,
                timeRange: `${sqlHour}:00 - ${h}:00`,
                completedJobs: hCount,
                activeClients: hClients
            });
        }

        const dailyDaysCount = populatedDaily.length || 1;
        const dailyAverageJobs = parseFloat((totalCompletedJobs / dailyDaysCount).toFixed(1));
        const nowIso = new Date().toISOString();

        if (format === 'xml') {
            const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Analytics timezone="${tz}" generatedAt="${nowIso}">
  <Parameters>
    <From>${fromStr}</From>
    <To>${toStr}</To>
    <Date>${targetDate}</Date>
    <Timezone>${tz}</Timezone>
  </Parameters>
  <Summary>
    <TotalCompletedJobs>${totalCompletedJobs}</TotalCompletedJobs>
    <TotalUniqueClients>${totalUniqueClients}</TotalUniqueClients>
    <DailyAverageJobs>${dailyAverageJobs}</DailyAverageJobs>
    <PeakDay date="${peakDay.date || ''}" completedJobs="${peakDay.completedJobs}" activeClients="${peakDay.activeClients}" />
  </Summary>
  <DailyHistogram from="${fromStr}" to="${toStr}" totalDays="${populatedDaily.length}">
${populatedDaily.map(d => `    <Day date="${d.date}">
      <CompletedJobs>${d.completedJobs}</CompletedJobs>
      <ActiveClients>${d.activeClients}</ActiveClients>
    </Day>`).join('\n')}
  </DailyHistogram>
  <HourlyDistribution date="${targetDate}" totalJobs="${totalHourlyJobs}">
    <PeakHour hour="${peakHour.hour}" completedJobs="${peakHour.completedJobs}" activeClients="${peakHour.activeClients}" />
${hours.map(h => `    <Hour index="${h.hour}" label="${h.label}" timeRange="${h.timeRange}">
      <CompletedJobs>${h.completedJobs}</CompletedJobs>
      <ActiveClients>${h.activeClients}</ActiveClients>
    </Hour>`).join('\n')}
  </HourlyDistribution>
</Analytics>`;

            res.type('application/xml');
            return res.send(xml);
        }

        // Default: JSON response
        return res.json({
            success: true,
            timezone: tz,
            generatedAt: nowIso,
            parameters: {
                from: fromStr,
                to: toStr,
                date: targetDate,
                tz
            },
            summary: {
                totalCompletedJobs,
                totalUniqueClients,
                dailyAverageJobs,
                peakDay: peakDay.completedJobs > 0 ? peakDay : null
            },
            dailyHistogram: {
                from: fromStr,
                to: toStr,
                totalDays: populatedDaily.length,
                days: populatedDaily
            },
            hourlyDistribution: {
                date: targetDate,
                totalJobs: totalHourlyJobs,
                peakHour: peakHour.completedJobs > 0 ? peakHour : null,
                hours
            }
        });
    } catch (err) {
        if (format === 'xml') {
            res.type('application/xml');
            return res.status(500).send(`<?xml version="1.0" encoding="UTF-8"?><Error><Message>${err.message}</Message></Error>`);
        }
        res.status(500).json({ error: err.message });
    }
}

app.get('/api/analytics/graph-data.json', (req, res) => handleGraphData(req, res, 'json'));
app.get('/api/analytics/graph-data.xml', (req, res) => handleGraphData(req, res, 'xml'));
app.get('/api/analytics/graph-data', (req, res) => {
    const format = req.query.format === 'xml' ? 'xml' : 'json';
    return handleGraphData(req, res, format);
});

app.get('/api/stats', async (req, res) => {
    try {
        const { from, to, tz = 'IST', run_id } = req.query;
        let timeFilter = "";
        let params = [];
        if (run_id) {
            timeFilter = `WHERE run_id = $1`;
            params = [run_id];
        } else if (from && to) {
            const filter = getTimeFilter(from, to, tz, 1);
            timeFilter = `WHERE ${filter.clause}`;
            params = filter.params;
        }

        // 1. Distinct active clients directly from clients_additional_info
        let activeClientsCount = 0;
        try {
            const activeRes = await queryDB("SELECT COUNT(DISTINCT applywizz_id) as count FROM clients_additional_info WHERE applywizz_id IS NOT NULL AND applywizz_id NOT IN (SELECT applywizz_id FROM dicev2_blacklisted_clients)");
            activeClientsCount = parseInt(activeRes[0]?.count || 0, 10);
        } catch (e) {
            console.error("Error fetching active clients count:", e.message);
        }

        // 2. Client list joined with counts in the date filter
        const clientsRes = await queryDB(`
            WITH client_jobs AS (
                SELECT 
                    applywizz_id, 
                    SUM(CASE WHEN status = 'Completed' THEN 1 ELSE 0 END) as completed_count,
                    SUM(CASE WHEN status = 'Completed' AND (reason ILIKE '%zoho%' OR (reason IS NOT NULL AND reason != '')) THEN 1 ELSE 0 END) as zoho_skipped_count,
                    SUM(CASE WHEN status = 'Completed' AND (reason IS NULL OR reason = '') THEN 1 ELSE 0 END) as clean_completed_count,
                    SUM(CASE WHEN status = 'Failed' AND (reason ILIKE '%no_apply_button%' OR reason ILIKE '%no apply button%') THEN 1 ELSE 0 END) as preflight_failed_count,
                    SUM(CASE WHEN status = 'Failed' AND (reason NOT ILIKE '%no_apply_button%' AND reason NOT ILIKE '%no apply button%' OR reason IS NULL) THEN 1 ELSE 0 END) as failed_count
                FROM dicev2_applied_jobs
                ${timeFilter}
                GROUP BY applywizz_id
            )
            SELECT 
                COALESCE(c.applywizz_id, j.applywizz_id) as applywizz_id,
                COALESCE(c.company_email, '') as company_email,
                COALESCE(
                    c.personal_email,
                    c.raw_payload->>'personal_email',
                    c.raw_payload->>'email',
                    ''
                ) as personal_email,
                COALESCE(cred.selected_email, c.company_email, '') as active_email,
                COALESCE(cred.email_type, 'company') as email_type,
                CASE WHEN cred.dice_password IS NOT NULL AND cred.dice_password != '' THEN true ELSE false END as has_custom_password,
                COALESCE(cred.zoho_connected, false) as zoho_connected,
                COALESCE(j.completed_count, 0) as completed_count,
                COALESCE(j.zoho_skipped_count, 0) as zoho_skipped_count,
                COALESCE(j.clean_completed_count, 0) as clean_completed_count,
                COALESCE(j.preflight_failed_count, 0) as preflight_failed_count,
                COALESCE(j.failed_count, 0) as failed_count
            FROM clients_additional_info c
            FULL OUTER JOIN client_jobs j ON c.applywizz_id = j.applywizz_id
            LEFT JOIN dicev2_client_credentials cred ON COALESCE(c.applywizz_id, j.applywizz_id) = cred.applywizz_id
            WHERE COALESCE(c.applywizz_id, j.applywizz_id) IS NOT NULL
              AND COALESCE(c.applywizz_id, j.applywizz_id) NOT IN (SELECT applywizz_id FROM dicev2_blacklisted_clients)
            ORDER BY completed_count DESC, failed_count DESC, applywizz_id ASC
        `, params);

        // 3. Overall Totals
        const totalRes = await queryDB(`
            SELECT 
                COALESCE(COUNT(DISTINCT CASE WHEN status = 'Completed' THEN applywizz_id END), 0) as clients_with_completed,
                COALESCE(SUM(CASE WHEN status = 'Completed' THEN 1 ELSE 0 END), 0) as total_completed,
                COALESCE(SUM(CASE WHEN status = 'Completed' AND (reason ILIKE '%zoho%' OR (reason IS NOT NULL AND reason != '')) THEN 1 ELSE 0 END), 0) as completed_zoho_skipped,
                COALESCE(SUM(CASE WHEN status = 'Completed' AND (reason IS NULL OR reason = '') THEN 1 ELSE 0 END), 0) as properly_completed,
                COALESCE(SUM(CASE WHEN status = 'Failed' AND (reason ILIKE '%no_apply_button%' OR reason ILIKE '%no apply button%') THEN 1 ELSE 0 END), 0) as total_preflight_failed,
                COALESCE(SUM(CASE WHEN status = 'Failed' AND (reason NOT ILIKE '%no_apply_button%' AND reason NOT ILIKE '%no apply button%' OR reason IS NULL) THEN 1 ELSE 0 END), 0) as total_failed
            FROM dicev2_applied_jobs
            ${timeFilter}
        `, params);

        const totalsRow = totalRes[0] || {};

        res.json({
            totals: {
                active_clients: activeClientsCount,
                clients_with_completed: parseInt(totalsRow.clients_with_completed || 0, 10),
                total_completed: parseInt(totalsRow.total_completed || 0, 10),
                completed_zoho_skipped: parseInt(totalsRow.completed_zoho_skipped || 0, 10),
                properly_completed: parseInt(totalsRow.properly_completed || 0, 10),
                total_preflight_failed: parseInt(totalsRow.total_preflight_failed || 0, 10),
                total_failed: parseInt(totalsRow.total_failed || 0, 10)
            },
            clients: clientsRes
        });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.get('/api/errors', async (req, res) => {
    try {
        const { from, to, tz = 'IST', run_id } = req.query;
        let timeFilter = "WHERE status = 'Failed'";
        const params = [];
        if (run_id) {
            timeFilter += " AND run_id = $1";
            params.push(run_id);
        } else if (from && to) {
            const filter = getTimeFilter(from, to, tz, 1);
            timeFilter += ` AND ${filter.clause}`;
            params.push(...filter.params);
        }
        const errors = await queryDB(`
            SELECT applywizz_id, name, company, url, reason, time 
            FROM dicev2_applied_jobs
            ${timeFilter}
            ORDER BY time DESC
            LIMIT 500
        `, params);
        res.json(errors);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// Purge the entire Master Backlog and Job Queue from RAM instantly
app.post('/api/purge-queue', async (req, res) => {
    try {
        const deletedCount = masterBacklog.length + jobQueue.length;
        masterBacklog.length = 0;
        jobQueue.length = 0;
        if (backlogPollerInterval) {
            clearInterval(backlogPollerInterval);
            backlogPollerInterval = null;
        }
        isRunActive = false;
        sysLog(`Queue manually purged via Dashboard API. Cleared ${deletedCount} items from memory.`);
        res.json({ message: 'Queue Purged Successfully', cleared: deletedCount });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Purge single client's backlog and live queue from RAM and DB
app.post('/api/purge-client', async (req, res) => {
    try {
        const { applywizz_id } = req.body || {};
        if (!applywizz_id) {
            return res.status(400).json({ error: 'applywizz_id is required' });
        }

        // 1. Mark in memory immediately
        purgedClientsToday.add(applywizz_id);

        let clearedRamBacklog = 0;
        let clearedRamQueue = 0;

        // 2. Purge from RAM masterBacklog
        for (let i = masterBacklog.length - 1; i >= 0; i--) {
            if (masterBacklog[i].applywizz_id === applywizz_id) {
                masterBacklog.splice(i, 1);
                clearedRamBacklog++;
            }
        }

        // 3. Purge from RAM jobQueue (only PENDING or COOLDOWN, leave PROCESSING to finish gracefully)
        for (let i = jobQueue.length - 1; i >= 0; i--) {
            if (jobQueue[i].applywizz_id === applywizz_id) {
                if (jobQueue[i].status !== 'PROCESSING') {
                    jobQueue.splice(i, 1);
                    clearedRamQueue++;
                }
            }
        }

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

        res.json({
            success: true,
            applywizz_id,
            cleared_backlog: clearedRamBacklog,
            cleared_queue: clearedRamQueue,
            total_cleared: totalCleared,
            message: `Successfully purged ${totalCleared} jobs for ${applywizz_id}`
        });
    } catch (err) {
        sysLog(`ERROR purging client [${req.body?.applywizz_id}]: ${err.message}`);
        res.status(500).json({ error: err.message });
    }
});

// --- BLACKLIST MANAGEMENT ENDPOINTS ---
app.get('/api/blacklisted-clients', async (req, res) => {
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
        res.json(rows);
    } catch (err) {
        sysLog(`ERROR fetching blacklisted clients: ${err.message}`);
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/blacklisted-clients', async (req, res) => {
    try {
        const { applywizz_id, reason = 'Manually excluded' } = req.body || {};
        if (!applywizz_id) {
            return res.status(400).json({ error: 'applywizz_id is required' });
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
        let clearedRamBacklog = 0;
        let clearedRamQueue = 0;
        for (let i = masterBacklog.length - 1; i >= 0; i--) {
            if (masterBacklog[i].applywizz_id === applywizz_id) {
                masterBacklog.splice(i, 1);
                clearedRamBacklog++;
            }
        }
        for (let i = jobQueue.length - 1; i >= 0; i--) {
            if (jobQueue[i].applywizz_id === applywizz_id) {
                if (jobQueue[i].status !== 'PROCESSING') {
                    jobQueue.splice(i, 1);
                    clearedRamQueue++;
                }
            }
        }

        // 4. Delete from active queue database tables
        await queryDB('DELETE FROM dicev2_master_backlog WHERE applywizz_id = $1', [applywizz_id]);
        await queryDB("DELETE FROM dicev2_live_queue WHERE applywizz_id = $1 AND status != 'PROCESSING'", [applywizz_id]);

        await syncLiveQueue();
        await syncMasterBacklog();

        sysLog(`[BLACKLIST] Client [${applywizz_id}] has been BLACKLISTED. Removed ${clearedRamBacklog} backlog & ${clearedRamQueue} queued jobs.`);

        res.json({
            success: true,
            applywizz_id,
            cleared_backlog: clearedRamBacklog,
            cleared_queue: clearedRamQueue,
            message: `Client ${applywizz_id} blacklisted successfully. Evicted from pending queues.`
        });
    } catch (err) {
        sysLog(`ERROR blacklisting client [${req.body?.applywizz_id}]: ${err.message}`);
        res.status(500).json({ error: err.message });
    }
});

app.delete('/api/blacklisted-clients/:applywizz_id', async (req, res) => {
    try {
        const { applywizz_id } = req.params;
        if (!applywizz_id) {
            return res.status(400).json({ error: 'applywizz_id is required' });
        }

        // 1. Remove from database
        await queryDB('DELETE FROM dicev2_blacklisted_clients WHERE applywizz_id = $1', [applywizz_id]);

        // 2. Remove from in-memory blacklist
        blacklistedClients.delete(applywizz_id);

        sysLog(`[BLACKLIST] Client [${applywizz_id}] has been RESTORED from blacklist.`);

        res.json({
            success: true,
            applywizz_id,
            message: `Client ${applywizz_id} restored from blacklist successfully.`
        });
    } catch (err) {
        sysLog(`ERROR restoring client [${req.params?.applywizz_id}]: ${err.message}`);
        res.status(500).json({ error: err.message });
    }
});

// --- CLIENT CREDENTIALS OVERRIDES ---
app.post('/api/client-credentials', async (req, res) => {
    try {
        const { applywizz_id, selected_email, email_type, dice_password } = req.body || {};
        if (!applywizz_id || !selected_email) {
            return res.status(400).json({ error: 'applywizz_id and selected_email are required.' });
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
            const oldSessionFile = path.join(sessionsDir, `${applywizz_id}_session.json`);
            if (fs.existsSync(oldSessionFile)) {
                fs.unlinkSync(oldSessionFile);
            }
        } catch (sErr) {
            sysLog(`[CREDENTIALS] Session invalidation notice for ${applywizz_id}: ${sErr.message}`);
        }

        // 5. Update active RAM queues (jobQueue and masterBacklog)
        let updatedCount = 0;
        const effectivePassword = cleanPassword || process.env.DICE_PASSWORD;

        for (const job of jobQueue) {
            if (job.applywizz_id === applywizz_id) {
                job.email_id = cleanEmail;
                job.password = effectivePassword;
                job.zoho_connected = isZohoConnected;
                updatedCount++;
            }
        }
        for (const job of masterBacklog) {
            if (job.applywizz_id === applywizz_id) {
                job.email_id = cleanEmail;
                job.password = effectivePassword;
                job.zoho_connected = isZohoConnected;
                updatedCount++;
            }
        }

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

        res.json({
            success: true,
            client: {
                applywizz_id,
                active_email: cleanEmail,
                email_type: cleanType,
                has_custom_password: !!cleanPassword,
                zoho_connected: isZohoConnected
            }
        });
    } catch (err) {
        sysLog(`[CREDENTIALS ERROR] Failed to save credentials for [${req.body?.applywizz_id}]: ${err.message}`);
        res.status(500).json({ error: err.message });
    }
});

app.delete('/api/client-credentials/:applywizz_id', async (req, res) => {
    try {
        const { applywizz_id } = req.params;
        if (!applywizz_id) {
            return res.status(400).json({ error: 'applywizz_id is required' });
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
            const oldSessionFile = path.join(sessionsDir, `${applywizz_id}_session.json`);
            if (fs.existsSync(oldSessionFile)) {
                fs.unlinkSync(oldSessionFile);
            }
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
        for (const job of jobQueue) {
            if (job.applywizz_id === applywizz_id) {
                job.email_id = defaultEmail;
                job.password = process.env.DICE_PASSWORD;
                job.zoho_connected = isZohoConnected;
            }
        }
        for (const job of masterBacklog) {
            if (job.applywizz_id === applywizz_id) {
                job.email_id = defaultEmail;
                job.password = process.env.DICE_PASSWORD;
                job.zoho_connected = isZohoConnected;
            }
        }
        await syncLiveQueue();
        await syncMasterBacklog();

        sysLog(`[CREDENTIALS] Reset credentials for [${applywizz_id}] back to default company email.`);

        res.json({
            success: true,
            client: {
                applywizz_id,
                active_email: defaultEmail,
                email_type: 'company',
                has_custom_password: false,
                zoho_connected: isZohoConnected
            }
        });
    } catch (err) {
        sysLog(`[CREDENTIALS ERROR] Failed to reset credentials for [${req.params?.applywizz_id}]: ${err.message}`);
        res.status(500).json({ error: err.message });
    }
});

// Run single client on-demand (loads unapplied scraped jobs into masterBacklog and triggers worker)
app.post('/api/run-client', async (req, res) => {
    try {
        const { applywizz_id, extend_cap } = req.body || {};
        if (!applywizz_id) {
            return res.status(400).json({ error: 'applywizz_id is required' });
        }

        if (blacklistedClients.has(applywizz_id)) {
            return res.status(400).json({
                error: `Client ${applywizz_id} is currently blacklisted. Please restore the client before running.`
            });
        }

        const todayCount = await getTodayClientCompletedCount(applywizz_id);
        clientSuccessCounts[applywizz_id] = Math.max(clientSuccessCounts[applywizz_id] || 0, todayCount);
        if (todayCount >= 10 && !extend_cap) {
            return res.status(400).json({
                error: `Client ${applywizz_id} has already reached 10 completed applications today.`,
                requires_confirmation: true,
                completed_count: todayCount
            });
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
            return res.json({
                success: true,
                count: 0,
                message: `No new unapplied scraped jobs found in the last 24 hours for ${applywizz_id}.`
            });
        }

        // Deduplicate against active queues per (applywizz_id, url)
        const existingKeys = buildExistingJobKeys(jobQueue, masterBacklog);
        const unqueuedJobs = filterUnqueuedJobs(jobs, existingKeys);
        const remainingQuota = extend_cap ? unqueuedJobs.length : Math.max(1, 10 - todayCount);
        const freshJobs = unqueuedJobs.slice(0, remainingQuota);

        if (freshJobs.length === 0) {
            return res.json({
                success: true,
                count: 0,
                message: `All ${jobs.length} jobs are already queued in the active backlog.`
            });
        }

        // Zoho connection precheck
        const prechecked = await precheckZohoConnections([{ email_id: freshJobs[0].email_id, applywizz_id }]);
        const zohoConn = prechecked[0]?.zoho_connected || false;

        let maxId = Math.max(0, ...jobQueue.map(j => j.id || 0), ...masterBacklog.map(j => j.id || 0));
        for (const j of freshJobs) {
            masterBacklog.push({
                id: ++maxId,
                applywizz_id,
                email_id: j.email_id,
                password: j.custom_password || (clientCredentialsMap.get(applywizz_id)?.dice_password) || process.env.DICE_PASSWORD,
                zoho_connected: zohoConn,
                url: j.url,
                job_name: j.job_name,
                company: j.company,
                status: 'PENDING',
                cooldown_until: '',
                cooldown_until_ms: 0
            });
        }

        // Promote 1 job to live queue if client currently has none
        const hasInQueue = jobQueue.some(j => j.applywizz_id === applywizz_id);
        if (!hasInQueue) {
            const nextIdx = masterBacklog.findIndex(j => j.applywizz_id === applywizz_id);
            if (nextIdx !== -1) {
                jobQueue.push(masterBacklog.splice(nextIdx, 1)[0]);
            }
        }

        await syncMasterBacklog();
        await syncLiveQueue();
        await getOrCreateDailyRun();

        // Wake up automation engine if idle
        isRunActive = true;
        isBrowserIdleClosed = false;
        consecutiveEmptyPolls = 0;

        if (!globalBrowser) {
            sysLog(`[MANUAL-RUN] Launching Chromium browser for client ${applywizz_id}...`);
            const isHeadless = process.env.HEADLESS !== 'false';
            globalBrowser = await chromium.launch({ headless: isHeadless });
        }

        if (!cooldownTimer) startCooldownEngine();
        if (!backlogPollerInterval) backlogPollerInterval = setInterval(pollAndIngestNewJobs, 30 * 60 * 1000);

        checkQueue();

        res.json({
            success: true,
            applywizz_id,
            count: freshJobs.length,
            message: `Successfully loaded ${freshJobs.length} jobs into queue for ${applywizz_id}!`
        });
    } catch (err) {
        sysLog(`ERROR in /api/run-client: ${err.message}`);
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/jobs/:applywizz_id', async (req, res) => {
    try {
        const { applywizz_id } = req.params;
        const { from, to, tz = 'IST', run_id } = req.query;
        let timeFilter = "";
        const params = [applywizz_id];
        if (run_id) {
            timeFilter = "AND run_id = $2";
            params.push(run_id);
        } else if (from && to) {
            const filter = getTimeFilter(from, to, tz, 2);
            timeFilter = `AND ${filter.clause}`;
            params.push(...filter.params);
        }

        const jobs = await queryDB(`
            SELECT * FROM dicev2_applied_jobs
            WHERE applywizz_id = $1 ${timeFilter}
            ORDER BY time DESC
        `, params);
        res.json(jobs);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// Secure endpoint to stream S3 screenshot
app.get('/api/screenshot/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const jobs = await queryDB('SELECT screenshot, applywizz_id, company, name FROM dicev2_applied_jobs WHERE id = $1', [id]);
        if (jobs.length === 0 || !jobs[0].screenshot) {
            return res.status(404).send('Screenshot not found');
        }

        const s3Prefix = `https://${process.env.AWS_BUCKET_NAME}.s3.${process.env.AWS_REGION}.amazonaws.com/`;
        let key = jobs[0].screenshot;
        if (key.startsWith(s3Prefix)) {
            key = decodeURI(key.slice(s3Prefix.length));
        }

        if (!s3 || !process.env.AWS_BUCKET_NAME) {
            return res.status(500).send('S3 client not configured');
        }

        const s3Res = await s3.send(new GetObjectCommand({
            Bucket: process.env.AWS_BUCKET_NAME,
            Key: key
        }));

        res.setHeader('Content-Type', s3Res.ContentType || 'image/png');
        if (s3Res.ContentLength) res.setHeader('Content-Length', s3Res.ContentLength);
        res.setHeader('Cache-Control', 'public, max-age=86400');
        s3Res.Body.pipe(res);
    } catch (err) {
        res.status(500).send(`Error loading screenshot: ${err.message}`);
    }
});

app.get('/api/logs', async (req, res) => {
    try {
        await flushLogs();
        const logs = await queryDB(`
            SELECT * FROM dicev2_logs
            ORDER BY time DESC
            LIMIT 500
        `);
        res.json(logs);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/trigger', express.json(), async (req, res) => {
    try {
        if (jobQueue.length > 0 || masterBacklog.length > 0) {
            return res.status(400).json({ error: 'A job run is already currently active.' });
        }
        const isFresh = req.body && req.body.mode === 'fresh';
        sysLog(`Manual trigger activated via Dashboard. Mode: ${isFresh ? 'FRESH' : 'RESUME'}`);

        // Fire and forget so we don't hold the HTTP request open for hours
        startJobRun(isFresh).catch(err => sysLog(`MANUAL RUN ERROR: ${err.message}`));

        res.json({ message: 'Automation started successfully.' });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});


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

async function syncClientsTask() {
    sysLog('Starting Client Sync Process...');
    try {
        const res1 = await fetch('https://applywizz-ca-management.vercel.app/api/active-clients');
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
                    const r = await fetch(`https://www.apply-wizz.me/api/get-client-details?applywizz_id=${id}`);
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

app.post('/api/sync-clients', async (req, res) => {
    sysLog('Client Sync activated via Dashboard.');
    syncClientsTask().catch(err => sysLog(`SYNC RUN ERROR: ${err.message}`));
    res.json({ message: 'Sync started successfully.' });
});

// --- SCRAPED JOBS ARCHIVER ---
app.get('/api/archive-summary', async (req, res) => {
    try {
        const olderCountRes = await queryDB(`
            SELECT COUNT(*) as count 
            FROM dice_scraped_jobs 
            WHERE scraped_at < NOW() - INTERVAL '24 hours'
        `);
        const totalScrapedRes = await queryDB(`SELECT COUNT(*) as count FROM dice_scraped_jobs`);
        const totalArchivedRes = await queryDB(`SELECT COUNT(*) as count FROM dice_archived_jobs`);

        res.json({
            countOlderThan24h: parseInt(olderCountRes[0]?.count || 0, 10),
            totalScraped: parseInt(totalScrapedRes[0]?.count || 0, 10),
            totalArchived: parseInt(totalArchivedRes[0]?.count || 0, 10),
            isArchiving: isArchivingInProgress
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/archive-scraped-jobs', async (req, res) => {
    if (isArchivingInProgress) {
        return res.status(409).json({ error: 'Job archiving is already in progress.' });
    }

    isArchivingInProgress = true;
    const startTime = Date.now();
    const cutoffDate = new Date(Date.now() - 24 * 60 * 60 * 1000);

    sysLog(`[ARCHIVE] Archive process initiated for scraped jobs older than ${cutoffDate.toISOString()}...`);

    try {
        let totalMoved = 0;
        let batchIndex = 0;
        const batchSize = 5000;

        // Collect URLs currently queued in RAM to ensure in-flight jobs are never touched
        const activeUrls = [
            ...jobQueue.map(j => j.url),
            ...masterBacklog.map(j => j.url)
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

        return res.json({
            success: true,
            archived_count: totalMoved,
            duration_seconds: durationSeconds,
            message: `Successfully moved ${totalMoved} jobs from dice_scraped_jobs to dice_archived_jobs.`
        });
    } catch (err) {
        sysLog(`[ARCHIVE] Error during archive process: ${err.message}`);
        return res.status(500).json({ error: err.message });
    } finally {
        isArchivingInProgress = false;
    }
});

// --- AZURE SCRAPED JOBS SYNC ENDPOINT ---
app.all('/api/sync-scraped-jobs', async (req, res) => {
    try {
        const hoursBack = parseInt(req.query.hours || req.body?.hours || '24', 10);
        const result = await syncScrapedJobsFromAzure(hoursBack);
        res.json({ success: true, ...result });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.use((req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, '0.0.0.0', () => {
    console.log(`[SYSTEM] Dashboard server running on port ${PORT}`);
});

// --- SERVER ENTRY POINT ---
initializeDatabase().catch(e => console.error("DB Init Error:", e));

// Start 15-minute background client status API poller
setInterval(pollClientStatusApi, 15 * 60 * 1000);
sysLog('Started 15-minute background client status API poller.');
pollClientStatusApi().catch(e => sysLog(`Initial Status Poll Error: ${e.message}`));

// Start 3-hour periodic Zoho reconnection check for false clients (active only during 10 AM - 11 PM IST on scheduled days)
setInterval(async () => {
    if (!isWithinStatusPollerHours()) return;
    sysLog('[ZOHO-3HR] Running 3-hour Zoho connection check for false clients...');
    await refreshDisconnectedZohoClients();
}, 3 * 60 * 60 * 1000);
sysLog('Started 3-hour periodic Zoho reconnection checker.');
// Schedule Daily Hard Stop at 2:00 AM IST (Asia/Kolkata)
cron.schedule('0 2 * * *', async () => {
    if (process.env.ENABLE_MIDNIGHT_FLUSH === 'false') {
        sysLog('[CRON] 2:00 AM IST reached, but ENABLE_MIDNIGHT_FLUSH is set to false. Skipping queue wipe and hard stop.');
        return;
    }
    sysLog('=== DAILY HARD CUTOFF: 2:00 AM IST REACHED ===');
    sysLog('Terminating active automation, closing browser, and clearing queues for the night.');
    jobQueue = [];
    masterBacklog = [];
    await syncLiveQueue();
    await syncMasterBacklog();
    await terminateJobRun('Daily 2:00 AM IST Hard Stop.');
    await flushLogs();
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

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

function cleanCompanyName(company) {
    if (!company) return '';
    return company
        .replace(/\b(llp|llc|inc|corp|corporation|technologies|technology|tech|pvt|ltd|limited|services|group|holdings|solutions)\b/gi, '')
        .replace(/[^a-zA-Z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
}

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

function createZohoClient({
    fetchImpl = globalThis.fetch,
    log = () => {},
    sysLog = () => {},
    zohoMailReader,
    isWithinOperatingHours = () => true,
    isRunActive = () => true,
    queryDB = async () => [],
    retryBaseWaitMs = 5000,
    precheckTimeoutMs = 150000,
    pollIntervalMs = 60000,
    maxPollAttempts = 10
}) {
    const zohoLimiter = new ZohoConcurrencyLimiter(2);
    const checkRunActive = () => (typeof isRunActive === 'function' ? isRunActive() : Boolean(isRunActive));

    async function fetchZohoWithWaitAndRetry(url, maxRetries = 3) {
        await zohoLimiter.acquire();
        try {
            for (let attempt = 1; attempt <= maxRetries; attempt++) {
                try {
                    const res = await fetchImpl(url);
                    if (res.status >= 500 && attempt < maxRetries) {
                        const waitMs = attempt * retryBaseWaitMs;
                        sysLog(`[ZOHO-API] Received HTTP ${res.status}. Waiting ${waitMs / 1000}s before retry (Attempt ${attempt}/${maxRetries})...`);
                        await new Promise(r => setTimeout(r, waitMs));
                        continue;
                    }
                    return res;
                } catch (err) {
                    if (attempt < maxRetries) {
                        const waitMs = attempt * retryBaseWaitMs;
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

    async function precheckZohoConnections(clientsArray, attempt = 1) {
        sysLog(`Running Zoho API Pre-Check (Attempt ${attempt}/2)...`);
        let apiUsers = [];
        const controller = new AbortController();
        const timeout = setTimeout(() => { controller.abort(); }, precheckTimeoutMs);
        try {
            const res = await fetchImpl(zohoMailReader.buildZohoUsersUrl(), { signal: controller.signal });
            clearTimeout(timeout);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const data = await res.json();
            apiUsers = data.users || [];
            sysLog(`Fetched ${apiUsers.length} users from Zoho API.`);
        } catch (err) {
            clearTimeout(timeout);
            if (attempt === 1) {
                sysLog(`Zoho Pre-Check attempt 1 failed (${err.message}). Waiting 5s before retry...`);
                await new Promise(r => setTimeout(r, retryBaseWaitMs));
                return precheckZohoConnections(clientsArray, 2);
            }
            sysLog(`ERROR during Zoho Pre-Check: ${err.message}. Defaulting all to unconnected.`);
        }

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

    async function fetchMessageDetails(email_id, accountId, msg) {
        const folderId = msg.folderId;
        const messageId = msg.messageId;

        const messageUrl = zohoMailReader.buildZohoMessageUrl({ email: email_id, accountId, folderId, messageId });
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

        const inboxUrl = zohoMailReader.buildZohoInboxUrl({ email: email_id, limit: 10, start: 1 });
        const inboxRes = await fetchZohoWithWaitAndRetry(inboxUrl);
        if (!inboxRes.ok) throw new Error(`HTTP error! status: ${inboxRes.status}`);

        const inboxData = await inboxRes.json();
        const accountId = inboxData.accountId;
        const messages = inboxData.messages || [];

        const bufferMs = 5 * 60 * 1000;
        const diceMessages = messages.filter(msg => {
            const fromLower = (msg.from || '').toLowerCase();
            const isFromDice = fromLower.includes('applyonline@dice.com') || fromLower.includes('@dice.com');
            const receivedMs = parseInt(msg.receivedTime || '0', 10);
            return isFromDice && receivedMs >= (submissionTimeMs - bufferMs);
        });

        for (const msg of diceMessages) {
            const normSubject = normalizeText(msg.subject);

            const subjectHasComp = (!normCleanComp && !normRawComp)
                || (normCleanComp && normSubject.includes(normCleanComp))
                || (normRawComp && normSubject.includes(normRawComp));

            const subjectHasJob = !normJob
                || normSubject.includes(normJob)
                || (normCoreJob && normSubject.includes(normCoreJob));

            if (subjectHasComp && subjectHasJob) {
                return await fetchMessageDetails(email_id, accountId, msg);
            }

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
            if (!isWithinOperatingHours() || !checkRunActive()) {
                log(applywizz_id, `[Zoho-BG] Outside active operating window or cutoff reached. Skipping detached background polling.`);
                return;
            }

            log(applywizz_id, `[Zoho-BG] Launched detached background polling for ${email_id}...`);
            for (let i = 1; i <= maxPollAttempts; i++) {
                if (!isWithinOperatingHours() || !checkRunActive()) {
                    log(applywizz_id, `[Zoho-BG] Operating cutoff reached during polling. Terminating polling loop.`);
                    return;
                }
                log(applywizz_id, `[Zoho-BG] Attempt ${i}/${maxPollAttempts} - Checking inbox...`);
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

                if (i < maxPollAttempts) await new Promise(r => setTimeout(r, pollIntervalMs));
            }

            log(applywizz_id, `[Zoho-BG] Timeout reached (${maxPollAttempts} min). Updating DB.`);
            await queryDB(`
                UPDATE dicev2_applied_jobs 
                SET email_proof = $1, reason = 'zoho skipped' 
                WHERE applywizz_id = $2 AND url = $3
            `, [JSON.stringify({ status: "failed to fetch" }), applywizz_id, url]);
        })().catch(err => {
            log(applywizz_id, `[Zoho-BG] Fatal unhandled error in background task: ${err.message}`);
        });
    }

    return {
        precheckZohoConnections,
        findMatchingZohoEmail,
        launchBackgroundZohoPolling
    };
}

module.exports = {
    normalizeText,
    extractCleanText,
    cleanCompanyName,
    createZohoClient
};

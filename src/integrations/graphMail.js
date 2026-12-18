/**
 * Splits a comma-separated recipient string into trimmed non-empty email addresses.
 * @param {string|undefined} raw
 * @returns {string[]}
 */
function parseReceivers(raw) {
    if (!raw || typeof raw !== 'string') return [];
    return raw.split(',').map(s => s.trim()).filter(Boolean);
}

/**
 * Escapes HTML special characters for safe rendering inside HTML email bodies.
 * @param {unknown} value
 * @returns {string}
 */
function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function formatIstTimestamp(value = new Date()) {
    const date = value instanceof Date ? value : new Date(value);
    const valid = Number.isNaN(date.getTime()) ? new Date() : date;
    const formatted = new Intl.DateTimeFormat('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: true
    }).format(valid);
    return `${formatted} IST`;
}

/**
 * Formats the automation start email.
 * @param {number|{ activeClientsCount: number, runId?: string, startedAt?: Date|string|number }} input
 * @returns {{ subject: string, content: string, contentType: 'HTML' }}
 */
function formatStartMail(input) {
    const opts = typeof input === 'object' && input !== null
        ? input
        : { activeClientsCount: input };
    const activeClientsCount = Number(opts.activeClientsCount ?? 0);
    const startedIst = formatIstTimestamp(opts.startedAt);
    const items = [];
    if (opts.runId) {
        items.push(`<li><strong>Run ID:</strong> ${escapeHtml(opts.runId)}</li>`);
    }
    items.push(`<li><strong>Started at:</strong> ${escapeHtml(startedIst)}</li>`);
    items.push(`<li><strong>Active clients:</strong> ${escapeHtml(activeClientsCount)}</li>`);

    const content = `
        <div style="font-family:Arial,sans-serif;font-size:14px;color:#222;">
            <p><strong>Dice Automation Run Started</strong></p>
            <ul style="margin:8px 0;padding-left:20px;line-height:1.6;">
                ${items.join('\n                ')}
            </ul>
        </div>
    `.trim();

    return {
        subject: '[Dice] Run Started',
        content,
        contentType: 'HTML'
    };
}

/**
 * Formats the automation stop summary email.
 * @param {{
 *   runId: string,
 *   stopReason?: string,
 *   clientsWithApplied: number,
 *   totalApplications: number,
 *   preflightSkipped?: number,
 *   totalFailed?: number,
 *   endedAt?: Date|string|number
 * }} report
 * @returns {{ subject: string, content: string, contentType: 'HTML' }}
 */
function formatStopReportMail({
    runId,
    stopReason = '',
    clientsWithApplied,
    totalApplications,
    preflightSkipped = 0,
    totalFailed = 0,
    endedAt
}) {
    const endedIst = formatIstTimestamp(endedAt);
    const items = [
        `<li><strong>Run ID:</strong> ${escapeHtml(runId)}</li>`
    ];
    if (stopReason) {
        items.push(`<li><strong>Stop reason:</strong> ${escapeHtml(stopReason)}</li>`);
    }
    items.push(
        `<li><strong>Ended at:</strong> ${escapeHtml(endedIst)}</li>`,
        `<li><strong>Clients with 1+ applied:</strong> ${escapeHtml(clientsWithApplied)}</li>`,
        `<li><strong>Total applications made:</strong> ${escapeHtml(totalApplications)}</li>`,
        `<li><strong>Preflight skipped:</strong> ${escapeHtml(preflightSkipped)}</li>`,
        `<li><strong>Total failed:</strong> ${escapeHtml(totalFailed)}</li>`
    );

    const content = `
        <div style="font-family:Arial,sans-serif;font-size:14px;color:#222;">
            <p><strong>Dice Automation Run Summary</strong></p>
            <ul style="margin:8px 0;padding-left:20px;line-height:1.6;">
                ${items.join('\n                ')}
            </ul>
        </div>
    `.trim();

    return {
        subject: '[Dice] Run Ended',
        content,
        contentType: 'HTML'
    };
}

/**
 * Sends an email via Microsoft Graph API using OAuth 2.0 client credentials.
 * Never throws; returns { sent: false, reason } on missing config or HTTP/network errors.
 * @param {{
 *   subject: string,
 *   content: string,
 *   contentType?: 'Text'|'HTML',
 *   config?: Record<string, string|undefined>,
 *   fetchFn?: typeof fetch
 * }} options
 * @returns {Promise<{ sent: boolean, reason?: string }>}
 */
async function sendGraphMail({ subject, content, contentType = 'Text', config = process.env, fetchFn = fetch }) {
    const tenantId = config.AZURE_TENANT_ID;
    const clientId = config.AZURE_CLIENT_ID;
    const clientSecret = config.AZURE_CLIENT_SECRET;
    const sender = config.MAIL_SENDER;
    const receivers = parseReceivers(config.MAIL_RECEIVERS);

    if (!tenantId || !clientId || !clientSecret || !sender || receivers.length === 0) {
        return { sent: false, reason: 'missing_config' };
    }

    try {
        const tokenUrl = `https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`;
        const tokenBody = new URLSearchParams({
            client_id: clientId,
            client_secret: clientSecret,
            scope: 'https://graph.microsoft.com/.default',
            grant_type: 'client_credentials'
        });

        const tokenRes = await fetchFn(tokenUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: tokenBody.toString()
        });

        if (!tokenRes.ok) {
            const errText = await tokenRes.text().catch(() => '');
            return { sent: false, reason: `token_http_${tokenRes.status}: ${errText}` };
        }

        const tokenData = await tokenRes.json();
        const accessToken = tokenData && tokenData.access_token;
        if (!accessToken) {
            return { sent: false, reason: 'missing_access_token' };
        }

        const sendUrl = `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(sender)}/sendMail`;
        const mailRes = await fetchFn(sendUrl, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${accessToken}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                message: {
                    subject,
                    body: { contentType, content },
                    toRecipients: receivers.map(address => ({ emailAddress: { address } }))
                },
                saveToSentItems: true
            })
        });

        if (!mailRes.ok) {
            const errText = await mailRes.text().catch(() => '');
            return { sent: false, reason: `sendmail_http_${mailRes.status}: ${errText}` };
        }

        return { sent: true };
    } catch (err) {
        return { sent: false, reason: err.message || 'unknown_error' };
    }
}

/**
 * Atomically claims and clears the active runId so concurrent terminateJobRun()
 * calls cannot finalize or email the same run twice.
 * @param {() => string|null} getRunId
 * @param {() => void} clearRunId
 * @returns {string|null}
 */
function claimActiveRunId(getRunId, clearRunId) {
    const runId = getRunId();
    if (!runId) return null;
    clearRunId();
    return runId;
}

const STOP_REPORT_BREAKDOWN_SQL = `
    WITH agg AS (
        SELECT
            applywizz_id,
            COUNT(*) FILTER (WHERE status = 'Completed')::int as completed_count,
            COUNT(*) FILTER (WHERE status != 'Completed' AND COALESCE(reason, '') NOT ILIKE '%no_apply_button%' AND COALESCE(reason, '') NOT ILIKE '%no apply button%')::int as failed_count,
            STRING_AGG(DISTINCT NULLIF(reason, ''), ', ') FILTER (WHERE status != 'Completed' AND COALESCE(reason, '') NOT ILIKE '%no_apply_button%' AND COALESCE(reason, '') NOT ILIKE '%no apply button%') as failure_reasons
        FROM dicev2_applied_jobs
        WHERE run_id = $1
        GROUP BY applywizz_id
    )
    SELECT
        agg.applywizz_id,
        COALESCE(c.full_name, '') as full_name,
        agg.completed_count,
        agg.failed_count,
        agg.failure_reasons
    FROM agg
    LEFT JOIN (
        SELECT applywizz_id, MAX(full_name) as full_name
        FROM clients_additional_info
        WHERE applywizz_id IS NOT NULL
        GROUP BY applywizz_id
    ) c ON agg.applywizz_id = c.applywizz_id
    ORDER BY agg.completed_count DESC, agg.failed_count DESC, agg.applywizz_id ASC
`;

module.exports = {
    parseReceivers,
    escapeHtml,
    formatStartMail,
    formatStopReportMail,
    sendGraphMail,
    claimActiveRunId,
    STOP_REPORT_BREAKDOWN_SQL
};

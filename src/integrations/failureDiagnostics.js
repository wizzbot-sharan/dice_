const OPERATING_WINDOW_ABORT_MESSAGE = 'Action aborted: Outside active operating window or cutoff reached.';

/**
 * Sanitizes a string for safe use in S3 object keys.
 * @param {unknown} value
 * @param {string} fallback
 * @returns {string}
 */
function sanitizeKeySegment(value, fallback) {
    const str = typeof value === 'string' ? value.trim() : '';
    if (!str) return fallback;
    return str.replace(/[/\\?%*:|"<>\x00-\x1F]/g, '-');
}

/**
 * Normalizes single-line whitespace for compact diagnostic strings.
 * @param {unknown} value
 * @returns {string}
 */
function normalizeLine(value) {
    return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

/**
 * Returns true when a failure should capture debug screenshots and S3 diagnostic payloads.
 * @param {unknown} errorMessage
 * @returns {boolean}
 */
function shouldCaptureFailureArtifacts(errorMessage) {
    if (typeof errorMessage !== 'string') return true;
    const trimmed = errorMessage.trim();
    if (trimmed === 'no_apply_button') return false;
    if (trimmed === OPERATING_WINDOW_ABORT_MESSAGE) return false;
    return true;
}

/**
 * Builds the S3 object keys for a failure screenshot PNG and JSON debug payload.
 * @param {{ basePath: string, runId?: string, applywizzId: string, company?: string, jobName?: string, timestamp?: number }} params
 * @returns {{ pngKey: string, jsonKey: string }}
 */
function buildFailureS3Keys({ basePath, runId, applywizzId, company, jobName, timestamp = Date.now() }) {
    const cleanBase = String(basePath || '').replace(/\/+$/, '');
    const safeRunId = sanitizeKeySegment(runId, 'manual');
    const safeClient = sanitizeKeySegment(applywizzId, 'UnknownClient');
    const safeCompany = sanitizeKeySegment(company, 'UnknownCompany');
    const safeJobName = sanitizeKeySegment(jobName, 'UnknownJob');
    const prefix = cleanBase ? `${cleanBase}/` : '';
    const stem = `${prefix}debug-failures/${safeRunId}/${safeClient}/${timestamp}_${safeCompany}_${safeJobName}`;
    return {
        pngKey: `${stem}.png`,
        jsonKey: `${stem}.json`
    };
}

/**
 * Formats a compact diagnostic reason string for dicev2_applied_jobs.reason.
 * @param {{ stage?: string, errorMessage?: string, pageUrl?: string, headingText?: string, maxLength?: number }} params
 * @returns {string}
 */
function formatFailureReason({ stage, errorMessage, pageUrl, headingText, maxLength = 500 }) {
    const safeStage = normalizeLine(stage) || 'unknown';
    const safeError = normalizeLine(errorMessage) || 'Unknown error';
    const parts = [`[${safeStage}] ${safeError}`];
    const cleanUrl = normalizeLine(pageUrl);
    const cleanHeading = normalizeLine(headingText);
    if (cleanUrl) parts.push(`url=${cleanUrl}`);
    if (cleanHeading) parts.push(`heading=${cleanHeading}`);

    const combined = parts.join(' | ');
    if (combined.length <= maxLength) return combined;
    if (maxLength <= 3) return combined.slice(0, maxLength);
    return `${combined.slice(0, maxLength - 3)}...`;
}

/**
 * Builds the structured JSON debug payload stored alongside a failure screenshot.
 * @param {{
 *   runId?: string|null,
 *   applywizzId: string,
 *   emailId?: string,
 *   jobName?: string,
 *   company?: string,
 *   jobUrl?: string,
 *   stage?: string,
 *   errorMessage?: string,
 *   pageUrl?: string,
 *   pageTitle?: string,
 *   headingText?: string,
 *   alertText?: string,
 *   screenshotUrl?: string|null,
 *   recentLogs?: string[],
 *   timestamp?: string
 * }} params
 * @returns {Record<string, unknown>}
 */
function buildFailureDebugPayload({
    runId = null,
    applywizzId,
    emailId = '',
    jobName = '',
    company = '',
    jobUrl = '',
    stage = 'unknown',
    errorMessage = '',
    pageUrl = '',
    pageTitle = '',
    headingText = '',
    alertText = '',
    screenshotUrl = null,
    recentLogs = [],
    timestamp = new Date().toISOString()
}) {
    return {
        runId,
        applywizzId,
        emailId,
        jobName,
        company,
        jobUrl,
        stage,
        errorMessage,
        pageUrl,
        pageTitle,
        headingText,
        alertText,
        screenshotUrl,
        recentLogs: Array.isArray(recentLogs) ? recentLogs : [],
        timestamp
    };
}

module.exports = {
    shouldCaptureFailureArtifacts,
    buildFailureS3Keys,
    formatFailureReason,
    buildFailureDebugPayload
};

/**
 * Reads and validates the Zoho mail reader base URL from environment config.
 * @param {Record<string, string|undefined>} [env]
 * @returns {string}
 */
function getZohoMailReaderBaseUrl(env = process.env) {
    const raw = env?.ZOHO_MAIL_READER_URL;
    const normalized = typeof raw === 'string' ? raw.trim().replace(/\/+$/, '') : '';
    if (!normalized) {
        throw new Error('ZOHO_MAIL_READER_URL is required and must be a valid http(s) URL.');
    }

    let parsed;
    try {
        parsed = new URL(normalized);
    } catch {
        throw new Error('ZOHO_MAIL_READER_URL must be a valid http(s) URL.');
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('ZOHO_MAIL_READER_URL must use http: or https: protocol.');
    }

    return normalized;
}

/**
 * Builds the Zoho UI users endpoint URL.
 * @param {Record<string, string|undefined>} [env]
 * @returns {string}
 */
function buildZohoUsersUrl(env = process.env) {
    return `${getZohoMailReaderBaseUrl(env)}/api/zoho/ui/users`;
}

/**
 * Builds the Zoho UI message details endpoint URL.
 * @param {{ email: string, accountId: string|number, folderId: string|number, messageId: string|number }} params
 * @param {Record<string, string|undefined>} [env]
 * @returns {string}
 */
function buildZohoMessageUrl({ email, accountId, folderId, messageId }, env = process.env) {
    const base = getZohoMailReaderBaseUrl(env);
    const query = new URLSearchParams({
        email: String(email ?? ''),
        accountId: String(accountId ?? ''),
        folderId: String(folderId ?? ''),
        messageId: String(messageId ?? '')
    });
    return `${base}/api/zoho/ui/message?${query.toString()}`;
}

/**
 * Builds the Zoho UI inbox listing endpoint URL.
 * @param {{ email: string, limit?: number, start?: number }} params
 * @param {Record<string, string|undefined>} [env]
 * @returns {string}
 */
function buildZohoInboxUrl({ email, limit = 10, start = 1 }, env = process.env) {
    const base = getZohoMailReaderBaseUrl(env);
    const query = new URLSearchParams({
        email: String(email ?? ''),
        limit: String(limit),
        start: String(start)
    });
    return `${base}/api/zoho/ui/inbox?${query.toString()}`;
}

module.exports = {
    getZohoMailReaderBaseUrl,
    buildZohoUsersUrl,
    buildZohoMessageUrl,
    buildZohoInboxUrl
};

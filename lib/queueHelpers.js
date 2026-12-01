/**
 * Builds a per-client deduplication key for a queued job.
 * @param {string} applywizzId
 * @param {string} url
 * @returns {string}
 */
function jobDedupKey(applywizzId, url) {
    return `${String(applywizzId || '').trim()}::${String(url || '').trim()}`;
}

/**
 * Builds a Set of (applywizz_id, url) keys from the active live queue and master backlog.
 * @param {Array<{applywizz_id?: string, url?: string}>} jobQueue
 * @param {Array<{applywizz_id?: string, url?: string}>} masterBacklog
 * @returns {Set<string>}
 */
function buildExistingJobKeys(jobQueue = [], masterBacklog = []) {
    const keys = new Set();
    for (const j of jobQueue) {
        if (j && j.applywizz_id && j.url) {
            keys.add(jobDedupKey(j.applywizz_id, j.url));
        }
    }
    for (const j of masterBacklog) {
        if (j && j.applywizz_id && j.url) {
            keys.add(jobDedupKey(j.applywizz_id, j.url));
        }
    }
    return keys;
}

/**
 * Filters candidate job rows against existingKeys per (applywizz_id, url),
 * mutating existingKeys to also deduplicate within the batch.
 * @template {{applywizz_id?: string, url?: string}} T
 * @param {T[]} rows
 * @param {Set<string>} existingKeys
 * @returns {T[]}
 */
function filterUnqueuedJobs(rows, existingKeys) {
    const result = [];
    for (const row of rows) {
        if (!row || !row.applywizz_id || !row.url) continue;
        const key = jobDedupKey(row.applywizz_id, row.url);
        if (existingKeys.has(key)) continue;
        existingKeys.add(key);
        result.push(row);
    }
    return result;
}

module.exports = {
    jobDedupKey,
    buildExistingJobKeys,
    filterUnqueuedJobs
};

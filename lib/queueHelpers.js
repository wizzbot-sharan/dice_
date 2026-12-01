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

/**
 * Computes the queue status and cooldown timing for the next pulled job.
 * Skips the 20-30 min cooldown when the previous job failed with 'no_apply_button'.
 * @param {string|null|undefined} jobReason
 * @param {number} [nowMs]
 * @param {() => number} [randomFn]
 * @returns {{ status: 'PENDING'|'COOLDOWN', cooldown_until_ms: number, cooldown_until: string, delayMs: number, skipCooldown: boolean }}
 */
function computeNextJobSchedule(jobReason, nowMs = Date.now(), randomFn = Math.random) {
    if (jobReason === 'no_apply_button') {
        return {
            status: 'PENDING',
            cooldown_until_ms: 0,
            cooldown_until: '',
            delayMs: 0,
            skipCooldown: true
        };
    }

    const delayMs = Math.floor(randomFn() * (30 - 20 + 1) + 20) * 60 * 1000;
    const targetTime = nowMs + delayMs;
    return {
        status: 'COOLDOWN',
        cooldown_until_ms: targetTime,
        cooldown_until: new Date(targetTime).toLocaleTimeString(),
        delayMs,
        skipCooldown: false
    };
}

module.exports = {
    jobDedupKey,
    buildExistingJobKeys,
    filterUnqueuedJobs,
    computeNextJobSchedule
};

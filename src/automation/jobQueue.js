const { computeNextJobSchedule } = require('./queueHelpers');

function createJobQueueState({
    live = [], backlog = [], successCounts = {},
    fatalLoginClients = new Set(), purgedClients = new Set(),
    blacklistedClients = new Set()
} = {}) {
    const liveJobs = [...live];
    const backlogJobs = [...backlog];
    const purged = new Set(purgedClients);

    return {
        setJobStatus(id, status) {
            const job = liveJobs.find(item => item.id === id);
            if (job) job.status = status;
        },
        markCapOverrides(rows, clientId) {
            const matchingKeys = new Set(rows
                .filter(row => row?.applywizz_id === clientId && row.url)
                .map(row => `${String(clientId).trim()}::${String(row.url).trim()}`));
            let marked = 0;
            for (const job of [...liveJobs, ...backlogJobs]) {
                const key = `${String(job.applywizz_id).trim()}::${String(job.url).trim()}`;
                if (job.applywizz_id === clientId && job.status !== 'PROCESSING' && matchingKeys.has(key) && job.capOverride !== true) {
                    job.capOverride = true;
                    marked++;
                }
            }
            if (!liveJobs.some(job => job.applywizz_id === clientId)) {
                const overrideIndex = backlogJobs.findIndex(job =>
                    job.applywizz_id === clientId && job.capOverride === true && job.status !== 'PROCESSING'
                );
                if (overrideIndex !== -1) liveJobs.push(backlogJobs.splice(overrideIndex, 1)[0]);
            }
            return marked;
        },
        purgeClient(id) {
            const clearedBacklog = backlogJobs.filter(job => job.applywizz_id === id).length;
            const clearedQueue = liveJobs.filter(job => job.applywizz_id === id && job.status !== 'PROCESSING').length;
            for (let i = backlogJobs.length - 1; i >= 0; i--) {
                if (backlogJobs[i].applywizz_id === id) backlogJobs.splice(i, 1);
            }
            for (let i = liveJobs.length - 1; i >= 0; i--) {
                if (liveJobs[i].applywizz_id === id && liveJobs[i].status !== 'PROCESSING') liveJobs.splice(i, 1);
            }
            return { clearedQueue, clearedBacklog };
        },
        blacklistClient(id) {
            blacklistedClients.add(id);
            return this.purgeClient(id);
        },
        updateClientCredentials(id, fields) {
            let changed = 0;
            for (const job of [...liveJobs, ...backlogJobs]) {
                if (job.applywizz_id !== id) continue;
                Object.assign(job, fields);
                changed++;
            }
            return changed;
        },
        clear() {
            liveJobs.length = 0;
            backlogJobs.length = 0;
        },
        complete(job, { reason, fatalLoginError = false, isRunActive = false, nowMs, randomFn } = {}) {
            const index = liveJobs.findIndex(item => item.id === job.id);
            if (index !== -1) liveJobs.splice(index, 1);
            const uid = job.applywizz_id;
            const isCapped = (successCounts[uid] || 0) >= 10;
            if (fatalLoginError) {
                if (!isCapped) fatalLoginClients.add(uid);
                for (let i = backlogJobs.length - 1; i >= 0; i--) {
                    if (backlogJobs[i].applywizz_id === uid) backlogJobs.splice(i, 1);
                }
                return { kind: isCapped ? 'capped' : 'fatal' };
            }
            if (isCapped) {
                for (let i = backlogJobs.length - 1; i >= 0; i--) {
                    const queuedJob = backlogJobs[i];
                    if (queuedJob.applywizz_id === uid && queuedJob.capOverride !== true) {
                        backlogJobs.splice(i, 1);
                    }
                }
                if (!backlogJobs.some(queuedJob => queuedJob.applywizz_id === uid && queuedJob.capOverride === true)) {
                    return { kind: 'capped' };
                }
            }
            if (!isRunActive) return { kind: 'inactive' };
            const nextIndex = backlogJobs.findIndex(item => item.applywizz_id === uid && (!isCapped || item.capOverride === true));
            if (nextIndex === -1) return { kind: 'empty' };
            const nextJob = backlogJobs.splice(nextIndex, 1)[0];
            const schedule = computeNextJobSchedule(reason, nowMs, randomFn);
            nextJob.status = schedule.status;
            nextJob.cooldown_until_ms = schedule.cooldown_until_ms;
            nextJob.cooldown_until = schedule.cooldown_until;
            liveJobs.push(nextJob);
            return { kind: schedule.skipCooldown ? 'immediate' : 'cooldown', nextJob };
        },
        nextDispatchable({ activeUsers, activeWorkers, maxWorkers }) {
            if (activeWorkers >= maxWorkers) return null;
            while (true) {
                const cappedLiveIndex = liveJobs.findIndex(job =>
                    job.status !== 'PROCESSING' &&
                    !activeUsers.has(job.applywizz_id) &&
                    job.capOverride !== true &&
                    (successCounts[job.applywizz_id] || 0) >= 10
                );
                if (cappedLiveIndex !== -1) {
                    const [cappedJob] = liveJobs.splice(cappedLiveIndex, 1);
                    const overrideIndex = backlogJobs.findIndex(job =>
                        job.applywizz_id === cappedJob.applywizz_id && job.capOverride === true
                    );
                    if (overrideIndex !== -1) liveJobs.push(backlogJobs.splice(overrideIndex, 1)[0]);
                    continue;
                }
                const job = liveJobs.find(item => item.status === 'PENDING' && !activeUsers.has(item.applywizz_id));
                if (!job) return null;
                if ((successCounts[job.applywizz_id] || 0) < 10 || job.capOverride === true) return job;
                liveJobs.splice(liveJobs.indexOf(job), 1);
            }
        },
        expireCooldowns(nowMs) {
            const expired = [];
            for (const job of liveJobs) {
                if (job.status === 'COOLDOWN' && nowMs >= job.cooldown_until_ms) {
                    job.status = 'PENDING';
                    job.cooldown_until = '';
                    job.cooldown_until_ms = 0;
                    expired.push(job.applywizz_id);
                }
            }
            return expired;
        },
        ingest(rows, options = {}) {
            const {
                source, limit = Infinity, todayCounts = new Map(),
                todayCount = 0, clientId, extendCap = false,
                precheckedClients = [], credentials = new Map(), defaultPassword
            } = options;
            if (source === 'manual' && clientId) purged.delete(clientId);
            const keys = new Set([...liveJobs, ...backlogJobs]
                .filter(job => job && job.applywizz_id && job.url)
                .map(job => `${String(job.applywizz_id).trim()}::${String(job.url).trim()}`));
            let nextId = Math.max(0, ...liveJobs.map(job => job.id || 0), ...backlogJobs.map(job => job.id || 0));
            const accepted = [];
            const maxAccepted = source === 'manual' && !extendCap ? Math.min(limit, Math.max(1, 10 - todayCount)) : limit;
            for (const row of rows) {
                if (!row || !row.applywizz_id || !row.url || accepted.length >= maxAccepted) continue;
                const uid = row.applywizz_id;
                if (source === 'background' &&
                    (purged.has(uid) || blacklistedClients.has(uid) || fatalLoginClients.has(uid) || (successCounts[uid] || 0) >= 10)) continue;
                if ((source === 'fresh' || source === 'merge') && (todayCounts.get(uid) || 0) >= 10) continue;
                const key = `${String(uid).trim()}::${String(row.url).trim()}`;
                if (source !== 'fresh' && keys.has(key)) continue;
                keys.add(key);
                if (!source) {
                    accepted.push({ ...row, id: ++nextId });
                    continue;
                }
                const checked = precheckedClients.find(client => client.applywizz_id === uid);
                accepted.push({
                    id: ++nextId, applywizz_id: uid, email_id: row.email_id,
                    password: row.custom_password || credentials.get(uid)?.dice_password || defaultPassword,
                    zoho_connected: checked ? checked.zoho_connected : false,
                    url: row.url, job_name: row.job_name, company: row.company,
                    status: 'PENDING', cooldown_until: '', cooldown_until_ms: 0,
                    ...(source === 'manual' && extendCap ? { capOverride: true } : {})
                });
            }
            backlogJobs.push(...accepted);
            const clientsInLiveQueue = new Set(liveJobs.map(job => job.applywizz_id));
            const promotable = source === 'background' ? [...backlogJobs]
                : source === 'merge' ? rows : accepted;
            for (const job of promotable) {
                const uid = job.applywizz_id;
                if (clientsInLiveQueue.has(uid)) continue;
                if (source === 'background' && ((successCounts[uid] || 0) >= 10 || fatalLoginClients.has(uid))) continue;
                const index = backlogJobs.findIndex(candidate => candidate.applywizz_id === uid);
                if (index !== -1) {
                    liveJobs.push(backlogJobs.splice(index, 1)[0]);
                    clientsInLiveQueue.add(uid);
                }
            }
            return { accepted: accepted.length };
        },
        snapshot() {
            return { live: [...liveJobs], backlog: [...backlogJobs] };
        }
    };
}

module.exports = { createJobQueueState };

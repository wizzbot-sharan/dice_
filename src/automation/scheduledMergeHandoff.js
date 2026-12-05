async function completeScheduledMerge({
    runId, lifecycle, persistBacklog, persistLiveQueue, ensureDailyRun,
    ensureBrowserOpen, hasPendingJobs, dispatch
}) {
    if (!lifecycle.isCurrent(runId)) return false;
    await persistBacklog();
    if (!lifecycle.isCurrent(runId)) return false;
    await persistLiveQueue();
    if (!lifecycle.isCurrent(runId)) return false;
    await ensureDailyRun();
    if (!lifecycle.isCurrent(runId)) return false;
    if (hasPendingJobs()) {
        await ensureBrowserOpen(runId);
        if (!lifecycle.isCurrent(runId)) return false;
        dispatch();
    }
    return true;
}

module.exports = { completeScheduledMerge };

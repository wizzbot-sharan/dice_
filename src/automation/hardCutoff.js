/**
 * Returns true when there is active run, browser, or queue state that requires the 2:00 AM cutoff.
 */
function shouldRunHardCutoff({
    isRunActive = false,
    currentRunId = null,
    globalBrowser = null,
    jobQueue = [],
    masterBacklog = []
} = {}) {
    return Boolean(
        isRunActive ||
        currentRunId ||
        globalBrowser ||
        jobQueue.length > 0 ||
        masterBacklog.length > 0
    );
}

async function runHardCutoff({ stopRun, persistLiveQueue, persistBacklog, flushLogs }) {
    const stopping = stopRun();
    await Promise.all([persistLiveQueue(), persistBacklog()]);
    await stopping;
    await flushLogs();
}

module.exports = { shouldRunHardCutoff, runHardCutoff };

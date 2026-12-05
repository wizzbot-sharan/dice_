async function runHardCutoff({ stopRun, persistLiveQueue, persistBacklog, flushLogs }) {
    const stopping = stopRun();
    await Promise.all([persistLiveQueue(), persistBacklog()]);
    await stopping;
    await flushLogs();
}

module.exports = { runHardCutoff };

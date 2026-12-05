const { nextPollScope } = require('./pollScope');

function createPollLifecycle({
    onPoll,
    intervalMs = 30 * 60 * 1000,
    setIntervalFn = setInterval,
    clearIntervalFn = clearInterval
}) {
    let active = false;
    let clientId = null;
    let runId = 0;
    let timer = null;

    function ensureTimer() {
        if (timer) return;
        timer = setIntervalFn(() => {
            if (active) onPoll(clientId, runId);
        }, intervalMs);
    }

    function claimManual(requestedClientId) {
        if (active) return runId;
        runId += 1;
        active = true;
        clientId = nextPollScope(clientId, 'manual-start', requestedClientId);
        ensureTimer();
        return runId;
    }

    function claimScheduled() {
        if (active) {
            clientId = nextPollScope(clientId, 'scheduled-merge');
            return runId;
        }
        runId += 1;
        active = true;
        clientId = nextPollScope(clientId, 'scheduled-start');
        ensureTimer();
        return runId;
    }

    function stop() {
        active = false;
        runId += 1;
        if (timer) clearIntervalFn(timer);
        timer = null;
        clientId = null;
    }

    return {
        claimManual,
        claimScheduled,
        stop,
        isCurrent(candidateRunId) {
            return active && candidateRunId === runId;
        },
        continueIfCurrent(candidateRunId, continuation) {
            if (!active || candidateRunId !== runId) return false;
            continuation();
            return true;
        },
        currentScope() {
            return clientId;
        }
    };
}

module.exports = { createPollLifecycle };

const { nextPollScope } = require('./pollScope');

function createPollLifecycle({
    onPoll,
    onScopeWidened = () => {},
    intervalMs = 30 * 60 * 1000,
    setIntervalFn = setInterval,
    clearIntervalFn = clearInterval
}) {
    let active = false;
    let clientId = null;
    let runId = 0;
    let scopeVersion = 0;
    let timer = null;

    function ensureTimer() {
        if (timer) return;
        timer = setIntervalFn(() => {
            if (active) onPoll(clientId, runId, scopeVersion);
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
            const previousClientId = clientId;
            clientId = nextPollScope(clientId, 'scheduled-merge');
            if (previousClientId !== null && clientId === null) {
                scopeVersion += 1;
                onScopeWidened();
            }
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
        },
        currentRunId() {
            return active ? runId : null;
        },
        currentPollToken() {
            return scopeVersion;
        },
        isCurrentPoll(candidateRunId, candidateScopeVersion) {
            return active && candidateRunId === runId && candidateScopeVersion === scopeVersion;
        },
        continueIfCurrentPoll(candidateRunId, candidateScopeVersion, continuation) {
            if (!this.isCurrentPoll(candidateRunId, candidateScopeVersion)) return false;
            continuation();
            return true;
        }
    };
}

module.exports = { createPollLifecycle };

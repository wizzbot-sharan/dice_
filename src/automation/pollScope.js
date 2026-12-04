function nextPollScope(currentClientId, event, requestedClientId = null) {
    if (event === 'scheduled-start' || event === 'scheduled-merge') return null;
    if (event === 'manual-start') return requestedClientId;
    return currentClientId;
}

module.exports = { nextPollScope };

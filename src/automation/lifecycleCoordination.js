function createSerialOperation() {
    let pending = Promise.resolve();

    return operation => {
        const result = pending.then(operation, operation);
        pending = result.catch(() => {});
        return result;
    };
}

function createSingleFlight() {
    const inFlight = new Map();

    return (key, operation) => {
        if (inFlight.has(key)) return inFlight.get(key);

        const result = Promise.resolve().then(operation);
        inFlight.set(key, result);
        result.then(
            () => { if (inFlight.get(key) === result) inFlight.delete(key); },
            () => { if (inFlight.get(key) === result) inFlight.delete(key); }
        );
        return result;
    };
}

async function launchForCurrentRun({ runId, isCurrent, launchBrowser, publishBrowser }) {
    const browser = await launchBrowser();
    if (!isCurrent(runId)) {
        await browser.close().catch(() => {});
        return false;
    }
    publishBrowser(browser);
    return true;
}

module.exports = { createSerialOperation, createSingleFlight, launchForCurrentRun };

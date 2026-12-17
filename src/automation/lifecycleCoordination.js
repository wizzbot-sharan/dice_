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

function createBrowserLaunchOwner({ getBrowser, publishBrowser, isCurrent, isWithinOperatingHours, launchBrowser }) {
    let launching = null;

    return async runId => {
        const isValid = () => isCurrent(runId) && isWithinOperatingHours();
        if (!isValid()) return false;
        if (getBrowser()) return true;

        while (launching) {
            await launching;
            if (!isValid()) return false;
            if (getBrowser()) return true;
        }

        if (!isValid()) return false;
        const launch = Promise.resolve().then(async () => {
            let browser;
            try {
                if (!isValid()) return false;
                browser = await launchBrowser();
                if (!isValid()) {
                    await browser.close().catch(() => {});
                    return false;
                }
                if (getBrowser()) {
                    await browser.close().catch(() => {});
                    return true;
                }
                publishBrowser(browser);
                return true;
            } finally {
                if (launching === launch) launching = null;
            }
        });
        launching = launch;
        return launch;
    };
}

module.exports = { createSerialOperation, createSingleFlight, launchForCurrentRun, createBrowserLaunchOwner };

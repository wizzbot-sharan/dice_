const test = require('node:test');
const assert = require('node:assert/strict');
const { createPollLifecycle } = require('../src/automation/pollLifecycle');

function createFakeTimers() {
    const timers = [];
    return {
        timers,
        setInterval(callback, delay) {
            const timer = { callback, delay, cleared: false };
            timers.push(timer);
            return timer;
        },
        clearInterval(timer) {
            timer.cleared = true;
        }
    };
}

test('scheduled merge during manual persistence keeps global scope after manual continuation', () => {
    const fake = createFakeTimers();
    const lifecycle = createPollLifecycle({ setIntervalFn: fake.setInterval, clearIntervalFn: fake.clearInterval, onPoll() {} });

    const manualRun = lifecycle.claimManual('client-1');
    const scheduledRun = lifecycle.claimScheduled();

    assert.equal(scheduledRun, manualRun);
    assert.equal(lifecycle.currentScope(), null);
    assert.equal(lifecycle.isCurrent(manualRun), true);
});

test('a poll from a stopped run cannot mutate the restarted manual run', () => {
    const fake = createFakeTimers();
    const lifecycle = createPollLifecycle({ setIntervalFn: fake.setInterval, clearIntervalFn: fake.clearInterval, onPoll() {} });
    const oldRun = lifecycle.claimScheduled();

    lifecycle.stop();
    const newRun = lifecycle.claimManual('client-2');

    assert.equal(lifecycle.isCurrent(oldRun), false);
    assert.equal(lifecycle.isCurrent(newRun), true);
    assert.equal(lifecycle.currentScope(), 'client-2');
});

test('a deferred precheck resolving after restart cannot mutate the successor queue', async () => {
    const fake = createFakeTimers();
    const lifecycle = createPollLifecycle({ setIntervalFn: fake.setInterval, clearIntervalFn: fake.clearInterval, onPoll() {} });
    const oldRun = lifecycle.claimScheduled();
    let resolvePrecheck;
    let queue = [];
    const pendingPrecheck = (async () => {
        const prechecked = await new Promise(resolve => {
            resolvePrecheck = resolve;
        });
        return lifecycle.continueIfCurrent(oldRun, () => {
            queue = prechecked;
        });
    })();

    lifecycle.stop();
    lifecycle.claimManual('client-2');
    resolvePrecheck([{ applywizz_id: 'other-client' }]);

    assert.equal(await pendingPrecheck, false);
    assert.deepEqual(queue, []);
});

test('purge during manual persistence prevents the continuation from waking automation', async () => {
    const fake = createFakeTimers();
    const lifecycle = createPollLifecycle({ setIntervalFn: fake.setInterval, clearIntervalFn: fake.clearInterval, onPoll() {} });
    const manualRun = lifecycle.claimManual('client-1');
    let isRunActive = true;
    let engineWoke = false;
    let resolvePersistence;
    const continuation = (async () => {
        await new Promise(resolve => {
            resolvePersistence = resolve;
        });
        return lifecycle.continueIfCurrent(manualRun, () => {
            isRunActive = true;
            engineWoke = true;
        });
    })();

    lifecycle.stop();
    isRunActive = false;
    resolvePersistence();

    assert.equal(await continuation, false);
    assert.equal(isRunActive, false);
    assert.equal(engineWoke, false);
});

test('an active manual request preserves the existing timer and the callback reads current scope', () => {
    const fake = createFakeTimers();
    const polls = [];
    const lifecycle = createPollLifecycle({
        setIntervalFn: fake.setInterval,
        clearIntervalFn: fake.clearInterval,
        onPoll: (scope, runId) => polls.push({ scope, runId })
    });
    const runId = lifecycle.claimScheduled();
    const firstTimer = fake.timers[0];

    lifecycle.claimManual('client-3');
    firstTimer.callback();

    assert.equal(fake.timers.length, 1);
    assert.equal(firstTimer.cleared, false);
    assert.deepEqual(polls, [{ scope: null, runId }]);
});

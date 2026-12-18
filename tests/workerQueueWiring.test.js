const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { createJobQueueState } = require('../src/automation/jobQueue');

const workerSource = readFileSync(join(__dirname, '../worker.js'), 'utf8');

function workerSection(startMarker, endMarker) {
    const start = workerSource.indexOf(startMarker);
    const end = workerSource.indexOf(endMarker, start + 1);
    assert.notEqual(start, -1, `missing worker section start ${startMarker}`);
    assert.notEqual(end, -1, `missing worker section end ${endMarker}`);
    return workerSource.slice(start, end);
}

test('checkQueue dispatch state includes live jobs, backlog, and in-memory completion counts', () => {
    const source = workerSection('async function checkQueue()', 'function startCooldownEngine()');
    assert.match(source, /createJobQueueState\(\{\s*live:\s*jobQueue,\s*backlog:\s*masterBacklog,\s*successCounts:\s*clientSuccessCounts\s*\}\)/);
    assert.match(source, /\(\{\s*live:\s*jobQueue,\s*backlog:\s*masterBacklog\s*\}\s*=\s*queueState\.snapshot\(\)\)/);
});

test('manual intake queue state receives the authoritative in-memory completion counts', () => {
    const source = workerSection('const runClientAction = async body => {', 'const triggerRunAction = async body => {');
    assert.match(source, /createJobQueueState\(\{\s*live:\s*jobQueue,\s*backlog:\s*masterBacklog,\s*successCounts:\s*clientSuccessCounts\s*\}\)/);
});

test('dispatch handoff uses in-memory cap when the manual DB count was lower', () => {
    const live = [{ id: 1, applywizz_id: 'A', url: '/ordinary', status: 'PENDING' }];
    const successCounts = { A: 10 };

    // Mirrors the worker's manual intake snapshot and its later dispatch snapshot.
    const intakeState = createJobQueueState({ live, backlog: [], successCounts });
    intakeState.ingest([{
        applywizz_id: 'A', url: '/extended', email_id: 'a@example.test',
        job_name: 'Engineer', company: 'Acme'
    }], {
        source: 'manual', clientId: 'A', todayCount: 0, extendCap: true
    });
    const intakeSnapshot = intakeState.snapshot();
    const dispatchState = createJobQueueState({
        live: intakeSnapshot.live, backlog: intakeSnapshot.backlog, successCounts
    });

    const nextJob = dispatchState.nextDispatchable({
        activeUsers: new Set(), activeWorkers: 0, maxWorkers: 10
    });
    assert.equal(nextJob?.url, '/extended');
    assert.equal(nextJob?.capOverride, true);
    assert.deepEqual(dispatchState.snapshot().backlog, []);
});

test('scheduled merge early returns hand off existing queues to persistence and dispatch', () => {
    const source = workerSection('async function startJobRun(isFresh = true)', "sysLog('=== STARTING SCHEDULED JOB RUN (FRESH MODE) ===')");
    const earlyReturnBranches = source.slice(0, source.indexOf('const clientsToPrecheck'));

    assert.equal((earlyReturnBranches.match(/await completeScheduledMerge\(/g) || []).length, 2);
    assert.match(source, /const scheduledRunId = pollLifecycle\.claimScheduled\(\)/);
});

test('worker serializes syncLiveQueue, coalesces checkQueue, removes pkill, fail-closes cap queries, and keeps CRON_SCHEDULE in runtime timezone', () => {
    assert.match(workerSource, /const serializeLiveQueueSync = createSerialOperation\(\);/);
    const syncSection = workerSection('async function syncLiveQueue()', 'async function syncMasterBacklog()');
    assert.match(syncSection, /return serializeLiveQueueSync\(async \(\) => \{/);

    const checkQueueSection = workerSection('async function checkQueue()', 'function startCooldownEngine()');
    assert.match(checkQueueSection, /if \(isCheckQueueRunning\)\s*\{\s*hasPendingCheckQueue = true;\s*return;\s*\}/);
    assert.match(checkQueueSection, /while \(hasPendingCheckQueue\)/);

    const terminateSection = workerSection('async function terminateJobRun(reason)', 'async function pollAndIngestNewJobs(');
    assert.doesNotMatch(terminateSection, /pkill/);
    assert.match(terminateSection, /FILTER\s*\([^\n]*no_apply_button[^\n]*\)\s+as\s+failed/i);
    assert.match(terminateSection, /FILTER\s*\([^\n]*no apply button[^\n]*\)\s+as\s+failed/i);

    const capSection = workerSection('async function getTodayClientCompletedCount(', 'async function startJobRun(');
    assert.doesNotMatch(capSection, /catch\s*\([^)]*\)\s*\{\s*return 0;/);
    assert.doesNotMatch(capSection, /return new Map\(\);/);

    const cronSection = workerSource.slice(workerSource.indexOf('if (process.env.CRON_SCHEDULE)'));
    assert.match(cronSection, /cron\.schedule\(process\.env\.CRON_SCHEDULE,\s*\(\)\s*=>\s*\{[\s\S]*?\}\);/);
    assert.doesNotMatch(cronSection, /timezone:\s*'Asia\/Kolkata'/);
});

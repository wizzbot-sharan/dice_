const test = require('node:test');
const assert = require('node:assert/strict');
const {
    shouldCaptureFailureArtifacts,
    buildFailureS3Keys,
    formatFailureReason,
    buildFailureDebugPayload
} = require('../src/integrations/failureDiagnostics');

test('shouldCaptureFailureArtifacts excludes no_apply_button and operating window aborts', () => {
    assert.equal(shouldCaptureFailureArtifacts('no_apply_button'), false);
    assert.equal(shouldCaptureFailureArtifacts('Action aborted: Outside active operating window or cutoff reached.'), false);
    assert.equal(shouldCaptureFailureArtifacts('Login Timeout: Did not reach Next/Submit button after login.'), true);
    assert.equal(shouldCaptureFailureArtifacts('Login Failed: Invalid credentials or account blocked.'), true);
    assert.equal(shouldCaptureFailureArtifacts('locator.waitFor: Timeout 15000ms exceeded.'), true);
    assert.equal(shouldCaptureFailureArtifacts(''), true);
    assert.equal(shouldCaptureFailureArtifacts(undefined), true);
});

test('buildFailureS3Keys sanitizes identifiers and formats PNG and JSON debug keys', () => {
    const keys = buildFailureS3Keys({
        basePath: 'dice-screenshots/',
        runId: 'RUN:2026/12/17',
        applywizzId: 'AWL-101',
        company: 'Acme / Corp*',
        jobName: 'Senior: Node.js <Dev>',
        timestamp: 1700000000000
    });

    assert.equal(
        keys.pngKey,
        'dice-screenshots/debug-failures/RUN-2026-12-17/AWL-101/1700000000000_Acme - Corp-_Senior- Node.js -Dev-.png'
    );
    assert.equal(
        keys.jsonKey,
        'dice-screenshots/debug-failures/RUN-2026-12-17/AWL-101/1700000000000_Acme - Corp-_Senior- Node.js -Dev-.json'
    );
});

test('formatFailureReason includes stage, error message, URL, and heading within maxLength', () => {
    const reason = formatFailureReason({
        stage: 'login_post_submit',
        errorMessage: 'Login Timeout: Did not reach Next/Submit button after login.',
        pageUrl: 'https://www.dice.com/dashboard/verify',
        headingText: 'Verify your identity'
    });

    assert.equal(
        reason,
        '[login_post_submit] Login Timeout: Did not reach Next/Submit button after login. | url=https://www.dice.com/dashboard/verify | heading=Verify your identity'
    );

    const truncated = formatFailureReason({
        stage: 'wizard_step_2',
        errorMessage: 'x'.repeat(600),
        pageUrl: 'https://www.dice.com/apply',
        headingText: 'Application',
        maxLength: 120
    });

    assert.equal(truncated.length, 120);
    assert.ok(truncated.startsWith('[wizard_step_2] '));
    assert.ok(truncated.endsWith('...'));
});

test('buildFailureDebugPayload builds structured debug payload with recent logs', () => {
    const payload = buildFailureDebugPayload({
        runId: 'RUN-1',
        applywizzId: 'AWL-1',
        emailId: 'user@example.com',
        jobName: 'Backend Engineer',
        company: 'Acme',
        jobUrl: 'https://www.dice.com/job-detail/123',
        stage: 'wizard_step_1',
        errorMessage: 'Timeout 15000ms exceeded',
        pageUrl: 'https://www.dice.com/apply/123',
        pageTitle: 'Apply - Dice',
        headingText: 'Screening Questions',
        alertText: 'Required field missing',
        screenshotUrl: 'https://bucket.s3.us-east-1.amazonaws.com/key.png',
        recentLogs: ['line 1', 'line 2'],
        timestamp: '2026-12-17T15:30:00.000Z'
    });

    assert.deepEqual(payload, {
        runId: 'RUN-1',
        applywizzId: 'AWL-1',
        emailId: 'user@example.com',
        jobName: 'Backend Engineer',
        company: 'Acme',
        jobUrl: 'https://www.dice.com/job-detail/123',
        stage: 'wizard_step_1',
        errorMessage: 'Timeout 15000ms exceeded',
        pageUrl: 'https://www.dice.com/apply/123',
        pageTitle: 'Apply - Dice',
        headingText: 'Screening Questions',
        alertText: 'Required field missing',
        screenshotUrl: 'https://bucket.s3.us-east-1.amazonaws.com/key.png',
        recentLogs: ['line 1', 'line 2'],
        timestamp: '2026-12-17T15:30:00.000Z'
    });
});

const { test } = require('node:test');
const assert = require('node:assert/strict');

test('classifies server cap confirmation using the authoritative completed count', async () => {
    const { classifyRunClientResponse } = await import('../dashboard/src/api/runClient.js');
    assert.deepEqual(
        classifyRunClientResponse(400, { requires_confirmation: true, completed_count: 10 }),
        { kind: 'confirm-cap', completedCount: 10 }
    );
});

test('distinguishes successful and ordinary error responses', async () => {
    const { classifyRunClientResponse } = await import('../dashboard/src/api/runClient.js');
    assert.deepEqual(
        classifyRunClientResponse(200, { success: true, message: 'Queued' }),
        { kind: 'success', message: 'Queued' }
    );
    assert.deepEqual(
        classifyRunClientResponse(500, { error: 'Unavailable' }),
        { kind: 'error', message: 'Unavailable' }
    );
});

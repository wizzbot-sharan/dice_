const test = require('node:test');
const assert = require('node:assert/strict');

let requestJson;
test.before(async () => {
    ({ requestJson } = await import('../dashboard/src/api/client.js'));
});

test('requestJson returns parsed successful JSON', async () => {
    const data = { ok: true };
    const result = await requestJson('/api/example', {}, async () => ({
        ok: true,
        json: async () => data
    }));

    assert.equal(result, data);
});

test('requestJson rejects non-2xx responses with a displayable message', async () => {
    await assert.rejects(
        requestJson('/api/example', {}, async () => ({
            ok: false,
            status: 503,
            json: async () => ({ error: 'Service unavailable' })
        })),
        /Service unavailable/
    );
});

test('requestJson rejects invalid JSON with a displayable message', async () => {
    await assert.rejects(
        requestJson('/api/example', {}, async () => ({
            ok: true,
            json: async () => { throw new SyntaxError('Unexpected token'); }
        })),
        /invalid JSON/i
    );
});

test('requestJson preserves network errors', async () => {
    const networkError = new Error('Network offline');

    await assert.rejects(
        requestJson('/api/example', {}, async () => { throw networkError; }),
        networkError
    );
});

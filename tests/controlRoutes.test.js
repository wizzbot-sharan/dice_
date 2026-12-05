const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createControlsRouter } = require('../src/http/routes/controls');

async function withServer(actions, fn) {
    const app = express();
    app.use(express.json());
    app.use(createControlsRouter({ actions }));
    const server = await new Promise(resolve => {
        const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
    });
    try {
        await fn(`http://127.0.0.1:${server.address().port}`);
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
}

test('POST /api/run-client preserves the cap confirmation response', async () => {
    await withServer({
        runClient: async body => ({
            status: 400,
            body: { requires_confirmation: true, completed_count: 10, applywizz_id: body.applywizz_id }
        })
    }, async base => {
        const response = await fetch(`${base}/api/run-client`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ applywizz_id: 'client-1' })
        });
        assert.equal(response.status, 400);
        assert.deepEqual(await response.json(), {
            requires_confirmation: true,
            completed_count: 10,
            applywizz_id: 'client-1'
        });
    });
});

test('POST /api/purge-client passes request body and preserves the action response', async () => {
    let received;
    await withServer({
        purgeClient: async body => {
            received = body;
            return { status: 200, body: { success: true, total_cleared: 3 } };
        }
    }, async base => {
        const response = await fetch(`${base}/api/purge-client`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ applywizz_id: 'client-2' })
        });
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), { success: true, total_cleared: 3 });
    });
    assert.deepEqual(received, { applywizz_id: 'client-2' });
});

test('blacklist and credential controls retain their methods and paths', async () => {
    const calls = [];
    const actions = Object.fromEntries([
        'listBlacklistedClients', 'blacklistClient', 'restoreClient',
        'saveClientCredentials', 'resetClientCredentials'
    ].map(name => [name, async input => {
        calls.push([name, input]);
        return { status: 200, body: { action: name } };
    }]));

    await withServer(actions, async base => {
        const requests = [
            ['GET', '/api/blacklisted-clients'],
            ['POST', '/api/blacklisted-clients', { applywizz_id: 'client-3' }],
            ['DELETE', '/api/blacklisted-clients/client-3'],
            ['POST', '/api/client-credentials', { applywizz_id: 'client-3' }],
            ['DELETE', '/api/client-credentials/client-3']
        ];
        for (const [method, route, body] of requests) {
            const response = await fetch(`${base}${route}`, {
                method,
                ...(body ? {
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify(body)
                } : {})
            });
            assert.equal(response.status, 200, `${method} ${route}`);
        }
    });

    assert.deepEqual(calls.map(([name]) => name), [
        'listBlacklistedClients', 'blacklistClient', 'restoreClient',
        'saveClientCredentials', 'resetClientCredentials'
    ]);
});

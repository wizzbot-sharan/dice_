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

test('unexpected control errors do not expose connection details', async () => {
    await withServer({
        runClient: async () => { throw new Error('failed for postgres://user:secret@db.example.test/app'); }
    }, async base => {
        const response = await fetch(`${base}/api/run-client`, { method: 'POST' });
        assert.equal(response.status, 500);
        assert.deepEqual(await response.json(), { error: 'Internal server error' });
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

test('maintenance controls preserve their methods, statuses, and action bodies', async () => {
    const expected = {
        triggerRun: { status: 200, body: { message: 'Automation started successfully.' } },
        purgeQueue: { status: 200, body: { message: 'Queue Purged Successfully', cleared: 4 } },
        syncClients: { status: 200, body: { message: 'Sync started successfully.' } },
        archiveSummary: { status: 200, body: { countOlderThan24h: 5, totalScraped: 8, totalArchived: 2, isArchiving: false } },
        archiveScrapedJobs: { status: 409, body: { error: 'Job archiving is already in progress.' } }
    };
    const calls = [];
    const actions = Object.fromEntries(Object.entries(expected).map(([name, result]) => [name, async input => {
        calls.push([name, input]);
        return result;
    }]));

    await withServer(actions, async base => {
        const requests = [
            ['POST', '/api/trigger', 'triggerRun', { mode: 'fresh' }],
            ['POST', '/api/purge-queue', 'purgeQueue'],
            ['POST', '/api/sync-clients', 'syncClients'],
            ['GET', '/api/archive-summary', 'archiveSummary'],
            ['POST', '/api/archive-scraped-jobs', 'archiveScrapedJobs']
        ];

        for (const [method, route, name, body] of requests) {
            const response = await fetch(`${base}${route}`, {
                method,
                ...(body ? {
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify(body)
                } : {})
            });
            assert.equal(response.status, expected[name].status, `${method} ${route}`);
            assert.deepEqual(await response.json(), expected[name].body);
        }
    });

    assert.deepEqual(calls, [
        ['triggerRun', { mode: 'fresh' }],
        ['purgeQueue', undefined],
        ['syncClients', undefined],
        ['archiveSummary', undefined],
        ['archiveScrapedJobs', undefined]
    ]);
});

test('maintenance control action rejection does not expose internal errors', async () => {
    await withServer({ archiveSummary: async () => { throw new Error('query failed'); } }, async base => {
        const response = await fetch(`${base}/api/archive-summary`);
        assert.equal(response.status, 500);
        assert.deepEqual(await response.json(), { error: 'Internal server error' });
    });
});

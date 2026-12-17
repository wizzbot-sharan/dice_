const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createLoginHandler } = require('../src/http/dashboardAuth');

test('login API accepts configured credentials and rejects invalid credentials', async () => {
    const app = express();
    app.use(express.json());
    app.post('/api/auth/login', createLoginHandler({
        DASHBOARD_USERNAME: 'operator', DASHBOARD_PASSWORD: 'passphrase'
    }));
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve, reject) => {
        server.once('listening', resolve);
        server.once('error', reject);
    });
    try {
        const endpoint = `http://127.0.0.1:${server.address().port}/api/auth/login`;
        const request = credentials => fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(credentials)
        });
        const denied = await request({ username: 'operator', password: 'wrong' });
        assert.equal(denied.status, 401);
        assert.deepEqual(await denied.json(), { error: 'Invalid username or password' });
        const accepted = await request({ username: 'operator', password: 'passphrase' });
        assert.equal(accepted.status, 200);
        assert.deepEqual(await accepted.json(), { success: true, token: 'applywizz-session-token' });
    } finally {
        await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
});

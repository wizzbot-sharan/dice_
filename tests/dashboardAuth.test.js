const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createLoginHandler, createAuthMiddleware, verifyAuthToken } = require('../src/http/dashboardAuth');

test('login API accepts configured credentials, returns signed token, and rejects invalid credentials', async () => {
    const config = {
        DASHBOARD_USERNAME: 'operator',
        DASHBOARD_PASSWORD: 'passphrase',
        DASHBOARD_AUTH_SECRET: 'test-signing-secret'
    };
    const app = express();
    app.use(express.json());
    app.post('/api/auth/login', createLoginHandler(config));
    app.get('/api/protected', createAuthMiddleware(config), (req, res) => {
        res.json({ ok: true, sub: req.auth.sub });
    });

    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve, reject) => {
        server.once('listening', resolve);
        server.once('error', reject);
    });
    try {
        const base = `http://127.0.0.1:${server.address().port}`;
        const request = credentials => fetch(`${base}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(credentials)
        });
        const denied = await request({ username: 'operator', password: 'wrong' });
        assert.equal(denied.status, 401);
        assert.deepEqual(await denied.json(), { error: 'Invalid username or password' });

        const accepted = await request({ username: 'operator', password: 'passphrase' });
        assert.equal(accepted.status, 200);
        const body = await accepted.json();
        assert.equal(body.success, true);
        assert.equal(typeof body.token, 'string');
        assert.notEqual(body.token, 'applywizz-session-token');

        const verified = verifyAuthToken(body.token, config.DASHBOARD_AUTH_SECRET);
        assert.equal(verified?.sub, 'operator');

        const missingAuth = await fetch(`${base}/api/protected`);
        assert.equal(missingAuth.status, 401);

        const invalidAuth = await fetch(`${base}/api/protected`, {
            headers: { Authorization: 'Bearer invalid.token' }
        });
        assert.equal(invalidAuth.status, 401);

        const validAuth = await fetch(`${base}/api/protected`, {
            headers: { Authorization: `Bearer ${body.token}` }
        });
        assert.equal(validAuth.status, 200);
        assert.deepEqual(await validAuth.json(), { ok: true, sub: 'operator' });
    } finally {
        await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
});

test('login and auth middleware fail closed with 503 when credentials or secret are missing', async () => {
    const app = express();
    app.use(express.json());
    app.post('/api/auth/login', createLoginHandler({}));
    app.get('/api/protected', createAuthMiddleware({}), (req, res) => {
        res.json({ ok: true });
    });

    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve, reject) => {
        server.once('listening', resolve);
        server.once('error', reject);
    });
    try {
        const base = `http://127.0.0.1:${server.address().port}`;
        const loginRes = await fetch(`${base}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: 'admin', password: 'applywizz2026' })
        });
        assert.equal(loginRes.status, 503);

        const protectedRes = await fetch(`${base}/api/protected`, {
            headers: { Authorization: 'Bearer some.token' }
        });
        assert.equal(protectedRes.status, 503);
    } finally {
        await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
});

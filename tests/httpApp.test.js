const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { createApp } = require('../src/http/app');

test('createApp mounts login, route groups, static files, and the SPA fallback in order', async () => {
    const publicDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dice-http-app-'));
    await fs.writeFile(path.join(publicDir, 'index.html'), '<main>dashboard</main>');
    await fs.writeFile(path.join(publicDir, 'fixture.txt'), 'static asset');

    const applicationsRouter = express.Router();
    applicationsRouter.get('/api/applications/test', (req, res) => res.json({ public: true }));
    let laterLoginHandlerCalled = false;
    applicationsRouter.post('/api/auth/login', (req, res, next) => {
        laterLoginHandlerCalled = true;
        next();
    });

    const analyticsRouter = express.Router();
    analyticsRouter.get('/api/stats', (req, res) => res.json({ stats: true }));
    const monitoringRouter = express.Router();
    monitoringRouter.get('/api/runs', (req, res) => res.json({ runs: true }));
    const controlsRouter = express.Router();
    controlsRouter.post('/api/test-control', (req, res) => res.json({ control: true }));

    let loginCalls = 0;
    const app = createApp({
        loginHandler: (req, res) => {
            loginCalls++;
            res.json({ loggedIn: true });
        },
        applicationsRouter,
        analyticsRouter,
        monitoringRouter,
        controlsRouter,
        publicDir
    });
    const server = await new Promise(resolve => {
        const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
    });

    try {
        const base = `http://127.0.0.1:${server.address().port}`;
        const login = await fetch(`${base}/api/auth/login`, { method: 'POST' });
        assert.equal(login.status, 200);
        assert.deepEqual(await login.json(), { loggedIn: true });
        assert.equal(loginCalls, 1);
        assert.equal(laterLoginHandlerCalled, false);
        assert.equal(app.router.stack.filter(layer => layer.route?.path === '/api/auth/login').length, 1);

        for (const [route, expected] of [
            ['/api/applications/test', { public: true }],
            ['/api/stats', { stats: true }],
            ['/api/runs', { runs: true }]
        ]) {
            const response = await fetch(`${base}${route}`);
            assert.equal(response.status, 200, route);
            assert.deepEqual(await response.json(), expected);
        }

        const control = await fetch(`${base}/api/test-control`, { method: 'POST' });
        assert.equal(control.status, 200);
        assert.deepEqual(await control.json(), { control: true });

        const staticAsset = await fetch(`${base}/fixture.txt`);
        assert.equal(await staticAsset.text(), 'static asset');
        const spaFallback = await fetch(`${base}/dashboard/route`);
        assert.equal(await spaFallback.text(), '<main>dashboard</main>');
    } finally {
        await new Promise(resolve => server.close(resolve));
        await fs.rm(publicDir, { recursive: true, force: true });
    }
});

test('createApp enforces requireAuth on protected routers while keeping public routes and SPA fallback open', async () => {
    const publicDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dice-http-app-auth-'));
    await fs.writeFile(path.join(publicDir, 'index.html'), '<main>dashboard</main>');

    const applicationsRouter = express.Router();
    applicationsRouter.get('/api/applications/counts', (req, res) => res.json({ counts: {} }));
    const analyticsRouter = express.Router();
    analyticsRouter.get('/api/stats', (req, res) => res.json({ stats: true }));
    const monitoringRouter = express.Router();
    monitoringRouter.get('/api/runs', (req, res) => res.json({ runs: true }));
    const controlsRouter = express.Router();
    controlsRouter.post('/api/trigger', (req, res) => res.json({ triggered: true }));

    const requireAuth = (req, res, next) => {
        if (req.headers.authorization === 'Bearer valid-token') {
            return next();
        }
        return res.status(401).json({ error: 'Unauthorized' });
    };

    const app = createApp({
        loginHandler: (req, res) => res.json({ token: 'valid-token' }),
        applicationsRouter,
        analyticsRouter,
        monitoringRouter,
        controlsRouter,
        publicDir,
        requireAuth,
        allowedOrigins: ['https://allowed.example']
    });
    const server = await new Promise(resolve => {
        const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
    });

    try {
        const base = `http://127.0.0.1:${server.address().port}`;
        const login = await fetch(`${base}/api/auth/login`, { method: 'POST' });
        assert.equal(login.status, 200);

        const counts = await fetch(`${base}/api/applications/counts`);
        assert.equal(counts.status, 200);

        const blockedStats = await fetch(`${base}/api/stats`);
        assert.equal(blockedStats.status, 401);

        const blockedRuns = await fetch(`${base}/api/runs`);
        assert.equal(blockedRuns.status, 401);

        const blockedTrigger = await fetch(`${base}/api/trigger`, { method: 'POST' });
        assert.equal(blockedTrigger.status, 401);

        const allowedStats = await fetch(`${base}/api/stats`, {
            headers: {
                Authorization: 'Bearer valid-token',
                Origin: 'https://allowed.example'
            }
        });
        assert.equal(allowedStats.status, 200);
        assert.equal(allowedStats.headers.get('access-control-allow-origin'), 'https://allowed.example');

        const disallowedOrigin = await fetch(`${base}/api/applications/counts`, {
            headers: { Origin: 'https://evil.example' }
        });
        assert.equal(disallowedOrigin.headers.get('access-control-allow-origin'), null);

        const spaFallback = await fetch(`${base}/dashboard/route`);
        assert.equal(spaFallback.status, 200);
        assert.equal(await spaFallback.text(), '<main>dashboard</main>');
    } finally {
        await new Promise(resolve => server.close(resolve));
        await fs.rm(publicDir, { recursive: true, force: true });
    }
});

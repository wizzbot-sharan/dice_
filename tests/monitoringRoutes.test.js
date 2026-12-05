const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createMonitoringRouter } = require('../src/http/routes/monitoring');

async function withServer(dependencies, fn) {
    const app = express();
    app.use(createMonitoringRouter(dependencies));
    const server = await new Promise(resolve => {
        const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
    });
    try {
        await fn(`http://127.0.0.1:${server.address().port}`);
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
}

test('GET /api/runs returns rows and preserves database error response', async () => {
    let sql;
    await withServer({ queryDB: async query => { sql = query; return [{ run_id: 'r1', status: 'Completed' }]; }, flushLogs: async () => {}, loadScreenshot: async () => null }, async base => {
        const response = await fetch(`${base}/api/runs`);
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), [{ run_id: 'r1', status: 'Completed' }]);
    });
    assert.match(sql, /^\n {12}SELECT \n {16}r\.id,/m);
    await withServer({ queryDB: async () => { throw new Error('db unavailable'); }, flushLogs: async () => {}, loadScreenshot: async () => null }, async base => {
        const response = await fetch(`${base}/api/runs`);
        assert.equal(response.status, 500);
        assert.deepEqual(await response.json(), { error: 'db unavailable' });
    });
});

test('GET /api/screenshot returns the existing 404 when the row has no screenshot', async () => {
    await withServer({ queryDB: async () => [], flushLogs: async () => {}, loadScreenshot: async () => null }, async base => {
        const response = await fetch(`${base}/api/screenshot/42`);
        assert.equal(response.status, 404);
        assert.equal(await response.text(), 'Screenshot not found');
    });
});

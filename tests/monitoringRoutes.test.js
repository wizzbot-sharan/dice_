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
    assert.match(sql, /FILTER\s*\([^\n]*no_apply_button[^\n]*\)\s+as\s+failed/i);
    assert.match(sql, /FILTER\s*\([^\n]*no apply button[^\n]*\)\s+as\s+failed/i);
    await withServer({ queryDB: async () => { throw new Error('db unavailable'); }, flushLogs: async () => {}, loadScreenshot: async () => null }, async base => {
        const response = await fetch(`${base}/api/runs`);
        assert.equal(response.status, 500);
        assert.deepEqual(await response.json(), { error: 'Internal server error' });
    });
});

test('GET /api/screenshot returns the existing 404 when the row has no screenshot', async () => {
    await withServer({ queryDB: async () => [], flushLogs: async () => {}, loadScreenshot: async () => null }, async base => {
        const response = await fetch(`${base}/api/screenshot/42`);
        assert.equal(response.status, 404);
        assert.equal(await response.text(), 'Screenshot not found');
    });
});

test('GET /api/failures/export returns filtered mid-apply failures as JSON and CSV', async () => {
    let capturedSql = '';
    let capturedParams = [];
    const sampleRows = [
        {
            id: 10,
            time: '2026-12-17T15:30:00.000Z',
            run_id: 'RUN-1',
            applywizz_id: 'AWL-1',
            name: 'Node, Dev',
            company: 'Acme "Inc"',
            url: 'https://www.dice.com/job-detail/10',
            reason: '[login_post_submit] Login Timeout',
            screenshot: 'https://bucket.s3.us-east-1.amazonaws.com/fail.png'
        }
    ];

    await withServer({
        queryDB: async (sql, params) => {
            capturedSql = sql;
            capturedParams = params;
            return sampleRows;
        },
        flushLogs: async () => {},
        loadScreenshot: async () => null
    }, async base => {
        const jsonRes = await fetch(`${base}/api/failures/export?run_id=RUN-1&applywizz_id=AWL-1`);
        assert.equal(jsonRes.status, 200);
        assert.deepEqual(await jsonRes.json(), [
            {
                ...sampleRows[0],
                screenshot_api_url: '/api/screenshot/10'
            }
        ]);
        assert.match(capturedSql, /status = 'Failed'/);
        assert.match(capturedSql, /COALESCE\(reason, ''\) != 'no_apply_button'/);
        assert.deepEqual(capturedParams, ['RUN-1', 'AWL-1']);

        const csvRes = await fetch(`${base}/api/failures/export?format=csv`);
        assert.equal(csvRes.status, 200);
        assert.match(csvRes.headers.get('content-type') || '', /text\/csv/);
        const csvText = await csvRes.text();
        assert.match(csvText, /^id,time,run_id,applywizz_id,name,company,url,reason,screenshot,screenshot_api_url\n/);
        assert.match(csvText, /"Node, Dev"/);
        assert.match(csvText, /"Acme ""Inc"""/);
    });

    await withServer({
        queryDB: async () => { throw new Error('export query failed'); },
        flushLogs: async () => {},
        loadScreenshot: async () => null
    }, async base => {
        const errRes = await fetch(`${base}/api/failures/export`);
        assert.equal(errRes.status, 500);
        assert.deepEqual(await errRes.json(), { error: 'Internal server error' });
    });
});

test('GET /api/failures/export neutralizes CSV formula injection prefixes', async () => {
    const formulaRows = [
        {
            id: 11,
            time: '2026-12-17T15:30:00.000Z',
            run_id: '=CMD()',
            applywizz_id: '+SUM(1,2)',
            name: '-1+1',
            company: '@evil',
            url: '\thttps://example.com',
            reason: '\r=HYPERLINK("http://evil")',
            screenshot: null
        }
    ];

    await withServer({
        queryDB: async () => formulaRows,
        flushLogs: async () => {},
        loadScreenshot: async () => null
    }, async base => {
        const csvRes = await fetch(`${base}/api/failures/export?format=csv`);
        assert.equal(csvRes.status, 200);
        const csvText = await csvRes.text();
        const dataLine = csvText.split('\n')[1];
        assert.match(dataLine, /'=CMD\(\)/);
        assert.match(dataLine, /"'\+SUM\(1,2\)"/);
        assert.match(dataLine, /'-1\+1/);
        assert.match(dataLine, /'@evil/);
        assert.match(dataLine, /'\thttps:\/\/example\.com/);
        assert.match(dataLine, /"'\r=HYPERLINK\(""http:\/\/evil""\)"/);
    });
});

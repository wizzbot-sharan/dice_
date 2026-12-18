const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createAnalyticsRouter } = require('../src/http/routes/analytics');
const { getTimeFilter, TZ_MAP } = require('../src/http/timeFilter');

test('time filter preserves timezone aliases and parameter numbering', () => {
    assert.equal(TZ_MAP.IST, 'Asia/Kolkata');
    assert.deepEqual(getTimeFilter('2026-12-01', '2026-12-02', 'UTC', 2), {
        clause: "(time AT TIME ZONE 'UTC' AT TIME ZONE $2) >= $3::timestamp AND (time AT TIME ZONE 'UTC' AT TIME ZONE $2) <= $4::timestamp",
        params: ['UTC', '2026-12-01', '2026-12-02']
    });
});

async function withServer(queryDB, fn) {
    const app = express();
    app.use(createAnalyticsRouter({ queryDB }));
    const server = await new Promise(resolve => {
        const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
    });
    try {
        await fn(`http://127.0.0.1:${server.address().port}`);
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
}

test('daily analytics preserves JSON rows and passes timezone/date parameters', async () => {
    const calls = [];
    await withServer(async (sql, params) => {
        calls.push({ sql, params });
        return [{ day: '2026-12-01', count: 3, clients: 2 }];
    }, async base => {
        const response = await fetch(`${base}/api/analytics/daily?from=2026-12-01&to=2026-12-02&tz=UTC`);
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), [{ day: '2026-12-01', count: 3, clients: 2 }]);
    });
    assert.deepEqual(calls[0].params, ['UTC', '2026-12-01', '2026-12-02']);
    assert.match(calls[0].sql, /^\n {12}SELECT \n {16}TO_CHAR/m);
});

test('graph-data JSON and XML keep their content types and response formats', async () => {
    const queryDB = async sql => {
        if (sql.includes('COUNT(DISTINCT applywizz_id)::int as total_clients')) return [{ total_clients: 1 }];
        if (sql.includes("TO_CHAR((time AT TIME ZONE 'UTC' AT TIME ZONE $1)")) return [{ day: '2026-12-01', count: 2, clients: 1 }];
        return [];
    };
    await withServer(queryDB, async base => {
        const json = await fetch(`${base}/api/analytics/graph-data.json?from=2026-12-01&to=2026-12-01`);
        assert.match(json.headers.get('content-type'), /^application\/json/);
        assert.equal((await json.json()).success, true);
        const xml = await fetch(`${base}/api/analytics/graph-data.xml?from=2026-12-01&to=2026-12-01`);
        assert.match(xml.headers.get('content-type'), /^application\/xml/);
        assert.equal(xml.status, 200);
        const body = await xml.text();
        assert.match(body, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<Analytics/);
        assert.match(body, /<TotalCompletedJobs>2<\/TotalCompletedJobs>/);
    });
});

test('graph-data XML escapes query parameters and error messages', async () => {
    await withServer(async () => [], async base => {
        const xml = await fetch(
            `${base}/api/analytics/graph-data.xml?tz=${encodeURIComponent('UTC"><injected/>')}&from=${encodeURIComponent('2026-12<t>')}&to=${encodeURIComponent('2026-12&"')}&date=${encodeURIComponent("2026-12'<")}`
        );
        assert.equal(xml.status, 200);
        const body = await xml.text();
        assert.equal(body.includes('<INJECTED/>'), false);
        assert.equal(body.includes('<t>'), false);
        assert.match(body, /<Timezone>UTC&quot;&gt;&lt;INJECTED\/&gt;<\/Timezone>/);
        assert.match(body, /<From>2026-12&lt;t&gt;<\/From>/);
        assert.match(body, /<To>2026-12&amp;&quot;<\/To>/);
        assert.match(body, /<Date>2026-12&apos;&lt;<\/Date>/);
    });

    await withServer(async () => {
        throw new Error('<script>alert("xss")</script>');
    }, async base => {
        const xml = await fetch(`${base}/api/analytics/graph-data.xml`);
        assert.equal(xml.status, 500);
        const body = await xml.text();
        assert.equal(body.includes('<script>'), false);
        assert.match(body, /<Message>&lt;script&gt;alert\(&quot;xss&quot;\)&lt;\/script&gt;<\/Message>/);
    });
});

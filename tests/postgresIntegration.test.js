const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createDbPool } = require('../src/db/pool');
const { createSchemaInitializer } = require('../src/db/schema');
const { createApp } = require('../src/http/app');
const { createLoginHandler } = require('../src/http/dashboardAuth');
const { createApplicationsRouter } = require('../src/http/routes/applications');
const { createAnalyticsRouter } = require('../src/http/routes/analytics');
const { createMonitoringRouter } = require('../src/http/routes/monitoring');
const { createControlsRouter } = require('../src/http/routes/controls');

const TEST_DB_URL = process.env.TEST_DATABASE_URL || '';

test('PostgreSQL integration: schema init and SQL routes work against real Postgres', { skip: !TEST_DB_URL }, async (t) => {
    const { pool, queryDB } = createDbPool({ connectionString: TEST_DB_URL, max: 4 });
    let server = null;

    t.after(async () => {
        if (server) {
            await new Promise((resolve) => server.close(resolve));
        }
        await queryDB("DELETE FROM dicev2_applied_jobs WHERE applywizz_id = 'AWL_PG_TEST'").catch(() => {});
        await queryDB("DELETE FROM clients_additional_info WHERE applywizz_id = 'AWL_PG_TEST'").catch(() => {});
        await pool.end();
    });

    await queryDB(`
        CREATE TABLE IF NOT EXISTS clients_additional_info (
            applywizz_id VARCHAR PRIMARY KEY,
            company_email VARCHAR,
            raw_payload JSONB
        );
    `);

    const initializeDatabase = createSchemaInitializer({
        queryDB,
        sysLog: () => {},
        blacklistedClients: new Set(),
        clientCredentialsMap: new Map(),
        purgedClientsToday: new Set()
    });
    await initializeDatabase();

    const today = new Date().toISOString().slice(0, 10);
    const seedTime = `${today} 12:00:00`;
    await queryDB(
        `INSERT INTO clients_additional_info (applywizz_id, company_email) VALUES ($1, $2) ON CONFLICT (applywizz_id) DO NOTHING`,
        ['AWL_PG_TEST', 'pgtest@applywizz.com']
    );
    await queryDB(
        `INSERT INTO dicev2_applied_jobs (applywizz_id, name, company, url, status, reason, time)
         VALUES ($1, $2, $3, $4, 'Completed', '', $7::timestamp),
                ($1, $5, $3, $6, 'Failed', 'Stage: submit | Error: timeout', $7::timestamp)`,
        [
            'AWL_PG_TEST',
            'PG Engineer',
            'PostgresCo',
            'https://www.dice.com/job-detail/pg-test-1',
            'PG SRE',
            'https://www.dice.com/job-detail/pg-test-2',
            seedTime
        ]
    );

    const app = createApp({
        loginHandler: createLoginHandler({}),
        applicationsRouter: createApplicationsRouter({ queryDB }),
        analyticsRouter: createAnalyticsRouter({ queryDB }),
        monitoringRouter: createMonitoringRouter({
            queryDB,
            flushLogs: async () => {},
            loadScreenshot: async () => ({ status: 404, body: 'not found' })
        }),
        controlsRouter: createControlsRouter({ actions: {} }),
        publicDir: path.join(__dirname, '../public')
    });

    await new Promise((resolve) => {
        server = app.listen(0, '127.0.0.1', resolve);
    });
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;

    const fromTs = encodeURIComponent(`${today} 00:00:00`);
    const toTs = encodeURIComponent(`${today} 23:59:59`);

    const statsRes = await fetch(`${base}/api/stats?from=${fromTs}&to=${toTs}&tz=UTC`);
    assert.equal(statsRes.status, 200);
    const statsBody = await statsRes.json();
    const pgClient = statsBody.clients.find(c => c.applywizz_id === 'AWL_PG_TEST');
    assert.ok(pgClient);
    assert.equal(Number(pgClient.completed_count), 1);
    assert.equal(Number(pgClient.failed_count), 1);

    const errorsRes = await fetch(`${base}/api/errors?from=${fromTs}&to=${toTs}&tz=UTC`);
    assert.equal(errorsRes.status, 200);
    const errorsBody = await errorsRes.json();
    assert.ok(errorsBody.some(e => e.applywizz_id === 'AWL_PG_TEST'));

    const dailyRes = await fetch(`${base}/api/analytics/daily?from=${fromTs}&to=${toTs}&tz=UTC`);
    assert.equal(dailyRes.status, 200);
    const dailyBody = await dailyRes.json();
    assert.ok(dailyBody.some(r => r.day === today && Number(r.count) >= 1));

    const hourlyRes = await fetch(`${base}/api/analytics/hourly?date=${today}&tz=UTC`);
    assert.equal(hourlyRes.status, 200);

    const countsRes = await fetch(`${base}/api/applications/counts?date=${today}`);
    assert.equal(countsRes.status, 200);
    const countsBody = await countsRes.json();
    assert.ok(countsBody.counts.some(c => c.applywizz_id === 'AWL_PG_TEST' && c.count >= 1));

    const appsRes = await fetch(`${base}/api/applications?applywizz_id=AWL_PG_TEST&date=${today}`);
    assert.equal(appsRes.status, 200);
    const appsBody = await appsRes.json();
    assert.equal(appsBody.tasks.length, 1);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const { createDbPool } = require('../src/db/pool');
const { createSchemaInitializer } = require('../src/db/schema');

test('queryDB throws clear error when connectionString is missing', async () => {
    const { pool, queryDB } = createDbPool({ connectionString: '' });
    assert.equal(pool, null);
    await assert.rejects(
        () => queryDB('SELECT 1'),
        /DATABASE_URL is not set or database pool is uninitialized/
    );
});

test('createDbPool configures PoolClass and queryDB releases client', async () => {
    let capturedConfig = null;
    let released = false;
    class MockPool {
        constructor(config) {
            capturedConfig = config;
        }
        on() {}
        async connect() {
            return {
                query: async (text, params) => ({ rows: [{ text, params }] }),
                release: () => { released = true; }
            };
        }
    }

    const { pool, queryDB } = createDbPool({
        connectionString: 'postgres://user:pass@db.example.com:5432/app',
        max: 20,
        PoolClass: MockPool
    });

    assert.ok(pool instanceof MockPool);
    assert.equal(capturedConfig.max, 20);
    assert.deepEqual(capturedConfig.ssl, { rejectUnauthorized: false });

    const rows = await queryDB('SELECT $1', ['ok']);
    assert.deepEqual(rows, [{ text: 'SELECT $1', params: ['ok'] }]);
    assert.equal(released, true);
});

test('initializeDatabase runs DDL and populates blacklist, credential, and purged maps', async () => {
    const queries = [];
    const blacklistedClients = new Set();
    const clientCredentialsMap = new Map();
    const purgedClientsToday = new Set();
    const queryDB = async (sql) => {
        queries.push(sql);
        if (sql.includes('SELECT applywizz_id FROM dicev2_blacklisted_clients')) {
            return [{ applywizz_id: 'AWL_BLK' }];
        }
        if (sql.includes('FROM dicev2_client_credentials')) {
            return [{ applywizz_id: 'AWL_1', selected_email: 'a@b.com', email_type: 'custom', dice_password: 'pw', zoho_connected: true }];
        }
        if (sql.includes("FROM trigger_client WHERE status = 'purged'")) {
            return [{ applywizz_id: 'AWL_PURGED' }];
        }
        return [];
    };
    const initializeDatabase = createSchemaInitializer({
        queryDB,
        sysLog: () => {},
        blacklistedClients,
        clientCredentialsMap,
        purgedClientsToday
    });
    await initializeDatabase();
    assert.ok(queries.some(q => q.includes('CREATE TABLE IF NOT EXISTS dicev2_applied_jobs')));
    assert.equal(blacklistedClients.has('AWL_BLK'), true);
    assert.equal(clientCredentialsMap.get('AWL_1')?.selected_email, 'a@b.com');
    assert.equal(purgedClientsToday.has('AWL_PURGED'), true);
});

const { Pool } = require('pg');
const { redactSecrets } = require('../security/redactSecrets');

function createDbPool({ connectionString, max, PoolClass = Pool } = {}) {
    let pool = null;
    if (connectionString) {
        const isLocalhost = connectionString.includes('localhost') || connectionString.includes('127.0.0.1');
        pool = new PoolClass({
            connectionString,
            max: max || 15,
            idleTimeoutMillis: 30000,
            connectionTimeoutMillis: 10000,
            ...(isLocalhost ? {} : { ssl: { rejectUnauthorized: false } })
        });

        pool.on('error', (err) => {
            console.error('[DATABASE POOL ERROR] Unexpected error on idle client:', redactSecrets(err.message));
        });
    }

    async function queryDB(text, params) {
        if (!pool) {
            throw new Error('DATABASE_URL is not set or database pool is uninitialized.');
        }
        const client = await pool.connect();
        try {
            const res = await client.query(text, params);
            return res.rows;
        } finally {
            client.release();
        }
    }

    return { pool, queryDB };
}

module.exports = {
    createDbPool
};

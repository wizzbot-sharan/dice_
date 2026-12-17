function createSchemaInitializer({
    queryDB,
    sysLog,
    blacklistedClients,
    clientCredentialsMap,
    purgedClientsToday = new Set()
}) {
    return async function initializeDatabase() {
        sysLog('Initializing PostgreSQL tables if not exist...');
        await queryDB(`
            CREATE TABLE IF NOT EXISTS dicev2_sessions (
                email_id VARCHAR PRIMARY KEY,
                session_state JSONB
            );
            CREATE TABLE IF NOT EXISTS dicev2_live_queue (
                id SERIAL PRIMARY KEY,
                applywizz_id VARCHAR,
                url VARCHAR,
                status VARCHAR,
                cooldown_until VARCHAR
            );
            CREATE TABLE IF NOT EXISTS dicev2_master_backlog (
                id SERIAL PRIMARY KEY,
                applywizz_id VARCHAR,
                email_id VARCHAR,
                url VARCHAR
            );
            CREATE TABLE IF NOT EXISTS dicev2_applied_jobs (
                id SERIAL PRIMARY KEY,
                applywizz_id VARCHAR,
                url VARCHAR,
                name VARCHAR,
                company VARCHAR,
                status VARCHAR,
                reason VARCHAR,
                time TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                email_proof JSONB,
                screenshot TEXT
            );
            ALTER TABLE dicev2_applied_jobs ADD COLUMN IF NOT EXISTS screenshot TEXT;
            ALTER TABLE dicev2_applied_jobs ADD COLUMN IF NOT EXISTS run_id VARCHAR;
            CREATE TABLE IF NOT EXISTS dicev2_runs (
                id SERIAL PRIMARY KEY,
                run_id VARCHAR UNIQUE NOT NULL,
                name VARCHAR NOT NULL,
                run_type VARCHAR DEFAULT 'scheduled',
                status VARCHAR DEFAULT 'running',
                started_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
                ended_at TIMESTAMP WITH TIME ZONE,
                target_date DATE NOT NULL,
                total_completed INT DEFAULT 0,
                total_failed INT DEFAULT 0,
                created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
            );
            CREATE INDEX IF NOT EXISTS idx_dicev2_runs_started_at ON dicev2_runs (started_at DESC);
            CREATE INDEX IF NOT EXISTS idx_dicev2_applied_jobs_run_id ON dicev2_applied_jobs (run_id);
            CREATE TABLE IF NOT EXISTS dicev2_logs (
                id SERIAL PRIMARY KEY,
                applywizz_id VARCHAR,
                message TEXT,
                time TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            ); 
            CREATE TABLE IF NOT EXISTS dicev2_client_counters (
                applywizz_id VARCHAR PRIMARY KEY,
                completed_count INT DEFAULT 0
            );
            CREATE TABLE IF NOT EXISTS trigger_client (
                applywizz_id VARCHAR PRIMARY KEY,
                status VARCHAR,
                triggered_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
            );
            CREATE TABLE IF NOT EXISTS dicev2_blacklisted_clients (
                applywizz_id VARCHAR PRIMARY KEY,
                reason TEXT DEFAULT 'Manually excluded',
                created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
            );
            CREATE TABLE IF NOT EXISTS dicev2_client_credentials (
                applywizz_id VARCHAR PRIMARY KEY,
                selected_email VARCHAR NOT NULL,
                email_type VARCHAR DEFAULT 'company',
                dice_password VARCHAR,
                zoho_connected BOOLEAN DEFAULT FALSE,
                updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
            );
            ALTER TABLE clients_additional_info ADD COLUMN IF NOT EXISTS personal_email VARCHAR;
        `);

        try {
            const blRows = await queryDB("SELECT applywizz_id FROM dicev2_blacklisted_clients");
            blacklistedClients.clear();
            for (const r of blRows) {
                blacklistedClients.add(r.applywizz_id);
            }
            if (blacklistedClients.size > 0) {
                sysLog(`Loaded ${blacklistedClients.size} blacklisted client(s) into memory: ${Array.from(blacklistedClients).join(', ')}`);
            }
        } catch (e) {
            sysLog(`Warning: Failed to load blacklisted clients on startup: ${e.message}`);
        }

        try {
            const credRows = await queryDB("SELECT applywizz_id, selected_email, email_type, dice_password, zoho_connected FROM dicev2_client_credentials");
            clientCredentialsMap.clear();
            for (const r of credRows) {
                clientCredentialsMap.set(r.applywizz_id, {
                    selected_email: r.selected_email,
                    email_type: r.email_type,
                    dice_password: r.dice_password,
                    zoho_connected: r.zoho_connected
                });
            }
            if (clientCredentialsMap.size > 0) {
                sysLog(`Loaded ${clientCredentialsMap.size} client credential override(s) into memory.`);
            }
        } catch (e) {
            sysLog(`Warning: Failed to load client credentials on startup: ${e.message}`);
        }

        try {
            const purgedRows = await queryDB("SELECT applywizz_id FROM trigger_client WHERE status = 'purged'");
            for (const r of purgedRows) {
                purgedClientsToday.add(r.applywizz_id);
            }
            if (purgedClientsToday.size > 0) {
                sysLog(`Loaded ${purgedClientsToday.size} previously purged client(s) into memory: ${Array.from(purgedClientsToday).join(', ')}`);
            }
        } catch (e) {
            sysLog(`Warning: Failed to load purged clients on startup: ${e.message}`);
        }
    };
}

module.exports = {
    createSchemaInitializer
};

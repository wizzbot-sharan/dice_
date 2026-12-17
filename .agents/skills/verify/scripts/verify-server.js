#!/usr/bin/env node
/**
 * Isolated verification HTTP + Dashboard server for Dice Automation.
 *
 * Uses the real Express app factory, auth handler, and route modules
 * wired to a deterministic in-memory seeded store so UI and API journeys
 * can be verified without touching a production PostgreSQL database.
 */
const path = require('node:path');
const { createApp } = require('../../../../src/http/app');
const { createLoginHandler, createAuthMiddleware } = require('../../../../src/http/dashboardAuth');
const { createApplicationsRouter } = require('../../../../src/http/routes/applications');
const { createAnalyticsRouter } = require('../../../../src/http/routes/analytics');
const { createMonitoringRouter } = require('../../../../src/http/routes/monitoring');
const { createControlsRouter } = require('../../../../src/http/routes/controls');

const PORT = Number(process.env.VERIFY_PORT || 3199);
const HOST = process.env.VERIFY_HOST || '127.0.0.1';
const PUBLIC_DIR = process.env.VERIFY_PUBLIC_DIR
    ? path.resolve(process.env.VERIFY_PUBLIC_DIR)
    : path.resolve(__dirname, '../../../../public');

const DASHBOARD_USERNAME = process.env.DASHBOARD_USERNAME || 'admin';
const DASHBOARD_PASSWORD = process.env.DASHBOARD_PASSWORD || 'applywizz2026';

function createSeedStore() {
    const today = new Date().toISOString().slice(0, 10);
    const nowIso = new Date().toISOString();

    const state = {
        clients: [
            {
                applywizz_id: 'AWL_1001',
                company_email: 'alice.corp@applywizz.com',
                personal_email: 'alice.personal@gmail.com'
            },
            {
                applywizz_id: 'AWL_1002',
                company_email: 'bob.corp@applywizz.com',
                personal_email: 'bob.personal@gmail.com'
            },
            {
                applywizz_id: 'AWL_1003',
                company_email: 'carol.corp@applywizz.com',
                personal_email: 'carol.personal@gmail.com'
            }
        ],
        credentials: new Map([
            ['AWL_1001', { applywizz_id: 'AWL_1001', selected_email: 'alice.corp@applywizz.com', email_type: 'company', dice_password: '', zoho_connected: true }]
        ]),
        blacklisted: new Set(['AWL_9999']),
        runs: [
            {
                id: 1,
                run_id: `run_${today}_1700`,
                name: `${today} Evening Run`,
                status: 'completed',
                started_at: `${today}T11:30:00.000Z`,
                ended_at: `${today}T13:00:00.000Z`,
                total_completed: 11,
                total_failed: 2
            }
        ],
        appliedJobs: [
            ...Array.from({ length: 10 }, (_, idx) => ({
                id: idx + 1,
                run_id: `run_${today}_1700`,
                applywizz_id: 'AWL_1001',
                name: `Senior Node Engineer ${idx + 1}`,
                company: 'Acme Tech',
                url: `https://www.dice.com/job-detail/node-${idx + 1}`,
                status: 'Completed',
                reason: idx === 9 ? 'Zoho skip: already applied' : '',
                screenshot: null,
                time: nowIso,
                submitted_date: today,
                email_received: idx === 0
            })),
            {
                id: 11,
                run_id: `run_${today}_1700`,
                applywizz_id: 'AWL_1002',
                name: 'Platform Engineer',
                company: 'CloudNine',
                url: 'https://www.dice.com/job-detail/platform-11',
                status: 'Completed',
                reason: '',
                screenshot: null,
                time: nowIso,
                submitted_date: today,
                email_received: false
            },
            {
                id: 12,
                run_id: `run_${today}_1700`,
                applywizz_id: 'AWL_1002',
                name: 'Backend Developer',
                company: 'DataForge',
                url: 'https://www.dice.com/job-detail/backend-12',
                status: 'Failed',
                reason: 'no_apply_button',
                screenshot: null,
                time: nowIso,
                submitted_date: today,
                email_received: false
            },
            {
                id: 13,
                run_id: `run_${today}_1700`,
                applywizz_id: 'AWL_1003',
                name: 'Staff SRE',
                company: 'InfraWorks',
                url: 'https://www.dice.com/job-detail/sre-13',
                status: 'Failed',
                reason: 'Stage: submit | Error: Timeout waiting for confirmation',
                screenshot: null,
                time: nowIso,
                submitted_date: today,
                email_received: false
            }
        ],
        logs: [
            { id: 1, applywizz_id: 'SYSTEM', message: `Seeded verification run ${today} initialized`, time: nowIso },
            { id: 2, applywizz_id: 'AWL_1001', message: 'Completed 10 applications (daily cap reached)', time: nowIso },
            { id: 3, applywizz_id: 'AWL_1003', message: 'Application failed at submit stage', time: nowIso }
        ],
        queue: [
            { applywizz_id: 'AWL_1002', url: 'https://www.dice.com/job-detail/queued-1', status: 'pending' }
        ],
        scrapedArchivedCount: 42
    };

    const queryDB = async (sql, params = []) => {
        const q = String(sql).trim();

        // Monitoring: runs
        if (q.includes('FROM dicev2_runs')) {
            return state.runs.map(r => ({ ...r }));
        }

        // Monitoring: client jobs
        if (q.includes('SELECT * FROM dicev2_applied_jobs')) {
            const clientId = params[0];
            return state.appliedJobs.filter(j => j.applywizz_id === clientId);
        }

        // Monitoring: screenshot lookup
        if (q.includes('SELECT screenshot, applywizz_id')) {
            const id = Number(params[0]);
            return state.appliedJobs.filter(j => j.id === id);
        }

        // Monitoring: logs
        if (q.includes('FROM dicev2_logs')) {
            return [...state.logs].reverse();
        }

        // Monitoring: failures export
        if (q.includes('FROM dicev2_applied_jobs') && q.includes("status = 'Failed'") && q.includes('no_apply_button') && !q.includes('WITH client_jobs AS') && !q.includes('clients_with_completed')) {
            return state.appliedJobs.filter(j => j.status === 'Failed' && !String(j.reason || '').toLowerCase().includes('no_apply_button'));
        }

        // Analytics: active clients count
        if (q.includes('SELECT COUNT(DISTINCT applywizz_id) as count FROM clients_additional_info')) {
            const active = state.clients.filter(c => !state.blacklisted.has(c.applywizz_id));
            return [{ count: active.length }];
        }

        // Analytics: stats clients breakdown
        if (q.includes('WITH client_jobs AS')) {
            return state.clients
                .filter(c => !state.blacklisted.has(c.applywizz_id))
                .map(c => {
                    const jobs = state.appliedJobs.filter(j => j.applywizz_id === c.applywizz_id);
                    const completed = jobs.filter(j => j.status === 'Completed');
                    const zohoSkipped = completed.filter(j => String(j.reason || '') !== '');
                    const preflightFailed = jobs.filter(j => j.status === 'Failed' && String(j.reason || '').toLowerCase().includes('no_apply_button'));
                    const failed = jobs.filter(j => j.status === 'Failed' && !String(j.reason || '').toLowerCase().includes('no_apply_button'));
                    const cred = state.credentials.get(c.applywizz_id);
                    return {
                        applywizz_id: c.applywizz_id,
                        company_email: c.company_email,
                        personal_email: c.personal_email,
                        active_email: cred?.selected_email || c.company_email,
                        email_type: cred?.email_type || 'company',
                        has_custom_password: Boolean(cred?.dice_password),
                        zoho_connected: Boolean(cred?.zoho_connected),
                        completed_count: completed.length,
                        zoho_skipped_count: zohoSkipped.length,
                        clean_completed_count: completed.length - zohoSkipped.length,
                        preflight_failed_count: preflightFailed.length,
                        failed_count: failed.length
                    };
                });
        }

        // Analytics: stats totals
        if (q.includes('clients_with_completed')) {
            const completed = state.appliedJobs.filter(j => j.status === 'Completed');
            const zohoSkipped = completed.filter(j => String(j.reason || '') !== '');
            const preflightFailed = state.appliedJobs.filter(j => j.status === 'Failed' && String(j.reason || '').toLowerCase().includes('no_apply_button'));
            const failed = state.appliedJobs.filter(j => j.status === 'Failed' && !String(j.reason || '').toLowerCase().includes('no_apply_button'));
            return [{
                clients_with_completed: new Set(completed.map(j => j.applywizz_id)).size,
                total_completed: completed.length,
                completed_zoho_skipped: zohoSkipped.length,
                properly_completed: completed.length - zohoSkipped.length,
                total_preflight_failed: preflightFailed.length,
                total_failed: failed.length
            }];
        }

        // Analytics: errors list
        if (q.includes('SELECT applywizz_id, name, company, url, reason, time') && q.includes("WHERE status = 'Failed'")) {
            return state.appliedJobs.filter(j => j.status === 'Failed');
        }

        // Analytics: total unique clients
        if (q.includes('COUNT(DISTINCT applywizz_id)::int as total_clients')) {
            const completed = state.appliedJobs.filter(j => j.status === 'Completed');
            return [{ total_clients: new Set(completed.map(j => j.applywizz_id)).size }];
        }

        // Analytics: daily
        if (q.includes('TO_CHAR') && q.toLowerCase().includes('as day') && q.includes('FROM dicev2_applied_jobs')) {
            const completed = state.appliedJobs.filter(j => j.status === 'Completed');
            const targetDay = params[2] ? String(params[2]).slice(0, 10) : today;
            return [{
                day: targetDay,
                count: completed.length,
                clients: new Set(completed.map(j => j.applywizz_id)).size
            }];
        }

        // Analytics: hourly / graph-data
        if (q.includes('EXTRACT(HOUR') && q.includes('FROM dicev2_applied_jobs')) {
            const hour = new Date().getUTCHours();
            const completed = state.appliedJobs.filter(j => j.status === 'Completed');
            const clients = new Set(completed.map(j => j.applywizz_id)).size;
            if (q.includes('total_applied')) {
                return [{ hour, total_applied: completed.length, total_failed: state.appliedJobs.filter(j => j.status === 'Failed').length }];
            }
            return [{ hour, count: completed.length, clients }];
        }

        // Public Applications API: daywise
        if (q.includes('FROM public.dicev2_applied_jobs') && q.includes('GROUP BY time::date')) {
            const clientId = params[0];
            const rows = state.appliedJobs.filter(j => j.applywizz_id === clientId && j.status === 'Completed');
            return rows.length > 0 ? [{ day: today, count: rows.length }] : [];
        }

        // Public Applications API: counts
        if (q.includes('FROM public.dicev2_applied_jobs') && q.includes('GROUP BY applywizz_id')) {
            const [, date] = params;
            const byClient = new Map();
            for (const j of state.appliedJobs) {
                if (j.submitted_date === date && j.status === 'Completed') {
                    byClient.set(j.applywizz_id, (byClient.get(j.applywizz_id) || 0) + 1);
                }
            }
            return Array.from(byClient.entries()).map(([applywizz_id, count]) => ({ applywizz_id, count }));
        }

        // Public Applications API: list
        if (q.includes('FROM public.dicev2_applied_jobs')) {
            const [clientId, , date] = params;
            return state.appliedJobs
                .filter(j => j.applywizz_id === clientId && j.submitted_date === date && j.status === 'Completed')
                .map(j => ({
                    id: j.id,
                    applywizz_id: j.applywizz_id,
                    name: j.name,
                    company: j.company,
                    url: j.url,
                    status: j.status,
                    time_iso: j.time,
                    screenshot: j.screenshot,
                    reason: j.reason,
                    email_proof: j.email_received ? { status: 'verified' } : null
                }));
        }

        return [];
    };

    const actions = {
        listBlacklistedClients: async () => ({
            status: 200,
            body: Array.from(state.blacklisted).map(id => ({ applywizz_id: id, reason: 'Seeded blacklist entry', created_at: nowIso }))
        }),
        blacklistClient: async ({ applywizz_id, reason } = {}) => {
            if (!applywizz_id) return { status: 400, body: { error: 'applywizz_id required' } };
            state.blacklisted.add(applywizz_id);
            state.logs.push({ id: state.logs.length + 1, applywizz_id, message: `Blacklisted ${applywizz_id}: ${reason || 'manual'}`, time: new Date().toISOString() });
            return { status: 200, body: { success: true, applywizz_id } };
        },
        restoreClient: async (applywizz_id) => {
            state.blacklisted.delete(applywizz_id);
            state.logs.push({ id: state.logs.length + 1, applywizz_id, message: `Restored ${applywizz_id}`, time: new Date().toISOString() });
            return { status: 200, body: { success: true, applywizz_id } };
        },
        saveClientCredentials: async ({ applywizz_id, selected_email, email_type, dice_password } = {}) => {
            if (!applywizz_id) return { status: 400, body: { error: 'applywizz_id required' } };
            state.credentials.set(applywizz_id, {
                applywizz_id,
                selected_email: selected_email || '',
                email_type: email_type || 'custom',
                dice_password: dice_password || '',
                zoho_connected: false
            });
            return { status: 200, body: { success: true, applywizz_id } };
        },
        resetClientCredentials: async (applywizz_id) => {
            state.credentials.delete(applywizz_id);
            return { status: 200, body: { success: true, applywizz_id } };
        },
        runClient: async ({ applywizz_id, extend_cap } = {}) => {
            if (!applywizz_id) return { status: 400, body: { error: 'applywizz_id required' } };
            const completedCount = state.appliedJobs.filter(j => j.applywizz_id === applywizz_id && j.status === 'Completed').length;
            if (completedCount >= 10 && !extend_cap) {
                return {
                    status: 409,
                    body: {
                        requires_cap_extension: true,
                        completed_count: completedCount,
                        cap: 10,
                        message: `${applywizz_id} already reached ${completedCount}/10 completed applications today. Extend cap to run anyway?`
                    }
                };
            }
            state.logs.push({ id: state.logs.length + 1, applywizz_id, message: `Queued manual run for ${applywizz_id} (extend_cap=${Boolean(extend_cap)})`, time: new Date().toISOString() });
            return { status: 200, body: { success: true, message: `Queued manual run for ${applywizz_id}` } };
        },
        purgeClient: async ({ applywizz_id } = {}) => {
            const before = state.queue.length;
            state.queue = state.queue.filter(q => q.applywizz_id !== applywizz_id);
            return { status: 200, body: { success: true, removed: before - state.queue.length } };
        },
        triggerRun: async () => {
            state.logs.push({ id: state.logs.length + 1, applywizz_id: 'SYSTEM', message: 'Triggered verification run', time: new Date().toISOString() });
            return { status: 200, body: { success: true, message: 'Verification run triggered' } };
        },
        purgeQueue: async () => {
            const removed = state.queue.length;
            state.queue = [];
            return { status: 200, body: { success: true, removed } };
        },
        syncClients: async () => ({
            status: 200,
            body: { success: true, synced: state.clients.length }
        }),
        archiveSummary: async () => ({
            status: 200,
            body: { eligible_count: state.scrapedArchivedCount, retention_days: 7 }
        }),
        archiveScrapedJobs: async () => {
            const archived = state.scrapedArchivedCount;
            state.scrapedArchivedCount = 0;
            return { status: 200, body: { success: true, archived } };
        }
    };

    return { queryDB, actions };
}

const { queryDB, actions } = createSeedStore();
const app = createApp({
    loginHandler: createLoginHandler({ DASHBOARD_USERNAME, DASHBOARD_PASSWORD }),
    requireAuth: createAuthMiddleware(),
    applicationsRouter: createApplicationsRouter({ queryDB }),
    analyticsRouter: createAnalyticsRouter({ queryDB }),
    monitoringRouter: createMonitoringRouter({
        queryDB,
        flushLogs: async () => {},
        loadScreenshot: async () => ({ status: 404, body: 'No screenshot in seeded verification fixture' })
    }),
    controlsRouter: createControlsRouter({ actions }),
    publicDir: PUBLIC_DIR
});

const server = app.listen(PORT, HOST, () => {
    console.log(`[VERIFY] Dice verification server listening on http://${HOST}:${PORT} (publicDir=${PUBLIC_DIR})`);
});

process.on('SIGTERM', () => server.close(() => process.exit(0)));
process.on('SIGINT', () => server.close(() => process.exit(0)));

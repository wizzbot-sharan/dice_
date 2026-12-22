const express = require('express');
const { getTimeFilter } = require('../timeFilter');
const { INTERNAL_ERROR } = require('../internalError');

function createMonitoringRouter({ queryDB, flushLogs, loadScreenshot }) {
    const router = express.Router();

    // --- RUNS API ---
    router.get('/api/runs', async (req, res) => {
        try {
            const runs = await queryDB(`
            SELECT${' '}
                r.id,
                r.run_id,
                r.name,
                r.run_type,
                r.status,
                r.started_at,
                r.ended_at,
                r.target_date,
                COALESCE(j.completed, r.total_completed) as total_completed,
                COALESCE(j.failed, r.total_failed) as total_failed
            FROM dicev2_runs r
            LEFT JOIN (
                SELECT${' '}
                    run_id,
                    COUNT(*) FILTER (WHERE status = 'Completed') as completed,
                    COUNT(*) FILTER (WHERE status != 'Completed' AND COALESCE(reason, '') NOT ILIKE '%no_apply_button%' AND COALESCE(reason, '') NOT ILIKE '%no apply button%') as failed
                FROM dicev2_applied_jobs
                WHERE run_id IS NOT NULL
                GROUP BY run_id
            ) j ON r.run_id = j.run_id
            ORDER BY r.started_at DESC
            LIMIT 50
        `);
            res.json(runs);
        } catch (e) {
            res.status(500).json({ error: INTERNAL_ERROR });
        }
    });

    router.get('/api/jobs/:applywizz_id', async (req, res) => {
        try {
            const { applywizz_id } = req.params;
            const { from, to, tz = 'IST', run_id } = req.query;
            let timeFilter = "";
            const params = [applywizz_id];
            if (run_id) {
                timeFilter = "AND run_id = $2";
                params.push(run_id);
            } else if (from && to) {
                const filter = getTimeFilter(from, to, tz, 2);
                timeFilter = `AND ${filter.clause}`;
                params.push(...filter.params);
            }

            const jobs = await queryDB(`
            SELECT * FROM dicev2_applied_jobs
            WHERE applywizz_id = $1 ${timeFilter}
            ORDER BY time DESC
        `, params);
            res.json(jobs);
        } catch (e) {
            res.status(500).json({ error: INTERNAL_ERROR });
        }
    });

    // Secure endpoint to stream S3 screenshot
    router.get('/api/screenshot/:id', async (req, res) => {
        try {
            const { id } = req.params;
            const jobs = await queryDB('SELECT screenshot, applywizz_id, company, name FROM dicev2_applied_jobs WHERE id = $1', [id]);
            if (jobs.length === 0 || !jobs[0].screenshot) {
                return res.status(404).send('Screenshot not found');
            }

            const screenshot = await loadScreenshot(jobs[0].screenshot);
            if (screenshot.status) return res.status(screenshot.status).send(screenshot.body);
            res.setHeader('Content-Type', screenshot.contentType || 'image/png');
            if (screenshot.contentLength) res.setHeader('Content-Length', screenshot.contentLength);
            res.setHeader('Cache-Control', 'public, max-age=86400');
            screenshot.body.pipe(res);
        } catch (err) {
            res.status(500).send(INTERNAL_ERROR);
        }
    });

    router.get('/api/logs', async (req, res) => {
        try {
            await flushLogs();
            const logs = await queryDB(`
            SELECT * FROM dicev2_logs
            ORDER BY time DESC
            LIMIT 500
        `);
            res.json(logs);
        } catch (e) {
            res.status(500).json({ error: INTERNAL_ERROR });
        }
    });

    router.get('/api/failures/export', async (req, res) => {
        try {
            const { run_id, from, to, tz = 'IST', applywizz_id, format = 'json' } = req.query;
            const conditions = ["status = 'Failed'", "COALESCE(reason, '') != 'no_apply_button'"];
            const params = [];

            if (run_id) {
                params.push(run_id);
                conditions.push(`run_id = $${params.length}`);
            } else if (from && to) {
                const filter = getTimeFilter(from, to, tz, params.length + 1);
                conditions.push(filter.clause);
                params.push(...filter.params);
            }

            if (applywizz_id) {
                params.push(applywizz_id);
                conditions.push(`applywizz_id = $${params.length}`);
            }

            const rows = await queryDB(`
            SELECT id, time, run_id, applywizz_id, name, company, url, reason, screenshot
            FROM dicev2_applied_jobs
            WHERE ${conditions.join(' AND ')}
            ORDER BY time DESC
            LIMIT 2000
        `, params);

            const enriched = rows.map(row => ({
                ...row,
                screenshot_api_url: row.screenshot ? `/api/screenshot/${row.id}` : null
            }));

            if (String(format).toLowerCase() === 'csv') {
                const headers = ['id', 'time', 'run_id', 'applywizz_id', 'name', 'company', 'url', 'reason', 'screenshot', 'screenshot_api_url'];
                const escapeCsv = val => {
                    const str = val == null ? '' : String(val);
                    const neutralized = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
                    return /[",\n\r]/.test(neutralized) ? `"${neutralized.replace(/"/g, '""')}"` : neutralized;
                };
                const lines = [
                    headers.join(','),
                    ...enriched.map(row => headers.map(h => escapeCsv(row[h])).join(','))
                ];
                res.setHeader('Content-Type', 'text/csv; charset=utf-8');
                res.setHeader('Content-Disposition', 'attachment; filename="failures-export.csv"');
                return res.send(lines.join('\n'));
            }

            return res.json(enriched);
        } catch (e) {
            return res.status(500).json({ error: INTERNAL_ERROR });
        }
    });

    return router;
}

module.exports = { createMonitoringRouter };

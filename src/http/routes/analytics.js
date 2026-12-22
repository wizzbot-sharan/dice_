const express = require('express');
const { INTERNAL_ERROR } = require('../internalError');
const { redactSecrets } = require('../../security/redactSecrets');
const { TZ_MAP, getTimeFilter } = require('../timeFilter');

function escapeXml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

function createAnalyticsRouter({ queryDB }) {
    const router = express.Router();

    // --- ANALYTICS APIS FOR GRAPHS ---
    router.get('/api/analytics/daily', async (req, res) => {
        try {
            const { from, to, tz = 'IST' } = req.query;
            const tzName = TZ_MAP[tz] || 'Asia/Kolkata';

            let timeCondition = "status = 'Completed'";
            const params = [tzName];
            if (from && to) {
                timeCondition += ` AND (time AT TIME ZONE 'UTC' AT TIME ZONE $1) >= $2::timestamp AND (time AT TIME ZONE 'UTC' AT TIME ZONE $1) <= $3::timestamp`;
                params.push(from, to);
            }

            const rows = await queryDB(`
            SELECT${' '}
                TO_CHAR((time AT TIME ZONE 'UTC' AT TIME ZONE $1), 'YYYY-MM-DD') as day,
                COUNT(*)::int as count,
                COUNT(DISTINCT applywizz_id)::int as clients
            FROM dicev2_applied_jobs
            WHERE ${timeCondition}
            GROUP BY day
            ORDER BY day ASC
        `, params);

            res.json(rows);
        } catch (err) {
            res.status(500).json({ error: INTERNAL_ERROR });
        }
    });

    router.get('/api/analytics/hourly', async (req, res) => {
        try {
            const { date, tz = 'IST', run_id } = req.query;
            const tzName = TZ_MAP[tz] || 'Asia/Kolkata';

            if (run_id) {
                const rows = await queryDB(`
                SELECT${' '}
                    EXTRACT(HOUR FROM (time AT TIME ZONE 'UTC' AT TIME ZONE $1))::int as hour,
                    COUNT(*)::int as count,
                    COUNT(DISTINCT applywizz_id)::int as clients
                FROM dicev2_applied_jobs
                WHERE status = 'Completed' AND run_id = $2
                GROUP BY hour
                ORDER BY hour ASC
            `, [tzName, run_id]);

                const statsByHour = {};
                for (const r of rows) {
                    statsByHour[r.hour] = { count: r.count, clients: r.clients };
                }

                // Sequential 9-hour timeline for the run: 5 PM to 2 AM
                const runHours = [
                    { sqlHour: 17, label: '5 PM', displayRange: '5:00 PM - 6:00 PM' },
                    { sqlHour: 18, label: '6 PM', displayRange: '6:00 PM - 7:00 PM' },
                    { sqlHour: 19, label: '7 PM', displayRange: '7:00 PM - 8:00 PM' },
                    { sqlHour: 20, label: '8 PM', displayRange: '8:00 PM - 9:00 PM' },
                    { sqlHour: 21, label: '9 PM', displayRange: '9:00 PM - 10:00 PM' },
                    { sqlHour: 22, label: '10 PM', displayRange: '10:00 PM - 11:00 PM' },
                    { sqlHour: 23, label: '11 PM', displayRange: '11:00 PM - 12:00 AM' },
                    { sqlHour: 0, label: '12 AM', displayRange: '12:00 AM - 1:00 AM' },
                    { sqlHour: 1, label: '1 AM', displayRange: '1:00 AM - 2:00 AM' }
                ];

                const hourlyData = runHours.map((slot, idx) => ({
                    hour: idx + 1,
                    label: slot.label,
                    displayRange: slot.displayRange,
                    count: statsByHour[slot.sqlHour]?.count || 0,
                    clients: statsByHour[slot.sqlHour]?.clients || 0
                }));

                return res.json(hourlyData);
            }

            if (!date) {
                return res.status(400).json({ error: 'date or run_id query parameter is required (YYYY-MM-DD)' });
            }

            const rows = await queryDB(`
            SELECT${' '}
                EXTRACT(HOUR FROM (time AT TIME ZONE 'UTC' AT TIME ZONE $1))::int as hour,
                COUNT(*)::int as count,
                COUNT(DISTINCT applywizz_id)::int as clients
            FROM dicev2_applied_jobs
            WHERE status = 'Completed'
              AND (time AT TIME ZONE 'UTC' AT TIME ZONE $1)::date = $2::date
            GROUP BY hour
            ORDER BY hour ASC
        `, [tzName, date]);

            const statsByHour = {};
            for (const r of rows) {
                statsByHour[r.hour] = { count: r.count, clients: r.clients };
            }

            const hourlyData = [
                {
                    hour: 0,
                    label: '0:00',
                    displayRange: '0:00 (Start of Day)',
                    count: 0,
                    clients: 0
                }
            ];
            for (let h = 1; h <= 24; h++) {
                const sqlHour = h - 1;
                hourlyData.push({
                    hour: h,
                    label: `${h}:00`,
                    displayRange: `${sqlHour}:00 - ${h}:00`,
                    count: statsByHour[sqlHour]?.count || 0,
                    clients: statsByHour[sqlHour]?.clients || 0
                });
            }

            res.json(hourlyData);
        } catch (err) {
            res.status(500).json({ error: INTERNAL_ERROR });
        }
    });

    // --- UNIFIED GRAPH DATA API (JSON & XML BY URL EXTENSION) ---
    async function handleGraphData(req, res, format = 'json') {
        try {
            const tz = (req.query.tz || 'IST').toUpperCase();
            const tzName = TZ_MAP[tz] || 'Asia/Kolkata';

            // Current date in target timezone (YYYY-MM-DD)
            const todayStr = new Intl.DateTimeFormat('en-CA', {
                timeZone: tzName,
                year: 'numeric',
                month: '2-digit',
                day: '2-digit'
            }).format(new Date());

            // Default range: 1st of current month to today
            const defaultFrom = todayStr.slice(0, 8) + '01';
            const fromStr = (req.query.from || defaultFrom).slice(0, 10);
            const toStr = (req.query.to || todayStr).slice(0, 10);

            // Target date for hourly graph: defaults to today
            const targetDate = (req.query.date || req.query.hourly_date || todayStr).slice(0, 10);

            // 1. Daily Histogram Data
            const dailyRows = await queryDB(`
            SELECT${' '}
                TO_CHAR((time AT TIME ZONE 'UTC' AT TIME ZONE $1), 'YYYY-MM-DD') as day,
                COUNT(*)::int as count,
                COUNT(DISTINCT applywizz_id)::int as clients
            FROM dicev2_applied_jobs
            WHERE status = 'Completed'
              AND (time AT TIME ZONE 'UTC' AT TIME ZONE $1) >= $2::timestamp
              AND (time AT TIME ZONE 'UTC' AT TIME ZONE $1) <= $3::timestamp
            GROUP BY day
            ORDER BY day ASC
        `, [tzName, `${fromStr} 00:00:00`, `${toStr} 23:59:59`]);

            const dailyMap = new Map();
            for (const r of dailyRows) {
                dailyMap.set(r.day, { count: r.count, clients: r.clients });
            }

            // Fill continuous days
            const populatedDaily = [];
            const [sy, sm, sd] = fromStr.split('-').map(Number);
            const [ey, em, ed] = toStr.split('-').map(Number);
            let curr = new Date(sy, sm - 1, sd, 12, 0, 0);
            const end = new Date(ey, em - 1, ed, 12, 0, 0);

            let totalCompletedJobs = 0;
            let peakDay = { date: null, completedJobs: 0, activeClients: 0 };

            while (curr <= end) {
                const y = curr.getFullYear();
                const m = String(curr.getMonth() + 1).padStart(2, '0');
                const d = String(curr.getDate()).padStart(2, '0');
                const dStr = `${y}-${m}-${d}`;
                const entry = dailyMap.get(dStr) || { count: 0, clients: 0 };

                totalCompletedJobs += entry.count;
                if (entry.count > peakDay.completedJobs) {
                    peakDay = { date: dStr, completedJobs: entry.count, activeClients: entry.clients };
                }

                populatedDaily.push({
                    date: dStr,
                    completedJobs: entry.count,
                    activeClients: entry.clients
                });
                curr.setDate(curr.getDate() + 1);
            }

            // 2. Unique Clients Count across the range
            const totalClientsRow = await queryDB(`
            SELECT COUNT(DISTINCT applywizz_id)::int as total_clients
            FROM dicev2_applied_jobs
            WHERE status = 'Completed'
              AND (time AT TIME ZONE 'UTC' AT TIME ZONE $1) >= $2::timestamp
              AND (time AT TIME ZONE 'UTC' AT TIME ZONE $1) <= $3::timestamp
        `, [tzName, `${fromStr} 00:00:00`, `${toStr} 23:59:59`]);
            const totalUniqueClients = totalClientsRow[0]?.total_clients || 0;

            // 3. Hourly 24-Hour Distribution for targetDate
            const hourlyRows = await queryDB(`
            SELECT${' '}
                EXTRACT(HOUR FROM (time AT TIME ZONE 'UTC' AT TIME ZONE $1))::int as hour,
                COUNT(*)::int as count,
                COUNT(DISTINCT applywizz_id)::int as clients
            FROM dicev2_applied_jobs
            WHERE status = 'Completed'
              AND (time AT TIME ZONE 'UTC' AT TIME ZONE $1)::date = $2::date
            GROUP BY hour
            ORDER BY hour ASC
        `, [tzName, targetDate]);

            const hourlyMap = {};
            for (const r of hourlyRows) {
                hourlyMap[r.hour] = { count: r.count, clients: r.clients };
            }

            let totalHourlyJobs = 0;
            let peakHour = { hour: '0:00', timeRange: '0:00', completedJobs: 0, activeClients: 0 };
            const hours = [
                {
                    hour: 0,
                    label: '0:00',
                    timeRange: '0:00 (Start of Day)',
                    completedJobs: 0,
                    activeClients: 0
                }
            ];
            for (let h = 1; h <= 24; h++) {
                const sqlHour = h - 1;
                const hCount = hourlyMap[sqlHour]?.count || 0;
                const hClients = hourlyMap[sqlHour]?.clients || 0;
                totalHourlyJobs += hCount;

                if (hCount > peakHour.completedJobs) {
                    peakHour = { hour: `${h}:00`, timeRange: `${sqlHour}:00 - ${h}:00`, completedJobs: hCount, activeClients: hClients };
                }

                hours.push({
                    hour: h,
                    label: `${h}:00`,
                    timeRange: `${sqlHour}:00 - ${h}:00`,
                    completedJobs: hCount,
                    activeClients: hClients
                });
            }

            const dailyDaysCount = populatedDaily.length || 1;
            const dailyAverageJobs = parseFloat((totalCompletedJobs / dailyDaysCount).toFixed(1));
            const nowIso = new Date().toISOString();

            if (format === 'xml') {
                const safeTz = escapeXml(tz);
                const safeFrom = escapeXml(fromStr);
                const safeTo = escapeXml(toStr);
                const safeTargetDate = escapeXml(targetDate);
                const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Analytics timezone="${safeTz}" generatedAt="${nowIso}">
  <Parameters>
    <From>${safeFrom}</From>
    <To>${safeTo}</To>
    <Date>${safeTargetDate}</Date>
    <Timezone>${safeTz}</Timezone>
  </Parameters>
  <Summary>
    <TotalCompletedJobs>${totalCompletedJobs}</TotalCompletedJobs>
    <TotalUniqueClients>${totalUniqueClients}</TotalUniqueClients>
    <DailyAverageJobs>${dailyAverageJobs}</DailyAverageJobs>
    <PeakDay date="${peakDay.date || ''}" completedJobs="${peakDay.completedJobs}" activeClients="${peakDay.activeClients}" />
  </Summary>
  <DailyHistogram from="${safeFrom}" to="${safeTo}" totalDays="${populatedDaily.length}">
${populatedDaily.map(d => `    <Day date="${d.date}">
      <CompletedJobs>${d.completedJobs}</CompletedJobs>
      <ActiveClients>${d.activeClients}</ActiveClients>
    </Day>`).join('\n')}
  </DailyHistogram>
  <HourlyDistribution date="${safeTargetDate}" totalJobs="${totalHourlyJobs}">
    <PeakHour hour="${peakHour.hour}" completedJobs="${peakHour.completedJobs}" activeClients="${peakHour.activeClients}" />
${hours.map(h => `    <Hour index="${h.hour}" label="${h.label}" timeRange="${h.timeRange}">
      <CompletedJobs>${h.completedJobs}</CompletedJobs>
      <ActiveClients>${h.activeClients}</ActiveClients>
    </Hour>`).join('\n')}
  </HourlyDistribution>
</Analytics>`;

                res.type('application/xml');
                return res.send(xml);
            }

            // Default: JSON response
            return res.json({
                success: true,
                timezone: tz,
                generatedAt: nowIso,
                parameters: {
                    from: fromStr,
                    to: toStr,
                    date: targetDate,
                    tz
                },
                summary: {
                    totalCompletedJobs,
                    totalUniqueClients,
                    dailyAverageJobs,
                    peakDay: peakDay.completedJobs > 0 ? peakDay : null
                },
                dailyHistogram: {
                    from: fromStr,
                    to: toStr,
                    totalDays: populatedDaily.length,
                    days: populatedDaily
                },
                hourlyDistribution: {
                    date: targetDate,
                    totalJobs: totalHourlyJobs,
                    peakHour: peakHour.completedJobs > 0 ? peakHour : null,
                    hours
                }
            });
        } catch (err) {
            if (format === 'xml') {
                res.type('application/xml');
                return res.status(500).send(`<?xml version="1.0" encoding="UTF-8"?><Error><Message>${INTERNAL_ERROR}</Message></Error>`);
            }
            res.status(500).json({ error: INTERNAL_ERROR });
        }
    }

    router.get('/api/analytics/graph-data.json', (req, res) => handleGraphData(req, res, 'json'));
    router.get('/api/analytics/graph-data.xml', (req, res) => handleGraphData(req, res, 'xml'));
    router.get('/api/analytics/graph-data', (req, res) => {
        const format = req.query.format === 'xml' ? 'xml' : 'json';
        return handleGraphData(req, res, format);
    });

    router.get('/api/stats', async (req, res) => {
        try {
            const { from, to, tz = 'IST', run_id } = req.query;
            let timeFilter = "";
            let params = [];
            if (run_id) {
                timeFilter = `WHERE run_id = $1`;
                params = [run_id];
            } else if (from && to) {
                const filter = getTimeFilter(from, to, tz, 1);
                timeFilter = `WHERE ${filter.clause}`;
                params = filter.params;
            }

            // 1. Distinct active clients directly from clients_additional_info
            let activeClientsCount = 0;
            try {
                const activeRes = await queryDB("SELECT COUNT(DISTINCT applywizz_id) as count FROM clients_additional_info WHERE applywizz_id IS NOT NULL AND applywizz_id NOT IN (SELECT applywizz_id FROM dicev2_blacklisted_clients)");
                activeClientsCount = parseInt(activeRes[0]?.count || 0, 10);
            } catch (e) {
                console.error("Error fetching active clients count:", redactSecrets(e.message));
            }

            // 2. Client list joined with counts in the date filter
            const clientsRes = await queryDB(`
            WITH client_jobs AS (
                SELECT${' '}
                    applywizz_id,${' '}
                    SUM(CASE WHEN status = 'Completed' THEN 1 ELSE 0 END) as completed_count,
                    SUM(CASE WHEN status = 'Completed' AND (reason ILIKE '%zoho%' OR (reason IS NOT NULL AND reason != '')) THEN 1 ELSE 0 END) as zoho_skipped_count,
                    SUM(CASE WHEN status = 'Completed' AND (reason IS NULL OR reason = '') THEN 1 ELSE 0 END) as clean_completed_count,
                    SUM(CASE WHEN status = 'Failed' AND (reason ILIKE '%no_apply_button%' OR reason ILIKE '%no apply button%') THEN 1 ELSE 0 END) as preflight_failed_count,
                    SUM(CASE WHEN status = 'Failed' AND (reason NOT ILIKE '%no_apply_button%' AND reason NOT ILIKE '%no apply button%' OR reason IS NULL) THEN 1 ELSE 0 END) as failed_count
                FROM dicev2_applied_jobs
                ${timeFilter}
                GROUP BY applywizz_id
            )
            SELECT${' '}
                COALESCE(c.applywizz_id, j.applywizz_id) as applywizz_id,
                COALESCE(c.company_email, '') as company_email,
                COALESCE(
                    c.personal_email,
                    c.raw_payload->>'personal_email',
                    c.raw_payload->>'email',
                    ''
                ) as personal_email,
                COALESCE(cred.selected_email, c.company_email, '') as active_email,
                COALESCE(cred.email_type, 'company') as email_type,
                CASE WHEN cred.dice_password IS NOT NULL AND cred.dice_password != '' THEN true ELSE false END as has_custom_password,
                COALESCE(cred.zoho_connected, false) as zoho_connected,
                COALESCE(j.completed_count, 0) as completed_count,
                COALESCE(j.zoho_skipped_count, 0) as zoho_skipped_count,
                COALESCE(j.clean_completed_count, 0) as clean_completed_count,
                COALESCE(j.preflight_failed_count, 0) as preflight_failed_count,
                COALESCE(j.failed_count, 0) as failed_count
            FROM clients_additional_info c
            FULL OUTER JOIN client_jobs j ON c.applywizz_id = j.applywizz_id
            LEFT JOIN dicev2_client_credentials cred ON COALESCE(c.applywizz_id, j.applywizz_id) = cred.applywizz_id
            WHERE COALESCE(c.applywizz_id, j.applywizz_id) IS NOT NULL
              AND COALESCE(c.applywizz_id, j.applywizz_id) NOT IN (SELECT applywizz_id FROM dicev2_blacklisted_clients)
            ORDER BY completed_count DESC, failed_count DESC, applywizz_id ASC
        `, params);

            // 3. Overall Totals
            const totalRes = await queryDB(`
            SELECT${' '}
                COALESCE(COUNT(DISTINCT CASE WHEN status = 'Completed' THEN applywizz_id END), 0) as clients_with_completed,
                COALESCE(SUM(CASE WHEN status = 'Completed' THEN 1 ELSE 0 END), 0) as total_completed,
                COALESCE(SUM(CASE WHEN status = 'Completed' AND (reason ILIKE '%zoho%' OR (reason IS NOT NULL AND reason != '')) THEN 1 ELSE 0 END), 0) as completed_zoho_skipped,
                COALESCE(SUM(CASE WHEN status = 'Completed' AND (reason IS NULL OR reason = '') THEN 1 ELSE 0 END), 0) as properly_completed,
                COALESCE(SUM(CASE WHEN status = 'Failed' AND (reason ILIKE '%no_apply_button%' OR reason ILIKE '%no apply button%') THEN 1 ELSE 0 END), 0) as total_preflight_failed,
                COALESCE(SUM(CASE WHEN status = 'Failed' AND (reason NOT ILIKE '%no_apply_button%' AND reason NOT ILIKE '%no apply button%' OR reason IS NULL) THEN 1 ELSE 0 END), 0) as total_failed
            FROM dicev2_applied_jobs
            ${timeFilter}
        `, params);

            const totalsRow = totalRes[0] || {};

            res.json({
                totals: {
                    active_clients: activeClientsCount,
                    clients_with_completed: parseInt(totalsRow.clients_with_completed || 0, 10),
                    total_completed: parseInt(totalsRow.total_completed || 0, 10),
                    completed_zoho_skipped: parseInt(totalsRow.completed_zoho_skipped || 0, 10),
                    properly_completed: parseInt(totalsRow.properly_completed || 0, 10),
                    total_preflight_failed: parseInt(totalsRow.total_preflight_failed || 0, 10),
                    total_failed: parseInt(totalsRow.total_failed || 0, 10)
                },
                clients: clientsRes
            });
        } catch (e) {
            res.status(500).json({ error: INTERNAL_ERROR });
        }
    });

    router.get('/api/errors', async (req, res) => {
        try {
            const { from, to, tz = 'IST', run_id } = req.query;
            let timeFilter = "WHERE status = 'Failed'";
            const params = [];
            if (run_id) {
                timeFilter += " AND run_id = $1";
                params.push(run_id);
            } else if (from && to) {
                const filter = getTimeFilter(from, to, tz, 1);
                timeFilter += ` AND ${filter.clause}`;
                params.push(...filter.params);
            }
            const errors = await queryDB(`
            SELECT applywizz_id, name, company, url, reason, time${' '}
            FROM dicev2_applied_jobs
            ${timeFilter}
            ORDER BY time DESC
            LIMIT 500
        `, params);
            res.json(errors);
        } catch (e) {
            res.status(500).json({ error: INTERNAL_ERROR });
        }
    });

    return router;
}

module.exports = { createAnalyticsRouter };

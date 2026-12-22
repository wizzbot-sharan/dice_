/**
 * Public Dice Applications API (ported 1:1 from the FastAPI "Dice" service).
 *
 * Used by the Ticketing tool's Applications view. Reads dicev2_applied_jobs,
 * counts only status = 'Completed', and buckets by UTC calendar day.
 *
 *   GET /api/applications/daywise?applywizz_id=AWL-xxxxx      -> { counts: { "YYYY-MM-DD": n } }
 *   GET /api/applications/counts?date=YYYY-MM-DD              -> { date, counts: { applywizz_id: n } }
 *   GET /api/applications?applywizz_id=AWL-xxxxx&date=YYYY-MM-DD -> { tasks: [...] }
 *
 * Timezone note: `time` is a TIMESTAMP (without time zone) holding UTC wall-clock
 * values. The Python service computed `(time AT TIME ZONE 'UTC')::date` on a session
 * pinned to UTC, which equals `time::date`. Dates and timestamps are formatted as text
 * in SQL so neither the Postgres session timezone nor node-pg's local-time parsing of
 * TIMESTAMP/DATE columns can shift them.
 */
const express = require('express');
const { INTERNAL_ERROR } = require('../internalError');

const COMPLETED_STATUS = 'Completed';
const EMAIL_RECEIVED_STATUSES = new Set(['received', 'success', 'verified', 'email received', 'connected']);
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

// Python-style truthiness (empty string/array/object, 0, null are falsy).
function pyTruthy(value) {
    if (value === null || value === undefined || value === false) return false;
    if (typeof value === 'number') return value !== 0 && !Number.isNaN(value);
    if (typeof value === 'string' || Array.isArray(value)) return value.length > 0;
    if (typeof value === 'object') return Object.keys(value).length > 0;
    return Boolean(value);
}

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function emailReceived(proof) {
    if (!isPlainObject(proof)) return false;
    const status = String(pyTruthy(proof.status) ? proof.status : '').trim().toLowerCase();
    return pyTruthy(proof.receivedTime) || EMAIL_RECEIVED_STATUSES.has(status);
}

function screenshotUrl(value) {
    if (typeof value === 'string' && value.trim()) return value.trim();
    return null;
}

/**
 * Converts the SQL-formatted 'YYYY-MM-DDTHH:MM:SS.ffffff' into Python's
 * datetime.isoformat() output (microseconds omitted when zero).
 */
function toIsoformat(timeIso) {
    if (!timeIso) return null;
    return timeIso.endsWith('.000000') ? timeIso.slice(0, -7) : timeIso;
}

function rowToTask(row) {
    const createdAt = toIsoformat(row.time_iso);
    return {
        id: `dice-${row.id}`,
        jobTitle: row.name ?? null,
        company: row.company ?? null,
        status: row.status ?? null,
        description: row.reason || '',
        createdAt,
        dueDate: createdAt,
        jobUrl: row.url ?? null,
        is_email_received: emailReceived(row.email_proof),
        screenshotUrl: screenshotUrl(row.screenshot),
        source: 'DICE'
    };
}

// --- Query param validation (mirrors FastAPI's 422 response shape) ---

function lastValue(value) {
    return Array.isArray(value) ? value[value.length - 1] : value;
}

function isValidDate(value) {
    const m = DATE_RE.exec(value);
    if (!m) return false;
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const dt = new Date(Date.UTC(y, mo - 1, d));
    return y >= 1 && dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

/**
 * @param {object} query req.query
 * @param {{applywizz_id?: boolean, date?: boolean}} required
 * @returns {{values: object, errors: object[]}}
 */
function validateQuery(query, required) {
    const errors = [];
    const values = {};

    if (required.applywizz_id) {
        const raw = lastValue(query.applywizz_id);
        if (raw === undefined) {
            errors.push({ type: 'missing', loc: ['query', 'applywizz_id'], msg: 'Field required', input: null });
        } else if (String(raw).length < 1) {
            errors.push({
                type: 'string_too_short',
                loc: ['query', 'applywizz_id'],
                msg: 'String should have at least 1 character',
                input: String(raw),
                ctx: { min_length: 1 }
            });
        } else {
            values.applywizz_id = String(raw);
        }
    }

    if (required.date) {
        const raw = lastValue(query.date);
        if (raw === undefined) {
            errors.push({ type: 'missing', loc: ['query', 'date'], msg: 'Field required', input: null });
        } else if (!isValidDate(String(raw))) {
            errors.push({
                type: 'date_parsing',
                loc: ['query', 'date'],
                msg: 'Input should be a valid date in the format YYYY-MM-DD',
                input: String(raw)
            });
        } else {
            values.date = String(raw);
        }
    }

    return { values, errors };
}

// --- SQL ---

const DAYWISE_SQL = `
    SELECT to_char(time::date, 'YYYY-MM-DD') AS day, COUNT(*)::int AS count
    FROM public.dicev2_applied_jobs
    WHERE applywizz_id = $1
      AND status = $2
      AND time IS NOT NULL
    GROUP BY time::date
    ORDER BY time::date
`;

const COUNTS_SQL = `
    SELECT applywizz_id, COUNT(*)::int AS count
    FROM public.dicev2_applied_jobs
    WHERE status = $1
      AND applywizz_id IS NOT NULL
      AND applywizz_id <> ''
      AND time::date = $2::date
    GROUP BY applywizz_id
    ORDER BY applywizz_id
`;

const TASKS_SQL = `
    SELECT id, applywizz_id, url, name, company, status, reason,
           to_char(time, 'YYYY-MM-DD"T"HH24:MI:SS.US') AS time_iso,
           email_proof, screenshot
    FROM public.dicev2_applied_jobs
    WHERE applywizz_id = $1
      AND status = $2
      AND time::date = $3::date
    ORDER BY time DESC
`;

/**
 * Builds the public applications router.
 * @param {{queryDB: (text: string, params?: any[]) => Promise<object[]>}} deps
 */
function createApplicationsRouter({ queryDB }) {
    const router = express.Router();

    const handle = (required, run) => async (req, res) => {
        const { values, errors } = validateQuery(req.query || {}, required);
        if (errors.length) return res.status(422).json({ detail: errors });
        try {
            res.json(await run(values));
        } catch (err) {
            res.status(500).json({ detail: INTERNAL_ERROR });
        }
    };

    // Daywise Completed application counts for a client (UTC calendar dates).
    router.get('/api/applications/daywise', handle({ applywizz_id: true }, async ({ applywizz_id }) => {
        const rows = await queryDB(DAYWISE_SQL, [applywizz_id, COMPLETED_STATUS]);
        const counts = {};
        for (const row of rows) {
            if (row.day) counts[row.day] = row.count;
        }
        return { counts };
    }));

    // Completed Dice counts for every client on one UTC date.
    router.get('/api/applications/counts', handle({ date: true }, async ({ date }) => {
        const rows = await queryDB(COUNTS_SQL, [COMPLETED_STATUS, date]);
        const counts = {};
        for (const row of rows) counts[row.applywizz_id] = row.count;
        return { date, counts };
    }));

    // Completed Dice applications for one UTC date, shaped for ApplicationSummaryList.
    router.get('/api/applications', handle({ applywizz_id: true, date: true }, async ({ applywizz_id, date }) => {
        const rows = await queryDB(TASKS_SQL, [applywizz_id, COMPLETED_STATUS, date]);
        return { tasks: rows.map(rowToTask) };
    }));

    return router;
}

module.exports = {
    COMPLETED_STATUS,
    createApplicationsRouter,
    rowToTask,
    emailReceived,
    screenshotUrl,
    toIsoformat,
    validateQuery,
    isValidDate
};

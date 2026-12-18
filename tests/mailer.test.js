const test = require('node:test');
const assert = require('node:assert/strict');
const {
    parseReceivers,
    escapeHtml,
    formatStartMail,
    formatStopReportMail,
    sendGraphMail,
    claimActiveRunId,
    STOP_REPORT_BREAKDOWN_SQL
} = require('../src/integrations/graphMail');

test('parseReceivers trims whitespace and drops empty entries', () => {
    assert.deepEqual(parseReceivers('a@x.com, , b@y.com,'), ['a@x.com', 'b@y.com']);
    assert.deepEqual(parseReceivers(''), []);
    assert.deepEqual(parseReceivers(undefined), []);
});

test('formatStartMail returns compact subject and HTML summary without queued jobs', () => {
    const mail = formatStartMail({
        activeClientsCount: 136,
        runId: 'RUN-2026-12-01',
        startedAt: new Date('2026-12-01T11:30:00.000Z')
    });
    assert.equal(mail.subject, '[Dice] Run Started');
    assert.equal(mail.contentType, 'HTML');
    assert.ok(mail.content.includes('RUN-2026-12-01'));
    assert.ok(mail.content.includes('136'));
    assert.ok(mail.content.includes('IST'));
    assert.ok(!/queued/i.test(mail.content));

    const numericCompat = formatStartMail(0);
    assert.equal(numericCompat.subject, '[Dice] Run Started');
    assert.ok(numericCompat.content.includes('0'));
});

test('formatStopReportMail returns compact subject and concise summary bullets without client table', () => {
    const mail = formatStopReportMail({
        runId: 'RUN-2026-12-01 <test>',
        stopReason: 'Daily 2:00 AM IST Hard Stop.',
        clientsWithApplied: 78,
        totalApplications: 541,
        preflightSkipped: 12,
        totalFailed: 3,
        endedAt: new Date('2026-12-01T20:30:00.000Z')
    });
    assert.equal(mail.subject, '[Dice] Run Ended');
    assert.equal(mail.contentType, 'HTML');
    assert.ok(mail.content.includes('<ul>') || mail.content.includes('<ul '));
    assert.ok(!mail.content.includes('<table'));
    assert.ok(mail.content.includes('RUN-2026-12-01 &lt;test&gt;'));
    assert.ok(!mail.content.includes('<test>'));
    assert.ok(mail.content.includes('Daily 2:00 AM IST Hard Stop.'));
    assert.ok(mail.content.includes('78'));
    assert.ok(mail.content.includes('541'));
    assert.ok(mail.content.includes('12'));
    assert.ok(mail.content.includes('3'));
    assert.ok(mail.content.includes('IST'));
});

test('sendGraphMail skips gracefully when config is missing', async () => {
    let called = false;
    const res = await sendGraphMail({
        subject: 'Test',
        content: 'Body',
        config: { AZURE_TENANT_ID: 't' },
        fetchFn: async () => { called = true; }
    });
    assert.equal(res.sent, false);
    assert.equal(res.reason, 'missing_config');
    assert.equal(called, false);
});

test('sendGraphMail requests token and sends mail via Graph API', async () => {
    const calls = [];
    const mockFetch = async (url, opts) => {
        calls.push({ url, opts });
        if (url.includes('/oauth2/v2.0/token')) {
            return { ok: true, status: 200, json: async () => ({ access_token: 'tok-123' }) };
        }
        return { ok: true, status: 202, text: async () => '' };
    };

    const res = await sendGraphMail({
        subject: 'Dice automation Start',
        content: '5pm dice automation has started for 50 clients',
        contentType: 'Text',
        config: {
            AZURE_TENANT_ID: 'tenant-1',
            AZURE_CLIENT_ID: 'client-1',
            AZURE_CLIENT_SECRET: 'secret-1',
            MAIL_SENDER: 'bot@applywizard.ai',
            MAIL_RECEIVERS: 'a@x.com, b@y.com'
        },
        fetchFn: mockFetch
    });

    assert.deepEqual(res, { sent: true });
    assert.equal(calls.length, 2);
    assert.ok(calls[0].url.includes('tenant-1/oauth2/v2.0/token'));
    assert.ok(calls[1].url.includes('/users/bot%40applywizard.ai/sendMail'));
    const payload = JSON.parse(calls[1].opts.body);
    assert.equal(payload.message.subject, 'Dice automation Start');
    assert.equal(payload.message.toRecipients.length, 2);
});

test('sendGraphMail returns sent=false on Graph API HTTP error without throwing', async () => {
    const mockFetch = async (url) => {
        if (url.includes('/oauth2/v2.0/token')) {
            return { ok: true, status: 200, json: async () => ({ access_token: 'tok-123' }) };
        }
        return { ok: false, status: 403, text: async () => 'ErrorAccessDenied' };
    };

    const res = await sendGraphMail({
        subject: 'Test',
        content: 'Body',
        config: {
            AZURE_TENANT_ID: 't',
            AZURE_CLIENT_ID: 'c',
            AZURE_CLIENT_SECRET: 's',
            MAIL_SENDER: 'bot@applywizard.ai',
            MAIL_RECEIVERS: 'a@x.com'
        },
        fetchFn: mockFetch
    });

    assert.equal(res.sent, false);
    assert.ok(res.reason.includes('403'));
});

test('sendGraphMail reports token rejection without attempting mail delivery', async () => {
    const requests = [];
    const result = await sendGraphMail({
        subject: 'Run started', content: 'Ready',
        config: {
            AZURE_TENANT_ID: 'tenant', AZURE_CLIENT_ID: 'client',
            AZURE_CLIENT_SECRET: 'secret', MAIL_SENDER: 'sender@example.test',
            MAIL_RECEIVERS: 'recipient@example.test'
        },
        fetchFn: async (url) => {
            requests.push(url);
            return { ok: false, status: 401, text: async () => 'unauthorized' };
        }
    });
    assert.equal(result.sent, false);
    assert.match(result.reason, /token_http_401/);
    assert.equal(requests.length, 1);
});

test('claimActiveRunId claims runId atomically once across concurrent callers', async () => {
    let activeRunId = 'RUN-2026-12-01';
    const claim = () => claimActiveRunId(() => activeRunId, () => { activeRunId = null; });

    const [first, second] = await Promise.all([
        Promise.resolve().then(claim),
        Promise.resolve().then(claim)
    ]);

    assert.equal(first, 'RUN-2026-12-01');
    assert.equal(second, null);
    assert.equal(activeRunId, null);
});

test('STOP_REPORT_BREAKDOWN_SQL aggregates dicev2_applied_jobs before joining clients_additional_info', () => {
    assert.match(STOP_REPORT_BREAKDOWN_SQL, /WITH\s+agg\s+AS\s*\(/i);
    assert.match(STOP_REPORT_BREAKDOWN_SQL, /GROUP\s+BY\s+applywizz_id[\s\S]*LEFT\s+JOIN/i);
});

test('STOP_REPORT_BREAKDOWN_SQL excludes preflight no_apply_button failures from failed_count and failure_reasons', () => {
    assert.match(STOP_REPORT_BREAKDOWN_SQL, /FILTER\s*\([^\n]*no_apply_button[^\n]*\)::int\s+as\s+failed_count/i);
    assert.match(STOP_REPORT_BREAKDOWN_SQL, /FILTER\s*\([^\n]*no apply button[^\n]*\)::int\s+as\s+failed_count/i);
    assert.match(STOP_REPORT_BREAKDOWN_SQL, /STRING_AGG\([^\n]*FILTER\s*\([^\n]*no_apply_button[^\n]*\)\s+as\s+failure_reasons/i);
    assert.match(STOP_REPORT_BREAKDOWN_SQL, /COALESCE\(reason,\s*''\)\s*NOT\s+ILIKE/i);
});

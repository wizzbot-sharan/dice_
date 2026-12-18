const test = require('node:test');
const assert = require('node:assert/strict');
const {
    normalizeText,
    extractCleanText,
    cleanCompanyName,
    createZohoClient
} = require('../src/integrations/zohoMail');

function makeReader() {
    return {
        buildZohoUsersUrl: () => 'https://zoho.test/users',
        buildZohoInboxUrl: ({ email, limit, start }) => `https://zoho.test/inbox?email=${email}&limit=${limit}&start=${start}`,
        buildZohoMessageUrl: ({ email, accountId, folderId, messageId }) =>
            `https://zoho.test/msg?email=${email}&accountId=${accountId}&folderId=${folderId}&messageId=${messageId}`
    };
}

test('cleanCompanyName strips corporate suffixes', () => {
    assert.equal(cleanCompanyName('Acme Corp, Inc.'), 'acme');
    assert.equal(cleanCompanyName('Global Tech Solutions LLC'), 'global');
    assert.equal(cleanCompanyName(''), '');
});

test('normalizeText lowercases and strips non-alphanumeric characters', () => {
    assert.equal(normalizeText('Senior Software Engineer (Java/Node)'), 'seniorsoftwareengineerjavanode');
    assert.equal(normalizeText(null), '');
});

test('extractCleanText strips tags, scripts, styles, and decodes entities', () => {
    const html = '<style>.a{}</style><script>alert(1)</script><div>Hello &amp; Welcome<br/>Line &lt;2&gt;&nbsp;!</div>';
    assert.equal(extractCleanText(html), 'Hello & Welcome\nLine <2> !');
    assert.equal(extractCleanText(''), '');
});

test('precheckZohoConnections marks matching email as zoho_connected and deduplicates', async () => {
    const client = createZohoClient({
        fetchImpl: async () => ({
            ok: true,
            json: async () => ({ users: [{ email: 'alice@applywizz.com', connected: true }] })
        }),
        log: () => {},
        sysLog: () => {},
        zohoMailReader: makeReader()
    });
    const res = await client.precheckZohoConnections([
        { applywizz_id: 'AWL_1', email_id: 'Alice@applywizz.com' },
        { applywizz_id: 'AWL_1_DUP', email_id: 'Alice@applywizz.com' },
        { applywizz_id: 'AWL_2', email_id: 'bob@applywizz.com' }
    ]);
    assert.deepEqual(res, [
        { applywizz_id: 'AWL_1', email_id: 'Alice@applywizz.com', zoho_connected: true },
        { applywizz_id: 'AWL_2', email_id: 'bob@applywizz.com', zoho_connected: false }
    ]);
});

test('precheckZohoConnections retries once and defaults to false when both attempts fail', async () => {
    let calls = 0;
    const client = createZohoClient({
        fetchImpl: async () => {
            calls++;
            return { ok: false, status: 503 };
        },
        log: () => {},
        sysLog: () => {},
        zohoMailReader: makeReader(),
        retryBaseWaitMs: 1
    });
    const res = await client.precheckZohoConnections([
        { applywizz_id: 'AWL_1', email_id: 'alice@applywizz.com' }
    ]);
    assert.equal(calls, 2);
    assert.deepEqual(res, [{ applywizz_id: 'AWL_1', email_id: 'alice@applywizz.com', zoho_connected: false }]);
});

test('findMatchingZohoEmail matches Tier 1 subject and returns cleaned message details', async () => {
    const submissionTimeMs = 1700000000000;
    const client = createZohoClient({
        fetchImpl: async (url) => {
            if (url.startsWith('https://zoho.test/inbox')) {
                return {
                    ok: true,
                    json: async () => ({
                        accountId: 'acc1',
                        messages: [
                            {
                                from: 'applyonline@dice.com',
                                subject: 'Your application to Acme Corp for Backend Engineer',
                                receivedTime: String(submissionTimeMs + 1000),
                                folderId: 'f1',
                                messageId: 'm1'
                            }
                        ]
                    })
                };
            }
            return {
                ok: true,
                json: async () => ({
                    message: {
                        from: 'applyonline@dice.com',
                        to: 'alice@applywizz.com',
                        subject: 'Your application to Acme Corp for Backend Engineer',
                        receivedTime: String(submissionTimeMs + 1000),
                        htmlContent: '<p>Application received!</p>'
                    }
                })
            };
        },
        log: () => {},
        sysLog: () => {},
        zohoMailReader: makeReader()
    });

    const receipt = await client.findMatchingZohoEmail(
        'alice@applywizz.com',
        'Backend Engineer',
        'Acme Corp',
        submissionTimeMs
    );
    assert.equal(receipt.from, 'applyonline@dice.com');
    assert.equal(receipt.text, 'Application received!');
});

test('findMatchingZohoEmail falls back to Tier 2 body inspection', async () => {
    const submissionTimeMs = 1700000000000;
    const client = createZohoClient({
        fetchImpl: async (url) => {
            if (url.startsWith('https://zoho.test/inbox')) {
                return {
                    ok: true,
                    json: async () => ({
                        accountId: 'acc1',
                        messages: [
                            {
                                from: 'notify@dice.com',
                                subject: 'Dice Application Confirmation',
                                receivedTime: String(submissionTimeMs + 1000),
                                folderId: 'f1',
                                messageId: 'm2'
                            }
                        ]
                    })
                };
            }
            return {
                ok: true,
                json: async () => ({
                    message: {
                        from: 'notify@dice.com',
                        to: 'alice@applywizz.com',
                        subject: 'Dice Application Confirmation',
                        receivedTime: String(submissionTimeMs + 1000),
                        htmlContent: '<p>Applied to Data Engineer at Beta Inc.</p>'
                    }
                })
            };
        },
        log: () => {},
        sysLog: () => {},
        zohoMailReader: makeReader()
    });

    const receipt = await client.findMatchingZohoEmail(
        'alice@applywizz.com',
        'Data Engineer',
        'Beta Inc',
        submissionTimeMs
    );
    assert.equal(receipt.text, 'Applied to Data Engineer at Beta Inc.');
});

test('launchBackgroundZohoPolling updates DB when receipt is found', async () => {
    const submissionTimeMs = 1700000000000;
    const dbCalls = [];
    const client = createZohoClient({
        fetchImpl: async (url) => {
            if (url.startsWith('https://zoho.test/inbox')) {
                return {
                    ok: true,
                    json: async () => ({
                        accountId: 'acc1',
                        messages: [
                            {
                                from: 'applyonline@dice.com',
                                subject: 'Application for Platform Engineer at Gamma LLC',
                                receivedTime: String(submissionTimeMs + 500),
                                folderId: 'f1',
                                messageId: 'm3'
                            }
                        ]
                    })
                };
            }
            return {
                ok: true,
                json: async () => ({
                    message: {
                        from: 'applyonline@dice.com',
                        to: 'alice@applywizz.com',
                        subject: 'Application for Platform Engineer at Gamma LLC',
                        receivedTime: String(submissionTimeMs + 500),
                        content: 'Confirmed'
                    }
                })
            };
        },
        log: () => {},
        sysLog: () => {},
        zohoMailReader: makeReader(),
        isWithinOperatingHours: () => true,
        isRunActive: () => true,
        queryDB: async (sql, params) => {
            dbCalls.push({ sql, params });
            return [];
        },
        pollIntervalMs: 1
    });

    client.launchBackgroundZohoPolling({
        email_id: 'alice@applywizz.com',
        applywizz_id: 'AWL_1',
        job_name: 'Platform Engineer',
        company: 'Gamma LLC',
        url: 'https://dice.com/job/1'
    }, submissionTimeMs);

    await new Promise(r => setTimeout(r, 30));
    assert.equal(dbCalls.length, 1);
    assert.match(dbCalls[0].sql, /UPDATE dicev2_applied_jobs/);
    assert.equal(dbCalls[0].params[1], 'AWL_1');
    assert.equal(dbCalls[0].params[2], 'https://dice.com/job/1');
});

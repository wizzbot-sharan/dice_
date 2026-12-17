const test = require('node:test');
const assert = require('node:assert/strict');
const {
    getZohoMailReaderBaseUrl,
    buildZohoUsersUrl,
    buildZohoMessageUrl,
    buildZohoInboxUrl
} = require('../src/integrations/zohoMailReader');

test('getZohoMailReaderBaseUrl throws when ZOHO_MAIL_READER_URL is missing, empty, or invalid', () => {
    const invalidEnvs = [
        undefined,
        null,
        {},
        { ZOHO_MAIL_READER_URL: '' },
        { ZOHO_MAIL_READER_URL: '   \t\n  ' },
        { ZOHO_MAIL_READER_URL: 'not-a-url' },
        { ZOHO_MAIL_READER_URL: 'ftp://zoho-reader.example.com' },
        { ZOHO_MAIL_READER_URL: 'javascript:alert(1)' }
    ];

    for (const env of invalidEnvs) {
        assert.throws(
            () => getZohoMailReaderBaseUrl(env),
            /ZOHO_MAIL_READER_URL/
        );
    }
});

test('getZohoMailReaderBaseUrl trims whitespace and strips trailing slashes', () => {
    assert.equal(
        getZohoMailReaderBaseUrl({ ZOHO_MAIL_READER_URL: '  https://zoho.example.com///  ' }),
        'https://zoho.example.com'
    );
    assert.equal(
        getZohoMailReaderBaseUrl({ ZOHO_MAIL_READER_URL: 'http://localhost:8080/' }),
        'http://localhost:8080'
    );
});

test('buildZohoUsersUrl builds the users endpoint URL from ZOHO_MAIL_READER_URL', () => {
    const env = { ZOHO_MAIL_READER_URL: 'https://zoho.example.com/' };
    assert.equal(
        buildZohoUsersUrl(env),
        'https://zoho.example.com/api/zoho/ui/users'
    );
});

test('buildZohoMessageUrl builds the message endpoint URL with query parameters', () => {
    const env = { ZOHO_MAIL_READER_URL: 'https://zoho.example.com/' };
    const url = buildZohoMessageUrl(
        {
            email: 'user+tag@example.com',
            accountId: 'acc-123',
            folderId: 'fld-456',
            messageId: 'msg-789'
        },
        env
    );

    const parsed = new URL(url);
    assert.equal(parsed.origin, 'https://zoho.example.com');
    assert.equal(parsed.pathname, '/api/zoho/ui/message');
    assert.equal(parsed.searchParams.get('email'), 'user+tag@example.com');
    assert.equal(parsed.searchParams.get('accountId'), 'acc-123');
    assert.equal(parsed.searchParams.get('folderId'), 'fld-456');
    assert.equal(parsed.searchParams.get('messageId'), 'msg-789');
});

test('buildZohoInboxUrl builds the inbox endpoint URL with default and custom pagination', () => {
    const env = { ZOHO_MAIL_READER_URL: 'https://zoho.example.com' };

    const defaultUrl = buildZohoInboxUrl({ email: 'user@example.com' }, env);
    const parsedDefault = new URL(defaultUrl);
    assert.equal(parsedDefault.origin, 'https://zoho.example.com');
    assert.equal(parsedDefault.pathname, '/api/zoho/ui/inbox');
    assert.equal(parsedDefault.searchParams.get('email'), 'user@example.com');
    assert.equal(parsedDefault.searchParams.get('limit'), '10');
    assert.equal(parsedDefault.searchParams.get('start'), '1');

    const customUrl = buildZohoInboxUrl({ email: 'user@example.com', limit: 25, start: 5 }, env);
    const parsedCustom = new URL(customUrl);
    assert.equal(parsedCustom.searchParams.get('limit'), '25');
    assert.equal(parsedCustom.searchParams.get('start'), '5');
});

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildFreshJobsQuery } = require('../src/automation/jobSource');

test('scoped fresh jobs query binds the requested client and keeps exclusions', () => {
    const { sql, params } = buildFreshJobsQuery('client-1');

    assert.match(sql, /d\.applywizz_id = \$1/);
    assert.deepEqual(params, ['client-1']);
    assert.match(sql, /d\.scraped_at > NOW\(\) - INTERVAL '24 hours'/);
    assert.match(sql, /status = 'purged'/);
    assert.match(sql, /dicev2_blacklisted_clients/);
    assert.match(sql, /NOT EXISTS[\s\S]*dicev2_applied_jobs/);
});

test('global fresh jobs query has no client predicate and keeps exclusions', () => {
    const { sql, params } = buildFreshJobsQuery();

    assert.doesNotMatch(sql, /d\.applywizz_id = \$1/);
    assert.deepEqual(params, []);
    assert.match(sql, /d\.scraped_at > NOW\(\) - INTERVAL '24 hours'/);
    assert.match(sql, /status = 'purged'/);
    assert.match(sql, /dicev2_blacklisted_clients/);
    assert.match(sql, /NOT EXISTS[\s\S]*dicev2_applied_jobs/);
});

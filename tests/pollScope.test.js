const test = require('node:test');
const assert = require('node:assert/strict');
const { nextPollScope } = require('../src/automation/pollScope');

test('an idle manual start scopes polling to its client', () => {
    assert.equal(nextPollScope(null, 'manual-start', 'client-1'), 'client-1');
});

test('a scheduled run or scheduled merge restores global polling', () => {
    assert.equal(nextPollScope('client-1', 'scheduled-start'), null);
    assert.equal(nextPollScope('client-1', 'scheduled-merge'), null);
});

test('a manual request during an already global run keeps global polling', () => {
    assert.equal(nextPollScope(null, 'manual-request', 'client-1'), null);
});

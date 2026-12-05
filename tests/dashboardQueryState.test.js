const test = require('node:test');
const assert = require('node:assert/strict');

let getViewContentState;
let resolveQueryState;
test.before(async () => {
    ({ getViewContentState, resolveQueryState } = await import('../dashboard/src/api/queryState.js'));
});

test('query changes hide prior data and errors while the new request is pending', () => {
    const result = resolveQueryState({
        queryKey: 'date:today',
        resultKey: 'date:yesterday',
        data: [{ id: 'yesterday' }],
        error: 'Yesterday failed',
        loading: false
    });

    assert.deepEqual(result, { status: 'loading', data: null, error: '' });
});

test('a failed current query suppresses retained data and reports its error', () => {
    const result = resolveQueryState({
        queryKey: 'run:current',
        resultKey: 'run:current',
        data: [{ id: 'stale' }],
        error: 'Stats request failed',
        loading: false
    });

    assert.deepEqual(result, { status: 'error', data: null, error: 'Stats request failed' });
});

test('a current successful query exposes its data', () => {
    const data = [{ id: 'current' }];
    assert.deepEqual(resolveQueryState({
        queryKey: 'run:current',
        resultKey: 'run:current',
        data,
        error: '',
        loading: false
    }), { status: 'ready', data, error: '' });
});

test('view errors take precedence over loading, rows, and empty states', () => {
    assert.equal(getViewContentState({ error: 'Request failed', loading: true, hasRows: true }), 'error');
    assert.equal(getViewContentState({ error: '', loading: true, hasRows: false }), 'loading');
    assert.equal(getViewContentState({ error: '', loading: false, hasRows: true }), 'rows');
    assert.equal(getViewContentState({ error: '', loading: false, hasRows: false }), 'empty');
});
